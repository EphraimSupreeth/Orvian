  // Data layer. Every workspace query and write is scoped by account_id
// explicitly. RLS is the real security boundary; this file never bypasses it.
// Each function resolves to { data, error }. On failure data is null, and demo
// fixtures are never substituted.
//
// Context: functions take a ctx object { userId, accountId } supplied by the
// future auth and account modules. Missing or invalid context returns an error.
window.OrvianRepository = (function () {
  const DAY_MS = 86400000;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const HABIT_LOOKBACK_DAYS = 400; // streak window: streaks longer than this are capped
  const PAGE_SIZE = 1000;          // PostgREST default max rows per response
  const MAX_LOG_PAGES = 20;        // hard stop: 20,000 habit log rows

  const PRIORITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low' };
  const ACTION_LABEL = {
    'task.created': 'Added task',
    'task.completed': 'Completed task',
    'note.created': 'Added note',
    'habit.logged': 'Logged habit',
    'goal.updated': 'Updated goal',
    'event.created': 'Added event'
  };

  function ok(data) { return { data: data, error: null }; }
  function fail(message, code) { return { data: null, error: { message: message, code: code || null } }; }

  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function dateKey(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function addDays(d, n) { const x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; }
  function startOfDay(d) { const x = new Date(d.getTime()); x.setHours(0, 0, 0, 0); return x; }
  function hhmm(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function parseDay(s) { const p = String(s).split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
  function formatDay(s) { return parseDay(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); }
  function clamp(n, min, max, fallback) {
    const v = Number(n);
    if (n === undefined || n === null || !isFinite(v)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(v)));
  }

  function relative(iso) {
    const t = new Date(iso);
    const mins = Math.round((Date.now() - t.getTime()) / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return mins + 'm ago';
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return hrs + 'h ago';
    const days = Math.round((startOfDay(new Date()) - startOfDay(t)) / DAY_MS);
    if (days === 1) return 'Yesterday';
    if (days < 7) return days + 'd ago';
    return t.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  // Checks the context before any query is built.
  // getProfile and listMemberships need userId. Account-scoped functions need userId and accountId.
  function validate(ctx, need) {
    if ((need.user || need.account) && !(ctx && UUID_RE.test(ctx.userId || ''))) return 'A signed-in user is required';
    if (need.account && !(ctx && UUID_RE.test(ctx.accountId || ''))) return 'An active account is required';
    return null;
  }

  // Runs one query. build(client) returns a Supabase query; map shapes the rows.
  async function run(ctx, need, build, map) {
    const problem = validate(ctx, need);
    if (problem) return fail(problem, 'context');
    const c = window.OrvianSupabase && OrvianSupabase.getClient();
    if (!c) return fail('Supabase client library not loaded', 'client');
    try {
      const res = await build(c);
      if (res.error) return fail(res.error.message, res.error.code || null);
      return ok(map ? map(res.data) : res.data);
    } catch (e) {
      return fail(e && e.message ? e.message : 'Unexpected error', e && e.code === 'membership' ? 'membership' : 'exception');
    }
  }

  // ---- Mappers: database rows -> dashboard-friendly objects ----

  function mapTask(r) {
    return {
      id: r.id,
      title: r.title,
      description: r.description || '',
      done: !!r.done,
      priority: PRIORITY_LABEL[r.priority] || 'Medium',
      priorityKey: TASK_PRIORITIES.indexOf(r.priority) !== -1 ? r.priority : 'medium',
      dueAt: r.due_at || null,
      dueDate: r.due_at ? dateKey(new Date(r.due_at)) : null,
      completedAt: r.completed_at || null,
      projectId: r.project_id || null,
      category: r.category || '',
      createdAt: r.created_at || null,
      updatedAt: r.updated_at || null
    };
  }

  // Effective end (0003 rules): timed NULL end = instant at start; all-day NULL end = one day from start.
  function effectiveEndMs(startMs, endIso, allDay) {
    if (endIso) return new Date(endIso).getTime();
    return allDay ? addDays(new Date(startMs), 1).getTime() : startMs;
  }

  // Exact overlap with the window [fromMs, toMs). Instant events count when they start inside the window.
  function overlapsWindow(ev, fromMs, toMs) {
    if (!(ev.startMs < toMs)) return false;
    if (ev.effectiveEndMs > fromMs) return true;
    return ev.effectiveEndMs === ev.startMs && ev.startMs >= fromMs;
  }

  function mapEvent(r) {
    const s = new Date(r.starts_at);
    const allDay = r.all_day === true;
    const e = r.ends_at ? new Date(r.ends_at) : null;
    const startMs = s.getTime();
    const effEnd = effectiveEndMs(startMs, r.ends_at, allDay);
    // Last calendar day touched. An exclusive end at local midnight does not count as that day.
    const lastDateKey = dateKey(new Date(effEnd > startMs ? effEnd - 1 : startMs));
    return {
      id: r.id,
      title: r.title,
      description: r.description || '',
      location: r.location || '',
      category: r.category || '',
      color: r.color || null,
      allDay: allDay,
      startsAt: r.starts_at,
      endsAt: r.ends_at || null,
      startMs: startMs,
      effectiveEndMs: effEnd,
      time: allDay ? 'All day' : hhmm(s),
      endTime: !allDay && e ? hhmm(e) : null,
      dateKey: dateKey(s),
      endDateKey: allDay ? lastDateKey : (e ? dateKey(e) : dateKey(s)),
      lastDateKey: lastDateKey
    };
  }

  function mapGoal(r) {
    return {
      id: r.id,
      title: r.title,
      description: r.description || '',
      progress: r.progress,
      status: r.status,
      targetDate: r.target_date || null,
      target: r.target_date ? formatDay(r.target_date) : null,
      projectId: r.project_id || null,
      archived: !!r.archived_at,
      archivedAt: r.archived_at || null,
      createdAt: r.created_at || null,
      updatedAt: r.updated_at || null
    };
  }

  function mapNote(r) {
    const body = String(r.body || '');
    const text = OrvianRichText.toText(body);
    return {
      id: r.id,
      title: r.title || 'Untitled',
      body: body,
      excerpt: text.length > 140 ? text.slice(0, 140) + '\u2026' : text,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      updated: relative(r.updated_at)
    };
  }

  function mapActivity(r) {
    const label = ACTION_LABEL[r.action] || r.action;
    const title = r.metadata && typeof r.metadata.title === 'string' ? r.metadata.title : '';
    return {
      id: r.id,
      action: r.action,
      entityType: r.entity_type || null,
      entityId: r.entity_id || null,
      text: title ? label + ' \u201C' + title + '\u201D' : label,
      createdAt: r.created_at,
      when: relative(r.created_at)
    };
  }

  // Builds habit objects with streak and doneToday, derived from habit_logs.
  function buildHabits(habits, logs) {
    const today = new Date();
    const todayKey = dateKey(today);
    const byHabit = new Map();
    logs.forEach(function (l) {
      if (!byHabit.has(l.habitId)) byHabit.set(l.habitId, new Set());
      byHabit.get(l.habitId).add(l.logDate);
    });
    return habits.map(function (h) {
      const days = byHabit.get(h.id) || new Set();
      const doneToday = days.has(todayKey);
      // Streak: consecutive logged days ending today, or ending yesterday if today is not logged yet.
      let cursor = doneToday ? today : addDays(today, -1);
      let streak = 0;
      while (days.has(dateKey(cursor))) {
        streak++;
        cursor = addDays(cursor, -1);
      }
      return { id: h.id, name: h.name, description: h.description || '', archived: !!h.archived, streak: streak, doneToday: doneToday };
    });
  }

  // ---- Read functions ----

  // Own profile only (RLS: profiles_select_own). Resolves null data if no row exists.
  function getProfile(ctx) {
    return run(ctx, { user: true },
      function (c) {
        return c.from('profiles').select('id, display_name, created_at, avatar_path').eq('id', ctx.userId).maybeSingle();
      },
      function (r) { return r ? mapProfile(r) : null; });
  }

  // Updates the signed-in user's own display name (RLS: profiles_update_own). Empty clears it.
  function updateProfile(ctx, input) {
    const raw = input && input.displayName != null ? String(input.displayName).trim() : '';
    const name = raw.slice(0, 120) || null;
    return run(ctx, { user: true },
      function (c) {
        return c.from('profiles')
          .update({ display_name: name })
          .eq('id', ctx.userId)
          .select('id, display_name, created_at')
          .maybeSingle();
      },
      function (r) { return r ? { id: r.id, displayName: r.display_name || '', createdAt: r.created_at } : null; })
      .then(function (res) {
        if (!res.error && !res.data) return fail('Your profile could not be found. Sign out and back in, then try again.', 'missing');
        return res;
      });
  }

  // ---- Appearance preference: the user's own dashboard_preferences row for the active account.
  // RLS (dashboard_preferences_own) limits reads and writes to that row. No other columns are touched.
  const THEME_VALUES = ['system', 'light', 'dark'];

  // Resolves to { theme: null } when no row exists yet.
  function getThemePreference(ctx) {
    return run(ctx, { account: true },
      function (c) {
        return c.from('dashboard_preferences')
          .select('theme')
          .eq('account_id', ctx.accountId)
          .eq('user_id', ctx.userId)
          .maybeSingle();
      },
      function (r) { return { theme: r && THEME_VALUES.indexOf(r.theme) !== -1 ? r.theme : null }; });
  }

  // Creates or updates only the theme column of the user's row (one row per account and user).
  function saveThemePreference(ctx, theme) {
    if (THEME_VALUES.indexOf(theme) === -1) return Promise.resolve(fail('Choose light, dark or system.', 'validation'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('dashboard_preferences')
          .upsert({ account_id: ctx.accountId, user_id: ctx.userId, theme: theme }, { onConflict: 'account_id,user_id' })
          .select('theme')
          .maybeSingle();
      },
      function (r) { return { theme: r && THEME_VALUES.indexOf(r.theme) !== -1 ? r.theme : theme }; });
  }

  // ---- Profile pictures: private Storage bucket "avatars" (migration 0002). Files live in <userId>/<file>.
  const AVATAR_BUCKET = 'avatars';
  const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
  const AVATAR_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  const AVATAR_URL_SECONDS = 3600;

  function mapProfile(r) {
    return { id: r.id, displayName: r.display_name || '', createdAt: r.created_at, avatarPath: r.avatar_path || null };
  }

  function storageClient() {
    return (window.OrvianSupabase && OrvianSupabase.getClient()) || null;
  }

  // A stored path must sit inside the signed-in user's own folder. Storage policies enforce this on the server too.
  function ownAvatarPath(ctx, path) {
    return typeof path === 'string' && path.length <= 512 && path.indexOf(ctx.userId + '/') === 0 && path.indexOf('..') === -1;
  }

  // Short-lived signed URL for the user's own picture.
  function getAvatarUrl(ctx, path) {
    const problem = validate(ctx, { user: true });
    if (problem) return Promise.resolve(fail(problem, 'context'));
    if (!path) return Promise.resolve(ok(null));
    if (!ownAvatarPath(ctx, path)) return Promise.resolve(fail('Invalid picture reference', 'context'));
    const c = storageClient();
    if (!c) return Promise.resolve(fail('Supabase client library not loaded', 'client'));
    return c.storage.from(AVATAR_BUCKET).createSignedUrl(path, AVATAR_URL_SECONDS).then(function (res) {
      if (res.error) return fail(res.error.message, 'storage');
      return ok(res.data.signedUrl);
    }, function (e) { return fail(e && e.message ? e.message : 'Unexpected error', 'exception'); });
  }

  // Current stored picture path from the user's own profile row.
  function currentAvatar(ctx) {
    return getProfile(ctx).then(function (res) {
      if (res.error) return res;
      return ok(res.data && res.data.avatarPath ? res.data.avatarPath : null);
    });
  }

  // Uploads a new picture into the user's folder, saves its path on the profile, then removes the old file.
  async function uploadAvatar(ctx, file) {
    const problem = validate(ctx, { user: true });
    if (problem) return fail(problem, 'context');
    const ext = file ? AVATAR_EXT[file.type] : null;
    if (!ext) return fail('Use a JPEG, PNG or WebP image.', 'validation');
    if (!file.size) return fail('The selected file is empty.', 'validation');
    if (file.size > AVATAR_MAX_BYTES) return fail('The image must be 2 MB or smaller.', 'validation');
    const c = storageClient();
    if (!c) return fail('Supabase client library not loaded', 'client');
    try {
      const before = await currentAvatar(ctx);
      if (before.error) return before;
      const path = ctx.userId + '/' + Date.now() + '.' + ext;
      const up = await c.storage.from(AVATAR_BUCKET).upload(path, file, { contentType: file.type, upsert: false, cacheControl: '3600' });
      if (up.error) return fail(up.error.message, 'upload');
      const upd = await c.from('profiles').update({ avatar_path: path }).eq('id', ctx.userId)
        .select('id, display_name, created_at, avatar_path').maybeSingle();
      if (upd.error || !upd.data) {
        await c.storage.from(AVATAR_BUCKET).remove([path]); // no orphaned file when the profile was not updated
        return upd.error
          ? fail(upd.error.message, upd.error.code || null)
          : fail('Your profile could not be found. Sign out and back in, then try again.', 'missing');
      }
      if (before.data && before.data !== path && ownAvatarPath(ctx, before.data)) {
        await c.storage.from(AVATAR_BUCKET).remove([before.data]); // replaced picture; best effort
      }
      return ok(mapProfile(upd.data));
    } catch (e) {
      return fail(e && e.message ? e.message : 'Unexpected error', 'exception');
    }
  }

  // Clears the picture reference on the profile, then removes the file.
  async function removeAvatar(ctx) {
    const problem = validate(ctx, { user: true });
    if (problem) return fail(problem, 'context');
    const c = storageClient();
    if (!c) return fail('Supabase client library not loaded', 'client');
    try {
      const before = await currentAvatar(ctx);
      if (before.error) return before;
      const upd = await c.from('profiles').update({ avatar_path: null }).eq('id', ctx.userId)
        .select('id, display_name, created_at, avatar_path').maybeSingle();
      if (upd.error) return fail(upd.error.message, upd.error.code || null);
      if (!upd.data) return fail('Your profile could not be found. Sign out and back in, then try again.', 'missing');
      if (before.data && ownAvatarPath(ctx, before.data)) {
        await c.storage.from(AVATAR_BUCKET).remove([before.data]); // best effort
      }
      return ok(mapProfile(upd.data));
    } catch (e) {
      return fail(e && e.message ? e.message : 'Unexpected error', 'exception');
    }
  }

  // Memberships of the signed-in user, with account name. Scoped by user_id.
  function listMemberships(ctx) {
    return run(ctx, { user: true },
      function (c) {
        return c.from('account_members')
          .select('role, created_at, accounts(id, name, created_at)')
          .eq('user_id', ctx.userId)
          .order('created_at', { ascending: true });
      },
      function (rows) {
        // A membership without a readable account is an error, never an empty list (an empty list
        // would let account creation run). run() turns this throw into a { data: null, error }.
        return rows.map(function (r) {
          if (!r || !r.accounts || !r.accounts.id) {
            const err = new Error('Your membership data is incomplete, so access could not be confirmed. Nothing was changed. Try again; if this continues, sign out and back in.');
            err.code = 'membership';
            throw err;
          }
          return { accountId: r.accounts.id, name: r.accounts.name, role: r.role, createdAt: r.accounts.created_at };
        });
      });
  }

  function listTasks(ctx, opts) {
    const o = opts || {};
    const limit = clamp(o.limit, 1, 200, 100);
    return run(ctx, { account: true },
      function (c) {
        let q = c.from('tasks')
          .select('id, title, description, priority, done, due_at, completed_at, category, project_id, created_at, updated_at')
          .eq('account_id', ctx.accountId);
        if (o.includeDone === false) q = q.eq('done', false);
        return q.order('done', { ascending: true })
          .order('due_at', { ascending: true, nullsFirst: false })
          .order('created_at', { ascending: false })
          .limit(limit);
      },
      function (rows) { return rows.map(mapTask); });
  }

  // ---- Task writes. done and completed_at are always changed together. RLS still checks membership. ----
  const TASK_PRIORITIES = ['low', 'medium', 'high'];
  const TASK_COLUMNS = 'id, title, description, priority, done, due_at, completed_at, category, project_id, created_at, updated_at';
  const TASK_TITLE_MAX = 300;
  const TASK_DESC_MAX = 5000;
  const TASK_CATEGORY_MAX = 60;
  const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

  // Validates and normalises input. Returns { error } or { value } using database column names.
  // dueDate is a local YYYY-MM-DD day, stored as local midnight.
  function taskFields(input) {
    const src = input || {};
    const title = String(src.title == null ? '' : src.title).trim();
    if (!title) return { error: 'Enter a task title.' };
    if (title.length > TASK_TITLE_MAX) return { error: 'The task title must be ' + TASK_TITLE_MAX + ' characters or fewer.' };
    const description = String(src.description == null ? '' : src.description).trim();
    if (description.length > TASK_DESC_MAX) return { error: 'The description must be ' + TASK_DESC_MAX + ' characters or fewer.' };
    const priority = src.priority == null || src.priority === '' ? 'medium' : String(src.priority).toLowerCase();
    if (TASK_PRIORITIES.indexOf(priority) === -1) return { error: 'Choose a valid priority.' };
    const category = String(src.category == null ? '' : src.category).trim();
    if (category.length > TASK_CATEGORY_MAX) return { error: 'The category must be ' + TASK_CATEGORY_MAX + ' characters or fewer.' };
    let dueAt = null;
    const dueDate = src.dueDate == null ? '' : String(src.dueDate).trim();
    if (dueDate) {
      if (!DATE_KEY_RE.test(dueDate)) return { error: 'Enter a valid due date.' };
      const d = parseDay(dueDate);
      if (dateKey(d) !== dueDate) return { error: 'Enter a valid due date.' };
      dueAt = d.toISOString();
    }
    return {
      value: {
        title: title,
        description: description || null,
        priority: priority,
        category: category || null,
        due_at: dueAt
      }
    };
  }

  function taskMissing(res) {
    if (!res.error && !res.data) return fail('This task no longer exists.', 'missing');
    return res;
  }

  function createTask(ctx, input) {
    const f = taskFields(input);
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('tasks')
          .insert(Object.assign({
            account_id: ctx.accountId,
            created_by: ctx.userId,
            done: false,
            completed_at: null
          }, f.value))
          .select(TASK_COLUMNS).single();
      }, mapTask).then(afterWrite(ctx, 'tasks'));
  }

  // Edits the fields only. Completion is changed by setTaskDone.
  function updateTask(ctx, id, input) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid task', 'context'));
    const f = taskFields(input);
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('tasks')
          .update(f.value)
          .eq('account_id', ctx.accountId)
          .eq('id', id)
          .select(TASK_COLUMNS).maybeSingle();
      }, function (r) { return r ? mapTask(r) : null; })
      .then(taskMissing)
      .then(afterWrite(ctx, 'tasks'));
  }

  // Completes (done = true, completed_at = now) or reopens (done = false, completed_at = null).
  function setTaskDone(ctx, id, done) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid task', 'context'));
    const isDone = done === true;
    const stamp = isDone ? new Date().toISOString() : null;
    return run(ctx, { account: true },
      function (c) {
        return c.from('tasks')
          .update({ done: isDone, completed_at: stamp })
          .eq('account_id', ctx.accountId)
          .eq('id', id)
          .select(TASK_COLUMNS).maybeSingle();
      }, function (r) { return r ? mapTask(r) : null; })
      .then(taskMissing)
      .then(afterWrite(ctx, 'tasks'));
  }

  function deleteTask(ctx, id) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid task', 'context'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('tasks').delete().eq('account_id', ctx.accountId).eq('id', id).select('id');
      }, function (rows) { return rows && rows.length ? { id: id } : null; })
      .then(taskMissing)
      .then(afterWrite(ctx, 'tasks'));
  }

  // Events overlapping a window. Default: from the start of today for `days` days (opts.from / opts.to override).
  // Events that began before the window but run into it are included, using the effective end (mapEvent).
  function listEvents(ctx, opts) {
    const o = opts || {};
    const days = clamp(o.days, 1, 60, 7);
    const limit = clamp(o.limit, 1, 1000, 50);
    const from = o.from ? new Date(o.from) : startOfDay(new Date());
    const to = o.to ? new Date(o.to) : addDays(from, days);
    if (isNaN(from.getTime()) || isNaN(to.getTime()) || to.getTime() <= from.getTime()) {
      return Promise.resolve(fail('Invalid date range', 'validation'));
    }
    // Server filter: starts before the window end and either ends after the window start, or has no end and
    // starts no earlier than a day before it. The exact overlap test runs on the mapped rows.
    const earliest = addDays(from, -1);
    return run(ctx, { account: true },
      function (c) {
        return c.from('events')
          .select(EVENT_COLUMNS)
          .eq('account_id', ctx.accountId)
          .lt('starts_at', to.toISOString())
          .or('ends_at.gt.' + from.toISOString() + ',and(ends_at.is.null,starts_at.gte.' + earliest.toISOString() + ')')
          .order('starts_at', { ascending: true })
          .limit(limit);
      },
      function (rows) {
        const f = from.getTime();
        const t = to.getTime();
        return rows.map(mapEvent).filter(function (ev) { return overlapsWindow(ev, f, t); });
      });
  }

  // Raw habit_logs for the account since `days` ago, read in pages so PostgREST's
  // 1000-row limit cannot silently truncate streaks. Fails loudly past MAX_LOG_PAGES.
  async function listHabitLogs(ctx, opts) {
    const problem = validate(ctx, { user: true, account: true });
    if (problem) return fail(problem, 'context');
    const c = window.OrvianSupabase && OrvianSupabase.getClient();
    if (!c) return fail('Supabase client library not loaded', 'client');
    const o = opts || {};
    const days = clamp(o.days, 1, HABIT_LOOKBACK_DAYS, 90);
    const since = dateKey(addDays(startOfDay(new Date()), -days));
    const rows = [];
    try {
      for (let page = 0; page < MAX_LOG_PAGES; page++) {
        const from = page * PAGE_SIZE;
        const res = await c.from('habit_logs')
          .select('habit_id, log_date')
          .eq('account_id', ctx.accountId)
          .gte('log_date', since)
          .order('log_date', { ascending: false })
          .order('id', { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (res.error) return fail(res.error.message, res.error.code || null);
        const batch = res.data || [];
        for (let i = 0; i < batch.length; i++) {
          rows.push({ habitId: batch[i].habit_id, logDate: batch[i].log_date });
        }
        if (batch.length < PAGE_SIZE) return ok(rows);
      }
    } catch (e) {
      return fail(e && e.message ? e.message : 'Unexpected error', 'exception');
    }
    return fail('Habit history is too large to load completely; streaks were not calculated', 'limit');
  }

  // Pages through habits in a stable order. which: 'active' (default, non-archived), 'archived' or 'all'.
  // Fails explicitly if it cannot finish.
  async function fetchAllHabits(ctx, which) {
    which = which || 'active';
    const problem = validate(ctx, { user: true, account: true });
    if (problem) return fail(problem, 'context');
    const c = window.OrvianSupabase && OrvianSupabase.getClient();
    if (!c) return fail('Supabase client library not loaded', 'client');
    const rows = [];
    try {
      for (let page = 0; page < MAX_LOG_PAGES; page++) {
        const from = page * PAGE_SIZE;
        let q = c.from('habits')
          .select('id, name, description, archived')
          .eq('account_id', ctx.accountId);
        if (which !== 'all') q = q.eq('archived', which === 'archived');
        const res = await q
          .order('name', { ascending: true })
          .order('id', { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (res.error) return fail(res.error.message, res.error.code || null);
        const batch = res.data || [];
        for (let i = 0; i < batch.length; i++) rows.push(batch[i]);
        if (batch.length < PAGE_SIZE) return ok(rows);
      }
    } catch (e) {
      return fail(e && e.message ? e.message : 'Unexpected error', 'exception');
    }
    return fail('Habit list is too large to load completely; habits were not returned', 'limit');
  }

  // Active (non-archived) habits with streak and doneToday derived from habit_logs.
  async function listHabits(ctx) {
    const habits = await fetchAllHabits(ctx);
    if (habits.error) return habits;
    if (habits.data.length === 0) return ok([]);
    const logs = await listHabitLogs(ctx, { days: HABIT_LOOKBACK_DAYS });
    if (logs.error) return logs;
    return ok(buildHabits(habits.data, logs.data));
  }

  // ---- Habits & Routines (writes and the management list). The habits table has no frequency or schedule
  // columns, so none is stored. Completion is one habit_logs row per habit per local day; log_date is set explicitly.
  const HABIT_NAME_MAX = 160;
  const HABIT_DESC_MAX = 1000;
  const HABIT_COLUMNS = 'id, name, description, archived';

  // Returns { error } or { value }. The name is trimmed and whitespace-collapsed.
  function habitFields(input) {
    const src = input || {};
    const name = String(src.name == null ? '' : src.name).replace(/\s+/g, ' ').trim();
    if (!name) return { error: 'Enter a habit name.' };
    if (name.length > HABIT_NAME_MAX) return { error: 'The habit name must be 160 characters or fewer.' };
    const description = String(src.description == null ? '' : src.description).trim();
    if (description.length > HABIT_DESC_MAX) return { error: 'The description must be 1000 characters or fewer.' };
    return { value: { name: name, description: description || null } };
  }

  function mapHabitRow(r) {
    return { id: r.id, name: r.name, description: r.description || '', archived: !!r.archived, streak: 0, doneToday: false };
  }

  function habitMissing(res) {
    if (!res.error && !res.data) return fail('This habit no longer exists.', 'missing');
    return res;
  }

  // Every habit in the account (active and archived) with streak and doneToday. Used by the Habits view.
  async function listManagedHabits(ctx) {
    const habits = await fetchAllHabits(ctx, 'all');
    if (habits.error) return habits;
    if (habits.data.length === 0) return ok([]);
    const logs = await listHabitLogs(ctx, { days: HABIT_LOOKBACK_DAYS });
    if (logs.error) return logs;
    return ok(buildHabits(habits.data, logs.data));
  }

  function createHabit(ctx, input) {
    const f = habitFields(input);
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('habits')
          .insert(Object.assign({ account_id: ctx.accountId, created_by: ctx.userId, archived: false }, f.value))
          .select(HABIT_COLUMNS).single();
      }, mapHabitRow).then(afterWrite(ctx, 'habits'));
  }

  // Edits name and description only. Archive state is changed by setHabitArchived.
  function updateHabit(ctx, id, input) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid habit', 'context'));
    const f = habitFields(input);
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('habits').update(f.value)
          .eq('account_id', ctx.accountId).eq('id', id)
          .select(HABIT_COLUMNS).maybeSingle();
      }, function (r) { return r ? mapHabitRow(r) : null; })
      .then(habitMissing).then(afterWrite(ctx, 'habits'));
  }

  // Archived habits leave the daily totals. Their logs are kept, so streaks resume when restored.
  function setHabitArchived(ctx, id, archived) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid habit', 'context'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('habits').update({ archived: archived === true })
          .eq('account_id', ctx.accountId).eq('id', id)
          .select(HABIT_COLUMNS).maybeSingle();
      }, function (r) { return r ? mapHabitRow(r) : null; })
      .then(habitMissing).then(afterWrite(ctx, 'habits'));
  }

  // Completion history is removed by the database (habit_logs references habits ON DELETE CASCADE).
  function deleteHabit(ctx, id) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid habit', 'context'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('habits').delete().eq('account_id', ctx.accountId).eq('id', id).select('id');
      }, function (rows) { return rows && rows.length ? { id: id } : null; })
      .then(habitMissing).then(afterWrite(ctx, 'habits'));
  }

  // Marks a habit done for a local day (YYYY-MM-DD), or undoes it for that day. A duplicate mark (23505,
  // already done) counts as success. Undo removes that day's log if it exists, so repeating it is safe.
  function setHabitDone(ctx, habitId, day, done) {
    if (!UUID_RE.test(String(habitId || ''))) return Promise.resolve(fail('Invalid habit', 'context'));
    if (!isDayKey(day)) return Promise.resolve(fail('Choose a valid day', 'validation'));
    const isDone = done === true;
    const result = { habitId: habitId, logDate: day, done: isDone };
    return run(ctx, { account: true },
      function (c) {
        if (isDone) {
          return c.from('habit_logs')
            .insert({ account_id: ctx.accountId, habit_id: habitId, log_date: day, created_by: ctx.userId })
            .select('id').maybeSingle();
        }
        return c.from('habit_logs').delete()
          .eq('account_id', ctx.accountId).eq('habit_id', habitId).eq('log_date', day).select('id');
      }, function () { return result; })
      .then(function (res) {
        if (res.error && isDone && res.error.code === '23505') return ok(result);
        return res;
      })
      .then(afterWrite(ctx, 'habits'));
  }

  // status: 'active' (default), 'achieved', 'abandoned' or 'all'.
  function listGoals(ctx, opts) {
    const o = opts || {};
    const limit = clamp(o.limit, 1, 200, 50);
    const status = o.status === undefined ? 'active' : o.status;
    return run(ctx, { account: true },
      function (c) {
        let q = c.from('goals')
          .select(GOAL_COLUMNS)
          .eq('account_id', ctx.accountId);
        // Archived goals are hidden unless archived: true is requested.
        q = o.archived === true ? q.not('archived_at', 'is', null) : q.is('archived_at', null);
        if (status !== 'all') q = q.eq('status', status);
        return q.order('target_date', { ascending: true, nullsFirst: false })
          .order('created_at', { ascending: false })
          .limit(limit);
      },
      function (rows) { return rows.map(mapGoal); });
  }

  // ---- Goals and milestones (Stage B, Step 2). Goal progress and milestone completion are separate. ----
  const GOAL_COLUMNS = 'id, title, description, target_date, progress, status, project_id, archived_at, created_at, updated_at';
  const GOAL_STATUSES = ['active', 'achieved', 'abandoned'];
  const GOAL_TITLE_MAX = 200;
  const GOAL_DESC_MAX = 5000;
  const MILESTONE_TITLE_MAX = 200;
  const MILESTONE_COLUMNS = 'id, goal_id, title, due_date, completed_at, sort_order, created_at, updated_at';

  // Returns null when empty, the YYYY-MM-DD key when valid, or undefined when invalid.
  function dayKeyField(raw) {
    const s = raw == null ? '' : String(raw).trim();
    if (!s) return null;
    if (!DATE_KEY_RE.test(s) || dateKey(parseDay(s)) !== s) return undefined;
    return s;
  }

  function goalFields(input) {
    const src = input || {};
    const title = String(src.title == null ? '' : src.title).trim();
    if (!title) return { error: 'Enter a goal title.' };
    if (title.length > GOAL_TITLE_MAX) return { error: 'The goal title must be 200 characters or fewer.' };
    const description = String(src.description == null ? '' : src.description).trim();
    if (description.length > GOAL_DESC_MAX) return { error: 'The description must be 5000 characters or fewer.' };
    const targetDate = dayKeyField(src.targetDate);
    if (targetDate === undefined) return { error: 'Enter a valid target date.' };
    const progRaw = src.progress == null || src.progress === '' ? 0 : Number(src.progress);
    if (!isFinite(progRaw) || progRaw !== Math.floor(progRaw) || progRaw < 0 || progRaw > 100) {
      return { error: 'Progress must be a whole number from 0 to 100.' };
    }
    const status = src.status == null || src.status === '' ? 'active' : String(src.status);
    if (GOAL_STATUSES.indexOf(status) === -1) return { error: 'Choose a valid status.' };
    return { value: { title: title, description: description || null, target_date: targetDate, progress: progRaw, status: status } };
  }

  function goalMissing(res) {
    if (!res.error && !res.data) return fail('This goal no longer exists.', 'missing');
    return res;
  }

  function createGoal(ctx, input) {
    const f = goalFields(input);
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('goals')
          .insert(Object.assign({ account_id: ctx.accountId, created_by: ctx.userId, archived_at: null }, f.value))
          .select(GOAL_COLUMNS).single();
      }, mapGoal).then(afterWrite(ctx, 'goals'));
  }

  // Updates the fields. The stored status is kept unless input.status is given.
  function updateGoal(ctx, id, input) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid goal', 'context'));
    const f = goalFields(input);
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    const value = Object.assign({}, f.value);
    if (!input || input.status === undefined) delete value.status;
    return run(ctx, { account: true },
      function (c) {
        return c.from('goals')
          .update(value)
          .eq('account_id', ctx.accountId)
          .eq('id', id)
          .select(GOAL_COLUMNS).maybeSingle();
      }, function (r) { return r ? mapGoal(r) : null; })
      .then(goalMissing)
      .then(afterWrite(ctx, 'goals'));
  }

  // archived_at is set or cleared. Status is not changed.
  function setGoalArchived(ctx, id, archived) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid goal', 'context'));
    const stamp = archived ? new Date().toISOString() : null;
    return run(ctx, { account: true },
      function (c) {
        return c.from('goals')
          .update({ archived_at: stamp })
          .eq('account_id', ctx.accountId)
          .eq('id', id)
          .select(GOAL_COLUMNS).maybeSingle();
      }, function (r) { return r ? mapGoal(r) : null; })
      .then(goalMissing)
      .then(afterWrite(ctx, 'goals'));
  }

  function archiveGoal(ctx, id) { return setGoalArchived(ctx, id, true); }
  function restoreGoal(ctx, id) { return setGoalArchived(ctx, id, false); }

  // Milestones are removed by the database when their goal is deleted (composite FK, on delete cascade).
  function deleteGoal(ctx, id) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid goal', 'context'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('goals').delete().eq('account_id', ctx.accountId).eq('id', id).select('id');
      }, function (rows) { return rows && rows.length ? { id: id } : null; })
      .then(goalMissing)
      .then(afterWrite(ctx, 'goals'));
  }

  function mapMilestone(r) {
    return {
      id: r.id,
      goalId: r.goal_id,
      title: r.title,
      dueDate: r.due_date || null,
      done: r.completed_at != null,
      completedAt: r.completed_at || null,
      sortOrder: r.sort_order || 0,
      createdAt: r.created_at || null,
      updatedAt: r.updated_at || null
    };
  }

  function milestoneFields(input) {
    const src = input || {};
    const title = String(src.title == null ? '' : src.title).trim();
    if (!title) return { error: 'Enter a milestone title.' };
    if (title.length > MILESTONE_TITLE_MAX) return { error: 'The milestone title must be 200 characters or fewer.' };
    const dueDate = dayKeyField(src.dueDate);
    if (dueDate === undefined) return { error: 'Enter a valid due date.' };
    return { value: { title: title, due_date: dueDate } };
  }

  // With opts.goalId: milestones of one goal. Without it: every milestone of the account (capped).
  function listGoalMilestones(ctx, opts) {
    const o = opts || {};
    const limit = clamp(o.limit, 1, 1000, 500);
    const goalId = o.goalId || null;
    if (goalId && !UUID_RE.test(String(goalId))) return Promise.resolve(fail('Invalid goal', 'context'));
    return run(ctx, { account: true },
      function (c) {
        let q = c.from('goal_milestones')
          .select(MILESTONE_COLUMNS)
          .eq('account_id', ctx.accountId);
        if (goalId) q = q.eq('goal_id', goalId);
        return q.order('due_date', { ascending: true, nullsFirst: false })
          .order('created_at', { ascending: true })
          .limit(limit);
      },
      function (rows) { return rows.map(mapMilestone); });
  }

  function createGoalMilestone(ctx, goalId, input) {
    if (!UUID_RE.test(String(goalId || ''))) return Promise.resolve(fail('Invalid goal', 'context'));
    const f = milestoneFields(input);
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('goal_milestones')
          .insert(Object.assign({
            account_id: ctx.accountId,
            goal_id: goalId,
            created_by: ctx.userId,
            completed_at: null
          }, f.value))
          .select(MILESTONE_COLUMNS).single();
      }, mapMilestone).then(afterWrite(ctx, 'goals'));
  }

  // Edits title and due date only. Completion is changed by setGoalMilestoneDone.
  function updateGoalMilestone(ctx, id, input) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid milestone', 'context'));
    const f = milestoneFields(input);
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('goal_milestones')
          .update(f.value)
          .eq('account_id', ctx.accountId)
          .eq('id', id)
          .select(MILESTONE_COLUMNS).maybeSingle();
      }, function (r) { return r ? mapMilestone(r) : null; })
      .then(milestoneMissing)
      .then(afterWrite(ctx, 'goals'));
  }

  // completed_at is set when done is true and cleared when false.
  function setGoalMilestoneDone(ctx, id, done) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid milestone', 'context'));
    const isDone = done === true;
    const stamp = isDone ? new Date().toISOString() : null;
    return run(ctx, { account: true },
      function (c) {
        return c.from('goal_milestones')
          .update({ completed_at: stamp })
          .eq('account_id', ctx.accountId)
          .eq('id', id)
          .select(MILESTONE_COLUMNS).maybeSingle();
      }, function (r) { return r ? mapMilestone(r) : null; })
      .then(milestoneMissing)
      .then(afterWrite(ctx, 'goals'));
  }

  function deleteGoalMilestone(ctx, id) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid milestone', 'context'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('goal_milestones').delete().eq('account_id', ctx.accountId).eq('id', id).select('id');
      }, function (rows) { return rows && rows.length ? { id: id } : null; })
      .then(milestoneMissing)
      .then(afterWrite(ctx, 'goals'));
  }

  function milestoneMissing(res) {
    if (!res.error && !res.data) return fail('This milestone no longer exists.', 'missing');
    return res;
  }

  // ---- Calendar events. Times are local. All-day events store local midnight at start and an exclusive end. ----
  const EVENT_COLUMNS = 'id, title, description, location, starts_at, ends_at, all_day, category, color, created_at, updated_at';
  const EVENT_TITLE_MAX = 300;
  const EVENT_LOCATION_MAX = 300;
  const EVENT_DESC_MAX = 5000;
  const EVENT_CATEGORY_MAX = 60;
  const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  const COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

  function dayAt(key, time) {
    const p = key.split('-').map(Number);
    const t = time ? time.split(':').map(Number) : [0, 0];
    return new Date(p[0], p[1] - 1, p[2], t[0], t[1]);
  }

  // Returns { error } or { value } using database column names.
  // Timed: end optional (NULL = instant). All-day: start date optional end date (NULL = one day); stored end is exclusive.
  function eventFields(input) {
    const src = input || {};
    const text = function (v) { return String(v == null ? '' : v).trim(); };
    const title = text(src.title);
    if (!title) return { error: 'Enter an event title.' };
    if (title.length > EVENT_TITLE_MAX) return { error: 'The event title must be 300 characters or fewer.' };
    const description = text(src.description);
    if (description.length > EVENT_DESC_MAX) return { error: 'The description must be 5000 characters or fewer.' };
    const location = text(src.location);
    if (location.length > EVENT_LOCATION_MAX) return { error: 'The location must be 300 characters or fewer.' };
    const category = text(src.category);
    if (category.length > EVENT_CATEGORY_MAX) return { error: 'The category must be 60 characters or fewer.' };
    const color = text(src.color);
    if (color && !COLOR_RE.test(color)) return { error: 'Choose a valid colour.' };
    const allDay = src.allDay === true;
    const startDate = dayKeyField(src.startDate);
    if (!startDate) return { error: 'Enter a valid start date.' };
    const endDate = dayKeyField(src.endDate);
    if (endDate === undefined) return { error: 'Enter a valid end date.' };

    let start;
    let end = null;
    if (allDay) {
      start = dayAt(startDate);
      if (endDate) {
        if (endDate < startDate) return { error: 'The end date must be on or after the start date.' };
        end = dayAt(endDate);
        end.setDate(end.getDate() + 1); // exclusive: midnight after the last day
      }
    } else {
      const startTime = text(src.startTime);
      if (!TIME_RE.test(startTime)) return { error: 'Enter a valid start time.' };
      start = dayAt(startDate, startTime);
      const endTime = text(src.endTime);
      if (endTime) {
        if (!TIME_RE.test(endTime)) return { error: 'Enter a valid end time.' };
        end = dayAt(endDate || startDate, endTime);
        if (end.getTime() < start.getTime()) return { error: 'The end must be on or after the start.' };
      } else if (endDate) {
        return { error: 'Enter an end time, or clear the end date.' };
      }
    }

    return {
      value: {
        title: title,
        description: description || null,
        location: location || null,
        category: category || null,
        color: color || null,
        all_day: allDay,
        starts_at: start.toISOString(),
        ends_at: end ? end.toISOString() : null
      }
    };
  }

  function eventMissing(res) {
    if (!res.error && !res.data) return fail('This event no longer exists.', 'missing');
    return res;
  }

  function createEvent(ctx, input) {
    const f = eventFields(input);
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('events')
          .insert(Object.assign({ account_id: ctx.accountId, created_by: ctx.userId }, f.value))
          .select(EVENT_COLUMNS).single();
      }, mapEvent).then(afterWrite(ctx, 'events'));
  }

  function updateEvent(ctx, id, input) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid event', 'context'));
    const f = eventFields(input);
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('events')
          .update(f.value)
          .eq('account_id', ctx.accountId)
          .eq('id', id)
          .select(EVENT_COLUMNS).maybeSingle();
      }, function (r) { return r ? mapEvent(r) : null; })
      .then(eventMissing)
      .then(afterWrite(ctx, 'events'));
  }

  function deleteEvent(ctx, id) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid event', 'context'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('events').delete().eq('account_id', ctx.accountId).eq('id', id).select('id');
      }, function (rows) { return rows && rows.length ? { id: id } : null; })
      .then(eventMissing)
      .then(afterWrite(ctx, 'events'));
  }

  function listNotes(ctx, opts) {
    const limit = clamp(opts && opts.limit, 1, 100, 20);
    return run(ctx, { account: true },
      function (c) {
        return c.from('notes')
          .select('id, title, body, created_at, updated_at')
          .eq('account_id', ctx.accountId)
          .order('updated_at', { ascending: false })
          .limit(limit);
      },
      function (rows) { return rows.map(mapNote); });
  }

  // ---- Change notifications: writes emit after success so listeners never refresh from a failed change ----
  const changeListeners = [];

  function onChange(fn) {
    changeListeners.push(fn);
    return function () {
      const i = changeListeners.indexOf(fn);
      if (i !== -1) changeListeners.splice(i, 1);
    };
  }

  function emitChange(scope, accountId) {
    changeListeners.slice().forEach(function (fn) {
      try { fn({ scope: scope, accountId: accountId }); } catch (e) { console.error(e); }
    });
  }

  function afterWrite(ctx, scope) {
    return function (res) {
      if (!res.error) emitChange(scope, ctx.accountId);
      return res;
    };
  }

  // ---- Note writes. RLS still checks membership on the server. ----
  const NOTE_COLUMNS = 'id, title, body, created_at, updated_at';
  const NOTE_TITLE_MAX = 300;

  function noteFields(input) {
    const src = input || {};
    const title = String(src.title == null ? '' : src.title).trim().slice(0, NOTE_TITLE_MAX) || 'Untitled';
    return { title: title, body: OrvianRichText.sanitize(src.body == null ? '' : src.body) };
  }

  function createNote(ctx, input) {
    const f = noteFields(input);
    return run(ctx, { account: true },
      function (c) {
        return c.from('notes')
          .insert({ account_id: ctx.accountId, title: f.title, body: f.body, created_by: ctx.userId })
          .select(NOTE_COLUMNS).single();
      }, mapNote).then(afterWrite(ctx, 'notes'));
  }

  function updateNote(ctx, id, input) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid note', 'context'));
    const f = noteFields(input);
    return run(ctx, { account: true },
      function (c) {
        return c.from('notes')
          .update({ title: f.title, body: f.body })
          .eq('account_id', ctx.accountId)
          .eq('id', id)
          .select(NOTE_COLUMNS).maybeSingle();
      }, function (r) { return r ? mapNote(r) : null; })
      .then(function (res) {
        if (!res.error && !res.data) return fail('This note no longer exists.', 'missing');
        return res;
      })
      .then(afterWrite(ctx, 'notes'));
  }

  function deleteNote(ctx, id) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid note', 'context'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('notes').delete().eq('account_id', ctx.accountId).eq('id', id).select('id');
      }, function (rows) { return rows && rows.length ? { id: id } : null; })
      .then(function (res) {
        if (!res.error && !res.data) return fail('This note no longer exists.', 'missing');
        return res;
      })
      .then(afterWrite(ctx, 'notes'));
  }

  // ---- Journal (Stage C1): private entries. One row per entry, visible only to its author (RLS). ----
  // Tags and mood (Stage C2) need migration 0004. Until it is applied, JOURNAL_EXTENDED stays false and the
  // journal uses only the original columns. Set it to true after the migration runs successfully.
  const JOURNAL_EXTENDED = true;
  const JOURNAL_COLUMNS = 'id, title, body, entry_date, created_at, updated_at';
  const JOURNAL_MOODS = ['great', 'good', 'okay', 'low', 'rough'];
  const JOURNAL_TAG_MAX = 30;
  const JOURNAL_TAGS_MAX = 20;
  const JOURNAL_TAG_RE = /^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u;
  const JOURNAL_TITLE_MAX = 200;
  const JOURNAL_BODY_MAX = 100000;
  const JOURNAL_LIST_MAX = 1000;

  function isDayKey(s) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && dateKey(parseDay(s)) === s;
  }

  function journalSelect() {
    return JOURNAL_EXTENDED ? JOURNAL_COLUMNS + ', mood, journal_entry_tags(tag)' : JOURNAL_COLUMNS;
  }

  function mapJournal(r) {
    return {
      id: r.id,
      title: r.title || '',
      body: r.body || '',
      entryDate: r.entry_date,
      mood: r.mood || null,
      tags: Array.isArray(r.journal_entry_tags) ? r.journal_entry_tags.map(function (t) { return t.tag; }).sort() : [],
      createdAt: r.created_at || null,
      updatedAt: r.updated_at || null
    };
  }

  // Replaces an entry's tags after its row is saved. Each step is idempotent, so a retry is safe.
  // If only the tags fail, the entry is still returned (with tagsError), so the caller never creates a duplicate.
  function withTags(ctx, res, tags) {
    if (res.error || !res.data || !tags || !JOURNAL_EXTENDED) return res;
    const c = window.OrvianSupabase && OrvianSupabase.getClient();
    if (!c) return fail('Supabase client library not loaded', 'client');
    return syncJournalTags(c, ctx, res.data.id, tags).then(function (message) {
      if (message) return { data: Object.assign({}, res.data), error: null, tagsError: message };
      return { data: Object.assign({}, res.data, { tags: tags.slice() }), error: null };
    });
  }

  // Adds missing tags, then removes tags no longer wanted. Returns an error message or null.
  async function syncJournalTags(c, ctx, entryId, tags) {
    try {
      const cur = await c.from('journal_entry_tags').select('id, tag')
        .eq('account_id', ctx.accountId).eq('user_id', ctx.userId).eq('entry_id', entryId);
      if (cur.error) return cur.error.message;
      const rows = cur.data || [];
      const have = rows.map(function (r) { return r.tag; });
      const add = tags.filter(function (t) { return have.indexOf(t) === -1; }).map(function (t) {
        return { entry_id: entryId, account_id: ctx.accountId, user_id: ctx.userId, tag: t };
      });
      if (add.length) {
        const ins = await c.from('journal_entry_tags').insert(add);
        if (ins.error) return ins.error.message;
      }
      const drop = rows.filter(function (r) { return tags.indexOf(r.tag) === -1; }).map(function (r) { return r.id; });
      if (drop.length) {
        const del = await c.from('journal_entry_tags').delete()
          .eq('account_id', ctx.accountId).eq('user_id', ctx.userId).in('id', drop);
        if (del.error) return del.error.message;
      }
      return null;
    } catch (e) {
      return e && e.message ? e.message : 'Unexpected error';
    }
  }

  // Trims, lowercases and checks tags. Returns { error } or { value: [tags] }.
  function normalizeTags(list) {
    const out = [];
    const raw = Array.isArray(list) ? list : [];
    for (let i = 0; i < raw.length; i++) {
      const s = String(raw[i] == null ? '' : raw[i]).replace(/\s+/g, ' ').trim().toLowerCase();
      if (!s) continue;
      if (s.length > JOURNAL_TAG_MAX || !JOURNAL_TAG_RE.test(s)) {
        return { error: 'Tags use letters, numbers, spaces, hyphens or underscores, up to ' + JOURNAL_TAG_MAX + ' characters' };
      }
      if (out.indexOf(s) === -1) out.push(s);
    }
    if (out.length > JOURNAL_TAGS_MAX) return { error: 'Use up to ' + JOURNAL_TAGS_MAX + ' tags per entry' };
    return { value: out };
  }

  // Returns { error } or { value, tags }. mood and tags are only set when the caller sends them, so an update
  // without them leaves the stored values alone.
  function journalFields(input) {
    const src = input || {};
    const title = String(src.title == null ? '' : src.title).trim();
    const body = String(src.body == null ? '' : src.body);
    const entryDate = String(src.entryDate || '');
    if (title.length > JOURNAL_TITLE_MAX) return { error: 'Title must be ' + JOURNAL_TITLE_MAX + ' characters or fewer' };
    if (body.length > JOURNAL_BODY_MAX) return { error: 'This entry is too long' };
    if (!isDayKey(entryDate)) return { error: 'Choose a valid date' };
    const out = { title: title || null, body: body, entry_date: entryDate };
    if (JOURNAL_EXTENDED && src.mood !== undefined) {
      const mood = src.mood == null || src.mood === '' ? null : String(src.mood);
      if (mood && JOURNAL_MOODS.indexOf(mood) === -1) return { error: 'Choose a valid mood' };
      out.mood = mood;
    }
    let tags;
    if (JOURNAL_EXTENDED && Array.isArray(src.tags)) {
      const t = normalizeTags(src.tags);
      if (t.error) return { error: t.error };
      tags = t.value;
    }
    return { value: out, tags: tags };
  }

  function journalMissing(res) {
    if (!res.error && !res.data) return fail('This entry no longer exists.', 'missing');
    return res;
  }

  // Entries for the active account and the signed-in author, newest day first.
  function listJournalEntries(ctx, opts) {
    const limit = clamp(opts && opts.limit, 1, JOURNAL_LIST_MAX, 500);
    return run(ctx, { account: true },
      function (c) {
        return c.from('journal_entries')
          .select(journalSelect())
          .eq('account_id', ctx.accountId)
          .eq('user_id', ctx.userId)
          .order('entry_date', { ascending: false })
          .order('created_at', { ascending: false })
          .limit(limit);
      }, function (rows) { return rows.map(mapJournal); });
  }

  function createJournalEntry(ctx, input) {
    const f = journalFields(input);
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('journal_entries')
          .insert(Object.assign({ account_id: ctx.accountId, user_id: ctx.userId }, f.value))
          .select(journalSelect()).single();
      }, mapJournal)
      .then(function (res) { return withTags(ctx, res, f.tags); })
      .then(afterWrite(ctx, 'journal'));
  }

  function updateJournalEntry(ctx, id, input) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid entry', 'context'));
    const f = journalFields(input);
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('journal_entries')
          .update(f.value)
          .eq('account_id', ctx.accountId)
          .eq('user_id', ctx.userId)
          .eq('id', id)
          .select(journalSelect()).maybeSingle();
      }, function (r) { return r ? mapJournal(r) : null; })
      .then(journalMissing)
      .then(function (res) { return withTags(ctx, res, f.tags); })
      .then(afterWrite(ctx, 'journal'));
  }

  function deleteJournalEntry(ctx, id) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid entry', 'context'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('journal_entries').delete().eq('account_id', ctx.accountId).eq('user_id', ctx.userId).eq('id', id).select('id');
      }, function (rows) { return rows && rows.length ? { id: id } : null; })
      .then(function (res) {
        if (!res.error && !res.data) return fail('This entry no longer exists.', 'missing');
        return res;
      })
      .then(afterWrite(ctx, 'journal'));
  }

  // ---- Files & Documents (migration 0005_files_hub_r2). Folders: file_folders. Files: files rows plus the private
  // Storage bucket "files". Objects are stored at <accountId>/<uploadUuid>/<filename>. Failures return a code and a
  // safe message; the Files view maps codes to friendly text and never shows raw database or storage messages.
  const FILE_BUCKET = 'files';
  const FILE_MAX_BYTES = 52428800;
  const FILE_NAME_MAX = 255;
  const FOLDER_NAME_MAX = 120;
  const FILE_URL_SECONDS = 300;
  const FILE_LIST_MAX = 1000;
  const FILE_MIME_TYPES = {
    'application/pdf': 'pdf',
    'application/msword': 'document',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'document',
    'application/vnd.ms-excel': 'spreadsheet',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'spreadsheet',
    'application/vnd.ms-powerpoint': 'presentation',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'presentation',
    'text/plain': 'text',
    'text/csv': 'spreadsheet',
    'image/jpeg': 'image',
    'image/png': 'image',
    'image/webp': 'image'
  };
  const FILE_FOLDER_COLUMNS = 'id, parent_id, name, created_at, updated_at';
  const FILE_COLUMNS = 'id, folder_id, name, storage_path, mime_type, size_bytes, file_type, is_starred, created_at, updated_at';

  function newUuid() {
    if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, function (x) { return x.toString(16).padStart(2, '0'); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  function clientOrNull() { return (window.OrvianSupabase && OrvianSupabase.getClient()) || null; }

  // A stored object path must sit inside the active account's folder.
  function ownFilePath(ctx, path) {
    return typeof path === 'string' && path.length <= 1024 && path.indexOf(ctx.accountId + '/') === 0 && path.indexOf('..') === -1;
  }

  // Object key segment: safe characters only, never empty, '.' or '..'. The display name is kept in files.name.
  function storageSafeName(name) {
    let s = String(name).replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 180);
    if (!s || /^\.+$/.test(s)) s = 'file';
    return s;
  }

  function mimeType(mime) {
    return Object.prototype.hasOwnProperty.call(FILE_MIME_TYPES, mime) ? FILE_MIME_TYPES[mime] : null;
  }

  function isStorageConflict(err) {
    const text = String((err && err.message) || '').toLowerCase();
    return String((err && err.statusCode) || '') === '409' || text.indexOf('already exists') !== -1 || text.indexOf('duplicate') !== -1;
  }

  function nameOf(raw, max, noun) {
    const name = String(raw == null ? '' : raw).trim();
    if (!name) return { error: 'Enter a ' + noun + ' name.' };
    if (name.length > max) return { error: 'The ' + noun + ' name must be ' + max + ' characters or fewer.' };
    if (/[\/\\\u0000-\u001f]/.test(name)) return { error: 'The ' + noun + ' name cannot contain slashes or control characters.' };
    return { value: name };
  }

  function fileMissing(what) {
    return function (res) {
      if (!res.error && !res.data) return fail('This ' + what + ' no longer exists.', 'missing');
      return res;
    };
  }

  function mapFolder(r) {
    return { id: r.id, parentId: r.parent_id || null, name: r.name, createdAt: r.created_at || null, updatedAt: r.updated_at || null };
  }

  function mapFile(r) {
    return {
      id: r.id,
      folderId: r.folder_id || null,
      name: r.name,
      storagePath: r.storage_path,
      mimeType: r.mime_type || '',
      sizeBytes: r.size_bytes == null ? null : Number(r.size_bytes),
      fileType: r.file_type || 'other',
      isStarred: !!r.is_starred,
      createdAt: r.created_at || null,
      updatedAt: r.updated_at || null
    };
  }

  function listFolders(ctx) {
    return run(ctx, { account: true },
      function (c) {
        return c.from('file_folders').select(FILE_FOLDER_COLUMNS)
          .eq('account_id', ctx.accountId)
          .order('name', { ascending: true })
          .limit(FILE_LIST_MAX);
      }, function (rows) { return rows.map(mapFolder); });
  }

  // Newest first. Reads one extra row so the view can tell when the list was cut short.
  function listFiles(ctx) {
    return run(ctx, { account: true },
      function (c) {
        return c.from('files').select(FILE_COLUMNS)
          .eq('account_id', ctx.accountId)
          .order('updated_at', { ascending: false })
          .limit(FILE_LIST_MAX + 1);
      }, function (rows) {
        return { rows: rows.slice(0, FILE_LIST_MAX).map(mapFile), truncated: rows.length > FILE_LIST_MAX };
      });
  }

  // parentId null creates a root folder. The database rejects duplicate sibling names (23505).
  function createFolder(ctx, name, parentId) {
    const f = nameOf(name, FOLDER_NAME_MAX, 'folder');
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    if (parentId && !UUID_RE.test(String(parentId))) return Promise.resolve(fail('Invalid folder', 'context'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('file_folders')
          .insert({ account_id: ctx.accountId, parent_id: parentId || null, name: f.value, created_by: ctx.userId })
          .select(FILE_FOLDER_COLUMNS).single();
      }, mapFolder).then(afterWrite(ctx, 'files'));
  }

  function renameFolder(ctx, id, name) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid folder', 'context'));
    const f = nameOf(name, FOLDER_NAME_MAX, 'folder');
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('file_folders').update({ name: f.value })
          .eq('account_id', ctx.accountId).eq('id', id)
          .select(FILE_FOLDER_COLUMNS).maybeSingle();
      }, function (r) { return r ? mapFolder(r) : null; })
      .then(fileMissing('folder')).then(afterWrite(ctx, 'files'));
  }

  // Moves a folder under another folder, or to the root when parentId is null. Cycles are blocked by the database.
  function moveFolder(ctx, id, parentId) {
    if (!UUID_RE.test(String(id || '')) || (parentId && !UUID_RE.test(String(parentId)))) {
      return Promise.resolve(fail('Invalid folder', 'context'));
    }
    return run(ctx, { account: true },
      function (c) {
        return c.from('file_folders').update({ parent_id: parentId || null })
          .eq('account_id', ctx.accountId).eq('id', id)
          .select(FILE_FOLDER_COLUMNS).maybeSingle();
      }, function (r) { return r ? mapFolder(r) : null; })
      .then(fileMissing('folder')).then(afterWrite(ctx, 'files'));
  }

  // Subfolders block deletion (23503). Files inside the folder are kept and their folder_id becomes NULL.
  function deleteFolder(ctx, id) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid folder', 'context'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('file_folders').delete().eq('account_id', ctx.accountId).eq('id', id).select('id');
      }, function (rows) { return rows && rows.length ? { id: id } : null; })
      .then(fileMissing('folder')).then(afterWrite(ctx, 'files'));
  }

  function renameFile(ctx, id, name) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid file', 'context'));
    const f = nameOf(name, FILE_NAME_MAX, 'file');
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('files').update({ name: f.value })
          .eq('account_id', ctx.accountId).eq('id', id)
          .select(FILE_COLUMNS).maybeSingle();
      }, function (r) { return r ? mapFile(r) : null; })
      .then(fileMissing('file')).then(afterWrite(ctx, 'files'));
  }

  function moveFile(ctx, id, folderId) {
    if (!UUID_RE.test(String(id || '')) || (folderId && !UUID_RE.test(String(folderId)))) {
      return Promise.resolve(fail('Invalid file', 'context'));
    }
    return run(ctx, { account: true },
      function (c) {
        return c.from('files').update({ folder_id: folderId || null })
          .eq('account_id', ctx.accountId).eq('id', id)
          .select(FILE_COLUMNS).maybeSingle();
      }, function (r) { return r ? mapFile(r) : null; })
      .then(fileMissing('file')).then(afterWrite(ctx, 'files'));
  }

  function setFileStarred(ctx, id, starred) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid file', 'context'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('files').update({ is_starred: starred === true })
          .eq('account_id', ctx.accountId).eq('id', id)
          .select(FILE_COLUMNS).maybeSingle();
      }, function (r) { return r ? mapFile(r) : null; })
      .then(fileMissing('file')).then(afterWrite(ctx, 'files'));
  }

  // Removes the metadata row first, so no visible row can point at a deleted object. Then removes the object.
  // If the object cannot be removed, the result is marked orphaned and the row is still gone.
  async function deleteFile(ctx, file) {
    const problem = validate(ctx, { account: true });
    if (problem) return fail(problem, 'context');
    if (!file || !UUID_RE.test(String(file.id || ''))) return fail('Invalid file', 'context');
    const c = clientOrNull();
    if (!c) return fail('Supabase client library not loaded', 'client');
    try {
      const del = await c.from('files').delete().eq('account_id', ctx.accountId).eq('id', file.id).select('id');
      if (del.error) return fail(del.error.message, del.error.code || null);
      if (!del.data || !del.data.length) return fail('This file no longer exists.', 'missing');
      let orphaned = false;
      if (ownFilePath(ctx, file.storagePath)) {
        const rm = await c.storage.from(FILE_BUCKET).remove([file.storagePath]);
        orphaned = !!rm.error;
      }
      return afterWrite(ctx, 'files')(ok({ id: file.id, orphaned: orphaned }));
    } catch (e) {
      return fail(e && e.message ? e.message : 'Unexpected error', 'exception');
    }
  }

  // Uploads one file to <accountId>/<uuid>/<name>. upsert is off, so an existing object is never replaced.
  // If the metadata insert fails, the new object is removed so no orphan is left behind.
  async function uploadFile(ctx, file, folderId) {
    const problem = validate(ctx, { account: true });
    if (problem) return fail(problem, 'context');
    if (!file) return fail('Choose a file to upload.', 'validation');
    const type = mimeType(file.type);
    if (!type) return fail('That file type is not supported. Use PDF, Word, Excel, PowerPoint, text, CSV or image files.', 'validation');
    if (!file.size) return fail('"' + file.name + '" is empty.', 'validation');
    if (file.size > FILE_MAX_BYTES) return fail('Files must be 50 MB or smaller.', 'validation');
    const nm = nameOf(file.name, FILE_NAME_MAX, 'file');
    if (nm.error) return fail(nm.error, 'validation');
    if (folderId && !UUID_RE.test(String(folderId))) return fail('Invalid folder', 'context');
    const c = clientOrNull();
    if (!c) return fail('Supabase client library not loaded', 'client');
    const path = ctx.accountId + '/' + newUuid() + '/' + storageSafeName(nm.value);
    try {
      const up = await c.storage.from(FILE_BUCKET).upload(path, file, { contentType: file.type, upsert: false, cacheControl: '3600' });
      if (up.error) return fail(up.error.message, isStorageConflict(up.error) ? 'conflict' : 'storage');
      const ins = await c.from('files').insert({
        account_id: ctx.accountId,
        folder_id: folderId || null,
        name: nm.value,
        storage_path: path,
        mime_type: file.type,
        size_bytes: file.size,
        file_type: type,
        is_starred: false,
        uploaded_by: ctx.userId
      }).select(FILE_COLUMNS).single();
      if (ins.error) {
        await c.storage.from(FILE_BUCKET).remove([path]);
        return fail(ins.error.message, ins.error.code || null);
      }
      return afterWrite(ctx, 'files')(ok(mapFile(ins.data)));
    } catch (e) {
      return fail(e && e.message ? e.message : 'Unexpected error', 'exception');
    }
  }

  // Short-lived signed URL for preview (download false) or download (download true). Bucket is private.
  function fileUrl(ctx, file, download) {
    const problem = validate(ctx, { account: true });
    if (problem) return Promise.resolve(fail(problem, 'context'));
    if (!file || !ownFilePath(ctx, file.storagePath)) return Promise.resolve(fail('This file cannot be opened.', 'context'));
    const c = clientOrNull();
    if (!c) return Promise.resolve(fail('Supabase client library not loaded', 'client'));
    const opts = download ? { download: file.name } : undefined;
    return c.storage.from(FILE_BUCKET).createSignedUrl(file.storagePath, FILE_URL_SECONDS, opts).then(function (res) {
      if (res.error) return fail(res.error.message, 'storage');
      return ok(res.data.signedUrl);
    }, function (e) { return fail(e && e.message ? e.message : 'Unexpected error', 'exception'); });
  }

  function listActivity(ctx, opts) {
    const limit = clamp(opts && opts.limit, 1, 100, 20);
    return run(ctx, { account: true },
      function (c) {
        return c.from('activity_logs')
          .select('id, action, entity_type, entity_id, metadata, created_at')
          .eq('account_id', ctx.accountId)
          .order('created_at', { ascending: false })
          .limit(limit);
      },
      function (rows) { return rows.map(mapActivity); });
  }

  // ---- Important Information Vault (migration 0006). Private to the author within the active account.
  // Never store passwords, payment cards, bank logins or authentication secrets. Not end-to-end encrypted.
  const VAULT_CATEGORIES = ['Personal', 'Important Documents', 'Emergency Information', 'Contacts', 'Home & Property', 'Other'];
  const VAULT_SORTS = ['updated', 'alpha', 'created'];
  const VAULT_TITLE_MAX = 200;
  const VAULT_DESC_MAX = 5000;
  const VAULT_NOTES_MAX = 20000;
  const VAULT_CATEGORY_MAX = 60;
  const VAULT_TAG_MAX = 30;
  const VAULT_TAGS_MAX = 20;
  const VAULT_LIST_MAX = 1000;
  const VAULT_TAG_RE = /^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u;
  const VAULT_COLUMNS = 'id, title, description, notes, category, is_pinned, pinned_at, created_at, updated_at';
  const VAULT_SELECT = VAULT_COLUMNS + ', vault_record_tags(tag)';

  function mapVaultRecord(r) {
    return {
      id: r.id,
      title: r.title || '',
      description: r.description || '',
      notes: r.notes || '',
      category: r.category || 'Other',
      tags: Array.isArray(r.vault_record_tags) ? r.vault_record_tags.map(function (t) { return t.tag; }).sort() : [],
      isPinned: r.is_pinned === true,
      pinnedAt: r.pinned_at || null,
      createdAt: r.created_at || null,
      updatedAt: r.updated_at || null
    };
  }

  function normalizeVaultTags(list) {
    const out = [];
    const raw = Array.isArray(list) ? list : [];
    for (let i = 0; i < raw.length; i++) {
      const s = String(raw[i] == null ? '' : raw[i]).replace(/\s+/g, ' ').trim().toLowerCase();
      if (!s) continue;
      if (s.length > VAULT_TAG_MAX || !VAULT_TAG_RE.test(s)) {
        return { error: 'Labels use letters, numbers, spaces, hyphens or underscores, up to 30 characters.' };
      }
      if (out.indexOf(s) === -1) out.push(s);
    }
    if (out.length > VAULT_TAGS_MAX) return { error: 'Use up to 20 labels per record.' };
    return { value: out };
  }

  // Returns { error } or { value, tags }. Pinning is changed only by setVaultPinned.
  function vaultFields(input) {
    const src = input || {};
    const text = function (v) { return String(v == null ? '' : v).trim(); };
    const title = text(src.title);
    if (!title) return { error: 'Enter a record title.' };
    if (title.length > VAULT_TITLE_MAX) return { error: 'The title must be 200 characters or fewer.' };
    const description = text(src.description);
    if (description.length > VAULT_DESC_MAX) return { error: 'The description must be 5000 characters or fewer.' };
    const notes = text(src.notes);
    if (notes.length > VAULT_NOTES_MAX) return { error: 'The notes must be 20000 characters or fewer.' };
    const category = text(src.category).replace(/\s+/g, ' ') || 'Other';
    if (category.length > VAULT_CATEGORY_MAX) return { error: 'The category must be 60 characters or fewer.' };
    const tags = normalizeVaultTags(src.tags);
    if (tags.error) return { error: tags.error };
    return { value: { title: title, description: description, notes: notes, category: category }, tags: tags.value };
  }

  function vaultMissing(res) {
    if (!res.error && !res.data) return fail('This record no longer exists.', 'missing');
    return res;
  }

  // Adds missing labels and removes labels no longer wanted. Returns a generic message or null.
  async function syncVaultTags(c, ctx, recordId, tags) {
    try {
      const cur = await c.from('vault_record_tags').select('id, tag')
        .eq('account_id', ctx.accountId).eq('user_id', ctx.userId).eq('record_id', recordId);
      if (cur.error) return 'Labels could not be read.';
      const rows = cur.data || [];
      const have = rows.map(function (r) { return r.tag; });
      const add = tags.filter(function (t) { return have.indexOf(t) === -1; }).map(function (t) {
        return { record_id: recordId, account_id: ctx.accountId, user_id: ctx.userId, tag: t };
      });
      if (add.length) {
        const ins = await c.from('vault_record_tags').insert(add);
        if (ins.error) return 'Labels could not be saved.';
      }
      const drop = rows.filter(function (r) { return tags.indexOf(r.tag) === -1; }).map(function (r) { return r.id; });
      if (drop.length) {
        const del = await c.from('vault_record_tags').delete()
          .eq('account_id', ctx.accountId).eq('user_id', ctx.userId).in('id', drop);
        if (del.error) return 'Labels could not be removed.';
      }
      return null;
    } catch (e) {
      return 'Labels could not be saved.';
    }
  }

  // Saves labels after the record row. If only labels fail, the saved record is returned with its last stored labels,
  // plus tagsError and pendingTags (the labels requested but not confirmed). On success the record is re-read so its
  // labels are the stored ones.
  function withVaultTags(ctx, res, tags) {
    if (res.error || !res.data) return res;
    const c = clientOrNull();
    if (!c) return fail('Supabase client library not loaded', 'client');
    return syncVaultTags(c, ctx, res.data.id, tags).then(function (message) {
      if (message) return { data: res.data, error: null, tagsError: message, pendingTags: tags.slice() };
      const fallback = function () { return { data: Object.assign({}, res.data, { tags: tags.slice() }), error: null }; };
      return c.from('vault_records').select(VAULT_SELECT)
        .eq('account_id', ctx.accountId)
        .eq('user_id', ctx.userId)
        .eq('id', res.data.id)
        .maybeSingle()
        .then(function (r) {
          return !r.error && r.data ? { data: mapVaultRecord(r.data), error: null } : fallback();
        }, fallback);
    });
  }

  function listVaultRecords(ctx, opts) {
    const limit = clamp(opts && opts.limit, 1, VAULT_LIST_MAX, 500);
    return run(ctx, { account: true },
      function (c) {
        return c.from('vault_records').select(VAULT_SELECT)
          .eq('account_id', ctx.accountId)
          .eq('user_id', ctx.userId)
          .order('updated_at', { ascending: false })
          .limit(limit + 1);
      },
      function (rows) {
        return { records: rows.slice(0, limit).map(mapVaultRecord), truncated: rows.length > limit };
      });
  }

  // Search, category, label and sort on records already loaded. Pure: no network access.
  function filterVaultRecords(records, opts) {
    const o = opts || {};
    const q = String(o.query || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const cat = String(o.category || '');
    const label = String(o.tag || '').trim().toLowerCase();
    const sortKey = VAULT_SORTS.indexOf(o.sort) !== -1 ? o.sort : 'updated';
    const out = (records || []).filter(function (r) {
      if (cat && r.category !== cat) return false;
      if (label && r.tags.indexOf(label) === -1) return false;
      if (!q) return true;
      return (r.title + ' ' + r.description + ' ' + r.notes + ' ' + r.category + ' ' + r.tags.join(' '))
        .toLowerCase().indexOf(q) !== -1;
    });
    const byText = function (x, y) { return x < y ? -1 : x > y ? 1 : 0; };
    out.sort(function (a, b) {
      if (sortKey === 'alpha') return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || byText(a.id, b.id);
      const key = sortKey === 'created' ? 'createdAt' : 'updatedAt';
      return byText(b[key] || '', a[key] || '') || byText(a.id, b.id);
    });
    return out;
  }

  function createVaultRecord(ctx, input) {
    const f = vaultFields(input);
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('vault_records')
          .insert(Object.assign({ account_id: ctx.accountId, user_id: ctx.userId, is_pinned: false, pinned_at: null }, f.value))
          .select(VAULT_SELECT).single();
      }, mapVaultRecord)
      .then(function (res) { return withVaultTags(ctx, res, f.tags); })
      .then(afterWrite(ctx, 'vault'));
  }

  function updateVaultRecord(ctx, id, input) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid record', 'context'));
    const f = vaultFields(input);
    if (f.error) return Promise.resolve(fail(f.error, 'validation'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('vault_records')
          .update(f.value)
          .eq('account_id', ctx.accountId)
          .eq('user_id', ctx.userId)
          .eq('id', id)
          .select(VAULT_SELECT).maybeSingle();
      }, function (r) { return r ? mapVaultRecord(r) : null; })
      .then(vaultMissing)
      .then(function (res) { return withVaultTags(ctx, res, f.tags); })
      .then(afterWrite(ctx, 'vault'));
  }

  function setVaultPinned(ctx, id, pinned) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid record', 'context'));
    const on = pinned === true;
    const stamp = on ? new Date().toISOString() : null;
    return run(ctx, { account: true },
      function (c) {
        return c.from('vault_records')
          .update({ is_pinned: on, pinned_at: stamp })
          .eq('account_id', ctx.accountId)
          .eq('user_id', ctx.userId)
          .eq('id', id)
          .select(VAULT_SELECT).maybeSingle();
      }, function (r) { return r ? mapVaultRecord(r) : null; })
      .then(vaultMissing)
      .then(afterWrite(ctx, 'vault'));
  }

  function deleteVaultRecord(ctx, id) {
    if (!UUID_RE.test(String(id || ''))) return Promise.resolve(fail('Invalid record', 'context'));
    return run(ctx, { account: true },
      function (c) {
        return c.from('vault_records').delete()
          .eq('account_id', ctx.accountId)
          .eq('user_id', ctx.userId)
          .eq('id', id)
          .select('id');
      }, function (rows) { return rows && rows.length ? { id: id } : null; })
      .then(vaultMissing)
      .then(afterWrite(ctx, 'vault'));
  }

  return {
    getProfile: getProfile,
    updateProfile: updateProfile,
    getThemePreference: getThemePreference,
    saveThemePreference: saveThemePreference,
    uploadAvatar: uploadAvatar,
    removeAvatar: removeAvatar,
    getAvatarUrl: getAvatarUrl,
    listMemberships: listMemberships,
    listTasks: listTasks,
    createTask: createTask,
    updateTask: updateTask,
    setTaskDone: setTaskDone,
    deleteTask: deleteTask,
    listEvents: listEvents,
    createEvent: createEvent,
    updateEvent: updateEvent,
    deleteEvent: deleteEvent,
    listHabits: listHabits,
    listHabitLogs: listHabitLogs,
    listManagedHabits: listManagedHabits,
    createHabit: createHabit,
    updateHabit: updateHabit,
    setHabitArchived: setHabitArchived,
    deleteHabit: deleteHabit,
    setHabitDone: setHabitDone,
    listGoals: listGoals,
    createGoal: createGoal,
    updateGoal: updateGoal,
    deleteGoal: deleteGoal,
    archiveGoal: archiveGoal,
    restoreGoal: restoreGoal,
    listGoalMilestones: listGoalMilestones,
    createGoalMilestone: createGoalMilestone,
    updateGoalMilestone: updateGoalMilestone,
    setGoalMilestoneDone: setGoalMilestoneDone,
    deleteGoalMilestone: deleteGoalMilestone,
    listNotes: listNotes,
    createNote: createNote,
    updateNote: updateNote,
    deleteNote: deleteNote,
    journalExtended: JOURNAL_EXTENDED,
    listJournalEntries: listJournalEntries,
    createJournalEntry: createJournalEntry,
    updateJournalEntry: updateJournalEntry,
    deleteJournalEntry: deleteJournalEntry,
    onChange: onChange,
    listActivity: listActivity,
    listFolders: listFolders,
    createFolder: createFolder,
    renameFolder: renameFolder,
    moveFolder: moveFolder,
    deleteFolder: deleteFolder,
    listFiles: listFiles,
    uploadFile: uploadFile,
    renameFile: renameFile,
    moveFile: moveFile,
    setFileStarred: setFileStarred,
    deleteFile: deleteFile,
    fileUrl: fileUrl,
    vaultCategories: VAULT_CATEGORIES.slice(),
    listVaultRecords: listVaultRecords,
    filterVaultRecords: filterVaultRecords,
    createVaultRecord: createVaultRecord,
    updateVaultRecord: updateVaultRecord,
    setVaultPinned: setVaultPinned,
    deleteVaultRecord: deleteVaultRecord
  };
})();
