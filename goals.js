// Goals view: create, edit, archive, restore and delete goals, with milestones inside each goal.
// Data comes from OrvianRepository, scoped to the active account. Results are applied only while
// the same user and account are still active. Goal progress is entered manually and is separate
// from milestone completion.
window.OrvianViews = window.OrvianViews || {};

(function () {
  const esc = OrvianUI.esc;
  const icon = OrvianIcons.svg;
  const GOAL_LIMIT = 200;
  const MILESTONE_LIMIT = 1000;
  const STATUSES = ['active', 'achieved', 'abandoned'];
  const STATUS_LABEL = { active: 'Active', achieved: 'Achieved', abandoned: 'Abandoned' };
  const SORTS = [
    { value: 'target', label: 'Target date' },
    { value: 'progress', label: 'Progress' },
    { value: 'created', label: 'Date created' }
  ];

  let generation = 0;
  let ctx = null;
  let goals = [];
  let milestones = [];
  let loadState = 'loading';  // loading | ready | error
  let showArchived = false;
  let query = '';
  let sortKey = 'target';
  let notice = '';
  let formMode = null;        // null | 'new' | 'edit'
  let editingId = null;
  let formError = '';
  let saving = false;
  let expandedId = null;
  let editingMilestoneId = null;
  let milestoneError = '';
  const busy = {};

  // ---- Helpers ----
  function find(sel) {
    const v = document.getElementById('view');
    return v ? v.querySelector(sel) : null;
  }
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function keyOf(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function todayKey() { return keyOf(new Date()); }
  function timeOf(iso) {
    const t = iso ? new Date(iso).getTime() : NaN;
    return isNaN(t) ? 0 : t;
  }
  function dayLabel(key) {
    const p = key.split('-').map(Number);
    const opts = { weekday: 'short', month: 'short', day: 'numeric' };
    if (p[0] !== new Date().getFullYear()) opts.year = 'numeric';
    return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString(undefined, opts);
  }
  function isPastTarget(g) {
    return g.status === 'active' && !g.archived && !!g.targetDate && g.targetDate < todayKey() && g.progress < 100;
  }
  function percentOf(done, total) { return total ? Math.round(done / total * 100) : 0; }
  function findGoal(id) { return goals.find(function (g) { return g.id === id; }) || null; }
  function findMilestone(id) { return milestones.find(function (m) { return m.id === id; }) || null; }
  function milestonesFor(goalId) {
    return milestones.filter(function (m) { return m.goalId === goalId; });
  }
  // A response is applied only if the same mount and the same account are still active.
  function isCurrent(gen, c) {
    const now = OrvianAccounts.getContext();
    return gen === generation && !!c && !!now && now.accountId === c.accountId && now.userId === c.userId;
  }
  function byCreatedDesc(a, b) { return timeOf(b.createdAt) - timeOf(a.createdAt); }
  function byTargetAsc(a, b) {
    if (a.targetDate === b.targetDate) return byCreatedDesc(a, b);
    if (!a.targetDate) return 1;   // goals without a target date go last
    if (!b.targetDate) return -1;
    return a.targetDate < b.targetDate ? -1 : 1;
  }
  function visible() {
    const q = query.trim().toLowerCase();
    const list = goals.filter(function (g) {
      if (!q) return true;
      return (g.title + ' ' + g.description).toLowerCase().indexOf(q) !== -1;
    });
    const cmp = sortKey === 'created' ? byCreatedDesc
      : sortKey === 'progress' ? function (a, b) { return a.progress - b.progress || byCreatedDesc(a, b); }
      : byTargetAsc;
    return list.slice().sort(cmp);
  }

  // ---- Markup ----
  function barHtml(pct, label) {
    return '<div class="bar" role="progressbar" aria-label="' + esc(label) + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' +
      pct + '"><span style="width:' + pct + '%"></span></div>';
  }

  function shell() {
    const tabs = '<button type="button" class="tasks-filter" data-goal-tab="active" aria-pressed="' + (!showArchived ? 'true' : 'false') + '">Active</button>' +
      '<button type="button" class="tasks-filter" data-goal-tab="archived" aria-pressed="' + (showArchived ? 'true' : 'false') + '">Archived</button>';
    const sorts = SORTS.map(function (s) {
      return '<option value="' + s.value + '"' + (s.value === sortKey ? ' selected' : '') + '>' + esc(s.label) + '</option>';
    }).join('');
    return '<section class="goals-hub" data-goals-root>' +
      '<div class="tasks-toolbar card">' +
        '<div class="tasks-toolbar-row">' +
          '<input class="tasks-search" type="search" placeholder="Search title or description" aria-label="Search goals" data-goals-search value="' + esc(query) + '" />' +
          '<button class="btn tasks-new" type="button" data-goals-new>' + icon('plus') + '<span>New goal</span></button>' +
        '</div>' +
        '<div class="tasks-toolbar-row">' +
          '<div class="tasks-filters" role="group" aria-label="Show goals">' + tabs + '</div>' +
          '<label class="tasks-sort-label"><span class="muted">Sort by</span>' +
            '<select class="tasks-sort" data-goals-sort>' + sorts + '</select></label>' +
        '</div>' +
        '<p class="tasks-summary muted" data-goals-summary role="status" aria-live="polite"></p>' +
      '</div>' +
      '<p class="auth-msg is-error" role="alert" data-goals-notice hidden></p>' +
      '<div data-goals-form></div>' +
      '<div data-goals-list></div>' +
    '</section>';
  }

  function formHtml() {
    const editing = formMode === 'edit';
    const g = editing ? findGoal(editingId) : null;
    if (editing && !g) return '';
    const statusOptions = STATUSES.map(function (s) {
      return '<option value="' + s + '"' + ((g ? g.status : 'active') === s ? ' selected' : '') + '>' + esc(STATUS_LABEL[s]) + '</option>';
    }).join('');
    return '<section class="card tasks-form" aria-labelledby="goal-form-title">' +
      '<h2 id="goal-form-title">' + (editing ? 'Edit goal' : 'New goal') + '</h2>' +
      '<form data-goal-form novalidate>' +
        '<div class="field"><label for="goal-title">Title</label>' +
          '<input id="goal-title" name="title" type="text" maxlength="200" required autocomplete="off" value="' +
          esc(g ? g.title : '') + '" /></div>' +
        '<div class="field"><label for="goal-description">Description</label>' +
          '<textarea id="goal-description" name="description" rows="3" maxlength="5000" placeholder="Optional details">' +
          esc(g ? g.description : '') + '</textarea></div>' +
        '<div class="tasks-form-grid">' +
          '<div class="field"><label for="goal-target">Target date</label>' +
            '<input id="goal-target" name="targetDate" type="date" value="' + esc(g && g.targetDate ? g.targetDate : '') + '" /></div>' +
          '<div class="field"><label for="goal-progress">Progress (%)</label>' +
            '<input id="goal-progress" name="progress" type="number" min="0" max="100" step="1" value="' + (g ? g.progress : 0) + '" /></div>' +
          '<div class="field"><label for="goal-status">Status</label>' +
            '<select id="goal-status" name="status">' + statusOptions + '</select></div>' +
        '</div>' +
        '<p class="auth-msg is-error" role="alert" data-goal-form-error hidden></p>' +
        '<div class="tasks-form-actions">' +
          '<button class="btn btn-ghost" type="button" data-goal-cancel>Cancel</button>' +
          '<button class="btn" type="submit" data-goal-save>' + (editing ? 'Save changes' : 'Create goal') + '</button>' +
        '</div>' +
      '</form>' +
    '</section>';
  }

  function milestoneHtml(m) {
    const id = esc(m.id);
    const title = esc(m.title);
    if (editingMilestoneId === m.id) {
      return '<li class="milestone-item is-editing">' +
        '<form class="milestone-edit-form" data-milestone-edit-form data-milestone-id="' + id + '" novalidate>' +
          '<input type="text" name="title" maxlength="200" required value="' + title + '" aria-label="Milestone title" />' +
          '<input type="date" name="dueDate" value="' + esc(m.dueDate || '') + '" aria-label="Milestone due date" />' +
          '<button class="btn task-btn" type="submit">Save</button>' +
          '<button class="btn btn-ghost task-btn" type="button" data-milestone-cancel>Cancel</button>' +
        '</form></li>';
    }
    return '<li class="milestone-item' + (m.done ? ' is-done' : '') + '">' +
      '<button type="button" class="task-check' + (m.done ? ' is-on' : '') + '" data-milestone-toggle="' + id +
        '" data-focus="mtoggle:' + id + '" aria-pressed="' + (m.done ? 'true' : 'false') +
        '" aria-label="Mark milestone ' + (m.done ? 'incomplete' : 'complete') + ': ' + title + '">' +
        (m.done ? icon('check') : '') + '</button>' +
      '<div class="milestone-main"><span class="milestone-title">' + title + '</span>' +
        (m.dueDate ? '<span class="muted">Due ' + esc(dayLabel(m.dueDate)) + '</span>' : '') + '</div>' +
      '<div class="task-actions">' +
        '<button class="btn btn-ghost task-btn" type="button" data-milestone-edit="' + id + '" data-focus="medit:' + id +
          '" aria-label="Edit milestone: ' + title + '">Edit</button>' +
        '<button class="btn btn-ghost task-btn task-delete" type="button" data-milestone-delete="' + id +
          '" data-focus="mdelete:' + id + '" aria-label="Delete milestone: ' + title + '">Delete</button>' +
      '</div></li>';
  }

  function detailHtml(g, ms, doneCount) {
    const gid = esc(g.id);
    const pct = percentOf(doneCount, ms.length);
    return '<div class="goal-detail">' +
      '<h4>Milestones</h4>' +
      '<div class="goal-progress">' + barHtml(pct, 'Milestone progress') +
        '<span class="goal-pct">' + doneCount + '/' + ms.length + '</span></div>' +
      (ms.length
        ? '<ul class="milestone-list">' + ms.map(milestoneHtml).join('') + '</ul>'
        : '<p class="muted">No milestones yet. Add the first step below.</p>') +
      '<form class="milestone-form" data-milestone-form data-goal-id="' + gid + '" novalidate>' +
        '<input type="text" name="title" maxlength="200" required placeholder="New milestone" aria-label="New milestone title" />' +
        '<input type="date" name="dueDate" aria-label="Milestone due date" />' +
        '<button class="btn task-btn" type="submit">Add milestone</button>' +
      '</form>' +
      (milestoneError ? '<p class="auth-msg is-error" role="alert">' + esc(milestoneError) + '</p>' : '') +
    '</div>';
  }

  function goalHtml(g) {
    const id = esc(g.id);
    const title = esc(g.title);
    const ms = milestonesFor(g.id);
    const doneCount = ms.filter(function (m) { return m.done; }).length;
    const past = isPastTarget(g);
    const open = expandedId === g.id;
    const meta = ['<span class="tag">' + esc(STATUS_LABEL[g.status] || g.status) + '</span>'];
    if (g.archived) meta.push('<span class="tag">Archived</span>');
    if (g.targetDate) {
      meta.push('<span class="' + (past ? 'task-due is-overdue' : 'muted') + '">' +
        (past ? 'Past target \u00b7 ' : 'Target ') + esc(dayLabel(g.targetDate)) + '</span>');
    }
    meta.push('<span class="muted">' + doneCount + ' of ' + ms.length + ' milestone' + (ms.length === 1 ? '' : 's') + ' done</span>');
    const actions = [
      '<button type="button" class="btn btn-ghost task-btn" data-goal-toggle="' + id + '" data-focus="toggle:' + id +
        '" aria-expanded="' + (open ? 'true' : 'false') + '">' + (open ? 'Hide details' : 'Details') + '</button>',
      '<button type="button" class="btn btn-ghost task-btn" data-goal-edit="' + id + '" data-focus="edit:' + id +
        '" aria-label="Edit goal: ' + title + '">Edit</button>',
      g.archived
        ? '<button type="button" class="btn btn-ghost task-btn" data-goal-restore="' + id + '" data-focus="restore:' + id +
          '" aria-label="Restore goal: ' + title + '">Restore</button>'
        : '<button type="button" class="btn btn-ghost task-btn" data-goal-archive="' + id + '" data-focus="archive:' + id +
          '" aria-label="Archive goal: ' + title + '">Archive</button>',
      '<button type="button" class="btn btn-ghost task-btn task-delete" data-goal-delete="' + id + '" data-focus="delete:' + id +
        '" aria-label="Delete goal: ' + title + '">Delete</button>'
    ].join('');
    return '<li class="goal-card card' + (open ? ' is-open' : '') + '">' +
      '<div class="goal-head"><div class="goal-main">' +
        '<h3 class="goal-title">' + title + '</h3>' +
        (g.description ? '<p class="muted goal-desc">' + esc(g.description) + '</p>' : '') +
        '<div class="task-meta">' + meta.join('') + '</div>' +
      '</div><div class="goal-actions">' + actions + '</div></div>' +
      '<div class="goal-progress">' + barHtml(g.progress, 'Goal progress: ' + g.title) +
        '<span class="goal-pct">' + g.progress + '%</span></div>' +
      (open ? detailHtml(g, ms, doneCount) : '') +
    '</li>';
  }

  // ---- Painting: each function only touches its own region ----
  function paintNotice() {
    const el = find('[data-goals-notice]');
    if (!el) return;
    el.textContent = notice;
    el.hidden = !notice;
  }

  function paintControls() {
    const root = find('[data-goals-root]');
    if (!root) return;
    root.querySelectorAll('[data-goal-tab]').forEach(function (b) {
      const archivedTab = b.getAttribute('data-goal-tab') === 'archived';
      b.setAttribute('aria-pressed', archivedTab === showArchived ? 'true' : 'false');
    });
    const summary = find('[data-goals-summary]');
    if (!summary) return;
    if (loadState !== 'ready') { summary.textContent = ''; return; }
    let text = goals.length + (showArchived ? ' archived' : ' active') + ' goal' + (goals.length === 1 ? '' : 's');
    if (!showArchived) {
      const past = goals.filter(isPastTarget).length;
      text += ' \u00b7 ' + past + ' past target';
    }
    if (goals.length >= GOAL_LIMIT) text += ' \u00b7 showing the first ' + GOAL_LIMIT + ' goals';
    summary.textContent = text;
  }

  function paintList() {
    const el = find('[data-goals-list]');
    if (!el) return;
    if (loadState === 'loading') {
      el.innerHTML = '<p class="muted tasks-state" role="status">Loading goals\u2026</p>';
      return;
    }
    if (loadState === 'error') {
      el.innerHTML = '<div class="auth-msg is-error" role="alert"><span>Could not load your goals. Check your connection, then try again.</span> ' +
        '<button class="btn-link" type="button" data-goals-retry>Try again</button></div>';
      return;
    }
    if (!goals.length) {
      el.innerHTML = '<p class="muted tasks-state">' + (showArchived
        ? 'No archived goals.'
        : 'No active goals yet. Select New goal to set your first one.') + '</p>';
      return;
    }
    const list = visible();
    if (!list.length) {
      el.innerHTML = '<p class="muted tasks-state">No goals match your search.</p>';
      return;
    }
    // Keep keyboard focus on the control the user was using, since the list is re-rendered.
    const active = document.activeElement;
    const focusKey = active && el.contains(active) ? active.getAttribute('data-focus') : null;
    el.innerHTML = '<ul class="goals-list">' + list.map(goalHtml).join('') + '</ul>';
    if (focusKey) {
      const next = el.querySelector('[data-focus="' + focusKey + '"]');
      if (next) next.focus({ preventScroll: true });
    }
  }

  function paintFormError() {
    const el = find('[data-goal-form-error]');
    if (!el) return;
    el.textContent = formError;
    el.hidden = !formError;
  }

  function setSaving(on) {
    const btn = find('[data-goal-save]');
    if (!btn) return;
    btn.disabled = on;
    btn.textContent = on ? 'Saving\u2026' : (formMode === 'edit' ? 'Save changes' : 'Create goal');
  }

  function paintForm(focusTitle) {
    const el = find('[data-goals-form]');
    if (!el) return;
    el.innerHTML = formMode ? formHtml() : '';
    if (formMode && focusTitle) {
      const input = find('#goal-title');
      if (input) input.focus();
    }
  }

  function paintAll() {
    paintControls();
    paintNotice();
    paintList();
  }

  // ---- Loading ----
  // silent: refresh without clearing the list (used after writes).
  function load(silent) {
    const gen = generation;
    const c = ctx;
    if (!c) {
      loadState = 'error';
      paintAll();
      return Promise.resolve();
    }
    if (!silent) { loadState = 'loading'; paintAll(); }
    return Promise.all([
      OrvianRepository.listGoals(c, { status: 'all', archived: showArchived, limit: GOAL_LIMIT }),
      OrvianRepository.listGoalMilestones(c, { limit: MILESTONE_LIMIT })
    ]).then(function (res) {
      if (!isCurrent(gen, c)) return;
      const g = res[0];
      const m = res[1];
      if (g.error || m.error) {
        const err = g.error || m.error;
        console.error('Goals failed to load', err);
        if (silent && loadState === 'ready') {
          notice = 'Could not refresh goals. ' + err.message;
        } else {
          loadState = 'error';
        }
      } else {
        goals = g.data;
        milestones = m.data;
        loadState = 'ready';
        if (expandedId && !findGoal(expandedId)) expandedId = null;
        if (editingMilestoneId && !findMilestone(editingMilestoneId)) editingMilestoneId = null;
        if (formMode === 'edit' && !findGoal(editingId)) {
          formMode = null;
          editingId = null;
          formError = '';
          paintForm(false);
        }
      }
      paintAll();
    });
  }

  // ---- Goal actions ----
  function openForm(mode, id) {
    formMode = mode;
    editingId = id;
    formError = '';
    paintForm(true);
  }

  function closeForm() {
    formMode = null;
    editingId = null;
    formError = '';
    paintForm(false);
    const btn = find('[data-goals-new]');
    if (btn) btn.focus();
  }

  function setTab(archived) {
    if (showArchived === archived) return;
    showArchived = archived;
    expandedId = null;
    editingMilestoneId = null;
    milestoneError = '';
    notice = '';
    formMode = null;
    editingId = null;
    formError = '';
    paintForm(false);
    load(false);
  }

  function onGoalSubmit(e) {
    e.preventDefault();
    const c = ctx;
    if (saving || !c) return;
    const data = new FormData(e.target);
    const input = {
      title: data.get('title'),
      description: data.get('description'),
      targetDate: data.get('targetDate'),
      progress: data.get('progress'),
      status: data.get('status')
    };
    const mode = formMode;
    const id = editingId;
    const gen = generation;
    saving = true;
    formError = '';
    paintFormError();
    setSaving(true);
    const req = mode === 'edit'
      ? OrvianRepository.updateGoal(c, id, input)
      : OrvianRepository.createGoal(c, input);
    req.then(function (res) {
      if (!isCurrent(gen, c)) return;
      saving = false;
      setSaving(false);
      if (res.error) {
        formError = res.error.message;
        paintFormError();
        return;
      }
      notice = '';
      if (formMode === mode && editingId === id) {
        formMode = null;
        editingId = null;
        formError = '';
        paintForm(false);
      }
      if (mode === 'new' && res.data) expandedId = res.data.id;
      return load(true);
    });
  }

  function onArchive(id, archive) {
    const c = ctx;
    if (!findGoal(id) || !c || busy[id]) return;
    const gen = generation;
    busy[id] = true;
    notice = '';
    const req = archive ? OrvianRepository.archiveGoal(c, id) : OrvianRepository.restoreGoal(c, id);
    req.then(function (res) {
      delete busy[id];
      if (!isCurrent(gen, c)) return;
      if (res.error) {
        notice = (archive ? 'Could not archive the goal. ' : 'Could not restore the goal. ') + res.error.message;
      } else if (archive && expandedId === id) {
        expandedId = null;
      }
      return load(true);
    });
  }

  function onDelete(id) {
    const g = findGoal(id);
    const c = ctx;
    if (!g || !c || busy[id]) return;
    const count = milestonesFor(id).length;
    const msg = 'Delete "' + g.title + '"' + (count ? ' and its ' + count + ' milestone' + (count === 1 ? '' : 's') : '') + '? This cannot be undone.';
    if (!window.confirm(msg)) return;
    const gen = generation;
    busy[id] = true;
    notice = '';
    OrvianRepository.deleteGoal(c, id).then(function (res) {
      delete busy[id];
      if (!isCurrent(gen, c)) return;
      if (res.error) {
        notice = 'Could not delete the goal. ' + res.error.message;
      } else {
        if (expandedId === id) expandedId = null;
        if (formMode === 'edit' && editingId === id) {
          formMode = null;
          editingId = null;
          formError = '';
          paintForm(false);
        }
      }
      return load(true);
    });
  }

  // ---- Milestone actions ----
  function onMilestoneAdd(e) {
    e.preventDefault();
    const c = ctx;
    const form = e.target;
    const goalId = form.getAttribute('data-goal-id');
    const key = 'new:' + goalId;
    if (!c || busy[key]) return;
    const data = new FormData(form);
    const gen = generation;
    busy[key] = true;
    milestoneError = '';
    OrvianRepository.createGoalMilestone(c, goalId, {
      title: data.get('title'),
      dueDate: data.get('dueDate')
    }).then(function (res) {
      delete busy[key];
      if (!isCurrent(gen, c)) return;
      if (res.error) {
        milestoneError = res.error.message;
        return paintList();
      }
      milestoneError = '';
      return load(true);
    });
  }

  function onMilestoneEdit(e) {
    e.preventDefault();
    const c = ctx;
    const form = e.target;
    const id = form.getAttribute('data-milestone-id');
    if (!c || busy[id]) return;
    const data = new FormData(form);
    const gen = generation;
    busy[id] = true;
    milestoneError = '';
    OrvianRepository.updateGoalMilestone(c, id, {
      title: data.get('title'),
      dueDate: data.get('dueDate')
    }).then(function (res) {
      delete busy[id];
      if (!isCurrent(gen, c)) return;
      if (res.error) {
        notice = 'Could not save the milestone. ' + res.error.message;
      } else {
        editingMilestoneId = null;
      }
      return load(true);
    });
  }

  function onMilestoneToggle(id) {
    const m = findMilestone(id);
    const c = ctx;
    if (!m || !c || busy[id]) return;
    const gen = generation;
    busy[id] = true;
    notice = '';
    OrvianRepository.setGoalMilestoneDone(c, id, !m.done).then(function (res) {
      delete busy[id];
      if (!isCurrent(gen, c)) return;
      if (res.error) notice = 'Could not update the milestone. ' + res.error.message;
      return load(true);
    });
  }

  function onMilestoneDelete(id) {
    const m = findMilestone(id);
    const c = ctx;
    if (!m || !c || busy[id]) return;
    if (!window.confirm('Delete milestone "' + m.title + '"? This cannot be undone.')) return;
    const gen = generation;
    busy[id] = true;
    notice = '';
    OrvianRepository.deleteGoalMilestone(c, id).then(function (res) {
      delete busy[id];
      if (!isCurrent(gen, c)) return;
      if (res.error) notice = 'Could not delete the milestone. ' + res.error.message;
      if (editingMilestoneId === id) editingMilestoneId = null;
      return load(true);
    });
  }

  // ---- Event wiring ----
  function onClick(e) {
    const b = e.target.closest ? e.target.closest('button') : null;
    if (!b) return;
    if (b.hasAttribute('data-goals-new')) return openForm('new', null);
    if (b.hasAttribute('data-goal-cancel')) return closeForm();
    if (b.hasAttribute('data-goal-tab')) return setTab(b.getAttribute('data-goal-tab') === 'archived');
    if (b.hasAttribute('data-goal-toggle')) {
      const id = b.getAttribute('data-goal-toggle');
      expandedId = expandedId === id ? null : id;
      editingMilestoneId = null;
      milestoneError = '';
      return paintList();
    }
    if (b.hasAttribute('data-goal-edit')) {
      const id = b.getAttribute('data-goal-edit');
      if (findGoal(id)) openForm('edit', id);
      return;
    }
    if (b.hasAttribute('data-goal-archive')) return onArchive(b.getAttribute('data-goal-archive'), true);
    if (b.hasAttribute('data-goal-restore')) return onArchive(b.getAttribute('data-goal-restore'), false);
    if (b.hasAttribute('data-goal-delete')) return onDelete(b.getAttribute('data-goal-delete'));
    if (b.hasAttribute('data-milestone-toggle')) return onMilestoneToggle(b.getAttribute('data-milestone-toggle'));
    if (b.hasAttribute('data-milestone-edit')) {
      editingMilestoneId = b.getAttribute('data-milestone-edit');
      milestoneError = '';
      return paintList();
    }
    if (b.hasAttribute('data-milestone-cancel')) {
      editingMilestoneId = null;
      return paintList();
    }
    if (b.hasAttribute('data-milestone-delete')) return onMilestoneDelete(b.getAttribute('data-milestone-delete'));
    if (b.hasAttribute('data-goals-retry')) return load(false);
  }

  function onSubmit(e) {
    const t = e.target;
    if (!t || !t.hasAttribute) return;
    if (t.hasAttribute('data-goal-form')) return onGoalSubmit(e);
    if (t.hasAttribute('data-milestone-form')) return onMilestoneAdd(e);
    if (t.hasAttribute('data-milestone-edit-form')) return onMilestoneEdit(e);
  }

  function onInput(e) {
    if (e.target.hasAttribute && e.target.hasAttribute('data-goals-search')) {
      query = e.target.value;
      paintList();
    }
  }

  function onChange(e) {
    if (e.target.hasAttribute && e.target.hasAttribute('data-goals-sort')) {
      sortKey = e.target.value === 'progress' || e.target.value === 'created' ? e.target.value : 'target';
      paintList();
    }
  }

  // Called by the router after the Goals HTML is in place.
  function mount(el) {
    if (!el) return;
    if (!el.dataset.goalsBound) {
      el.dataset.goalsBound = 'true';
      el.addEventListener('click', onClick);
      el.addEventListener('input', onInput);
      el.addEventListener('change', onChange);
      el.addEventListener('submit', onSubmit);
    }
    generation++;
    ctx = OrvianAccounts.getContext();
    goals = [];
    milestones = [];
    loadState = 'loading';
    notice = '';
    formMode = null;
    editingId = null;
    formError = '';
    saving = false;
    expandedId = null;
    editingMilestoneId = null;
    milestoneError = '';
    Object.keys(busy).forEach(function (k) { delete busy[k]; });
    load(false);
  }

  window.OrvianViews.goals = function () { return shell(); };
  window.OrvianViews.goalsMount = mount;
})();
