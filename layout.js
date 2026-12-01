// Layout behaviour: collapsible desktop sidebar and mobile "All sections" drawer.
// Sidebar state is saved locally. Reduced motion is handled in CSS.
window.OrvianLayout = (function () {
  const KEY = 'orvian-sidebar';

  function setCollapsed(collapsed) {
    const app = document.querySelector('.app');
    const btn = document.getElementById('sidebarToggle');
    app.classList.toggle('is-collapsed', collapsed);
    if (btn) {
      btn.setAttribute('aria-expanded', String(!collapsed));
      btn.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    }
    try { localStorage.setItem(KEY, collapsed ? 'collapsed' : 'expanded'); } catch (e) { /* storage unavailable */ }
  }

  function setDrawer(open) {
    const drawer = document.getElementById('navDrawer');
    const more = document.getElementById('moreBtn');
    if (!drawer || !more) return;
    drawer.classList.toggle('is-open', open);
    more.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('drawer-open', open);
    if (open) {
      const closeBtn = document.getElementById('drawerClose');
      if (closeBtn) closeBtn.focus();
    }
  }

  function init() {
    let saved = null;
    try { saved = localStorage.getItem(KEY); } catch (e) { /* storage unavailable */ }
    setCollapsed(saved === 'collapsed');

    const toggle = document.getElementById('sidebarToggle');
    if (toggle) {
      toggle.addEventListener('click', function () {
        setCollapsed(!document.querySelector('.app').classList.contains('is-collapsed'));
      });
    }

    const more = document.getElementById('moreBtn');
    const drawer = document.getElementById('navDrawer');
    const close = document.getElementById('drawerClose');
    if (more) more.addEventListener('click', function () {
      setDrawer(!drawer.classList.contains('is-open'));
    });
    if (close) close.addEventListener('click', function () { setDrawer(false); });
    if (drawer) drawer.addEventListener('click', function (e) {
      if (e.target === drawer || e.target.closest('a')) setDrawer(false); // backdrop tap or nav link
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') setDrawer(false);
    });
    window.addEventListener('hashchange', function () { setDrawer(false); });
  }

  return { init: init };
})();
