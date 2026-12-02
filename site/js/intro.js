/* ==========================================================================
   KILLJOY intro: "THE SPLIT". No dependencies, Web Animations API only.

   Sequence (continues straight out of js/loader.js):
     loader column collapses to one green line -> the line opens into a black bar
     -> two ink strips unroll from the bar (eyes above, grin below) -> the wide eye
     twitches, the pupil blows, the grin tightens -> one flash -> the bar splits
     and pushes the strips off screen -> the hero is underneath.

   Contract with the rest of the site:
     window.KJIntro.done      Promise. Resolves the moment the bar splits open: that
                              is the cue for the hero entrance (js/main.js adds html.kj-in).
                              Resolved at once when there is no intro (return visit,
                              reduced motion).
     "kj:intro-done"          document event, same moment.
     "kj:intro-end"           document event, overlay removed, page is interactive.
     window.KJIntro.play()    plays it again (used by intro-test.html).
     window.KJIntro.skip()    jumps to the end.

   Art: the face is ORIGINAL and drawn here in code (tapered brush strokes built
   as filled paths, hatch pattern fills, an ink bleed filter). To use commissioned
   art instead, set CONFIG.heroArt to an image path: the top half of the image
   becomes the top strip and the bottom half the bottom strip.

   Testing only: ?motion=1 ignores prefers-reduced-motion, ?replay=1 ignores the
   once per session rule, ?t=ms freezes the whole loader + intro timeline at that
   moment (0 to 2400 is the loader, the intro starts at 2400).
   ========================================================================== */
(function () {
  "use strict";
  var W = window, D = document, H = D.documentElement;
  var S = W.KJ_SEQ || (W.KJ_SEQ = { on: false, freeze: null });
  var INK = "#0b0b0b", PAPER = "#f2f2ee", GREEN = "#33ff66";
  var NS = "kj:intro-";

  var resolveDone, cued = false;
  var api = { state: S.on ? "pending" : "none", play: play, skip: skip };
  api.done = new Promise(function (r) { resolveDone = r; });
  W.KJIntro = api;
  function fire(name) { try { D.dispatchEvent(new CustomEvent(NS + name)); } catch (e) {} }
  function cue() { if (cued) return; cued = true; resolveDone(api.state); fire("done"); }
  if (!S.on) { cue(); }

  /* ------------------------------------------------------------------------
     Brush: a centre line of "x,y,width" points becomes a filled, tapered shape.
     ------------------------------------------------------------------------ */
  var seed = 11;
  function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
  function f(n) { return Math.round(n * 10) / 10; }
  function pts(s) { return s.split(" ").map(function (p) { return p.split(",").map(Number); }); }
  function spline(p, seg) {
    var out = [], n = p.length, i, s, k, t, t2, t3, a, b, c, d, o;
    for (i = 0; i < n - 1; i++) {
      a = p[i ? i - 1 : 0]; b = p[i]; c = p[i + 1]; d = p[i + 2 < n ? i + 2 : n - 1];
      for (s = 0; s < seg; s++) {
        t = s / seg; t2 = t * t; t3 = t2 * t; o = [];
        for (k = 0; k < b.length; k++) o[k] = .5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t2 + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t3);
        out.push(o);
      }
    }
    out.push(p[n - 1]);
    return out;
  }
  function brush(s) {
    var q = spline(pts(s), 4), n = q.length, L = [], R = [], c = "", wmax = 0, i, a, b, dx, dy, l, w;
    for (i = 0; i < n; i++) {
      a = q[i ? i - 1 : 0]; b = q[i < n - 1 ? i + 1 : n - 1];
      dx = b[0] - a[0]; dy = b[1] - a[1]; l = Math.sqrt(dx * dx + dy * dy) || 1;
      w = Math.max(0, q[i][2]) / 2; if (w > wmax) wmax = w;
      L.push(f(q[i][0] - dy / l * w) + " " + f(q[i][1] + dx / l * w));
      R.push(f(q[i][0] + dy / l * w) + " " + f(q[i][1] - dx / l * w));
      c += (i ? "L" : "M") + f(q[i][0]) + " " + f(q[i][1]);
    }
    return { d: "M" + L.join("L") + "L" + R.reverse().join("L") + "Z", c: c, w: wmax * 2 };
  }
  function sheet(id) { return { id: id, tone: "", blk: "", ln: "", mk: "", hat: "", wht: "" }; }
  /* contour stroke: drawn in by the reveal mask */
  function C(sh, s) {
    var b = brush(s);
    sh.ln += '<path d="' + b.d + '"/>';
    sh.mk += '<path pathLength="1" d="' + b.c + '" stroke-width="' + f(b.w + 7) + '"/>';
  }
  /* a row of short tapered ticks between two points */
  function ticks(sh, layer, x0, y0, x1, y1, n, dx, dy, w) {
    for (var i = 0; i < n; i++) {
      var t = (i + rnd() * .7) / n, x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t, k = .65 + rnd() * .7;
      var l = Math.sqrt(dx * dx + dy * dy) || 1, nx = -dy / l * w * .5, ny = dx / l * w * .5;
      sh[layer] += '<path d="M' + f(x - nx) + " " + f(y - ny) + "L" + f(x + dx * k * .55 + nx * .8) + " " + f(y + dy * k * .55 + ny * .8) + "L" + f(x + dx * k) + " " + f(y + dy * k) + "L" + f(x + nx) + " " + f(y + ny) + 'Z"/>';
    }
  }
  function P(sh, layer, d) { sh[layer] += '<path d="' + d + '"/>'; }
  function tone(sh, pat, d) { sh.tone += '<path d="' + d + '" fill="url(#kj' + pat + ')"/>'; }
  function drop(x, y, s, r) {
    return '<g transform="translate(' + x + " " + y + ") rotate(" + r + ") scale(" + s + ')"><path d="M0-17C6-6 10 2 10 8a10 10 0 1 1-20 0C-10 2-6-6 0-17Z" fill="#fff" stroke="' + INK + '" stroke-width="3.2"/><path d="M-4.500 9a5 5 0 0 0 5 5.500" fill="none" stroke="' + INK + '" stroke-width="1.800"/></g>';
  }

  var DEFS = '<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>' +
    '<pattern id="kjH1" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(40)"><rect width="1.9" height="8" fill="' + INK + '"/></pattern>' +
    '<pattern id="kjH2" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(-50)"><rect width="1.6" height="7" fill="' + INK + '"/></pattern>' +
    '<pattern id="kjH3" width="5.500" height="5.500" patternUnits="userSpaceOnUse" patternTransform="rotate(76)"><rect width="1.2" height="5.500" fill="' + INK + '"/></pattern>' +
    '<pattern id="kjH4" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(28)"><circle cx="3" cy="3" r="1.25" fill="' + INK + '"/></pattern>' +
    '<filter id="kjInk" filterUnits="userSpaceOnUse" x="-120" y="-120" width="1240" height="540" color-interpolation-filters="sRGB">' +
      '<feTurbulence type="fractalNoise" baseFrequency=".028" numOctaves="2" seed="7" result="n"/>' +
      '<feDisplacementMap in="SourceGraphic" in2="n" scale="6" xChannelSelector="R" yChannelSelector="G" result="d"/>' +
      '<feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="1" seed="3" result="g"/>' +
      '<feDisplacementMap in="d" in2="g" scale="1.800" xChannelSelector="G" yChannelSelector="R"/>' +
    '</filter>' +
    '</defs></svg>';

  function svg(sh, rot, extra) {
    return '<svg viewBox="0 0 1000 300" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">' +
      '<rect width="1000" height="300" fill="' + PAPER + '"/>' +
      '<mask id="kjM' + sh.id + '" maskUnits="userSpaceOnUse" x="-120" y="-120" width="1240" height="540"><g class="kji-mk" fill="none" stroke="#fff" stroke-dasharray="1 1" stroke-dashoffset="1">' + sh.mk + '</g></mask>' +
      '<g transform="' + rot + '"><g filter="url(#kjInk)">' +
      '<g class="kji-tone">' + sh.tone + '</g>' +
      '<g class="kji-blk" fill="' + INK + '">' + sh.blk + '</g>' +
      '<g class="kji-ln" fill="' + INK + '" mask="url(#kjM' + sh.id + ')">' + sh.ln + '</g>' +
      '<g class="kji-hat" fill="' + INK + '">' + sh.hat + '</g>' +
      '<g class="kji-wht" fill="#fff">' + sh.wht + '</g></g>' + (extra || "") + '</g>' +
      '</svg>';
  }

  /* ------------------------------------------------------------------------
     TOP STRIP: the eyes. Wide manic eye on the viewer's left with a falling
     candlestick chart glowing in it, the other eye clamped into a squint.
     Slicked back hair, a headset on both ears.
     ------------------------------------------------------------------------ */
  function topArt() {
    var s = sheet("T"), ex = "";

    /* hair: slicked back, one solid mass with comb shine, loose strands */
    P(s, "blk", "M-90-90H1090V36C960 52 850 46 760 36C700 29 640 22 560 22C470 22 380 28 300 36C200 46 80 54-90 42Z");
    ticks(s, "wht", 40, 22, 470, 8, 13, 40, -13, 3.4);
    ticks(s, "wht", 620, 8, 980, 22, 11, -40, -13, 3.4);
    ticks(s, "hat", -40, 44, 300, 36, 16, 5, 13, 2.800);
    ticks(s, "hat", 300, 36, 560, 22, 13, 2, 13, 2.800);
    ticks(s, "hat", 560, 22, 760, 36, 10, -2, 13, 2.800);
    ticks(s, "hat", 760, 36, 1040, 40, 14, -5, 13, 2.800);
    C(s, "586,18,7 606,54,5.500 602,90,4 582,120,0");
    C(s, "614,20,6 642,52,4.500 650,86,3 640,108,0");
    C(s, "560,20,5 568,46,3.500 558,70,0");
    tone(s, "H3", "M-90 42C80 54 200 46 300 36C380 28 470 22 560 22C640 22 700 29 760 36C850 46 960 52 1090 36V54C960 70 850 62 760 52C700 45 640 39 560 39C470 39 380 45 300 53C200 63 80 71-90 60Z");

    /* brows: both driven down at the nose, the wide eye's brow flying up at the outside */
    P(s, "blk", "M170 110C210 70 276 50 340 58C400 66 452 92 494 128C498 142 488 154 472 150C440 126 400 106 352 98C296 90 236 100 186 126Z");
    ticks(s, "hat", 178, 106, 300, 58, 10, -8, -10, 3);
    ticks(s, "hat", 304, 56, 484, 118, 11, -3, -12, 3);
    ticks(s, "hat", 230, 108, 440, 124, 8, -8, 6, 2.400);
    P(s, "blk", "M538 152C600 144 700 126 790 110C824 104 852 110 870 124C828 124 796 134 764 146C696 168 614 188 556 206C532 198 526 166 538 152Z");
    ticks(s, "hat", 552, 150, 858, 118, 16, 10, -9, 3);
    ticks(s, "hat", 600, 190, 800, 136, 8, 9, 6, 2.400);

    /* forehead, furrow, temple vein */
    C(s, "442,58,0 502,68,3.400 562,58,0");
    C(s, "454,82,0 506,92,3.200 556,82,0");
    C(s, "504,112,0 513,144,5.500 505,180,4 514,208,0");
    C(s, "532,118,0 524,146,5 531,176,0");
    C(s, "476,216,0 506,224,3.600 540,216,0");
    C(s, "800,46,0 792,66,4 807,86,4.600 797,108,0");
    C(s, "807,86,3 824,94,2.400 834,110,0");
    C(s, "792,66,2.400 777,72,0");
    C(s, "150,60,0 160,84,3.400 150,104,0");

    /* wide eye: lid crease and the bag under it */
    C(s, "214,150,0 262,122,3 330,112,3.400 392,126,0");
    C(s, "222,270,0 290,291,3.800 366,287,3.800 436,259,0");
    tone(s, "H3", "M226 273C290 295 366 291 432 263C422 296 382 316 312 316C270 316 240 300 226 273Z");
    tone(s, "H2", "M330 290C366 290 404 278 432 263C426 290 400 316 350 316Z");
    C(s, "250,296,0 300,308,3 370,304,3 420,286,0");
    tone(s, "H3", "M452 204C470 192 492 198 502 216C498 252 482 282 472 340H440C452 282 458 242 452 204Z");
    tone(s, "H1", "M186 128C236 102 296 92 352 100C400 108 440 128 472 152C440 140 400 122 350 116C300 112 250 122 214 150Z");

    /* squint eye */
    P(s, "wht", "M564 214C604 198 664 188 744 188C774 188 794 192 808 196C774 207 714 213 644 215Z");
    s.wht += '<clipPath id="kjSq"><path d="M564 214C604 198 664 188 744 188C774 188 794 192 808 196C774 207 714 213 644 215Z"/></clipPath><g clip-path="url(#kjSq)"><circle cx="676" cy="200" r="25" fill="' + INK + '"/><circle cx="667" cy="194" r="4" fill="#fff"/></g>';
    C(s, "558,216,3 604,197,10 674,186,14.500 744,186,11.500 798,192,5 820,199,0");
    C(s, "566,217,2 624,216,4 694,212,5 764,205,3.400 806,197,1");
    C(s, "590,240,0 660,232,5 744,222,4.600 808,207,0");
    C(s, "622,260,0 692,252,3.600 772,240,3.200 828,222,0");
    C(s, "820,191,3.800 852,179,2.600 882,167,0");
    C(s, "824,199,3.800 858,199,2.600 892,201,0");
    C(s, "820,207,3.200 848,221,2.200 874,235,0");
    tone(s, "H2", "M556 200C610 186 680 170 742 154C722 172 700 184 680 187C630 191 592 203 562 216Z");
    tone(s, "H3", "M556 196C620 180 700 162 770 144C800 136 840 128 864 126C852 152 838 178 820 196C790 185 740 181 680 185C630 189 592 201 562 214Z");
    tone(s, "H2", "M592 242C660 234 744 224 808 209C800 240 780 262 740 276C690 290 630 280 592 242Z");

    /* nose bridge */
    C(s, "549,218,0 557,252,4.400 553,330,5.500");
    C(s, "470,228,0 462,264,3.200 468,330,4.400");
    tone(s, "H1", "M512 208C530 224 548 222 556 218L560 340H516C522 290 520 244 512 208Z");
    tone(s, "H2", "M528 236C540 240 550 238 556 234L560 340H530Z");

    /* shadow side of the face, headset cups */
    tone(s, "H1", "M852 40L1100 28V360H872C882 268 870 222 854 172C847 132 847 82 852 40Z");
    tone(s, "H2", "M920 30H1100V360H926C946 240 938 130 920 30Z");
    tone(s, "H1", "M-90 46L98 60C86 122 94 202 122 360H-90Z");
    tone(s, "H4", "M98 60C150 66 176 92 170 140C164 190 150 250 160 360H122C94 202 86 122 98 60Z");
    P(s, "blk", "M962 100C1000 94 1100 104 1100 104V380H956C942 280 940 170 962 100Z");
    P(s, "blk", "M-90 108C-20 98 40 104 40 104C60 170 58 270 46 380H-90Z");
    C(s, "30,104,0 52,170,4 50,262,4 40,340,0");
    s.wht += '<path d="' + brush("974,126,0 965,186,4.500 968,256,3.500 975,306,0").d + '"/><path d="' + brush("22,130,0 30,188,4 27,256,3 22,300,0").d + '"/>';

    /* sweat */
    s.wht += drop(148, 168, 1.050, 10) + drop(506, 66, .9, -4) + drop(900, 150, 1.100, 12) + drop(456, 250, .8, 8) + drop(716, 78, .7, -10);

    /* the wide eye, its own group so it can twitch. Local origin = eye centre. */
    var veins = "", lids = "", cd = "", i;
    ["-119,13,0 -97,6,2.600 -80,11,2 -60,2,0", "-113,23,0 -90,32,2.400 -66,28,0", "-97,6,1.600 -86,-6,1.200 -72,-10,0", "123,22,0 101,13,2.600 82,18,0", "114,33,0 95,38,2.200 76,31,0", "101,13,1.600 92,2,1.200 80,-2,0", "-44,64,0 -32,52,2 -37,40,0", "62,-58,0 55,-46,2 62,-36,0", "40,66,0 46,54,1.800 40,46,0"]
      .forEach(function (v) { veins += '<path d="' + brush(v).d + '"/>'; });
    ["-128,15,3 -101,-34,9.500 -40,-69,14 25,-73,14 86,-47,11 119,6,6 131,28,2", "-126,18,2 -85,57,4.400 -14,75,5.400 57,67,4.400 109,39,3.400 131,28,1.500",
      "-128,15,3.500 -146,6,2.500 -160,-6,0", "-124,4,3 -140,-10,2 -150,-24,0"]
      .forEach(function (v) { lids += '<path d="' + brush(v).d + '"/>'; });
    /* falling candles in the pupil: [x, wick top, body top, body bottom, wick bottom] */
    [[-27, -30, -25, -11, -5], [-9, -19, -14, 2, 9], [9, -6, 0, 17, 24], [27, 3, 12, 25, 31]]
      .forEach(function (c) {
        cd += '<rect x="' + (c[0] - 1.200) + '" y="' + c[1] + '" width="2.400" height="' + (c[4] - c[1]) + '"/><rect x="' + (c[0] - 5.500) + '" y="' + c[2] + '" width="11" height="' + (c[3] - c[2]) + '"/>';
      });
    var rays = "";
    for (i = 0; i < 30; i++) {
      var an = i / 30 * Math.PI * 2 + rnd() * .1, r0 = 22 + rnd() * 10;
      rays += "M" + f(Math.cos(an) * r0) + " " + f(Math.sin(an) * r0) + "L" + f(Math.cos(an) * 47) + " " + f(Math.sin(an) * 47);
    }
    ex += '<g transform="translate(318 192)"><g class="kji-eye">' +
      '<g filter="url(#kjInk)"><path d="M-127 16C-109-42-34-75 25-73C79-71 115-22 130 27C97 59 47 77-14 75C-74 73-113 47-127 16Z" fill="#fff"/><g fill="' + INK + '">' + veins + '</g></g>' +
      '<g class="kji-iris" transform="translate(3 -1)">' +
        '<circle r="49" fill="#dcdcd6" stroke="' + INK + '" stroke-width="5"/><path d="' + rays + '" stroke="' + INK + '" stroke-width="1.300" fill="none"/>' +
        '<clipPath id="kjIr"><circle r="42"/></clipPath>' +
        '<g class="kji-pupil"><circle r="44" fill="#000"/>' +
          '<g class="kji-chart" clip-path="url(#kjIr)"><g class="kji-glow" fill="' + GREEN + '">' + cd + '</g></g>' +
          '<circle class="kji-ring" r="42.500" fill="none" stroke="' + GREEN + '" stroke-opacity=".7" stroke-width="1.400"/></g>' +
        '<ellipse cx="-27" cy="-30" rx="10" ry="6" transform="rotate(-38 -27 -30)" fill="#fff"/><circle cx="31" cy="27" r="3" fill="#fff"/>' +
      '</g>' +
      '<g filter="url(#kjInk)" fill="' + INK + '">' + lids + '</g>' +
      '</g></g>';
    return svg(s, "rotate(-3 500 360)", ex);
  }

  /* ------------------------------------------------------------------------
     BOTTOM STRIP: the clenched grin. Teeth are built one by one between the
     lip curves. Stubble, a lopsided corner, the headset mic at the mouth.
     ------------------------------------------------------------------------ */
  function curve(s) {
    var q = spline(pts(s), 14);
    return {
      q: q,
      y: function (x) {
        for (var i = 1; i < q.length; i++) if (q[i][0] >= x) { var a = q[i - 1], b = q[i]; return a[1] + (b[1] - a[1]) * ((x - a[0]) / ((b[0] - a[0]) || 1)); }
        return q[q.length - 1][1];
      }
    };
  }
  function tooth(xa, xb, ya0, ya1, yb0, yb1, up) {
    var r = Math.min(9, (xb - xa) * .3), rt = up ? r * .45 : r, rb = up ? r : r * .45, bulge = up ? 3 : 0, dip = up ? 0 : -2.500;
    return "M" + f(xa) + " " + f(ya0 + rt) + "Q" + f(xa) + " " + f(ya0) + " " + f(xa + rt) + " " + f(ya0) +
      "Q" + f((xa + xb) / 2) + " " + f((ya0 + ya1) / 2 + dip) + " " + f(xb - rt) + " " + f(ya1) + "Q" + f(xb) + " " + f(ya1) + " " + f(xb) + " " + f(ya1 + rt) +
      "L" + f(xb) + " " + f(yb1 - rb) + "Q" + f(xb) + " " + f(yb1) + " " + f(xb - rb) + " " + f(yb1) +
      "Q" + f((xa + xb) / 2) + " " + f((yb0 + yb1) / 2 + bulge) + " " + f(xa + rb) + " " + f(yb0) + "Q" + f(xa) + " " + f(yb0) + " " + f(xa) + " " + f(yb0 - rb) + "Z";
  }
  function botArt() {
    var s = sheet("B"), ex = "", i;
    var top = curve("150,96 300,92 505,100 700,86 866,56"), bot = curve("150,96 196,172 320,242 520,266 690,248 808,172 866,56");
    var open = "M" + top.q.map(function (p) { return f(p[0]) + " " + f(p[1]); }).join("L") + "L" + bot.q.slice().reverse().map(function (p) { return f(p[0]) + " " + f(p[1]); }).join("L") + "Z";
    function yc(x) { var a = top.y(x), b = bot.y(x); return a + (b - a) * .46; }
    function gum(x) { return 5 + 11 * (1 - Math.min(1, Math.abs(x - 505) / 350)); }
    var UP = [158, 179, 207, 241, 281, 327, 379, 437, 507, 575, 631, 683, 729, 769, 803, 831, 852];
    var LO = [176, 194, 220, 252, 290, 334, 382, 430, 481, 530, 578, 628, 676, 720, 758, 790, 816, 836];
    var teeth = "", marks = "", g = 1.700, xa, xb;
    for (i = 0; i < UP.length - 1; i++) {
      xa = UP[i] + g; xb = UP[i + 1] - g;
      teeth += '<path d="' + tooth(xa, xb, top.y(xa) + gum(xa), top.y(xb) + gum(xb), yc(xa) - 1.800, yc(xb) - 1.800, true) + '"/>';
      marks += '<path d="' + brush(f(xa + 4) + "," + f(top.y(xa) + gum(xa) + 2) + ",0 " + f(xa + 5.500) + "," + f(top.y(xa) + gum(xa) + 13) + ",1.600 " + f(xa + 4.500) + "," + f(top.y(xa) + gum(xa) + 24) + ",0").d + '"/>';
    }
    for (i = 0; i < LO.length - 1; i++) {
      xa = LO[i] + g; xb = LO[i + 1] - g;
      teeth += '<path d="' + tooth(xa, xb, yc(xa) + 1.800, yc(xb) + 1.800, bot.y(xa) - 7, bot.y(xb) - 7, false) + '"/>';
      marks += '<path d="' + brush(f(xb - 4) + "," + f(bot.y(xb) - 9) + ",0 " + f(xb - 5.500) + "," + f(bot.y(xb) - 20) + ",1.600 " + f(xb - 4.500) + "," + f(bot.y(xb) - 30) + ",0").d + '"/>';
    }

    /* nose */
    P(s, "blk", "M426 4C440-5 470 0 480 14C466 23 440 20 426 4Z");
    P(s, "blk", "M584 4C570-5 540 0 530 14C544 23 570 20 584 4Z");
    C(s, "402,-30,3 411,12,6.500 440,30,5 478,26,3.200 505,37,4.400 532,26,3.200 570,30,5 599,12,6.500 608,-30,3");
    tone(s, "H3", "M440 32C480 30 530 30 570 32C560 58 540 72 505 74C470 72 450 58 440 32Z");
    C(s, "487,46,0 483,64,2.600 489,82,0");
    C(s, "523,46,0 527,64,2.600 521,82,0");

    /* folds round the mouth, corners, lips */
    C(s, "408,-10,4 340,24,7.500 250,40,8.500 176,46,6.500 118,76,4 92,126,0");
    C(s, "602,-10,4 690,13,7.500 790,8,8.500 872,8,5.500 918,36,4 932,86,0");
    C(s, "136,60,0 122,92,7.500 140,128,5 166,156,0");
    C(s, "880,22,0 897,58,7.500 881,96,5 856,126,0");
    C(s, "98,142,0 86,182,4.400 102,224,0");
    C(s, "916,110,0 932,152,4.400 918,196,0");
    C(s, "190,76,0 330,75,3.200 470,82,3.800 505,86,2.600 540,82,3.800 700,68,3.200 846,42,0");
    C(s, "262,262,0 400,290,4.200 520,297,4.800 676,278,4.200 786,220,0");
    tone(s, "H1", "M290 288C400 312 600 314 734 278L780 380H260Z");
    tone(s, "H3", "M190 78C330 77 470 84 505 88C540 84 700 70 846 44L866 56C700 86 620 99 505 100C400 99 280 92 150 96Z");
    tone(s, "H3", "M150 96C170 160 230 230 300 262C260 268 200 250 160 200C140 170 136 130 150 96Z");
    tone(s, "H3", "M866 56C856 150 800 220 720 262C780 262 840 230 872 170C890 130 884 90 866 56Z");

    /* cheeks in shadow */
    tone(s, "H1", "M-90-40H150C120 20 96 60 92 110C90 172 110 240 152 360H-90Z");
    tone(s, "H2", "M-90-40H58C38 100 48 222 80 360H-90Z");
    tone(s, "H1", "M1100-40H902C932 30 942 90 936 150C928 220 902 272 872 360H1100Z");
    tone(s, "H2", "M1100-40H968C990 90 984 220 950 360H1100Z");
    tone(s, "H4", "M150-40C120 20 96 60 92 110C91 150 100 196 118 250C150 220 150 150 180 132C150 100 132 74 150 44C170 20 230 30 250 36C300 30 370 10 408-10V-40Z");
    tone(s, "H4", "M902-40C932 30 942 90 936 150C930 200 916 240 896 286C870 230 880 150 846 110C870 84 886 50 866 16C830 4 760 8 700 12C660 8 620 0 602-10V-40Z");

    /* stubble */
    for (i = 0; i < 70; i++) {
      var sx = 150 + rnd() * 700, sy = 250 + rnd() * 50;
      if (sy < bot.y(Math.max(152, Math.min(864, sx))) + 16) continue;
      s.hat += '<circle cx="' + f(sx) + '" cy="' + f(sy) + '" r="' + f(.9 + rnd() * 1.100) + '"/>';
    }
    for (i = 0; i < 50; i++) {
      var ux = 300 + rnd() * 420, uy = 40 + rnd() * 30;
      if (Math.abs(ux - 505) < 22) continue;
      s.hat += '<circle cx="' + f(ux) + '" cy="' + f(uy) + '" r="' + f(.8 + rnd() * .9) + '"/>';
    }

    /* headset mic at the corner of the mouth */
    P(s, "blk", brush("1100,246,13 960,238,12 890,226,11").d);
    s.blk += '<ellipse cx="858" cy="218" rx="40" ry="26" transform="rotate(-8 858 218)" stroke="' + PAPER + '" stroke-width="3.500"/>';
    s.wht += '<path d="' + brush("832,206,0 850,198,3.400 878,203,0").d + '"/><path d="' + brush("968,232,0 1000,234,2.600 1040,238,0").d + '"/>';
    for (i = 0; i < 16; i++) s.wht += '<circle cx="' + f(832 + rnd() * 52) + '" cy="' + f(210 + rnd() * 22) + '" r="1.100"/>';

    s.wht += drop(122, 168, 1, 8) + drop(770, 262, .85, -8);

    /* the mouth, its own group so the grin can tighten */
    ex += '<g class="kji-mouth"><g filter="url(#kjInk)"><path d="' + open + '" fill="' + INK + '"/>' +
      '<clipPath id="kjMo"><path d="' + open + '"/></clipPath><g clip-path="url(#kjMo)"><g fill="#fff">' + teeth + '</g><g fill="' + INK + '">' + marks + '</g>' +
      '<rect x="140" y="30" width="190" height="260" fill="url(#kjH3)"/><rect x="140" y="30" width="104" height="260" fill="url(#kjH2)"/>' +
      '<rect x="700" y="30" width="190" height="260" fill="url(#kjH3)"/><rect x="784" y="30" width="110" height="260" fill="url(#kjH2)"/></g></g></g>';
    return svg(s, "rotate(-3 500 -60)", ex);
  }

  /* ------------------------------------------------------------------------
     DOM
     ------------------------------------------------------------------------ */
  var root = null, hasArt = false, built = false;
  function build() {
    if (built) return;
    built = true;
    root = D.getElementById("kjIntro");
    if (!root) {
      root = D.createElement("div"); root.id = "kjIntro"; root.className = "kji"; root.setAttribute("aria-hidden", "true");
      D.body.insertBefore(root, D.body.firstChild);
    }
    var art = W.CONFIG && W.CONFIG.heroArt, a, b;
    hasArt = !!art;
    seed = 11;
    if (art) { a = '<img class="kji__img kji__img--top" alt="">'; b = '<img class="kji__img kji__img--bot" alt="">'; }
    else { a = topArt(); b = botArt(); }
    root.innerHTML = (art ? "" : DEFS) + '<div class="kji__light"></div>' +
      '<div class="kji__half kji__half--top"><div class="kji__strip">' + a + '</div><i class="kji__edge"></i></div>' +
      '<div class="kji__half kji__half--bot"><div class="kji__strip">' + b + '</div><i class="kji__edge"></i></div>' +
      '<div class="kji__flash"></div>';
    if (art) [].forEach.call(root.querySelectorAll("img"), function (im) { im.src = String(art); });
    root.addEventListener("pointerdown", skip);
  }

  /* ------------------------------------------------------------------------
     TIMELINE. Every animation is a WAAPI animation on one clock, so the whole
     thing can be frozen (?t=) or finished (skip) in one go.
     ------------------------------------------------------------------------ */
  var anims = [], timers = [], loaderEl = null;
  /* frames: [[time ms, {props}, easing to the next frame], ...] -> one animation */
  function K(el, frames, fill) {
    if (!el || !el.animate) return;
    var t0 = frames[0][0], t1 = frames[frames.length - 1][0], span = Math.max(1, t1 - t0);
    var kf = frames.map(function (fr) {
      var k = {}, p;
      for (p in fr[1]) k[p] = fr[1][p];
      k.offset = (fr[0] - t0) / span;
      if (fr[2]) k.easing = fr[2];
      return k;
    });
    try { anims.push(el.animate(kf, { delay: t0, duration: span, fill: fill || "both", easing: "linear" })); } catch (e) {}
  }
  function q(sel, ctx) { return (ctx || root).querySelector(sel); }
  function qa(sel, ctx) { return [].slice.call((ctx || root).querySelectorAll(sel)); }

  var OUT = "cubic-bezier(.2,.8,.2,1)", INOUT = "cubic-bezier(.76,0,.24,1)";
  var T = { line: 380, flash: 1640, split: 1720, end: 2620 };

  function play(o) {
    o = o || {};
    if (api.state === "playing") return api.done;
    api.state = "playing";
    S.onskip = null;
    H.classList.add("kj-seq");
    build();
    anims = []; timers = [];
    loaderEl = o.loader || null;

    var vw = W.innerWidth || 1, halves = qa(".kji__half"), strips = qa(".kji__strip"), edges = qa(".kji__edge");
    var sw = strips[0].offsetWidth || vw * .9;
    var bh = Math.max(8, halves[0].offsetHeight - strips[0].offsetTop - strips[0].offsetHeight);
    var sx = Math.min(1, sw / vw).toFixed(4), L0 = T.line;

    /* 1. the loader collapses into one line (or, with no loader, the line draws itself) */
    if (loaderEl) {
      var col = q(".kjl__col", loaderEl), cw = col ? Math.min(1, col.offsetWidth / vw).toFixed(4) : .3;
      K(q(".kjl__view", loaderEl), [[0, { transform: "scaleY(1)", filter: "brightness(1)", opacity: 1 }, "cubic-bezier(.6,0,.9,.35)"], [300, { transform: "scaleY(.008)", filter: "brightness(3)", opacity: 1 }], [L0 - 30, { transform: "scaleY(.002)", filter: "brightness(3)", opacity: 0 }]]);
      K(q(".kjl__bar", loaderEl), [[0, { opacity: 1 }], [140, { opacity: 0 }]]);
      K(q(".kjl__line", loaderEl), [[180, { opacity: 0, transform: "scaleX(" + cw + ")" }], [250, { opacity: 1, transform: "scaleX(" + cw + ")" }, OUT], [L0, { opacity: 1, transform: "scaleX(1)" }]]);
      K(loaderEl, [[L0, { opacity: 1 }, "steps(1,start)"], [L0 + 16, { opacity: 0 }]]);
    }
    /* 2. the line opens into the black bar: two green edges travel to the strip edges */
    edges.forEach(function (e, i) {
      var dir = i ? 1 : -1, fr = [];
      if (!loaderEl) fr.push([0, { opacity: 1, transform: "translateY(0px) scaleX(0)" }, OUT]);
      fr.push([L0, { opacity: 1, transform: "translateY(0px) scaleX(1)" }, INOUT]);
      fr.push([L0 + 300, { opacity: 1, transform: "translateY(" + (dir * bh) + "px) scaleX(" + sx + ")" }]);
      fr.push([L0 + 520, { opacity: 0, transform: "translateY(" + (dir * bh) + "px) scaleX(" + sx + ")" }]);
      K(e, fr);
    });
    /* 3. the strips unroll away from the bar, then the ink goes down */
    var U0 = L0 + 190;
    K(strips[0], [[U0, { clipPath: "inset(100% 0 0 0)" }, OUT], [U0 + 330, { clipPath: "inset(0% 0 0 0)" }]]);
    K(strips[1], [[U0, { clipPath: "inset(0 0 100% 0)" }, OUT], [U0 + 330, { clipPath: "inset(0 0 0% 0)" }]]);
    strips.forEach(function (st, si) {
      var I0 = U0 + 90 + si * 50, art = q("svg, img", st);
      K(art, [[U0, { transform: "scale(1.070)" }, "cubic-bezier(.3,.6,.4,1)"], [T.flash, { transform: "scale(1)" }]]);
      var mk = qa(".kji-mk path", st), step = mk.length ? 400 / mk.length : 0;
      mk.forEach(function (p, i) { K(p, [[I0 + i * step, { strokeDashoffset: 1 }, "cubic-bezier(.3,.7,.3,1)"], [I0 + i * step + 250, { strokeDashoffset: 0 }]]); });
      K(q(".kji-blk", st), [[I0 + 70, { opacity: 0 }, "steps(3,end)"], [I0 + 210, { opacity: 1 }]]);
      K(q(".kji-wht", st), [[I0 + 230, { opacity: 0 }, "steps(2,end)"], [I0 + 330, { opacity: 1 }]]);
      K(q(".kji-hat", st), [[I0 + 280, { opacity: 0 }], [I0 + 520, { opacity: 1 }]]);
      K(q(".kji-tone", st), [[I0 + 330, { opacity: 0 }], [I0 + 640, { opacity: 1 }]]);
    });
    /* 4. the eye snaps open, twitches, the pupil blows and the chart lights up */
    var E0 = U0 + 300, TW = 1260;
    K(q(".kji-eye"), [[E0, { opacity: 0 }, "steps(1,end)"], [E0 + 10, { opacity: 1 }]]);
    K(q(".kji-eye"), [[E0, { transform: "scale(1,.04)" }, OUT], [E0 + 150, { transform: "scale(1,1.060)" }], [E0 + 220, { transform: "scale(1,1)" }],
      [TW, { transform: "scale(1,1)" }], [TW + 45, { transform: "scale(1.020,.72)" }], [TW + 100, { transform: "scale(1,1.090)" }], [TW + 150, { transform: "scale(1.010,.9)" }], [TW + 215, { transform: "scale(1,1.030)" }], [TW + 280, { transform: "scale(1,1)" }]]);
    K(q(".kji-iris"), [[TW, { transform: "translate(3px,-1px)" }], [TW + 45, { transform: "translate(7px,1px)" }], [TW + 100, { transform: "translate(0px,-3px)" }], [TW + 150, { transform: "translate(5px,-1px)" }], [TW + 280, { transform: "translate(3px,-1px)" }]]);
    K(q(".kji-pupil"), [[E0, { transform: "scale(.5)" }], [TW + 80, { transform: "scale(.44)" }, OUT], [TW + 300, { transform: "scale(1.060)" }], [TW + 400, { transform: "scale(1)" }]]);
    K(q(".kji-chart"), [[E0, { opacity: .16 }], [TW + 60, { opacity: .16 }, "steps(1,end)"], [TW + 90, { opacity: 1 }, "steps(1,end)"], [TW + 130, { opacity: .3 }, "steps(1,end)"], [TW + 170, { opacity: 1 }], [T.flash, { opacity: 1 }]]);
    K(q(".kji-ring"), [[E0, { opacity: 0 }], [TW + 90, { opacity: 0 }], [TW + 300, { opacity: 1 }]]);
    /* 5. the grin lands, then tightens */
    var M0 = U0 + 330, MO = "translate(505px,172px) ", MB = " translate(-505px,-172px)", G0 = TW + 170;
    K(q(".kji-mouth"), [[M0, { opacity: 0 }, "steps(1,end)"], [M0 + 10, { opacity: 1 }]]);
    K(q(".kji-mouth"), [[M0, { transform: MO + "scale(.9,.2)" + MB }, OUT], [M0 + 200, { transform: MO + "scale(1,1)" + MB }],
      [G0, { transform: MO + "scale(1,1)" + MB }, OUT], [G0 + 120, { transform: MO + "scale(1.045,.93)" + MB }], [G0 + 200, { transform: MO + "scale(1.035,.95)" + MB }]]);
    /* 6. one flash: a white frame, then the strips in negative */
    K(q(".kji__flash"), [[T.flash, { opacity: 1 }, "steps(1,end)"], [T.flash + 48, { opacity: 0 }]], "forwards");
    strips.forEach(function (st) { K(st, [[T.flash + 48, { filter: "invert(1) hue-rotate(180deg)" }, "steps(1,end)"], [T.split + 20, { filter: "invert(0) hue-rotate(0deg)" }]], "forwards"); });
    /* 7. the bar splits open and pushes the strips off screen; light pours out of the slit */
    var dev = D.querySelector(".stage__device, [data-kj-device]"), fx = 50;
    if (dev) { var r = dev.getBoundingClientRect(); if (r.width) fx = Math.max(15, Math.min(85, (r.left + r.width / 2) / vw * 100)); }
    root.style.setProperty("--kj-fx", fx.toFixed(1) + "%");
    K(halves[0], [[T.split, { transform: "translateY(0%)" }, INOUT], [T.split + 640, { transform: "translateY(-102%)" }]]);
    K(halves[1], [[T.split, { transform: "translateY(0%)" }, INOUT], [T.split + 640, { transform: "translateY(102%)" }]]);
    K(q(".kji__light"), [[T.flash, { opacity: 0, transform: "scaleY(.004)" }], [T.split, { opacity: 1, transform: "scaleY(.014)" }, "cubic-bezier(.5,0,.2,1)"], [T.split + 420, { opacity: .85, transform: "scaleY(1)" }, "ease-out"], [T.end, { opacity: 0, transform: "scaleY(1.300)" }]]);

    W.addEventListener("keydown", skip, true);
    if (loaderEl) loaderEl.addEventListener("pointerdown", skip);

    if (o.freeze != null) {
      anims.forEach(function (a) { try { a.pause(); a.currentTime = o.freeze; } catch (e) {} });
      if (o.freeze >= T.split) cue();
      return api.done;
    }
    timers.push(setTimeout(function () { cleanMasks(); }, T.flash - 200));
    timers.push(setTimeout(cue, T.split + 30));
    timers.push(setTimeout(finish, T.end + 40));
    return api.done;
  }

  function cleanMasks() { if (root) qa(".kji-ln").forEach(function (g) { g.removeAttribute("mask"); }); }

  function finish() {
    if (api.state !== "playing") return;
    api.state = "done";
    timers.forEach(clearTimeout); timers = [];
    cue();
    W.removeEventListener("keydown", skip, true);
    anims.forEach(function (a) { try { a.cancel(); } catch (e) {} });
    anims = [];
    if (loaderEl && loaderEl.parentNode) loaderEl.parentNode.removeChild(loaderEl);
    loaderEl = null;
    if (root) { root.removeEventListener("pointerdown", skip); root.innerHTML = ""; }
    built = false;
    H.classList.remove("kj-seq");
    fire("end");
  }
  function skip() { if (api.state === "playing" && S.freeze == null) finish(); }

  /* draw the art while the loader is still up, so the hand over does not hitch */
  if (S.on) setTimeout(function () { if (api.state === "pending") { try { build(); } catch (e) {} } }, 80);
})();
