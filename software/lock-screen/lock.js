/* ==========================================================================
   KILLJOY lock screen logic. No dependencies.
   State comes from window.KILLJOY_STATE and / or URL params (params win):
     reason      one of the ids in REASONS below
     until       when the lock ends: epoch ms, epoch seconds, or an ISO date
     pnl         day P&L as a number (negative = down)
     trades      trades taken today      max_trades  the limit (optional)
     score       discipline score 0..100 (optional; row hidden if missing)
     rule        text for the "rule broken" row (optional; a default per reason)
     line        index of the death line to start on (optional)
     embed=1     compact mode for iframes      demo=1  shows a SIMULATED tag
     free=1      KILLJOY Free (no device): the ritual line does not mention the device
   Positive screens (same tube, brighter): add mode=win and
     event       clean_trade | plan_followed | clean_day | milestone | kill_switch
     r           R multiple of the trade (clean_trade)      streak  clean days in a row
     count       the milestone number, e.g. 50 (clean trades)
   Process over P&L: a losing trade that followed the rules still gets the win screen.
   Host API: window.KilljoyLock.update(partialState), .next()
   There is no unlock here by design. The device unlocks.
   ========================================================================== */
(function () {
  "use strict";

  var REASONS = {
    max_loss: { rule: "MAX DAILY LOSS", scene: "crash", lines: [
      "You have died of one more trade.",
      "You have died of moving your stop.",
      "Your account has died of \"it'll come back\".",
      "You have died of getting back to breakeven." ] },
    max_trades: { rule: "MAX TRADES", scene: "flatline", lines: [
      "You have died of one more trade.",
      "You have died of overtrading.",
      "You have died of boredom clicks." ] },
    consec_losses: { rule: "LOSSES IN A ROW", scene: "flatline", lines: [
      "You have died of revenge trading.",
      "You have died of 2:47pm.",
      "You have died of making it back." ] },
    no_sl: { rule: "NO STOP LOSS", scene: "crash", lines: [
      "You have died of no stop loss.",
      "You have died of a mental stop." ] },
    risk: { rule: "RISK PER TRADE", scene: "crash", lines: [
      "You have died of full size.",
      "You have died of \"half size. ok, full size.\"" ] },
    symbol: { rule: "SYMBOL NOT ON YOUR LIST", scene: "flatline", lines: [
      "You have died of a ticker you don't trade.",
      "You have died of a hot tip." ] },
    news: { rule: "NEWS WINDOW", scene: "crash", lines: [
      "You have died of trading the news.",
      "You have died of a red folder." ] },
    avg_down: { rule: "NO AVERAGING DOWN", scene: "crash", lines: [
      "Your account has died of averaging down.",
      "You have died of adding to a loser." ] },
    cooldown: { rule: "COOLDOWN RUNNING", scene: "desk", lines: [
      "You are still dead. The cooldown is running.",
      "You have died of impatience. Again." ] },
    window: { rule: "OUTSIDE SESSION HOURS", scene: "desk", lines: [
      "You have died of trading outside your hours.",
      "The market is open. You are not." ] },
    profit_target: { rule: "DAILY PROFIT TARGET", scene: "desk", proud: true, lines: [
      "You almost died of house money.",
      "You almost died of one more trade.",
      "Your profit has been saved from you." ] },
    kill_switch: { rule: "NONE. YOU HIT I'M DONE.", scene: "desk", proud: true, lines: [
      "You chose to live. Session ended by you.",
      "You hit I'M DONE. Flat is a position.",
      "You walked away. That was the trade." ] },
    unpaired: { rule: "DEVICE NOT FOUND", scene: "flatline", lines: [
      "The box has gone quiet. Locked until it is back.",
      "You have died of unplugging it." ] }
  };
  var WINS = {
    clean_trade: { title: "CLEAN TRADE", lines: [
      "Clean trade. Every rule ticked.",
      "You have survived another trade.",
      "Your future self says thanks." ] },
    plan_followed: { title: "PLAN FOLLOWED", lines: [
      "Plan followed. Account alive.",
      "You stopped when the plan said stop.",
      "Your future self says thanks." ] },
    clean_day: { title: "CLEAN DAY", lines: [
      "You have survived another session.",
      "Plan followed. Account alive.",
      "Clean day. Same again tomorrow." ] },
    milestone: { title: "MILESTONE", lines: [
      "You have reached a milestone.",
      "This is what repetition looks like.",
      "Your future self says thanks." ] },
    kill_switch: { title: "YOU CHOSE TO LIVE", lines: [
      "You chose to live. Session ended by you.",
      "You walked away. That was the trade." ] }
  };
  var SCENES = ["crash", "desk", "flatline"];
  var REDUCED = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- state ---------------------------------------------------------- */
  function readParams() {
    var out = {}, q = new URLSearchParams(location.search);
    ["reason", "until", "pnl", "trades", "max_trades", "score", "rule", "line", "embed", "demo", "free", "mode", "event", "streak", "r", "count"].forEach(function (k) {
      if (q.has(k)) out[k] = q.get(k);
    });
    return out;
  }
  var given = Object.assign({}, window.KILLJOY_STATE || {}, readParams());
  var isDemoDefault = !given.reason && given.until == null && given.mode !== "win";
  var state = Object.assign(
    isDemoDefault ? { reason: "max_loss", until: Date.now() + 30 * 60 * 1000, pnl: -210, trades: 2, max_trades: 3, score: 62, demo: 1 } : { reason: "max_loss" },
    given
  );
  function parseUntil(v) {
    if (v == null || v === "") return null;
    if (v instanceof Date) return v.getTime();
    var n = Number(v);
    if (!isNaN(n)) return n < 1e11 ? n * 1000 : n;      // seconds or milliseconds
    var t = Date.parse(v);
    return isNaN(t) ? null : t;
  }

  var $ = function (id) { return document.getElementById(id); };
  var lineEl = $("deathLine"), sceneCv = $("scene"), ctx = sceneCv.getContext("2d");
  var lineIdx = 0, sceneName = "crash", untilTs = null, frame = 0;

  function isWin() { return state.mode === "win"; }
  function reason() { return isWin() ? (WINS[state.event] || WINS.clean_day) : (REASONS[state.reason] || REASONS.max_loss); }
  function money(n) { return "$" + Math.abs(Math.round(Number(n))).toLocaleString("en-US"); }
  function setRow(rowId, valId, text) {
    var show = text != null && text !== "";
    $(rowId).hidden = !show;
    if (show) $(valId).textContent = text;
  }

  function render() {
    var r = reason();
    document.documentElement.classList.toggle("is-embed", String(state.embed) === "1");
    $("demoTag").hidden = !(String(state.demo) === "1");
    lineIdx = ((parseInt(state.line, 10) || 0) % r.lines.length + r.lines.length) % r.lines.length;
    sceneName = isWin() ? "dawn" : r.scene;
    showLine(false);
    document.documentElement.classList.toggle("is-win", isWin());
    $("winTitle").hidden = !isWin();
    if (isWin()) { renderWin(r); return; }
    $("lblRule").textContent = "RULE BROKEN"; $("lblPnl").textContent = "DAY P&L";
    $("ritual").textContent = state.free ? "CLOSE THE CHARTS. WAIT IT OUT. WRITE IT DOWN." : "WALK TO THE DEVICE. WAIT IT OUT. WRITE IT DOWN.";
    $("fateTxt").textContent = "PRESS ANY KEY TO ACCEPT YOUR FATE";
    setRow("rowRule", "vRule", (state.rule || r.rule).toUpperCase());
    var pnl = state.pnl === "" || state.pnl == null ? null : Number(state.pnl);
    setRow("rowPnl", "vPnl", pnl == null || isNaN(pnl) ? "" : (pnl < 0 ? "DOWN " + money(pnl) : pnl > 0 ? "UP " + money(pnl) : "FLAT"));
    var tr = state.trades === "" || state.trades == null ? "" : String(state.trades) + (state.max_trades ? " OF " + state.max_trades : "");
    setRow("rowTrades", "vTrades", tr);
    var sc = state.score === "" || state.score == null ? "" : Math.max(0, Math.min(100, Math.round(Number(state.score)))) + " / 100";
    setRow("rowScore", "vScore", sc);
    untilTs = parseUntil(state.until);
    $("coolLabel").textContent = state.reason === "window" ? "SESSION OPENS IN" : state.reason === "unpaired" ? "WAITING FOR DEVICE" : "COOLDOWN";
    tickClock();
    drawScene();
  }

  function renderWin(w) {
    var streak = state.streak == null || state.streak === "" ? null : parseInt(state.streak, 10);
    var count = state.count == null || state.count === "" ? null : parseInt(state.count, 10);
    var title = w.title;
    if (state.event === "clean_day" && streak) title = streak + (streak === 1 ? " CLEAN DAY" : " CLEAN DAYS");
    if (state.event === "milestone" && count) title = count + " CLEAN TRADES";
    $("winTitle").textContent = "* " + title + " *";
    $("lblRule").textContent = "RESULT"; setRow("rowRule", "vRule", w.title + ". NO RULES BROKEN.");
    var r = state.r == null || state.r === "" ? null : Number(state.r);
    $("lblPnl").textContent = "R MULTIPLE";
    setRow("rowPnl", "vPnl", r == null || isNaN(r) ? "" : (r >= 0 ? "UP " + r.toFixed(1) + "R" : "DOWN " + Math.abs(r).toFixed(1) + "R. STILL A GOOD TRADE."));
    var tr = state.trades === "" || state.trades == null ? "" : String(state.trades) + (state.max_trades ? " OF " + state.max_trades : "");
    setRow("rowTrades", "vTrades", tr);
    var sc = state.score === "" || state.score == null ? "" : Math.max(0, Math.min(100, Math.round(Number(state.score)))) + " / 100";
    setRow("rowScore", "vScore", sc);
    $("coolLabel").textContent = "STREAK";
    setRow("rowCool", "vCool", streak ? streak + (streak === 1 ? " CLEAN DAY" : " CLEAN DAYS") : "");
    untilTs = null;
    $("ritual").textContent = "PROCESS OVER P&L. SAME AGAIN TOMORROW.";
    $("fateTxt").textContent = "PRESS ANY KEY TO TAKE THE WIN";
    drawScene();
  }

  function showLine(animate) {
    var r = reason();
    lineEl.textContent = r.lines[lineIdx];
    document.title = (isWin() ? "KILLJOY | " : "LOCKED | ") + r.lines[lineIdx];
    if (animate && !REDUCED) { lineEl.classList.remove("type"); void lineEl.offsetWidth; lineEl.classList.add("type"); }
  }
  function next() {
    var r = reason();
    lineIdx = (lineIdx + 1) % r.lines.length;
    if (!isWin()) sceneName = SCENES[(SCENES.indexOf(sceneName) + 1) % SCENES.length];
    showLine(true);
    drawScene();
  }

  function two(n) { return (n < 10 ? "0" : "") + n; }
  function tickClock() {
    var el = $("vCool");
    if (isWin()) return;
    $("rowCool").hidden = false;
    if (state.reason === "unpaired" && untilTs == null) { el.textContent = "PLUG IT BACK IN"; return; }
    if (untilTs == null) { el.textContent = "ASK THE DEVICE"; return; }
    var left = Math.max(0, Math.round((untilTs - Date.now()) / 1000));
    if (left <= 0) { el.textContent = "DONE. NOW WRITE IT DOWN."; return; }
    el.textContent = two(Math.floor(left / 3600)) + ":" + two(Math.floor(left % 3600 / 60)) + ":" + two(left % 60);
  }

  /* ---------- pixel art -----------------------------------------------------------
     256 x 92 canvas, scaled up by CSS with image-rendering: pixelated.
     Four greens. Fills use vertical line dither, like an old monochrome tube.      */
  var W = 256, H = 92;
  var G = ["#062a11", "#0f6b2a", "#1fbf4a", "#33ff66"];
  function px(x, y, s) { if (x < 0 || y < 0 || x >= W || y >= H) return; ctx.fillStyle = G[s]; ctx.fillRect(x | 0, y | 0, 1, 1); }
  function rect(x, y, w, h, s) { ctx.fillStyle = G[s]; ctx.fillRect(x | 0, y | 0, w | 0, h | 0); }
  function box(x, y, w, h, s) { rect(x, y, w, 1, s); rect(x, y + h - 1, w, 1, s); rect(x, y, 1, h, s); rect(x + w - 1, y, 1, h, s); }
  function vdither(x, y, w, h, s, every) {           // vertical stripes
    ctx.fillStyle = G[s];
    for (var i = 0; i < w; i++) if ((x + i) % (every || 2) === 0) ctx.fillRect(x + i, y, 1, h);
  }
  function line(x0, y0, x1, y1, s) {
    x0 |= 0; y0 |= 0; x1 |= 0; y1 |= 0;
    var dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1, e = dx + dy;
    for (;;) { px(x0, y0, s); if (x0 === x1 && y0 === y1) break; var e2 = 2 * e; if (e2 >= dy) { e += dy; x0 += sx; } if (e2 <= dx) { e += dx; y0 += sy; } }
  }
  function stars(seed) {
    var s = seed;
    for (var i = 0; i < 26; i++) { s = (s * 1103515245 + 12345) >>> 0; var x = s % W; s = (s * 1103515245 + 12345) >>> 0; var y = s % 30;
      px(x, y, (i + (frame >> 2)) % 7 === 0 ? 3 : 1); }
  }
  function ground(y) { rect(0, y, W, 1, 3); vdither(0, y + 2, W, H - y - 2, 1, 2); }

  /* scene 1: a range of candles like distant hills, ending in one cliff of a candle */
  function sceneCrash() {
    stars(11);
    // far range, dim
    for (var x = 0; x < W; x++) {
      var far = 30 + Math.round(7 * Math.sin(x / 19) + 4 * Math.sin(x / 7 + 2));
      if (x % 2 === 0) rect(x, far, 1, 74 - far, 0);
      px(x, far, 1);
    }
    var hs = [16, 20, 18, 25, 23, 30, 27, 34, 31, 38, 36, 43, 40, 47, 45, 52, 50, 56];
    var cx = 8, top = 0, base = 74;
    for (var i = 0; i < hs.length; i++) {
      var h = hs[i], up = i % 2 === 0 || h > hs[Math.max(0, i - 1)];
      var y = base - h, bh = 6 + (i * 5) % 7;
      rect(cx + 3, y - 3, 1, bh + 7, 2);                       // wick
      if (up) { box(cx, y, 7, bh, 3); vdither(cx + 1, y + 1, 5, bh - 2, 2, 2); }
      else rect(cx, y, 7, bh, 2);
      top = y; cx += 10;
    }
    // the cliff: one solid candle from the top of the range to the floor
    var blink = REDUCED ? true : (frame % 8) < 6;
    rect(cx + 4, top - 5, 1, 4, 3);
    rect(cx, top - 1, 9, base - top + 1, blink ? 3 : 2);
    // what is left of the account
    cx += 14;
    for (var k = 0; k < 4; k++) { rect(cx + 2, base - 5, 1, 4, 1); rect(cx, base - 3, 5, 2, 2); cx += 9; }
    // falling pixels off the cliff edge
    if (!REDUCED) for (var f = 0; f < 4; f++) px(194 + f * 3, top + ((frame * 3 + f * 9) % (base - top)), 3);
    ground(75);
  }

  /* scene 2: the trader walks away from the desk. The box stays. */
  function sceneDesk() {
    var floor = 76;
    ground(floor);
    // window with a night sky
    box(14, 14, 34, 26, 2); rect(30, 14, 1, 26, 2); rect(14, 26, 34, 1, 2);
    px(20, 19, 3); px(40, 21, 1); px(36, 33, 3); px(22, 34, 1);
    // desk
    rect(60, 54, 74, 2, 3); rect(64, 56, 2, floor - 56, 2); rect(128, 56, 2, floor - 56, 2);
    vdither(66, 56, 62, 3, 1, 2);
    // monitor with a chart that fell over
    box(70, 28, 34, 22, 3); rect(71, 29, 32, 20, 0);
    line(73, 35, 80, 32, 2); line(80, 32, 86, 36, 2); line(86, 36, 91, 33, 2); line(91, 33, 100, 46, 3);
    rect(85, 50, 4, 3, 2); rect(80, 53, 14, 1, 3);
    // the KILLJOY box: round screen, dial, covered button
    box(108, 46, 22, 8, 3); rect(109, 47, 20, 6, 1);
    px(112, 49, 3); px(112, 50, 3);
    rect(117, 48, 4, 4, 3); px(118, 49, 0);
    rect(124, 48, 3, 3, (REDUCED || (frame % 6) < 4) ? 3 : 2);
    // chair, pushed back
    rect(140, 50, 2, 16, 2); rect(140, 64, 14, 2, 2); rect(146, 66, 2, floor - 66, 1); rect(142, floor - 1, 10, 1, 2);
    // door, open, light spilling in
    box(214, 26, 26, floor - 26, 3); vdither(216, 28, 22, floor - 29, 1, 3); px(218, 52, 3);
    for (var s = 0; s < 5; s++) rect(200 - s * 3, floor + 2 + s * 2, 14 + s * 6, 1, 1);
    // the trader, walking to the door
    var tx = REDUCED ? 184 : 158 + Math.floor((frame / 2) % 44), step = REDUCED ? 0 : (frame >> 1) % 2, ty = floor - 19;
    rect(tx + 2, ty, 4, 4, 3);                               // head
    rect(tx + 1, ty + 5, 6, 8, 3);                           // body
    rect(tx + (step ? 7 : 0), ty + 6, 1, 5, 2);              // swinging arm
    if (step) { rect(tx + 1, ty + 13, 2, 6, 3); rect(tx + 5, ty + 13, 2, 5, 3); rect(tx + 6, ty + 17, 2, 1, 3); }
    else { rect(tx + 2, ty + 13, 2, 6, 3); rect(tx + 4, ty + 13, 2, 6, 3); rect(tx + 5, ty + 18, 2, 1, 3); }
  }

  /* scene 3: the chart flatlines like a heart monitor */
  function sceneFlatline() {
    for (var gx = 0; gx < W; gx += 16) for (var y = 6; y < 80; y += 2) px(gx, y, 0);
    for (var gy = 8; gy < 80; gy += 12) for (var x = 0; x < W; x += 2) px(x, gy, 0);
    box(0, 4, W, 78, 1);
    var pts = [[4, 50], [14, 44], [22, 48], [30, 36], [38, 42], [46, 28], [54, 34], [62, 22], [70, 30], [78, 18], [86, 26], [94, 14], [102, 24], [108, 12], [114, 70], [122, 58], [128, 64]];
    for (var i = 0; i < pts.length - 1; i++) {
      line(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], 3);
      line(pts[i][0], pts[i][1] + 1, pts[i + 1][0], pts[i + 1][1] + 1, 2);
    }
    rect(128, 64, 122, 1, 3); rect(128, 65, 122, 1, 1);
    // the blip that keeps travelling along the flat line
    var bx = REDUCED ? 210 : 130 + (frame * 5) % 118;
    rect(bx, 62, 3, 5, 3); rect(bx - 6, 64, 6, 1, 3);
    // "FLAT" drawn in 3x5 pixels
    var F = { F: ["111", "100", "110", "100", "100"], L: ["100", "100", "100", "100", "111"], A: ["010", "101", "111", "101", "101"], T: ["111", "010", "010", "010", "010"] };
    "FLAT".split("").forEach(function (ch, n) {
      F[ch].forEach(function (rowBits, ry) { rowBits.split("").forEach(function (b, rx) { if (b === "1") rect(196 + n * 9 + rx * 2, 40 + ry * 2, 2, 2, 2); }); });
    });
    vdither(0, 84, W, 8, 1, 2);
  }

  /* win scene: sunrise over a calm staircase of candles, and one small figure with a flag */
  function sceneDawn() {
    var hz = 70, cx = 128;
    for (var a = 0; a < 16; a++) {                                  // rays
      var ang = Math.PI + a * Math.PI / 15, len = 58 + ((a + (REDUCED ? 0 : frame >> 1)) % 2) * 8;
      line(cx + Math.cos(ang) * 30, hz + Math.sin(ang) * 30, cx + Math.cos(ang) * len, hz + Math.sin(ang) * len, 1);
    }
    for (var y = 0; y < 26; y++) {                                  // the sun, half risen
      var w = Math.round(Math.sqrt(26 * 26 - y * y));
      rect(cx - w, hz - y, w * 2, 1, y % 2 ? 3 : 2);
    }
    var x = 14, h = 6;
    for (var i = 0; i < 9; i++) {                                   // steady candles, left
      rect(x + 3, hz - h - 9, 1, 13, 2); box(x, hz - h - 6, 7, 8, 3); vdither(x + 1, hz - h - 5, 5, 6, 2, 2);
      x += 10; h += 2;
    }
    x = 166; h = 22;
    for (var j = 0; j < 8; j++) { rect(x + 3, hz - h - 9, 1, 13, 2); box(x, hz - h - 6, 7, 8, 3); vdither(x + 1, hz - h - 5, 5, 6, 2, 2); x += 10; h += 2; }
    // figure on the horizon, arms up, flag
    var fx = 150, fy = hz - 19, up = REDUCED ? 0 : (frame >> 2) % 2;
    rect(fx + 2, fy, 4, 4, 3); rect(fx + 1, fy + 5, 6, 8, 3);
    rect(fx - 1, fy + 1 - up, 1, 6, 3); rect(fx + 8, fy + 1 - up, 1, 6, 3);
    rect(fx + 2, fy + 13, 2, 6, 3); rect(fx + 4, fy + 13, 2, 6, 3);
    rect(fx + 9, fy - 9 - up, 1, 10, 2); rect(fx + 10, fy - 9 - up, 7, 4, 3);
    // sparkles
    var sp = [[30, 18], [70, 10], [200, 14], [236, 26], [104, 24], [18, 36]];
    sp.forEach(function (p, n) { if (REDUCED || (frame + n * 3) % 9 < 5) { px(p[0], p[1], 3); px(p[0] - 1, p[1], 1); px(p[0] + 1, p[1], 1); px(p[0], p[1] - 1, 1); px(p[0], p[1] + 1, 1); } });
    ground(hz + 1);
  }

  function drawScene() {
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
    if (sceneName === "dawn") sceneDawn(); else if (sceneName === "desk") sceneDesk(); else if (sceneName === "flatline") sceneFlatline(); else sceneCrash();
    var labels = { crash: "a range of candlesticks ending in one huge falling candle", desk: "a trader walking away from a desk, the KILLJOY box still on it", flatline: "a price chart that drops and flatlines like a heart monitor", dawn: "a sunrise over a steady staircase of candles, with a small figure raising a flag" };
    sceneCv.setAttribute("aria-label", "Green pixel art: " + labels[sceneName] + ".");
  }

  /* ---------- wiring ----------------------------------------------------------------- */
  document.addEventListener("keydown", function (e) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.key === "Tab" || e.key === "Shift") return;
    next();
  });
  $("fate").addEventListener("click", function (e) { e.preventDefault(); next(); });
  // any key cycles the line; nothing here can unlock

  render();
  setInterval(tickClock, 1000);
  if (!REDUCED) setInterval(function () { frame++; drawScene(); }, 130);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { /* layout settles once VT323 lands */ });

  window.KilljoyLock = {
    update: function (partial) { Object.assign(state, partial || {}); render(); },
    next: next,
    reasons: Object.keys(REASONS),
    events: Object.keys(WINS)
  };
})();
