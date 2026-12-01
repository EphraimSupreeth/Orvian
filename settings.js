// Settings view. Reuses the Profile view for name and picture, the account gate for memberships and
// switching (server-checked in OrvianAccounts), and OrvianTheme for appearance. The theme choice is
// applied at once on this device and saved to the active account's own dashboard_preferences row.
window.OrvianViews = window.OrvianViews || {};

(function () {
  const esc = OrvianUI.esc;
  const ROLE = { owner: 'Owner', admin: 'Admin', member: 'Member' };
  const THEMES = [
    { value: 'system', label: 'System', desc: 'Follows your device setting.' },
    { value: 'light', label: 'Light', desc: 'Warm off-white with sage accents.' },
    { value: 'dark', label: 'Dark', desc: 'Forest green, easy on the eyes.' }
  ];
  const SECTIONS = [
    { id: 'settings-profile', label: 'Profile', desc: 'Your name and profile picture. Your email comes from your sign-in.' },
    { id: 'settings-appearance', label: 'Appearance', desc: 'Choose how Orvian looks. Your choice applies at once on this device and is saved to your account.' },
    { id: 'settings-account', label: 'Account', desc: 'Your sign-in details, accounts and session.' },
    { id: 'settings-preferences', label: 'Preferences', desc: 'Dashboard and notification options.' },
    { id: 'settings-privacy', label: 'Privacy & security', desc: 'How your information is protected.' }
  ];

  let themeRun = 0;   // latest theme save; older saves do not overwrite the status
  let bound = false;

  function root() { return document.getElementById('view'); }
  function find(sel) { const v = root(); return v ? v.querySelector(sel) : null; }

  function setThemeStatus(text, isError) {
    const el = find('[data-theme-status]');
    if (!el) return;
    el.className = 'note-status' + (isError ? ' is-error' : '');
    el.textContent = text;
  }

  function row(label, value) {
    return '<div class="profile-row"><dt class="muted">' + esc(label) + '</dt><dd>' + esc(value) + '</dd></div>';
  }

  function section(id, title, desc, body) {
    return '<section class="settings-section" id="' + id + '" tabindex="-1" aria-labelledby="' + id + '-title">' +
      '<header class="settings-section-head"><h2 id="' + id + '-title">' + esc(title) + '</h2>' +
      '<p class="muted">' + esc(desc) + '</p></header>' + body + '</section>';
  }

  // ---- Appearance ----
  function appearanceMarkup() {
    const pref = OrvianTheme.getPreference();
    return '<fieldset class="theme-fieldset"><legend class="settings-sr">Theme</legend>' +
      '<div class="theme-options">' + THEMES.map(function (t) {
        const on = t.value === pref;
        return '<label class="theme-option' + (on ? ' is-selected' : '') + '" for="theme-' + t.value + '">' +
          '<input type="radio" name="themePref" id="theme-' + t.value + '" value="' + t.value + '"' + (on ? ' checked' : '') + ' />' +
          '<span class="theme-swatch theme-swatch-' + t.value + '" aria-hidden="true"></span>' +
          '<strong>' + esc(t.label) + '</strong><span class="muted">' + esc(t.desc) + '</span></label>';
      }).join('') + '</div></fieldset>' +
      '<p class="note-status" role="status" aria-live="polite" data-theme-status></p>';
  }

  // Keeps the radio buttons in step with the applied theme (also when the top bar toggle changes it).
  function syncAppearance() {
    const v = root();
    if (!v) return;
    const pref = OrvianTheme.getPreference();
    v.querySelectorAll('.theme-option').forEach(function (label) {
      const input = label.querySelector('input');
      const on = input.value === pref;
      input.checked = on;
      label.classList.toggle('is-selected', on);
    });
  }

  // ---- Account ----
  function accountMarkup() {
    const g = OrvianAccounts.getGate();
    const id = OrvianProfileMenu.getIdentity() || { email: '' };
    const current = g.memberships.find(function (m) { return m.accountId === g.activeId; });
    const rows = g.memberships.map(function (m) {
      const isCur = m.accountId === g.activeId;
      return '<li class="account-row card' + (isCur ? ' is-current' : '') + '">' +
        '<div class="account-row-main"><strong>' + esc(m.name) + '</strong>' +
        '<span class="muted">' + esc(ROLE[m.role] || 'Member') + '</span></div>' +
        '<div class="account-row-actions">' + (isCur
          ? '<span class="tag">Active account</span>'
          : '<button type="button" class="btn btn-ghost" data-switch-account="' + esc(m.accountId) + '"' +
            (g.busy ? ' aria-disabled="true"' : '') + '>Switch to this account</button>') +
        '</div></li>';
    }).join('');
    return '<div class="settings-stack">' +
      '<section class="card settings-card" aria-labelledby="settings-account-info"><h3 id="settings-account-info">Sign-in and active account</h3>' +
        '<dl class="profile-dl">' + row('Email address', id.email || 'Not available') +
        row('Active account', current ? current.name : 'None selected') +
        row('Your role', current ? (ROLE[current.role] || 'Member') : 'Not applicable') + '</dl>' +
        '<p class="muted">Your email comes from your sign-in and is read-only here.</p>' +
      '</section>' +
      '<section class="card settings-card" aria-labelledby="settings-accounts-list"><h3 id="settings-accounts-list">Your accounts</h3>' +
        (g.switchError ? '<p class="auth-msg is-error" role="alert">' + esc(g.switchError) + '</p>' : '') +
        (rows ? '<ul class="account-row-list">' + rows + '</ul>' : '<p class="muted">You have no accounts yet.</p>') +
        '<p class="muted">Only accounts where you are a member are listed. Switching checks your access on the server.</p>' +
        '<div><a class="btn btn-ghost" href="#/accounts">Manage accounts</a></div>' +
      '</section>' +
      '<section class="card settings-card" aria-labelledby="settings-signout"><h3 id="settings-signout">Sign out</h3>' +
        '<p class="muted">Ends your session on this device. Pending note changes are saved first when possible.</p>' +
        '<div><button type="button" class="btn btn-ghost" data-settings-signout>Sign out</button></div>' +
      '</section>' +
    '</div>';
  }

  // ---- Preferences ----
  function preferencesMarkup() {
    return '<section class="card settings-card"><h3>Dashboard and notifications</h3>' +
      '<p>Theme is the only dashboard preference saved so far. Choose it in Appearance above.</p>' +
      '<ul class="settings-points">' +
        '<li>Dashboard layout options are not available yet.</li>' +
        '<li>Orvian does not send notifications yet, so there are no notification settings.</li>' +
      '</ul></section>';
  }

  // ---- Privacy & security ----
  function privacyMarkup() {
    return '<section class="card settings-card"><h3>How your information is protected</h3>' +
      '<ul class="settings-points">' +
        '<li>Sign-in is handled by Supabase Auth. Passwords and session tokens are never shown or stored in these settings.</li>' +
        '<li>Your workspace data belongs to each account. Database row-level security only lets you read and change rows in accounts where you are a member.</li>' +
        '<li>Switching accounts checks your membership on the server before any data loads.</li>' +
        '<li>Your profile picture is stored privately. It is shown through links that expire after one hour.</li>' +
        '<li>Your theme choice is stored only in your own preferences row for the active account.</li>' +
        '<li>Changing your password, reviewing active sessions and deleting your account are not available here yet.</li>' +
      '</ul></section>';
  }

  function settingsMarkup() {
    return '<div class="settings" data-settings-root>' +
      '<nav class="settings-jump" aria-label="Settings sections">' + SECTIONS.map(function (s) {
        return '<button type="button" class="settings-jump-btn" data-settings-jump="' + s.id + '">' + esc(s.label) + '</button>';
      }).join('') + '</nav>' +
      '<div class="settings-main">' +
        section(SECTIONS[0].id, SECTIONS[0].label, SECTIONS[0].desc, OrvianViews.profile()) +
        section(SECTIONS[1].id, SECTIONS[1].label, SECTIONS[1].desc, appearanceMarkup()) +
        section(SECTIONS[2].id, SECTIONS[2].label, SECTIONS[2].desc, accountMarkup()) +
        section(SECTIONS[3].id, SECTIONS[3].label, SECTIONS[3].desc, preferencesMarkup()) +
        section(SECTIONS[4].id, SECTIONS[4].label, SECTIONS[4].desc, privacyMarkup()) +
      '</div></div>';
  }

  // ---- Events (bound once to the view container, which persists across renders) ----
  function onClick(e) {
    const t = e.target;
    if (!t.closest) return;
    const jump = t.closest('[data-settings-jump]');
    if (jump) {
      const sec = document.getElementById(jump.getAttribute('data-settings-jump'));
      if (sec) { sec.focus({ preventScroll: true }); sec.scrollIntoView({ block: 'start' }); }
      return;
    }
    if (t.closest('[data-settings-signout]') && window.OrvianSession) OrvianSession.signOut();
  }

  function onChange(e) {
    const t = e.target;
    if (t && t.name === 'themePref' && t.checked) OrvianTheme.setPreference(t.value);
  }

  function bind() {
    const v = root();
    if (!v || bound) return;
    bound = true;
    v.addEventListener('click', onClick);
    v.addEventListener('change', onChange);
  }

  // Keeps the radio buttons in step with any applied theme, including the account's saved theme arriving
  // after a switch. No extra request is needed here: OrvianTheme.syncForAccount already loads it.
  document.addEventListener('orvian-theme-applied', syncAppearance);

  // Every user theme change (Settings or the top bar button) lands here: apply to the radios and save to the account.
  document.addEventListener('orvian-theme-change', function (e) {
    syncAppearance();
    const ctx = OrvianAccounts.getContext();
    if (!ctx) return; // not signed in to an active account: the choice stays on this device
    const my = ++themeRun;
    setThemeStatus('Saving\u2026');
    OrvianRepository.saveThemePreference(ctx, e.detail).then(function (res) {
      if (my !== themeRun) return;
      setThemeStatus(res.error
        ? 'Applied on this device, but it could not be saved to your account. Select it again to retry.'
        : 'Saved to your account.', !!res.error);
    });
  });

  // The active account's saved theme is applied by OrvianTheme.syncForAccount before this view renders,
  // so the mount does not read it again (that second read could overwrite a choice made in the meantime).
  function settingsMount(el) {
    bind();
    if (OrvianViews.profileMount) OrvianViews.profileMount(el, false);
    syncAppearance();
    setThemeStatus('');
  }

  window.OrvianViews.settings = settingsMarkup;
  window.OrvianViews.settingsMount = settingsMount;
})();
