// Files & Documents hub. Folders come from file_folders and files from files (migration 0005_files_hub_r2).
// Binaries live in the private Storage bucket "files". All data access goes through OrvianRepository and is
// scoped to the active account. RLS and the migration are the security boundary; this file never bypasses them.
window.OrvianViews = window.OrvianViews || {};

(function () {
  const esc = OrvianUI.esc;
  const icon = OrvianIcons.svg;
  const LIST_MAX = 1000;
  const RECENT_MAX = 20;
  const PREVIEW_TYPES = ['image', 'pdf'];
  const ACCEPT = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.jpg,.jpeg,.png,.webp';
  const TABS = [
    { id: 'all', label: 'All files' },
    { id: 'recent', label: 'Recent' },
    { id: 'starred', label: 'Starred' },
    { id: 'folders', label: 'Folders' }
  ];
  const TYPES = [
    { id: '', label: 'All types' },
    { id: 'image', label: 'Images' },
    { id: 'pdf', label: 'PDF' },
    { id: 'document', label: 'Documents' },
    { id: 'spreadsheet', label: 'Spreadsheets' },
    { id: 'presentation', label: 'Presentations' },
    { id: 'text', label: 'Text' },
    { id: 'other', label: 'Other' }
  ];
  const SORTS = [
    { id: 'name', label: 'Name' },
    { id: 'date', label: 'Date modified' },
    { id: 'size', label: 'Size' }
  ];
  const TYPE_PATHS = {
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-8 8"/>',
    pdf: '<path d="M6 3h8l4 4v14H6z"/><path d="M9 14h6M9 17h4"/>',
    document: '<path d="M6 3h8l4 4v14H6z"/><path d="M9 12h6M9 16h6"/>',
    spreadsheet: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 4v16"/>',
    presentation: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8"/>',
    text: '<path d="M6 3h8l4 4v14H6z"/><path d="M9 11h6M9 15h6M9 19h3"/>',
    other: '<path d="M6 3h8l4 4v14H6z"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
    more: '<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>'
  };

  const state = {
    accountKey: '',
    generation: 0,
    ctx: null,
    loadState: 'loading',   // loading | ready | error
    loadError: '',
    truncated: false,
    folders: [],
    files: [],
    tab: 'all',
    folderId: null,
    query: '',
    typeFilter: '',
    sortKey: 'name',
    notice: null,           // { kind: 'ok' | 'error', text }
    progress: '',
    menuKey: null,          // 'folder:<id>' or 'file:<id>' while an actions menu is open
    modal: null,
    busy: false
  };
  let rootEl = null;

  // ---- Helpers ----
  function host() { return rootEl ? rootEl.querySelector('[data-files-root]') : null; }
  function q(sel) { const h = host(); return h ? h.querySelector(sel) : null; }
  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }
  function timeOf(iso) {
    const t = iso ? new Date(iso).getTime() : NaN;
    return isNaN(t) ? 0 : t;
  }
  function dateLabel(iso) {
    const t = timeOf(iso);
    return t ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '\u2014';
  }
  function formatSize(bytes) {
    if (bytes == null) return '\u2014';
    if (bytes < 1024) return bytes + ' B';
    const kb = bytes / 1024;
    if (kb < 1024) return kb.toFixed(kb < 10 ? 1 : 0) + ' KB';
    const mb = kb / 1024;
    if (mb < 1024) return mb.toFixed(mb < 10 ? 1 : 0) + ' MB';
    return (mb / 1024).toFixed(1) + ' GB';
  }
  function folderById(id) { return state.folders.find(function (f) { return f.id === id; }) || null; }
  function fileById(id) { return state.files.find(function (f) { return f.id === id; }) || null; }
  function childFolders(parentId) { return state.folders.filter(function (f) { return f.parentId === parentId; }); }
  function fileCountIn(folderId) { return state.files.filter(function (f) { return f.folderId === folderId; }).length; }

  // Folder chain from the root down to the given folder. Guards against corrupt parent loops.
  function folderChain(id) {
    const chain = [];
    const seen = {};
    let cur = id ? folderById(id) : null;
    while (cur && !seen[cur.id]) {
      seen[cur.id] = true;
      chain.unshift(cur);
      cur = cur.parentId ? folderById(cur.parentId) : null;
    }
    return chain;
  }
  function pathLabel(id) {
    const chain = folderChain(id);
    return chain.length ? chain.map(function (f) { return f.name; }).join(' / ') : 'Root';
  }
  function descendantIds(id) {
    const out = new Set([id]);
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop();
      childFolders(cur).forEach(function (f) {
        if (!out.has(f.id)) { out.add(f.id); stack.push(f.id); }
      });
    }
    return out;
  }
  function glyph(name, extra) {
    return '<svg class="icon ' + (extra || '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
      (TYPE_PATHS[name] || TYPE_PATHS.other) + '</svg>';
  }

  // Every user-visible failure goes through here. Raw database and storage messages are never shown.
  function friendlyError(err, kind) {
    const code = String((err && err.code) || '');
    const folderAction = /Folder/.test(kind || '');
    if (code === 'validation' || code === 'missing') return err.message;
    // Supabase reports dropped connections with no error code, so match the browser's network message.
    if (/failed to fetch|networkerror|load failed|network request/i.test(String((err && err.message) || ''))) {
      return 'Orvian could not reach the server. Check your connection and try again.';
    }
    if (code === '23503') {
      return kind === 'deleteFolder'
        ? 'This folder contains subfolders. Move or delete them first.'
        : 'That folder no longer exists. Refresh and try again.';
    }
    if (code === '23505') {
      return folderAction
        ? 'A folder with that name already exists here. Choose a different name.'
        : 'A file with that name already exists here. Choose a different name.';
    }
    if (code === '23514') return 'That move would put a folder inside itself. Choose a different location.';
    if (code === 'conflict') return 'A file already exists at that location, so nothing was overwritten. Try the upload again.';
    if (code === '42501') return 'You do not have permission to make this change.';
    if (code === 'client') return 'Orvian could not reach the server. Check your connection and try again.';
    if (code === 'context') return 'Your active account could not be confirmed. Refresh the page and try again.';
    if (code === 'storage') return 'Storage could not complete this request. Try again.';
    if (kind === 'load') return 'Your files could not be loaded. Try again.';
    return 'Something went wrong. Please try again.';
  }

  function sorter() {
    if (state.sortKey === 'date') {
      return function (a, b) { return timeOf(b.updatedAt) - timeOf(a.updatedAt) || a.name.localeCompare(b.name); };
    }
    if (state.sortKey === 'size') {
      return function (a, b) { return (b.sizeBytes || 0) - (a.sizeBytes || 0) || a.name.localeCompare(b.name); };
    }
    return function (a, b) { return a.name.localeCompare(b.name); };
  }

  // Items for the current tab, after search, type filter and sort.
  function visibleItems() {
    const term = state.query.trim().toLowerCase();
    const match = function (name) { return !term || name.toLowerCase().indexOf(term) !== -1; };
    let folders = [];
    let files = [];
    if (state.tab === 'all') {
      folders = childFolders(state.folderId).filter(function (f) { return match(f.name); });
      files = state.files.filter(function (f) { return f.folderId === state.folderId; });
    } else if (state.tab === 'folders') {
      folders = state.folders.filter(function (f) { return match(f.name); });
    } else if (state.tab === 'starred') {
      files = state.files.filter(function (f) { return f.isStarred; });
    } else {
      files = state.files.slice().sort(function (a, b) { return timeOf(b.updatedAt) - timeOf(a.updatedAt); }).slice(0, RECENT_MAX);
    }
    if (state.tab !== 'folders') {
      files = files.filter(function (f) {
        return match(f.name) && (!state.typeFilter || f.fileType === state.typeFilter);
      });
    }
    folders.sort(function (a, b) { return a.name.localeCompare(b.name); });
    if (state.tab !== 'recent') files.sort(sorter());
    return { folders: folders, files: files };
  }

  // ---- Markup ----
  function shell() {
    const tabs = TABS.map(function (t) {
      return '<button type="button" class="tasks-filter" data-files-tab="' + t.id + '" aria-pressed="' + (state.tab === t.id) + '">' + esc(t.label) + '</button>';
    }).join('');
    const types = TYPES.map(function (t) {
      return '<option value="' + t.id + '"' + (t.id === state.typeFilter ? ' selected' : '') + '>' + esc(t.label) + '</option>';
    }).join('');
    const sorts = SORTS.map(function (s) {
      return '<option value="' + s.id + '"' + (s.id === state.sortKey ? ' selected' : '') + '>' + esc(s.label) + '</option>';
    }).join('');
    return '<section class="files-hub" data-files-root>' +
      '<div class="files-head">' +
        '<div class="files-head-text"><h2 class="files-title">Files &amp; Documents</h2>' +
        '<p class="muted">Store and organise documents for this account.</p></div>' +
        '<div class="files-head-actions">' +
          '<button class="btn btn-ghost" type="button" data-files-new-folder>' + icon('plus') + '<span>New folder</span></button>' +
          '<button class="btn" type="button" data-files-upload>' + icon('arrow') + '<span>Upload files</span></button>' +
          '<input type="file" class="files-input" multiple accept="' + ACCEPT + '" data-files-input tabindex="-1" aria-hidden="true" />' +
        '</div>' +
      '</div>' +
      '<nav class="files-crumbs" aria-label="Folder location" data-files-crumbs></nav>' +
      '<div class="tasks-toolbar card files-toolbar">' +
        '<div class="tasks-toolbar-row">' +
          '<input class="tasks-search" type="search" placeholder="Search files and folders" aria-label="Search files and folders" data-files-search value="' + esc(state.query) + '" />' +
          '<label class="tasks-sort-label"><span class="muted">Type</span><select class="tasks-sort" data-files-type>' + types + '</select></label>' +
          '<label class="tasks-sort-label"><span class="muted">Sort by</span><select class="tasks-sort" data-files-sort>' + sorts + '</select></label>' +
        '</div>' +
        '<div class="tasks-filters" role="group" aria-label="Show">' + tabs + '</div>' +
      '</div>' +
      '<p class="files-notice" role="status" aria-live="polite" data-files-notice hidden></p>' +
      '<p class="muted files-progress" role="status" aria-live="polite" data-files-progress hidden></p>' +
      '<div data-files-list></div>' +
      '<div class="files-modal-host" data-files-modal hidden></div>' +
    '</section>';
  }

  function paintNotice() {
    const el = q('[data-files-notice]');
    if (!el) return;
    if (!state.notice) { el.hidden = true; el.textContent = ''; el.className = 'files-notice'; return; }
    el.hidden = false;
    el.className = 'files-notice ' + (state.notice.kind === 'ok' ? 'is-ok' : 'is-error');
    el.textContent = state.notice.text;
  }

  function paintProgress() {
    const el = q('[data-files-progress]');
    if (!el) return;
    el.hidden = !state.progress;
    el.textContent = state.progress;
  }

  function paintCrumbs() {
    const el = q('[data-files-crumbs]');
    if (!el) return;
    if (state.tab !== 'all') {
      el.innerHTML = '<span class="muted">Showing items from every folder</span>';
      return;
    }
    const chain = folderChain(state.folderId);
    let html = '<button type="button" class="files-crumb" data-files-crumb=""' + (chain.length ? '' : ' aria-current="page"') + '>All files</button>';
    chain.forEach(function (f, i) {
      const last = i === chain.length - 1;
      html += '<span class="files-crumb-sep" aria-hidden="true">/</span>' +
        '<button type="button" class="files-crumb" data-files-crumb="' + esc(f.id) + '"' + (last ? ' aria-current="page"' : '') + '>' + esc(f.name) + '</button>';
    });
    el.innerHTML = html;
  }

  function menuHtml(kind, item) {
    const key = kind + ':' + item.id;
    const open = state.menuKey === key;
    let list;
    if (kind === 'folder') {
      list = [['rename', 'Rename'], ['move', 'Move'], ['delete', 'Delete', true]];
    } else {
      list = [];
      if (PREVIEW_TYPES.indexOf(item.fileType) !== -1) list.push(['preview', 'Preview']);
      list.push(['download', 'Download']);
      list.push(['rename', 'Rename'], ['move', 'Move'], ['delete', 'Delete', true]);
    }
    const rows = list.map(function (it) {
      return '<button type="button" role="menuitem" class="files-menu-item' + (it[2] ? ' is-danger' : '') + '" data-files-action="' + it[0] +
        '" data-files-kind="' + kind + '" data-files-id="' + esc(item.id) + '">' + esc(it[1]) + '</button>';
    }).join('');
    return '<div class="files-menu-wrap">' +
      '<button type="button" class="icon-btn files-more" data-files-menu-toggle="' + esc(key) + '" aria-haspopup="menu" aria-expanded="' + (open ? 'true' : 'false') +
      '" aria-label="Actions for ' + esc(item.name) + '">' + glyph('more') + '</button>' +
      (open ? '<div class="files-menu" role="menu">' + rows + '</div>' : '') +
    '</div>';
  }

  function folderRow(f) {
    const parentLabel = f.parentId ? pathLabel(f.parentId) : 'Root';
    return '<tr class="files-row">' +
      '<td data-label="Name"><button type="button" class="files-name" data-files-action="open" data-files-kind="folder" data-files-id="' + esc(f.id) + '">' +
        glyph('folder', 'files-glyph') + '<span>' + esc(f.name) + '</span></button></td>' +
      '<td data-label="Parent folder">' + esc(parentLabel) + '</td>' +
      '<td data-label="Size" class="muted">\u2014</td>' +
      '<td data-label="Modified">' + esc(dateLabel(f.updatedAt)) + '</td>' +
      '<td data-label="Starred"><span class="muted">\u2014</span></td>' +
      '<td class="files-actions-cell" data-label="Actions">' + menuHtml('folder', f) + '</td>' +
    '</tr>';
  }

  function fileRow(f) {
    const starLabel = (f.isStarred ? 'Unstar ' : 'Star ') + f.name;
    return '<tr class="files-row">' +
      '<td data-label="Name"><button type="button" class="files-name" data-files-action="open" data-files-kind="file" data-files-id="' + esc(f.id) + '">' +
        glyph(f.fileType, 'files-glyph') + '<span class="files-file-name" title="' + esc(f.name) + '">' + esc(f.name) + '</span></button></td>' +
      '<td data-label="Parent folder">' + esc(pathLabel(f.folderId)) + '</td>' +
      '<td data-label="Size">' + esc(formatSize(f.sizeBytes)) + '</td>' +
      '<td data-label="Modified">' + esc(dateLabel(f.updatedAt)) + '</td>' +
      '<td data-label="Starred"><button type="button" class="files-star' + (f.isStarred ? ' is-on' : '') + '" data-files-action="star" data-files-kind="file" data-files-id="' +
        esc(f.id) + '" aria-pressed="' + (f.isStarred ? 'true' : 'false') + '" aria-label="' + esc(starLabel) + '">' + glyph('star') + '</button></td>' +
      '<td class="files-actions-cell" data-label="Actions">' + menuHtml('file', f) + '</td>' +
    '</tr>';
  }

  function emptyState() {
    let title;
    let body;
    if (state.query.trim() || state.typeFilter) {
      title = 'No matches'; body = 'Nothing matches your search or filters.';
    } else if (state.tab === 'starred') {
      title = 'No starred files'; body = 'Star a file to keep it handy here.';
    } else if (state.tab === 'recent') {
      title = 'No recent files'; body = 'Files you upload will appear here.';
    } else if (state.tab === 'folders') {
      title = 'No folders yet'; body = 'Create a folder to organise your documents.';
    } else if (state.folderId) {
      title = 'This folder is empty'; body = 'Upload files or create a subfolder here.';
    } else {
      title = 'No files yet'; body = 'Upload documents or create a folder to get started.';
    }
    return '<div class="card files-state files-empty">' + glyph('folder', 'files-empty-glyph') +
      '<h3>' + esc(title) + '</h3><p class="muted">' + esc(body) + '</p></div>';
  }

  function paintList() {
    const el = q('[data-files-list]');
    if (!el) return;
    paintCrumbs();
    if (state.loadState === 'loading') {
      el.innerHTML = '<div class="card files-state" role="status"><span class="muted">Loading your files\u2026</span></div>';
      return;
    }
    if (state.loadState === 'error') {
      el.innerHTML = '<div class="card files-state"><p>' + esc(state.loadError) + '</p>' +
        '<button class="btn btn-ghost" type="button" data-files-retry>Try again</button></div>';
      return;
    }
    const items = visibleItems();
    const note = state.truncated ? ' Only the latest ' + LIST_MAX + ' files are loaded.' : '';
    const head = '<p class="tasks-summary muted" role="status" aria-live="polite">' +
      esc(plural(items.folders.length, 'folder') + ' \u00b7 ' + plural(items.files.length, 'file') + '.' + note) + '</p>';
    if (items.folders.length + items.files.length === 0) {
      el.innerHTML = head + emptyState();
      return;
    }
    const rows = items.folders.map(folderRow).concat(items.files.map(fileRow)).join('');
    el.innerHTML = head +
      '<div class="files-table-wrap card"><table class="files-table">' +
      '<thead><tr><th scope="col">Name</th><th scope="col">Parent folder</th><th scope="col">Size</th>' +
      '<th scope="col">Modified</th><th scope="col">Starred</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>';
  }

  // ---- Modals (create, rename, move, delete, preview). Input is kept in state when a save fails. ----
  function folderOptions(exclude, selected) {
    const opts = ['<option value=""' + (!selected ? ' selected' : '') + '>Root (all files)</option>'];
    state.folders.filter(function (f) { return !exclude.has(f.id); })
      .map(function (f) { return { id: f.id, label: pathLabel(f.id) }; })
      .sort(function (a, b) { return a.label.localeCompare(b.label); })
      .forEach(function (o) {
        opts.push('<option value="' + esc(o.id) + '"' + (o.id === selected ? ' selected' : '') + '>' + esc(o.label) + '</option>');
      });
    return opts.join('');
  }

  function previewBody(m) {
    if (m.error) return '<p class="files-notice is-error" role="alert">' + esc(m.error) + '</p>';
    if (!m.url) return '<p class="muted">Loading preview\u2026</p>';
    const view = m.fileType === 'image'
      ? '<img class="files-preview-img" src="' + esc(m.url) + '" alt="' + esc(m.name) + '" />'
      : '<iframe class="files-preview-frame" src="' + esc(m.url) + '" title="' + esc(m.name) + '"></iframe>';
    return view + '<p><button type="button" class="btn btn-ghost" data-files-action="download" data-files-kind="file" data-files-id="' + esc(m.id) + '">Download</button></p>';
  }

  function modalHtml(m) {
    const titles = {
      newFolder: 'New folder', renameFolder: 'Rename folder', renameFile: 'Rename file',
      moveFolder: 'Move folder', moveFile: 'Move file', deleteFolder: 'Delete folder', deleteFile: 'Delete file'
    };
    const isPreview = m.kind === 'preview';
    const title = isPreview ? m.name : titles[m.kind];
    let body = '';
    let submit = '';
    let blocked = false;
    let danger = false;
    if (isPreview) {
      body = previewBody(m);
    } else if (m.kind === 'deleteFolder') {
      blocked = m.hasChildren;
      danger = true;
      submit = 'Delete folder';
      body = m.hasChildren
        ? '<p class="files-warn" role="alert">This folder contains subfolders. Move or delete them first.</p>'
        : '<p>Delete the folder "' + esc(m.name) + '"?' + (m.hadFiles ? ' Its files are kept and move to the root.' : '') + ' This cannot be undone.</p>';
    } else if (m.kind === 'deleteFile') {
      danger = true;
      submit = 'Delete file';
      body = '<p>Delete "' + esc(m.name) + '"? It will be removed from storage. This cannot be undone.</p>';
    } else if (m.kind === 'moveFolder' || m.kind === 'moveFile') {
      submit = 'Move';
      const exclude = m.kind === 'moveFolder' ? descendantIds(m.id) : new Set();
      body = '<label class="files-field"><span>Move to</span><select name="value" class="files-field-control">' +
        folderOptions(exclude, m.value) + '</select></label>';
    } else {
      const isFolder = /Folder/.test(m.kind);
      submit = isFolder ? (m.kind === 'newFolder' ? 'Create folder' : 'Save name') : 'Save name';
      body = '<label class="files-field"><span>' + (isFolder ? 'Folder name' : 'File name') + '</span>' +
        '<input name="value" type="text" class="files-field-control" maxlength="' + (isFolder ? 120 : 255) +
        '" value="' + esc(m.value) + '" autocomplete="off" required /></label>';
    }
    const err = !isPreview && m.error ? '<p class="files-notice is-error" role="alert">' + esc(m.error) + '</p>' : '';
    const actions = isPreview
      ? '<button type="button" class="btn btn-ghost" data-files-close>Close</button>'
      : '<button type="button" class="btn btn-ghost" data-files-close' + (m.submitting ? ' disabled' : '') + '>Cancel</button>' +
        '<button type="submit" class="btn' + (danger ? ' btn-danger' : '') + '"' + (m.submitting || blocked ? ' disabled' : '') + '>' +
        esc(m.submitting ? 'Working\u2026' : submit) + '</button>';
    const inner = '<h3 class="files-modal-title" id="filesModalTitle">' + esc(title) + '</h3>' + body + err +
      '<div class="files-modal-actions">' + actions + '</div>';
    const open = isPreview ? '<div class="files-modal-body">' : '<form class="files-modal-body" data-files-modal-form novalidate>';
    const close = isPreview ? '</div>' : '</form>';
    return '<div class="files-modal-backdrop" data-files-close></div>' +
      '<div class="files-modal card' + (isPreview ? ' is-wide' : '') + '" role="dialog" aria-modal="true" aria-labelledby="filesModalTitle">' +
      open + inner + close + '</div>';
  }

  function paintModal() {
    const el = q('[data-files-modal]');
    if (!el) return;
    const m = state.modal;
    if (!m) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    el.innerHTML = modalHtml(m);
    // An expired or revoked signed URL makes the image fail to load. Explain it instead of showing a broken image.
    const img = el.querySelector('.files-preview-img');
    if (img) {
      img.addEventListener('error', function () {
        if (state.modal !== m) return;
        m.url = null;
        m.error = 'This preview has expired or cannot be displayed. Close it and open the file again.';
        paintModal();
      });
    }
    const field = el.querySelector('input[name="value"], select[name="value"]');
    if (field && !m.submitting) field.focus();
  }

  function openModal(m) {
    state.menuKey = null;
    state.modal = m;
    paintList();
    paintModal();
  }

  function setBusy(v) {
    state.busy = v;
    const h = host();
    if (h) h.querySelectorAll('[data-files-upload], [data-files-new-folder]').forEach(function (b) { b.disabled = v; });
  }

  function paintAll() {
    const h = host();
    if (!h) return; // the Files page is no longer on screen
    h.outerHTML = shell();
    paintList();
    paintNotice();
    paintProgress();
    paintModal();
    setBusy(state.busy);
  }

  // ---- Data ----
  async function load() {
    const c = state.ctx;
    if (!c) return;
    const gen = ++state.generation;
    if (state.loadState !== 'ready') state.loadState = 'loading';
    paintList();
    const pair = await Promise.all([OrvianRepository.listFolders(c), OrvianRepository.listFiles(c)]);
    if (gen !== state.generation || state.ctx !== c) return;   // stale: another load or account is active
    const fo = pair[0];
    const fi = pair[1];
    if (fo.error || fi.error) {
      state.loadState = 'error';
      state.loadError = friendlyError(fo.error || fi.error, 'load');
      return paintAll();
    }
    state.folders = fo.data;
    state.files = fi.data.rows;
    state.truncated = fi.data.truncated;
    if (state.folderId && !folderById(state.folderId)) state.folderId = null; // keep navigation consistent
    state.loadState = 'ready';
    state.loadError = '';
    paintAll();
  }

  function perform(m, c) {
    const R = OrvianRepository;
    switch (m.kind) {
      case 'newFolder': return R.createFolder(c, m.value, state.folderId);
      case 'renameFolder': return R.renameFolder(c, m.id, m.value);
      case 'renameFile': return R.renameFile(c, m.id, m.value);
      case 'moveFolder': return R.moveFolder(c, m.id, m.value || null);
      case 'moveFile': return R.moveFile(c, m.id, m.value || null);
      case 'deleteFolder': return R.deleteFolder(c, m.id);
      case 'deleteFile': {
        const f = fileById(m.id);
        return f ? R.deleteFile(c, f) : Promise.resolve({ error: { code: 'missing', message: 'This file no longer exists.' } });
      }
      default: return Promise.resolve({ error: { code: 'validation', message: 'Nothing to save.' } });
    }
  }

  function successText(m, res) {
    if (m.kind === 'newFolder') return 'Folder created.';
    if (m.kind === 'renameFolder' || m.kind === 'renameFile') return 'Name updated.';
    if (m.kind === 'moveFolder' || m.kind === 'moveFile') return 'Moved.';
    if (m.kind === 'deleteFolder') return m.hadFiles ? 'Folder deleted. Its files are now in the root.' : 'Folder deleted.';
    if (m.kind === 'deleteFile') {
      return res.data && res.data.orphaned
        ? 'File deleted. A leftover copy could not be removed from storage, but it is no longer listed in Orvian.'
        : 'File deleted.';
    }
    return 'Saved.';
  }

  async function submitModal(form) {
    const m = state.modal;
    const c = state.ctx;
    if (!m || !c || state.busy || m.submitting) return;
    const field = form.elements.namedItem('value');
    m.value = field ? String(field.value) : '';
    m.error = '';
    m.submitting = true;
    setBusy(true);
    paintModal();
    let res;
    try {
      res = await perform(m, c);
    } catch (e) {
      res = { error: { code: 'exception' } };
    }
    setBusy(false);
    if (state.modal !== m) return; // dialog closed or account changed meanwhile
    if (res.error) {
      m.submitting = false;
      m.error = friendlyError(res.error, m.kind);
      return paintModal();
    }
    state.modal = null;
    if (m.kind === 'deleteFolder' && state.folderId === m.id) {
      const gone = folderById(m.id);
      state.folderId = gone ? gone.parentId : null;
    }
    state.notice = { kind: 'ok', text: successText(m, res) };
    await load();
  }

  async function toggleStar(id) {
    const f = fileById(id);
    const c = state.ctx;
    if (!f || !c || state.busy) return;
    setBusy(true);
    state.notice = null;
    let res;
    try {
      res = await OrvianRepository.setFileStarred(c, id, !f.isStarred);
    } catch (e) {
      res = { error: { code: 'exception' } };
    }
    setBusy(false);
    if (state.ctx !== c) return;
    if (res.error) {
      state.notice = { kind: 'error', text: friendlyError(res.error, 'star') };
      return paintAll();
    }
    state.notice = { kind: 'ok', text: res.data.isStarred ? 'Added to starred.' : 'Removed from starred.' };
    await load();
  }

  async function uploadFiles(list) {
    const c = state.ctx;
    if (!c || state.busy || !list.length) return;
    const folderId = state.folderId;
    state.tab = 'all';              // show the upload where it was put
    state.notice = null;
    state.menuKey = null;
    setBusy(true);
    const failures = [];
    let saved = 0;
    try {
      for (let i = 0; i < list.length; i++) {
        if (state.ctx !== c) break;
        state.progress = 'Uploading ' + (i + 1) + ' of ' + list.length + ': ' + list[i].name;
        paintProgress();
        let res;
        try {
          res = await OrvianRepository.uploadFile(c, list[i], folderId);
        } catch (e) {
          res = { error: { code: 'exception' } };
        }
        if (res.error) failures.push(list[i].name + ': ' + friendlyError(res.error, 'upload'));
        else saved++;
      }
    } finally {
      state.progress = '';
      setBusy(false);
    }
    if (state.ctx !== c) return;
    state.notice = failures.length
      ? { kind: 'error', text: 'Uploaded ' + saved + ' of ' + list.length + '. ' + failures.join(' ') }
      : { kind: 'ok', text: saved === 1 ? 'File uploaded.' : saved + ' files uploaded.' };
    await load();
  }

  function openPreview(f) {
    const m = { kind: 'preview', id: f.id, name: f.name, fileType: f.fileType, url: null, error: '', submitting: false };
    openModal(m);
    const c = state.ctx;
    if (!c) return;
    OrvianRepository.fileUrl(c, f, false).then(function (res) {
      if (state.modal !== m) return;
      if (res.error) m.error = friendlyError(res.error, 'preview');
      else m.url = res.data;
      paintModal();
    });
  }

  function download(f) {
    const c = state.ctx;
    if (!c) return;
    OrvianRepository.fileUrl(c, f, true).then(function (res) {
      if (res.error) {
        state.notice = { kind: 'error', text: friendlyError(res.error, 'download') };
        return paintNotice();
      }
      const a = document.createElement('a');
      a.href = res.data;
      a.download = f.name;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
    });
  }

  function goTo(id) {
    state.tab = 'all';
    state.folderId = id && folderById(id) ? id : null;
    state.menuKey = null;
    state.notice = null;
    paintAll();
  }

  function openRename(kind, id) {
    if (kind === 'folder') {
      const f = folderById(id);
      if (f) openModal({ kind: 'renameFolder', id: id, name: f.name, value: f.name, error: '', submitting: false });
    } else {
      const f = fileById(id);
      if (f) openModal({ kind: 'renameFile', id: id, name: f.name, value: f.name, error: '', submitting: false });
    }
  }

  function openMove(kind, id) {
    if (kind === 'folder') {
      const f = folderById(id);
      if (f) openModal({ kind: 'moveFolder', id: id, name: f.name, value: f.parentId || '', error: '', submitting: false });
    } else {
      const f = fileById(id);
      if (f) openModal({ kind: 'moveFile', id: id, name: f.name, value: f.folderId || '', error: '', submitting: false });
    }
  }

  function openDelete(kind, id) {
    if (kind === 'folder') {
      const f = folderById(id);
      if (f) {
        openModal({ kind: 'deleteFolder', id: id, name: f.name, hasChildren: childFolders(id).length > 0,
          hadFiles: fileCountIn(id) > 0, error: '', submitting: false });
      }
    } else {
      const f = fileById(id);
      if (f) openModal({ kind: 'deleteFile', id: id, name: f.name, error: '', submitting: false });
    }
  }

  function onAction(action, kind, id) {
    state.menuKey = null;
    if (action === 'open' && kind === 'folder') return goTo(id);
    const f = fileById(id);
    if (!f && kind !== 'folder') return paintAll();
    if (action === 'open' || action === 'preview') {
      if (PREVIEW_TYPES.indexOf(f.fileType) !== -1) return openPreview(f);
      return download(f);
    }
    if (action === 'download') return download(f);
    if (action === 'star') return toggleStar(id);
    if (action === 'rename') return openRename(kind, id);
    if (action === 'move') return openMove(kind, id);
    if (action === 'delete') return openDelete(kind, id);
    return paintList();
  }

  // ---- Event wiring (delegated on the page root, bound once) ----
  function onClick(e) {
    const t = e.target;
    if (!t || !t.closest || !host()) return; // listeners stay on #view, so ignore events while Files is not shown
    if (state.menuKey && !t.closest('.files-menu-wrap')) {
      state.menuKey = null;
      paintList();
    }
    const crumb = t.closest('[data-files-crumb]');
    if (crumb) return goTo(crumb.getAttribute('data-files-crumb') || null);
    const tab = t.closest('[data-files-tab]');
    if (tab) {
      state.tab = tab.getAttribute('data-files-tab');
      state.menuKey = null;
      state.notice = null;
      return paintAll();
    }
    const toggle = t.closest('[data-files-menu-toggle]');
    if (toggle) {
      const key = toggle.getAttribute('data-files-menu-toggle');
      state.menuKey = state.menuKey === key ? null : key;
      return paintList();
    }
    if (t.closest('[data-files-new-folder]')) {
      if (state.busy) return;
      return openModal({ kind: 'newFolder', value: '', error: '', submitting: false });
    }
    if (t.closest('[data-files-upload]')) {
      const input = q('[data-files-input]');
      if (input && !state.busy) input.click();
      return;
    }
    if (t.closest('[data-files-retry]')) return load();
    if (t.closest('[data-files-close]')) {
      if (state.modal && state.modal.submitting) return;
      state.modal = null;
      return paintModal();
    }
    const act = t.closest('[data-files-action]');
    if (act) {
      return onAction(act.getAttribute('data-files-action'), act.getAttribute('data-files-kind'), act.getAttribute('data-files-id'));
    }
  }

  function onSubmit(e) {
    const t = e.target;
    if (t && t.matches && host() && t.matches('[data-files-modal-form]')) {
      e.preventDefault();
      submitModal(t);
    }
  }

  function onInput(e) {
    const t = e.target;
    if (t && t.matches && host() && t.matches('[data-files-search]')) {
      state.query = t.value;
      paintList(); // list only, so the search box keeps focus
    }
  }

  function onChange(e) {
    const t = e.target;
    if (!t || !t.matches || !host()) return;
    if (t.matches('[data-files-type]')) {
      state.typeFilter = t.value;
      return paintList();
    }
    if (t.matches('[data-files-sort]')) {
      state.sortKey = t.value;
      return paintList();
    }
    if (t.matches('[data-files-input]')) {
      const list = Array.from(t.files || []);
      t.value = '';
      return uploadFiles(list);
    }
  }

  function onKeydown(e) {
    if (e.key !== 'Escape' || !host()) return;
    if (state.menuKey) {
      state.menuKey = null;
      return paintList();
    }
    if (state.modal && !state.modal.submitting) {
      state.modal = null;
      paintModal();
    }
  }

  function bind(el) {
    if (el.dataset.filesBound) return;
    el.dataset.filesBound = 'true';
    el.addEventListener('click', onClick);
    el.addEventListener('input', onInput);
    el.addEventListener('change', onChange);
    el.addEventListener('submit', onSubmit);
    el.addEventListener('keydown', onKeydown);
  }

  // Called by the router after the Files HTML is in place.
  function mount(el) {
    if (!el) return;
    rootEl = el;
    bind(el);
    const c = OrvianAccounts.getContext();
    const key = c ? c.userId + ':' + c.accountId : '';
    if (key !== state.accountKey) {
      state.accountKey = key;
      state.folders = [];
      state.files = [];
      state.folderId = null;
      state.tab = 'all';
      state.query = '';
      state.typeFilter = '';
      state.truncated = false;
      state.loadState = 'loading';
    }
    state.ctx = c;
    state.modal = null;
    state.menuKey = null;
    state.progress = '';
    state.notice = null;
    paintAll();
    if (!c) {
      state.loadState = 'error';
      state.loadError = 'Choose an active account first.';
      return paintAll();
    }
    load();
  }

  window.OrvianViews.files = function () { return shell(); };
  window.OrvianViews.filesMount = mount;
})();
