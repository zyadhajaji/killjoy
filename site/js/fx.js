/* ==========================================================================
   KILLJOY motion layer. No dependencies. Everything here is decoration:
   if this file fails to load the page still reads and works.
   One easing and three durations, shared with css/style.css (--ease, --t-1..3).
   Reduced motion: every effect lands on its final state at once.
     1. living background (glow that follows the section in view)
     2. section entry (hairline draw), counters, countdown roll, hero cursor glow
     3. the radial statement (#about)
     4. the "what it locks" strip (#locks)
   ========================================================================== */
(function () {
  "use strict";
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var REDUCED = (function(){try{return localStorage.getItem("kj-motion")==="off"}catch(e){return false}})();
  var T1 = 150, T2 = 300, T3 = 600;
  var GLYPHS = "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789#/<>_";
  var hasIO = "IntersectionObserver" in window;

  function once(el, fn, opts) {
    if (!el) return;
    if (!hasIO) { fn(); return; }
    var io = new IntersectionObserver(function (es) { if (es[es.length - 1].isIntersecting) { io.disconnect(); fn(); } }, opts || { threshold: .25 });
    io.observe(el);
  }

  /* scramble: random glyphs that resolve to the text, left to right */
  function decode(el, text, ms, done) {
    if (REDUCED) { el.textContent = text; if (done) done(); return; }
    var t0 = performance.now(), n = text.length;
    (function step(now) {
      var k = Math.min(1, (now - t0) / ms), fixed = Math.floor(k * n), out = text.slice(0, fixed);
      for (var i = fixed; i < n; i++) { var c = text.charAt(i); out += (c === " " || c === " ") ? c : GLYPHS.charAt(Math.floor(Math.random() * GLYPHS.length)); }
      el.textContent = out;
      if (k < 1) requestAnimationFrame(step); else if (done) done();
    })(t0);
  }

  /* ---------- 1. living background ------------------------------------------------ */
  function initBackground() {
    var bg = $(".bg");
    if (!bg) return;
    // the glow sits behind whichever [data-glow="x% y% strength"] block holds the middle of the screen
    var zones = $$("[data-glow]"), queued = false;
    function place() {
      queued = false;
      var mid = window.innerHeight / 2, best = null;
      for (var i = 0; i < zones.length; i++) { var r = zones[i].getBoundingClientRect(); if (r.top <= mid && r.bottom >= mid) best = zones[i]; }
      var v = (best ? best.getAttribute("data-glow") : "50% 50% 0").split(" ");
      bg.style.setProperty("--gx", v[0]); bg.style.setProperty("--gy", v[1]); bg.style.setProperty("--go", v[2]);
    }
    window.addEventListener("scroll", function () { if (!queued) { queued = true; requestAnimationFrame(place); } }, { passive: true });
    window.addEventListener("resize", place);
    place();
  }

  /* ---------- 2. small things -------------------------------------------------------- */
  function initSections() {
    // the hairline at the top of each section draws across on entry
    $$(".section, .footer").forEach(function (s) {
      if (REDUCED || !hasIO) { s.classList.add("is-in"); return; }
      once(s, function () { s.classList.add("is-in"); }, { threshold: .05 });
    });
  }
  function initCounters() {
    $$("[data-claimed], [data-countup]").forEach(function (el) {
      var to = parseInt(el.textContent, 10);
      if (!to || REDUCED) return;
      el.textContent = "0";
      once(el, function () {
        var t0 = performance.now();
        (function step(now) {
          var k = Math.min(1, (now - t0) / T3), e = 1 - Math.pow(1 - k, 3);
          el.textContent = Math.round(to * e);
          if (k < 1) requestAnimationFrame(step);
        })(t0);
      }, { threshold: .6 });
    });
  }
  function initCountdownRoll() {
    // the digits roll when they change
    if (REDUCED || !("MutationObserver" in window)) return;
    $$("[data-count]").forEach(function (b) {
      new MutationObserver(function () { b.classList.remove("roll"); void b.offsetWidth; b.classList.add("roll"); })
        .observe(b, { childList: true, characterData: true, subtree: true });
    });
  }
  function initCursorGlow() {
    var host = $(".stagewrap");
    if (!host || REDUCED || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    var queued = false, x = 0, y = 0;
    host.addEventListener("pointermove", function (e) {
      var r = host.getBoundingClientRect(); x = e.clientX - r.left; y = e.clientY - r.top;
      if (!queued) { queued = true; requestAnimationFrame(function () { queued = false; host.style.setProperty("--mx", x + "px"); host.style.setProperty("--my", y + "px"); host.classList.add("has-cursor"); }); }
    });
    host.addEventListener("pointerleave", function () { host.classList.remove("has-cursor"); });
  }

  /* ---------- 3. the radial statement ---------------------------------------------------- */
  function initRadial() {
    var host = $(".radial"), svg = $(".radial__spokes"), centre = $(".radial__c");
    if (!host || !svg || !centre) return;
    var items = $$(".radial__items li", host), N = items.length, NS = "http://www.w3.org/2000/svg";
    var wide = window.matchMedia("(min-width: 901px)"), played = false, lines = [], idle = null;
    items.forEach(function (li) { li.setAttribute("data-text", li.textContent); li.tabIndex = 0; });

    // centre statement: split into words once
    var words = [];
    (function split(node) {
      Array.prototype.slice.call(node.childNodes).forEach(function (n) {
        if (n.nodeType === 3) {
          var frag = document.createDocumentFragment();
          n.textContent.split(/(\s+)/).forEach(function (w) {
            if (!w) return;
            if (/^\s+$/.test(w)) { frag.appendChild(document.createTextNode(" ")); return; }
            var s = document.createElement("span"); s.className = "w"; s.textContent = w; s.setAttribute("data-text", w); frag.appendChild(s); words.push(s);
          });
          node.replaceChild(frag, n);
        } else if (n.nodeType === 1) split(n);
      });
    })(centre);

    /* labels on a true ellipse, equal angles, clockwise from 12 o'clock. Each spoke runs from the
       edge of the statement to exactly 12px before its label. */
    function layout() {
      svg.textContent = ""; lines = [];
      if (!wide.matches) { items.forEach(function (li) { li.style.left = li.style.top = ""; }); return; }
      var W = host.clientWidth, H = host.clientHeight, cx = W / 2, cy = H / 2, rx = W * .39, ry = H * .40;
      svg.setAttribute("viewBox", "0 0 " + W + " " + H);
      var cr = centre.getBoundingClientRect(), hr = host.getBoundingClientRect();
      var ix = cr.width / 2 + 24, iy = cr.height / 2 + 24;
      items.forEach(function (li, i) {
        var a = -Math.PI / 2 + i / N * Math.PI * 2, ux = Math.cos(a), uy = Math.sin(a);
        var px = cx + ux * rx, py = cy + uy * ry;
        li.style.left = px + "px"; li.style.top = py + "px";
        var r = li.getBoundingClientRect(), hw = r.width / 2 + 12, hh = r.height / 2 + 12;
        // the ray from the centre to the label: where it leaves the statement, where it meets the label box
        var dx = px - cx, dy = py - cy, len = Math.hypot(dx, dy), vx = dx / len, vy = dy / len;
        var tIn = Math.min(ix / Math.max(1e-6, Math.abs(vx)), iy / Math.max(1e-6, Math.abs(vy)));
        var tOut = len - Math.min(hw / Math.max(1e-6, Math.abs(vx)), hh / Math.max(1e-6, Math.abs(vy)));
        if (tOut < tIn + 8) tOut = tIn + 8;
        var ln = document.createElementNS(NS, "line");
        var o = { el: ln, x1: cx + vx * tIn, y1: cy + vy * tIn, x2: cx + vx * tOut, y2: cy + vy * tOut, li: li };
        ln.setAttribute("x1", o.x1); ln.setAttribute("y1", o.y1);
        ln.setAttribute("x2", played ? o.x2 : o.x1); ln.setAttribute("y2", played ? o.y2 : o.y1);
        svg.appendChild(ln); lines.push(o);
      });
      void hr;
    }

    function drawSpoke(o, done) {
      var t0 = performance.now();
      (function step(now) {
        var k = Math.min(1, (now - t0) / 400), e = 1 - Math.pow(1 - k, 3);
        o.el.setAttribute("x2", o.x1 + (o.x2 - o.x1) * e); o.el.setAttribute("y2", o.y1 + (o.y2 - o.y1) * e);
        if (k < 1) requestAnimationFrame(step); else done();
      })(t0);
    }
    function pulse() {
      if (!lines.length || document.hidden) return;
      var o = lines[Math.floor(Math.random() * lines.length)], dot = document.createElementNS(NS, "circle");
      dot.setAttribute("r", 3); dot.setAttribute("class", "radial__pulse"); svg.appendChild(dot);
      var t0 = performance.now();
      (function step(now) {
        var k = Math.min(1, (now - t0) / T3);                                   // travels in, towards the statement
        dot.setAttribute("cx", o.x2 + (o.x1 - o.x2) * k); dot.setAttribute("cy", o.y2 + (o.y1 - o.y2) * k);
        dot.setAttribute("opacity", Math.sin(k * Math.PI));
        if (k < 1) requestAnimationFrame(step); else if (dot.parentNode) dot.parentNode.removeChild(dot);
      })(t0);
    }

    function finish() { host.classList.add("is-done"); if (!REDUCED && wide.matches && !idle) idle = setInterval(pulse, 3000); }
    function play() {
      if (played) return; played = true;
      host.classList.add("is-live");
      if (REDUCED) {
        words.forEach(function (w) { w.classList.add("on"); });
        items.forEach(function (li) { li.classList.add("on"); });
        layout(); finish(); return;
      }
      played = false; layout(); played = true;
      // 1. the statement types in, word by word; the green words scramble first
      words.forEach(function (w, i) {
        setTimeout(function () {
          w.classList.add("on");
          if (w.closest("em")) decode(w, w.getAttribute("data-text"), 220);
        }, i * 60);
      });
      var after = words.length * 60 + 240;
      // 2. spokes draw clockwise from 12; 3. each label decodes as its spoke lands
      if (wide.matches) {
        lines.forEach(function (o, i) {
          setTimeout(function () {
            drawSpoke(o, function () { o.li.classList.add("on"); decode(o.li, o.li.getAttribute("data-text"), T2); });
          }, after + i * 80);
        });
        setTimeout(finish, after + N * 80 + 400 + T2);
      } else {
        items.forEach(function (li, i) { setTimeout(function () { li.classList.add("on"); decode(li, li.getAttribute("data-text"), T2); }, after + i * 120); });
        setTimeout(finish, after + N * 120 + T2);
      }
    }

    // hover or focus: that spoke goes green, the rest dim
    function focusOn(li) {
      host.classList.toggle("has-focus", !!li);
      items.forEach(function (x) { x.classList.toggle("is-on", x === li); });
      lines.forEach(function (o) { o.el.classList.toggle("is-on", o.li === li); });
    }
    items.forEach(function (li) {
      li.addEventListener("pointerenter", function () { focusOn(li); });
      li.addEventListener("pointerleave", function () { focusOn(null); });
      li.addEventListener("focus", function () { focusOn(li); });
      li.addEventListener("blur", function () { focusOn(null); });
    });

    // mobile: the left rule draws down as you scroll
    var list = $(".radial__items", host), q = false;
    function rule() {
      q = false;
      if (wide.matches || !list) return;
      var r = list.getBoundingClientRect(), p = (window.innerHeight * .75 - r.top) / Math.max(1, r.height);
      list.style.setProperty("--p", Math.max(0, Math.min(1, p)).toFixed(3));
    }
    window.addEventListener("scroll", function () { if (!q) { q = true; requestAnimationFrame(rule); } }, { passive: true });

    var rt;
    window.addEventListener("resize", function () { clearTimeout(rt); rt = setTimeout(function () { layout(); rule(); }, 150); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { if (played) layout(); });
    host.classList.add("is-js");
    layout(); rule();
    if (location.search.indexOf("radial=mid") !== -1) {                      // review hook: freeze part way through
      played = true; host.classList.add("is-live");
      words.forEach(function (w) { w.classList.add("on"); });
      lines.forEach(function (o, i) {
        if (i < 5) { o.el.setAttribute("x2", o.x2); o.el.setAttribute("y2", o.y2); o.li.classList.add("on"); }
        if (i === 5) { o.el.setAttribute("x2", (o.x1 + o.x2) / 2); o.el.setAttribute("y2", (o.y1 + o.y2) / 2); }
        if (i === 4) { o.li.textContent = "K7#QX" + o.li.getAttribute("data-text").slice(5); }
      });
      return;
    }
    once(host, play, { threshold: .3 });
  }

  /* ---------- 4. what it locks -------------------------------------------------------------- */
  function initLocks() {
    var host = $(".locks");
    if (!host) return;
    $$(".app", host).forEach(function (a, i) { a.style.setProperty("--d", i % 10); });
    if (REDUCED) { host.classList.add("is-locked"); return; }
    once(host, function () { host.classList.add("is-scan"); setTimeout(function () { host.classList.add("is-locked"); }, T2); }, { threshold: .4 });
  }

  function init() { initBackground(); initSections(); initCounters(); initCountdownRoll(); initCursorGlow(); initRadial(); initLocks(); }
  // after js/main.js has filled the numbers in
  if (document.readyState === "complete") init(); else window.addEventListener("load", init);
  void T1;
})();
