/* KILLJOY Free app window. No dependencies.
   Talks to the local agent through one function, api():
     - inside Tauri: invoke("agent") in src-tauri/src/main.rs, which adds the bridge token
     - in a browser (dev-server.mjs): fetch("/api/...") through the dev proxy, which adds it
   The window never stores the token in JS-visible storage. */
(function () {
  "use strict";

  var TAURI = window.__TAURI__ && window.__TAURI__.core;
  var $ = function (id) { return document.getElementById(id); };
  var MAX_RULES = 3;
  var SITE = "https://killjoy-iota.vercel.app";

  /* ---------------- agent access ---------------- */
  function api(method, path, body) {
    if (TAURI) {
      return TAURI.invoke("agent", { method: method, path: path, body: body ? JSON.stringify(body) : null })
        .then(function (r) { return { status: r.status, data: r.body ? JSON.parse(r.body) : null }; });
    }
    return fetch("/api" + path, {
      method: method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.text().then(function (t) { return { status: r.status, data: t ? JSON.parse(t) : null }; });
    });
  }
  function token() {
    if (TAURI) return TAURI.invoke("bridge_token");
    return fetch("/api/_token").then(function (r) { return r.text(); });
  }
  function reveal(what) {
    if (TAURI) return TAURI.invoke("reveal", { what: what });
    toast("In the installed app this opens the folder.");
  }

  /* ---------------- state ---------------- */
  var S = { state: null, stats: null, rb: null, accts: [], ed: null, online: null, tab: "today", editing: false, draft: null };

  /* ---------------- helpers ---------------- */
  function money(n, cur) {
    n = Number(n) || 0;
    var s = Math.abs(n).toLocaleString("en-US", { maximumFractionDigits: Math.abs(n) < 10 ? 2 : 0 });
    return (n < 0 ? "-" : n > 0 ? "+" : "") + (cur === "EUR" ? "€" : cur === "GBP" ? "£" : "$") + s;
  }
  function two(n) { return (n < 10 ? "0" : "") + n; }
  function hms(sec) { sec = Math.max(0, sec | 0); return two(sec / 3600 | 0) + ":" + two((sec % 3600) / 60 | 0) + ":" + two(sec % 60); }
  var toastT;
  function toast(msg, bad) {
    var t = $("toast"); t.textContent = msg; t.hidden = false; t.classList.toggle("is-bad", !!bad);
    clearTimeout(toastT); toastT = setTimeout(function () { t.hidden = true; }, 3600);
  }
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  /* lock reason string from the agent -> what we tell the user */
  var WHY = {
    max_loss: ["MAX DAILY LOSS HIT", "You hit the loss you said you'd stop at."],
    weekly_loss: ["WEEKLY LOSS HIT", "This week is done. It comes back Monday."],
    max_trades: ["OUT OF TRADES", "You used every trade you gave yourself today."],
    loss_streak: ["TOO MANY LOSSES IN A ROW", "This is where revenge trading starts. Not today."],
    profit_target: ["TARGET HIT. BANKED.", "You made your number. Keeping it is the hard part."],
    kill_switch: ["KILL SWITCH", "You pulled it yourself. Good call."],
    rule_strikes: ["THIRD STRIKE", "You broke a trade rule three times today."],
    cooldown: ["COOLDOWN", "You broke a trade rule. Sit this one out."],
    window: ["OUTSIDE YOUR HOURS", "The market is open. You're not."],
    flat_time: ["PAST YOUR FLAT TIME", "Your day ended at the time you set."],
    no_rulebook: ["NO RULES YET", "Write your rules first. Until then, the lock stays on."]
  };
  function reasonKey(r) {
    if (r === "no_rulebook") return "no_rulebook";
    if (r.indexOf("day_lock:") === 0) return r.slice(9).split(/[\s(]/)[0];
    if (r.indexOf("cooldown:") === 0) return "cooldown";
    if (r === "schedule:window") return "window";
    if (r === "schedule:flat_time") return "flat_time";
    return r.split(/[:\s]/)[0];
  }
  /* lock-screen reason ids (lock/lock.js) */
  var LOCK_ID = { max_loss: "max_loss", weekly_loss: "max_loss", max_trades: "max_trades", loss_streak: "consec_losses",
    profit_target: "profit_target", cooldown: "cooldown", window: "window", flat_time: "window", kill_switch: "kill_switch", rule_strikes: "no_sl" };

  /* ---------------- rule catalogue (the free set) ---------------- */
  var RULES = [
    { id: "max_loss", t: "Max daily loss", d: "Lose this much in a day and you're done until tomorrow.",
      opts: [50, 100, 200, 500], fmt: function (v) { return "$" + v; }, custom: "$",
      get: function (rb) { return rb.account.max_daily_loss.amount || 0; },
      set: function (rb, v) { rb.account.max_daily_loss = { amount: v, pct: 0 }; },
      show: function (rb) { var l = rb.account.max_daily_loss; return l.amount ? "$" + l.amount : l.pct + "%"; },
      on: function (rb) { var l = rb.account.max_daily_loss; return l.amount > 0 || l.pct > 0; } },
    { id: "max_trades", t: "Max trades a day", d: "Every click counts. Use them on A+ setups.",
      opts: [1, 2, 3, 5], fmt: function (v) { return v; }, custom: "#",
      get: function (rb) { return rb.account.max_trades_per_day || 0; },
      set: function (rb, v) { rb.account.max_trades_per_day = v; },
      show: function (rb) { return rb.account.max_trades_per_day + " trades"; },
      on: function (rb) { return rb.account.max_trades_per_day > 0; } },
    { id: "loss_streak", t: "Losses in a row", d: "Two losses back to back is when revenge starts.",
      opts: [2, 3], fmt: function (v) { return v + " in a row"; },
      get: function (rb) { return rb.account.max_consecutive_losses || 0; },
      set: function (rb, v) { rb.account.max_consecutive_losses = v; },
      show: function (rb) { return rb.account.max_consecutive_losses + " in a row"; },
      on: function (rb) { return rb.account.max_consecutive_losses > 0; } },
    { id: "hours", t: "Trading hours", d: "Your apps only open inside your session, Monday to Friday.",
      hours: true,
      get: function (rb) { var w = rb.account.windows[0]; return w ? [w.start, w.end] : ["08:00", "11:00"]; },
      set: function (rb, v) { rb.account.windows = [{ name: "MY HOURS", tz: TZ, days: ["mon", "tue", "wed", "thu", "fri"], start: v[0], end: v[1] }]; },
      show: function (rb) { var w = rb.account.windows[0]; return w.start + " to " + w.end; },
      on: function (rb) { return rb.account.windows.length > 0; } },
    { id: "profit_target", t: "Daily profit target", d: "Hit it and stop. House money is how green days turn red.",
      opts: [100, 200, 300, 500], fmt: function (v) { return "$" + v; }, custom: "$",
      get: function (rb) { return rb.account.daily_profit_target.amount || 0; },
      set: function (rb, v) { rb.account.daily_profit_target = { amount: v, pct: 0 }; },
      show: function (rb) { return "$" + rb.account.daily_profit_target.amount; },
      on: function (rb) { var l = rb.account.daily_profit_target; return l.amount > 0 || l.pct > 0; } },
    { id: "sl", t: "Stop loss on every trade", d: "No stop within 30 seconds counts as a broken rule. Needs MT5 connected.",
      flag: true,
      get: function () { return 1; },
      set: function (rb) { rb.trade.sl_required = { enabled: true, grace_s: 30, auto_close: false }; },
      show: function () { return "within 30 s"; },
      on: function (rb) { return !!(rb.trade.sl_required && rb.trade.sl_required.enabled); } }
  ];
  var TZ = (function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch (e) { return "UTC"; } })();

  function blankRulebook() {
    return {
      version: 1, name: "KILLJOY Free",
      account: { max_daily_loss: { amount: 0, pct: 0 }, max_trades_per_day: 0, count_mode: "opened", max_consecutive_losses: 0,
        weekly_loss: { amount: 0, pct: 0 }, daily_profit_target: { amount: 0, pct: 0 }, include_floating: true,
        day_reset: "00:00", week_start: "mon", windows: [], flat_time: "", flat_time_auto_close: false },
      trade: { sl_required: { enabled: false, grace_s: 30, auto_close: false } },
      ritual: { checklist: [], a_plus_confirm: false },
      escalation: { steps: ["warn", "cooldown", "day_lock"], cooldown_min: 15 },
      custom: []
    };
  }
  function fill(rb) {   /* make sure every field the catalogue touches exists */
    var b = blankRulebook();
    rb = JSON.parse(JSON.stringify(rb || b));
    rb.account = Object.assign({}, b.account, rb.account || {});
    rb.trade = Object.assign({}, b.trade, rb.trade || {});
    ["max_daily_loss", "weekly_loss", "daily_profit_target"].forEach(function (k) { rb.account[k] = Object.assign({ amount: 0, pct: 0 }, rb.account[k] || {}); });
    rb.account.windows = rb.account.windows || [];
    return rb;
  }
  function sealedRb() { return S.rb && S.rb.sealed ? S.rb.sealed.rulebook : null; }

  /* ---------------- tabs ---------------- */
  function show(tab) {
    S.tab = tab;
    document.querySelectorAll(".tab").forEach(function (b) { b.setAttribute("aria-current", b.dataset.tab === tab ? "page" : "false"); });
    render();
  }
  document.querySelectorAll(".tab").forEach(function (b) { b.addEventListener("click", function () { show(b.dataset.tab); }); });

  /* ---------------- render ---------------- */
  function render() {
    var off = S.online === false;
    $("vOffline").hidden = !off;
    $("vToday").hidden = off || S.tab !== "today";
    $("vRules").hidden = off || S.tab !== "rules";
    $("vHistory").hidden = off || S.tab !== "history";
    $("vConnect").hidden = off || S.tab !== "connect";
    renderPill();
    if (off) return;
    if (S.tab === "today") renderToday();
    if (S.tab === "rules") renderRules();
    if (S.tab === "history") renderHistory();
    if (S.tab === "connect") renderConnect();
  }

  function lockInfo() {
    var st = S.state || { locked: false, reasons: [] };
    var reasons = (st.reasons || []).map(reasonKey);
    var setup = reasons.indexOf("no_rulebook") >= 0;
    var main = reasons.filter(function (k) { return k !== "no_rulebook"; })[0] || (setup ? "no_rulebook" : null);
    var until = 0;
    if (st.hold_until) until = st.hold_until;
    else if (st.cooldown_until) until = st.cooldown_until;
    return { locked: !!st.locked, setup: setup, key: main, until: until, raw: st.reasons || [] };
  }

  function renderPill() {
    var p = $("pill"), t = $("pillTxt"), L = lockInfo();
    if (S.online === false) { p.dataset.state = "unknown"; t.textContent = "OFFLINE"; return; }
    if (!S.state) { p.dataset.state = "unknown"; t.textContent = "CONNECTING"; return; }
    if (L.setup) { p.dataset.state = "setup"; t.textContent = "SET UP"; }
    else if (L.locked) { p.dataset.state = "locked"; t.textContent = "LOCKED"; }
    else { p.dataset.state = "open"; t.textContent = "OPEN"; }
    document.body.classList.toggle("is-locked", L.locked && !L.setup);
    document.body.classList.toggle("is-setup", L.setup);
  }

  function renderToday() {
    var L = lockInfo(), rb = sealedRb(), w = L.key && WHY[L.key];
    $("goSetup").hidden = !L.setup;
    $("openLock").hidden = !(L.locked && !L.setup);
    if (L.setup) {
      $("stEyebrow").textContent = "WELCOME TO KILLJOY";
      $("stWord").textContent = "FOLLOW YOUR PLAN.";
      $("stWord").style.fontSize = "64px";
      $("stWhy").textContent = "Write your rules while you're calm. Break one and your trading apps close until tomorrow.";
    } else if (L.locked) {
      $("stWord").style.fontSize = "";
      $("stEyebrow").textContent = w ? w[0] : "LOCKED";
      $("stWord").textContent = "LOCKED";
      $("stWhy").textContent = w ? w[1] : "A rule is holding the lock.";
    } else {
      $("stWord").style.fontSize = "";
      $("stEyebrow").textContent = "TODAY";
      $("stWord").textContent = "OPEN";
      $("stWhy").textContent = "Your rules are sealed. Follow your plan.";
    }
    var left = L.until ? L.until - Date.now() / 1000 : 0;
    $("stCount").hidden = !(L.locked && left > 0);
    if (left > 0) $("stClock").textContent = hms(left);

    /* tiles */
    var acct = S.accts[0] || {}, cur = acct.currency, today = (S.stats && S.stats.today) || {};
    var pnl = S.accts.length ? S.accts.reduce(function (a, x) { return a + (x.realized_pnl || 0) + (x.floating_pnl || 0); }, 0) : (today.pnl || 0);
    var trades = S.accts.length ? S.accts.reduce(function (a, x) { return a + (x.trades_opened || 0); }, 0) : (today.trades || 0);
    var streak = S.accts.reduce(function (a, x) { return Math.max(a, x.consecutive_losses || 0); }, 0);

    $("vPnl").textContent = money(pnl, cur);
    $("vPnl").className = "tile__v " + (pnl > 0 ? "up" : pnl < 0 ? "down" : "");
    var maxL = rb ? rb.account.max_daily_loss.amount : 0, tP = $("tPnl");
    var used = maxL ? Math.min(1, Math.max(0, -pnl) / maxL) : 0;
    $("mPnl").style.width = (used * 100) + "%";
    $("sPnl").innerHTML = maxL ? "<b>" + money(-maxL, cur).replace("-", "") + "</b> max loss · " + Math.round(used * 100) + "% used" : "No max loss set";
    tP.className = "tile" + (!maxL ? " is-off" : used >= 1 ? " is-hit" : used >= .7 ? " is-warn" : "");

    dotsTile("tTrades", "vTrades", "dTrades", "sTrades", trades, rb ? rb.account.max_trades_per_day : 0, "trades left", "No trade limit set");
    dotsTile("tStreak", "vStreak", "dStreak", "sStreak", streak, rb ? rb.account.max_consecutive_losses : 0, "before the lock", "No streak limit set");

    var st = S.stats || {};
    $("vScore").textContent = st.discipline_score != null ? Math.round(st.discipline_score) : 100;
    $("vClean").textContent = st.clean_day_streak || 0;

    /* connected accounts strip */
    var strip = $("acctStrip"); strip.innerHTML = "";
    if (!S.accts.length) {
      var c = el("div", "chipline is-stale", "<i></i>NO PLATFORM CONNECTED <button type=\"button\">Connect MT5</button>");
      c.querySelector("button").addEventListener("click", function () { show("connect"); });
      strip.appendChild(c);
    } else S.accts.forEach(function (a) {
      var stale = Date.now() / 1000 - (a.received_unix || 0) > 30;
      strip.appendChild(el("div", "chipline" + (stale ? " is-stale" : ""), "<i></i>" + esc(a.source.toUpperCase()) + " " + esc(a.account) + " · " + esc(a.server || "") + (stale ? " · NOT REPORTING" : "")));
    });
  }
  function dotsTile(tileId, vId, dId, sId, n, max, leftTxt, offTxt) {
    var t = $(tileId), d = $(dId);
    $(vId).textContent = max ? n + "/" + max : n;
    d.innerHTML = "";
    for (var i = 0; i < Math.min(max, 12); i++) d.appendChild(el("i", i < n ? "on" : ""));
    $(sId).innerHTML = max ? "<b>" + Math.max(0, max - n) + "</b> " + leftTxt : offTxt;
    t.className = "tile" + (!max ? " is-off" : n >= max ? " is-hit" : n >= max - 1 ? " is-warn" : "");
  }

  /* ---------------- rules ---------------- */
  function renderRules() {
    if (!S.rb) return;   /* wait for the first /v1/rulebook */
    var rb = sealedRb(), draft = S.rb && S.rb.draft;
    var editing = S.editing || !rb;
    $("sealed").hidden = editing;
    $("wizard").hidden = !editing;
    $("budget").hidden = !editing;
    if (!editing) {
      $("rbEyebrow").textContent = "SEALED " + (S.rb.sealed.sealed_unix ? new Date(S.rb.sealed.sealed_unix * 1000).toLocaleDateString() : "");
      $("rbTitle").innerHTML = "YOUR PLAN. <em>ENFORCED.</em>";
      $("rbLede").textContent = "Break one and your trading apps close until the reset. These are the rules calm-you wrote.";
      var ul = $("sealedList"); ul.innerHTML = "";
      RULES.forEach(function (R) { if (R.on(fill(rb))) ul.appendChild(el("li", "", "<b>" + R.t + "</b><span>" + esc(R.show(fill(rb))) + "</span>")); });
      $("sealedMeta").textContent = "RULEBOOK " + S.rb.sealed.hash.toUpperCase() + " · DAY RESETS AT " + rb.account.day_reset;
      var p = S.rb.pending;
      $("pending").hidden = !p;
      if (p) $("pendingTxt").textContent = "Looser " + p.loosened.map(function (f) { return (f.split(".")[1] || f).replace(/_/g, " ").replace("max daily loss", "max loss").replace("windows", "trading hours"); }).join(", ") + " starts " + new Date(p.effective_unix * 1000).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }) + ". Until then the stricter ones hold.";
      return;
    }
    $("rbEyebrow").textContent = rb ? "CHANGE YOUR RULEBOOK" : "STEP 1 OF 2";
    $("rbTitle").innerHTML = "WRITE YOUR PLAN. <em>CALM.</em>";
    $("rbLede").textContent = "Pick up to " + MAX_RULES + " rules while you're calm. Seal them. Tomorrow's tilted you can't undo them.";
    if (!S.draft) S.draft = fill(rb || (draft && draft.rulebook) || null);
    drawCards();
  }

  function activeCount(rb) { return RULES.filter(function (R) { return R.on(rb); }).length; }

  function drawCards() {
    var box = $("cards"), rb = S.draft, n = activeCount(rb);
    box.innerHTML = "";
    $("budgetN").textContent = n;
    $("budget").classList.toggle("is-full", n >= MAX_RULES);
    $("sealBtn").disabled = n === 0;
    RULES.forEach(function (R) {
      var on = R.on(rb), blocked = !on && n >= MAX_RULES;
      var c = el("div", "card" + (on ? " is-on" : "") + (blocked ? " is-blocked" : ""));
      var top = el("button", "card__top");
      top.type = "button";
      top.setAttribute("aria-pressed", on);
      top.innerHTML = "<span><span class=\"card__t\">" + R.t + "</span><p class=\"card__d\">" + R.d + "</p>" + (blocked ? "<p class=\"card__tag\">3 OF 3 USED. TURN ONE OFF FIRST.</p>" : "") + "</span><span class=\"sw\" aria-hidden=\"true\"></span>";
      top.addEventListener("click", function () {
        if (on) unset(R, rb);
        else if (blocked) { toast("Free has " + MAX_RULES + " rules. Turn one off first. The full edition has all 16."); return; }
        else R.set(rb, R.hours ? R.get(rb) : R.flag ? 1 : (R.get(rb) || R.opts[1] || R.opts[0]));
        drawCards();
      });
      c.appendChild(top);
      var body = el("div", "card__body");
      if (R.opts) {
        var o = el("div", "opts"), cur = R.get(rb);
        R.opts.forEach(function (v) {
          var b = el("button", "opt", R.fmt(v)); b.type = "button"; b.setAttribute("aria-pressed", cur === v);
          b.addEventListener("click", function () { R.set(rb, v); drawCards(); });
          o.appendChild(b);
        });
        body.appendChild(o);
        if (R.custom) {
          var f = el("label", "field", "OR <input type=\"number\" min=\"1\" step=\"1\" inputmode=\"numeric\" value=\"" + (R.opts.indexOf(cur) < 0 && cur ? cur : "") + "\" placeholder=\"" + (R.custom === "$" ? "$ other" : "other") + "\">");
          f.querySelector("input").addEventListener("change", function (e) { var v = Math.round(Number(e.target.value)); if (v > 0) { R.set(rb, v); drawCards(); } });
          body.appendChild(f);
        }
      }
      if (R.hours) {
        var hv = R.get(rb), h = el("div", "opts");
        h.innerHTML = "<label class=\"field\">FROM <input type=\"time\" value=\"" + hv[0] + "\"></label><label class=\"field\">TO <input type=\"time\" value=\"" + hv[1] + "\"></label>";
        var ins = h.querySelectorAll("input");
        ins.forEach(function (inp) { inp.addEventListener("change", function () { if (ins[0].value && ins[1].value && ins[0].value !== ins[1].value) R.set(rb, [ins[0].value, ins[1].value]); }); });
        body.appendChild(h);
        body.appendChild(el("p", "card__d", "Your time zone: " + esc(TZ)));
      }
      c.appendChild(body);
      box.appendChild(c);
    });
  }
  function unset(R, rb) {
    var b = blankRulebook();
    if (R.id === "max_loss") rb.account.max_daily_loss = b.account.max_daily_loss;
    if (R.id === "max_trades") rb.account.max_trades_per_day = 0;
    if (R.id === "loss_streak") rb.account.max_consecutive_losses = 0;
    if (R.id === "hours") rb.account.windows = [];
    if (R.id === "profit_target") rb.account.daily_profit_target = b.account.daily_profit_target;
    if (R.id === "sl") rb.trade.sl_required = b.trade.sl_required;
  }

  $("wizard").addEventListener("submit", function (e) {
    e.preventDefault();
    var ul = $("sealPreview"); ul.innerHTML = "";
    RULES.forEach(function (R) { if (R.on(S.draft)) ul.appendChild(el("li", "", "<b>" + R.t + "</b><span>" + esc(R.show(S.draft)) + "</span>")); });
    $("sealModal").showModal();
  });
  $("sealModal").addEventListener("close", function () {
    if ($("sealModal").returnValue !== "ok") return;
    api("POST", "/v1/rulebook", { rulebook: S.draft }).then(function (r) {
      var d = r.data || {};
      if (r.status === 402) { toast("Free allows " + d.max_rules + " rules.", true); return; }
      if (r.status !== 200) { toast("Not sealed: " + (d.detail || d.error || r.status), true); return; }
      if (d.result === "pending") toast("Stricter parts are on now. Looser parts start after the cooling-off.");
      else if (d.result === "unchanged") toast("Nothing changed.");
      else toast("Sealed. Follow your plan.");
      S.editing = false; S.draft = null;
      return refresh(true).then(function () { show(d.result === "needs_seal" || d.result === "applied" ? "today" : "rules"); });
    }).catch(function () { toast("Couldn't reach the agent.", true); });
  });
  $("editRules").addEventListener("click", function () { S.editing = true; S.draft = null; renderRules(); });
  $("cancelPending").addEventListener("click", function () {
    api("POST", "/v1/rulebook/cancel", {}).then(function () { toast("Cancelled. Your stricter rules stay."); refresh(true); });
  });
  $("goSetup").addEventListener("click", function () { show("rules"); });
  $("openLock").addEventListener("click", function () { openLock(); });
  $("retry").addEventListener("click", function () { refresh(true); });
  if (/Macintosh|Mac OS X/.test(navigator.userAgent)) {
    $("offTxt").textContent = "KILLJOY's background service isn't answering. It starts with your Mac. If you just installed, restart your Mac, or run the installer again.";
    $("mt5Open").innerHTML = "<b>Open the MT5 Experts folder.</b> In Finder press ⇧⌘G and paste <code>~/Library/Application Support/net.metaquotes.wine.metatrader5/drive_c/Program Files/MetaTrader 5/MQL5/Experts</code>";
  }

  function lockParams() {
    var L = lockInfo(), acct = S.accts[0] || {}, rb = sealedRb();
    var q = { reason: LOCK_ID[L.key] || "max_loss", free: 1 };
    if (L.until) q.until = L.until * 1000;
    if (S.accts.length) q.pnl = (acct.realized_pnl || 0) + (acct.floating_pnl || 0);
    if (acct.trades_opened != null) q.trades = acct.trades_opened;
    if (rb && rb.account.max_trades_per_day) q.max_trades = rb.account.max_trades_per_day;
    if (S.stats && S.stats.discipline_score != null) q.score = Math.round(S.stats.discipline_score);
    return q;
  }
  function openLock() {
    var q = lockParams();
    if (TAURI) return TAURI.invoke("show_lock", { query: new URLSearchParams(q).toString() });
    window.open("lock/index.html?" + new URLSearchParams(q).toString(), "kjlock");
  }

  /* ---------------- history ---------------- */
  function renderHistory() {
    var st = S.stats || {}, cb = st.cost_of_breaking || {}, ok = cb.compliant || {}, bad = cb.breaking || {};
    $("hOkPnl").textContent = money(ok.pnl || 0); $("hBadPnl").textContent = money(bad.pnl || 0);
    $("hOkN").textContent = ok.trades || 0; $("hBadN").textContent = bad.trades || 0;
    $("hOkWr").textContent = ok.trades ? Math.round(ok.win_pct || 0) + "%" : "-";
    $("hBadWr").textContent = bad.trades ? Math.round(bad.win_pct || 0) + "%" : "-";
    var tb = $("byRule").querySelector("tbody"); tb.innerHTML = "";
    (st.by_rule || []).forEach(function (r) {
      tb.appendChild(el("tr", "", "<td>" + esc(r.rule.replace(/_/g, " ")) + "</td><td>" + r.violations + "x</td><td>" + r.trades + "</td><td class=\"" + (r.pnl < 0 ? "down" : "up") + "\">" + money(r.pnl) + "</td>"));
    });
    var none = !((st.trades && st.trades.total) || (st.by_rule || []).length);
    $("byRule").hidden = !(st.by_rule || []).length;
    $("hEmpty").hidden = !none;
  }

  /* ---------------- connect ---------------- */
  var tokenShown = false;
  function renderConnect() {
    if (!tokenShown) { tokenShown = true; token().then(function (t) { $("token").textContent = t || "(not set)"; $("token").dataset.v = t || ""; }).catch(function () {}); }
    var box = $("accts"); box.innerHTML = "";
    if (!S.accts.length) { box.appendChild(el("p", "empty", "Nothing connected yet.")); return; }
    S.accts.forEach(function (a) {
      var stale = Date.now() / 1000 - (a.received_unix || 0) > 30;
      box.appendChild(el("div", "acct" + (stale ? " is-stale" : ""),
        "<i></i><span>" + esc(a.source.toUpperCase()) + " " + esc(a.account) + "<small>" + esc(a.server || "") + (stale ? " · not reporting" : " · live") + "</small></span>" +
        "<span>" + money(a.balance, a.currency).replace("+", "") + "<small>balance</small></span>" +
        "<span class=\"" + ((a.realized_pnl + a.floating_pnl) < 0 ? "down" : "up") + "\">" + money(a.realized_pnl + a.floating_pnl, a.currency) + "<small>today</small></span>" +
        "<span>" + a.open_positions + "<small>open</small></span>"));
    });
  }
  $("copyToken").addEventListener("click", function () {
    var v = $("token").dataset.v; if (!v) return;
    (navigator.clipboard ? navigator.clipboard.writeText(v) : Promise.reject()).then(function () { toast("Token copied."); }, function () { toast("Select it and copy by hand."); });
  });
  $("openEa").addEventListener("click", function () { reveal("ea"); });

  /* ---------------- polling ---------------- */
  var n = 0, lastLocked = null;
  function refresh(all) {
    n++;
    var jobs = [api("GET", "/v1/state").then(function (r) { S.state = r.data; })];
    if (all || n % 2 === 0) jobs.push(api("GET", "/v1/accounts").then(function (r) { S.accts = r.data || []; }));
    if (all || n % 5 === 0) jobs.push(api("GET", "/v1/stats").then(function (r) { S.stats = r.data; }));
    if (all || n % 5 === 0) jobs.push(api("GET", "/v1/rulebook").then(function (r) { S.rb = r.data; }));
    if (!S.ed) jobs.push(api("GET", "/v1/edition").then(function (r) { S.ed = r.data; if (S.ed && S.ed.max_rules) MAX_RULES = S.ed.max_rules; $("edTag").textContent = S.ed && S.ed.edition === "free" ? "FREE" : "FULL"; }));
    return Promise.all(jobs).then(function () {
      S.online = true;
      var L = lockInfo(), now = L.locked && !L.setup;
      if (lastLocked === false && now) openLock();   /* a rule just locked: show the lock screen */
      lastLocked = now;
      if (!(S.tab === "rules" && S.draft && (S.editing || !sealedRb()))) render(); else renderPill();
    }).catch(function () { S.online = false; render(); });
  }
  refresh(true);
  setInterval(refresh, 1000);
  setInterval(function () { if (S.tab === "today" && S.online) { var L = lockInfo(); var left = L.until - Date.now() / 1000; if (L.locked && left > 0) $("stClock").textContent = hms(left); } }, 250);
  if (location.hash.slice(1)) show(location.hash.slice(1));
})();
