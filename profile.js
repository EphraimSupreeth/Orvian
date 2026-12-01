// Profile page and Manage Accounts page (Phase 1.5.1).
// Profile data comes from the signed-in user's own profiles row through OrvianRepository. Email comes
// from the Supabase session via OrvianProfileMenu, which also holds the picture's signed URL.
// Accounts come from OrvianAccounts, which only lists memberships confirmed by the server, and account
// creation reuses OrvianAccounts' guarded creation flow.
window.OrvianViews = window.OrvianViews || {};

(function () {
  const esc = OrvianUI.esc;
  const ROLE = { owner: 'Owner', admin: 'Admin', member: 'Member' };
  const AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

  let gen = 0;                  // bumped on every mount; late responses from older mounts are ignored
  let profile = null;           // { displayName, createdAt } from the profiles row
  let profileState = 'loading'; // loading | ready | error
  let bound = false;
  let pendingFile = null;       // chosen picture that is not uploaded yet
  let pendingUrl = '';          // object URL used to preview pendingFile
  let avatarBusy = false;       // upload or removal in progress

  function root() { return document.getElementById('view'); }
  function find(sel) { const v = root(); return v ? v.querySelector(sel) : null; }
  function identity() { return OrvianProfileMenu.getIdentity() || { email: '', name: '', avatarUrl: null }; }
  function pushIdentity(patch) {
    const id = identity();
    OrvianProfileMenu.setIdentity(Object.assign({ email: id.email, name: id.name, avatarUrl: id.avatarUrl }, patch));
  }
  function nameNow() { return (profile && profile.displayName) || identity().name || ''; }
  function dateText(iso) {
    return iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }) : '';
  }
  function initial(name, email) {
    const s = name || email || '';
    return s ? s.charAt(0).toUpperCase() : 'A';
  }
  function avatarInner(src, name, email) {
    return src ? '<img src="' + esc(src) + '" alt="" />' : esc(initial(name, email));
  }
  function activeAccount() {
    const g = OrvianAccounts.getGate();
    return g.memberships.find(function (m) { return m.accountId === g.activeId; }) || null;
  }
  function sinceText() {
    if (profileState === 'error') return 'Could not load profile details.';
    if (profileState === 'loading') return 'Loading member since\u2026';
    return profile && profile.createdAt ? 'Member since ' + dateText(profile.createdAt) : '';
  }
  function row(label, value) {
    return '<div class="profile-row"><dt class="muted">' + esc(label) + '</dt><dd>' + esc(value) + '</dd></div>';
  }
  // Friendly text only. Raw database and storage messages are never shown to the user.
  function friendly(err, action) {
    const code = String((err && err.code) || '');
    if (code === 'validation' || code === 'missing' || code === 'context') return err.message;
    const text = String((err && err.message) || '').toLowerCase();
    if (text.indexOf('failed to fetch') !== -1 || text.indexOf('network') !== -1) {
      return action + ' Check your connection and try again.';
    }
    return action + ' Please try again.';
  }

  function setStatus(text, isError) {
    const el = find('[data-profile-status]');
    if (!el) return;
    el.className = 'note-status' + (isError ? ' is-error' : '');
    el.textContent = text;
  }
  function setAvatarStatus(text, isError) {
    const el = find('[data-avatar-status]');
    if (!el) return;
    el.className = 'note-status' + (isError ? ' is-error' : '');
    el.textContent = text;
  }

  // Updates only the changing parts, so the form keeps the user's typing.
  function paintProfile() {
    const name = nameNow();
    const id = identity();
    const h = find('[data-profile-name]');
    if (h) h.textContent = name || 'No name set';
    const since = find('[data-profile-since]');
    if (since) since.textContent = sinceText();
    const av = find('[data-profile-avatar]');
    if (av) av.innerHTML = avatarInner(id.avatarUrl, name, id.email);
    const input = find('input[name="displayName"]');
    if (input && !input.dataset.dirty) input.value = name;
  }

  // Picture card: preview of the pending file or the saved picture, with the buttons that apply.
  function paintAvatar() {
    const box = find('[data-avatar-preview]');
    if (!box) return;
    const id = identity();
    const name = nameNow();
    box.innerHTML = avatarInner(pendingUrl || id.avatarUrl, name, id.email);
    const set = function (sel, show) {
      const el = find(sel);
      if (el) { el.hidden = !show; el.disabled = avatarBusy; }
    };
    const choose = find('[data-avatar-choose]');
    if (choose) {
      choose.textContent = id.avatarUrl ? 'Change picture' : 'Choose picture';
      choose.disabled = avatarBusy;
    }
    set('[data-avatar-save]', !!pendingFile);
    set('[data-avatar-cancel]', !!pendingFile);
    set('[data-avatar-remove]', !pendingFile && !!id.avatarUrl);
  }

  function clearPending(repaint) {
    if (pendingUrl) URL.revokeObjectURL(pendingUrl);
    pendingUrl = '';
    pendingFile = null;
    const input = find('[data-avatar-input]');
    if (input) input.value = '';
    if (repaint !== false) paintAvatar();
  }

  function profileMarkup() {
    const id = identity();
    const name = nameNow();
    const acct = activeAccount();
    return '<section class="profile-hero card">' +
      '<span class="profile-avatar profile-avatar-lg" data-profile-avatar aria-hidden="true">' +
        avatarInner(id.avatarUrl, name, id.email) + '</span>' +
      '<div class="profile-id"><h2 data-profile-name>' + esc(name || 'No name set') + '</h2>' +
        (id.email ? '<span class="profile-email muted">' + esc(id.email) + '</span>' : '') +
        '<span class="muted" data-profile-since>' + esc(sinceText()) + '</span></div>' +
    '</section>' +
    '<div class="profile-grid">' +
      '<section class="card" aria-labelledby="profile-info-title"><h2 id="profile-info-title">Personal information</h2>' +
        '<dl class="profile-dl">' + row('Name', name || 'Not set') + row('Email address', id.email || 'Not available') +
        row('Active account', acct ? acct.name : 'None selected') + '</dl>' +
        '<p class="muted">Your email comes from your sign-in. Changing it is not supported yet.</p>' +
      '</section>' +
      '<section class="card" aria-labelledby="profile-edit-title"><h2 id="profile-edit-title">Edit profile</h2>' +
        '<form class="auth-form" data-profile-form novalidate>' +
          '<div class="field"><label for="profileName">Name</label>' +
          '<input id="profileName" name="displayName" type="text" maxlength="120" autocomplete="name" value="' + esc(name) + '" /></div>' +
          '<p class="muted">Shown in the avatar menu, the dashboard greeting and across Orvian. Leave it empty to remove it.</p>' +
          '<div><button class="btn" type="submit" data-profile-save>Save changes</button></div>' +
          '<p class="note-status" role="status" aria-live="polite" data-profile-status></p>' +
        '</form>' +
      '</section>' +
      '<section class="card" aria-labelledby="profile-pic-title"><h2 id="profile-pic-title">Profile picture</h2>' +
        '<div class="avatar-editor">' +
          '<span class="profile-avatar profile-avatar-lg" data-avatar-preview aria-hidden="true"></span>' +
          '<div class="avatar-actions">' +
            '<input type="file" accept="image/jpeg,image/png,image/webp" hidden data-avatar-input />' +
            '<button type="button" class="btn btn-ghost" data-avatar-choose>Choose picture</button>' +
            '<button type="button" class="btn" data-avatar-save hidden>Save picture</button>' +
            '<button type="button" class="btn btn-ghost" data-avatar-cancel hidden>Cancel</button>' +
            '<button type="button" class="btn btn-ghost" data-avatar-remove hidden>Remove picture</button>' +
          '</div>' +
        '</div>' +
        '<p class="muted">JPEG, PNG or WebP, up to 2 MB. Your initials are shown when no picture is set.</p>' +
        '<p class="note-status" role="status" aria-live="polite" data-avatar-status></p>' +
      '</section>' +
    '</div>';
  }

  function onInput(e) {
    const t = e.target;
    if (t && t.matches && t.matches('input[name="displayName"]')) t.dataset.dirty = '1';
  }

  function onSubmit(e) {
    const form = e.target;
    if (!form.matches || !form.matches('[data-profile-form]')) return;
    e.preventDefault();
    const ctx = OrvianAccounts.getContext();
    const name = String(form.elements.displayName.value || '').trim();
    if (!ctx) { setStatus('Your session could not be confirmed. Sign in again.', true); return; }
    if (name.length > 120) { setStatus('Use 120 characters or fewer.', true); return; }
    const btn = form.querySelector('[data-profile-save]');
    if (btn) btn.disabled = true;
    setStatus('Saving\u2026');
    OrvianRepository.updateProfile(ctx, { displayName: name }).then(function (res) {
      if (btn) btn.disabled = false;
      if (res.error) { setStatus(friendly(res.error, 'Your profile could not be saved.'), true); return; }
      profile = res.data;
      profileState = 'ready';
      // Menu, avatar and any open profile page pick up the saved name at once.
      pushIdentity({ name: profile.displayName });
      if (find('.profile-hero')) {
        const input = find('input[name="displayName"]');
        if (input) delete input.dataset.dirty;
        paintProfile();
        setStatus('Profile saved.');
      }
    });
  }

  // ---- Profile picture ----
  function onFileChange(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    if (AVATAR_TYPES.indexOf(file.type) === -1) {
      input.value = '';
      setAvatarStatus('Use a JPEG, PNG or WebP image.', true);
      return;
    }
    if (file.size > AVATAR_MAX_BYTES) {
      input.value = '';
      setAvatarStatus('The image must be 2 MB or smaller.', true);
      return;
    }
    clearPending(false);
    pendingFile = file;
    pendingUrl = URL.createObjectURL(file);
    setAvatarStatus('Preview ready. Save the picture to update your profile.');
    paintAvatar();
  }

  function saveAvatar() {
    if (!pendingFile || avatarBusy) return;
    const ctx = OrvianAccounts.getContext();
    if (!ctx) { setAvatarStatus('Your session could not be confirmed. Sign in again.', true); return; }
    const file = pendingFile;
    avatarBusy = true;
    setAvatarStatus('Uploading picture\u2026');
    paintAvatar();
    OrvianRepository.uploadAvatar(ctx, file).then(function (res) {
      if (res.error) {
        avatarBusy = false;
        setAvatarStatus(friendly(res.error, 'Your picture could not be saved.'), true);
        paintAvatar();
        return;
      }
      return OrvianRepository.getAvatarUrl(ctx, res.data.avatarPath).then(function (u) {
        avatarBusy = false;
        clearPending(false);
        pushIdentity({ avatarUrl: u.error ? null : u.data });
        setAvatarStatus(u.error
          ? 'Picture saved, but it could not be displayed yet. Reload the page to try again.'
          : 'Profile picture updated.', !!u.error);
        paintAvatar();
      });
    });
  }

  function removeAvatarAction() {
    const ctx = OrvianAccounts.getContext();
    if (!ctx || avatarBusy) return;
    if (!window.confirm('Remove your profile picture? Your initials will be shown instead.')) return;
    avatarBusy = true;
    clearPending(false);
    setAvatarStatus('Removing picture\u2026');
    paintAvatar();
    OrvianRepository.removeAvatar(ctx).then(function (res) {
      avatarBusy = false;
      if (res.error) {
        setAvatarStatus(friendly(res.error, 'Your picture could not be removed.'), true);
      } else {
        pushIdentity({ avatarUrl: null });
        setAvatarStatus('Profile picture removed.');
      }
      paintAvatar();
    });
  }

  function onClick(e) {
    const t = e.target;
    if (!t.closest) return;
    if (t.closest('[data-avatar-choose]')) {
      const input = find('[data-avatar-input]');
      if (input) input.click();
      return;
    }
    if (t.closest('[data-avatar-save]')) return saveAvatar();
    if (t.closest('[data-avatar-cancel]')) {
      clearPending();
      setAvatarStatus('');
      return;
    }
    if (t.closest('[data-avatar-remove]')) return removeAvatarAction();
  }

  function onChange(e) {
    const t = e.target;
    if (t && t.matches && t.matches('[data-avatar-input]')) onFileChange(t);
  }

  function bind() {
    const v = root();
    if (!v || bound) return;
    bound = true;
    v.addEventListener('input', onInput);
    v.addEventListener('submit', onSubmit);
    v.addEventListener('click', onClick);
    v.addEventListener('change', onChange);
  }

  // Called by the router after the profile HTML is in place. editMode focuses the name field.
  function profileMount(el, editMode) {
    bind();
    const my = ++gen;
    profile = null;
    profileState = 'loading';
    clearPending(false);
    paintProfile();
    paintAvatar();
    const ctx = OrvianAccounts.getContext();
    if (!ctx) return;
    if (editMode && el) {
      const input = el.querySelector('input[name="displayName"]');
      if (input) input.focus({ preventScroll: true });
    }
    OrvianRepository.getProfile(ctx).then(function (res) {
      if (my !== gen || !find('.profile-hero')) return; // view was replaced
      if (res.error) {
        console.error('Profile load failed', res.error);
        profileState = 'error';
      } else {
        profileState = 'ready';
        profile = res.data || { displayName: '', createdAt: null };
      }
      paintProfile();
    });
  }

  // ---- Manage accounts ----
  // Same creation flow as the first-run gate (OrvianAccounts: cross-tab lock, duplicate guard, membership check).
  function createAccountMarkup() {
    const g = OrvianAccounts.getGate();
    const busy = !!g.busy;
    const err = g.createMessage ? '<p class="auth-msg is-error" role="alert">' + esc(g.createMessage) + '</p>' : '';
    return '<section class="card" aria-labelledby="create-account-title"><h2 id="create-account-title">Create account</h2>' +
      '<p class="muted">Creates a new workspace that you own. Once it is created, Orvian switches you into it.</p>' +
      '<form class="onboard-form" data-account-form novalidate>' +
        '<div class="field"><label for="new-account-name">Account name</label>' +
        '<input id="new-account-name" name="name" type="text" data-account-name maxlength="120" autocomplete="off"' +
        (busy ? ' readonly aria-disabled="true"' : '') + ' value="' + esc(g.draftName || 'My Space') + '" /></div>' +
        err +
        '<div><button class="btn" type="submit"' + (busy ? ' aria-disabled="true"' : '') + '>' +
        (busy ? 'Creating account\u2026' : 'Create account') + '</button></div>' +
      '</form></section>';
  }

  function accountsMarkup() {
    const g = OrvianAccounts.getGate();
    const current = activeAccount();
    const rows = g.memberships.map(function (m) {
      const isCur = m.accountId === g.activeId;
      return '<li class="account-row card' + (isCur ? ' is-current' : '') + '">' +
        '<div class="account-row-main"><strong>' + esc(m.name) + '</strong>' +
        '<span class="muted">' + esc(ROLE[m.role] || 'Member') + (m.createdAt ? ' \u00b7 Created ' + esc(dateText(m.createdAt)) : '') + '</span></div>' +
        '<div class="account-row-actions">' + (isCur
          ? '<span class="tag">Active account</span>'
          : '<button type="button" class="btn btn-ghost" data-switch-account="' + esc(m.accountId) + '"' +
            (g.busy ? ' aria-disabled="true"' : '') + '>Switch to this account</button>') +
        '</div></li>';
    }).join('');
    return '<section class="card"><h2>Active account</h2>' +
        (current
          ? '<p><strong>' + esc(current.name) + '</strong></p><p class="muted">Your role: ' + esc(ROLE[current.role] || 'Member') + '</p>'
          : '<p class="muted">No account is active.</p>') +
      '</section>' +
      '<section class="card"><h2>Your accounts</h2>' +
        (g.switchError ? '<p class="auth-msg is-error" role="alert">' + esc(g.switchError) + '</p>' : '') +
        (rows ? '<ul class="account-row-list">' + rows + '</ul>' : '<p class="muted">You have no accounts yet.</p>') +
        '<p class="muted">Only accounts where you are a member are listed. Switching checks your access on the server.</p>' +
      '</section>' +
      createAccountMarkup();
  }

  window.OrvianViews.profile = profileMarkup;
  window.OrvianViews.profileMount = profileMount;
  window.OrvianViews.accounts = accountsMarkup;
})();
