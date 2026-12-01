// Views for modules not yet built. Clearly marked as unfinished.
window.OrvianViews = window.OrvianViews || {};

window.OrvianViews.placeholder = function (title, description) {
  const esc = OrvianUI.esc;
  return (
    '<section class="placeholder card">' +
      '<span class="tag tag-warn">Not built yet</span>' +
      '<h2>' + esc(title) + '</h2>' +
      '<p>' + esc(description) + '</p>' +
      '<p class="muted">Planned for a later phase. No working features here yet.</p>' +
    '</section>'
  );
};
