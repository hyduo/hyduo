/* Hyduo — runs in <head> before the body is drawn: marks the sign-in state (html.si / html.so) and the /app view (html[data-v]) so the
   first paint already has the right shape (the sign-in banner shows only to a signed-out visitor on Live gaps / All markets). Logic is
   wallet.js's own (dev wallet on localhost, or the remembered sign-in). */
(function () {
  var h = document.documentElement;
  try {
    var d = String(localStorage.getItem('pp.devWallet') || '').replace(/"/g, '').trim();
    var dev = /^(127\.0\.0\.1|localhost)$/.test(location.hostname) && /^0x[0-9a-fA-F]{40}$/.test(d);
    var inn = false; try { inn = !!JSON.parse(localStorage.getItem('px.in') || '0'); } catch (e) { inn = false; }
    h.classList.add(dev || inn ? 'si' : 'so');
  } catch (e) { h.classList.add('so'); }
  var m = location.pathname.match(/^\/app\/?([a-z]*)/); if (m) h.setAttribute('data-v', m[1] || 'alerts');
})();
