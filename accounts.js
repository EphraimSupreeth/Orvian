// Account management (Phase 1.3.3): membership validation, personal account creation,
// account selection and switching. The server is the only proof of membership. localStorage
// holds only a selected-account hint and a pending creation ID, and is never trusted for access.
window.OrvianAccounts = (function () {
  const esc = OrvianUI.esc;
  const DEFAULT_NAME = 'My Space';
  const NAME_MAX = 120;
  const ACTIVE_KEY = 'orvian-active-account';
  const PENDING_KEY = 'orvian-pending-account';
  const LOCK_NAME = 'orvian-account-create';
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const SESSION_CODES = ['PGRST301', 'PGRST302', 'PGRST303'];

  let inited = false;
  let userId = null;
  let memberships = [];
  let activeId = null;
  let status = 'idle';          // idle | loading | create | select | ready | error
  let message = '';
  let busy = false;
  let sessionExpired = false;
  let draftName = DEFAULT_NAME;
  let runId = 0;                // every load or switch gets a new id; stale results are dropped
  let switchError = '';         // last account-switch failure, shown in the switcher and profile menu
  let createMessage = '';       // last failure from Create account on the Manage accounts page

  // ---- storage helpers (hints only) ----
  function getStored(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function setStored(key, value) {
    try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch (e) { /* not remembered */ }
  }
  function readPending() {
    try {
      const p = JSON.parse(getStored(PENDING_KEY) || 'null');
      return p && p.userId === userId && UUID_RE.test(p.id || '') ? p : null;
    } catch (e) { return null; }
  }
  function writePending(p) { setStored(PENDING_KEY, p ? JSON.stringify(p) : null); }

  // ---- helpers ----
  function roleLabel(role) { return role === 'owner' ? 'Owner' : role === 'admin' ? 'Admin' : 'Member'; }

  function newId() {
    if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, function (x) { return x.toString(16).padStart(2, '0'); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  function isSessionError(err) {
    const code = String((err && err.code) || '');
    const text = String((err && err.message) || '').toLowerCase();
    return SESSION_CODES.indexOf(code) !== -1 || /jwt|token.*expired|not authenticated/.test(text);
  }

  function friendly(err) {
    if (err && err.code === 'membership') return err.message; // our own safe, specific text
    const text = String((err && err.message) || '').toLowerCase();
    if (text.indexOf('failed to fetch') !== -1 || text.indexOf('network') !== -1) {
      return 'Network problem. Check your connection and try again.';
    }
    return 'Something went wrong. Please try again.';
  }

  // Creation runs only inside the cross-tab lock. Without a lock it is refused, never run unprotected.
  // navigator.locks releases the lock when fn settles, including when it throws.
  function runExclusive(fn) {
    if (!navigator.locks || typeof navigator.locks.request !== 'function') {
      return Promise.resolve({ error: { code: 'no-lock', message: 'This browser cannot safely prevent duplicate workspace creation, so your workspace was not created. Try a current version of Chrome, Edge, Firefox or Safari.' } });
    }
    return Promise.resolve()
      .then(function () { return navigator.locks.request(LOCK_NAME, fn); })
      .catch(function (e) { return { error: { message: (e && e.message) || 'Unexpected error' } }; });
  }

  // ---- state and rendering ----
  function gate() {
    return { status: status, memberships: memberships.slice(), activeId: activeId, message: message,
      busy: busy, sessionExpired: sessionExpired, draftName: draftName, switchError: switchError,
      createMessage: createMessage };
  }

  // Account name in the top bar, sidebar and drawer. Shown only when a validated account is active.
  function renderSwitcher() {
    const current = memberships.find(function (m) { return m.accountId === activeId; });
    const show = status === 'ready' && !!current;
    document.querySelectorAll('[data-topbar-account]').forEach(function (el) {
      el.hidden = !show;
      el.textContent = show ? current.name : '';
    });
    document.querySelectorAll('[data-account-switcher]').forEach(function (el) {
      el.hidden = !show;
      if (!show) { el.innerHTML = ''; el.removeAttribute('title'); return; }
      el.title = 'Active account: ' + current.name; // tooltip for the compact collapsed sidebar
      let html = '<div class="account-meta"><span class="account-kicker">Active account</span>' +
        '<strong class="account-name">' + esc(current.name) + '</strong>' +
        '<span class="account-role">' + esc(roleLabel(current.role)) + '</span></div>';
      if (memberships.length > 1) {
        html += '<div class="account-switch-list" role="group" aria-label="Accounts you can access">' +
          memberships.map(function (m) {
            const isCur = m.accountId === activeId;
            return '<button type="button" class="account-switch-item' + (isCur ? ' is-current' : '') +
              '" data-switch-account="' + esc(m.accountId) + '"' + (isCur ? ' aria-current="true"' : '') +
              (busy ? ' aria-disabled="true"' : '') + '>' +
              '<span class="grow">' + esc(m.name) + '</span>' + (isCur ? '<span class="tag">Active</span>' : '') + '</button>';
          }).join('') + '</div>';
      }
      if (switchError) html += '<p class="auth-msg is-error" role="alert">' + esc(switchError) + '</p>';
      el.innerHTML = html;
    });
    if (window.OrvianProfileMenu) OrvianProfileMenu.refresh();
  }

  function publish() {
    OrvianRouter.setAccountState(status === 'ready', gate());
    renderSwitcher();
  }

  function fail(text, expired) {
    status = 'error'; message = text; sessionExpired = !!expired; busy = false;
    publish();
  }

  function failFrom(err) {
    if (isSessionError(err)) fail('Your session has expired. Sign in again to continue.', true);
    else fail(friendly(err), false);
  }

  // Only a membership confirmed by the server activates an account.
  function activate(id) {
    activeId = id; busy = false; message = ''; sessionExpired = false; switchError = ''; status = 'ready';
    setStored(ACTIVE_KEY, id);
    const pending = readPending();
    if (pending && pending.id === id) writePending(null);
    OrvianTheme.syncForAccount(activeContext()); // the new account's saved theme, applied before this render
    publish();
  }

  // Loads and validates memberships. Clears previous account data before fetching.
  async function load() {
    if (!userId) return;
    const mine = ++runId;
    memberships = []; activeId = null; status = 'loading'; message = ''; busy = false; sessionExpired = false;
    publish();
    const res = await OrvianRepository.listMemberships({ userId: userId });
    if (mine !== runId) return;
    if (res.error) return failFrom(res.error);
    memberships = res.data || [];
    if (memberships.length === 0) { status = 'create'; publish(); return; }

    // Prefer an account whose creation was interrupted, then the saved hint, then the only membership.
    const pending = readPending();
    const pendingHit = pending && memberships.find(function (m) { return m.accountId === pending.id; });
    if (pendingHit) return activate(pendingHit.accountId);
    const saved = getStored(ACTIVE_KEY);
    const pick = memberships.find(function (m) { return m.accountId === saved; }) ||
      (memberships.length === 1 ? memberships[0] : null);
    if (pick) return activate(pick.accountId);

    setStored(ACTIVE_KEY, null);
    status = 'select';
    publish();
  }

  // Called on sign-in for a user ID that differs from the last one.
  function start(user) {
    if (!user || !UUID_RE.test(user.id || '')) {
      userId = null;
      fail('We could not verify your sign-in. Sign in again to continue.', true);
      return;
    }
    userId = user.id;
    load();
  }

  // Called on sign-out or when the auth state is cleared.
  function reset() {
    runId++;
    setStored(ACTIVE_KEY, null); // the previous user's account hint must not survive sign-out
    OrvianTheme.syncForAccount(null); // back to System until a signed-in account applies its own theme
    userId = null; memberships = []; activeId = null; status = 'idle';
    message = ''; createMessage = ''; busy = false; sessionExpired = false; switchError = ''; draftName = DEFAULT_NAME;
    publish();
  }

  // Saves pending note edits. Resolves false when a note could not be saved.
  function flushPending() {
    if (!window.OrvianViews) return Promise.resolve(true);
    const jobs = [];
    if (typeof OrvianViews.flushNotes === 'function') jobs.push(Promise.resolve(OrvianViews.flushNotes()).then(function (saved) { return saved !== false; }, function () { return false; }));
    // Journal text is saved too, so switching accounts never drops an unsaved entry.
    if (typeof OrvianViews.flushJournal === 'function') jobs.push(Promise.resolve(OrvianViews.flushJournal()).then(function (saved) { return saved !== false; }, function () { return false; }));
    return Promise.all(jobs).then(function (results) { return results.every(Boolean); });
  }

  // Switches the active account. The current account stays on screen until the server confirms membership
  // of the destination, so a failed switch leaves the user where they were. Pending note edits are saved
  // before and after the membership check; if they cannot be saved, the switch is cancelled.
  async function switchTo(id) {
    if (busy || !userId || !id) return;
    if (status === 'ready' && id === activeId) return;
    const NOTE_FAIL = 'Your latest note changes could not be saved, so the switch was cancelled. Fix the problem, then try again.';
    const mine = ++runId;
    const wasReady = status === 'ready';
    const current = wasReady ? memberships.find(function (m) { return m.accountId === activeId; }) : null;
    busy = true; switchError = ''; renderSwitcher();

    function abort(text) {
      if (mine !== runId) return;
      busy = false;
      switchError = text;
      if (!wasReady) { message = text; return publish(); }
      renderSwitcher();
    }

    // 1. Save pending note edits while the current account is still on screen.
    if (!(await flushPending())) return abort(NOTE_FAIL);
    if (mine !== runId) return;

    // 2. Confirm membership with the server. The requested ID is only a candidate, never proof of access.
    const res = await OrvianRepository.listMemberships({ userId: userId });
    if (mine !== runId) return;
    if (res.error) {
      if (isSessionError(res.error)) return fail('Your session has expired. Sign in again to continue.', true);
      return abort('Could not switch accounts. ' + friendly(res.error) + (current ? ' You are still in ' + current.name + '.' : ''));
    }
    memberships = res.data || [];
    const target = memberships.find(function (m) { return m.accountId === id; });
    if (!target) {
      if (wasReady && !memberships.some(function (m) { return m.accountId === activeId; })) {
        // The account being used was removed: fall back to the chooser.
        busy = false; switchError = ''; activeId = null; setStored(ACTIVE_KEY, null);
        OrvianTheme.syncForAccount(null); // the removed account's theme must not stay on screen
        status = memberships.length ? 'select' : 'create';
        message = 'That account is no longer available to you.';
        return publish();
      }
      return abort('That account is no longer available to you.');
    }

    // 3. Save edits made during the check, then activate. Activation re-renders every account-scoped view.
    if (!(await flushPending())) return abort(NOTE_FAIL);
    if (mine !== runId) return;
    activate(target.accountId);
  }

  // Creates the personal account. Insert has no RETURNING; the owner membership comes from the
  // on_account_created trigger in the same transaction. Membership is then read separately.
  // additional = true when creating from Manage accounts; the first-run duplicate guard applies only to first-run.
  async function doCreate(uid, name, additional) {
    try {
      const client = OrvianSupabase.getClient();
      if (!client) return { error: { message: 'Supabase client library not loaded' } };

      // 1. Duplicate guard: if a membership already exists (earlier attempt or another tab), reuse it.
      const before = await OrvianRepository.listMemberships({ userId: uid });
      if (before.error) return { error: before.error };
      if (!additional && before.data.length) return { reload: true };

      // 2. Reuse the pending ID so a retry cannot create a second account.
      let pending = readPending();
      if (!pending) {
        pending = { id: newId(), userId: uid };
        writePending(pending);
      }

      // 3. Plain insert. created_by must equal auth.uid() (accounts_insert policy).
      const ins = await client.from('accounts').insert({ id: pending.id, name: name, created_by: uid });
      if (ins.error && ins.error.code !== '23505') return { error: ins.error }; // 23505: already created by an earlier attempt

      // 4. Membership is read separately. The account is returned only when the membership exists.
      const after = await OrvianRepository.listMemberships({ userId: uid });
      if (after.error) return { error: after.error, afterInsert: true };
      const hit = after.data.find(function (m) { return m.accountId === pending.id; });
      if (!hit) return { error: { code: 'pending', message: 'Your workspace was created, but its membership is not visible yet. Try again: the same workspace will be recovered, and no second one will be created.' }, afterInsert: true };
      return { accountId: hit.accountId, memberships: after.data };
    } catch (e) {
      return { error: { message: (e && e.message) || 'Unexpected error' } };
    }
  }

  // First run (status create) shows errors in the gate. From Manage accounts (status ready or select) the
  // same guarded creation runs and errors show on that page. A new account becomes active only after
  // pending note edits are saved in the current account.
  function createPersonal(rawName) {
    if (busy || !userId) return;
    const additional = status !== 'create';
    if (additional && status !== 'ready' && status !== 'select') return;
    const name = String(rawName || '').trim();
    draftName = name || DEFAULT_NAME;
    const say = function (text) {
      if (additional) createMessage = text; else message = text;
      publish();
    };
    if (!name) return say('Enter a name for your workspace.');
    if (name.length > NAME_MAX) return say('Use ' + NAME_MAX + ' characters or fewer.');

    const mine = ++runId;
    const uid = userId;
    busy = true; message = ''; createMessage = ''; publish();
    runExclusive(function () { return doCreate(uid, name, additional); }).then(function (result) {
      if (mine !== runId || uid !== userId) return;
      if (result.error) {
        if (isSessionError(result.error)) return fail('Your session has expired. Sign in again to continue.', true);
        busy = false;
        let text;
        if (result.error.code === 'no-lock') text = result.error.message;
        else if (result.afterInsert) {
          text = result.error.code === 'pending' ? result.error.message
            : 'Your workspace may have been created but could not be confirmed. ' + friendly(result.error) +
              ' Retrying will recover that same workspace; it will not create another one.';
        } else text = 'Could not create your workspace. ' + friendly(result.error);
        if (additional) { createMessage = text; return publish(); }
        status = 'create'; message = text;
        return publish();
      }
      if (result.reload) return load();
      memberships = result.memberships || memberships;
      if (!additional) return activate(result.accountId);
      flushPending().then(function (saved) {
        if (mine !== runId || uid !== userId) return;
        if (!saved) {
          busy = false;
          createMessage = 'Your account was created, but your latest note changes could not be saved, so you stayed in your current account. Open Manage accounts to switch.';
          return publish();
        }
        activate(result.accountId);
      });
    });
  }

  function init() {
    if (inited) return;
    inited = true;
    // Account switch buttons (sidebar, drawer and profile menu).
    document.addEventListener('click', function (e) {
      const item = e.target.closest && e.target.closest('[data-switch-account]');
      if (item) switchTo(item.getAttribute('data-switch-account'));
    });
    document.addEventListener('change', function (e) {
      const sel = e.target && e.target.closest && e.target.closest('[data-account-select]');
      if (sel) switchTo(sel.value);
    });
    const view = document.getElementById('view');
    view.addEventListener('click', function (e) {
      const t = e.target;
      if (t.closest('[data-account-retry]')) { load(); return; }
      const pick = t.closest('[data-account-pick]');
      if (pick) { switchTo(pick.getAttribute('data-account-pick')); return; }
      if (t.closest('[data-account-signout]')) OrvianAuth.signOut();
    });
    view.addEventListener('input', function (e) {
      if (e.target.matches && e.target.matches('[data-account-name]')) draftName = e.target.value;
    });
    view.addEventListener('submit', function (e) {
      const form = e.target;
      if (!form.matches || !form.matches('form[data-account-form]')) return;
      e.preventDefault();
      createPersonal(form.elements.namedItem('name').value);
    });
  }

  // Active account and user for data reads. Null unless membership was validated (status ready).
  function activeContext() {
    if (status !== 'ready' || !userId || !activeId) return null;
    return { userId: userId, accountId: activeId };
  }

  return { init: init, start: start, reset: reset, switchTo: switchTo, getGate: gate, getContext: activeContext };
})();
