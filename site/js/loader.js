/* ==========================================================================
   KILLJOY loader: "REPETITION". The markup, critical CSS and the scroll itself
   are inline in the page (they paint before any file loads). This file adds the
   honest part: the percentage follows what has really loaded, and the loader
   hands over to js/intro.js when the page is ready.

     ready = DOM parsed (20) + web fonts (30) + the 3D device module (50)
     shown for at least MIN ms so it reads, never longer than CAP ms.
     Any key, click or tap skips it.

   Testing only: ?t=ms freezes the sequence (see js/intro.js).
   ========================================================================== */
(function () {
  "use strict";
  var W = window, D = document, S = W.KJ_SEQ;
  if (!S || !S.on) return;
  var L = D.getElementById("kjLoader"), pct = D.getElementById("kjlPct");
  if (!L) return;
  var CAP = 2400, MIN = 1500, done = false, shown = 0;
  S.taken = true; clearTimeout(S.safe);

  function hand(o) {
    o = o || {}; o.loader = L;
    if (W.KJIntro && W.KJIntro.play) { W.KJIntro.play(o); return; }
    /* no intro module: just get out of the way */
    D.documentElement.classList.remove("kj-seq");
    if (L.parentNode) L.parentNode.removeChild(L);
  }

  if (S.freeze != null) {
    if (S.freeze < CAP) { if (pct) pct.textContent = Math.round(S.freeze / CAP * 100); }
    else { if (pct) pct.textContent = "100"; hand({ freeze: S.freeze - CAP }); }
    return;
  }

  var ready = { dom: true, fonts: false, dev: false };
  try { D.fonts.ready.then(function () { ready.fonts = true; }, function () { ready.fonts = true; }); } catch (e) { ready.fonts = true; }
  if (!D.getElementById("deviceCanvas") || D.documentElement.classList.contains("has-webgl")) ready.dev = true;
  else D.addEventListener("kj:device-ready", function () { ready.dev = true; });

  function finish() {
    if (done) return; done = true;
    if (pct) pct.textContent = "100";
    hand();
  }
  function tick(now) {
    if (done) return;
    var t = now - S.t0, f = (ready.dom ? 20 : 0) + (ready.fonts ? 30 : 0) + (ready.dev ? 50 : 0);
    /* never ahead of the minimum display time, never stalled: creeps to 90 by the cap */
    var goal = Math.max(Math.min(90, t / CAP * 90), Math.min(f, t / MIN * 100));
    /* time based easing: the same speed at 60 Hz and at 120 Hz (ProMotion) */
    var dt = Math.min(100, now - (tick.last || now)); tick.last = now;
    shown += (goal - shown) * (1 - Math.pow(.8, dt / 16.67)); if (goal - shown < .5) shown = goal;
    if (pct) pct.textContent = Math.round(shown);
    if ((f >= 100 && t >= MIN) || t >= CAP) { finish(); return; }
    requestAnimationFrame(tick);
  }
  S.onskip = finish;
  if (S.skipped) { finish(); return; }
  requestAnimationFrame(tick);
  setTimeout(finish, Math.max(0, CAP - (performance.now() - S.t0)) + 60);   /* hard cap, even in a background tab */
})();
