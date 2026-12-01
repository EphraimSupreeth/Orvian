// Supabase client wrapper. Browser-safe: uses only the publishable key.
// The client is created once and shared through getClient().
// Data access is protected by Row Level Security (see supabase/migrations/0001_phase1_2_foundation.sql).
window.OrvianSupabase = (function () {
  const URL = 'https://bgmljtdsrgycufxvwamv.supabase.co';
  const PUBLISHABLE_KEY = 'sb_publishable_0YyUPvnx98hu1sMHvnGmrg_ZZPjieFu';

  let client = null;

  // Creates the client on first call only. Returns null if the CDN library did not load.
  function init() {
    if (client) return client;
    const lib = window.supabase;
    if (!lib || typeof lib.createClient !== 'function') {
      return null; // client library did not load (offline or blocked)
    }
    client = lib.createClient(URL, PUBLISHABLE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    return client;
  }

  function getClient() {
    return client || init();
  }

  // Reachability check: a head-only count on a public table.
  // RLS returns no rows to signed-out users, but the request still proves the
  // URL, key and schema are reachable. Resolves { ok, error }.
  async function checkConnection() {
    const c = getClient();
    if (!c) return { ok: false, error: 'Supabase client library not loaded' };
    const res = await c.from('accounts').select('id', { count: 'exact', head: true });
    return res.error ? { ok: false, error: res.error.message } : { ok: true, error: null };
  }

  init();

  return { url: URL, init: init, getClient: getClient, checkConnection: checkConnection };
})();
