/* Hyduo — the three faces are declared in base.css (@font-face, /fonts/*.woff2, swap). This file only starts their download the moment
   it runs (right after the stylesheets, before strings.js) and keeps the page undrawn until they are in, so the first paint is already in
   the real faces: no fallback frame, no re-wrap, CLS 0 — the look the old inline-bytes file gave, without 166 KB in <head>.
   If they take longer than HOLD ms (slow network), the page is drawn in the fallback and the faces swap in when they land. */
(function () {
  var d = document, h = d.documentElement, HOLD = 1500;
  if (!d.fonts || !d.fonts.load) return;
  var done = false, show = function () { if (!done) { done = true; h.classList.remove('fh'); } };
  h.classList.add('fh');
  setTimeout(show, HOLD);
  try {
    Promise.all([d.fonts.load('400 1em "Source Serif 4"'), d.fonts.load('400 1em "Mona Sans"'), d.fonts.load('500 1em "Red Hat Mono"')])
      .then(show, show);
  } catch (e) { show(); }
})();
