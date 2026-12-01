// Personal Journal: private dated entries with autosave, manual save, search, date and tag and mood filters,
// calendar browsing, editing and delete. Tags and mood use migration 0004 and switch on through
// OrvianRepository.journalExtended. Data comes from OrvianRepository, scoped to the active account and author.
window.OrvianViews = window.OrvianViews || {};

(function () {
  const esc = OrvianUI.esc;
  const icon = OrvianIcons.svg;
  const LIST_LIMIT = 1000;
  const SAVE_DELAY = 800;
  const MAX_PASSES = 5;
  const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const MOODS = { great: 'Great', good: 'Good', okay: 'Okay', low: 'Low', rough: 'Rough' };
  const MOOD_ICON = { great: '\u{1F604}', good: '\u{1F642}', okay: '\u{1F610}', low: '\u{1F614}', rough: '\u{1F623}' };
  function moodBadge(k) {
    return '<span class="tag journal-mood-badge"><span aria-hidden="true">' + MOOD_ICON[k] + '</span>' + esc(MOODS[k]) + '</span>';
  }
  const TAGS_MAX = 20;
  const TAG_LEN_MAX = 30;
  const TAG_RE = /^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u;

  let ctx = null;            // { userId, accountId } of the mounted account
  let entries = [];          // loaded entries for the account
  let loadState = 'loading'; // loading | ready | error
  let loadToken = 0;
  let listNotice = '';
  let mode = 'list';         // list | editor
  let query = '';
  let sortKey = 'newest';    // newest | oldest
  let dayFilter = '';        // YYYY-MM-DD, or '' for all days
  let tagFilter = '';        // one tag, or '' for all
  let moodFilter = '';       // one mood key, or '' for any
  let monthCursor = '';      // YYYY-MM shown in the calendar
  let timer = null;
  let chain = Promise.resolve(true); // every write runs in this chain, so saves never overlap
  let saveState = 'idle';    // idle | pending | saving | saved | error
  let saveError = '';
  let savedAt = null;
  let draft = newDraft(null, '');    // the entry open in the editor (or a new, unsaved one)

  function extended() { return !!(window.OrvianRepository && OrvianRepository.journalExtended); }

  // ---- Date and text helpers ----
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function dayKey(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function todayKey() { return dayKey(new Date()); }
  function parseDay(s) { const p = s.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
  function dayLong(s) { return parseDay(s).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }); }
  function dayShort(s) { return parseDay(s).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }); }
  function monthTitle(ym) { const p = ym.split('-').map(Number); return new Date(p[0], p[1] - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }); }
  function shiftMonth(ym, delta) { const p = ym.split('-').map(Number); return dayKey(new Date(p[0], p[1] - 1 + delta, 1)).slice(0, 7); }
  function clockOf(value) { return value ? new Date(value).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : ''; }
  function createdOf(iso) { return iso ? new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''; }
  function countText(n) { return n + (n === 1 ? ' entry' : ' entries'); }
  function excerptOf(body) {
    const t = String(body || '').replace(/\s+/g, ' ').trim();
    return t.length > 160 ? t.slice(0, 160) + '\u2026' : t;
  }
  function normalizeTag(raw) { return String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim().toLowerCase(); }

  // ---- Draft model: the editor state. Snapshot comparison decides whether a save is needed. ----
  function snapshot(d) { return JSON.stringify([d.title, d.body, d.entryDate, d.mood || null, d.tags || []]); }
  function isDirty() { return snapshot(draft) !== draft.saved; }
  function isBlank(d) { return !d.title.trim() && !d.body.trim() && !d.mood && !(d.tags || []).length; }

  function newDraft(c, date) {
    const d = { ctx: c, id: null, title: '', body: '', entryDate: date || todayKey(), mood: null, tags: [], saved: '', createdAt: null, updatedAt: null };
    d.saved = snapshot(d);
    return d;
  }

  function draftFrom(e, c) {
    const d = { ctx: c, id: e.id, title: e.title || '', body: e.body || '', entryDate: e.entryDate, mood: e.mood || null, tags: (e.tags || []).slice(), saved: '', createdAt: e.createdAt || null, updatedAt: e.updatedAt || null };
    d.saved = snapshot(d);
    return d;
  }

  function entryFrom(d) {
    return { id: d.id, title: d.title.trim(), body: d.body, entryDate: d.entryDate, mood: d.mood || null, tags: (d.tags || []).slice(), createdAt: d.createdAt, updatedAt: d.updatedAt };
  }

  function sameUser(a, b) { return !!a && !!b && a.accountId === b.accountId && a.userId === b.userId; }
  function isCurrent(c) { return sameUser(c, OrvianAccounts.getContext()); }

  // ---- Saving: one write at a time, so autosave and manual save can never create duplicates ----
  function setSave(state, message) {
    saveState = state;
    saveError = message || '';
    if (state === 'saved') savedAt = new Date();
    paintStatus();
  }

  function upsertEntry(e) {
    const i = entries.findIndex(function (x) { return x.id === e.id; });
    if (i === -1) entries.push(e); else entries[i] = e;
  }

  // Writes the draft once if it changed. The first successful save creates the row and keeps its id.
  // If only the tags failed, the id is still kept, so the next save updates the same entry.
  function persistOnce() {
    const d = draft;
    const snap = snapshot(d);
    if (snap === d.saved) return Promise.resolve(true);
    if (!d.id && isBlank(d)) { d.saved = snap; return Promise.resolve(true); } // nothing worth creating yet
    const input = { title: d.title, body: d.body, entryDate: d.entryDate };
    if (extended()) { input.mood = d.mood; input.tags = d.tags; }
    setSave('saving');
    const call = d.id
      ? OrvianRepository.updateJournalEntry(d.ctx, d.id, input)
      : OrvianRepository.createJournalEntry(d.ctx, input);
    return call.then(function (res) {
      if (res.error) { setSave('error', res.error.message || 'Please try again.'); return false; }
      if (!d.id) d.id = res.data.id;
      d.createdAt = res.data.createdAt;
      d.updatedAt = res.data.updatedAt;
      if (sameUser(d.ctx, ctx)) upsertEntry(res.data);
      if (res.tagsError) { setSave('error', 'Text saved, but tags did not save. ' + res.tagsError); return false; }
      d.saved = snap;
      setSave(isDirty() ? 'pending' : 'saved');
      return true;
    });
  }

  // Repeats while the user keeps typing during a save, up to a small limit.
  function persistUntilClean(pass) {
    return persistOnce().then(function (ok) {
      if (!ok) return false;
      if (isDirty() && pass < MAX_PASSES) return persistUntilClean(pass + 1);
      return !isDirty();
    });
  }

  function queue(fn) {
    chain = chain.then(fn).catch(function (e) {
      console.error(e);
      setSave('error', 'Unexpected error.');
      return false;
    });
    return chain;
  }

  function saveAll() {
    return queue(function () { return persistUntilClean(0); });
  }

  function onEdit() {
    clearTimeout(timer);
    if (isDirty()) setSave('pending');
    timer = setTimeout(function () { timer = null; saveAll(); }, SAVE_DELAY);
  }

  // Saves the open draft, then replaces it. The switch is cancelled if the save fails, so text is kept.
  function swapDraft(makeNext, nextMode) {
    clearTimeout(timer);
    return queue(function () {
      return persistUntilClean(0).then(function (ok) {
        if (!ok) { paintStatus(); return false; }
        draft = makeNext();
        mode = nextMode;
        saveState = 'idle';
        saveError = '';
        paint();
        return true;
      });
    });
  }

  // Warn before closing the tab while text is unsaved or a save is running.
  window.addEventListener('beforeunload', function (e) {
    if (isDirty() || saveState === 'saving') { e.preventDefault(); e.returnValue = ''; }
  });

  // ---- Entry actions ----
  function newEntry() {
    swapDraft(function () { return newDraft(ctx, dayFilter || todayKey()); }, 'editor');
  }

  function openEntry(id) {
    const e = entries.find(function (x) { return x.id === id; });
    if (!e) return;
    swapDraft(function () { return draft.id === id ? draft : draftFrom(e, ctx); }, 'editor');
  }

  function goList() {
    swapDraft(function () { return draft; }, 'list');
  }

  function manualSave() {
    clearTimeout(timer);
    timer = null;
    saveAll();
  }

  function deleteCurrent() {
    const id = draft.id;
    if (!window.confirm('Delete this entry? This cannot be undone.')) return;
    clearTimeout(timer);
    queue(function () {
      if (draft.id !== id) return false; // the open entry changed while this was waiting
      if (!id) {
        draft = newDraft(ctx, dayFilter || todayKey());
        mode = 'list';
        paint();
        return true;
      }
      return OrvianRepository.deleteJournalEntry(draft.ctx, id).then(function (res) {
        if (res.error) { setSave('error', 'Could not delete: ' + res.error.message); return false; }
        entries = entries.filter(function (e) { return e.id !== id; });
        draft = newDraft(ctx, dayFilter || todayKey());
        saveState = 'idle';
        mode = 'list';
        paint();
        return true;
      });
    });
  }

  // ---- Loading ----
  function withOpenDraft(rows, c) {
    const list = rows.slice();
    if (draft.id && sameUser(draft.ctx, c) && !list.some(function (x) { return x.id === draft.id; })) list.push(entryFrom(draft));
    return list;
  }

  function loadEntries() {
    const c = ctx;
    if (!c) return;
    const token = ++loadToken;
    loadState = 'loading';
    listNotice = '';
    if (mode === 'list') { paintSummary(); paintLists(); }
    OrvianRepository.listJournalEntries(c, { limit: LIST_LIMIT }).then(function (res) {
      if (token !== loadToken || !isCurrent(c)) return;
      if (res.error) {
        loadState = 'error';
        listNotice = res.error.message || '';
      } else {
        loadState = 'ready';
        entries = withOpenDraft(res.data, c);
      }
      if (mode === 'list') { paintSummary(); paintLists(); }
    });
  }

  // ---- Derived lists ----
  function compareEntries(a, b, dir) {
    const byDay = a.entryDate < b.entryDate ? -1 : a.entryDate > b.entryDate ? 1 : 0;
    const ac = a.createdAt || '';
    const bc = b.createdAt || '';
    const byCreated = ac < bc ? -1 : ac > bc ? 1 : 0;
    return dir * (byDay || byCreated);
  }

  function visibleEntries() {
    const q = query.trim().toLowerCase();
    const dir = sortKey === 'oldest' ? 1 : -1;
    return entries.filter(function (e) {
      if (dayFilter && e.entryDate !== dayFilter) return false;
      if (tagFilter && (e.tags || []).indexOf(tagFilter) === -1) return false;
      if (moodFilter && e.mood !== moodFilter) return false;
      return !q || (e.title + ' ' + e.body).toLowerCase().indexOf(q) !== -1;
    }).sort(function (a, b) { return compareEntries(a, b, dir); });
  }

  function allTags() {
    const seen = {};
    entries.forEach(function (e) { (e.tags || []).forEach(function (t) { seen[t] = true; }); });
    return Object.keys(seen).sort();
  }

  function countByDay() {
    const m = {};
    entries.forEach(function (e) { m[e.entryDate] = (m[e.entryDate] || 0) + 1; });
    return m;
  }

  // ---- Markup ----
  function valueFor(n) {
    if (loadState === 'error') return '\u2014';
    if (loadState !== 'ready') return '\u2026';
    return n >= LIST_LIMIT ? n + '+' : String(n);
  }

  function statCard(label, value, hint) {
    return '<div class="stat card"><span class="stat-label">' + esc(label) + '</span>' +
      '<span class="stat-value">' + esc(value) + '</span><span class="stat-hint">' + esc(hint) + '</span></div>';
  }

  function statsHtml() {
    const month = todayKey().slice(0, 7);
    const inMonth = entries.filter(function (e) { return e.entryDate.slice(0, 7) === month; }).length;
    return statCard('Total entries', valueFor(entries.length), 'Private to you') +
      statCard('This month', valueFor(inMonth), monthTitle(month));
  }

  function itemHtml(e, meta) {
    const ex = excerptOf(e.body);
    const extras = (e.mood && MOODS[e.mood] ? moodBadge(e.mood) : '') +
      (e.tags || []).map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('');
    return '<button type="button" class="journal-item" data-journal-open="' + esc(e.id) + '">' +
      '<span class="journal-item-title">' + esc(e.title || 'Untitled entry') + '</span>' +
      (ex ? '<span class="journal-item-excerpt">' + esc(ex) + '</span>' : '') +
      '<span class="journal-item-meta">' + esc(meta || '') + '</span>' +
      (extras ? '<span class="journal-item-tags">' + extras + '</span>' : '') + '</button>';
  }

  function recentHtml() {
    if (loadState === 'loading') return '<p class="muted" role="status">Loading recent entries\u2026</p>';
    if (loadState === 'error') return '<p class="muted">Recent entries are unavailable until your journal loads.</p>';
    const recent = entries.slice().sort(function (a, b) { return compareEntries(a, b, -1); }).slice(0, 3);
    if (!recent.length) return '<div class="card-head"><h2>Recent entries</h2></div><p class="muted">Your latest entries will appear here.</p>';
    return '<div class="card-head"><h2>Recent entries</h2></div><div class="journal-recent-list">' +
      recent.map(function (e) { return itemHtml(e, dayShort(e.entryDate)); }).join('') + '</div>';
  }

  function calendarHtml() {
    const ym = monthCursor || todayKey().slice(0, 7);
    const p = ym.split('-').map(Number);
    const offset = (new Date(p[0], p[1] - 1, 1).getDay() + 6) % 7; // Monday first
    const days = new Date(p[0], p[1], 0).getDate();
    const counts = countByDay();
    const today = todayKey();
    const blank = '<span class="journal-cal-cell is-blank" aria-hidden="true"></span>';
    const cells = [];
    for (let i = 0; i < offset; i++) cells.push(blank);
    for (let d = 1; d <= days; d++) {
      const key = ym + '-' + pad(d);
      const n = counts[key] || 0;
      const cls = 'journal-cal-cell' + (key === today ? ' is-today' : '');
      const label = dayLong(key) + (n ? ', ' + countText(n) : ', no entries');
      cells.push('<button type="button" class="' + cls + '" data-journal-day="' + key + '" aria-pressed="' +
        (key === dayFilter ? 'true' : 'false') + '" aria-label="' + esc(label) + '"><span>' + d + '</span>' +
        (n ? '<i class="journal-cal-dot" aria-hidden="true"></i>' : '') + '</button>');
    }
    while (cells.length % 7) cells.push(blank);
    return '<div class="journal-cal-head">' +
        '<button class="icon-btn journal-cal-nav" type="button" data-journal-month="-1" aria-label="Previous month">' + icon('arrow') + '</button>' +
        '<h3 aria-live="polite">' + esc(monthTitle(ym)) + '</h3>' +
        '<button class="icon-btn journal-cal-nav" type="button" data-journal-month="1" aria-label="Next month">' + icon('arrow') + '</button>' +
      '</div>' +
      '<div class="journal-cal-grid journal-cal-weekdays" aria-hidden="true">' +
        WEEKDAYS.map(function (d) { return '<span>' + d + '</span>'; }).join('') + '</div>' +
      '<div class="journal-cal-grid">' + cells.join('') + '</div>' +
      '<button class="btn btn-ghost journal-cal-today" type="button" data-journal-today>Today</button>';
  }

  function resultsHtml() {
    if (loadState === 'loading') return '<p class="muted" role="status">Loading your entries\u2026</p>';
    if (loadState === 'error') {
      return '<div class="auth-msg is-error" role="alert"><span>' + esc(listNotice || 'Could not load your entries.') +
        ' Check your connection, then try again.</span> <button class="btn-link" type="button" data-journal-retry>Try again</button></div>';
    }
    if (!entries.length) {
      return '<div class="card journal-empty"><span class="tag">Start here</span><h2>No entries yet</h2>' +
        '<p class="muted">Write your first entry. It stays private to you, and autosave keeps it safe while you write.</p>' +
        '<button class="btn" type="button" data-journal-new>Write your first entry</button></div>';
    }
    const list = visibleEntries();
    const filtered = !!(query.trim() || dayFilter || tagFilter || moodFilter);
    const head = '<div class="journal-results-head"><p class="muted">' + esc(countText(list.length)) +
      (dayFilter ? ' on ' + esc(dayLong(dayFilter)) : '') + '</p>' +
      (filtered ? '<button class="btn btn-ghost" type="button" data-journal-clear>Clear filters</button>' : '') + '</div>';
    if (!list.length) return head + '<div class="card journal-empty"><h2>No matching entries</h2><p class="muted">Try another search or filter.</p></div>';
    // Group by entry date, keeping the current sort order.
    const groups = [];
    list.forEach(function (e) {
      const last = groups[groups.length - 1];
      if (last && last.day === e.entryDate) last.items.push(e);
      else groups.push({ day: e.entryDate, items: [e] });
    });
    return head + groups.map(function (g) {
      return '<section class="journal-group"><h3 class="journal-group-title">' + esc(dayLong(g.day)) + '</h3><ul class="journal-items">' +
        g.items.map(function (e) { return '<li>' + itemHtml(e, clockOf(e.createdAt)) + '</li>'; }).join('') +
        '</ul></section>';
    }).join('');
  }

  // Tag and mood filter selects. Only shown when the tags and mood migration is active.
  function filtersHtml() {
    if (!extended()) return '';
    const tags = allTags();
    if (tagFilter && tags.indexOf(tagFilter) === -1) tagFilter = '';
    const tagOpts = '<option value="">All tags</option>' + tags.map(function (t) {
      return '<option value="' + esc(t) + '"' + (t === tagFilter ? ' selected' : '') + '>' + esc(t) + '</option>';
    }).join('');
    const moodOpts = '<option value="">Any mood</option>' + Object.keys(MOODS).map(function (k) {
      return '<option value="' + k + '"' + (k === moodFilter ? ' selected' : '') + '>' + MOOD_ICON[k] + ' ' + esc(MOODS[k]) + '</option>';
    }).join('');
    return '<select class="journal-select" aria-label="Filter by tag" data-journal-tag-filter>' + tagOpts + '</select>' +
      '<select class="journal-select" aria-label="Filter by mood" data-journal-mood-filter>' + moodOpts + '</select>';
  }

  function listHtml() {
    return '<section class="journal-hub" data-journal-root>' +
      '<div class="journal-top"><div>' +
        '<p class="eyebrow">' + esc(dayLong(todayKey())) + '</p>' +
        '<h2>Welcome to your journal</h2>' +
        '<p class="muted">Private to you. Only you can read these entries.</p>' +
      '</div>' +
      '<button class="btn journal-new" type="button" data-journal-new>' + icon('plus') + '<span>New entry</span></button></div>' +
      '<div class="overview" data-journal-stats>' + statsHtml() + '</div>' +
      '<section class="card journal-recent" aria-label="Recent entries" data-journal-recent>' + recentHtml() + '</section>' +
      '<div class="journal-toolbar">' +
        '<input class="notes-search" type="search" value="' + esc(query) + '" placeholder="Search titles and text" aria-label="Search journal entries" data-journal-search />' +
        '<select class="notes-sort" aria-label="Sort entries" data-journal-sort>' +
          '<option value="newest"' + (sortKey === 'newest' ? ' selected' : '') + '>Newest first</option>' +
          '<option value="oldest"' + (sortKey === 'oldest' ? ' selected' : '') + '>Oldest first</option>' +
        '</select>' +
        '<input class="journal-date" type="date" value="' + esc(dayFilter) + '" aria-label="Show entries from one date" data-journal-day-input />' +
        '<div class="journal-filters" data-journal-filters>' + filtersHtml() + '</div>' +
      '</div>' +
      '<div class="journal-layout">' +
        '<aside class="card journal-cal" aria-label="Calendar" data-journal-cal>' + calendarHtml() + '</aside>' +
        '<div class="journal-results" data-journal-results aria-live="polite">' + resultsHtml() + '</div>' +
      '</div>' +
    '</section>';
  }

  function statusText() {
    if (saveState === 'error') return 'Not saved. ' + saveError + ' Your text is still here. Try Save now.';
    if (saveState === 'saving') return 'Saving\u2026';
    if (isDirty()) return 'Unsaved changes';
    if (draft.id) return 'All changes saved' + (savedAt ? ' \u00b7 ' + clockOf(savedAt) : '');
    return 'Start writing. Entries save automatically.';
  }

  // Optional mood as toggle buttons with icons. Clicking the selected mood clears it.
  function moodPickerHtml() {
    const current = draft.mood;
    const btns = Object.keys(MOODS).map(function (k) {
      const on = k === current;
      return '<button type="button" class="journal-mood" aria-pressed="' + (on ? 'true' : 'false') + '" data-journal-mood="' + k + '">' +
        '<span class="journal-mood-icon" aria-hidden="true">' + MOOD_ICON[k] + '</span><span>' + esc(MOODS[k]) + '</span></button>';
    }).join('');
    return '<div class="journal-mood-head"><span class="journal-field-label" id="journalMoodLabel">Mood (optional)</span>' +
      (current ? '<button type="button" class="btn-link" data-journal-mood-clear>Clear mood</button>' : '') + '</div>' +
      '<div class="journal-moods" role="group" aria-labelledby="journalMoodLabel">' + btns + '</div>';
  }

  function chipsHtml() {
    return draft.tags.map(function (t) {
      return '<span class="journal-chip">' + esc(t) +
        '<button type="button" class="journal-chip-remove" data-journal-tag-remove="' + esc(t) + '" aria-label="Remove tag ' + esc(t) + '">&times;</button></span>';
    }).join('');
  }

  // Optional mood and tags. Rendered only when the migration is active.
  function metaFieldsHtml() {
    if (!extended()) return '';
    return '<div class="journal-meta-fields">' +
      '<div class="journal-mood-field" data-journal-mood-field>' + moodPickerHtml() + '</div>' +
      '<div class="field"><label for="journalTagInput">Tags (optional)</label>' +
        '<input id="journalTagInput" class="journal-tag-input" type="text" maxlength="' + TAG_LEN_MAX + '" placeholder="Add a tag, then press Enter" aria-describedby="journalTagHint" list="journalTagList" data-journal-tag-input />' +
        '<datalist id="journalTagList">' + allTags().map(function (t) { return '<option value="' + esc(t) + '"></option>'; }).join('') + '</datalist>' +
        '<p class="journal-tag-hint" id="journalTagHint" aria-live="polite" data-journal-tag-hint></p>' +
        '<div class="journal-chips" data-journal-tags>' + chipsHtml() + '</div></div>' +
    '</div>';
  }

  function editorHtml() {
    const d = draft;
    // A leading newline in a textarea is dropped by the parser, so it is restored here.
    const bodyText = (d.body.charAt(0) === '\n' ? '\n' : '') + esc(d.body);
    return '<section class="journal-hub" data-journal-root>' +
      '<section class="card journal-editor" aria-label="Journal entry">' +
        '<div class="journal-editor-head">' +
          '<button class="btn btn-ghost" type="button" data-journal-back>Back to entries</button>' +
          '<p class="note-status" role="status" aria-live="polite" data-journal-status></p>' +
        '</div>' +
        '<div class="journal-editor-fields">' +
          '<div class="field"><label for="journalDate">Date</label>' +
            '<input id="journalDate" type="date" value="' + esc(d.entryDate) + '" data-journal-field="entryDate" /></div>' +
          '<div class="field"><label for="journalTitle">Title</label>' +
            '<input id="journalTitle" class="note-title-input" type="text" maxlength="200" placeholder="Untitled entry" value="' +
            esc(d.title) + '" data-journal-field="title" /></div>' +
        '</div>' +
        metaFieldsHtml() +
        '<div class="field"><label for="journalBody">Entry</label>' +
          '<textarea id="journalBody" class="journal-body" placeholder="Write freely. Autosave keeps your words safe." data-journal-field="body">' +
          bodyText + '</textarea></div>' +
        (d.id ? '<p class="journal-meta">Created ' + esc(createdOf(d.createdAt)) + '</p>' : '') +
        '<div class="journal-editor-actions">' +
          '<button class="btn" type="button" data-journal-save>Save now</button>' +
          (d.id ? '<button class="btn btn-ghost journal-delete" type="button" data-journal-delete>Delete entry</button>' : '') +
        '</div>' +
      '</section></section>';
  }

  // ---- Painting: each function only touches its own part of the view ----
  function find(sel) {
    const v = document.getElementById('view');
    return v ? v.querySelector(sel) : null;
  }

  function paint() {
    const v = document.getElementById('view');
    if (!v || !v.querySelector('[data-journal-root]')) return; // journal is not on screen
    v.innerHTML = mode === 'editor' ? editorHtml() : listHtml();
    paintStatus();
  }

  function paintLists() {
    const r = find('[data-journal-results]');
    const c = find('[data-journal-cal]');
    if (r) r.innerHTML = resultsHtml();
    if (c) c.innerHTML = calendarHtml();
  }

  function paintSummary() {
    const s = find('[data-journal-stats]');
    const r = find('[data-journal-recent]');
    const f = find('[data-journal-filters]');
    if (s) s.innerHTML = statsHtml();
    if (r) r.innerHTML = recentHtml();
    if (f) f.innerHTML = filtersHtml();
  }

  function paintStatus() {
    const el = find('[data-journal-status]');
    if (!el) return;
    el.textContent = statusText();
    el.classList.toggle('is-error', saveState === 'error');
  }

  function paintMoods(focusKey) {
    const el = find('[data-journal-mood-field]');
    if (!el) return;
    el.innerHTML = moodPickerHtml();
    const b = el.querySelector(focusKey ? '[data-journal-mood="' + focusKey + '"]' : '.journal-mood');
    if (b) b.focus(); // keep keyboard focus after the picker re-renders
  }

  function paintTags() {
    const el = find('[data-journal-tags]');
    if (el) el.innerHTML = chipsHtml();
  }

  function setTagHint(msg) {
    const el = find('[data-journal-tag-hint]');
    if (el) el.textContent = msg || '';
  }

  function syncFilterInputs() {
    const s = find('[data-journal-search]');
    const d = find('[data-journal-day-input]');
    const t = find('[data-journal-tag-filter]');
    const m = find('[data-journal-mood-filter]');
    if (s) s.value = query;
    if (d) d.value = dayFilter;
    if (t) t.value = tagFilter;
    if (m) m.value = moodFilter;
  }

  // ---- Tags in the editor ----
  // Adds one or more comma-separated tags to the draft. Invalid input keeps the text and shows a hint.
  function addTagsFrom(input) {
    const parts = String(input.value || '').split(',');
    let problem = '';
    let changed = false;
    parts.forEach(function (raw) {
      const s = normalizeTag(raw);
      if (!s) return;
      if (s.length > TAG_LEN_MAX || !TAG_RE.test(s)) {
        problem = 'Tags can use letters, numbers, spaces, hyphens and underscores, up to ' + TAG_LEN_MAX + ' characters.';
        return;
      }
      if (draft.tags.indexOf(s) !== -1) return;
      if (draft.tags.length >= TAGS_MAX) { problem = 'Use up to ' + TAGS_MAX + ' tags per entry.'; return; }
      draft.tags = draft.tags.concat([s]);
      changed = true;
    });
    if (!problem) input.value = '';
    setTagHint(problem);
    if (changed) { onEdit(); paintTags(); }
  }

  // ---- Events (delegated on the view element, bound once) ----
  function onClick(e) {
    const t = e.target.closest && e.target.closest('button');
    if (!t) return;
    if (t.hasAttribute('data-journal-new')) return newEntry();
    if (t.hasAttribute('data-journal-open')) return openEntry(t.getAttribute('data-journal-open'));
    if (t.hasAttribute('data-journal-back')) return goList();
    if (t.hasAttribute('data-journal-save')) return manualSave();
    if (t.hasAttribute('data-journal-delete')) return deleteCurrent();
    if (t.hasAttribute('data-journal-retry')) return loadEntries();
    if (t.hasAttribute('data-journal-mood')) {
      const k = t.getAttribute('data-journal-mood');
      draft.mood = draft.mood === k ? null : k;
      onEdit();
      return paintMoods(k);
    }
    if (t.hasAttribute('data-journal-mood-clear')) {
      draft.mood = null;
      onEdit();
      return paintMoods(null);
    }
    if (t.hasAttribute('data-journal-tag-remove')) {
      const name = t.getAttribute('data-journal-tag-remove');
      draft.tags = draft.tags.filter(function (x) { return x !== name; });
      onEdit();
      return paintTags();
    }
    if (t.hasAttribute('data-journal-clear')) {
      query = '';
      dayFilter = '';
      tagFilter = '';
      moodFilter = '';
      syncFilterInputs();
      return paintLists();
    }
    if (t.hasAttribute('data-journal-day')) {
      const k = t.getAttribute('data-journal-day');
      dayFilter = dayFilter === k ? '' : k;
      syncFilterInputs();
      return paintLists();
    }
    if (t.hasAttribute('data-journal-month')) {
      monthCursor = shiftMonth(monthCursor || todayKey().slice(0, 7), Number(t.getAttribute('data-journal-month')));
      return paintLists();
    }
    if (t.hasAttribute('data-journal-today')) {
      const k = todayKey();
      monthCursor = k.slice(0, 7);
      dayFilter = k;
      syncFilterInputs();
      return paintLists();
    }
  }

  function onField(t) {
    const f = t.getAttribute('data-journal-field');
    if (f === 'title') draft.title = t.value;
    else if (f === 'body') draft.body = t.value;
    else if (f === 'entryDate') { if (!t.value) return; draft.entryDate = t.value; }
    else if (f === 'mood') draft.mood = t.value || null;
    else return;
    onEdit();
  }

  function onInput(e) {
    const t = e.target;
    if (!t.hasAttribute) return;
    if (t.hasAttribute('data-journal-field')) return onField(t);
    if (t.hasAttribute('data-journal-search')) {
      query = t.value;
      paintLists();
    }
  }

  function onChange(e) {
    const t = e.target;
    if (!t.hasAttribute) return;
    if (t.hasAttribute('data-journal-field')) return onField(t);
    if (t.hasAttribute('data-journal-tag-input')) return addTagsFrom(t); // blur after typing
    if (t.hasAttribute('data-journal-sort')) {
      sortKey = t.value;
      paintLists();
    }
    if (t.hasAttribute('data-journal-day-input')) {
      dayFilter = t.value || '';
      if (dayFilter) monthCursor = dayFilter.slice(0, 7);
      paintLists();
    }
    if (t.hasAttribute('data-journal-tag-filter')) {
      tagFilter = t.value || '';
      paintLists();
    }
    if (t.hasAttribute('data-journal-mood-filter')) {
      moodFilter = t.value || '';
      paintLists();
    }
  }

  function onKeydown(e) {
    const t = e.target;
    if (!t.hasAttribute || !t.hasAttribute('data-journal-tag-input')) return;
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addTagsFrom(t);
    }
  }

  // ---- Mount: called by the router after the view shell is in place ----
  function mount(el) {
    if (!el) return;
    if (!el.dataset.journalBound) {
      el.dataset.journalBound = 'true';
      el.addEventListener('click', onClick);
      el.addEventListener('input', onInput);
      el.addEventListener('change', onChange);
      el.addEventListener('keydown', onKeydown);
    }
    const c = OrvianAccounts.getContext();
    if (!sameUser(c, ctx)) {
      // Another account (or none): drop account-scoped state. Pending text is saved before any switch.
      clearTimeout(timer);
      ctx = c || null;
      entries = [];
      query = '';
      dayFilter = '';
      tagFilter = '';
      moodFilter = '';
      monthCursor = '';
      mode = 'list';
      saveState = 'idle';
      savedAt = null;
      draft = newDraft(ctx, '');
    }
    if (!ctx) {
      loadState = 'error';
      listNotice = 'Choose an account to see your journal.';
      paint();
      return;
    }
    monthCursor = monthCursor || todayKey().slice(0, 7);
    paint();
    loadEntries();
  }

  // Called by the router before the view is replaced, and by account switching. Resolves false if not saved.
  function flushJournal() {
    clearTimeout(timer);
    timer = null;
    return saveAll();
  }

  window.OrvianViews.journal = function () {
    return '<section class="journal-hub" data-journal-root><p class="muted" role="status">Loading your journal\u2026</p></section>';
  };
  window.OrvianViews.journalMount = mount;
  window.OrvianViews.flushJournal = flushJournal;
})();
