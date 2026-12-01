// Theme handling. The preference is 'system', 'light' or 'dark'. 'system' follows the device setting and
// updates live. The choice is saved on this device; Settings also saves it to the active account.
// A change made by the user dispatches 'orvian-theme-change' so Settings can save it. Server values
// are applied with quiet = true, which does not dispatch the event.
// Account changes: OrvianAccounts calls syncForAccount(ctx) whenever the active account changes (or null on
// sign-out). The account's saved choice is loaded and applied; replies for an older request are ignored.
window.OrvianTheme = (function () {
  const KEY = 'orvian-theme';
  const ACCOUNT_KEY = 'orvian-theme-account';
  const MODES = ['system', 'light', 'dark'];
  const EVENT = 'orvian-theme-change';
  const query = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  let preference = 'system';
  let syncToken = 0; // bumped by each account change and each user choice; stale account replies are dropped

  function readStored() {
    let saved = null;
    try { saved = localStorage.getItem(KEY); } catch (e) { /* storage unavailable */ }
    return MODES.indexOf(saved) !== -1 ? saved : 'system';
  }

  function readAccount() {
    try { return localStorage.getItem(ACCOUNT_KEY); } catch (e) { return null; }
  }

  function writeAccount(id) {
    try { if (id) localStorage.setItem(ACCOUNT_KEY, id); else localStorage.removeItem(ACCOUNT_KEY); } catch (e) { /* not remembered */ }
  }

  function resolve(pref) {
    if (pref === 'system') return query && query.matches ? 'dark' : 'light';
    return pref;
  }

  function current() {
    return document.documentElement.getAttribute('data-theme') || 'light';
  }

  function getPreference() { return preference; }

  function apply(pref) {
    const theme = resolve(pref);
    document.documentElement.setAttribute('data-theme', theme);
    const btn = document.getElementById('themeToggle');
    if (btn) {
      const isDark = theme === 'dark';
      btn.textContent = isDark ? '\u2600' : '\u263E';
      btn.setAttribute('aria-label', isDark ? 'Switch to light theme' : 'Switch to dark theme');
    }
  }

  function setPreference(pref, quiet) {
    if (MODES.indexOf(pref) === -1) return;
    if (!quiet) syncToken++; // a user's own choice wins over an account load still in flight
    preference = pref;
    try { localStorage.setItem(KEY, pref); } catch (e) { /* storage unavailable */ }
    apply(pref);
    document.dispatchEvent(new CustomEvent('orvian-theme-applied', { detail: pref })); // every applied change, quiet or not
    if (!quiet) document.dispatchEvent(new CustomEvent(EVENT, { detail: pref }));
  }

  // Called with { userId, accountId } when an account becomes active, or null when it is cleared.
  // A different account (or none) starts at System straight away, so the previous account's theme never stays
  // on screen. The same account keeps the device choice until its saved value arrives. A missing saved value means System.
  function syncForAccount(ctx) {
    const my = ++syncToken;
    const id = ctx && ctx.accountId ? ctx.accountId : null;
    if (!id || readAccount() !== id) setPreference('system', true);
    writeAccount(id);
    if (!id || !window.OrvianRepository) return;
    OrvianRepository.getThemePreference(ctx).then(function (res) {
      if (my !== syncToken) return; // another account change or a user choice happened meanwhile
      if (res.error) return;        // keep the current applied theme; Settings shows the error
      setPreference(res.data && res.data.theme ? res.data.theme : 'system', true);
    });
  }

  // Top bar button: flips between light and dark (an explicit choice).
  function toggle() {
    setPreference(current() === 'dark' ? 'light' : 'dark');
  }

  function init() {
    preference = readStored();
    apply(preference);
    const btn = document.getElementById('themeToggle');
    if (btn) btn.addEventListener('click', toggle);
    const onSystemChange = function () { if (preference === 'system') apply('system'); };
    if (query) {
      if (query.addEventListener) query.addEventListener('change', onSystemChange);
      else if (query.addListener) query.addListener(onSystemChange);
    }
  }

  return {
    init: init,
    toggle: toggle,
    current: current,
    getPreference: getPreference,
    setPreference: setPreference,
    syncForAccount: syncForAccount
  };
})();
