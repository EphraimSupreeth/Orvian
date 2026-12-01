// Account gate views (Phase 1.3.3): loading, personal workspace creation, account choice and
// recoverable errors. Shown in place of workspace content until OrvianAccounts validates an account.
// Never shows demo data. Busy controls use aria-disabled and readonly (not disabled) so keyboard focus
// is not lost while a request runs; the account logic ignores repeated actions while busy.
window.OrvianViews = window.OrvianViews || {};

window.OrvianViews.onboarding = function (gate) {
  const g = gate || { status: 'loading' };
  const esc = OrvianUI.esc;
  const status = g.status || 'loading';
  const busy = !!g.busy;
  const btnBusy = busy ? ' aria-disabled="true"' : '';
  const inputBusy = busy ? ' readonly aria-disabled="true"' : '';
  const err = g.message ? '<p class="auth-msg is-error" role="alert">' + esc(g.message) + '</p>' : '';
  const signOut = '<button id="account-signout" class="btn btn-ghost btn-block" type="button" data-account-signout>Sign out</button>';

  function shell(tag, title, body) {
    return '<section class="placeholder card onboard" aria-labelledby="onboard-title">' +
      '<span class="tag">' + esc(tag) + '</span>' +
      '<h2 id="onboard-title">' + esc(title) + '</h2>' +
      '<div class="onboard-body">' + body + '</div></section>';
  }

  function roleLabel(role) { return role === 'owner' ? 'Owner' : role === 'admin' ? 'Admin' : 'Member'; }

  if (status === 'create') {
    const working = busy
      ? '<p class="muted" role="status" aria-live="polite">Creating your workspace. This can take a moment.</p>'
      : '';
    return shell('Account required', 'Set up your workspace',
      '<p class="muted">Create your personal workspace to start planning. You can add more accounts later.</p>' +
      '<form class="onboard-form" data-account-form novalidate>' +
        '<div class="field"><label for="account-name">Workspace name</label>' +
        '<input id="account-name" name="name" type="text" data-account-name maxlength="120" autocomplete="off"' +
        inputBusy + ' value="' + esc(g.draftName || 'My Space') + '" /></div>' +
        err + working +
        '<button id="account-submit" class="btn btn-block" type="submit"' + btnBusy + '>' +
          (busy ? 'Creating your workspace\u2026' : 'Create workspace') + '</button>' +
      '</form>' + signOut);
  }

  if (status === 'select') {
    const list = (g.memberships || []).map(function (m) {
      return '<button id="account-pick-' + esc(m.accountId) + '" class="account-option" type="button"' +
        ' data-account-pick="' + esc(m.accountId) + '"' + btnBusy + '>' +
        '<span class="grow"><strong class="block">' + esc(m.name) + '</strong>' +
        '<span class="muted">' + esc(roleLabel(m.role)) + '</span></span></button>';
    }).join('');
    return shell('Choose an account', 'Open a workspace',
      '<p class="muted">Select the account you want to work in.</p>' + err +
      '<div class="account-list">' + list + '</div>' + signOut);
  }

  if (status === 'error') {
    const action = g.sessionExpired
      ? '<button id="account-signout" class="btn btn-block" type="button" data-account-signout>Sign in again</button>'
      : '<button id="account-retry" class="btn btn-block" type="button" data-account-retry>Try again</button>' + signOut;
    return shell('Unavailable', 'We could not open your workspace',
      err || '<p class="auth-msg is-error" role="alert">Something went wrong. Please try again.</p>') + action;
  }

  // loading, idle and any unknown state
  return shell('Workspace', 'Loading your workspace\u2026',
    '<p class="muted" role="status" aria-live="polite">Checking your accounts.</p>');
};
