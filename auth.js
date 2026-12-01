// Authentication (Phase 1.3.2). Wraps Supabase Auth for sign-in, sign-up, sign-out,
// session restore, password reset and password recovery. Only the publishable key is used.
// Profile rows are created by the database trigger handle_new_user(); this module never inserts them.
window.OrvianAuth = (function () {
  // Read at load time, before the Supabase client processes and clears the URL hash.
  const URL_TEXT = (location.hash || '') + ' ' + (location.search || '');
  const URL_IS_RECOVERY = /type=recovery/.test(URL_TEXT);
  const URL_LINK_ERROR = /error_code=otp_expired|error_code=access_denied/.test(URL_TEXT);

  const listeners = [];
  let client = null;
  let started = false;
  let state = { status: 'loading', user: null, error: null };

  function emit(next) {
    state = next;
    listeners.slice().forEach(function (fn) {
      try { fn(state); } catch (e) { console.error('Auth listener failed', e); }
    });
  }

  function signedOut(error) { return { status: 'signed-out', user: null, error: error || null }; }
  function unavailable() { return { error: 'Sign-in is unavailable right now. Please reload the page.' }; }
  function redirectUrl() { return location.origin + location.pathname; }

  // Maps Supabase errors to short, safe messages. Raw server text is never shown.
  function friendly(err) {
    const m = String((err && err.message) || '').toLowerCase();
    if ((err && err.status === 429) || m.indexOf('rate limit') !== -1 || m.indexOf('too many') !== -1) {
      return 'Too many attempts. Wait a moment and try again.';
    }
    if (m.indexOf('invalid login credentials') !== -1) return 'Email or password is incorrect.';
    if (m.indexOf('email not confirmed') !== -1) return 'Confirm your email first. Check your inbox for the confirmation link.';
    if (m.indexOf('already registered') !== -1 || m.indexOf('already been registered') !== -1) {
      return 'An account with this email already exists. Try signing in instead.';
    }
    if (m.indexOf('password should be at least') !== -1) return 'Your password is too short. Use at least 8 characters.';
    if (m.indexOf('different from the old password') !== -1 || m.indexOf('same password') !== -1) {
      return 'Choose a password you have not used before.';
    }
    if (m.indexOf('failed to fetch') !== -1 || m.indexOf('network') !== -1) {
      return 'Network problem. Check your connection and try again.';
    }
    if (m.indexOf('invalid email') !== -1 || m.indexOf('unable to validate email') !== -1) {
      return 'Enter a valid email address.';
    }
    return 'Something went wrong. Please try again.';
  }

  // Auth events arrive from the Supabase client.
  function onEvent(event, session) {
    if (event === 'PASSWORD_RECOVERY') {
      emit({ status: 'recovery', user: session ? session.user : null, error: null });
      return;
    }
    if (event === 'SIGNED_OUT') { emit(signedOut(null)); return; }
    if (!session || !session.user) {
      if (state.status !== 'recovery') emit(signedOut(null));
      return;
    }
    // Stay in recovery until the new password is saved. Only USER_UPDATED ends it.
    if (state.status === 'recovery' && event !== 'USER_UPDATED') return;
    emit({ status: 'signed-in', user: session.user, error: null });
  }

  // Subscribes first, then restores the session. Runs once; later calls return the state.
  function init() {
    if (started) return state;
    started = true;
    client = OrvianSupabase.getClient();
    if (!client) {
      emit({ status: 'error', user: null, error: 'Sign-in is unavailable because the Supabase client did not load.' });
      return state;
    }
    client.auth.onAuthStateChange(onEvent);
    client.auth.getSession().then(function (res) {
      if (state.status !== 'loading') return; // an auth event has already decided the state
      const session = res && res.data ? res.data.session : null;
      if (session && session.user) {
        emit(URL_IS_RECOVERY
          ? { status: 'recovery', user: session.user, error: null }
          : { status: 'signed-in', user: session.user, error: null });
      } else {
        emit(signedOut(URL_LINK_ERROR ? 'This link has expired or was already used. Request a new one.' : null));
      }
    }).catch(function () {
      if (state.status === 'loading') emit(signedOut('We could not restore your session. Please sign in again.'));
    });
    return state;
  }

  // Calls fn immediately with the current state, then on every change.
  function subscribe(fn) {
    listeners.push(fn);
    try { fn(state); } catch (e) { console.error('Auth listener failed', e); }
    return function () {
      const i = listeners.indexOf(fn);
      if (i !== -1) listeners.splice(i, 1);
    };
  }

  function getState() { return state; }

  // Resolves { error, needsConfirmation }. A missing session means email confirmation is required.
  async function signUp(email, password, name) {
    const c = OrvianSupabase.getClient();
    if (!c) return unavailable();
    try {
      const res = await c.auth.signUp({
        email: email,
        password: password,
        options: { data: name ? { name: name } : {}, emailRedirectTo: redirectUrl() }
      });
      if (res.error) return { error: friendly(res.error), needsConfirmation: false };
      return { error: null, needsConfirmation: !(res.data && res.data.session) };
    } catch (e) {
      return { error: friendly(e), needsConfirmation: false };
    }
  }

  async function signIn(email, password) {
    const c = OrvianSupabase.getClient();
    if (!c) return unavailable();
    try {
      const res = await c.auth.signInWithPassword({ email: email, password: password });
      return { error: res.error ? friendly(res.error) : null };
    } catch (e) {
      return { error: friendly(e) };
    }
  }

  // Always clears local state, even if the server call fails.
  async function signOut() {
    const c = OrvianSupabase.getClient();
    if (c) {
      try {
        const res = await c.auth.signOut();
        if (res.error) await c.auth.signOut({ scope: 'local' });
      } catch (e) {
        try { await c.auth.signOut({ scope: 'local' }); } catch (e2) { /* local state is cleared below */ }
      }
    }
    emit(signedOut(null));
    return { error: null };
  }

  // Same response for known and unknown emails, so accounts cannot be probed.
  async function requestPasswordReset(email) {
    const c = OrvianSupabase.getClient();
    if (!c) return unavailable();
    try {
      const res = await c.auth.resetPasswordForEmail(email, { redirectTo: redirectUrl() });
      return { error: res.error ? friendly(res.error) : null };
    } catch (e) {
      return { error: friendly(e) };
    }
  }

  async function updatePassword(password) {
    const c = OrvianSupabase.getClient();
    if (!c) return unavailable();
    try {
      const res = await c.auth.updateUser({ password: password });
      if (res.error) return { error: friendly(res.error) };
      const user = res.data && res.data.user;
      if (!user) return { error: 'Your reset link is no longer valid. Request a new one.' };
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* not critical */ }
      emit({ status: 'signed-in', user: user, error: null });
      return { error: null };
    } catch (e) {
      return { error: friendly(e) };
    }
  }

  return {
    init: init,
    subscribe: subscribe,
    getState: getState,
    signUp: signUp,
    signIn: signIn,
    signOut: signOut,
    requestPasswordReset: requestPasswordReset,
    updatePassword: updatePassword
  };
})();
