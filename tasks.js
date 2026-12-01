// Tasks view: create, edit, complete, reopen and delete tasks in the active account.
// Data comes from OrvianRepository, scoped to the active account. Results are applied only while
// the same user and account are still active. Filters, search and sorting run on the loaded list.
window.OrvianViews = window.OrvianViews || {};

(function () {
  const esc = OrvianUI.esc;
  const icon = OrvianIcons.svg;
  const TASK_LIMIT = 200;
  const FILTERS = [
    { value: 'all', label: 'All' },
    { value: 'pending', label: 'Pending' },
    { value: 'completed', label: 'Completed' }
  ];
  const SORTS = [
    { value: 'due', label: 'Due date' },
    { value: 'created', label: 'Date created' }
  ];
  const PRIORITIES = [
    { value: 'high', label: 'High' },
    { value: 'medium', label: 'Medium' },
    { value: 'low', label: 'Low' }
  ];

  let generation = 0;
  let ctx = null;             // { userId, accountId } of the mounted view
  let tasks = [];
  let loadState = 'loading';  // loading | ready | error
  let filter = 'all';
  let sortKey = 'due';
  let query = '';
  let notice = '';            // message for failed toggles, deletes and refreshes
  let formMode = null;        // null | 'new' | 'edit'
  let editingId = null;
  let formError = '';
  let saving = false;
  const busy = {};            // taskId -> true while a toggle or delete is running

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
  function isOverdue(t) { return !t.done && !!t.dueDate && t.dueDate < todayKey(); }
  // dueDate is a local YYYY-MM-DD key.
  function dueLabel(key) {
    const p = key.split('-').map(Number);
    const opts = { weekday: 'short', month: 'short', day: 'numeric' };
    if (p[0] !== new Date().getFullYear()) opts.year = 'numeric';
    return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString(undefined, opts);
  }
  function shortDate(iso) {
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }
  // A response is applied only if the same mount and the same account are still active.
  function isCurrent(gen, c) {
    const now = OrvianAccounts.getContext();
    return gen === generation && !!c && !!now && now.accountId === c.accountId && now.userId === c.userId;
  }
  function byCreatedDesc(a, b) { return timeOf(b.createdAt) - timeOf(a.createdAt); }
  function byDueAsc(a, b) {
    if (a.dueDate === b.dueDate) return byCreatedDesc(a, b);
    if (!a.dueDate) return 1;   // tasks without a due date go last
    if (!b.dueDate) return -1;
    return a.dueDate < b.dueDate ? -1 : 1;
  }
  function visible() {
    const q = query.trim().toLowerCase();
    const list = tasks.filter(function (t) {
      if (filter === 'pending' && t.done) return false;
      if (filter === 'completed' && !t.done) return false;
      if (!q) return true;
      return (t.title + ' ' + t.description + ' ' + t.category).toLowerCase().indexOf(q) !== -1;
    });
    return list.slice().sort(sortKey === 'created' ? byCreatedDesc : byDueAsc);
  }

  // ---- Markup ----
  function shell() {
    const filters = FILTERS.map(function (f) {
      return '<button type="button" class="tasks-filter" data-tasks-filter="' + f.value + '" aria-pressed="' +
        (f.value === filter ? 'true' : 'false') + '">' + esc(f.label) + '</button>';
    }).join('');
    const sorts = SORTS.map(function (s) {
      return '<option value="' + s.value + '"' + (s.value === sortKey ? ' selected' : '') + '>' + esc(s.label) + '</option>';
    }).join('');
    return '<section class="tasks-hub" data-tasks-root>' +
      '<div class="tasks-toolbar card">' +
        '<div class="tasks-toolbar-row">' +
          '<input class="tasks-search" type="search" placeholder="Search title, description or category" aria-label="Search tasks" data-tasks-search value="' + esc(query) + '" />' +
          '<button class="btn tasks-new" type="button" data-tasks-new>' + icon('plus') + '<span>New task</span></button>' +
        '</div>' +
        '<div class="tasks-toolbar-row">' +
          '<div class="tasks-filters" role="group" aria-label="Show tasks">' + filters + '</div>' +
          '<label class="tasks-sort-label"><span class="muted">Sort by</span>' +
            '<select class="tasks-sort" data-tasks-sort>' + sorts + '</select></label>' +
        '</div>' +
        '<p class="tasks-summary muted" data-tasks-summary role="status" aria-live="polite"></p>' +
      '</div>' +
      '<p class="auth-msg is-error" role="alert" data-tasks-notice hidden></p>' +
      '<div data-tasks-form></div>' +
      '<div data-tasks-list></div>' +
    '</section>';
  }

  function formHtml() {
    const editing = formMode === 'edit';
    const t = editing ? tasks.find(function (x) { return x.id === editingId; }) : null;
    if (editing && !t) return '';
    const priorityKey = t ? t.priorityKey : 'medium';
    const options = PRIORITIES.map(function (p) {
      return '<option value="' + p.value + '"' + (p.value === priorityKey ? ' selected' : '') + '>' + esc(p.label) + '</option>';
    }).join('');
    return '<section class="card tasks-form" aria-labelledby="tasks-form-title">' +
      '<h2 id="tasks-form-title">' + (editing ? 'Edit task' : 'New task') + '</h2>' +
      '<form data-task-form novalidate>' +
        '<div class="field"><label for="task-title">Title</label>' +
          '<input id="task-title" name="title" type="text" maxlength="300" required autocomplete="off" value="' +
          esc(t ? t.title : '') + '" /></div>' +
        '<div class="field"><label for="task-description">Description</label>' +
          '<textarea id="task-description" name="description" rows="3" maxlength="5000" placeholder="Optional details">' +
          esc(t ? t.description : '') + '</textarea></div>' +
        '<div class="tasks-form-grid">' +
          '<div class="field"><label for="task-due">Due date</label>' +
            '<input id="task-due" name="dueDate" type="date" value="' + esc(t && t.dueDate ? t.dueDate : '') + '" /></div>' +
          '<div class="field"><label for="task-priority">Priority</label>' +
            '<select id="task-priority" name="priority">' + options + '</select></div>' +
          '<div class="field"><label for="task-category">Category</label>' +
            '<input id="task-category" name="category" type="text" maxlength="60" placeholder="e.g. Work" value="' +
            esc(t ? t.category : '') + '" /></div>' +
        '</div>' +
        '<p class="auth-msg is-error" role="alert" data-task-form-error hidden></p>' +
        '<div class="tasks-form-actions">' +
          '<button class="btn btn-ghost" type="button" data-task-cancel>Cancel</button>' +
          '<button class="btn" type="submit" data-task-save>' + (editing ? 'Save changes' : 'Create task') + '</button>' +
        '</div>' +
      '</form>' +
    '</section>';
  }

  function itemHtml(t) {
    const id = esc(t.id);
    const title = esc(t.title);
    const overdue = isOverdue(t);
    const meta = [];
    if (t.dueDate) {
      meta.push('<span class="task-due' + (overdue ? ' is-overdue' : '') + '">' +
        (overdue ? 'Overdue \u00b7 ' : 'Due ') + esc(dueLabel(t.dueDate)) + '</span>');
    }
    meta.push('<span class="tag' + (t.priorityKey === 'high' ? ' tag-warn' : '') + '">' + esc(t.priority) + ' priority</span>');
    if (t.category) meta.push('<span class="tag">' + esc(t.category) + '</span>');
    if (t.done && t.completedAt) meta.push('<span class="muted">Completed ' + esc(shortDate(t.completedAt)) + '</span>');
    return '<li class="task-item' + (t.done ? ' is-done' : '') + (overdue ? ' is-overdue' : '') + '">' +
      '<button type="button" class="task-check' + (t.done ? ' is-on' : '') + '" data-task-toggle="' + id +
        '" data-focus="toggle:' + id + '" aria-label="' + (t.done ? 'Reopen task: ' : 'Complete task: ') + title + '">' +
        (t.done ? icon('check') : '') + '</button>' +
      '<div class="task-main"><span class="task-title">' + title + '</span>' +
        (t.description ? '<span class="muted task-desc">' + esc(t.description) + '</span>' : '') +
        '<span class="task-meta">' + meta.join('') + '</span></div>' +
      '<div class="task-actions">' +
        '<button class="btn btn-ghost task-btn" type="button" data-task-edit="' + id + '" data-focus="edit:' + id +
          '" aria-label="Edit task: ' + title + '">Edit</button>' +
        '<button class="btn btn-ghost task-btn task-delete" type="button" data-task-delete="' + id +
          '" data-focus="delete:' + id + '" aria-label="Delete task: ' + title + '">Delete</button>' +
      '</div>' +
    '</li>';
  }

  function groupHtml(key, label, items, emptyText) {
    return '<section class="card tasks-group" aria-labelledby="tasks-' + key + '-title">' +
      '<h2 class="tasks-group-title" id="tasks-' + key + '-title">' + esc(label) + ' <span class="muted">' + items.length + '</span></h2>' +
      (items.length
        ? '<ul class="tasks-items">' + items.map(itemHtml).join('') + '</ul>'
        : '<p class="muted tasks-state">' + esc(emptyText) + '</p>') +
    '</section>';
  }

  // ---- Painting: each function only touches its own region ----
  function paintNotice() {
    const el = find('[data-tasks-notice]');
    if (!el) return;
    el.textContent = notice;
    el.hidden = !notice;
  }

  function paintControls() {
    const root = find('[data-tasks-root]');
    if (!root) return;
    root.querySelectorAll('[data-tasks-filter]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-tasks-filter') === filter ? 'true' : 'false');
    });
    const summary = find('[data-tasks-summary]');
    if (!summary) return;
    if (loadState !== 'ready') { summary.textContent = ''; return; }
    const pending = tasks.filter(function (t) { return !t.done; }).length;
    const overdue = tasks.filter(isOverdue).length;
    let text = pending + ' pending \u00b7 ' + overdue + ' overdue \u00b7 ' + (tasks.length - pending) + ' completed';
    if (tasks.length >= TASK_LIMIT) text += ' \u00b7 showing the first ' + TASK_LIMIT + ' tasks';
    summary.textContent = text;
  }

  function paintList() {
    const el = find('[data-tasks-list]');
    if (!el) return;
    if (loadState === 'loading') {
      el.innerHTML = '<p class="muted tasks-state" role="status">Loading tasks\u2026</p>';
      return;
    }
    if (loadState === 'error') {
      el.innerHTML = '<div class="auth-msg is-error" role="alert"><span>Could not load your tasks. Check your connection, then try again.</span> ' +
        '<button class="btn-link" type="button" data-tasks-retry>Try again</button></div>';
      return;
    }
    if (!tasks.length) {
      el.innerHTML = '<p class="muted tasks-state">No tasks yet. Select New task to create your first one.</p>';
      return;
    }
    const list = visible();
    const pending = list.filter(function (t) { return !t.done; });
    const completed = list.filter(function (t) { return t.done; });
    if (!pending.length && !completed.length) {
      el.innerHTML = '<p class="muted tasks-state">No tasks match your search or filter.</p>';
      return;
    }
    // Keep keyboard focus on the control the user was using, since the list is re-rendered.
    const active = document.activeElement;
    const focusKey = active && el.contains(active) ? active.getAttribute('data-focus') : null;
    let html = '';
    if (filter !== 'completed') html += groupHtml('pending', 'Pending', pending, 'No pending tasks.');
    if (filter !== 'pending') html += groupHtml('completed', 'Completed', completed, 'No completed tasks.');
    el.innerHTML = html;
    if (focusKey) {
      const next = el.querySelector('[data-focus="' + focusKey + '"]');
      if (next) next.focus({ preventScroll: true });
    }
  }

  function paintFormError() {
    const el = find('[data-task-form-error]');
    if (!el) return;
    el.textContent = formError;
    el.hidden = !formError;
  }

  function setSaving(on) {
    const btn = find('[data-task-save]');
    if (!btn) return;
    btn.disabled = on;
    btn.textContent = on ? 'Saving\u2026' : (formMode === 'edit' ? 'Save changes' : 'Create task');
  }

  function paintForm(focusTitle) {
    const el = find('[data-tasks-form]');
    if (!el) return;
    el.innerHTML = formMode ? formHtml() : '';
    if (formMode && focusTitle) {
      const input = find('#task-title');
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
    return OrvianRepository.listTasks(c, { limit: TASK_LIMIT }).then(function (res) {
      if (!isCurrent(gen, c)) return;
      if (res.error) {
        console.error('Tasks failed to load', res.error);
        if (silent && loadState === 'ready') {
          notice = 'Could not refresh tasks. ' + res.error.message;
        } else {
          loadState = 'error';
        }
      } else {
        tasks = res.data;
        loadState = 'ready';
        // The task being edited may have been removed elsewhere; close its form.
        if (formMode === 'edit' && !tasks.some(function (t) { return t.id === editingId; })) {
          formMode = null;
          editingId = null;
          formError = '';
          paintForm(false);
        }
      }
      paintAll();
    });
  }

  // ---- Actions ----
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
    const btn = find('[data-tasks-new]');
    if (btn) btn.focus();
  }

  function findTask(id) {
    return tasks.find(function (t) { return t.id === id; }) || null;
  }

  // Completing sets completed_at; reopening clears it. The repository keeps done and completed_at together.
  function onToggle(id) {
    const t = findTask(id);
    const c = ctx;
    if (!t || !c || busy[id]) return;
    const gen = generation;
    busy[id] = true;
    notice = '';
    OrvianRepository.setTaskDone(c, id, !t.done).then(function (res) {
      delete busy[id];
      if (!isCurrent(gen, c)) return;
      if (res.error) notice = 'Could not update the task. ' + res.error.message;
      return load(true);
    });
  }

  function onDelete(id) {
    const t = findTask(id);
    const c = ctx;
    if (!t || !c || busy[id]) return;
    if (!window.confirm('Delete "' + t.title + '"? This cannot be undone.')) return;
    const gen = generation;
    busy[id] = true;
    notice = '';
    OrvianRepository.deleteTask(c, id).then(function (res) {
      delete busy[id];
      if (!isCurrent(gen, c)) return;
      if (res.error) {
        notice = 'Could not delete the task. ' + res.error.message;
      } else if (formMode === 'edit' && editingId === id) {
        formMode = null;
        editingId = null;
        formError = '';
        paintForm(false);
      }
      return load(true);
    });
  }

  function onSubmit(e) {
    const form = e.target.closest ? e.target.closest('[data-task-form]') : null;
    if (!form) return;
    e.preventDefault();
    const c = ctx;
    if (saving || !c) return;
    const data = new FormData(form);
    const input = {
      title: data.get('title'),
      description: data.get('description'),
      dueDate: data.get('dueDate'),
      priority: data.get('priority'),
      category: data.get('category')
    };
    const mode = formMode;
    const id = editingId;
    const gen = generation;
    saving = true;
    formError = '';
    paintFormError();
    setSaving(true);
    const req = mode === 'edit'
      ? OrvianRepository.updateTask(c, id, input)
      : OrvianRepository.createTask(c, input);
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
      return load(true);
    });
  }

  function onClick(e) {
    const b = e.target.closest ? e.target.closest('button') : null;
    if (!b) return;
    if (b.hasAttribute('data-tasks-new')) return openForm('new', null);
    if (b.hasAttribute('data-task-cancel')) return closeForm();
    if (b.hasAttribute('data-task-edit')) {
      const id = b.getAttribute('data-task-edit');
      if (findTask(id)) openForm('edit', id);
      return;
    }
    if (b.hasAttribute('data-task-delete')) return onDelete(b.getAttribute('data-task-delete'));
    if (b.hasAttribute('data-task-toggle')) return onToggle(b.getAttribute('data-task-toggle'));
    if (b.hasAttribute('data-tasks-filter')) {
      filter = b.getAttribute('data-tasks-filter');
      paintControls();
      paintList();
      return;
    }
    if (b.hasAttribute('data-tasks-retry')) return load(false);
  }

  function onInput(e) {
    if (e.target.hasAttribute && e.target.hasAttribute('data-tasks-search')) {
      query = e.target.value;
      paintList();
    }
  }

  function onChange(e) {
    if (e.target.hasAttribute && e.target.hasAttribute('data-tasks-sort')) {
      sortKey = e.target.value === 'created' ? 'created' : 'due';
      paintList();
    }
  }

  // Called by the router after the Tasks HTML is in place.
  function mount(el) {
    if (!el) return;
    if (!el.dataset.tasksBound) {
      el.dataset.tasksBound = 'true';
      el.addEventListener('click', onClick);
      el.addEventListener('input', onInput);
      el.addEventListener('change', onChange);
      el.addEventListener('submit', onSubmit);
    }
    generation++;
    ctx = OrvianAccounts.getContext();
    tasks = [];
    loadState = 'loading';
    notice = '';
    formMode = null;
    editingId = null;
    formError = '';
    saving = false;
    Object.keys(busy).forEach(function (k) { delete busy[k]; });
    load(false);
  }

  window.OrvianViews.tasks = function () { return shell(); };
  window.OrvianViews.tasksMount = mount;
})();
