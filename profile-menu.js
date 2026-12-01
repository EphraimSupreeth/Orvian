// Top-right account menu. Shows the signed-in user's real details (Supabase auth email, the own
// profile row's display name and the profile picture's signed URL), the active account, and every
// account the user can access. Switching goes through OrvianAccounts.switchTo, which checks membership on the server.
window.OrvianProfileMenu = (function () {
  const esc = OrvianUI.esc;
  let identity = null; // { email, name, avatarUrl } while signed in; null when signed out
  let open = false;
  let btn = null;
  let panel = null;

  function initial() {
    const label = identity ? (identity.name || identity.email || '') : '';
    return label ? label.charAt(0).toUpperCase() : 'A';
  }

  function avatarMarkup() {
    if (identity && identity.avatarUrl) return '<img src="' + esc(identity.avatarUrl) + '" alt="" />';
    return esc(initial());
  }

  function paintButton() {
    if (btn) btn.innerHTML = identity ? avatarMarkup() : 'A';
  }

  function render() {
    if (!panel) return;
    const g = OrvianAccounts.getGate();
    const current = g.memberships.find(function (m) { return m.accountId === g.activeId; });
    panel.querySelector('[data-menu-head]').innerHTML =
      '<div class="profile-user">' +
        '<span class="profile-avatar" aria-hidden="true">' + avatarMarkup() + '</span>' +
        '<div class="profile-id">' +
          (identity && identity.name ? '<strong>' + esc(identity.name) + '</strong>' : '') +
          (identity && identity.email ? '<span class="muted profile-email">' + esc(identity.email) + '</span>' : '') +
        '</div>' +
      '</div>' +
      (current ? '<p class="profile-account"><span class="muted">Active account</span><strong>' + esc(current.name) + '</strong></p>' : '');

    const accounts = panel.querySelector('[data-menu-accounts]');
    if (g.memberships.length > 1) {
      accounts.innerHTML = '<p class="profile-label">Switch account</p>' + g.memberships.map(function (m) {
        const isCur = m.accountId === g.activeId;
        return '<button type="button" class="profile-item' + (isCur ? ' is-current' : '') + '" data-switch-account="' +
          esc(m.accountId) + '"' + (isCur ? ' aria-current="true"' : '') + (g.busy ? ' aria-disabled="true"' : '') + '>' +
          '<span class="grow">' + esc(m.name) + '</span>' + (isCur ? '<span class="tag">Active</span>' : '') + '</button>';
      }).join('') + (g.switchError ? '<p class="auth-msg is-error" role="alert">' + esc(g.switchError) + '</p>' : '');
    } else {
      accounts.innerHTML = '';
    }
  }

  function show() {
    render();
    panel.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    open = true;
    const first = panel.querySelector('button, a[href]');
    if (first) first.focus({ preventScroll: true });
  }

  function close() {
    if (!open) return;
    open = false;
    panel.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
  }

  function setIdentity(next) {
    identity = next ? { email: next.email || '', name: next.name || '', avatarUrl: next.avatarUrl || null } : null;
    paintButton();
    if (open) render();
  }

  function getIdentity() { return identity; }

  function refresh() {
    if (open) render();
  }

  function init() {
    btn = document.getElementById('avatarBtn');
    panel = document.getElementById('profileMenu');
    if (!btn || !panel) return;
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (open) close(); else show();
    });
    // composedPath is read at dispatch time, so a menu re-render during a click does not count as an outside click.
    document.addEventListener('click', function (e) {
      const path = e.composedPath ? e.composedPath() : [];
      if (open && path.indexOf(panel) === -1 && path.indexOf(btn) === -1) close();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && open) { close(); btn.focus(); }
    });
    panel.addEventListener('click', function (e) {
      if (e.target.closest('[data-menu-signout]')) { close(); window.OrvianSession.signOut(); return; }
      if (e.target.closest('a[href]')) close();
    });
  }

  return { init: init, setIdentity: setIdentity, getIdentity: getIdentity, refresh: refresh, close: close };
})();
