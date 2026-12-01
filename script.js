// Application entry point. Authentication gates the app shell: signed-out and password-recovery
// visitors see only the auth view. Signed-in users get the router once an account is validated
// (OrvianAccounts drives the account gate).
(function () {
  let routerStarted = false;
  let activeUserId = null;

  function setShell(signedIn) {
    document.body.classList.toggle('auth-mode', !signedIn);
    document.getElementById('authRoot').hidden = signedIn;
  }

  function closeDrawer() {
    const close = document.getElementById('drawerClose');
    if (close) close.click();
  }

  // Identity comes only from the Supabase user and the user's own profile row. Nothing is invented.
  // The picture is a private Storage object, so the avatar uses a short-lived signed URL.
  function loadProfile(user) {
    const email = user.email || '';
    OrvianProfileMenu.setIdentity({ email: email, name: '', avatarUrl: null });
    OrvianRepository.getProfile({ userId: user.id }).then(function (res) {
      if (activeUserId !== user.id) return; // signed out or changed user meanwhile
      const p = (!res.error && res.data) || null;
      const name = (p && p.displayName) || '';
      if (!p || !p.avatarPath) {
        OrvianProfileMenu.setIdentity({ email: email, name: name, avatarUrl: null });
        return;
      }
      OrvianRepository.getAvatarUrl({ userId: user.id }, p.avatarPath).then(function (u) {
        if (activeUserId !== user.id) return;
        OrvianProfileMenu.setIdentity({ email: email, name: name, avatarUrl: u.error ? null : u.data });
      });
    });
  }

  // Saves pending note edits first. If saving fails, the user decides whether to lose them.
  function signOut() {
    closeDrawer();
    OrvianProfileMenu.close();
    const flush = window.OrvianViews && typeof OrvianViews.flushNotes === 'function'
      ? OrvianViews.flushNotes() : true;
    Promise.resolve(flush)
      .catch(function () { return false; })
      .then(function (saved) {
        if (saved === false &&
            !window.confirm('Some note changes could not be saved. Sign out anyway? Those changes will be lost.')) {
          return;
        }
        OrvianAuth.signOut();
      });
  }
  window.OrvianSession = { signOut: signOut };

  function onAuthChange(s) {
    if (s.status === 'loading') { // initial state while the session is restored: not a sign-out
      OrvianAuthView.setStatus(s);
      return;
    }
    if (s.status === 'signed-in') {
      setShell(true);
      const userChanged = s.user.id !== activeUserId;
      if (userChanged) {
        activeUserId = s.user.id;
        OrvianAccounts.start(s.user); // sets the loading gate before the router renders anything
        loadProfile(s.user);
      }
      if (!routerStarted) {
        routerStarted = true;
        OrvianRouter.init();
      } else if (userChanged) {
        window.dispatchEvent(new Event('hashchange')); // re-render the gate for the new user
      }
    } else {
      setShell(false);
      closeDrawer();
      activeUserId = null;
      OrvianProfileMenu.setIdentity(null);
      OrvianProfileMenu.close();
      OrvianAccounts.reset();
      document.getElementById('view').innerHTML = ''; // never keep one user's view on screen
    }
    OrvianAuthView.setStatus(s);
  }

  document.addEventListener('DOMContentLoaded', function () {
    OrvianTheme.init();
    OrvianLayout.init();
    OrvianSupabase.init(); // idempotent: creates the client once, or returns it
    OrvianAuthView.mount(document.getElementById('authRoot'));
    OrvianAccounts.init(); // idempotent: wires account gate and switcher events
    OrvianProfileMenu.init();
    document.querySelectorAll('[data-sign-out]').forEach(function (btn) {
      btn.addEventListener('click', signOut);
    });
    OrvianAuth.subscribe(onAuthChange);
    OrvianAuth.init(); // starts once: subscribes to auth events, then restores the session
  });
})();
