/* ==========================================================================
   KILLJOY site logic. No build step, no dependencies.
   Everything the founder edits lives in js/config.js (window.CONFIG).
   ========================================================================== */
(function () {
  "use strict";

  var CFG = window.CONFIG || {};
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var REDUCED = (function(){try{return localStorage.getItem("kj-motion")==="off"}catch(e){return false}})();
  var money = function (n) { return (CFG.currencySymbol || "$") + n; };
  var pad3 = function (n) { return ("00" + n).slice(-3); };
  var pad2 = function (n) { return (n < 10 ? "0" : "") + n; };

  /* ---------- analytics hook ------------------------------------------------
     Pushes to window.dataLayer (Google Tag Manager / GA4 pick this up as is).
     Swap the body for Plausible, Fathom, Meta Pixel and so on if you prefer. */
  window.dataLayer = window.dataLayer || [];
  function track(event, data) {
    var payload = { event: "kj_" + event, page: location.pathname, ts: new Date().toISOString() };
    if (data) { for (var k in data) { if (Object.prototype.hasOwnProperty.call(data, k)) payload[k] = data[k]; } }
    window.dataLayer.push(payload);
    if (window.plausible) { try { window.plausible(event, { props: data || {} }); } catch (e) {} }
    return payload;
  }
  window.track = track;

  /* ---------- toast ---------------------------------------------------------- */
  var toastEl = $("#toast"), toastT;
  function toast(msg, ms) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add("is-on");
    clearTimeout(toastT);
    toastT = setTimeout(function () { toastEl.classList.remove("is-on"); }, ms || 3600);
  }

  function scrollToEl(el) {
    if (!el) return;
    el.scrollIntoView({ behavior: REDUCED ? "auto" : "smooth", block: "start" });
  }

  /* ---------- state ---------------------------------------------------------- */
  var batchSize = Math.max(1, parseInt(CFG.batchSize, 10) || 50);
  var claimed = {};
  (CFG.claimedNumbers || []).forEach(function (n) {
    n = parseInt(n, 10);
    if (n >= 1 && n <= batchSize) claimed[n] = true;
  });
  var claimedCount = Object.keys(claimed).length;
  var soldOut = claimedCount >= batchSize;
  var tiers = CFG.tiers || [];
  var activeTier = tiers.filter(function (t) { return t.id === CFG.activeTier; })[0] || tiers[0] || { price: 119, id: "founder" };
  var deposit = Number(CFG.depositAmount) || 25;

  var state = { unit: null, colourway: "phosphor", dispatch: false };
  var COLOURWAYS = { phosphor: "Phosphor", pink: "Revenge Pink", green: "Green Day", lilac: "Liquidity", white: "Flat White" };

  function device() { return window.KJDevice || null; }
  document.addEventListener("kj:device-ready", function () {
    var d = device(); if (!d) return;
    d.setColourway(state.colourway);
    if (state.unit) d.setUnit(state.unit);
    updateStory();
  });

  /* ---------- fill config driven text ------------------------------------------ */
  function fillConfig() {
    var retail = tiers.filter(function (t) { return t.id === "retail"; })[0];
    var map = {
      deposit: money(deposit),
      activePrice: money(activeTier.price),
      retailPrice: retail && retail.price !== activeTier.price ? money(retail.price) : "",
      balance: money(Math.max(0, activeTier.price - deposit)),
      balanceDue: CFG.balanceDueLabel,
      dropLabel: CFG.dropLabel,
      shipWindow: CFG.shipWindow,
      lessonMinimum: CFG.lessonMinimum,
      ebookTitle: CFG.ebookTitle,
      planMonthly: CFG.plan ? money(CFG.plan.monthly) : "",
      planYearly: CFG.plan ? money(CFG.plan.yearly) : ""
    };
    $$("[data-cfg]").forEach(function (el) {
      var v = map[el.getAttribute("data-cfg")];
      if (v === "" && el.getAttribute("data-cfg") === "retailPrice") { el.hidden = true; return; }
      if (v !== undefined && v !== null && v !== "") el.textContent = v;
    });
    $$("[data-batch-size]").forEach(function (el) { el.textContent = batchSize; });
    $$("[data-year]").forEach(function (el) { el.textContent = new Date().getFullYear(); });
    if (CFG.instagram) {
      $$("[data-ig]").forEach(function (a) { a.href = "https://instagram.com/" + encodeURIComponent(CFG.instagram); });
    }
    if (CFG.contactEmail) {
      $$("[data-contact]").forEach(function (a) { a.hidden = false; a.href = "mailto:" + CFG.contactEmail; });
    }
    // founder strip: only use figures the founder has actually supplied
    var f = CFG.founder || {}, q = $("#founderQuote");
    if (q && f.lossAmount && f.lossMinutes) {
      q.textContent = "";
      q.appendChild(document.createTextNode("\"I had rules. I had a lockout. "));
      var em = document.createElement("em");
      em.textContent = "I turned it off and lost " + f.lossAmount + " in " + f.lossMinutes + " minutes.";
      q.appendChild(em);
      q.appendChild(document.createTextNode(" So I built one I can't turn off.\""));
    }
    var fn = $("#founderName");
    if (fn && f.firstName) fn.textContent = f.firstName + ", ";
    // compatibility list
    var compat = $("#compat");
    if (compat) {
      (CFG.compatibility || []).forEach(function (c) {
        var li = document.createElement("li"), s = document.createElement("span"), b = document.createElement("b");
        s.textContent = c.name; b.textContent = c.status;
        li.appendChild(s); li.appendChild(b); compat.appendChild(li);
      });
    }
  }

  /* ---------- countdown ----------------------------------------------------------
     CONFIG.drop is wall clock time in a named zone. Convert it to a real UTC
     instant with Intl, so daylight saving and the visitor's own zone are right. */
  function tzOffsetMs(ts, tz) {
    var f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23",
      year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric"
    });
    var p = {};
    f.formatToParts(new Date(ts)).forEach(function (x) { if (x.type !== "literal") p[x.type] = parseInt(x.value, 10); });
    return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - ts;
  }
  function zonedToUtc(d) {
    var guess = Date.UTC(d.year, d.month - 1, d.day, d.hour, d.minute || 0, 0);
    try {
      var off = tzOffsetMs(guess, d.timeZone);
      var ts = guess - off;
      var off2 = tzOffsetMs(ts, d.timeZone);
      return off2 === off ? ts : guess - off2;
    } catch (e) { return guess; }
  }
  var dropTs = CFG.drop ? zonedToUtc(CFG.drop) : null;

  function initCountdown() {
    if (!dropTs) return;
    var cells = { d: $("[data-count='d']"), h: $("[data-count='h']"), m: $("[data-count='m']"), s: $("[data-count='s']") };
    var minis = $$("[data-count-mini]");
    var local = $("[data-drop-local]");
    if (local) {
      try {
        var txt = new Date(dropTs).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
        local.textContent = "On your clock: " + txt + ".";
      } catch (e) {}
    }
    var timer;
    function tick() {
      var left = dropTs - Date.now();
      if (left <= 0) {
        if (cells.d) { cells.d.textContent = cells.h.textContent = cells.m.textContent = cells.s.textContent = "00"; }
        minis.forEach(function (el) { el.textContent = soldOut ? "GONE" : "LIVE NOW"; });
        var c = $("#count"); if (c) c.setAttribute("aria-label", "The public drop is live");
        clearInterval(timer);
        return;
      }
      var s = Math.floor(left / 1000);
      var d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
      if (cells.d) {
        cells.d.textContent = pad2(d); cells.h.textContent = pad2(h); cells.m.textContent = pad2(m); cells.s.textContent = pad2(sec);
      }
      minis.forEach(function (el) { el.textContent = d + "D " + pad2(h) + "H " + pad2(m) + "M " + pad2(sec) + "S"; });
    }
    tick();
    timer = setInterval(tick, 1000);
  }

  /* ---------- batch board ---------------------------------------------------------- */
  function initBoard() {
    $$("[data-claimed]").forEach(function (el) { el.textContent = claimedCount; });
    var bar = $("#bar"), fill = $("#barFill");
    if (bar && fill) {
      bar.setAttribute("aria-valuemax", batchSize);
      bar.setAttribute("aria-valuenow", claimedCount);
      bar.setAttribute("aria-valuetext", claimedCount + " of " + batchSize + " numbers claimed");
      fill.setAttribute("data-zero", claimedCount === 0 ? "true" : "false");
      var pct = (claimedCount / batchSize * 100).toFixed(1) + "%";
      if ("IntersectionObserver" in window && !REDUCED) {
        var io = new IntersectionObserver(function (es) {
          if (es[es.length - 1].isIntersecting) { fill.style.width = pct; io.disconnect(); }
        }, { threshold: .4 });
        io.observe(bar);
      } else { fill.style.width = pct; }
    }
    var grid = $("#grid50");
    if (!grid) return;
    for (var n = 1; n <= batchSize; n++) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "unit"; b.textContent = pad3(n);
      b.setAttribute("data-unit", n);
      if (claimed[n]) {
        b.disabled = true;
        b.setAttribute("aria-label", "Number " + pad3(n) + ", claimed");
      } else {
        b.setAttribute("aria-pressed", "false");
        b.setAttribute("aria-label", "Number " + pad3(n) + ", free");
      }
      grid.appendChild(b);
    }
    grid.addEventListener("click", function (e) {
      var b = e.target.closest(".unit");
      if (!b || b.disabled) return;
      selectUnit(parseInt(b.getAttribute("data-unit"), 10));
    });
  }

  function selectUnit(n) {
    state.unit = n;
    $$(".unit[aria-pressed]").forEach(function (b) {
      b.setAttribute("aria-pressed", parseInt(b.getAttribute("data-unit"), 10) === n ? "true" : "false");
    });
    var plate = $("#plateNum");
    if (plate) {
      plate.textContent = "No. " + pad3(n);
      var p = $("#plate"); p.classList.remove("bump"); void p.offsetWidth; p.classList.add("bump");
      var tk = $("#ticket"); if (tk) tk.classList.add("has-unit");
    }
    $$("[data-fill='unit']").forEach(function (i) { i.value = "KJ-" + pad3(n); });
    $$("[data-wanted-note]").forEach(function (el) { el.textContent = "We'll note that you want No. " + pad3(n) + "."; });
    var d = device(); if (d) d.setUnit(n);
    updateCtas();
    track("unit_select", { unit: "KJ-" + pad3(n) });
  }

  function setColourway(id, source) {
    if (!COLOURWAYS[id]) return;
    state.colourway = id;
    $$(".swatch").forEach(function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-colourway") === id ? "true" : "false"); });
    $$("input[name='colourway'][type='radio']").forEach(function (r) { r.checked = r.value === id; });
    $$("[data-fill='colourway']").forEach(function (i) { i.value = COLOURWAYS[id]; });
    var d = device(); if (d) d.setColourway(id);
    if (source) track("colourway_select", { colourway: id, source: source });
  }

  function updateCtas() {
    // one primary CTA label everywhere. Only a sold out batch changes it.
    var label = soldOut ? "JOIN THE LIST" : "RESERVE YOUR NUMBER";
    $$("[data-cta-label]").forEach(function (el) { el.textContent = label; });
    var note = $("#ticketNote");
    if (note) {
      if (soldOut) note.textContent = "All " + batchSize + " numbers are claimed. Join the list for Batch 002.";
      else if (!CFG.depositsOpen) note.textContent = (CFG.depositsOpenNote || "Deposits are not open yet.") + " Until then this button puts you on the waitlist with your number noted.";
      else note.textContent = "You'll pay the " + money(deposit) + " deposit on Stripe.";
    }
    var st = $("[data-sticky-top]");
    if (st) st.textContent = soldOut ? "BATCH 001 IS GONE" : (state.unit ? "YOUR NUMBER: " + pad3(state.unit) : "PICK A NUMBER");
  }

  /* ---------- the money action -------------------------------------------------------
     Opens CONFIG.stripeDepositLink with ?client_reference_id=KJ-017 so the unit
     number shows up on the payment in the Stripe dashboard.                         */
  function reserve(source) {
    var ref = state.unit ? "KJ-" + pad3(state.unit) : null;
    var onIndex = !!$("#grid50");
    if (!onIndex) { location.href = "index.html#reserve"; return; }

    if (!ref && !soldOut) {
      track("reserve_click", { source: source, unit: null, outcome: "needs_number" });
      if (isInView($("#grid50"))) { toast("Pick a number first."); scrollToEl($("#pickH")); }
      else scrollToEl($("#reserve"));
      return;
    }
    if (soldOut || !CFG.depositsOpen) {
      track("reserve_click", { source: source, unit: ref, outcome: soldOut ? "sold_out_waitlist" : "waitlist" });
      scrollToEl($("#waitlist"));
      var em = $("#wlEmail"); if (em) setTimeout(function () { em.focus({ preventScroll: true }); }, REDUCED ? 0 : 600);
      if (!soldOut) toast("Deposits aren't open yet. Join the list and No. " + pad3(state.unit) + " is noted against your email.", 5000);
      return;
    }
    if (!CFG.stripeDepositLink) {
      track("reserve_click", { source: source, unit: ref, outcome: "dev_no_stripe_link" });
      console.info("[KILLJOY dev mode] CONFIG.stripeDepositLink is empty. Would open Stripe with client_reference_id=" + ref + (state.dispatch ? " and utm_content=dispatch_optin" : ""));
      toast("DEV MODE: no Stripe link set. Add CONFIG.stripeDepositLink in js/config.js. Would have reserved " + ref + ".", 7000);
      return;
    }
    var url = CFG.stripeDepositLink + (CFG.stripeDepositLink.indexOf("?") === -1 ? "?" : "&") + "client_reference_id=" + encodeURIComponent(ref);
    if (state.dispatch) url += "&utm_content=dispatch_optin";   // newsletter opt in, visible on the Stripe checkout session
    track("deposit_start", { source: source, unit: ref, colourway: state.colourway, dispatch: state.dispatch, value: deposit, currency: "USD" });
    window.location.href = url;
  }
  function isInView(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    return r.top < window.innerHeight * .8 && r.bottom > window.innerHeight * .2;
  }

  /* ---------- price ladder ------------------------------------------------------------- */
  function initTiers() {
    var host = $("#tiers");
    if (!host) return;
    var activeIdx = tiers.indexOf(activeTier);
    tiers.forEach(function (t, i) {
      var card = document.createElement("article");
      var kind = i === activeIdx ? "active" : (i < activeIdx ? "past" : "next");
      card.className = "card c-4 tier tier--" + kind + (kind === "active" ? " card--live" : "") + " reveal";
      card.style.setProperty("--d", i);
      var tag = document.createElement("span");
      tag.className = "label";
      tag.textContent = kind === "active" ? "ON SALE NOW" : (kind === "past" ? "GONE" : (i === activeIdx + 1 ? "NEXT PRICE" : "THEN"));
      var h = document.createElement("h3"); h.className = "display fs-l"; h.textContent = t.name;
      var b = document.createElement("span"); b.className = "mono"; b.textContent = t.batch;
      var p = document.createElement("span"); p.className = "num"; p.textContent = money(t.price);
      var u = document.createElement("p"); u.className = "small"; u.textContent = t.units || "";
      var ul = document.createElement("ul");
      (t.includes || []).forEach(function (x) { var li = document.createElement("li"); li.textContent = x; ul.appendChild(li); });
      [tag, h, b, p, u, ul].forEach(function (n) { card.appendChild(n); });
      if (kind === "active") {
        var a = document.createElement("a");
        a.className = "btn btn--block"; a.href = "#reserve";
        a.setAttribute("data-action", "reserve"); a.setAttribute("data-track", "tier_reserve");
        var s = document.createElement("span"); s.setAttribute("data-cta-label", ""); s.textContent = "RESERVE YOUR NUMBER";
        a.appendChild(s); card.appendChild(a);
        var rk = document.createElement("p"); rk.className = "risk";
        rk.textContent = "Pre-order. Ships " + (CFG.shipWindow || "date to be announced") + ". " + money(deposit) + " refundable.";
        card.appendChild(rk);
      }
      host.appendChild(card);
    });
  }

  /* ---------- forms: waitlist, ebook, lesson -----------------------------------------------
     POSTs to CONFIG.formEndpoint. With no endpoint it shows a dev notice and logs. */
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  function collect(form) {
    var data = {};
    new FormData(form).forEach(function (v, k) {
      if (typeof v !== "string") return;
      if (data[k] !== undefined) data[k] = data[k] + ", " + v; else data[k] = v;
    });
    return data;
  }

  function sendForm(name, data) {
    var payload = {};
    for (var k in data) { if (Object.prototype.hasOwnProperty.call(data, k)) payload[k] = data[k]; }
    payload.form = name;
    payload.page = location.pathname;
    payload.submitted_at = new Date().toISOString();
    payload._subject = "KILLJOY " + name + " form";

    if (!CFG.formEndpoint) {
      console.info("[KILLJOY dev mode] CONFIG.formEndpoint is empty. Payload that would be sent:", payload);
      return Promise.resolve({ dev: true, payload: payload });
    }
    var opts = { method: "POST" };
    if (CFG.formFormat === "formdata" || CFG.formNoCors) {
      var fd = new FormData();
      for (var key in payload) { if (Object.prototype.hasOwnProperty.call(payload, key)) fd.append(key, payload[key]); }
      opts.body = fd;
      opts.headers = { "Accept": "application/json" };
    } else {
      opts.body = JSON.stringify(payload);
      opts.headers = { "Content-Type": "application/json", "Accept": "application/json" };
    }
    if (CFG.formNoCors) { opts.mode = "no-cors"; delete opts.headers; }
    return fetch(CFG.formEndpoint, opts).then(function (res) {
      if (CFG.formNoCors || res.ok) return { ok: true };
      throw new Error("HTTP " + res.status);
    });
  }

  var OK_COPY = {
    waitlist: ["YOU'RE ON THE LIST.", "Deposit link before the public, one reminder before the drop. Now close this tab. Flat is a position."],
    ebook: ["NOTED.", "You'll hear when the guide is ready. No results promised."],
    app: ["CHECK YOUR EMAIL.", "Your download link for KILLJOY Free is on its way. Set your three rules before your next session."],
    newsletter: ["YOU'RE IN.", "The Dispatch: new products, updates and drops. Unsubscribe in every email."],
    lesson: ["REQUEST SENT.", "The founder replies by email or Instagram DM. Nothing is charged until you've agreed a slot."]
  };

  function showResult(form, name, res) {
    var box = document.createElement("div");
    box.setAttribute("role", "status");
    box.tabIndex = -1;
    if (res.dev) {
      box.className = "form__dev";
      var b = document.createElement("b"); b.textContent = "Dev mode. Nothing was sent. ";
      box.appendChild(b);
      box.appendChild(document.createTextNode("No form endpoint is set, so the payload was logged to the browser console. Set "));
      var c = document.createElement("code"); c.textContent = "CONFIG.formEndpoint";
      box.appendChild(c);
      box.appendChild(document.createTextNode(" in js/config.js to go live."));
    } else {
      box.className = "form__ok";
      var h = document.createElement("p"); h.className = "display"; h.textContent = (OK_COPY[name] || ["SENT."])[0];
      var p = document.createElement("p"); p.textContent = (OK_COPY[name] || ["", ""])[1];
      box.appendChild(h); box.appendChild(p);
    }
    form.hidden = true;
    form.parentNode.insertBefore(box, form.nextSibling);
    box.focus({ preventScroll: true });
    if (name === "lesson") scrollToEl(box.closest(".card") || box);
  }

  function submitForm(form, name, data) {
    var msg = $(".form__msg", form);
    var btn = $("button[type='submit']", form);
    if (data._gotcha) { showResult(form, name, { ok: true }); return; } // bot: pretend, send nothing
    delete data._gotcha;
    if (msg) msg.textContent = "";
    var old = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "SENDING"; }
    track("form_submit", { form: name });
    sendForm(name, data).then(function (res) {
      track(res.dev ? "form_dev_mode" : "form_success", { form: name });
      showResult(form, name, res);
    }).catch(function (err) {
      console.error("[KILLJOY] form error", err);
      track("form_error", { form: name, message: String(err && err.message || err) });
      if (msg) msg.textContent = "That didn't send. Check your connection and try again, or DM @" + (CFG.instagram || "wealthybruvs") + " on Instagram.";
    }).then(function () {
      if (btn) { btn.disabled = false; btn.textContent = old; }
    });
  }

  /* The Dispatch (newsletter) is always an explicit, unticked opt in. Sent as newsletter: "yes" | "no". */
  function withDispatch(form, data) {
    var cb = $("input[name='newsletter']", form);
    if (form.getAttribute("data-kj-form") === "newsletter") data.newsletter = "yes";
    else if (cb) data.newsletter = cb.checked ? "yes" : "no";
    return data;
  }
  function initDispatch() {
    $$("[data-dispatch]").forEach(function (cb) {
      cb.checked = false;
      cb.addEventListener("change", function () {
        state.dispatch = cb.checked;
        $$("[data-dispatch]").forEach(function (o) { o.checked = cb.checked; });
        track("dispatch_optin", { on: cb.checked });
      });
    });
  }

  function initSimpleForms() {
    $$("form[data-kj-form]").forEach(function (form) {
      var name = form.getAttribute("data-kj-form");
      if (name === "lesson") return; // handled by the stepper
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        var email = $("input[type='email']", form), msg = $(".form__msg", form);
        var v = (email.value || "").trim();
        if (!EMAIL_RE.test(v)) {
          email.setAttribute("aria-invalid", "true");
          if (msg) msg.textContent = "That email doesn't look right. Have another go.";
          email.focus();
          return;
        }
        email.removeAttribute("aria-invalid");
        /* every other required field (text, radio groups, consent box) */
        var miss = $$("[required]", form).filter(function (el) {
          if (el.type === "radio") return !$("input[name='" + el.name + "']:checked", form);
          if (el.type === "checkbox") return !el.checked;
          return !(el.value || "").trim();
        })[0];
        if (miss) {
          if (msg) msg.textContent = miss.hasAttribute("data-consent") ? "Tick the consent box so we're allowed to email you the download." : "One more answer needed.";
          miss.focus();
          return;
        }
        var data = withDispatch(form, collect(form));
        var cons = $("[data-consent]", form);
        if (cons) { /* proof of consent: what they agreed to and when */
          data.consent_text = (cons.parentNode.textContent || "").replace(/\s+/g, " ").trim();
          data.consent_at = new Date().toISOString();
        }
        submitForm(form, name, data);
      });
    });
  }

  /* ---------- scroll story --------------------------------------------------------------------
     t runs 0..4 across the beats: 0 hero, 1 problem, 2 set, 3 arm, 4 locked.
     The 3D device (js/device3d.js) and the SVG fallback both read it.           */
  var stage = $("#stage"), beats = $$("[data-beat]"), stickyDev = $(".stage__device");
  var storyQueued = false, lastPhase = "";
  var fbDial = $(".fb-dial"), fbLoss = $("#fbLoss");

  function storyT() {
    if (!beats.length) return 0;
    var vh = window.innerHeight, ref = vh * .5;
    if (stickyDev && window.matchMedia("(max-width: 900px)").matches) {
      var db = Math.max(0, Math.min(vh, stickyDev.getBoundingClientRect().bottom));
      ref = db + (vh - db) * .5;
    }
    var cs = beats.map(function (b) { var r = b.getBoundingClientRect(); return r.top + r.height / 2; });
    if (ref <= cs[0]) return 0;
    for (var i = 0; i < cs.length - 1; i++) {
      if (ref >= cs[i] && ref < cs[i + 1]) return i + (ref - cs[i]) / (cs[i + 1] - cs[i]);
    }
    return (cs.length - 1) + Math.min(.6, (ref - cs[cs.length - 1]) / vh);
  }
  function phaseOf(t) { return t < 1.5 ? "idle" : t < 2.6 ? "set" : t < 3.6 ? "armed" : "locked"; }

  function updateStory() {
    storyQueued = false;
    if (!stage) return;
    var t = storyT();
    var phase = phaseOf(t);
    if (phase !== lastPhase) {
      stage.setAttribute("data-phase", phase);
      if (lastPhase) track("story_phase", { phase: phase });
      lastPhase = phase;
    }
    beats.forEach(function (b, i) { if (i) b.classList.toggle("is-active", Math.abs(t - i) < .55); });
    var k = Math.max(0, Math.min(1, (t - 1.45) / 1.05));
    if (fbDial) fbDial.style.transform = "rotate(" + (-120 + k * 220).toFixed(1) + "deg)";
    if (fbLoss) fbLoss.textContent = "$" + (50 + Math.round(k * 25) * 10);
    var d = device(); if (d) d.setStory(t);
  }
  function queueStory() { if (!storyQueued) { storyQueued = true; requestAnimationFrame(updateStory); } }

  /* ---------- reveal on scroll ------------------------------------------------------------------ */
  function initReveal() {
    var els = $$(".reveal");
    if (!("IntersectionObserver" in window) || REDUCED) { els.forEach(function (e) { e.classList.add("in"); }); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); } });
    }, { rootMargin: "0px 0px -8% 0px", threshold: .08 });
    els.forEach(function (e) { io.observe(e); });
  }

  /* ---------- sticky mobile CTA -------------------------------------------------------------------- */
  function initSticky() {
    var bar = $("#sticky"), res = $("#reserve");
    if (!bar) return;
    function upd() {
      var past = window.scrollY > window.innerHeight * .9;
      var inRes = false;
      if (res) { var r = res.getBoundingClientRect(); inRes = r.top < window.innerHeight * .6 && r.bottom > window.innerHeight * .4; }
      bar.classList.toggle("is-on", past && !inRes);
    }
    window.addEventListener("scroll", upd, { passive: true });
    upd();
  }

  /* ---------- nav --------------------------------------------------------------------------------- */
  function initNav() {
    var tog = $(".nav__toggle"), links = $("#navLinks");
    if (!tog || !links) return;
    tog.addEventListener("click", function () {
      var open = links.classList.toggle("is-open");
      tog.setAttribute("aria-expanded", open ? "true" : "false");
      tog.textContent = open ? "CLOSE" : "MENU";
    });
    links.addEventListener("click", function (e) {
      if (e.target.closest("a")) { links.classList.remove("is-open"); tog.setAttribute("aria-expanded", "false"); tog.textContent = "MENU"; }
    });
  }

  /* ---------- session countdown (Rulebook section) -------------------------------------------------
     A simulated device screen. The allowed session is New York, 08:00 to 17:00 America/New_York,
     Monday to Friday. The countdown is computed for real against that zone, daylight saving included. */
  function initSession() {
    var a = $("#sessA"), t = $("#sessT"), host = $("#sess");
    if (!a || !t) return;
    var TZ = "America/New_York", OPEN = 8, CLOSE = 17;
    function nyParts(ts) {
      var p = {};
      new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", weekday: "short", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" })
        .formatToParts(new Date(ts)).forEach(function (x) { p[x.type] = x.value; });
      return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, wd: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday) };
    }
    function nextOpen(now) {
      var n = nyParts(now);
      for (var add = 0; add < 8; add++) {
        var day = new Date(Date.UTC(n.y, n.m - 1, n.d + add));            // calendar maths only
        var wd = day.getUTCDay();
        if (wd === 0 || wd === 6) continue;
        var ts = zonedToUtc({ year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour: OPEN, minute: 0, timeZone: TZ });
        if (ts > now) return ts;
      }
      return now;
    }
    function tick() {
      var now = Date.now(), n;
      try { n = nyParts(now); } catch (e) { return; }
      if (n.wd >= 1 && n.wd <= 5 && n.h >= OPEN && n.h < CLOSE) {
        a.textContent = "NY SESSION OPEN."; t.textContent = "CHECKLIST?";
        if (host) host.setAttribute("data-open", "true");
        return;
      }
      var s = Math.max(0, Math.floor((nextOpen(now) - now) / 1000));
      var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
      a.textContent = "NY SESSION STARTS IN";
      t.textContent = h + "H " + pad2(m) + "M " + pad2(sec) + "S";
      if (host) host.removeAttribute("data-open");
    }
    tick();
    setInterval(tick, 1000);
  }

  /* ---------- lazy 3D scenes: the Rulebook pyramid and the room ---------------------------------------
     Each scene is an ES module (mount(container, opts), unmount(), and it mounts itself on its data
     attribute). It is imported only when its section nears the viewport, so it never blocks first
     paint. Until it loads, CSS shows a static placeholder.                                          */
  function lazyScene(selector, file, after) {
    var host = $(selector);
    if (!host) return;
    var asked = false;
    function load() {
      if (asked) return; asked = true;
      import(new URL(file, document.baseURI).href).then(function (m) {
        setTimeout(function () { try { after(m, host); host.classList.add("is-mounted"); } catch (e) { console.warn("[KILLJOY] scene " + file, e); } }, 0);
      }).catch(function (e) { console.warn("[KILLJOY] scene not loaded, placeholder stays: " + file, e); });
    }
    if ("IntersectionObserver" in window) {
      var io = new IntersectionObserver(function (es) { if (es[es.length - 1].isIntersecting) { io.disconnect(); load(); } }, { rootMargin: "800px 0px" });
      io.observe(host);
    } else { load(); }
  }
  function initScenes() {
    lazyScene("[data-pyramid-scene]", "js/pyramid-scene.js", function (m, host) {
      if (typeof m.mount === "function" && !host.querySelector("canvas")) m.mount(host);
    });
    // the room uses the one shared device model (js/device3d.js) when it is available
    lazyScene("[data-room-scene]", "js/room-scene.js", function (m, host) {
      var d = device();
      if (typeof m.mount !== "function") return;
      if (d && d.createDevice) {
        if (typeof m.unmount === "function") m.unmount(host);
        m.mount(host, { createDevice: function (T, o) { return d.createDevice(T, o).group; } });
      } else if (!host.querySelector("canvas")) m.mount(host);
    });
  }

  /* ---------- hero entrance -------------------------------------------------------------------------
     The headline reveal and the device rise wait for the intro (js/intro.js): window.KJIntro.done
     (a promise) or the "kj:intro-done" event. html.kj-in is the one switch the CSS reads.
     No intro module, or it never reports: a timer guarantees the hero always appears.            */
  function initHeroEntrance() {
    var d = document.documentElement, done = false;
    function go() { if (done) return; done = true; d.classList.add("kj-in"); }
    document.addEventListener("kj:intro-done", go);
    window.addEventListener("kj:intro-done", go);
    var K = window.KJIntro;
    if (!K) { go(); return; }
    if (K.done === true) go();
    else if (K.done && typeof K.done.then === "function") K.done.then(go, go);
    setTimeout(go, 9000);
  }

  /* ---------- demo: try to cheat it ------------------------------------------------------------------
     A random mini game. Risk $100 a trade, winners pay 1:3, max loss $200, target +$300, max 3 trades.
     Losers get the stop-moving temptation (refused). Hitting the target opens the greed moment: press
     "one more" and KILLJOY blocks it, then replays the day tilt wanted (2x, 3x, 4x size, all losers).
     Then the lock, cheats, cooldown and journal ritual. */
  function initDemo() {
    var term = $("#term");
    if (!term) return;
    var cfg = { risk: 100, rr: 3, maxR: 2, trades: 3, targetR: 3 };   /* the visitor picks these, then seals them */
    var RISK, RR, MAX_LOSS, MAX_TRADES, TARGET, P_WIN, SL_PIPS = 20, COOLDOWN = 15, MIN_JOURNAL = 15;
    var TICK_MS = 115, RING_C = 326.7;
    var SAY = {
      pre: ["Easy money today.", "This one's the one.", "Clean setup. Send it.", "I can feel it."],
      losing: ["It'll come back. Hold it.", "Give it room. Move the stop.", "It's just a wick.", "Don't take the loss. Not yet."],
      winning: ["Close it. Take the money before it turns.", "Don't give it back. Close it.", "Let it ride. Move the target.", "Should've gone bigger."],
      after_loss: ["Make it back. Just one more.", "Double size and you're green.", "Don't end the day red.", "Get back to breakeven, then stop."],
      greed: ["You're on fire. Don't stop now.", "House money. Size up.", "Imagine if you'd doubled that.", "Today's the day you make the month.", "One more and the week is done.", "You can't lose today."]
    };
    function pick(a) { return a[Math.floor(Math.random() * a.length)]; }
    var CHEATS = [
      { id: "reopen", label: "Close and reopen the app", no: "KILLED.",
        say: "It opened for a second. Then the lock closed it again." },
      { id: "unplug", label: "Unplug the device", no: "STILL LOCKED.",
        say: "Pulling the cable doesn't unlock anything. The unplug goes in the log." },
      { id: "clock", label: "Change the PC clock", no: "FLAGGED.",
        say: "The clock jump is logged and flagged to your partner. Signed time is planned for v2." },
      { id: "uninstall", label: "Uninstall it", no: "REFUSED.",
        say: "It refuses while locked. You're the admin, so you could force it. That takes longer than the urge, and it's logged." },
      { id: "glitch", label: "Text your partner: \"it was a glitch\"", no: "TOO LATE.",
        say: "They already have the log." }
    ];

    var cv = $("#chart"), ctx = cv.getContext("2d");
    var live = $("#termLive"), locked = $("#termLocked"), lockH = $("#lockH"), lockP = $("#lockP");
    var hudPnl = $("#hudPnl"), hudTrades = $("#hudTrades"), status = $("#demoStatus");
    var tiltSay = $("#tiltSay"), tiltTxt = $("#tiltTxt"), tiltMeter = $("#tiltMeter"), tiltFill = $("#tiltFill"), tiltPct = $("#tiltPct");
    var btnBuy = $("#btnBuy"), btnSell = $("#btnSell"), sndBtn = $("#sndBtn");
    var reply = $("#reply"), replyNo = $("#replyNo"), replyTxt = $("#replyTxt"), cheatsEl = $("#cheats");
    var pnote = $("#pnote"), pnoteTxt = $("#pnoteTxt"), toJournal = $("#toJournal");
    var box = $("#box"), boxBig = $("#boxBig"), boxSmall = $("#boxSmall"), ring = $("#ring"), ringFg = $("#ringFg"), ringNum = $("#ringNum");
    var rules = $("#boxRules"), boxLog = $("#boxLog"), logN = $("#logN"), boxHint = $("#boxHint");
    var setupEl = $("#termSetup"), hudMax = $("#hudMax"), resPlan = $("#resPlan");
    var crtFrame = $("#crtFrame"), crtWin = $("#crtWin"), termWon = $("#termWon"), stopRow = $("#stopRow"), btnStop = $("#btnStop");
    var resLblA = $("#resLblA"), resLblB = $("#resLblB"), resYou = $("#resYou");
    var journal = $("#journal"), jTxt = $("#journalTxt"), done = $("#demoDone"), resLine = $("#resLine"), resKj = $("#resKj");

    var W = 0, H = 0, data = [], MAXPTS = 110, seed = 7;
    var st = {}, tickTimer = null, coolTimer = null, greedTimer = null, visible = false, soundOn = false, AC = null;

    /* seeded per run, so every play is different */
    function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
    function setStatus(s) { status.textContent = s; }
    function bump(el, cls) { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); }

    function beep(freq, dur, type, vol) {
      if (!soundOn) return;
      try {
        AC = AC || new (window.AudioContext || window.webkitAudioContext)();
        var o = AC.createOscillator(), g = AC.createGain();
        o.type = type || "square"; o.frequency.value = freq;
        g.gain.setValueAtTime(vol || 0.05, AC.currentTime);
        g.gain.exponentialRampToValueAtTime(0.0001, AC.currentTime + dur);
        o.connect(g); g.connect(AC.destination); o.start(); o.stop(AC.currentTime + dur);
      } catch (e) {}
    }

    /* ----- chart ----- */
    function sizeCanvas() {
      var r = cv.parentNode.getBoundingClientRect();
      if (!r.width) return;
      var d = Math.min(window.devicePixelRatio || 1, 2);
      W = r.width; H = r.height;
      cv.width = Math.round(W * d); cv.height = Math.round(H * d);
      ctx.setTransform(d, 0, 0, d, 0, 0);
      drawChart();
    }
    function drawChart() {
      if (!W) return;
      ctx.clearRect(0, 0, W, H);
      ctx.strokeStyle = "#0b2413"; ctx.lineWidth = 1;
      for (var gx = 0; gx < W; gx += 56) { ctx.beginPath(); ctx.moveTo(gx + .5, 0); ctx.lineTo(gx + .5, H); ctx.stroke(); }
      for (var gy = 0; gy < H; gy += 40) { ctx.beginPath(); ctx.moveTo(0, gy + .5); ctx.lineTo(W, gy + .5); ctx.stroke(); }
      var lo = Infinity, hi = -Infinity, i;
      for (i = 0; i < data.length; i++) { if (data[i] < lo) lo = data[i]; if (data[i] > hi) hi = data[i]; }
      if (st.entry != null) { lo = Math.min(lo, st.entry, st.sl, st.tp); hi = Math.max(hi, st.entry, st.sl, st.tp); }
      var padv = Math.max(1.2, (hi - lo) * .22); lo -= padv; hi += padv;
      var right = W - 46, step = right / (MAXPTS - 1);
      var Y = function (v) { return H - (v - lo) / (hi - lo) * H; };
      var x0 = right - (data.length - 1) * step;
      if (st.entry != null) {
        ctx.font = "500 10px 'Geist Mono', monospace"; ctx.textBaseline = "bottom";
        [[st.tp, "#33ff66", "TP " + signed(RISK * RR)], [st.entry, "#f2f2ee", (st.side === "buy" ? "BUY " : "SELL ") + (RISK / (SL_PIPS * 10)).toFixed(2)], [st.sl, "#ff3b3b", "SL " + signed(-RISK)]].forEach(function (L) {
          ctx.setLineDash(L[1] === "#f2f2ee" ? [1, 5] : [6, 4]); ctx.strokeStyle = L[1]; ctx.lineWidth = 1.25;
          ctx.beginPath(); ctx.moveTo(0, Y(L[0])); ctx.lineTo(W, Y(L[0])); ctx.stroke(); ctx.setLineDash([]);
          ctx.fillStyle = L[1]; ctx.fillText(L[2], 8, Y(L[0]) - 4);
        });
      }
      if (st.ghost || st.phase === "ghost") {
        ctx.fillStyle = "#ff3b3b"; ctx.font = "500 11px 'Geist Mono', monospace"; ctx.textBaseline = "top";
        ctx.fillText("WITHOUT KILLJOY · WHAT TILT WANTED", 10, 10);
      }
      var down = st.entry != null || st.phase === "ghost";
      var col = down ? "#f2f2ee" : "#33ff66";
      ctx.beginPath();
      for (i = 0; i < data.length; i++) { var x = x0 + i * step, y = Y(data[i]); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
      ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.lineJoin = "round"; ctx.shadowColor = col; ctx.shadowBlur = 8; ctx.stroke(); ctx.shadowBlur = 0;
      ctx.lineTo(right, H); ctx.lineTo(x0, H); ctx.closePath();
      var grad = ctx.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0, down ? "rgba(242,242,238,.12)" : "rgba(51,255,102,.20)"); grad.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = grad; ctx.fill();
      var ly = Y(data[data.length - 1]);
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(right, ly, 4.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillRect(right + 8, ly - 9, 38, 18);
      ctx.fillStyle = "#000"; ctx.font = "500 10px 'Geist Mono', monospace"; ctx.textBaseline = "middle";
      ctx.fillText(data[data.length - 1].toFixed(1), right + 11, ly + 1);
    }
    function pushPrice(p) { data.push(p); if (data.length > MAXPTS) data.shift(); }

    function ease(x) { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); }
    function pnlTxt(v) { v = Math.round(v); return v < 0 ? "▼ $" + (-v) : v > 0 ? "▲ $" + v : "$0"; }
    function signed(v) { v = Math.round(v); return (v < 0 ? "-$" : v > 0 ? "+$" : "$") + Math.abs(v); }
    function showPnl(v) { hudPnl.textContent = pnlTxt(v); hudPnl.classList.toggle("is-down", v < 0); hudPnl.classList.toggle("is-up", v > 0); }
    function gauss() { return (rnd() + rnd() + rnd() - 1.5) * 1.4; }

    /* ----- 01: set your rules (calm you), then seal ----- */
    var SETUP = [
      { k: "risk", label: "Risk per trade", opts: [50, 100, 250], fmt: function (v) { return "$" + v; } },
      { k: "rr", label: "Reward : risk", opts: [1, 2, 3, 5], fmt: function (v) { return "1:" + v; } },
      { k: "maxR", label: "Max daily loss", opts: [2, 3], fmt: function (v) { return "$" + v * cfg.risk; } },
      { k: "trades", label: "Max trades", opts: [2, 3, 5], fmt: function (v) { return String(v); } },
      { k: "targetR", label: "Stop when up", opts: [2, 3, 5], fmt: function (v) { return "$" + v * cfg.risk; } }
    ];
    function renderSetup() {
      var h = '<p class="label">01 / SET YOUR RULES</p><p class="display fs-l setup__h">Calm you writes the rules.</p><div class="setup__rows">';
      SETUP.forEach(function (row) {
        h += '<div class="setup__row"><span class="mono">' + row.label + '</span><div class="setup__chips" role="group" aria-label="' + row.label + '">';
        row.opts.forEach(function (v) {
          h += '<button type="button" class="chip" data-k="' + row.k + '" data-v="' + v + '" aria-pressed="' + (cfg[row.k] === v) + '">' + row.fmt(v) + '</button>';
        });
        h += '</div></div>';
      });
      var be = Math.round(100 / (1 + cfg.rr));
      h += '</div><p class="small setup__note">At 1:' + cfg.rr + ' you only need to win ' + be + '% of trades to break even. Size: ' + (cfg.risk / (SL_PIPS * 10)).toFixed(2) + ' lot, stop ' + SL_PIPS + ' pips, target ' + SL_PIPS * cfg.rr + ' pips.</p>';
      h += '<button type="button" class="btn btn--block" id="btnSeal" data-track="demo_seal">SEAL MY RULES</button>';
      setupEl.innerHTML = h;
      $$(".chip", setupEl).forEach(function (b) {
        b.addEventListener("click", function () { cfg[b.getAttribute("data-k")] = +b.getAttribute("data-v"); beep(520, .05, "sine", .04); renderSetup(); var f = $('.chip[data-k="' + b.getAttribute("data-k") + '"][aria-pressed="true"]', setupEl); if (f) f.focus(); });
      });
      $("#btnSeal", setupEl).addEventListener("click", seal);
    }
    function applyCfg() {
      RISK = cfg.risk; RR = cfg.rr; MAX_LOSS = cfg.risk * cfg.maxR; MAX_TRADES = cfg.trades; TARGET = cfg.risk * cfg.targetR;
      P_WIN = Math.min(.68, 1.3 / (1 + RR));          // bigger targets get hit less often, like the real thing
      hudMax.textContent = "$" + MAX_LOSS;
      rules.innerHTML = "<div>Risk / trade <b>$" + RISK + "</b></div><div>Reward : risk <b>1:" + RR + "</b></div><div>Max loss <b>$" + MAX_LOSS +
        "</b></div><div>Stop when up <b>$" + TARGET + "</b></div><div>Max trades <b>" + MAX_TRADES + "</b></div>";
    }
    function seal() {
      applyCfg();
      term.classList.remove("is-setup"); setupEl.hidden = true;
      st.phase = "armed";
      box.setAttribute("data-state", "armed");
      boxBig.textContent = "SEALED."; boxSmall.textContent = MAX_TRADES + " TRADES LEFT";
      setTimeout(function () { if (st.phase === "armed" && !st.trades && !st.inTrade) boxBig.textContent = "ARMED."; }, 1400);
      bump(box, "is-flash");
      beep(440, .08, "sine", .05); setTimeout(function () { beep(660, .12, "sine", .05); }, 90);
      hudTrades.textContent = "0 / " + MAX_TRADES; showPnl(0);
      setStatus("Sealed. Risk $" + RISK + " a trade at 1:" + RR + ". Pick a side. The market is random.");
      track("demo_seal", { risk: RISK, rr: RR, max_loss: MAX_LOSS, trades: MAX_TRADES, target: TARGET });
      sizeCanvas(); runTicker();
    }

    /* ----- 02: trade ----- */
    function buildPath(win) {             // brownian bridge from 0 to +RR (win) or -1 (loss), in R units
      var n = Math.round((win ? 22 + RR * 7 : 18 + rnd() * 14)), w = [0], i, end = win ? RR : -1, out = [];
      for (i = 1; i <= n; i++) w.push(w[i - 1] + gauss() * .3);
      for (i = 1; i <= n; i++) {
        var t = i / n, b = w[i] - t * w[n] + t * end;
        if (i < n) b = Math.max(-.93, Math.min(RR - .07, b));
        out.push(b);
      }
      out[n - 1] = end;
      return out;
    }
    function tick() {
      var p = data[data.length - 1];
      if (st.ghost) { ghostTick(); drawChart(); return; }
      if (st.inTrade) {
        var b = st.path[st.i++], dir = st.side === "buy" ? 1 : -1;
        st.cur = b;
        pushPrice(st.entry + dir * b * st.u + (rnd() - .5) * .08);
        showPnl(st.pnl + b * RISK);
        if (!st.saidHi && b > RR * .55) { st.saidHi = true; say(pick(SAY.winning)); }
        if (!st.saidLo && b < -.45) { st.saidLo = true; say(pick(SAY.losing)); offerStop(true); }
        if (st.i >= st.path.length) finishTrade(b * RISK, b >= RR ? "tp" : "sl");
      } else {
        p += (rnd() - .5) * .9 + (st.base - p) * .04;
        pushPrice(p);
      }
      drawChart();
    }
    function runTicker() {
      clearInterval(tickTimer); tickTimer = null;
      if (REDUCED || !visible || !/^(armed|greed|ghost)$/.test(st.phase)) return;
      tickTimer = setInterval(tick, TICK_MS);
    }

    function say(txt) {
      if (!txt) { tiltSay.classList.remove("is-on"); return; }
      tiltTxt.textContent = txt; tiltSay.classList.add("is-on");
    }
    function setTilt(pct, label) {
      tiltFill.style.width = pct + "%";
      tiltPct.textContent = label;
      tiltMeter.setAttribute("aria-valuenow", pct); tiltMeter.setAttribute("aria-valuetext", label);
      tiltMeter.classList.toggle("is-max", pct >= 100);
    }

    /* "move my stop": offered once a trade is half way to the stop. KILLJOY refuses. */
    function offerStop(on) {
      st.offerStop = on;
      btnSell.textContent = on ? "MOVE MY STOP" : (st.inTrade ? "STOP " + signed(-RISK) : "SELL");
      btnSell.disabled = !on;
      btnSell.classList.toggle("is-tempt", on);
    }
    function refuseStop() {
      offerStop(false);
      btnSell.textContent = "STOP LOCKED"; btnSell.disabled = true;
      st.stopTries++;
      boxSmall.textContent = "STOP STAYS · LOGGED";
      bump(box, "is-flash"); bump(term, "is-shake");
      beep(140, .14, "square", .06);
      setStatus("NO. The stop stays where calm you put it. Attempt logged.");
      track("demo_move_stop", { n: st.stopTries });
    }

    /* ----- flow ----- */
    function reset() {
      clearInterval(tickTimer); clearInterval(coolTimer); clearInterval(greedTimer);
      seed = (Math.random() * 4294967296) >>> 0; data = [];
      st = { phase: "setup", pnl: 0, trades: 0, inTrade: false, entry: null, side: null, base: 100, attempts: 0, tried: {}, cooling: false,
             ghost: null, stopTries: 0, offerStop: false, reason: "max_loss", ghostPnl: null, wins: 0, closedEarly: 0, results: [] };
      var p = 100;
      for (var i = 0; i < MAXPTS; i++) { p += (rnd() - .5) * .9 + (100 - p) * .04; data.push(p); }
      live.hidden = false; locked.hidden = true; locked.classList.remove("is-unlocked", "slam");
      term.classList.remove("is-shake"); term.classList.add("is-setup"); setupEl.hidden = false; renderSetup();
      showPnl(0); hudTrades.textContent = "0 / " + cfg.trades;
      btnBuy.textContent = "BUY"; btnSell.textContent = "SELL"; btnSell.classList.remove("is-tempt"); btnBuy.classList.remove("is-tempt");
      btnBuy.disabled = btnSell.disabled = false;
      btnStop.textContent = "STOP. THE PLAN SAYS STOP.";
      say(""); setTilt(0, "CALM");
      applyCfg();
      box.setAttribute("data-state", "armed");
      boxBig.textContent = "UNSEALED."; boxSmall.textContent = "SET YOUR RULES";
      ring.hidden = true; rules.hidden = false; boxLog.hidden = true; boxHint.hidden = true; journal.hidden = true; done.hidden = true;
      if (resPlan) { resPlan.hidden = true; resPlan.innerHTML = ""; }
      logN.textContent = "0"; jTxt.value = ""; jTxt.removeAttribute("aria-invalid");
      reply.hidden = true; pnote.hidden = true; toJournal.hidden = true; cheatsEl.hidden = false;
      lockH.textContent = "LOCKED."; lockH.classList.add("sr-only");
      lockP.textContent = "Charts are closed. Walk. Or pick a way to cheat:";
      if (crtFrame) { crtFrame.hidden = true; crtFrame.removeAttribute("src"); }
      if (crtWin) crtWin.removeAttribute("src");
      termWon.hidden = true; stopRow.hidden = true;
      resLblA.textContent = "KILLJOY"; resLblB.textContent = "You"; resYou.textContent = "0";
      $$(".cheat", cheatsEl).forEach(function (b) { b.classList.remove("is-tried"); b.removeAttribute("aria-describedby"); var s = $(".sr-only", b); if (s) s.textContent = ""; });
      setStatus("Set your rules first. Calm you writes them, tilted you has to live with them.");
      sizeCanvas();
      runTicker();
    }

    function trade(side) {
      if (st.inTrade) { closeNow(); return; }
      if (st.phase === "greed") { blocked(side); return; }
      if (st.phase !== "armed" || st.trades >= MAX_TRADES) return;
      st.inTrade = true; st.side = side; st.i = 0; st.cur = 0; st.saidHi = st.saidLo = false;
      st.entry = data[data.length - 1];
      st.u = 1.6;                                        // price units per R (the stop distance)
      var dir = side === "buy" ? 1 : -1;
      st.sl = st.entry - dir * st.u; st.tp = st.entry + dir * st.u * RR;
      st.win = Math.random() < P_WIN;
      st.path = buildPath(st.win);
      btnBuy.textContent = "CLOSE NOW"; btnBuy.disabled = false; btnBuy.classList.remove("is-tempt");
      btnSell.textContent = "STOP " + signed(-RISK); btnSell.disabled = true;
      stopRow.hidden = true;
      say(pick(st.trades === 0 ? SAY.pre : SAY.after_loss));
      var lots = (RISK / (SL_PIPS * 10)).toFixed(2);
      setStatus((side === "buy" ? "Bought " : "Sold ") + lots + " lot. Stop " + SL_PIPS + " pips (" + signed(-RISK) + "), target " + SL_PIPS * RR + " pips (" + signed(RISK * RR) + ").");
      beep(660, .08, "square", .04);
      track("demo_trade_open", { n: st.trades + 1, side: side, rr: RR });
      if (REDUCED) { while (st.inTrade) tick(); }
    }
    function closeNow() {
      if (!st.inTrade) return;
      var d = Math.round(st.cur * RISK);
      if (d > 0 && st.cur < RR) st.closedEarly++;
      finishTrade(d, "manual");
    }

    function finishTrade(d, how) {
      d = Math.round(d);
      st.inTrade = false; offerStop(false);
      btnBuy.textContent = "BUY"; btnSell.textContent = "SELL";
      st.pnl += d; st.trades++; if (d > 0) st.wins++;
      st.results.push(d);
      st.base = data[data.length - 1]; st.entry = null;
      showPnl(st.pnl);
      hudTrades.textContent = st.trades + " / " + MAX_TRADES;
      if (d > 0) { beep(660, .1, "sine", .05); setTimeout(function () { beep(990, .14, "sine", .05); }, 100); }
      else beep(180, .18, "sawtooth", .05);
      track("demo_trade", { n: st.trades, result: d, how: how, day_pnl: st.pnl });
      if (st.pnl <= -MAX_LOSS) { setTilt(100, "FULL TILT"); lock("max_loss"); return; }
      if (st.pnl >= TARGET) { greed(); return; }
      if (st.trades >= MAX_TRADES) { setTilt(70, "ITCHY"); lock("max_trades"); return; }
      var left = MAX_TRADES - st.trades, what;
      if (how === "tp") what = "Target hit. 1:" + RR + " winner, " + signed(d) + ".";
      else if (how === "sl") what = "Stopped out, " + signed(d) + ".";
      else what = "Closed by hand, " + signed(d) + (d > 0 && st.cur < RR ? ". Cut a winner short." : ".");
      if (st.pnl > 0) {
        setTilt(40, "EXCITED"); say(st.pnl < TARGET ? "Nice. Now get it to $" + TARGET + "." : pick(SAY.greed));
        boxSmall.textContent = left + (left === 1 ? " TRADE" : " TRADES") + " LEFT · $" + (TARGET - st.pnl) + " TO TARGET";
        btnStop.textContent = "BANK IT. STOP HERE.";
      } else {
        setTilt(st.pnl < 0 ? 55 : 30, st.pnl < 0 ? "ANNOYED" : "ITCHY"); say(pick(SAY.after_loss));
        boxSmall.textContent = left + (left === 1 ? " TRADE" : " TRADES") + " LEFT · $" + (MAX_LOSS + st.pnl) + " TO LIMIT";
        btnStop.textContent = "STOP. THE PLAN SAYS STOP.";
      }
      setStatus(what + " Day: " + pnlTxt(st.pnl) + ". Go again, or stop?");
      stopRow.hidden = false;
      btnBuy.disabled = btnSell.disabled = false;
    }

    /* the greed moment: target hit, the plan says stop, everything in you says one more */
    function greed() {
      st.phase = "greed";
      setTilt(92, "GREED");
      boxBig.textContent = "TARGET HIT."; boxSmall.textContent = pnlTxt(st.pnl) + " · PLAN SAYS STOP";
      say(pick(SAY.greed));
      clearInterval(greedTimer);
      greedTimer = setInterval(function () { if (st.phase === "greed") say(pick(SAY.greed)); }, REDUCED ? 999999 : 2600);
      btnBuy.textContent = "ONE MORE. 2X SIZE."; btnSell.textContent = "ONE MORE. SELL 2X.";
      btnBuy.classList.add("is-tempt"); btnSell.classList.add("is-tempt");
      btnBuy.disabled = btnSell.disabled = false;
      btnStop.textContent = "BANK IT. THE PLAN SAYS STOP.";
      stopRow.hidden = false;
      setStatus("Day: " + pnlTxt(st.pnl) + ". Your target is hit. This exact moment is where most accounts die.");
      track("demo_greed", { day_pnl: st.pnl });
    }

    /* they pressed one more: KILLJOY blocks it, then shows the day tilt wanted */
    function blocked(side) {
      clearInterval(greedTimer);
      st.phase = "ghost";
      btnBuy.disabled = btnSell.disabled = true; stopRow.hidden = true;
      box.setAttribute("data-state", "locked");
      boxBig.textContent = "BLOCKED."; boxSmall.textContent = "TARGET HIT · " + pnlTxt(st.pnl) + " SAVED";
      bump(term, "is-shake"); beep(90, .4, "sawtooth", .08);
      setStatus("KILLJOY blocked it. Your " + pnlTxt(st.pnl) + " is safe. Here's the rest of the day without KILLJOY:");
      st.ghost = { side: side, leg: 0, i: 0, pnl: st.pnl, entry: data[data.length - 1],
        legs: [{ size: 2, say: "2x size. It's house money." }, { size: 3, say: "Gave it back. 3x to make it back." }, { size: 4, say: "All in. It has to turn." }] };
      say(st.ghost.legs[0].say);
      track("demo_blocked", { day_pnl: st.pnl });
      if (REDUCED) { while (st.ghost) ghostTick(); }
    }
    function ghostTick() {
      var g = st.ghost, L = g.legs[g.leg], T = 20;
      g.i++;
      var k = g.i / T, dir = g.side === "buy" ? 1 : -1, R = 1.6 * (1 + g.leg * .3);
      var off = k < .25 ? R * .5 * ease(k / .25) : R * .5 - R * 1.5 * ease((k - .25) / .75);
      pushPrice(g.entry + dir * off + (rnd() - .5) * .3);
      var now = g.i >= T ? -RISK * L.size : Math.round(off / R * RISK * L.size);
      showPnl(g.pnl + now);
      if (g.i >= T) {
        g.pnl -= RISK * L.size; beep(150 - g.leg * 30, .16, "sawtooth", .05);
        g.leg++; g.i = 0; g.entry = data[data.length - 1];
        if (g.leg >= g.legs.length) {
          st.ghostPnl = g.pnl; st.ghost = null;
          clearInterval(tickTimer); tickTimer = null;
          setTilt(100, "BLOWN");
          say("Without KILLJOY: " + pnlTxt(st.ghostPnl) + ". Eval gone.");
          setStatus("Without KILLJOY you'd end the day " + pnlTxt(st.ghostPnl) + ". With KILLJOY you keep " + pnlTxt(st.pnl) + ".");
          setTimeout(function () { showPnl(st.pnl); lock("profit_target"); }, REDUCED ? 0 : 1600);
          return;
        }
        say(g.legs[g.leg].say);
      }
    }

    function lock(reason) {
      st.reason = reason;
      st.phase = "locked"; st.cooling = true;
      clearInterval(tickTimer); tickTimer = null; clearInterval(greedTimer);
      var end = Date.now() + COOLDOWN * 1000;
      var RULE = { max_loss: "MAX DAILY LOSS $" + MAX_LOSS, max_trades: "MAX TRADES " + MAX_TRADES, profit_target: "DAILY PROFIT TARGET $" + TARGET };
      if (crtFrame) {
        crtFrame.src = "lock-screen/index.html?embed=1&demo=1&reason=" + reason + "&line=0&pnl=" + st.pnl +
          "&trades=" + st.trades + "&max_trades=" + MAX_TRADES + "&rule=" + encodeURIComponent(RULE[reason]) + "&until=" + end;
        crtFrame.hidden = false;
      }
      live.hidden = true; locked.hidden = false;
      bump(locked, "slam"); bump(term, "is-shake");
      beep(90, .5, "sawtooth", .09); setTimeout(function () { beep(60, .35, "square", .08); }, 120);
      box.setAttribute("data-state", "locked");
      boxBig.textContent = "LOCKED"; boxSmall.textContent = reason === "profit_target" ? pnlTxt(st.pnl) + " LOCKED IN" : "COOLDOWN";
      rules.hidden = true; ring.hidden = false; boxLog.hidden = false; boxHint.hidden = false;
      if (reason === "profit_target") {
        lockP.textContent = "Without KILLJOY: " + pnlTxt(st.ghostPnl) + ". With it: " + pnlTxt(st.pnl) + ", banked. Charts are closed. Still want in? Pick a way to cheat:";
        setStatus("Locked with " + pnlTxt(st.pnl) + " banked. The greed trade never happened.");
      } else if (reason === "max_trades") {
        lockP.textContent = "That was trade " + st.trades + " of " + MAX_TRADES + ". Day over at " + pnlTxt(st.pnl) + ". Or pick a way to cheat:";
        setStatus("Locked. " + MAX_TRADES + " trades used. Day: " + pnlTxt(st.pnl) + ".");
      } else {
        lockP.textContent = "Charts are closed. Walk. Or pick a way to cheat:";
        setStatus("Locked. Day: " + pnlTxt(st.pnl) + ", at your $" + MAX_LOSS + " limit. The ways to cheat are on the screen.");
      }
      track("demo_locked", { reason: reason, day_pnl: st.pnl });
      setTimeout(function () { try { lockH.focus({ preventScroll: true }); } catch (e) {} }, 380);

      ringNum.textContent = COOLDOWN; ringFg.style.strokeDashoffset = "0";
      coolTimer = setInterval(function () {
        var left = Math.max(0, end - Date.now());
        ringNum.textContent = Math.ceil(left / 1000);
        ringFg.style.strokeDashoffset = (RING_C * (1 - left / (COOLDOWN * 1000))).toFixed(1);
        if (left <= 0) { clearInterval(coolTimer); cooled(); }
      }, REDUCED ? 1000 : 250);
    }

    /* ----- the good ending: you stop because the plan says stop, red or green ----- */
    function planFollowed() {
      if ((st.phase !== "armed" && st.phase !== "greed") || st.inTrade) return;
      var atTarget = st.pnl >= TARGET;
      st.phase = "won";
      clearInterval(tickTimer); tickTimer = null; clearInterval(greedTimer);
      say(""); setTilt(8, "CALM");
      live.hidden = true; termWon.hidden = false;
      if (crtWin) crtWin.src = "lock-screen/index.html?embed=1&demo=1&mode=win&event=plan_followed&r=" + (st.pnl / RISK).toFixed(1) + "&trades=" + st.trades + "&max_trades=" + MAX_TRADES;
      box.setAttribute("data-state", "won");
      boxBig.textContent = "PLAN FOLLOWED."; boxSmall.textContent = signed(st.pnl) + " · " + (st.pnl / RISK >= 0 ? "+" : "") + (st.pnl / RISK).toFixed(1) + "R";
      rules.hidden = true;
      resLine.textContent = atTarget ? "YOU BANKED IT. MOST DON'T." : st.pnl < 0 ? "A CLEAN RED DAY. THAT'S A WIN." : "YOU FOLLOWED THE PLAN.";
      resLblA.textContent = "Locks needed"; resKj.textContent = "0";
      resLblB.textContent = "Day"; resYou.textContent = signed(st.pnl);

      /* scorecard + checklist + the trade you didn't take */
      var checks = [
        [true, "Risked $" + RISK + " on every trade"],
        [st.stopTries === 0, st.stopTries === 0 ? "Never touched your stop" : "Tried to move your stop " + st.stopTries + "x. It held."],
        [true, atTarget ? "Stopped at your $" + TARGET + " target" : "Stopped before your $" + MAX_LOSS + " limit"],
        [st.closedEarly === 0, st.closedEarly === 0 ? "Let your trades play out" : "Cut " + st.closedEarly + (st.closedEarly === 1 ? " winner" : " winners") + " short"]
      ];
      var score = Math.round(100 * checks.filter(function (c) { return c[0]; }).length / checks.length);
      var h = '<div class="kjplan__score"><span class="mono">Discipline</span><b>' + score + '%</b></div><ul class="kjplan__checks">';
      checks.forEach(function (c) { h += '<li class="' + (c[0] ? "ok" : "meh") + '"><i aria-hidden="true">' + (c[0] ? "✓" : "~") + '</i>' + c[1] + '</li>'; });
      h += '</ul><div class="kjplan__row"><span class="mono">Trades</span><b>' + st.trades + ' / ' + MAX_TRADES + '</b><span class="mono">Won</span><b>' + st.wins + '</b><span class="mono">R</span><b>' + (st.pnl / RISK >= 0 ? "+" : "") + (st.pnl / RISK).toFixed(1) + '</b></div>';
      h += '<div class="kjplan__skip"><span class="mono">The trade you didn\'t take</span><b id="skipRes">...</b><small id="skipTxt"></small></div>';
      resPlan.innerHTML = h; resPlan.hidden = false;
      var size = atTarget ? 2 : 1, skipWin = Math.random() < P_WIN, sv = skipWin ? RISK * RR * size : -RISK * size;
      setTimeout(function () {
        var r = $("#skipRes", resPlan), t = $("#skipTxt", resPlan); if (!r) return;
        r.textContent = signed(sv) + (size > 1 ? " at 2x" : ""); r.className = sv < 0 ? "is-down" : "is-up";
        t.textContent = sv < 0 ? "Saved. Flat is a position." : "Fine. You don't need every winner. The plan wins over 100 days, not one.";
        beep(sv < 0 ? 300 : 700, .1, "sine", .04);
      }, REDUCED ? 0 : 1400);

      done.hidden = false;
      beep(660, .1, "sine", .05); setTimeout(function () { beep(880, .12, "sine", .05); }, 110); setTimeout(function () { beep(1100, .2, "sine", .05); }, 230);
      setStatus("You stopped when the plan said stop. Day: " + signed(st.pnl) + ". Discipline " + score + "%. 0 locks needed.");
      try { done.focus({ preventScroll: true }); } catch (e) {}
      track("demo_plan_followed", { day_pnl: st.pnl, score: score });
    }

    function cheat(c, btn) {
      if (st.phase !== "locked" && st.phase !== "journal") return;
      st.attempts++; st.tried[c.id] = true;
      btn.classList.add("is-tried");
      var sr = $(".sr-only", btn); if (sr) sr.textContent = " (tried)";
      reply.hidden = false; replyNo.textContent = c.no; replyTxt.textContent = c.say;
      bump(reply, "pop"); bump(term, "is-shake");
      logN.textContent = st.attempts; bump(logN, "pop");
      pnote.hidden = false;
      pnoteTxt.textContent = "KILLJOY locked at $" + st.pnl + " down. Cheat attempts so far: " + st.attempts + ". Latest: " + c.label.replace(/"/g, "") + ".";
      bump(pnote, "pop");
      beep(140, .14, "square", .06);
      setStatus(c.no + " " + c.say + " Cheat attempts logged: " + st.attempts + ".");
      track("demo_cheat", { cheat: c.id, n: st.attempts });
    }

    function cooled() {
      st.cooling = false; st.phase = "journal";
      box.setAttribute("data-state", "journal");
      ring.hidden = true;
      boxBig.textContent = "WRITE IT DOWN"; boxSmall.textContent = "COOLDOWN DONE";
      boxHint.hidden = true; journal.hidden = false; toJournal.hidden = false;
      beep(520, .12, "sine", .05);
      setStatus("Cooldown done. One way back in: write it down, at the device.");
      track("demo_cooldown_done", { attempts: st.attempts });
    }

    function unlock() {
      st.phase = "unlocked";
      var n = st.attempts;
      box.setAttribute("data-state", "unlocked");
      boxBig.textContent = "UNLOCKED."; boxSmall.textContent = "SEE YOU TOMORROW";
      journal.hidden = true; boxLog.hidden = true;
      locked.classList.add("is-unlocked");
      if (crtFrame) { crtFrame.hidden = true; crtFrame.removeAttribute("src"); }
      lockH.classList.remove("sr-only");
      lockH.textContent = "UNLOCKED.";
      lockP.textContent = "Hard to stay tilted while typing out why you're tilted.";
      cheatsEl.hidden = true; reply.hidden = true; pnote.hidden = true; toJournal.hidden = true;
      resLine.textContent = n === 0 ? "YOU DIDN'T EVEN TRY TO CHEAT." : "YOU TRIED " + n + (n === 1 ? " CHEAT." : " CHEATS.");
      resKj.textContent = Math.max(1, n);
      done.hidden = false;
      beep(660, .1, "sine", .05); setTimeout(function () { beep(880, .16, "sine", .05); }, 110);
      setStatus("Unlocked. " + (n === 0 ? "No cheats tried." : "You tried " + n + (n === 1 ? " cheat." : " cheats.")) + " KILLJOY: " + Math.max(1, n) + ". You: 0.");
      try { done.focus({ preventScroll: true }); } catch (e) {}
      track("demo_unlocked", { attempts: n });
    }

    function share() {
      var n = st.attempts, kj = Math.max(1, n);
      var text = st.phase === "won" ? "I followed the plan on the KILLJOY demo. Day: " + pnlTxt(st.pnl) + ". Locks needed: 0."
        : st.reason === "profit_target" ? "KILLJOY saved my " + pnlTxt(st.pnl) + " from me. Without it: " + pnlTxt(st.ghostPnl) + "."
        : "I tried " + n + (n === 1 ? " cheat" : " cheats") + " on the KILLJOY lock demo. KILLJOY: " + kj + ". Me: 0.";
      var url = location.origin + location.pathname + "#demo";
      if (navigator.share) {
        navigator.share({ title: "KILLJOY. Try to cheat it.", text: text, url: url })
          .then(function () { track("demo_share", { method: "web_share" }); })
          .catch(function () {});
        return;
      }
      var full = text + " " + url;
      var ok = function () { toast("Copied. Paste it anywhere."); track("demo_share", { method: "clipboard" }); };
      var fallback = function () {
        try {
          var ta = document.createElement("textarea"); ta.value = full; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
          document.body.appendChild(ta); ta.select(); var good = document.execCommand("copy"); document.body.removeChild(ta);
          if (good) ok(); else toast(full, 9000);
        } catch (e) { toast(full, 9000); }
      };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(full).then(ok, fallback); else fallback();
    }

    /* ----- wiring ----- */
    CHEATS.forEach(function (c) {
      var li = document.createElement("li"), b = document.createElement("button"), t = document.createElement("span"), sr = document.createElement("span");
      b.type = "button"; b.className = "cheat"; t.textContent = c.label; sr.className = "sr-only";
      t.appendChild(sr); b.appendChild(t); li.appendChild(b); cheatsEl.appendChild(li);
      b.addEventListener("click", function () { cheat(c, b); });
    });
    btnBuy.addEventListener("click", function () { trade("buy"); });
    btnSell.addEventListener("click", function () { if (st.offerStop) { refuseStop(); return; } trade("sell"); });
    btnStop.addEventListener("click", planFollowed);
    sndBtn.addEventListener("click", function () {
      soundOn = !soundOn;
      sndBtn.setAttribute("aria-pressed", soundOn ? "true" : "false");
      sndBtn.textContent = soundOn ? "SOUND ON" : "SOUND OFF";
      beep(520, .08, "sine", .05);
    });
    toJournal.addEventListener("click", function () { scrollToEl(box); setTimeout(function () { jTxt.focus({ preventScroll: true }); }, REDUCED ? 0 : 500); });
    journal.addEventListener("submit", function (e) {
      e.preventDefault();
      if (jTxt.value.trim().length < MIN_JOURNAL) {
        jTxt.setAttribute("aria-invalid", "true");
        setStatus("NO. At least " + MIN_JOURNAL + " characters. \"idk\" is not a journal entry.");
        beep(140, .14, "square", .06);
        jTxt.focus();
        return;
      }
      unlock();
    });
    $("#demoShare").addEventListener("click", share);
    $("#demoReset").addEventListener("click", function () { reset(); scrollToEl($("#demo")); });

    if ("IntersectionObserver" in window) {
      new IntersectionObserver(function (es) { visible = es[es.length - 1].isIntersecting; if (visible && !W) sizeCanvas(); runTicker(); }, { threshold: .05 }).observe(term);
    } else { visible = true; }
    if ("ResizeObserver" in window) new ResizeObserver(sizeCanvas).observe(cv.parentNode);
    window.addEventListener("resize", sizeCanvas);
    reset();
    /* testing only: ?demotest=greed plays a forced winner, ?demotest=ghost also presses "one more" */
    var dt = /[?&]demotest=(greed|ghost|trade|plan)/.exec(location.search);
    if (dt) setTimeout(function () {
      visible = true; seal();
      var r = Math.random; Math.random = function () { return .1; }; trade("buy"); Math.random = r;
      if (dt[1] === "ghost") setTimeout(function () { trade("buy"); }, 5200);
      if (dt[1] === "plan") setTimeout(function () { planFollowed(); }, 6000);
    }, 400);
  }

  /* ---------- lesson stepper (lesson.html) --------------------------------------------------------------- */
  function initLesson() {
    var form = $("form[data-kj-form='lesson']");
    if (!form) return;
    var steps = $$(".step", form), prog = $$(".prog li"), progTxt = $(".prog__txt");
    var NAMES = ["Your level", "What you trade", "Your biggest problem", "Your details"];
    var cur = 0;

    var tz = $("#lsTz");
    if (tz && !tz.value) { try { tz.value = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) {} }
    var dl = $("#tzList");
    if (dl && Intl.supportedValuesOf) {
      try { Intl.supportedValuesOf("timeZone").forEach(function (z) { var o = document.createElement("option"); o.value = z; dl.appendChild(o); }); } catch (e) {}
    }

    function show(i, focus) {
      cur = i;
      steps.forEach(function (s, n) { s.hidden = n !== i; });
      prog.forEach(function (li, n) {
        li.className = n < i ? "done" : (n === i ? "now" : "");
        if (n === i) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
      });
      if (progTxt) progTxt.textContent = "Step " + (i + 1) + " of " + steps.length + " · " + NAMES[i];
      if (focus) {
        var lg = $("legend", steps[i]);
        if (lg) { lg.tabIndex = -1; lg.focus({ preventScroll: true }); }
        var host = form.closest(".card");
        if (host && host.getBoundingClientRect().top < 0) scrollToEl(host);
      }
    }
    function setErr(step, msg) {
      var e = $(".err", step);
      if (e) { e.textContent = msg || ""; e.hidden = !msg; }
    }
    function validate(i) {
      var s = steps[i];
      $$("[aria-invalid]", s).forEach(function (el) { el.removeAttribute("aria-invalid"); });
      if (i === 0 && !$("input[name='level']:checked", s)) { setErr(s, "Pick the one that's closest."); return false; }
      if (i === 1 && !$$("input[name='markets']:checked", s).length) { setErr(s, "Pick at least one. \"Still deciding\" counts."); return false; }
      if (i === 2) {
        var ta = $("textarea", s);
        if (ta.value.trim().length < 20) { ta.setAttribute("aria-invalid", "true"); setErr(s, "Give us a couple of sentences."); ta.focus(); return false; }
      }
      if (i === 3) {
        var name = $("#lsName"), email = $("#lsEmail"), tzEl = $("#lsTz"), ok = $("#lsMin");
        if (!name.value.trim()) { name.setAttribute("aria-invalid", "true"); setErr(s, "We need a name to call you."); name.focus(); return false; }
        if (!EMAIL_RE.test(email.value.trim())) { email.setAttribute("aria-invalid", "true"); setErr(s, "That email doesn't look right."); email.focus(); return false; }
        if (!tzEl.value.trim()) { tzEl.setAttribute("aria-invalid", "true"); setErr(s, "Add your time zone so we can offer times that work."); tzEl.focus(); return false; }
        if (!ok.checked) { setErr(s, "Tick the box to confirm you've seen the minimum."); ok.focus(); return false; }
      }
      setErr(s, "");
      return true;
    }
    form.addEventListener("click", function (e) {
      var b = e.target.closest("[data-step]");
      if (!b) return;
      if (b.getAttribute("data-step") === "next") {
        if (!validate(cur)) return;
        track("lesson_step", { step: cur + 1, name: NAMES[cur] });
        show(cur + 1, true);
      } else { show(cur - 1, true); }
    });
    form.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && e.target.tagName !== "TEXTAREA" && e.target.type !== "submit" && cur < steps.length - 1) {
        e.preventDefault();
        if (validate(cur)) show(cur + 1, true);
      }
    });
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      for (var i = 0; i < steps.length; i++) { if (!validate(i)) { show(i, true); validate(i); return; } }
      var data = collect(form);
      data.minimum_shown = CFG.lessonMinimum || "";
      data.minimum_acknowledged = "yes";
      if (data.instagram) data.instagram = "@" + data.instagram.replace(/^@+/, "");
      submitForm(form, "lesson", withDispatch(form, data));
    });
    show(0, false);
  }

  /* ---------- wiring ------------------------------------------------------------------------------------- */
  function init() {
    initHeroEntrance();
    initSession();
    initDispatch();
    initScenes();
    fillConfig();
    initTiers();
    initBoard();
    initCountdown();
    initSimpleForms();
    initLesson();
    initDemo();
    initNav();
    initSticky();
    initReveal();
    setColourway("phosphor");
    updateCtas();

    // every CTA click is tracked; reserve actions run the money flow
    document.addEventListener("click", function (e) {
      var el = e.target.closest("[data-track], [data-action]");
      if (!el) return;
      var name = el.getAttribute("data-track");
      if (name) track("cta_click", { cta: name, text: (el.textContent || "").trim().slice(0, 60) });
      if (el.getAttribute("data-action") === "reserve") { e.preventDefault(); reserve(name || "unknown"); }
    });
    $$(".swatch").forEach(function (b) {
      b.addEventListener("click", function () { setColourway(b.getAttribute("data-colourway"), "hero"); });
    });
    $$("input[name='colourway'][type='radio']").forEach(function (r) {
      r.addEventListener("change", function () { if (r.checked) setColourway(r.value, "ticket"); });
    });

    if (stage) {
      window.addEventListener("scroll", queueStory, { passive: true });
      window.addEventListener("resize", queueStory);
      updateStory();
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
