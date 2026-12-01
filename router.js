// Navigation and routing (hash-based). Sidebar, drawer and mobile nav are built from one config.
window.OrvianRouter = (function () {
  const esc = OrvianUI.esc;
  const icon = OrvianIcons.svg;
  const GROUPS = ['Overview', 'Plan', 'Capture', 'Live well', 'Connect', 'Tools'];

  // mobile: shown in the bottom bar. Others live in the "More" drawer.
  const ROUTE_DEFS = [
    { id: 'dashboard', group: 'Overview', label: 'Dashboard', icon: 'dashboard', mobile: true, mobileLabel: 'Home' },
    { id: 'calendar', group: 'Plan', label: 'Calendar', icon: 'calendar', mobile: true,
      desc: 'Schedule and event views will live here.' },
    { id: 'tasks', group: 'Plan', label: 'Tasks & Projects', short: 'Tasks', icon: 'tasks', mobile: true,
      desc: 'Task lists, projects and progress tracking.' },
    { id: 'goals', group: 'Plan', label: 'Goals', icon: 'goals',
      desc: 'Set goals and track progress toward them.' },
    { id: 'notes', group: 'Capture', label: 'Notes & Knowledge', short: 'Notes', icon: 'notes', mobile: true,
      desc: 'Rich note taking and a personal knowledge base.' },
    { id: 'journal', group: 'Capture', label: 'Journal', icon: 'journal',
      desc: 'Private, dated reflections.' },
    { id: 'vault', group: 'Capture', label: 'Important Vault', short: 'Vault', icon: 'vault',
      desc: 'Private records: documents, emergency details, contacts and home information.' },
    { id: 'files', group: 'Capture', label: 'Files & Documents', short: 'Files', icon: 'files',
      desc: 'Documents and uploads, organised by project.' },
    { id: 'habits', group: 'Live well', label: 'Habits & Routines', short: 'Habits', icon: 'habits',
      desc: 'Daily habit tracking and streaks.' },
    { id: 'health', group: 'Live well', label: 'Health & Wellness', short: 'Health', icon: 'health',
      desc: 'Wellness routines and health notes.' },
    { id: 'finance', group: 'Live well', label: 'Finance', icon: 'finance',
      desc: 'Budgets, spending and savings.' },
    { id: 'travel', group: 'Live well', label: 'Travel', icon: 'travel',
      desc: 'Trips, bookings and packing lists.' },
    { id: 'family', group: 'Connect', label: 'Family & Shared Spaces', short: 'Family', icon: 'family',
      desc: 'Shared spaces and family planning.' },
    { id: 'friends', group: 'Connect', label: 'Friends & Events', short: 'Friends', icon: 'friends',
      desc: 'Social plans and events with friends.' },
    { id: 'assistant', group: 'Tools', label: 'AI Assistant', icon: 'assistant', mobile: true, mobileLabel: 'Assistant',
      desc: 'An assistant for planning and summaries.' },
    { id: 'integrations', group: 'Tools', label: 'Integrations', icon: 'integrations',
      desc: 'Connect external calendars and services.' },
    { id: 'settings', group: 'Tools', label: 'Settings', icon: 'settings',
      desc: 'Account, preferences and app configuration.' },
    // Hidden from the navigation (group null). Reached from the avatar menu.
    { id: 'profile', group: null, label: 'Profile', icon: 'settings', desc: 'Your personal details.' },
    { id: 'profile-edit', group: null, label: 'Edit profile', icon: 'settings', desc: 'Update your name.' },
    { id: 'accounts', group: null, label: 'Manage accounts', icon: 'settings', desc: 'Your accounts and the active account.' }
  ];

  function afterRenderFor(id) {
    if (id === 'dashboard') return function (el) { OrvianViews.dashboardMount(el); };
    if (id === 'notes') return function (el) { OrvianViews.notesMount(el); };
    if (id === 'journal') return function (el) { OrvianViews.journalMount(el); };
    if (id === 'vault') return function (el) { OrvianViews.vaultMount(el); };
    if (id === 'habits') return function (el) { OrvianViews.habitsMount(el); };
    if (id === 'tasks') return function (el) { OrvianViews.tasksMount(el); };
    if (id === 'goals') return function (el) { OrvianViews.goalsMount(el); };
    if (id === 'calendar') return function (el) { OrvianViews.calendarMount(el); };
    if (id === 'files') return function (el) { OrvianViews.filesMount(el); };
    if (id === 'settings') return function (el) { OrvianViews.settingsMount(el); };
    if (id === 'profile' || id === 'profile-edit') {
      return function (el) { OrvianViews.profileMount(el, id === 'profile-edit'); };
    }
    return null;
  }

  function renderFor(r) {
    if (r.id === 'dashboard') return OrvianViews.dashboard;
    if (r.id === 'notes') return function () { return OrvianViews.notes(); };
    if (r.id === 'journal') return OrvianViews.journal;
    if (r.id === 'vault') return OrvianViews.vault;
    if (r.id === 'habits') return function () { return OrvianViews.habits(); };
    if (r.id === 'tasks') return function () { return OrvianViews.tasks(); };
    if (r.id === 'goals') return function () { return OrvianViews.goals(); };
    if (r.id === 'calendar') return function () { return OrvianViews.calendar(); };
    if (r.id === 'files') return OrvianViews.files;
    if (r.id === 'profile' || r.id === 'profile-edit') return OrvianViews.profile;
    if (r.id === 'accounts') return OrvianViews.accounts;
    if (r.id === 'settings') return OrvianViews.settings;
    return function () { return OrvianViews.placeholder(r.label, r.desc); };
  }

  const routes = ROUTE_DEFS.map(function (r) {
    return Object.assign({}, r, {
      short: r.short || r.label,
      // Dashboard loads its live data after its HTML is in place (see dashboardMount).
      afterRender: afterRenderFor(r.id),
      render: renderFor(r)
    });
  });

  // Workspace routes render only when OrvianAccounts has validated an active account.
  // Until then the account gate (loading, create, choose, error) is shown instead.
  let accountReady = false;
  let gate = { status: 'loading' };

  // Called by OrvianAccounts. ready is true only after membership validation succeeded.
  function setAccountState(ready, nextGate) {
    accountReady = !!ready;
    if (nextGate) gate = nextGate;
    render({ keepScroll: true });
  }

  function currentRoute() {
    const id = location.hash.replace(/^#\/?/, '');
    return routes.find(function (r) { return r.id === id; }) || routes[0];
  }

  function linkHtml(r, label) {
    return '<a href="#/' + r.id + '" data-route="' + r.id + '" title="' + esc(r.label) + '">' +
      icon(r.icon) + '<span class="nav-label">' + esc(label || r.short) + '</span></a>';
  }

  function groupsHtml() {
    return GROUPS.map(function (g) {
      const items = routes.filter(function (r) { return r.group === g; });
      return '<div class="nav-group"><p class="nav-group-title">' + esc(g) + '</p>' +
        items.map(function (r) { return linkHtml(r); }).join('') + '</div>';
    }).join('');
  }

  function buildNav() {
    document.querySelector('[data-nav]').innerHTML = groupsHtml();
    document.querySelector('[data-nav-drawer]').innerHTML = groupsHtml();
    document.querySelector('[data-nav-mobile]').innerHTML = routes
      .filter(function (r) { return r.mobile; })
      .map(function (r) { return linkHtml(r, r.mobileLabel || r.short); }).join('');
  }

  function render(opts) {
    const route = currentRoute();
    const view = document.getElementById('view');
    // Remember focus inside the workspace view so it can be restored after a gate update.
    const focusId = document.activeElement && view.contains(document.activeElement) ? document.activeElement.id : '';
    document.getElementById('pageTitle').textContent = route.label;
    document.title = route.label + ' \u00b7 Orvian';
    document.querySelectorAll('[data-route]').forEach(function (a) {
      const active = a.dataset.route === route.id;
      a.classList.toggle('active', active);
      if (active) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    if (OrvianViews.flushNotes) OrvianViews.flushNotes(); // write unsaved note edits before the view is replaced
    if (OrvianViews.flushJournal) OrvianViews.flushJournal(); // save pending journal text before the view is replaced
    view.innerHTML = accountReady ? route.render() : OrvianViews.onboarding(gate);
    if (accountReady && route.afterRender) route.afterRender(view);
    if (focusId) {
      const next = document.getElementById(focusId);
      if (next && view.contains(next) && !next.disabled) next.focus({ preventScroll: true });
    }
    // Gate-only updates keep the scroll position; route changes start at the top.
    if (!(opts && opts.keepScroll)) window.scrollTo(0, 0);
  }

  function init() {
    buildNav();
    render();
    window.addEventListener('hashchange', function () { render(); });
  }

  return { init: init, routes: routes, setAccountState: setAccountState };
})();
