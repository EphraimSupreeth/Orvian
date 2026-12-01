// Habits & Routines: daily habits for the active account. Data comes from OrvianRepository.
// Completion is one habit_logs row per habit per local day. Streaks come from the repository.
// Frequency and custom schedules are not stored yet (the habits table has no such columns).
window.OrvianViews = window.OrvianViews || {};

(function () {
  const esc = OrvianUI.esc;
  const icon = OrvianIcons.svg;
  const NAME_MAX = 160;
  const DESC_MAX = 1000;
  const FILTER_KEYS = ['active', 'todo', 'done', 'archived'];
  const FILTER_LABELS = {
    active: 'Active habits',
    todo: 'To do today',
    done: 'Done today',
    archived: 'Archived'
  };

  let ctx = null;
  let habits = [];
  let loadState = 'loading';   // loading | ready | error
  let loadNotice = '';
  let loadToken = 0;
  let mode = 'list';           // list | editor
  let form = null;             // editor draft: { id, name, description }
  let busy = false;
  let notice = '';
  let noticeIsError = false;
  let filter = 'active';
  let loadGen = 0;            // bumped when the active account changes; stale responses are ignored
  let loadInFlight = false;   // one habits request at a time
  let reloadQueued = false;   // a reload was requested while a request was in flight
  let reloadAfterEdit = false; // a reload was deferred because the editor was open
  const pending = {};          // habit id -> true while a change is saving

  // ---- Helpers ----
  function sameUser(a, b) { return !!a && !!b && a.accountId === b.accountId && a.userId === b.userId; }
  function isCurrent(c) { return sameUser(c, OrvianAccounts.getContext()); }
  function find(sel) { const v = document.getElementById('view'); return v ? v.querySelector(sel) : null; }
  function byId(id) { return habits.find(function (h) { return h.id === id; }) || null; }
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function todayKey() {
    const d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function todayLabel() {
    return new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  }
  function excerpt(s) {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    return t.length > 140 ? t.slice(0, 140) + '\u2026' : t;
  }
  function streakText(n) { return n ? n + '-day streak' : 'No streak yet'; }
  function activeList() { return habits.filter(function (h) { return !h.archived; }); }
  function setNotice(msg, isError) { notice = msg || ''; noticeIsError = !!isError; }
  function fieldVal(root, name) {
    const el = root.querySelector('[name="' + name + '"]');
    return el ? el.value : '';
  }

  // Filter: 'active' = not archived, 'todo' / 'done' = active habits by today's state, 'archived' = archived only.
  function visible() {
    return habits.filter(function (h) {
      if (filter === 'archived') return h.archived;
      if (h.archived) return false;
      if (filter === 'done') return h.doneToday;
      if (filter === 'todo') return !h.doneToday;
      return true;
    });
  }

  function emptyTitle() {
    if (filter === 'archived') return 'No archived habits';
    if (filter === 'done') return 'Nothing marked done yet today';
    if (filter === 'todo') return 'Everything is done for today';
    return 'All your habits are archived';
  }
  function emptyHint() {
    if (filter === 'archived') return 'Archived habits appear here. Restore one to track it again.';
    if (filter === 'done') return 'Mark a habit done and it will appear here.';
    if (filter === 'todo') return 'Nice work. Come back tomorrow to keep your streaks going.';
    return 'Restore an archived habit or add a new one.';
  }

  // ---- Markup ----
  function noticeHtml() {
    if (!notice) return '';
    return '<p class="auth-msg ' + (noticeIsError ? 'is-error' : 'is-info') + '" role="' +
      (noticeIsError ? 'alert' : 'status') + '">' + esc(notice) + '</p>';
  }

  // Daily progress across active (non-archived) habits.
  function summaryHtml() {
    const active = activeList();
    if (loadState !== 'ready' || !active.length) return '';
    const done = active.filter(function (h) { return h.doneToday; }).length;
    const value = Math.round((done / active.length) * 100);
    const best = active.reduce(function (m, h) { return Math.max(m, h.streak); }, 0);
    return '<section class="card habit-summary" aria-labelledby="habitSummaryTitle">' +
      '<div class="habit-summary-top"><div>' +
        '<p class="eyebrow">' + esc(todayLabel()) + '</p>' +
        '<h3 id="habitSummaryTitle">' + done + ' of ' + active.length + ' done today</h3>' +
      '</div><span class="habit-summary-pct">' + value + '%</span></div>' +
      '<div class="bar" role="img" aria-label="' + value + '% of habits done today"><span style="width:' + value + '%"></span></div>' +
      '<p class="muted">Best current streak: ' + best + (best === 1 ? ' day' : ' days') + '</p>' +
    '</section>';
  }

  function cardHtml(h) {
    const id = esc(h.id);
    const name = esc(h.name);
    const desc = excerpt(h.description);
    const busyNow = !!pending[h.id];
    const status = h.archived
      ? '<span class="tag">Archived</span>'
      : '<span class="tag">' + esc(streakText(h.streak)) + '</span>';
    let action = '';
    if (!h.archived) {
      const label = busyNow ? 'Saving\u2026' : (h.doneToday ? 'Done today \u00b7 Undo' : 'Mark done');
      const aria = h.doneToday
        ? 'Undo today\u2019s completion for ' + h.name
        : 'Mark ' + h.name + ' done for today';
      action = '<div class="habit-action"><button type="button" class="habit-toggle' + (h.doneToday ? ' is-on' : '') +
        '" data-habit-toggle="' + id + '" aria-pressed="' + (h.doneToday ? 'true' : 'false') +
        '" aria-label="' + esc(aria) + '"' + (busyNow ? ' aria-busy="true"' : '') + '>' +
        (busyNow ? '' : icon(h.doneToday ? 'check' : 'plus')) + '<span>' + esc(label) + '</span></button></div>';
    }
    const manage = h.archived
      ? '<button class="btn btn-ghost" type="button" data-habit-restore="' + id + '" aria-label="Restore ' + name + '">Restore</button>'
      : '<button class="btn btn-ghost" type="button" data-habit-edit="' + id + '" aria-label="Edit ' + name + '">Edit</button>' +
        '<button class="btn btn-ghost" type="button" data-habit-archive="' + id + '" aria-label="Archive ' + name + '">Archive</button>';
    const remove = '<button class="btn btn-ghost vault-danger" type="button" data-habit-delete="' + id +
      '" aria-label="Delete ' + name + '">Delete</button>';
    return '<article class="card habit-card' + (h.archived ? ' is-archived' : '') + (h.doneToday && !h.archived ? ' is-done' : '') + '">' +
      '<div class="habit-card-top"><div class="habit-card-text"><h3 class="habit-name">' + name + '</h3>' +
      (desc ? '<p class="muted habit-desc">' + esc(desc) + '</p>' : '') + '</div>' + status + '</div>' +
      action +
      '<div class="habit-manage">' + manage + remove + '</div>' +
    '</article>';
  }

  function resultsHtml() {
    if (loadState === 'loading') return '<p class="muted" role="status">Loading your habits\u2026</p>';
    if (loadState === 'error') {
      return '<div class="auth-msg is-error" role="alert"><span>' + esc(loadNotice || 'Could not load your habits.') +
        ' Check your connection, then try again.</span> <button class="btn-link" type="button" data-habit-retry>Try again</button></div>';
    }
    if (!habits.length) {
      return '<div class="card habit-empty"><span class="tag">Start small</span><h2>No habits yet</h2>' +
        '<p class="muted">Pick one daily routine you want to keep. Mark it done each day to build a streak.</p>' +
        '<button class="btn" type="button" data-habit-new>Add your first habit</button></div>';
    }
    const list = visible();
    const head = '<div class="journal-results-head"><p class="muted">' +
      esc(list.length + (list.length === 1 ? ' habit' : ' habits')) + '</p></div>';
    if (!list.length) {
      return head + '<div class="card habit-empty"><h2>' + esc(emptyTitle()) + '</h2><p class="muted">' + esc(emptyHint()) + '</p></div>';
    }
    return head + '<ul class="habit-grid" role="list">' +
      list.map(function (h) { return '<li class="habit-item">' + cardHtml(h) + '</li>'; }).join('') + '</ul>';
  }

  function listHtml() {
    const options = FILTER_KEYS.map(function (k) {
      return '<option value="' + k + '"' + (k === filter ? ' selected' : '') + '>' + FILTER_LABELS[k] + '</option>';
    }).join('');
    return '<div class="journal-top"><div>' +
        '<p class="eyebrow">Daily routines</p>' +
        '<h2>Habits &amp; Routines</h2>' +
        '<p class="muted">Track the small things you want to do every day, and watch your streaks grow.</p>' +
      '</div>' +
      '<button class="btn journal-new" type="button" data-habit-new>' + icon('plus') + '<span>New habit</span></button></div>' +
      '<div data-habit-summary>' + summaryHtml() + '</div>' +
      '<div class="vault-toolbar habit-toolbar"><select class="journal-select" aria-label="Filter habits" data-habit-filter>' +
        options + '</select></div>' +
      '<div data-habit-results tabindex="-1">' + resultsHtml() + '</div>';
  }

  function editorHtml() {
    const f = form;
    return '<section class="card habit-editor" aria-labelledby="habitEditTitle">' +
      '<div class="journal-editor-head"><h2 id="habitEditTitle">' + (f.id ? 'Edit habit' : 'New habit') + '</h2>' +
        '<button class="btn btn-ghost" type="button" data-habit-cancel>Cancel</button></div>' +
      '<form class="vault-form" data-habit-form novalidate>' +
        '<p class="auth-msg is-error" role="alert" data-habit-error hidden></p>' +
        '<div class="field"><label for="habitName">Name</label>' +
          '<input id="habitName" name="name" type="text" maxlength="' + NAME_MAX + '" required autocomplete="off" value="' + esc(f.name) + '" /></div>' +
        '<div class="field"><label for="habitDescription">Description (optional)</label>' +
          '<textarea id="habitDescription" name="description" rows="3" maxlength="' + DESC_MAX + '">' + esc(f.description) + '</textarea></div>' +
        '<p class="muted habit-schedule-note">Habits are tracked once per day. Custom frequencies and schedules are not available yet.</p>' +
        '<div class="journal-editor-actions"><button class="btn" type="submit">Save habit</button></div>' +
      '</form></section>';
  }

  function bodyHtml() { return mode === 'editor' && form ? editorHtml() : listHtml(); }

  // Focus: remember the focused control by its data-habit-* attribute (or form field name) before a repaint,
  // then focus the matching control afterwards. If it no longer exists, focus falls back to the results region.
  // Focus outside the view is never moved.
  function focusSnapshot() {
    const v = document.getElementById('view');
    const a = document.activeElement;
    if (!v || !a || a === document.body || !v.contains(a)) return null;
    const attrs = Array.prototype.slice.call(a.attributes || []);
    for (let i = 0; i < attrs.length; i++) {
      if (/^data-habit-/.test(attrs[i].name) && attrs[i].name !== 'data-habit-root') {
        return '[' + attrs[i].name + '="' + attrs[i].value.replace(/"/g, '\\"') + '"]';
      }
    }
    if (a.name && a.form && a.form.hasAttribute('data-habit-form')) return '[name="' + a.name + '"]';
    return 'fallback';
  }

  function restoreFocus(sel) {
    if (!sel) return;
    const v = document.getElementById('view');
    if (!v) return;
    const target = (sel !== 'fallback' && v.querySelector(sel)) ||
      v.querySelector('[data-habit-results]') || v.querySelector('[data-habit-root]');
    if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
  }

  // Full repaint. Used for structural changes; the filter repaints only the results so focus stays put.
  function paint() {
    const v = document.getElementById('view');
    if (!v || !v.querySelector('[data-habit-root]')) return;
    const sel = focusSnapshot();
    v.innerHTML = '<section class="habits-hub" data-habit-root tabindex="-1">' + noticeHtml() + bodyHtml() + '</section>';
    restoreFocus(sel);
  }

  function paintResults() {
    const el = find('[data-habit-results]');
    if (!el) return;
    const sel = focusSnapshot();
    el.innerHTML = resultsHtml();
    restoreFocus(sel);
  }

  function setFormError(msg) {
    const el = find('[data-habit-error]');
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
  }

  function setSubmitting(on) {
    const btn = find('[data-habit-form] button[type="submit"]');
    if (!btn) return;
    btn.disabled = on;
    btn.textContent = on ? 'Saving\u2026' : 'Save habit';
  }

  // ---- Navigation and editing ----
  function startNew() {
    setNotice('', false);
    form = { id: null, name: '', description: '' };
    mode = 'editor';
    paint();
  }

  function startEdit(id) {
    const h = byId(id);
    if (!h) return;
    setNotice('', false);
    form = { id: h.id, name: h.name, description: h.description };
    mode = 'editor';
    paint();
  }

  function cancelEdit() {
    setNotice('', false);
    mode = 'list';
    form = null;
    paint();
    if (reloadAfterEdit) load(); // apply server data that arrived while the editor was open
  }

  function save(input) {
    const c = ctx;
    const id = form.id;
    busy = true;
    setFormError('');
    setSubmitting(true);
    const call = id ? OrvianRepository.updateHabit(c, id, input) : OrvianRepository.createHabit(c, input);
    call.then(function (res) {
      busy = false;
      if (!isCurrent(c)) return;
      if (res.error) {
        setSubmitting(false);
        setFormError(res.error.message || 'Could not save. Try again.');
        return;
      }
      setNotice(id ? 'Habit updated.' : 'Habit added.', false);
      mode = 'list';
      form = null;
      paint();
      load();
    });
  }

  function onSubmit(e) {
    const f = e.target;
    if (!f.hasAttribute || !f.hasAttribute('data-habit-form')) return;
    e.preventDefault();
    if (busy || !form) return;
    const input = { name: fieldVal(f, 'name'), description: fieldVal(f, 'description') };
    if (!input.name.trim()) {
      setFormError('Enter a name for this habit.');
      const el = f.querySelector('[name="name"]');
      if (el) el.focus();
      return;
    }
    save(input);
  }

  // ---- Daily completion (mark done, or undo for today) ----
  function toggle(id) {
    const h = byId(id);
    if (!h || h.archived || pending[id]) return;
    const c = ctx;
    const done = !h.doneToday;
    pending[id] = true;
    paintResults();
    OrvianRepository.setHabitDone(c, id, todayKey(), done).then(function (res) {
      delete pending[id];
      if (!isCurrent(c)) return;
      if (res.error) {
        setNotice(res.error.message || 'Could not update this habit. Try again.', true);
      } else {
        setNotice(done ? 'Marked \u201C' + h.name + '\u201D done for today.' :
          'Undid today\u2019s completion for \u201C' + h.name + '\u201D.', false);
      }
      load();
    });
  }

  function setArchived(id, archive) {
    const h = byId(id);
    if (!h || pending[id]) return;
    const c = ctx;
    pending[id] = true;
    OrvianRepository.setHabitArchived(c, id, archive).then(function (res) {
      delete pending[id];
      if (!isCurrent(c)) return;
      setNotice(res.error ? (res.error.message || 'Could not update this habit.') :
        (archive ? 'Habit archived.' : 'Habit restored.'), !!res.error);
      load();
    });
  }

  function removeHabit(id) {
    const h = byId(id);
    if (!h || pending[id]) return;
    if (!window.confirm('Delete "' + h.name + '" and its completion history? This cannot be undone.')) return;
    const c = ctx;
    pending[id] = true;
    OrvianRepository.deleteHabit(c, id).then(function (res) {
      delete pending[id];
      if (!isCurrent(c)) return;
      setNotice(res.error ? (res.error.message || 'Could not delete this habit.') : 'Habit deleted.', !!res.error);
      if (!res.error) habits = habits.filter(function (x) { return x.id !== id; });
      load();
    });
  }

  // ---- Loading ----
  // One request at a time: reloads requested while one is in flight are queued, so requests are not duplicated.
  // While the editor is open, reloads are deferred, so the draft and its fields are never replaced. Responses
  // from a previous account are ignored.
  function load() {
    const c = ctx;
    if (!c) return;
    if (mode === 'editor') { reloadAfterEdit = true; return; }
    if (loadInFlight) { reloadQueued = true; return; }
    loadInFlight = true;
    reloadAfterEdit = false;
    const gen = loadGen;
    if (loadState !== 'ready') {
      loadState = 'loading';
      loadNotice = '';
      paint();
    }
    OrvianRepository.listManagedHabits(c).then(function (res) {
      if (gen !== loadGen) return;
      loadInFlight = false;
      if (!isCurrent(c)) return;
      if (res.error) {
        loadState = 'error';
        loadNotice = res.error.message || '';
      } else {
        loadState = 'ready';
        habits = res.data;
      }
      if (reloadQueued) { reloadQueued = false; load(); return; }
      if (mode === 'list') paint();
    });
  }

  // ---- Events (delegated on the view element, bound once) ----
  function onClick(e) {
    const t = e.target.closest && e.target.closest('button');
    if (!t) return;
    const has = function (a) { return t.hasAttribute(a); };
    const val = function (a) { return t.getAttribute(a); };
    if (has('data-habit-new')) return startNew();
    if (has('data-habit-edit')) return startEdit(val('data-habit-edit'));
    if (has('data-habit-cancel')) return cancelEdit();
    if (has('data-habit-toggle')) return toggle(val('data-habit-toggle'));
    if (has('data-habit-archive')) return setArchived(val('data-habit-archive'), true);
    if (has('data-habit-restore')) return setArchived(val('data-habit-restore'), false);
    if (has('data-habit-delete')) return removeHabit(val('data-habit-delete'));
    if (has('data-habit-retry')) return load();
  }

  // Keeps the editor draft current as the user types, so it survives a repaint or route re-render.
  function onInput(e) {
    const t = e.target;
    if (!form || !t.form || !t.form.hasAttribute('data-habit-form')) return;
    if (t.name === 'name') form.name = t.value;
    else if (t.name === 'description') form.description = t.value;
  }

  function onChange(e) {
    const t = e.target;
    if (t.hasAttribute && t.hasAttribute('data-habit-filter')) {
      filter = FILTER_KEYS.indexOf(t.value) !== -1 ? t.value : 'active';
      paintResults();
    }
  }

  // ---- Mount: called by the router after the view shell is in place ----
  function mount(el) {
    if (!el) return;
    if (!el.dataset.habitsBound) {
      el.dataset.habitsBound = 'true';
      el.addEventListener('click', onClick);
      el.addEventListener('change', onChange);
      el.addEventListener('input', onInput);
      el.addEventListener('submit', onSubmit);
    }
    const c = OrvianAccounts.getContext();
    if (!sameUser(c, ctx)) {
      // Another account (or none): drop account-scoped state so nothing from the previous account stays on screen.
      ctx = c || null;
      loadGen++;
      loadInFlight = false;
      reloadQueued = false;
      reloadAfterEdit = false;
      habits = [];
      loadState = 'loading';
      loadNotice = '';
      filter = 'active';
      mode = 'list';
      form = null;
      busy = false;
      setNotice('', false);
      Object.keys(pending).forEach(function (k) { delete pending[k]; });
    }
    // Same account: an open editor and its draft are kept, so a route re-render does not discard unsaved edits.
    if (!ctx) {
      loadState = 'error';
      loadNotice = 'Choose an account to see your habits.';
      paint();
      return;
    }
    paint();
    load();
  }

  window.OrvianViews.habits = function () {
    return '<section class="habits-hub" data-habit-root><p class="muted" role="status">Loading your habits\u2026</p></section>';
  };
  window.OrvianViews.habitsMount = mount;
})();
