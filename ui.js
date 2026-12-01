// Shared UI helpers: escaping and card markup.
window.OrvianUI = (function () {
  function esc(value) {
    return String(value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // body must be trusted HTML built from escaped values.
  function card(opts) {
    const span = opts.span || 6;
    const tag = opts.tag ? '<span class="tag">' + esc(opts.tag) + '</span>' : '';
    return (
      '<section class="card widget span-' + span + '">' +
        '<header class="card-head"><h2>' + esc(opts.title) + '</h2>' + tag + '</header>' +
        '<div class="card-body">' + opts.body + '</div>' +
      '</section>'
    );
  }

  return { esc: esc, card: card };
})();
