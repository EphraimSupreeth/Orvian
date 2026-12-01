// Dashboard view: live, account-scoped data from OrvianRepository.
// The shell renders first, then each section loads on its own. Every section shows a loading,
// data, empty or error state (with Try again). Sample data is never used as a fallback.
// Results are applied only while the same user and account are still active, so responses
// from a previous account are discarded. Dates use the local day (keyOf), matching the Calendar.
window.OrvianViews = window.OrvianViews || {};

(function () {
  const esc = OrvianUI.esc;
  const card = OrvianUI.card;
  const icon = OrvianIcons.svg;
  const TASK_LIMIT = 200;
  const LIST_LIMIT = 200;
  const MILESTONE_LIMIT = 1000;
  const EVENT_DAYS = 7;
  const UPCOMING_EVENTS = 5;
  const UPCOMING_MILESTONES = 6;

  const LABEL = {
    tasks: 'today\u2019s tasks',
    events: 'today\u2019s events',
    habits: 'habits',
    goals: 'goals',
    milestones: 'upcoming milestones',
    notes: 'recent notes',
    activity: 'recent activity'
  };

  // Each source is one repository call scoped to the active account.
  const SOURCES = {
    profile: function (ctx) { return OrvianRepository.getProfile(ctx); },
    tasks: function (ctx) { return OrvianRepository.listTasks(ctx, { limit: TASK_LIMIT }); },
    events: function (ctx) { return OrvianRepository.listEvents(ctx, { days: EVENT_DAYS, limit: LIST_LIMIT }); },
    habits: function (ctx) { return OrvianRepository.listHabits(ctx); },
    goals: function (ctx) { return OrvianRepository.listGoals(ctx, { limit: LIST_LIMIT }); },
    milestones: function (ctx) { return OrvianRepository.listGoalMilestones(ctx, { limit: MILESTONE_LIMIT }); },
    notes: function (ctx) { return OrvianRepository.listNotes(ctx, { limit: 5 }); },
    activity: function (ctx) { return OrvianRepository.listActivity(ctx, { limit: 10 }); }
  };

  // Writes in one module refresh the dashboard sections they affect (activity is refreshed too).
  const REFRESH = {
    tasks: ['tasks', 'activity'],
    events: ['events', 'activity'],
    goals: ['goals', 'milestones', 'activity'],
    notes: ['notes', 'activity'],
    habits: ['habits']
  };

  let cache = {};        // key -> { status: 'loading' | 'ready' | 'error', data }
  let generation = 0;    // bumped on every mount; responses from older mounts are dropped
  let seq = 0;
  const latest = {};     // key -> latest request token (per source)

  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function keyOf(value) {
    const d = value instanceof Date ? value : new Date(value);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function todayKey() { return keyOf(new Date()); }
  function ready(key) { return !!cache[key] && cache[key].status === 'ready'; }
  function failed(key) { return !!cache[key] && cache[key].status === 'error'; }
  function rows(key) { return ready(key) ? cache[key].data : []; }
  function pct(part, whole) { return whole ? Math.round((part / whole) * 100) : 0; }
  function isValidGoal(g) {
    return typeof g.progress === 'number' && isFinite(g.progress) && g.progress >= 0 && g.progress <= 100;
  }
  function dateLabel(iso) {
    return new Date(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  }
  // dueDate is a local YYYY-MM-DD key (from the repository).
  function dayLabel(key) {
    const p = key.split('-').map(Number);
    return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  }
  function root() { return document.getElementById('view'); }
  function slot(key) {
    const r = root();
    return r ? r.querySelector('[data-slot="' + key + '"]') : null;
  }
  function empty(text) { return '<p class="muted">' + esc(text) + '</p>'; }
  function loadingHtml(key) {
    return '<p class="muted" role="status" aria-live="polite">Loading ' + LABEL[key] + '\u2026</p>';
  }
  function errorHtml(key) {
    return '<div class="auth-msg is-error" role="alert"><span>Could not load ' + LABEL[key] +
      '. Check your connection, then try again.</span> ' +
      '<button class="btn-link" type="button" data-retry="' + key + '">Try again</button></div>';
  }
  function link(route, text) {
    return '<a href="#/' + route + '">' + esc(text) + '</a>';
  }

  // ---- Derived data (all from the cached, account-scoped rows) ----
  // Events that cover a local day: they start on or before it and end on or after it (multi-day included).
  function eventsOn(key) {
    return rows('events').filter(function (e) { return e.dateKey <= key && e.lastDateKey >= key; });
  }
  function nextEvent() {
    const now = Date.now();
    return rows('events').find(function (e) { return new Date(e.startsAt).getTime() > now; }) || null;
  }
  // Short time label: time only for today, date and time otherwise. All-day events show no clock time.
  function whenLabel(e) {
    const clock = e.allDay ? 'All day' : e.time;
    return e.dateKey === todayKey() ? clock : dateLabel(e.startsAt) + ' ' + clock;
  }
  function taskDueLine(t, today) {
    if (!t.dueDate) return '';
    return t.dueDate < today
      ? 'Overdue \u00b7 ' + dayLabel(t.dueDate)
      : 'Due ' + dayLabel(t.dueDate);
  }

  // Circular progress ring. value is 0-100.
  function ring(value, label) {
    const r = 26;
    const c = 2 * Math.PI * r;
    const off = c * (1 - value / 100);
    return '<div class="ring" role="img" aria-label="' + esc(label) + ': ' + esc(value) + '%">' +
      '<svg viewBox="0 0 64 64" aria-hidden="true">' +
        '<circle class="ring-track" cx="32" cy="32" r="' + r + '"/>' +
        '<circle class="ring-bar" cx="32" cy="32" r="' + r + '" stroke-dasharray="' + c.toFixed(2) +
          '" stroke-dashoffset="' + off.toFixed(2) + '"/>' +
      '</svg>' +
      '<span class="ring-value">' + esc(value) + '%</span></div>';
  }

  function eventItem(e, withDate) {
    const clock = e.allDay ? 'All day' : e.time + (e.endTime ? '\u2013' + e.endTime : '');
    const when = withDate ? dateLabel(e.startsAt) + ' \u00b7 ' + clock : clock;
    return '<li><span class="time">' + esc(when) + '</span>' +
      '<span class="grow">' + link('calendar', e.title) +
      (e.location ? '<span class="muted block">' + esc(e.location) + '</span>' : '') + '</span></li>';
  }

  function taskItem(t, today) {
    const overdue = t.dueDate && t.dueDate < today;
    return '<li>' +
      '<span class="check"></span>' +
      '<span class="grow">' + link('tasks', t.title) +
        (t.dueDate ? '<span class="muted block">' + esc(taskDueLine(t, today)) + '</span>' : '') + '</span>' +
      '<span class="tag' + (overdue || t.priorityKey === 'high' ? ' tag-warn' : '') + '">' + esc(t.priority) + '</span></li>';
  }

  // ---- Widget renderers (called only when the section is ready) ----
  const RENDER = {
    tasks: function () {
      const today = todayKey();
      const all = rows('tasks');
      const open = all.filter(function (t) { return !t.done; });
      const overdue = open.filter(function (t) { return t.dueDate && t.dueDate < today; });
      const dueToday = open.filter(function (t) { return t.dueDate === today; });
      const completed = all.length - open.length;
      const counts = '<p class="muted">' + open.length + ' pending \u00b7 ' + completed + ' completed' +
        (all.length >= TASK_LIMIT ? ' (first ' + TASK_LIMIT + ' loaded)' : '') + '</p>';
      if (!all.length) return counts + empty('No tasks yet.');
      if (!overdue.length && !dueToday.length) return counts + empty('Nothing due today or overdue.');
      return counts + '<ul class="list">' +
        overdue.map(function (t) { return taskItem(t, today); }).join('') +
        dueToday.map(function (t) { return taskItem(t, today); }).join('') +
      '</ul>';
    },

    events: function () {
      const today = todayKey();
      const list = eventsOn(today);
      const upcoming = rows('events').filter(function (e) { return e.dateKey > today; }).slice(0, UPCOMING_EVENTS);
      const body = list.length
        ? '<ul class="list">' + list.map(function (e) { return eventItem(e, false); }).join('') + '</ul>'
        : empty('No events scheduled today.');
      const up = upcoming.length
        ? '<p class="eyebrow">Upcoming</p><ul class="list">' + upcoming.map(function (e) { return eventItem(e, true); }).join('') + '</ul>'
        : '';
      return body + up;
    },

    habits: function () {
      const list = rows('habits');
      if (!list.length) return empty('No active habits yet.');
      const done = list.filter(function (h) { return h.doneToday; }).length;
      return '<div class="split">' + ring(pct(done, list.length), 'Habits done today') +
        '<ul class="list grow">' + list.map(function (h) {
          return '<li><span class="check ' + (h.doneToday ? 'on' : '') + '">' +
            (h.doneToday ? icon('check') : '') + '</span>' +
            '<span class="grow">' + esc(h.name) + '</span>' +
            '<span class="muted" title="Current streak">' + esc(h.streak) + 'd</span></li>';
        }).join('') + '</ul></div>';
    },

    goals: function () {
      const list = rows('goals');
      if (!list.length) return empty('No active goals yet.');
      return '<ul class="list">' + list.map(function (g) {
        const valid = isValidGoal(g);
        const meta = valid
          ? '<span class="muted">' + esc(g.progress) + '%</span>'
          : '<span class="muted">Progress unavailable</span>';
        const bar = valid
          ? '<div class="bar" role="img" aria-label="' + esc(g.title) + ' progress ' + esc(g.progress) + '%">' +
            '<span style="width:' + esc(g.progress) + '%"></span></div>'
          : '';
        return '<li class="stack"><div class="goal-row">' +
          '<div class="goal-meta"><span>' + link('goals', g.title) + '</span>' + meta + '</div>' + bar +
          (g.target ? '<span class="muted">Target: ' + esc(g.target) + '</span>' : '') +
          '</div></li>';
      }).join('') + '</ul>';
    },

    milestones: function () {
      if (!ready('goals')) return failed('goals') ? empty('Goal names are unavailable right now.') : loadingHtml('goals');
      const today = todayKey();
      const goals = {};
      rows('goals').forEach(function (g) { goals[g.id] = g; });
      // Only open milestones with a due date whose goal is active (archived goals are not in the list).
      const list = rows('milestones')
        .filter(function (m) { return !m.done && m.dueDate && goals[m.goalId]; })
        .sort(function (a, b) { return a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0; })
        .slice(0, UPCOMING_MILESTONES);
      if (!list.length) return empty('No open milestones with a due date.');
      return '<ul class="list">' + list.map(function (m) {
        const overdue = m.dueDate < today;
        return '<li><span class="grow">' + link('goals', m.title) +
          '<span class="muted block">' + esc(goals[m.goalId].title) + '</span></span>' +
          '<span class="tag' + (overdue ? ' tag-warn' : '') + '">' +
          esc((overdue ? 'Overdue \u00b7 ' : 'Due ') + dayLabel(m.dueDate)) + '</span></li>';
      }).join('') + '</ul>';
    },

    notes: function () {
      const list = rows('notes');
      if (!list.length) return empty('No notes yet.');
      return '<ul class="list">' + list.map(function (n) {
        return '<li class="stack">' + link('notes', n.title) +
          (n.excerpt ? '<span class="muted">' + esc(n.excerpt) + '</span>' : '') +
          '<time class="muted" datetime="' + esc(n.updatedAt) + '" title="' +
          esc(new Date(n.updatedAt).toLocaleString()) + '">Updated ' + esc(n.updated) + '</time></li>';
      }).join('') + '</ul>';
    },

    activity: function () {
      const list = rows('activity');
      if (!list.length) return empty('No recent activity yet.');
      return '<ul class="list">' + list.map(function (a) {
        return '<li><span class="grow">' + esc(a.text) + '</span>' +
          '<time class="muted" datetime="' + esc(a.createdAt) + '">' + esc(a.when) + '</time></li>';
      }).join('') + '</ul>';
    }
  };

  // ---- Painting: each function only touches its own slots ----
  function paintWidget(key) {
    const el = slot(key);
    if (!el) return;
    const c = cache[key] || { status: 'loading' };
    el.innerHTML = c.status === 'ready' ? RENDER[key]() : c.status === 'error' ? errorHtml(key) : loadingHtml(key);
  }

  function paintStat(slotKey, label, sources, build) {
    const el = slot(slotKey);
    if (!el) return;
    let value = '\u2026';
    let hint = 'Loading';
    if (sources.some(failed)) { value = '\u2014'; hint = 'Unavailable'; }
    else if (sources.every(ready)) { const s = build(); value = s.value; hint = s.hint; }
    el.innerHTML = '<span class="stat-label">' + esc(label) + '</span>' +
      '<span class="stat-value">' + esc(value) + '</span>' +
      '<span class="stat-hint">' + esc(hint) + '</span>';
  }

  function paintStats() {
    paintStat('stat-tasks', 'Open tasks', ['tasks'], function () {
      const tasks = rows('tasks');
      const open = tasks.filter(function (t) { return !t.done; }).length;
      const done = tasks.length - open;
      const capped = tasks.length >= TASK_LIMIT;
      return {
        value: capped ? open + '+' : String(open),
        hint: done + ' completed' + (capped ? ' (first ' + TASK_LIMIT + ' loaded)' : '')
      };
    });
    paintStat('stat-events', 'Events today', ['events'], function () {
      const count = eventsOn(todayKey()).length;
      const next = nextEvent();
      return { value: String(count), hint: next ? 'Next: ' + whenLabel(next) : 'None in the next ' + EVENT_DAYS + ' days' };
    });
    paintStat('stat-habits', 'Habits today', ['habits'], function () {
      const habits = rows('habits');
      const done = habits.filter(function (h) { return h.doneToday; }).length;
      const best = habits.reduce(function (m, h) { return Math.max(m, h.streak); }, 0);
      return { value: done + '/' + habits.length, hint: habits.length ? 'Best streak ' + best + ' days' : 'No active habits' };
    });
    paintStat('stat-goals', 'Goal average', ['goals'], function () {
      const valid = rows('goals').filter(isValidGoal);
      if (!valid.length) return { value: '\u2014', hint: 'No goals with progress yet' };
      const avg = Math.round(valid.reduce(function (s, g) { return s + g.progress; }, 0) / valid.length);
      return { value: avg + '%', hint: valid.length + ' active goal' + (valid.length === 1 ? '' : 's') };
    });
  }

  function paintSummary() {
    const el = slot('summary');
    if (!el) return;
    const keys = ['tasks', 'events', 'habits'];
    let text;
    if (keys.some(failed)) {
      text = 'Some sections could not be loaded. Use Try again in each section.';
    } else if (!keys.every(ready)) {
      text = 'Loading your summary\u2026';
    } else {
      const open = rows('tasks').filter(function (t) { return !t.done; }).length;
      const events = eventsOn(todayKey()).length;
      const habits = rows('habits');
      const done = habits.filter(function (h) { return h.doneToday; }).length;
      text = open + ' open tasks \u00b7 ' + events + ' events today \u00b7 ' + done + ' of ' + habits.length + ' habits done';
    }
    el.textContent = text;
  }

  function paintGreeting() {
    const el = slot('greeting');
    if (!el) return;
    const hour = new Date().getHours();
    const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    const p = cache.profile && cache.profile.status === 'ready' ? cache.profile.data : null;
    el.textContent = p && p.displayName ? greeting + ', ' + p.displayName : greeting;
  }

  function paintAll() {
    if (!slot('greeting')) return; // dashboard is not on screen
    paintGreeting();
    Object.keys(RENDER).forEach(function (key) { paintWidget(key); });
    paintStats();
    paintSummary();
  }

  // ---- Loading ----
  function loadSource(key, ctx) {
    const gen = generation;
    const token = ++seq;
    latest[key] = token;
    cache[key] = { status: 'loading' };
    paintAll();
    Promise.resolve()
      .then(function () { return SOURCES[key](ctx); })
      .catch(function (e) { return { data: null, error: { message: (e && e.message) || 'Unexpected error' } }; })
      .then(function (res) {
        if (gen !== generation || latest[key] !== token) return; // superseded by a newer load or mount
        const current = OrvianAccounts.getContext();
        if (!current || current.accountId !== ctx.accountId || current.userId !== ctx.userId) return; // account changed or signed out
        if (!res || res.error) {
          console.error('Dashboard source "' + key + '" failed', res && res.error);
          cache[key] = { status: 'error' };
        } else {
          cache[key] = { status: 'ready', data: res.data };
        }
        paintAll();
      });
  }

  function onClick(e) {
    const btn = e.target.closest && e.target.closest('[data-retry]');
    if (!btn) return;
    const ctx = OrvianAccounts.getContext();
    const key = btn.getAttribute('data-retry');
    if (!ctx || !SOURCES[key]) return;
    loadSource(key, ctx);
    const el = slot(key);
    if (el) el.focus({ preventScroll: true });
  }

  // Called by the router after the dashboard HTML is in place.
  function mount(el) {
    if (!el) return;
    if (!el.dataset.dashboardBound) {
      el.dataset.dashboardBound = 'true';
      el.addEventListener('click', onClick);
    }
    generation++;
    cache = {};
    const ctx = OrvianAccounts.getContext();
    if (!ctx) return; // no validated account: nothing is loaded
    Object.keys(SOURCES).forEach(function (key) { loadSource(key, ctx); });
  }

  // ---- Markup ----
  function statShell(key, label) {
    return '<div class="stat card" data-slot="' + key + '"><span class="stat-label">' + esc(label) +
      '</span><span class="stat-value">\u2026</span><span class="stat-hint">Loading</span></div>';
  }
  function slotHtml(key) { return '<div data-slot="' + key + '" tabindex="-1"></div>'; }

  const QUICK = [
    { label: 'Add task', route: 'tasks', icon: 'tasks', hint: 'Plan something to do' },
    { label: 'Create note', route: 'notes', icon: 'notes', hint: 'Capture an idea' },
    { label: 'Add event', route: 'calendar', icon: 'calendar', hint: 'Schedule time' },
    { label: 'Create goal', route: 'goals', icon: 'goals', hint: 'Set a target' }
  ];

  function shell(dateStr) {
    const quickHtml = QUICK.map(function (q) {
      return '<a class="quick-action card" href="#/' + esc(q.route) + '">' +
        '<span class="quick-icon">' + icon(q.icon) + '</span>' +
        '<span class="grow"><strong class="block">' + esc(q.label) + '</strong>' +
        '<span class="muted block">' + esc(q.hint) + '</span></span></a>';
    }).join('');
    return '<section class="welcome card">' +
        '<div class="welcome-main">' +
          '<p class="eyebrow">' + esc(dateStr) + '</p>' +
          '<h2 data-slot="greeting">Welcome</h2>' +
          '<p class="muted" data-slot="summary">Loading your summary\u2026</p>' +
        '</div>' +
        '<div class="briefing">' +
          '<span class="eyebrow">Daily briefing</span>' +
          '<p>AI daily briefings are not available yet. They arrive in a later phase, so nothing is generated here.</p>' +
        '</div>' +
      '</section>' +
      '<div class="quick-actions" role="group" aria-label="Quick actions">' + quickHtml + '</div>' +
      '<div class="overview">' +
        statShell('stat-tasks', 'Open tasks') + statShell('stat-events', 'Events today') +
        statShell('stat-habits', 'Habits today') + statShell('stat-goals', 'Goal average') +
      '</div>' +
      '<div class="widgets">' +
        card({ title: 'Tasks due and overdue', span: 7, body: slotHtml('tasks') }) +
        card({ title: 'Today\u2019s events', span: 5, body: slotHtml('events') }) +
        card({ title: 'Habit progress', span: 4, body: slotHtml('habits') }) +
        card({ title: 'Goal progress', span: 4, body: slotHtml('goals') }) +
        card({ title: 'Recent notes', span: 4, body: slotHtml('notes') }) +
        card({ title: 'Upcoming milestones', span: 6, body: slotHtml('milestones') }) +
        card({ title: 'Recent activity', span: 6, body: slotHtml('activity') }) +
      '</div>';
  }

  window.OrvianViews.dashboard = function () {
    const dateStr = new Date().toLocaleDateString(undefined, {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
    });
    return shell(dateStr);
  };
  window.OrvianViews.dashboardMount = mount;

  // Sections refresh when their underlying data changes, in any view. Only the active account is refreshed.
  OrvianRepository.onChange(function (evt) {
    const keys = REFRESH[evt.scope];
    if (!keys || !root() || !slot('greeting')) return;
    const ctx = OrvianAccounts.getContext();
    if (!ctx || ctx.accountId !== evt.accountId) return;
    keys.forEach(function (key) { loadSource(key, ctx); });
  });
})();
