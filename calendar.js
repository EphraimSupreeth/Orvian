// Calendar view: month, week and day views of the active account's events.
// Data comes from OrvianRepository.listEvents (overlap query over the visible period). Responses are applied
// only while the same user and account are still active. Times are local. All-day events show no clock times.
window.OrvianViews = window.OrvianViews || {};

(function () {
  const esc = OrvianUI.esc;
  const icon = OrvianIcons.svg;
  const EVENT_LIMIT = 1000;
  const MAX_CHIPS = 3;
  const MAX_DOTS = 4;
  const MODES = [
    { value: 'month', label: 'Month' },
    { value: 'week', label: 'Week' },
    { value: 'day', label: 'Day' }
  ];
  const COLORS = [
    { value: '', label: 'No colour' },
    { value: '#D6AD70', label: 'Ochre' },
    { value: '#8EBA91', label: 'Sage' },
    { value: '#6FA8DC', label: 'Blue' },
    { value: '#C27BA0', label: 'Plum' },
    { value: '#E06666', label: 'Red' },
    { value: '#B4A7D6', label: 'Lavender' }
  ];
  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  let generation = 0;
  let ctx = null;
  let mode = 'month';
  let anchor = startOfDay(new Date());
  let selectedKey = todayKey();
  let events = [];
  let loadState = 'loading';  // loading | ready | error
  let notice = '';
  let detailId = null;
  let formMode = null;        // null | 'new' | 'edit'
  let editingId = null;
  let formError = '';
  let saving = false;
  const busy = {};

  // ---- Date helpers (local time) ----
  function find(sel) {
    const v = document.getElementById('view');
    return v ? v.querySelector(sel) : null;
  }
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function keyOf(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function todayKey() { return keyOf(new Date()); }
  function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
  function dayFromKey(k) {
    const p = k.split('-').map(Number);
    return new Date(p[0], p[1] - 1, p[2]);
  }
  function startOfWeek(d) { return addDays(startOfDay(d), -d.getDay()); }
  function dayLabel(key, long) {
    const d = dayFromKey(key);
    const opts = long
      ? { weekday: 'long', month: 'long', day: 'numeric' }
      : { weekday: 'short', month: 'short', day: 'numeric' };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return d.toLocaleDateString(undefined, opts);
  }
  function findEvent(id) {
    return events.find(function (e) { return e.id === id; }) || null;
  }
  function colorOf(ev) { return ev.color || 'var(--primary)'; }
  function byStart(a, b) {
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    return a.startMs - b.startMs;
  }
  // A response is applied only if the same mount and the same account are still active.
  function isCurrent(gen, c) {
    const now = OrvianAccounts.getContext();
    return gen === generation && !!c && !!now && now.accountId === c.accountId && now.userId === c.userId;
  }

  // Visible period: [from, to) plus its heading.
  function periodOf() {
    if (mode === 'day') {
      const from = startOfDay(anchor);
      return { from: from, to: addDays(from, 1), title: dayLabel(keyOf(anchor), true) };
    }
    if (mode === 'week') {
      const from = startOfWeek(anchor);
      const last = addDays(from, 6);
      return {
        from: from,
        to: addDays(from, 7),
        title: from.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' \u2013 ' +
          last.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
      };
    }
    // Month: six weeks starting on the Sunday on or before the 1st.
    const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const from = startOfWeek(first);
    return {
      from: from,
      to: addDays(from, 42),
      title: anchor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
    };
  }

  // Events keyed by local day. Clipped to the period, sorted all-day first, then by start.
  function buildDayMap(from, to) {
    const map = {};
    const firstKey = keyOf(from);
    const lastKey = keyOf(addDays(to, -1));
    events.forEach(function (ev) {
      const startKey = ev.dateKey > firstKey ? ev.dateKey : firstKey;
      const endKey = ev.lastDateKey < lastKey ? ev.lastDateKey : lastKey;
      if (startKey > endKey) return;
      let cur = dayFromKey(startKey);
      let guard = 0;
      while (keyOf(cur) <= endKey && guard++ < 400) {
        const k = keyOf(cur);
        (map[k] = map[k] || []).push(ev);
        cur = addDays(cur, 1);
      }
    });
    Object.keys(map).forEach(function (k) { map[k].sort(byStart); });
    return map;
  }

  // ---- Markup ----
  function shell() {
    const modes = MODES.map(function (m) {
      return '<button type="button" class="tasks-filter" data-cal-mode="' + m.value + '" aria-pressed="' +
        (m.value === mode ? 'true' : 'false') + '">' + m.label + '</button>';
    }).join('');
    return '<section class="cal-hub" data-cal-root>' +
      '<div class="card cal-toolbar">' +
        '<div class="cal-nav">' +
          '<button class="icon-btn" type="button" data-cal-prev aria-label="Previous" title="Previous">' + icon('arrow') + '</button>' +
          '<h2 class="cal-title" data-cal-title aria-live="polite"></h2>' +
          '<button class="icon-btn" type="button" data-cal-next aria-label="Next" title="Next">' + icon('arrow') + '</button>' +
        '</div>' +
        '<div class="cal-actions">' +
          '<div class="cal-actions-left">' +
            '<button class="btn btn-ghost" type="button" data-cal-today>Today</button>' +
            '<div class="tasks-filters" role="group" aria-label="Calendar view">' + modes + '</div>' +
          '</div>' +
          '<button class="btn cal-new" type="button" data-cal-new>' + icon('plus') + '<span>New event</span></button>' +
        '</div>' +
      '</div>' +
      '<p class="auth-msg is-error" role="alert" data-cal-notice hidden></p>' +
      '<div data-cal-form></div>' +
      '<div data-cal-body></div>' +
    '</section>';
  }

  function chipHtml(ev) {
    const time = ev.allDay ? '' : '<span class="cal-chip-time">' + esc(ev.time) + '</span>';
    return '<button type="button" class="cal-chip' + (ev.allDay ? ' is-allday' : '') + '" data-cal-event="' + esc(ev.id) +
      '" data-focus="ev:' + esc(ev.id) + '" style="--ev:' + esc(colorOf(ev)) + '" title="' + esc(ev.title) + '">' +
      time + esc(ev.title) + '</button>';
  }

  function agendaItemHtml(ev) {
    const when = ev.allDay ? 'All day' : ev.time + (ev.endTime ? ' \u2013 ' + ev.endTime : '');
    const meta = [];
    if (ev.lastDateKey !== ev.dateKey) meta.push('Until ' + dayLabel(ev.lastDateKey, false));
    if (ev.location) meta.push(ev.location);
    if (ev.category) meta.push(ev.category);
    return '<li><button type="button" class="cal-agenda-item" data-cal-event="' + esc(ev.id) +
      '" data-focus="ev:' + esc(ev.id) + '">' +
      '<span class="cal-agenda-time">' + esc(when) + '</span>' +
      '<span class="cal-swatch" style="--ev:' + esc(colorOf(ev)) + '" aria-hidden="true"></span>' +
      '<span class="cal-agenda-main"><span class="cal-agenda-title">' + esc(ev.title) + '</span>' +
      (meta.length ? '<span class="cal-agenda-meta">' + esc(meta.join(' \u00b7 ')) + '</span>' : '') +
      '</span></button></li>';
  }

  function monthHtml(p, map) {
    const todayK = todayKey();
    const cells = [];
    for (let i = 0; i < 42; i++) {
      const d = addDays(p.from, i);
      const key = keyOf(d);
      const list = map[key] || [];
      const inMonth = d.getMonth() === anchor.getMonth();
      const isSel = key === selectedKey;
      const cls = 'cal-cell' + (inMonth ? '' : ' is-other') + (key === todayK ? ' is-today' : '') + (isSel ? ' is-selected' : '');
      const label = d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) +
        (list.length ? ', ' + list.length + ' event' + (list.length === 1 ? '' : 's') : '');
      cells.push('<div class="' + cls + '">' +
        '<button type="button" class="cal-date" data-cal-select="' + key + '" aria-label="' + esc(label) +
          '" aria-pressed="' + (isSel ? 'true' : 'false') + '">' + d.getDate() + '</button>' +
        '<div class="cal-chips">' + list.slice(0, MAX_CHIPS).map(chipHtml).join('') +
          (list.length > MAX_CHIPS
            ? '<button type="button" class="cal-more" data-cal-select="' + key + '">+' + (list.length - MAX_CHIPS) + ' more</button>'
            : '') +
        '</div>' +
        '<div class="cal-dots" aria-hidden="true">' +
          list.slice(0, MAX_DOTS).map(function (ev) { return '<i style="--ev:' + esc(colorOf(ev)) + '"></i>'; }).join('') +
        '</div>' +
      '</div>');
    }
    return '<div class="card cal-month"><div class="cal-weekdays" aria-hidden="true">' +
      WEEKDAYS.map(function (w) { return '<span>' + w + '</span>'; }).join('') +
      '</div><div class="cal-grid">' + cells.join('') + '</div></div>';
  }

  // Compact list for the selected day. Also the mobile view of the month.
  function agendaHtml(map) {
    const list = map[selectedKey] || [];
    return '<section class="card cal-agenda" aria-labelledby="cal-agenda-title">' +
      '<h2 id="cal-agenda-title">' + esc(dayLabel(selectedKey, true)) + '</h2>' +
      (list.length
        ? '<ul class="cal-agenda-list">' + list.map(agendaItemHtml).join('') + '</ul>'
        : '<p class="muted">No events on this day.</p>') +
    '</section>';
  }

  function weekHtml(p, map) {
    const todayK = todayKey();
    const cols = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(p.from, i);
      const key = keyOf(d);
      const list = map[key] || [];
      cols.push('<section class="cal-week-col' + (key === todayK ? ' is-today' : '') + '" aria-label="' + esc(dayLabel(key, true)) + '">' +
        '<button type="button" class="cal-week-head" data-cal-open-day="' + key + '" aria-label="Open ' + esc(dayLabel(key, true)) + '">' +
          '<span>' + WEEKDAYS[d.getDay()] + '</span><strong>' + d.getDate() + '</strong></button>' +
        (list.length ? list.map(chipHtml).join('') : '<p class="muted cal-empty">No events</p>') +
      '</section>');
    }
    return '<div class="cal-week">' + cols.join('') + '</div>';
  }

  function dayHtml(map) {
    const list = map[keyOf(anchor)] || [];
    if (!list.length) return '<section class="card cal-day"><p class="muted">No events on this day.</p></section>';
    const allDay = list.filter(function (e) { return e.allDay; });
    const timed = list.filter(function (e) { return !e.allDay; });
    return '<section class="card cal-day">' +
      (allDay.length ? '<h2 class="cal-day-section">All day</h2><ul class="cal-agenda-list">' + allDay.map(agendaItemHtml).join('') + '</ul>' : '') +
      (timed.length ? '<h2 class="cal-day-section">Timed</h2><ul class="cal-agenda-list">' + timed.map(agendaItemHtml).join('') + '</ul>' : '') +
    '</section>';
  }

  function whenText(ev) {
    if (ev.allDay) {
      return ev.lastDateKey === ev.dateKey
        ? dayLabel(ev.dateKey, true) + ' \u00b7 All day'
        : dayLabel(ev.dateKey, true) + ' \u2013 ' + dayLabel(ev.lastDateKey, true) + ' \u00b7 All day';
    }
    const start = dayLabel(ev.dateKey, true) + ' \u00b7 ' + ev.time;
    if (!ev.endsAt) return start + ' (no end time)';
    if (ev.endDateKey === ev.dateKey) return start + ' \u2013 ' + ev.endTime;
    return start + ' \u2192 ' + dayLabel(ev.endDateKey, true) + ' \u00b7 ' + ev.endTime;
  }

  function detailHtml() {
    const ev = detailId ? findEvent(detailId) : null;
    if (!ev) return '';
    const id = esc(ev.id);
    return '<section class="card cal-detail" aria-labelledby="cal-detail-title">' +
      '<div class="cal-detail-head"><span class="cal-swatch" style="--ev:' + esc(colorOf(ev)) + '" aria-hidden="true"></span>' +
        '<h2 id="cal-detail-title">' + esc(ev.title) + '</h2>' +
        '<span class="tag">' + (ev.allDay ? 'All day' : 'Timed') + '</span></div>' +
      '<dl class="profile-dl">' +
        '<div class="profile-row"><dt class="muted">When</dt><dd>' + esc(whenText(ev)) + '</dd></div>' +
        '<div class="profile-row"><dt class="muted">Location</dt><dd>' + esc(ev.location || '\u2014') + '</dd></div>' +
        '<div class="profile-row"><dt class="muted">Category</dt><dd>' + esc(ev.category || '\u2014') + '</dd></div>' +
        (ev.description ? '<div class="profile-row"><dt class="muted">Description</dt><dd>' + esc(ev.description) + '</dd></div>' : '') +
      '</dl>' +
      '<div class="cal-detail-actions">' +
        '<button class="btn btn-ghost" type="button" data-cal-detail-close>Close</button>' +
        '<button class="btn btn-ghost" type="button" data-cal-edit="' + id + '" data-focus="edit:' + id + '" aria-label="Edit event: ' + esc(ev.title) + '">Edit</button>' +
        '<button class="btn btn-ghost task-delete" type="button" data-cal-delete="' + id + '" data-focus="delete:' + id + '" aria-label="Delete event: ' + esc(ev.title) + '">Delete</button>' +
      '</div>' +
    '</section>';
  }

  // Form values: a new event starts on the selected day at 09:00. An edit fills in the stored values.
  function prefill(ev) {
    if (!ev) {
      return { title: '', description: '', location: '', category: '', color: '', allDay: false,
        startDate: selectedKey, startTime: '09:00', endDate: '', endTime: '' };
    }
    return {
      title: ev.title,
      description: ev.description,
      location: ev.location,
      category: ev.category,
      color: (ev.color || '').toUpperCase(),
      allDay: ev.allDay,
      startDate: ev.dateKey,
      startTime: ev.allDay ? '09:00' : ev.time,
      endDate: ev.allDay ? (ev.lastDateKey !== ev.dateKey ? ev.lastDateKey : '') : (ev.endsAt ? ev.endDateKey : ''),
      endTime: ev.allDay ? '' : (ev.endTime || '')
    };
  }

  function formHtml() {
    const editing = formMode === 'edit';
    const ev = editing ? findEvent(editingId) : null;
    if (editing && !ev) return '';
    const v = prefill(ev);
    const colorOptions = COLORS.map(function (c) {
      return '<option value="' + c.value + '"' + (c.value === v.color ? ' selected' : '') + '>' + esc(c.label) + '</option>';
    }).join('');
    const timeHidden = v.allDay ? ' hidden' : '';
    return '<section class="card tasks-form cal-form" aria-labelledby="cal-form-title">' +
      '<h2 id="cal-form-title">' + (editing ? 'Edit event' : 'New event') + '</h2>' +
      '<form data-cal-form-el novalidate>' +
        '<div class="field"><label for="cal-title">Title</label>' +
          '<input id="cal-title" name="title" type="text" maxlength="300" required autocomplete="off" value="' + esc(v.title) + '" /></div>' +
        '<label class="cal-check" for="cal-allday"><input id="cal-allday" name="allDay" type="checkbox" data-cal-allday' +
          (v.allDay ? ' checked' : '') + ' /> All-day event</label>' +
        '<div class="cal-form-times">' +
          '<div class="field"><label for="cal-start-date">Start date</label>' +
            '<input id="cal-start-date" name="startDate" type="date" required value="' + esc(v.startDate) + '" /></div>' +
          '<div class="field" data-cal-time' + timeHidden + '><label for="cal-start-time">Start time</label>' +
            '<input id="cal-start-time" name="startTime" type="time" value="' + esc(v.startTime) + '" /></div>' +
          '<div class="field"><label for="cal-end-date">End date (optional)</label>' +
            '<input id="cal-end-date" name="endDate" type="date" value="' + esc(v.endDate) + '" /></div>' +
          '<div class="field" data-cal-time' + timeHidden + '><label for="cal-end-time">End time (optional)</label>' +
            '<input id="cal-end-time" name="endTime" type="time" value="' + esc(v.endTime) + '" /></div>' +
        '</div>' +
        '<p class="muted cal-hint">All-day events have no clock times. Leave the end date empty for a single day. Timed events with no end time are treated as a single moment.</p>' +
        '<div class="cal-form-times">' +
          '<div class="field"><label for="cal-location">Location</label>' +
            '<input id="cal-location" name="location" type="text" maxlength="300" autocomplete="off" value="' + esc(v.location) + '" /></div>' +
          '<div class="field"><label for="cal-category">Category</label>' +
            '<input id="cal-category" name="category" type="text" maxlength="60" placeholder="e.g. Work" value="' + esc(v.category) + '" /></div>' +
        '</div>' +
        '<div class="field"><label for="cal-color">Colour</label><select id="cal-color" name="color">' + colorOptions + '</select></div>' +
        '<div class="field"><label for="cal-description">Description</label>' +
          '<textarea id="cal-description" name="description" rows="3" maxlength="5000" placeholder="Optional details">' + esc(v.description || '') + '</textarea></div>' +
        '<p class="auth-msg is-error" role="alert" data-cal-form-error hidden></p>' +
        '<div class="tasks-form-actions">' +
          '<button class="btn btn-ghost" type="button" data-cal-cancel>Cancel</button>' +
          '<button class="btn" type="submit" data-cal-save>' + (editing ? 'Save changes' : 'Create event') + '</button>' +
        '</div>' +
      '</form>' +
    '</section>';
  }

  // ---- Painting: each function only touches its own region ----
  function paintHeader() {
    const root = find('[data-cal-root]');
    if (!root) return;
    const title = root.querySelector('[data-cal-title]');
    if (title) title.textContent = periodOf().title;
    root.querySelectorAll('[data-cal-mode]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-cal-mode') === mode ? 'true' : 'false');
    });
  }

  function paintNotice() {
    const el = find('[data-cal-notice]');
    if (!el) return;
    el.textContent = notice;
    el.hidden = !notice;
  }

  function paintBody() {
    const el = find('[data-cal-body]');
    if (!el) return;
    if (loadState === 'loading') {
      el.innerHTML = '<p class="muted tasks-state" role="status">Loading events\u2026</p>';
      return;
    }
    if (loadState === 'error') {
      el.innerHTML = '<div class="auth-msg is-error" role="alert"><span>Could not load your events. Check your connection, then try again.</span> ' +
        '<button class="btn-link" type="button" data-cal-retry>Try again</button></div>';
      return;
    }
    // Keep keyboard focus on the control the user was using, since the view is re-rendered.
    const active = document.activeElement;
    const focusKey = active && el.contains(active) ? active.getAttribute('data-focus') : null;
    const p = periodOf();
    const map = buildDayMap(p.from, p.to);
    let html = detailHtml();
    if (mode === 'week') html += weekHtml(p, map);
    else if (mode === 'day') html += dayHtml(map);
    else html += monthHtml(p, map) + agendaHtml(map);
    el.innerHTML = html;
    if (focusKey) {
      const next = el.querySelector('[data-focus="' + focusKey + '"]');
      if (next) next.focus({ preventScroll: true });
    }
  }

  function paintForm(focusTitle) {
    const el = find('[data-cal-form]');
    if (!el) return;
    el.innerHTML = formMode ? formHtml() : '';
    if (formMode && focusTitle) {
      const input = find('#cal-title');
      if (input) input.focus();
    }
  }

  function paintFormError() {
    const el = find('[data-cal-form-error]');
    if (!el) return;
    el.textContent = formError;
    el.hidden = !formError;
  }

  function setSaving(on) {
    const btn = find('[data-cal-save]');
    if (!btn) return;
    btn.disabled = on;
    btn.textContent = on ? 'Saving\u2026' : (formMode === 'edit' ? 'Save changes' : 'Create event');
  }

  function paintAll() {
    paintHeader();
    paintNotice();
    paintBody();
  }

  // ---- Loading ----
  // silent: refresh without clearing the view (used after writes).
  function load(silent) {
    const gen = generation;
    const c = ctx;
    if (!c) {
      loadState = 'error';
      paintAll();
      return Promise.resolve();
    }
    const p = periodOf();
    if (!silent) { loadState = 'loading'; paintAll(); }
    return OrvianRepository.listEvents(c, { from: p.from, to: p.to, limit: EVENT_LIMIT }).then(function (res) {
      if (!isCurrent(gen, c)) return;
      if (res.error) {
        console.error('Calendar events failed to load', res.error);
        if (silent && loadState === 'ready') {
          notice = 'Could not refresh events. ' + res.error.message;
        } else {
          loadState = 'error';
        }
      } else {
        events = res.data;
        loadState = 'ready';
        if (detailId && !findEvent(detailId)) detailId = null;
      }
      paintAll();
    });
  }

  // ---- Navigation ----
  function setMode(m) {
    if (MODES.every(function (x) { return x.value !== m; })) return;
    mode = m;
    detailId = null;
    notice = '';
    load(false);
  }

  function step(dir) {
    if (mode === 'month') anchor = new Date(anchor.getFullYear(), anchor.getMonth() + dir, 1);
    else if (mode === 'week') anchor = addDays(anchor, 7 * dir);
    else anchor = addDays(anchor, dir);
    selectedKey = keyOf(anchor);
    detailId = null;
    notice = '';
    load(false);
  }

  function goToday() {
    anchor = startOfDay(new Date());
    selectedKey = todayKey();
    detailId = null;
    notice = '';
    load(false);
  }

  // Month cell: select the day. Moves to that month if the cell belongs to a neighbouring month.
  function selectDay(key) {
    selectedKey = key;
    detailId = null;
    const d = dayFromKey(key);
    if (d.getMonth() !== anchor.getMonth() || d.getFullYear() !== anchor.getFullYear()) {
      anchor = d;
      load(false);
      return;
    }
    paintBody();
  }

  function openDay(key) {
    mode = 'day';
    anchor = dayFromKey(key);
    selectedKey = key;
    detailId = null;
    notice = '';
    load(false);
  }

  // ---- Forms ----
  function openForm(m, id) {
    formMode = m;
    editingId = id;
    formError = '';
    detailId = null;
    paintForm(true);
    paintBody();
  }

  function closeFormState() {
    formMode = null;
    editingId = null;
    formError = '';
    saving = false;
  }

  function closeForm() {
    closeFormState();
    paintForm(false);
    const btn = find('[data-cal-new]');
    if (btn) btn.focus();
  }

  // Hides the time fields for all-day events. The date fields stay visible.
  function onAllDayChange(e) {
    if (!e.target.hasAttribute || !e.target.hasAttribute('data-cal-allday')) return;
    const form = e.target.closest('[data-cal-form-el]');
    if (!form) return;
    form.querySelectorAll('[data-cal-time]').forEach(function (f) {
      if (e.target.checked) f.setAttribute('hidden', ''); else f.removeAttribute('hidden');
    });
  }

  function onSubmit(e) {
    const form = e.target;
    if (!form || !form.hasAttribute || !form.hasAttribute('data-cal-form-el')) return;
    e.preventDefault();
    const c = ctx;
    if (saving || !c) return;
    const data = new FormData(form);
    const input = {
      title: data.get('title'),
      description: data.get('description'),
      location: data.get('location'),
      category: data.get('category'),
      color: data.get('color'),
      allDay: data.get('allDay') === 'on',
      startDate: data.get('startDate'),
      startTime: data.get('startTime'),
      endDate: data.get('endDate'),
      endTime: data.get('endTime')
    };
    const m = formMode;
    const id = editingId;
    const gen = generation;
    saving = true;
    formError = '';
    paintFormError();
    setSaving(true);
    const req = m === 'edit'
      ? OrvianRepository.updateEvent(c, id, input)
      : OrvianRepository.createEvent(c, input);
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
      if (formMode === m && editingId === id) {
        closeFormState();
        paintForm(false);
      }
      if (m === 'new' && res.data) detailId = res.data.id;
      return load(true);
    });
  }

  // ---- Event actions ----
  function onDelete(id) {
    const ev = findEvent(id);
    const c = ctx;
    if (!ev || !c || busy[id]) return;
    if (!window.confirm('Delete "' + ev.title + '"? This cannot be undone.')) return;
    const gen = generation;
    busy[id] = true;
    notice = '';
    OrvianRepository.deleteEvent(c, id).then(function (res) {
      delete busy[id];
      if (!isCurrent(gen, c)) return;
      if (res.error) {
        notice = 'Could not delete the event. ' + res.error.message;
      } else {
        if (detailId === id) detailId = null;
        if (formMode === 'edit' && editingId === id) {
          closeFormState();
          paintForm(false);
        }
      }
      return load(true);
    });
  }

  function onClick(e) {
    const b = e.target.closest ? e.target.closest('button') : null;
    if (!b) return;
    if (b.hasAttribute('data-cal-prev')) return step(-1);
    if (b.hasAttribute('data-cal-next')) return step(1);
    if (b.hasAttribute('data-cal-today')) return goToday();
    if (b.hasAttribute('data-cal-mode')) return setMode(b.getAttribute('data-cal-mode'));
    if (b.hasAttribute('data-cal-new')) return openForm('new', null);
    if (b.hasAttribute('data-cal-select')) return selectDay(b.getAttribute('data-cal-select'));
    if (b.hasAttribute('data-cal-open-day')) return openDay(b.getAttribute('data-cal-open-day'));
    if (b.hasAttribute('data-cal-event')) {
      detailId = b.getAttribute('data-cal-event');
      return paintBody();
    }
    if (b.hasAttribute('data-cal-detail-close')) {
      detailId = null;
      return paintBody();
    }
    if (b.hasAttribute('data-cal-edit')) {
      const id = b.getAttribute('data-cal-edit');
      if (findEvent(id)) openForm('edit', id);
      return;
    }
    if (b.hasAttribute('data-cal-delete')) return onDelete(b.getAttribute('data-cal-delete'));
    if (b.hasAttribute('data-cal-cancel')) return closeForm();
    if (b.hasAttribute('data-cal-retry')) return load(false);
  }

  // Called by the router after the Calendar HTML is in place.
  function mount(el) {
    if (!el) return;
    if (!el.dataset.calendarBound) {
      el.dataset.calendarBound = 'true';
      el.addEventListener('click', onClick);
      el.addEventListener('change', onAllDayChange);
      el.addEventListener('submit', onSubmit);
    }
    generation++;
    ctx = OrvianAccounts.getContext();
    events = [];
    loadState = 'loading';
    notice = '';
    detailId = null;
    closeFormState();
    Object.keys(busy).forEach(function (k) { delete busy[k]; });
    load(false);
  }

  window.OrvianViews.calendar = function () { return shell(); };
  window.OrvianViews.calendarMount = mount;
})();
