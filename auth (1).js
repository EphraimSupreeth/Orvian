// Authentication views (Phase 1.3.2): sign in, sign up, forgot password, password recovery,
// email confirmation and an unavailable state. Renders only into #authRoot.
window.OrvianAuthView = (function () {
  const esc = OrvianUI.esc;
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const MIN_PW = 8;
  const MAX_PW = 72;

  let root = null;
  let mode = 'loading';   // loading | signin | signup | forgot | recovery | confirm | error
  let msg = null;         // { type: 'error' | 'info', text }
  let busy = false;
  let draft = { email: '', name: '' };
  let pendingEmail = '';
  let last = null;        // last status key, to avoid needless re-renders

  function field(name, label, type, o) {
    const opts = o || {};
    return '<div class="field">' +
      '<label for="auth-' + name + '">' + esc(label) + '</label>' +
      '<input id="auth-' + name + '" name="' + name + '" type="' + type + '"' +
        ' autocomplete="' + esc(opts.autocomplete || 'off') + '"' +
        (opts.required === false ? '' : ' required') +
        (opts.value ? ' value="' + esc(opts.value) + '"' : '') +
        (opts.placeholder ? ' placeholder="' + esc(opts.placeholder) + '"' : '') + ' /></div>';
  }

  function msgHtml() {
    const cls = 'auth-msg ' + (msg && msg.type === 'error' ? 'is-error' : 'is-info');
    return '<p id="auth-msg" class="' + cls + '" role="alert" tabindex="-1"' + (msg ? '' : ' hidden') + '>' +
      esc(msg ? msg.text : '') + '</p>';
  }

  function submitBtn(label, busyLabel) {
    return '<button class="btn btn-block" type="submit" data-idle="' + esc(label) + '" data-busy="' + esc(busyLabel) + '"' +
      (busy ? ' disabled' : '') + '>' + esc(busy ? busyLabel : label) + '</button>';
  }

  function form(kind, fields, label, busyLabel) {
    return '<form class="auth-form" data-form="' + kind + '" novalidate>' + fields + msgHtml() +
      submitBtn(label, busyLabel) + '</form>';
  }

  function goLink(target, text) {
    return '<button class="btn-link" type="button" data-go="' + target + '">' + esc(text) + '</button>';
  }

  function heading(title, text) {
    return '<h2 id="auth-title" tabindex="-1">' + esc(title) + '</h2>' +
      (text ? '<p class="muted">' + esc(text) + '</p>' : '');
  }

  function card(inner) {
    return '<div class="auth-wrap"><section class="auth-card card" aria-labelledby="auth-title">' +
      '<div class="auth-brand"><span class="brand-mark">O</span><span class="brand-name">Orvian</span></div>' +
      inner + '</section></div>';
  }

  function view() {
    if (mode === 'loading') {
      return card('<p class="muted" role="status" aria-live="polite">Loading your workspace\u2026</p>');
    }
    if (mode === 'error') {
      return card(heading('Sign-in unavailable',
        'Orvian could not start its sign-in service. Check your connection, then reload the page.') +
        '<button class="btn btn-block" type="button" data-reload>Reload</button>');
    }
    if (mode === 'confirm') {
      return card(heading('Check your email', '') +
        '<p>We sent a confirmation link to <strong>' + esc(pendingEmail) +
        '</strong>. Open it to activate your account, then sign in.</p>' +
        '<button class="btn btn-block" type="button" data-go="signin">Back to sign in</button>');
    }
    if (mode === 'signup') {
      return card(heading('Create your account', 'Start planning in one place.') +
        form('signup',
          field('name', 'Name (optional)', 'text', { autocomplete: 'name', required: false, value: draft.name, placeholder: 'How should we greet you?' }) +
          field('email', 'Email', 'email', { autocomplete: 'email', value: draft.email, placeholder: 'you@example.com' }) +
          field('password', 'Password', 'password', { autocomplete: 'new-password', placeholder: 'At least 8 characters' }) +
          field('confirm', 'Confirm password', 'password', { autocomplete: 'new-password' }),
          'Create account', 'Creating account\u2026') +
        '<div class="auth-links">' + goLink('signin', 'Already have an account? Sign in') + '</div>');
    }
    if (mode === 'forgot') {
      return card(heading('Reset password', 'Enter your email and we will send a reset link.') +
        form('forgot',
          field('email', 'Email', 'email', { autocomplete: 'email', value: draft.email, placeholder: 'you@example.com' }),
          'Send reset link', 'Sending\u2026') +
        '<div class="auth-links">' + goLink('signin', 'Back to sign in') + '</div>');
    }
    if (mode === 'recovery') {
      return card(heading('Choose a new password', 'Set a new password for your account.') +
        form('recovery',
          field('password', 'New password', 'password', { autocomplete: 'new-password', placeholder: 'At least 8 characters' }) +
          field('confirm', 'Confirm new password', 'password', { autocomplete: 'new-password' }),
          'Update password', 'Updating\u2026') +
        '<div class="auth-links"><button class="btn-link" type="button" data-cancel>Cancel and sign in</button></div>');
    }
    // Default: sign in
    return card(heading('Sign in', 'Welcome back to Orvian.') +
      form('signin',
        field('email', 'Email', 'email', { autocomplete: 'email', value: draft.email, placeholder: 'you@example.com' }) +
        field('password', 'Password', 'password', { autocomplete: 'current-password' }),
        'Sign in', 'Signing in\u2026') +
      '<div class="auth-links">' + goLink('forgot', 'Forgot password?') + goLink('signup', 'Create an account') + '</div>');
  }

  function render() {
    if (!root) return;
    root.innerHTML = view();
    const title = root.querySelector('#auth-title');
    if (title && mode !== 'signin') title.focus();
  }

  function fv(form, name) {
    const el = form.elements.namedItem(name);
    return el ? String(el.value || '') : '';
  }

  function captureDraft() {
    if (!root) return;
    const email = root.querySelector('#auth-email');
    const name = root.querySelector('#auth-name');
    if (email) draft.email = email.value;
    if (name) draft.name = name.value;
  }

  function showMsg(type, text) {
    msg = text ? { type: type, text: text } : null;
    const el = root && root.querySelector('#auth-msg');
    if (!el) return;
    el.className = 'auth-msg ' + (type === 'error' ? 'is-error' : 'is-info');
    el.textContent = text || '';
    el.hidden = !text;
    if (text && type === 'error') el.focus();
  }

  function setBusy(b) {
    busy = b;
    const btn = root && root.querySelector('form button[type="submit"]');
    if (!btn) return;
    btn.disabled = b;
    btn.textContent = b ? btn.getAttribute('data-busy') : btn.getAttribute('data-idle');
  }

  function go(next) {
    captureDraft();
    mode = next;
    msg = null;
    busy = false;
    render();
  }

  function validate(kind, v) {
    if (kind === 'signin' || kind === 'signup' || kind === 'forgot') {
      if (!EMAIL_RE.test(v.email)) return 'Enter a valid email address.';
    }
    if (kind === 'signin') return v.password ? null : 'Enter your password.';
    if (kind === 'signup' || kind === 'recovery') {
      if (v.password.length < MIN_PW) return 'Use at least 8 characters for your password.';
      if (v.password.length > MAX_PW) return 'Use no more than 72 characters for your password.';
      if (v.password !== v.confirm) return 'The passwords do not match.';
    }
    return null;
  }

  async function onSubmit(e) {
    const form = e.target;
    if (!form || !form.matches || !form.matches('form[data-form]')) return;
    e.preventDefault();
    if (busy) return;
    const kind = form.getAttribute('data-form');
    const v = {
      email: fv(form, 'email').trim(),
      name: fv(form, 'name').trim(),
      password: fv(form, 'password'),
      confirm: fv(form, 'confirm')
    };
    draft.email = v.email;
    draft.name = v.name;

    const problem = validate(kind, v);
    if (problem) { showMsg('error', problem); return; }

    setBusy(true);
    let res;
    try {
      if (kind === 'signin') res = await OrvianAuth.signIn(v.email, v.password);
      else if (kind === 'signup') res = await OrvianAuth.signUp(v.email, v.password, v.name);
      else if (kind === 'forgot') res = await OrvianAuth.requestPasswordReset(v.email);
      else res = await OrvianAuth.updatePassword(v.password);
    } catch (err) {
      res = { error: 'Something went wrong. Please try again.' };
    }
    setBusy(false);

    if (res.error) { showMsg('error', res.error); return; }
    if (kind === 'signup' && res.needsConfirmation) {
      pendingEmail = v.email;
      go('confirm');
      return;
    }
    if (kind === 'forgot') {
      showMsg('info', 'If an account exists for that email, a reset link is on its way. Check your inbox.');
    }
    if (kind === 'recovery') showMsg('info', 'Your password has been updated.');
    // Successful sign-in or recovery: the auth listener hides this view.
  }

  function onClick(e) {
    const target = e.target;
    const link = target.closest('[data-go]');
    if (link && root.contains(link)) { go(link.getAttribute('data-go')); return; }
    if (target.closest('[data-reload]')) { location.reload(); return; }
    if (target.closest('[data-cancel]')) { OrvianAuth.signOut(); }
  }

  // Called by script.js on every auth state change.
  function setStatus(s) {
    const key = s.status + '|' + (s.error || '');
    if (key === last) return;
    last = key;
    if (s.status === 'signed-in') { mode = 'loading'; busy = false; msg = null; return; }
    if (s.status === 'loading') mode = 'loading';
    else if (s.status === 'recovery') mode = 'recovery';
    else if (s.status === 'error') mode = 'error';
    else if (mode === 'loading' || mode === 'recovery' || mode === 'error') mode = 'signin';
    msg = s.error ? { type: 'error', text: s.error } : null;
    busy = false;
    render();
  }

  function mount(el) {
    root = el;
    root.addEventListener('click', onClick);
    root.addEventListener('submit', onSubmit);
    render();
  }

  return { mount: mount, setStatus: setStatus };
})();
