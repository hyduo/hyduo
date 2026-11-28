/* Hyduo — the painting stages' motion lifecycle (hero, tiers band): masked H1 + one sweep line on ready, a sweep on every funding
 * print, pointer + scroll parallax on the layers (transform only, rAF only while a stage is on screen and something moved), CSS loops
 * paused off-screen (core.js .loop), phones get the light version (no crest layer motion, no pointer), reduced motion = everything static. */
(() => {
  'use strict';
  const { $$, RM } = PX;
  const stages = $$('[data-stage]');
  // the layer loops pause off-screen by themselves (.loop); the one-shot sweep pauses with its stage (.is-away), never mid-flight on screen
  stages.forEach((s) => s.querySelectorAll('.lyr > i').forEach((i) => i.classList.add('loop')));
  if (!RM && 'IntersectionObserver' in window) stages.forEach((s) => s.classList.add('is-away'));
  PX.whenBooted.then(() => requestAnimationFrame(() => requestAnimationFrame(() => stages.forEach((s) => s.classList.add('is-ready')))));
  // a sweep line crosses the hero each time the hour settles (funding is paid at the top of every hour)
  let lastLeft = PX.toFunding();
  setInterval(() => {
    const left = PX.toFunding(); if (left > lastLeft && !RM) stages.forEach((s) => { const sw = s.querySelector('.sweep'); if (!sw) return; s.classList.remove('is-ready'); void sw.offsetWidth; s.classList.add('is-ready'); });
    lastLeft = left;
  }, 1000);
  if (RM || !('IntersectionObserver' in window)) return;
  const phone = () => innerWidth < 768;
  const live = new Set();
  const io = new IntersectionObserver((es) => es.forEach((x) => { if (x.isIntersecting) live.add(x.target); else live.delete(x.target); x.target.classList.toggle('is-away', !x.isIntersecting); kick(); }), { rootMargin: '64px 0px' });
  stages.forEach((s) => io.observe(s));
  let px = 0, py = 0, q = 0;
  const last = new Map();
  function frame() {
    q = 0;
    if (document.documentElement.classList.contains('ovl')) return;
    for (const s of live) {
      const r = s.getBoundingClientRect(), vh = innerHeight || 1;
      const prog = Math.max(-1, Math.min(1, (r.top + r.height / 2 - vh / 2) / vh));
      s.querySelectorAll('.lyr[data-depth]').forEach((l) => {
        const d = +l.dataset.depth || 0, crest = l.classList.contains('lyr--crest');
        if (phone() && crest) return;
        const x = phone() ? 0 : px * d * 48, y = prog * d * -96 + (phone() ? 0 : py * d * 24);
        const t = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
        if (last.get(l) !== t) { last.set(l, t); l.style.transform = t; }
      });
    }
  }
  const kick = () => { if (!q && live.size) q = requestAnimationFrame(frame); };
  addEventListener('scroll', kick, { passive: true });
  addEventListener('resize', kick, { passive: true });
  addEventListener('pointermove', (e) => { if (e.pointerType !== 'mouse' || phone()) return; px = e.clientX / innerWidth - 0.5; py = e.clientY / innerHeight - 0.5; kick(); }, { passive: true });
  kick();
})();
