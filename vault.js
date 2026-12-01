// Important Information Vault: private records inside the active account. Visible only to their author (RLS).
// Not end-to-end encrypted. Passwords, payment cards and bank logins do not belong here. This view never logs
// record contents. Data comes from OrvianRepository.
window.OrvianViews = window.OrvianViews || {};

(function () {
  const esc = OrvianUI.esc;
  const icon = OrvianIcons.svg;
  const LIST_LIMIT = 1000;
  const TAGS_MAX = 20;
  const TAG_LEN_MAX = 30;
  const TAG_RE = /^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u;
  const SORTS = { updated: 'Recently updated', alpha: 'Alphabetical', created: 'Date created' };

  let ctx = null;            // { userId, accountId } of the mounted account
  let records = [];
  let truncated = false;
  let loadState = 'loading'; // loading | ready | error
  let loadNotice = '';
  let loadToken = 0;
  let mode = 'list';         // list | detail | editor
  let selectedId = null;
  let form = null;           // editor draft: { id, title, category, description, notes, tags }
  let busy = false;
  let notice = '';
  let query = '';
  let category = '';
  let tag = '';
  let sort = 'updated';

  // ---- Helpers ----
  function sameUser(a, b) { return !!a && !!b && a.accountId === b.accountId && a.userId === b.userId; }
  function isCurrent(c) { return sameUser(c, OrvianAccounts.getContext()); }
  function find(sel) { const v = document.getElementById('view'); return v ? v.querySelector(sel) : null; }
  function byId(id) { return records.find(function (r) { return r.id === id; }) || null; }
  function countText(n) { return n + (n === 1 ? ' record' : ' records'); }
  function dateText(iso) { return iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''; }
  function stampText(iso) {
    return iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  }
  function excerpt(s) {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    return t.length > 140 ? t.slice(0, 140) + '\u2026' : t;
  }
  function categoryList() { return OrvianRepository.vaultCategories || []; }
  function allCategories() {
    const base = categoryList().slice();
    records.forEach(function (r) { if (base.indexOf(r.category) === -1) base.push(r.category); });
    return base;
  }
  function allTags() {
    const seen = {};
    records.forEach(function (r) { r.tags.forEach(function (t) { seen[t] = true; }); });
    return Object.keys(seen).sort();
  }
  function sanitizeFilters() {
    if (tag && allTags().indexOf(tag) === -1) tag = '';
    if (category && allCategories().indexOf(category) === -1) category = '';
  }
  function visible() {
    return OrvianRepository.filterVaultRecords(records, { query: query, category: category, tag: tag, sort: sort });
  }
  function tagChips(tags) {
    return tags.map(function (t) { return '<span class="journal-chip">' + esc(t) + '</span>'; }).join('');
  }
  function blankForm() { return { id: null, title: '', category: 'Other', description: '', notes: '', tags: [] }; }

  // ---- Markup ----
  function noticeHtml() {
    return notice ? '<p class="auth-msg is-error" role="alert">' + esc(notice) + '</p>' : '';
  }

  function toolbarHtml() {
    const cats = allCategories();
    const tags = allTags();
    return '<div class="vault-toolbar">' +
      '<input class="notes-search" type="search" value="' + esc(query) + '" placeholder="Search records, notes and labels" aria-label="Search vault records" data-vault-search />' +
      '<select class="journal-select" aria-label="Filter by category" data-vault-category><option value="">All categories</option>' +
        cats.map(function (c) { return '<option value="' + esc(c) + '"' + (c === category ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('') +
      '</select>' +
      '<select class="journal-select" aria-label="Filter by label" data-vault-tag><option value="">All labels</option>' +
        tags.map(function (t) { return '<option value="' + esc(t) + '"' + (t === tag ? ' selected' : '') + '>' + esc(t) + '</option>'; }).join('') +
      '</select>' +
      '<select class="notes-sort" aria-label="Sort records" data-vault-sort>' +
        Object.keys(SORTS).map(function (k) { return '<option value="' + k + '"' + (k === sort ? ' selected' : '') + '>' + SORTS[k] + '</option>'; }).join('') +
      '</select>' +
    '</div>';
  }

  function cardHtml(r) {
    const ex = excerpt(r.description);
    const pinLabel = (r.isPinned ? 'Unpin ' : 'Pin ') + r.title;
    return '<article class="card vault-card' + (r.isPinned ? ' is-pinned' : '') + '">' +
      '<div class="vault-card-top">' +
        '<button type="button" class="vault-card-open" data-vault-open="' + esc(r.id) + '">' +
          '<span class="tag">' + esc(r.category) + '</span>' +
          '<span class="vault-card-title">' + esc(r.title) + '</span>' +
          (ex ? '<span class="vault-card-excerpt">' + esc(ex) + '</span>' : '') +
        '</button>' +
        '<button type="button" class="icon-btn vault-pin' + (r.isPinned ? ' is-on' : '') + '" data-vault-pin="' + esc(r.id) +
          '" aria-pressed="' + (r.isPinned ? 'true' : 'false') + '" aria-label="' + esc(pinLabel) + '" title="' + (r.isPinned ? 'Unpin' : 'Pin') + '">' + icon('pin') + '</button>' +
      '</div>' +
      (r.tags.length ? '<div class="journal-chips vault-tags">' + tagChips(r.tags) + '</div>' : '') +
      '<p class="journal-item-meta">Updated ' + esc(dateText(r.updatedAt)) + '</p>' +
    '</article>';
  }

  function resultsHtml() {
    if (loadState === 'loading') return '<p class="muted" role="status">Loading your vault\u2026</p>';
    if (loadState === 'error') {
      return '<div class="auth-msg is-error" role="alert"><span>' + esc(loadNotice || 'Could not load your records.') +
        ' Check your connection, then try again.</span> <button class="btn-link" type="button" data-vault-retry>Try again</button></div>';
    }
    if (!records.length) {
      return '<div class="card vault-empty"><span class="tag">Start here</span><h2>No records yet</h2>' +
        '<p class="muted">Keep important details in one private place: documents, emergency contacts, property information and more.</p>' +
        '<button class="btn" type="button" data-vault-new>Add your first record</button></div>';
    }
    const list = visible();
    const active = !!(query.trim() || category || tag);
    const head = '<div class="journal-results-head"><p class="muted">' + esc(countText(list.length)) +
      (truncated ? ' (showing the most recent ' + LIST_LIMIT + ')' : '') + '</p>' +
      (active ? '<button class="btn btn-ghost" type="button" data-vault-clear>Clear filters</button>' : '') + '</div>';
    if (!list.length) return head + '<div class="card vault-empty"><h2>No matching records</h2><p class="muted">Try another search or filter.</p></div>';
    const pinned = list.filter(function (r) { return r.isPinned; });
    const rest = list.filter(function (r) { return !r.isPinned; });
    let out = head;
    if (pinned.length) {
      out += '<section class="vault-section" aria-labelledby="vaultPinnedTitle"><h3 class="journal-group-title" id="vaultPinnedTitle">Pinned</h3>' +
        '<div class="vault-grid">' + pinned.map(cardHtml).join('') + '</div></section>';
    }
    if (rest.length) {
      out += '<section class="vault-section"><h3 class="journal-group-title">' + (pinned.length ? 'Other records' : 'All records') + '</h3>' +
        '<div class="vault-grid">' + rest.map(cardHtml).join('') + '</div></section>';
    }
    return out;
  }

  function listHtml() {
    return '<div class="journal-top"><div>' +
        '<p class="eyebrow">Private to you</p>' +
        '<h2>Important information</h2>' +
        '<p class="muted">Documents, emergency details, contacts and home information, kept in one place.</p>' +
      '</div>' +
      '<button class="btn journal-new" type="button" data-vault-new>' + icon('plus') + '<span>New record</span></button></div>' +
      '<p class="vault-privacy">Do not store passwords, card numbers, bank logins or security codes here.</p>' +
      '<div data-vault-toolbar>' + toolbarHtml() + '</div>' +
      '<div data-vault-results aria-live="polite">' + resultsHtml() + '</div>';
  }

  function sectionText(label, text) {
    return text ? '<section class="vault-text"><h3 class="journal-field-label">' + esc(label) + '</h3><p class="vault-prose">' + esc(text) + '</p></section>' : '';
  }

  function detailHtml(r) {
    const id = esc(r.id);
    return '<article class="card vault-detail" aria-labelledby="vaultDetailTitle">' +
      '<div class="vault-detail-top">' +
        '<button class="btn btn-ghost" type="button" data-vault-back>Back to records</button>' +
        '<div class="vault-detail-actions">' +
          '<button class="btn btn-ghost" type="button" data-vault-pin="' + id + '" aria-pressed="' + (r.isPinned ? 'true' : 'false') + '">' + (r.isPinned ? 'Unpin' : 'Pin') + '</button>' +
          '<button class="btn btn-ghost" type="button" data-vault-edit="' + id + '">Edit</button>' +
          '<button class="btn btn-ghost vault-danger" type="button" data-vault-delete="' + id + '">Delete</button>' +
        '</div>' +
      '</div>' +
      '<div class="vault-detail-head"><span class="tag">' + esc(r.category) + '</span>' + (r.isPinned ? '<span class="tag">Pinned</span>' : '') + '</div>' +
      '<h2 id="vaultDetailTitle" class="vault-detail-title">' + esc(r.title) + '</h2>' +
      (r.tags.length ? '<div class="journal-chips">' + tagChips(r.tags) + '</div>' : '') +
      sectionText('Description', r.description) +
      sectionText('Notes', r.notes) +
      '<p class="journal-meta">Created ' + esc(stampText(r.createdAt)) + ' \u00b7 Updated ' + esc(stampText(r.updatedAt)) + '</p>' +
    '</article>';
  }

  function missingHtml() {
    return '<div class="card vault-empty"><h2>Record not found</h2><p class="muted">It may have been deleted.</p>' +
      '<button class="btn btn-ghost" type="button" data-vault-back>Back to records</button></div>';
  }

  function editorChips() {
    return form.tags.map(function (t) {
      return '<span class="journal-chip">' + esc(t) +
        '<button type="button" class="journal-chip-remove" data-vault-tag-remove="' + esc(t) + '" aria-label="Remove label ' + esc(t) + '">&times;</button></span>';
    }).join('');
  }

  function editorHtml() {
    const f = form;
    const cats = allCategories();
    return '<section class="card vault-editor" aria-labelledby="vaultEditTitle">' +
      '<div class="journal-editor-head"><h2 id="vaultEditTitle">' + (f.id ? 'Edit record' : 'New record') + '</h2>' +
        '<button class="btn btn-ghost" type="button" data-vault-cancel>Cancel</button></div>' +
      '<form class="vault-form" data-vault-form novalidate>' +
        '<p class="auth-msg is-error" role="alert" data-vault-error hidden></p>' +
        '<div class="field"><label for="vaultTitle">Title</label>' +
          '<input id="vaultTitle" name="title" type="text" maxlength="200" required autocomplete="off" value="' + esc(f.title) + '" /></div>' +
        '<div class="field"><label for="vaultCategory">Category</label>' +
          '<input id="vaultCategory" name="category" type="text" maxlength="60" list="vaultCategoryList" autocomplete="off" value="' + esc(f.category) + '" />' +
          '<datalist id="vaultCategoryList">' + cats.map(function (c) { return '<option value="' + esc(c) + '"></option>'; }).join('') + '</datalist></div>' +
        '<div class="field"><label for="vaultDescription">Description</label>' +
          '<textarea id="vaultDescription" name="description" rows="3" maxlength="5000">' + esc(f.description) + '</textarea></div>' +
        '<div class="field"><label for="vaultNotes">Notes (optional)</label>' +
          '<textarea id="vaultNotes" name="notes" rows="6" maxlength="20000">' + esc(f.notes) + '</textarea></div>' +
        '<div class="field"><label for="vaultTagInput">Labels (optional)</label>' +
          '<input id="vaultTagInput" type="text" maxlength="' + TAG_LEN_MAX + '" autocomplete="off" placeholder="Add a label, then press Enter" aria-describedby="vaultTagHint" data-vault-tag-input />' +
          '<p class="journal-tag-hint" id="vaultTagHint" aria-live="polite" data-vault-tag-hint></p>' +
          '<div class="journal-chips" data-vault-chips>' + editorChips() + '</div></div>' +
        '<div class="journal-editor-actions"><button class="btn" type="submit">Save record</button></div>' +
      '</form></section>';
  }

  function bodyHtml() {
    if (mode === 'editor' && form) return editorHtml();
    if (mode === 'detail') {
      if (loadState === 'loading') return '<p class="muted" role="status">Loading your vault\u2026</p>';
      const r = byId(selectedId);
      return r ? detailHtml(r) : missingHtml();
    }
    return listHtml();
  }

  // ---- Painting: each part only touches its own region, so typing in search keeps focus ----
  function paint() {
    const v = document.getElementById('view');
    if (!v || !v.querySelector('[data-vault-root]')) return;
    v.innerHTML = '<section class="vault-hub" data-vault-root>' + noticeHtml() + bodyHtml() + '</section>';
  }

  function paintToolbar() {
    const el = find('[data-vault-toolbar]');
    if (el) el.innerHTML = toolbarHtml();
  }

  function paintResults() {
    const el = find('[data-vault-results]');
    if (el) el.innerHTML = resultsHtml();
  }

  function paintChips() {
    const el = find('[data-vault-chips]');
    if (el) el.innerHTML = editorChips();
  }

  function setTagHint(msg) {
    const el = find('[data-vault-tag-hint]');
    if (el) el.textContent = msg || '';
  }

  function setFormError(msg) {
    const el = find('[data-vault-error]');
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
  }

  // info = true shows a neutral notice (saved, but labels pending); otherwise an error notice.
  function setFormMessage(msg, info) {
    const el = find('[data-vault-error]');
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
    el.classList.toggle('is-error', !info);
    el.classList.toggle('is-info', !!info);
  }

  function setSubmitting(on) {
    const btn = find('[data-vault-form] button[type="submit"]');
    if (!btn) return;
    btn.disabled = on;
    btn.textContent = on ? 'Saving\u2026' : 'Save record';
  }

  // ---- Records in memory ----
  function upsert(rec) {
    const i = records.findIndex(function (x) { return x.id === rec.id; });
    if (i === -1) records.push(rec); else records[i] = rec;
  }

  // ---- Navigation and actions ----
  function openRecord(id) {
    notice = '';
    mode = 'detail';
    selectedId = id;
    form = null;
    paint();
  }

  function backToList() {
    notice = '';
    mode = 'list';
    selectedId = null;
    form = null;
    paint();
  }

  function startNew() {
    notice = '';
    form = blankForm();
    mode = 'editor';
    paint();
  }

  function startEdit(id) {
    const r = byId(id);
    if (!r) return;
    notice = '';
    form = { id: r.id, title: r.title, category: r.category, description: r.description, notes: r.notes, tags: r.tags.slice() };
    mode = 'editor';
    selectedId = id;
    paint();
  }

  function cancelEdit() {
    notice = '';
    if (form && form.id) { mode = 'detail'; selectedId = form.id; } else { mode = 'list'; selectedId = null; }
    form = null;
    paint();
  }

  function togglePin(id) {
    const r = byId(id);
    if (!r) return;
    const c = ctx;
    OrvianRepository.setVaultPinned(c, id, !r.isPinned).then(function (res) {
      if (!isCurrent(c)) return;
      notice = res.error ? (res.error.message || 'Could not update the pin.') : '';
      if (!res.error) upsert(res.data);
      if (mode !== 'editor') paint();
    });
  }

  function removeRecord(id) {
    const r = byId(id);
    if (!r) return;
    if (!window.confirm('Delete this record? This cannot be undone.')) return;
    const c = ctx;
    OrvianRepository.deleteVaultRecord(c, id).then(function (res) {
      if (!isCurrent(c)) return;
      if (res.error) { notice = res.error.message || 'Could not delete the record.'; paint(); return; }
      records = records.filter(function (x) { return x.id !== id; });
      notice = '';
      mode = 'list';
      selectedId = null;
      form = null;
      paint();
    });
  }

  // Adds one or more comma-separated labels to the draft. Returns a problem message, or '' when all were added.
  function addTagsFrom(input) {
    let problem = '';
    String(input.value || '').split(',').forEach(function (raw) {
      const s = String(raw).replace(/\s+/g, ' ').trim().toLowerCase();
      if (!s) return;
      if (s.length > TAG_LEN_MAX || !TAG_RE.test(s)) {
        problem = 'Labels can use letters, numbers, spaces, hyphens and underscores, up to ' + TAG_LEN_MAX + ' characters.';
        return;
      }
      if (form.tags.indexOf(s) !== -1) return;
      if (form.tags.length >= TAGS_MAX) { problem = 'Use up to ' + TAGS_MAX + ' labels per record.'; return; }
      form.tags.push(s);
    });
    if (!problem) input.value = '';
    setTagHint(problem);
    paintChips();
    return problem;
  }

  function formInput(root) {
    const val = function (n) { const el = root.querySelector('[name="' + n + '"]'); return el ? el.value : ''; };
    return {
      title: val('title'),
      category: val('category'),
      description: val('description'),
      notes: val('notes'),
      tags: form.tags.slice()
    };
  }

  function save(input) {
    const c = ctx;
    const id = form.id;
    busy = true;
    setFormError('');
    setSubmitting(true);
    const call = id ? OrvianRepository.updateVaultRecord(c, id, input) : OrvianRepository.createVaultRecord(c, input);
    call.then(function (res) {
      busy = false;
      if (!isCurrent(c)) return;
      if (res.error) { setSubmitting(false); setFormMessage(res.error.message || 'Could not save. Try again.', false); return; }
      upsert(res.data); // stored record: its labels are what Supabase holds, not the unconfirmed ones
      if (res.tagsError) {
        // The record is saved. Keep the editor open on this record so a retry updates it instead of creating a copy.
        // form.tags still holds the labels the user entered, so they stay visible and are not marked as saved.
        form.id = res.data.id;
        setSubmitting(false);
        setFormMessage('Your record was saved, but its labels have not been updated yet. Save again to retry.', true);
        setTagHint('Labels above are not saved yet.');
        return;
      }
      notice = '';
      mode = 'detail';
      selectedId = res.data.id;
      form = null;
      paint();
    });
  }

  function onSubmit(e) {
    const f = e.target;
    if (!f.hasAttribute || !f.hasAttribute('data-vault-form')) return;
    e.preventDefault();
    if (busy || !form) return;
    const pending = f.querySelector('[data-vault-tag-input]');
    if (pending && pending.value.trim()) {
      const problem = addTagsFrom(pending);
      if (problem) { setFormError(problem); return; }
    }
    const input = formInput(f);
    if (!input.title.trim()) {
      setFormError('Enter a title for this record.');
      const t = f.querySelector('[name="title"]');
      if (t) t.focus();
      return;
    }
    save(input);
  }

  // ---- Loading ----
  function load() {
    const c = ctx;
    if (!c) return;
    const token = ++loadToken;
    loadState = 'loading';
    loadNotice = '';
    if (mode !== 'editor') paint();
    OrvianRepository.listVaultRecords(c, { limit: LIST_LIMIT }).then(function (res) {
      if (token !== loadToken || !isCurrent(c)) return;
      if (res.error) {
        loadState = 'error';
        loadNotice = res.error.message || '';
      } else {
        loadState = 'ready';
        records = res.data.records;
        truncated = res.data.truncated;
        sanitizeFilters();
      }
      if (mode !== 'editor') paint();
    });
  }

  // ---- Events (delegated on the view element, bound once) ----
  function onClick(e) {
    const t = e.target.closest && e.target.closest('button');
    if (!t) return;
    const has = function (a) { return t.hasAttribute(a); };
    const val = function (a) { return t.getAttribute(a); };
    if (has('data-vault-new')) return startNew();
    if (has('data-vault-open')) return openRecord(val('data-vault-open'));
    if (has('data-vault-pin')) return togglePin(val('data-vault-pin'));
    if (has('data-vault-edit')) return startEdit(val('data-vault-edit'));
    if (has('data-vault-delete')) return removeRecord(val('data-vault-delete'));
    if (has('data-vault-back')) return backToList();
    if (has('data-vault-cancel')) return cancelEdit();
    if (has('data-vault-retry')) return load();
    if (has('data-vault-clear')) {
      query = '';
      category = '';
      tag = '';
      paintToolbar();
      return paintResults();
    }
    if (has('data-vault-tag-remove')) {
      const name = val('data-vault-tag-remove');
      form.tags = form.tags.filter(function (x) { return x !== name; });
      setTagHint('');
      return paintChips();
    }
  }

  function onInput(e) {
    const t = e.target;
    if (!t.hasAttribute) return;
    if (t.hasAttribute('data-vault-search')) {
      query = t.value;
      paintResults();
    }
  }

  function onChange(e) {
    const t = e.target;
    if (!t.hasAttribute) return;
    if (t.hasAttribute('data-vault-tag-input')) { addTagsFrom(t); return; }
    if (t.hasAttribute('data-vault-category')) { category = t.value; return paintResults(); }
    if (t.hasAttribute('data-vault-tag')) { tag = t.value; return paintResults(); }
    if (t.hasAttribute('data-vault-sort')) { sort = t.value; return paintResults(); }
  }

  function onKeydown(e) {
    const t = e.target;
    if (!t.hasAttribute || !t.hasAttribute('data-vault-tag-input')) return;
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addTagsFrom(t);
    }
  }

  // ---- Mount: called by the router after the view shell is in place ----
  function mount(el) {
    if (!el) return;
    if (!el.dataset.vaultBound) {
      el.dataset.vaultBound = 'true';
      el.addEventListener('click', onClick);
      el.addEventListener('input', onInput);
      el.addEventListener('change', onChange);
      el.addEventListener('keydown', onKeydown);
      el.addEventListener('submit', onSubmit);
    }
    const c = OrvianAccounts.getContext();
    if (!sameUser(c, ctx)) {
      // Another account (or none): drop account-scoped state so nothing from the previous account stays on screen.
      ctx = c || null;
      records = [];
      truncated = false;
      query = '';
      category = '';
      tag = '';
      sort = 'updated';
      mode = 'list';
      selectedId = null;
      form = null;
      busy = false;
      notice = '';
    }
    if (!ctx) {
      loadState = 'error';
      loadNotice = 'Choose an account to see your vault.';
      paint();
      return;
    }
    paint();
    load();
  }

  window.OrvianViews.vault = function () {
    return '<section class="vault-hub" data-vault-root><p class="muted" role="status">Loading your vault\u2026</p></section>';
  };
  window.OrvianViews.vaultMount = mount;
})();
