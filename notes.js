// Notes & Knowledge Hub: searchable note list, rich-text editor and autosave.
// All data comes from OrvianRepository, scoped to the active account. Writes emit a change event
// through OrvianRepository.onChange, so the dashboard Notes widget refreshes itself.
window.OrvianViews = window.OrvianViews || {};

(function () {
  const esc = OrvianUI.esc;
  const LIST_LIMIT = 200;
  const SAVE_DELAY = 800;
  const SORTS = [
    { value: 'updated', label: 'Recently updated' },
    { value: 'created', label: 'Recently created' },
    { value: 'title', label: 'Title (A\u2013Z)' }
  ];
  const ICON_PATHS = {
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
    ul: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
    ol: '<path d="M10 6h10M10 12h10M10 18h10"/><path d="M3.5 4.5 5 4v4M3 13.5h2.5L3 16.5h2.5"/>',
    alignLeft: '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>',
    alignCenter: '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>',
    alignRight: '<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1 1"/><path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1-1"/>',
    plus: '<path d="M12 5v14M5 12h14"/>'
  };
  const HEADINGS = { h1: '<h1>', h2: '<h2>', h3: '<h3>', p: '<p>' };
  const EXEC = {
    undo: 'undo', redo: 'redo', bold: 'bold', italic: 'italic', underline: 'underline',
    strikeThrough: 'strikeThrough', ul: 'insertUnorderedList', ol: 'insertOrderedList',
    justifyLeft: 'justifyLeft', justifyCenter: 'justifyCenter', justifyRight: 'justifyRight'
  };
  const PRESSABLE = ['bold', 'italic', 'underline', 'strikeThrough'];

  let generation = 0;        // bumped on every mount; results from older mounts are ignored
  let ctx = null;            // { userId, accountId } of the mounted view
  let notes = [];            // loaded notes, each with a plain-text copy for search
  let loadState = 'loading'; // loading | ready | error
  let selectedId = null;
  let query = '';
  let sortKey = 'updated';
  let dirty = false;         // editor has changes that are not saved yet
  let saveState = 'idle';    // idle | pending | saving | saved | error
  let saveError = '';
  let notice = '';           // list-level message for create and delete failures
  let timer = null;
  let savedRange = null;     // last selection inside the editor, restored before each command
  const chains = {};         // noteId -> promise, so writes to one note run in order

  // ---- DOM helpers ----
  function find(sel) {
    const v = document.getElementById('view');
    return v ? v.querySelector(sel) : null;
  }
  function rootEl() { return find('[data-notes-root]'); }
  function bodyEl() { return find('[data-note-body]'); }
  function titleEl() { return find('[data-note-title]'); }

  function svgIcon(name) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
      ICON_PATHS[name] + '</svg>';
  }

  function selectedNote() {
    return notes.find(function (n) { return n.id === selectedId; }) || null;
  }

  function decorate(n) {
    n.plain = OrvianRichText.toText(n.body);
    return n;
  }

  function visibleNotes() {
    const q = query.trim().toLowerCase();
    const list = notes.filter(function (n) {
      return !q || (n.title + ' ' + n.plain).toLowerCase().indexOf(q) !== -1;
    });
    const compare = {
      updated: function (a, b) { return new Date(b.updatedAt) - new Date(a.updatedAt); },
      created: function (a, b) { return new Date(b.createdAt) - new Date(a.createdAt); },
      title: function (a, b) { return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }); }
    }[sortKey];
    return list.slice().sort(compare);
  }

  // ---- Markup ----
  function toolbarButton(cmd, label, content, extraClass, pressable) {
    return '<button type="button" class="rt-btn' + (extraClass || '') + '" data-rt="' + cmd + '" aria-label="' + label +
      '" title="' + label + '"' + (pressable ? ' aria-pressed="false"' : '') + '>' + content + '</button>';
  }

  function toolbarHtml() {
    const sep = '<span class="rt-sep" aria-hidden="true"></span>';
    return '<div class="rt-toolbar" role="toolbar" aria-label="Formatting" data-rt-toolbar>' +
      '<div class="rt-group">' +
        toolbarButton('undo', 'Undo', svgIcon('undo')) +
        toolbarButton('redo', 'Redo', svgIcon('redo')) +
      '</div>' + sep +
      '<div class="rt-group">' +
        toolbarButton('h1', 'Heading 1', 'H1', ' rt-btn-text') +
        toolbarButton('h2', 'Heading 2', 'H2', ' rt-btn-text') +
        toolbarButton('h3', 'Heading 3', 'H3', ' rt-btn-text') +
        toolbarButton('p', 'Normal text', 'Text', ' rt-btn-text') +
      '</div>' + sep +
      '<div class="rt-group">' +
        toolbarButton('bold', 'Bold', '<b>B</b>', '', true) +
        toolbarButton('italic', 'Italic', '<i>I</i>', '', true) +
        toolbarButton('underline', 'Underline', '<u>U</u>', '', true) +
        toolbarButton('strikeThrough', 'Strikethrough', '<s>S</s>', '', true) +
      '</div>' + sep +
      '<div class="rt-group">' +
        toolbarButton('ul', 'Bullet list', svgIcon('ul')) +
        toolbarButton('ol', 'Numbered list', svgIcon('ol')) +
      '</div>' + sep +
      '<div class="rt-group">' +
        toolbarButton('justifyLeft', 'Align left', svgIcon('alignLeft')) +
        toolbarButton('justifyCenter', 'Align center', svgIcon('alignCenter')) +
        toolbarButton('justifyRight', 'Align right', svgIcon('alignRight')) +
      '</div>' + sep +
      '<div class="rt-group">' +
        '<label class="rt-color" title="Text color"><span class="rt-color-swatch" data-rt-swatch aria-hidden="true"></span>' +
          '<input type="color" value="#D6AD70" aria-label="Text color" data-rt-color /></label>' +
        toolbarButton('link', 'Insert link', svgIcon('link')) +
      '</div>' +
    '</div>';
  }

  function editorHtml(note) {
    return '<div class="note-editor">' +
      '<div class="note-editor-head">' +
        '<input class="note-title-input" type="text" maxlength="300" placeholder="Untitled" aria-label="Note title" value="' +
          esc(note.title) + '" data-note-title />' +
        '<button class="btn btn-ghost note-delete" type="button" data-note-delete>Delete</button>' +
      '</div>' +
      toolbarHtml() +
      '<div class="rt-editor" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Note body" data-note-body></div>' +
      '<p class="note-status" role="status" aria-live="polite" data-note-status></p>' +
    '</div>';
  }

  function itemHtml(n) {
    const active = n.id === selectedId;
    return '<li><button type="button" class="note-item' + (active ? ' is-active' : '') + '" data-note-id="' + esc(n.id) + '"' +
      (active ? ' aria-current="true"' : '') + '>' +
      '<strong class="note-item-title">' + esc(n.title) + '</strong>' +
      (n.excerpt ? '<span class="note-item-excerpt">' + esc(n.excerpt) + '</span>' : '') +
      '<time class="muted" datetime="' + esc(n.updatedAt) + '">Updated ' + esc(n.updated) + '</time>' +
    '</button></li>';
  }

  function shell() {
    const options = SORTS.map(function (s) {
      return '<option value="' + s.value + '"' + (s.value === sortKey ? ' selected' : '') + '>' + esc(s.label) + '</option>';
    }).join('');
    return '<section class="notes-hub" data-notes-root>' +
      '<div class="notes-list-pane card">' +
        '<div class="notes-list-tools">' +
          '<input class="notes-search" type="search" placeholder="Search notes" aria-label="Search notes" data-notes-search />' +
          '<select class="notes-sort" aria-label="Sort notes" data-notes-sort>' + options + '</select>' +
          '<button class="btn notes-new" type="button" data-notes-new>' + svgIcon('plus') + '<span>New note</span></button>' +
        '</div>' +
        '<p class="notes-notice" role="alert" data-notes-notice hidden></p>' +
        '<div class="notes-list" data-notes-list></div>' +
      '</div>' +
      '<div class="notes-editor-pane card" data-notes-editor></div>' +
    '</section>';
  }

  // ---- Painting ----
  function paintNotice() {
    const el = find('[data-notes-notice]');
    if (!el) return;
    el.textContent = notice;
    el.hidden = !notice;
  }

  function paintList() {
    const el = find('[data-notes-list]');
    if (!el) return;
    paintNotice();
    if (loadState === 'loading') {
      el.innerHTML = '<p class="muted notes-state" role="status">Loading notes\u2026</p>';
      return;
    }
    if (loadState === 'error') {
      el.innerHTML = '<div class="auth-msg is-error" role="alert"><span>Could not load your notes. Check your connection, then try again.</span> ' +
        '<button class="btn-link" type="button" data-notes-retry-load>Try again</button></div>';
      return;
    }
    if (!notes.length) {
      el.innerHTML = '<p class="muted notes-state">No notes yet. Select New note to create your first one.</p>';
      return;
    }
    const list = visibleNotes();
    if (!list.length) {
      el.innerHTML = '<p class="muted notes-state">No notes match your search.</p>';
      return;
    }
    // Keep keyboard focus on the item the user was on, since the list is re-rendered.
    const focused = document.activeElement && el.contains(document.activeElement)
      ? document.activeElement.getAttribute('data-note-id') : null;
    el.innerHTML = '<ul class="notes-items">' + list.map(itemHtml).join('') + '</ul>';
    if (focused) {
      const again = el.querySelector('[data-note-id="' + focused + '"]');
      if (again) again.focus({ preventScroll: true });
    }
  }

  function paintStatus() {
    const el = find('[data-note-status]');
    if (!el) return;
    if (saveState === 'error') {
      el.className = 'note-status is-error';
      el.innerHTML = esc(saveError) + ' <button class="btn-link" type="button" data-note-retry>Try again</button>';
      return;
    }
    const text = { pending: 'Unsaved changes\u2026', saving: 'Saving\u2026', saved: 'All changes saved' }[saveState] || '';
    el.className = 'note-status';
    el.textContent = text;
  }

  function paintPressed() {
    const t = find('[data-rt-toolbar]');
    if (!t) return;
    PRESSABLE.forEach(function (cmd) {
      const btn = t.querySelector('[data-rt="' + cmd + '"]');
      if (btn) btn.setAttribute('aria-pressed', String(!!document.queryCommandState(cmd)));
    });
  }

  function paintEditor() {
    const pane = find('[data-notes-editor]');
    if (!pane) return;
    const note = selectedNote();
    if (!note) {
      pane.innerHTML = loadState === 'ready' ? '<p class="muted note-empty">Select a note, or create one to start writing.</p>' : '';
      return;
    }
    pane.innerHTML = editorHtml(note);
    bodyEl().innerHTML = OrvianRichText.sanitize(note.body); // sanitized again on every display
    paintStatus();
    paintPressed();
  }

  // ---- Loading ----
  function load() {
    if (!ctx) return;
    const gen = generation;
    loadState = 'loading';
    paintList();
    OrvianRepository.listNotes(ctx, { limit: LIST_LIMIT }).then(function (res) {
      if (gen !== generation) return; // view was replaced or account changed
      if (res.error) {
        console.error('Notes load failed', res.error);
        loadState = 'error';
        paintList();
        return;
      }
      notes = res.data.map(decorate);
      loadState = 'ready';
      const first = visibleNotes()[0];
      selectedId = first ? first.id : null;
      paintList();
      paintEditor();
    });
  }

  // ---- Saving (autosave, queued per note) ----
  function enqueue(id, task) {
    const prev = chains[id] || Promise.resolve();
    const next = prev.then(task);
    chains[id] = next.catch(function () {});
    return next;
  }

  function readDraft() {
    const t = titleEl();
    const b = bodyEl();
    return { title: t ? t.value : '', body: b ? OrvianRichText.sanitize(b.innerHTML) : '' };
  }

  function queueSave() {
    dirty = true;
    saveState = 'pending';
    paintStatus();
    clearTimeout(timer);
    timer = setTimeout(saveNow, SAVE_DELAY);
  }

  function saveNow() {
    clearTimeout(timer);
    timer = null;
    if (!dirty || !ctx || !selectedId) return Promise.resolve();
    const id = selectedId;
    const mine = ctx;
    const gen = generation;
    const draft = readDraft();
    dirty = false;
    if (rootEl() && selectedId === id) { saveState = 'saving'; paintStatus(); }
    return enqueue(id, function () {
      return OrvianRepository.updateNote(mine, id, draft).then(function (res) {
        if (gen !== generation) return; // view was replaced; the write itself has completed
        const n = notes.find(function (x) { return x.id === id; });
        if (res.error) {
          if (selectedId === id) {
            dirty = true;
            saveState = 'error';
            saveError = 'Could not save: ' + res.error.message;
            paintStatus();
          } else {
            notice = 'Could not save "' + (n ? n.title : 'a note') + '": ' + res.error.message;
            paintNotice();
          }
          return;
        }
        if (n) {
          Object.assign(n, res.data);
          decorate(n);
          paintList();
        }
        if (selectedId === id) {
          saveState = dirty ? 'pending' : 'saved';
          saveError = '';
          paintStatus();
        }
      });
    });
  }

  // Saves pending edits and waits for writes already in flight. Resolves true only if nothing failed.
  function flush() {
    const pending = dirty ? saveNow() : Promise.resolve();
    return Promise.resolve(pending)
      .then(function () { return Promise.all(Object.keys(chains).map(function (k) { return chains[k]; })); })
      .then(function () { return !dirty; });
  }

  // ---- Actions ----
  function selectNote(id) {
    if (!id || id === selectedId) return;
    saveNow(); // commit edits to the note being left
    selectedId = id;
    saveState = 'idle';
    saveError = '';
    notice = '';
    paintList();
    paintEditor();
  }

  function createNote() {
    if (!ctx) return;
    saveNow();
    const mine = ctx;
    const gen = generation;
    OrvianRepository.createNote(mine, { title: 'Untitled', body: '' }).then(function (res) {
      if (gen !== generation) return;
      if (res.error) {
        notice = 'Could not create the note: ' + res.error.message;
        paintNotice();
        return;
      }
      notes.unshift(decorate(res.data));
      notice = '';
      selectedId = res.data.id;
      saveState = 'idle';
      saveError = '';
      paintList();
      paintEditor();
      const t = titleEl();
      if (t) { t.focus(); t.select(); }
    });
  }

  function deleteSelected() {
    const note = selectedNote();
    if (!note || !ctx) return;
    if (!window.confirm('Delete "' + note.title + '"? This cannot be undone.')) return;
    const id = note.id;
    const mine = ctx;
    const gen = generation;
    clearTimeout(timer);
    timer = null;
    dirty = false; // the note is being deleted, so its pending edits are discarded
    enqueue(id, function () {
      return OrvianRepository.deleteNote(mine, id);
    }).then(function (res) {
      if (gen !== generation) return;
      if (res.error) {
        notice = 'Could not delete the note: ' + res.error.message;
        paintNotice();
        return;
      }
      notes = notes.filter(function (n) { return n.id !== id; });
      delete chains[id];
      notice = '';
      if (selectedId === id) {
        const next = visibleNotes()[0];
        selectedId = next ? next.id : null;
        saveState = 'idle';
        saveError = '';
      }
      paintList();
      paintEditor();
    });
  }

  // ---- Formatting (applies to the current selection inside the editor) ----
  function restoreRange(b) {
    const sel = window.getSelection();
    if (!savedRange || !sel || !b.contains(savedRange.startContainer)) return;
    sel.removeAllRanges();
    sel.addRange(savedRange);
  }

  function runCommand(cmd) {
    const b = bodyEl();
    if (!b) return;
    b.focus({ preventScroll: true });
    restoreRange(b);
    if (cmd === 'link') return insertLink(b);
    if (HEADINGS[cmd]) document.execCommand('formatBlock', false, HEADINGS[cmd]);
    else if (EXEC[cmd]) document.execCommand(EXEC[cmd], false, null);
    else return;
    queueSave();
    paintPressed();
  }

  function insertLink(b) {
    const entered = window.prompt('Link address (starting with https://, http:// or mailto:)', 'https://');
    b.focus({ preventScroll: true });
    restoreRange(b);
    if (entered === null) return;
    const url = OrvianRichText.safeHref(entered.trim());
    if (!url) {
      notice = 'Links must start with https://, http:// or mailto:.';
      paintNotice();
      return;
    }
    const sel = window.getSelection();
    const collapsed = !sel || !sel.rangeCount || sel.getRangeAt(0).collapsed;
    if (collapsed) document.execCommand('insertHTML', false, '<a href="' + esc(url) + '">' + esc(url) + '</a>');
    else document.execCommand('createLink', false, url);
    queueSave();
    paintPressed();
  }

  function applyColor(value) {
    const b = bodyEl();
    if (!b) return;
    b.focus({ preventScroll: true });
    restoreRange(b);
    document.execCommand('foreColor', false, value);
    queueSave();
  }

  // ---- Events (delegated on the stable #view element) ----
  function onClick(e) {
    const t = e.target;
    if (!t.closest) return;
    if (t.closest('[data-notes-new]')) return createNote();
    if (t.closest('[data-notes-retry-load]')) return load();
    if (t.closest('[data-note-retry]')) { dirty = true; return saveNow(); }
    if (t.closest('[data-note-delete]')) return deleteSelected();
    const root = rootEl();
    if (!root) return;
    const item = t.closest('[data-note-id]');
    if (item && root.contains(item)) return selectNote(item.getAttribute('data-note-id'));
    const rt = t.closest('[data-rt]');
    if (rt && root.contains(rt)) return runCommand(rt.getAttribute('data-rt'));
  }

  // Keeps the editor selection when a toolbar button is pressed. Colour inputs need their own click.
  function onMouseDown(e) {
    const t = e.target;
    if (t.closest && t.closest('[data-rt-toolbar]') && !t.closest('input')) e.preventDefault();
  }

  function onInput(e) {
    const t = e.target;
    if (!t.matches) return;
    if (t.matches('[data-notes-search]')) { query = t.value; paintList(); return; }
    if (t.matches('[data-rt-color]')) {
      const sw = find('[data-rt-swatch]');
      if (sw) sw.style.background = t.value;
      applyColor(t.value);
      return;
    }
    if (t.matches('[data-note-title]') || t.matches('[data-note-body]')) queueSave();
  }

  function onChange(e) {
    const t = e.target;
    if (t.matches && t.matches('[data-notes-sort]')) { sortKey = t.value; paintList(); }
  }

  // Track the last selection inside the editor so toolbar commands and dialogs can restore it.
  document.addEventListener('selectionchange', function () {
    const b = bodyEl();
    if (!b) return;
    const sel = window.getSelection();
    if (sel && sel.rangeCount && b.contains(sel.anchorNode)) {
      savedRange = sel.getRangeAt(0).cloneRange();
      paintPressed();
    }
  });

  // Called by the router after the notes HTML is in place.
  function mount() {
    const view = document.getElementById('view');
    if (view && !view.dataset.notesBound) {
      view.dataset.notesBound = 'true';
      view.addEventListener('click', onClick);
      view.addEventListener('mousedown', onMouseDown);
      view.addEventListener('input', onInput);
      view.addEventListener('change', onChange);
    }
    generation++;
    notes = [];
    selectedId = null;
    query = '';
    dirty = false;
    clearTimeout(timer);
    timer = null;
    saveState = 'idle';
    saveError = '';
    notice = '';
    loadState = 'loading';
    ctx = OrvianAccounts.getContext();
    paintList();
    paintEditor();
    load();
  }

  window.OrvianViews.notes = shell;
  window.OrvianViews.notesMount = mount;
  window.OrvianViews.flushNotes = flush;
})();
