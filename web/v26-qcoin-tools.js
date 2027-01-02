/* QChain Wallet v2.6.0 — QCOIN (BNB Smart Chain) tools: price alerts, real transfer
 * history and Receive QR / share for the read-only BSC watch address.
 * Read-only by design: only public data is read. No seed phrase or private key is
 * ever requested. All network sources are keyless public endpoints.
 */
(function () {
  "use strict";

  var QCOIN = "0x3902139EC6f793E2c3Cba332f7099530E2F3F3c5";
  var PAIR = "0xf6D91C1E73f2F9124eA636B3EeCE4BBA8e672ED9";
  var DEPLOY_TX = "0x943fc0fad8dbc56ecf8cb23da951dbafd5cd87da50e14838e2ce36be45806848";
  var DEPLOY_BLOCK = 142115651; // block of the QCOIN deployment tx (Dec 29, 2026)
  var TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  var ZERO = "0x0000000000000000000000000000000000000000";
  // Keyless public RPCs for eth_getLogs. Public BSC nodes limit log queries to small
  // block ranges, so ranges are fetched as JSON-RPC batches of small sub-ranges.
  var LOG_RPCS = [
    { url: "https://1rpc.io/bnb", span: 50, batch: 40 },
    { url: "https://bsc.rpc.sentio.xyz", span: 100, batch: 5 },
    { url: "https://bsc-mainnet.gateway.tatum.io", span: 100, batch: 1 },
    { url: "https://api.blockvectra.com/v1/bsc_mainnet/public", span: 100, batch: 1 },
    { url: "https://bsc-rpc.publicnode.com", span: 5000, batch: 1, recentOnly: true }
  ];
  var GROUP_BLOCKS = 2000; // blocks per scan job (1rpc: 40 x 50)
  var BLOCK_RPCS = [
    "https://bsc-dataseed.bnbchain.org",
    "https://bsc-dataseed1.binance.org",
    "https://bsc-rpc.publicnode.com",
    "https://bsc-dataseed2.bnbchain.org",
    "https://1rpc.io/bnb"
  ];
  var LS_ALERTS = "qchain_qcoin_alerts_v260";
  var LS_HIST = "qchain_qcoin_history_v260:";
  var LS_NOTIFIED = "qchain_qcoin_alert_notified_v260";
  var TIMEOUT_MS = 45000;

  function base() { return window.QChainBscQcoin || null; }
  function watchAddress() {
    var b = base();
    var a = b && b.getState ? b.getState().watchAddr : "";
    if (!a) { try { a = localStorage.getItem("qchain_bsc_watch_address_v250") || ""; } catch (e) {} }
    return /^0x[0-9a-fA-F]{40}$/.test(a || "") ? a : "";
  }
  function nativePlugin() {
    try {
      var C = window.Capacitor;
      if (!C) return null;
      if (C.isNativePlatform && !C.isNativePlatform()) return null;
      if (C.Plugins && C.Plugins.QcoinNative) return C.Plugins.QcoinNative;
    } catch (e) {}
    return null;
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function short(a) { return a ? a.slice(0, 6) + "…" + a.slice(-4) : ""; }
  function fmtPrice(p) {
    var b = base();
    if (b && b.fmtPrice) return b.fmtPrice(p);
    if (p == null || !isFinite(p)) return "—";
    return "$" + (p >= 0.0001 ? p.toFixed(6) : p.toFixed(10).replace(/0+$/, ""));
  }
  function fmtAmount(n) {
    if (n == null || !isFinite(n)) return "—";
    if (n > 0 && n < 0.0001) return "<0.0001";
    return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
  }
  function fmtTime(ts) {
    if (!ts) return "";
    var d = new Date(ts * 1000);
    return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  function ago(ms) {
    if (!ms) return "never";
    var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 60) return s + "s ago";
    if (s < 3600) return Math.round(s / 60) + "m ago";
    if (s < 86400) return Math.round(s / 3600) + "h ago";
    return Math.round(s / 86400) + "d ago";
  }
  function hexNum(n) { return "0x" + Number(n).toString(16); }
  function padTopic(a) { return "0x" + a.toLowerCase().replace(/^0x/, "").padStart(64, "0"); }
  function topicAddr(t) { return "0x" + String(t).slice(-40).toLowerCase(); }

  async function postJson(url, body) {
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var t = setTimeout(function () { if (ctrl) ctrl.abort(); }, TIMEOUT_MS);
    try {
      var res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctrl ? ctrl.signal : undefined });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } finally { clearTimeout(t); }
  }

  /* ---------------- price alerts ---------------- */

  function loadAlerts() {
    try { var a = JSON.parse(localStorage.getItem(LS_ALERTS) || "[]"); return Array.isArray(a) ? a : []; } catch (e) { return []; }
  }
  function saveAlertsLocal(list) {
    try { localStorage.setItem(LS_ALERTS, JSON.stringify(list)); } catch (e) {}
  }
  /** Returns "above" | "below" | "up" | "down" when the alert condition is met, else null. */
  function evaluateAlert(a, price) {
    if (!a || a.triggered || !(price > 0)) return null;
    if (a.type === "above") return price >= Number(a.target) ? "above" : null;
    if (a.type === "below") return price <= Number(a.target) ? "below" : null;
    if (a.type === "pct") {
      var b = Number(a.basePrice), pct = Number(a.pct);
      if (!(b > 0) || !(pct > 0)) return null;
      var ch = (price - b) / b * 100;
      if (ch >= pct) return "up";
      if (ch <= -pct) return "down";
    }
    return null;
  }
  function alertLabel(a) {
    if (a.type === "above") return "Above " + fmtPrice(a.target);
    if (a.type === "below") return "Below " + fmtPrice(a.target);
    return "Moves ±" + Number(a.pct) + "% from " + fmtPrice(a.basePrice);
  }
  function alertMessage(a, hit, price) {
    if (hit === "above") return { title: "QCOIN price alert: above " + fmtPrice(a.target), body: "QCOIN is now " + fmtPrice(price) + " (BNB Smart Chain)." };
    if (hit === "below") return { title: "QCOIN price alert: below " + fmtPrice(a.target), body: "QCOIN is now " + fmtPrice(price) + " (BNB Smart Chain)." };
    var ch = (price - a.basePrice) / a.basePrice * 100;
    return { title: "QCOIN moved " + (ch > 0 ? "+" : "") + ch.toFixed(2) + "%", body: "QCOIN is now " + fmtPrice(price) + ", was " + fmtPrice(a.basePrice) + " when you set this alert." };
  }

  var alertState = { price: null, priceAt: 0, checking: false, perm: null, bg: null, lastCheck: 0, error: "" };

  async function pushAlertsNative() {
    var p = nativePlugin();
    if (!p) return;
    try { await p.saveAlerts({ alerts: JSON.stringify(loadAlerts()) }); } catch (e) {}
  }
  /** Merge results written by the background worker (triggered flags) into local storage. */
  async function pullAlertsNative() {
    var p = nativePlugin();
    if (!p) return;
    try {
      var r = await p.loadAlerts();
      var remote = [];
      try { remote = JSON.parse(r.alerts || "[]"); } catch (e) {}
      var local = loadAlerts();
      var changed = false;
      local.forEach(function (a) {
        var m = remote.find(function (x) { return x && x.id === a.id; });
        if (m && m.triggered && !a.triggered) {
          a.triggered = true; a.triggeredAt = m.triggeredAt; a.triggeredPrice = m.triggeredPrice; a.triggeredBy = m.triggeredBy || "background";
          changed = true;
        }
      });
      if (changed) saveAlertsLocal(local);
      alertState.bg = { scheduled: !!r.backgroundScheduled, enabled: !!r.backgroundEnabled, lastCheck: r.lastCheck || 0, lastError: r.lastError || "" };
      // keep native list identical to local (e.g. alerts deleted while worker ran)
      await pushAlertsNative();
    } catch (e) {}
  }
  async function refreshPermission() {
    var p = nativePlugin();
    if (p) {
      try { alertState.perm = await p.checkPermissions(); } catch (e) { alertState.perm = { granted: false, state: "unknown" }; }
    } else if (typeof Notification !== "undefined") {
      alertState.perm = { granted: Notification.permission === "granted", state: Notification.permission === "default" ? "prompt" : Notification.permission, web: true };
    } else {
      alertState.perm = { granted: false, state: "unsupported" };
    }
    return alertState.perm;
  }
  async function requestPermission() {
    var p = nativePlugin();
    if (p) {
      try { alertState.perm = await p.requestPermissions(); } catch (e) {}
    } else if (typeof Notification !== "undefined") {
      try { await Notification.requestPermission(); } catch (e) {}
      await refreshPermission();
    }
    renderAlerts();
    return alertState.perm;
  }
  async function showNotification(id, title, body) {
    var p = nativePlugin();
    if (p) {
      try { var r = await p.notify({ id: id, title: title, body: body }); return !!(r && r.shown); } catch (e) { return false; }
    }
    try {
      if (typeof Notification !== "undefined" && Notification.permission === "granted") { new Notification(title, { body: body }); return true; }
    } catch (e) {}
    return false;
  }
  function showBanner(title, body) {
    var el = document.getElementById("q26Banner");
    if (!el) {
      el = document.createElement("div");
      el.id = "q26Banner";
      el.className = "q26-banner";
      el.setAttribute("role", "alert");
      document.body.appendChild(el);
    }
    el.innerHTML = "<strong>" + esc(title) + "</strong><span>" + esc(body) + "</span>";
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.remove("show"); }, 9000);
    el.onclick = function () { el.classList.remove("show"); };
  }

  async function updateBackgroundSchedule() {
    var p = nativePlugin();
    if (!p) { alertState.bg = { scheduled: false, enabled: false, unsupported: true }; return; }
    var active = loadAlerts().some(function (a) { return !a.triggered; });
    try {
      var r = await p.setBackground({ enabled: active });
      alertState.bg = Object.assign({}, alertState.bg || {}, { scheduled: !!(r && r.scheduled), enabled: active });
    } catch (e) {
      alertState.bg = Object.assign({}, alertState.bg || {}, { scheduled: false, error: String(e && e.message || e) });
    }
  }

  async function currentPrice(force) {
    var b = base();
    var st = b && b.getState ? b.getState() : null;
    if (!force && st && st.price && st.price.priceUsd > 0 && Date.now() - (st.priceAt || 0) < 90000) return st.price.priceUsd;
    if (b && b.fetchPrice) {
      var p = await b.fetchPrice();
      return p.priceUsd;
    }
    throw new Error("price unavailable");
  }

  async function checkAlerts(force) {
    if (alertState.checking) return;
    var list = loadAlerts();
    if (!list.some(function (a) { return !a.triggered; })) { renderAlerts(); return; }
    alertState.checking = true;
    try {
      await pullAlertsNative();
      list = loadAlerts();
      var price = await currentPrice(force);
      alertState.price = price;
      alertState.priceAt = Date.now();
      alertState.lastCheck = Date.now();
      alertState.error = "";
      var fired = [];
      list.forEach(function (a) {
        var hit = evaluateAlert(a, price);
        if (!hit) return;
        a.triggered = true; a.triggeredAt = Date.now(); a.triggeredPrice = price; a.triggeredBy = "app";
        fired.push({ a: a, hit: hit });
      });
      if (fired.length) {
        saveAlertsLocal(list);
        await pushAlertsNative();
        for (var i = 0; i < fired.length; i++) {
          var m = alertMessage(fired[i].a, fired[i].hit, price);
          var shown = await showNotification(26100 + i + (Date.now() % 500), m.title, m.body);
          fired[i].shown = shown;
          showBanner(m.title, m.body + (shown ? "" : " (Notifications are off, so this alert is shown here.)"));
        }
        await updateBackgroundSchedule();
      }
    } catch (e) {
      alertState.error = "Could not check the price right now.";
    }
    alertState.checking = false;
    renderAlerts();
    renderCardButtons();
  }

  function addAlert(spec) {
    var list = loadAlerts();
    var a = { id: "a" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), type: spec.type, createdAt: Date.now(), triggered: false };
    if (spec.type === "pct") { a.pct = spec.pct; a.basePrice = spec.basePrice; }
    else a.target = spec.target;
    list.unshift(a);
    saveAlertsLocal(list);
    return a;
  }
  function deleteAlert(id) {
    saveAlertsLocal(loadAlerts().filter(function (a) { return a.id !== id; }));
  }

  /* ---------------- transaction history ---------------- */

  var hist = { addr: "", items: [], pairTx: {}, scannedTo: 0, latest: 0, loading: false, error: "", done: false, startedAt: 0 };

  function loadHistCache(addr) {
    try { return JSON.parse(localStorage.getItem(LS_HIST + addr.toLowerCase()) || "null"); } catch (e) { return null; }
  }
  function saveHistCache() {
    if (!hist.addr) return;
    try {
      localStorage.setItem(LS_HIST + hist.addr.toLowerCase(), JSON.stringify({ items: hist.items, pairTx: hist.pairTx, scannedTo: hist.scannedTo, coveredFrom: hist.coveredFrom || 0, savedAt: Date.now() }));
    } catch (e) {}
  }

  async function blockRpc(method, params) {
    var lastErr = null;
    for (var i = 0; i < BLOCK_RPCS.length; i++) {
      try {
        var j = await postJson(BLOCK_RPCS[i], { jsonrpc: "2.0", id: 1, method: method, params: params });
        if (j.error || j.result == null) throw new Error(j.error ? j.error.message : "empty");
        return j.result;
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error("RPC failed");
  }

  function rpcUsable(r, from, latest) {
    if (r.recentOnly && latest && latest - from > 8000) return false;
    if (r.cooldownUntil && Date.now() < r.cooldownUntil) return false;
    return true;
  }
  function logQuery(id, from, to) {
    return { jsonrpc: "2.0", id: id, method: "eth_getLogs", params: [{ address: QCOIN, fromBlock: hexNum(from), toBlock: hexNum(to), topics: [TRANSFER_TOPIC] }] };
  }
  async function getLogsVia(r, from, to) {
    var subs = [];
    for (var f = from; f <= to; f += r.span) subs.push([f, Math.min(f + r.span - 1, to)]);
    var logs = [];
    for (var i = 0; i < subs.length; i += r.batch) {
      var part = subs.slice(i, i + r.batch);
      var body = part.map(function (s, k) { return logQuery(k + 1, s[0], s[1]); });
      var j = await postJson(r.url, r.batch > 1 ? body : body[0]);
      var arr = Array.isArray(j) ? j : [j];
      if (!Array.isArray(j) && j.error) throw new Error(j.error.message || "rpc error");
      for (var k = 0; k < part.length; k++) {
        var item = arr.find(function (x) { return x && x.id === k + 1; });
        if (!item && part.length === 1 && arr.length === 1) item = arr[0];
        if (!item || item.error || !Array.isArray(item.result)) throw new Error(item && item.error ? item.error.message : "bad result");
        logs = logs.concat(item.result);
      }
    }
    return logs;
  }
  /** All QCOIN Transfer logs in [from, to]; falls back across keyless RPCs. */
  async function getLogs(from, to, latest) {
    var lastErr = null;
    for (var i = 0; i < LOG_RPCS.length; i++) {
      var r = LOG_RPCS[i];
      if (!rpcUsable(r, from, latest)) continue;
      try {
        var logs = await getLogsVia(r, from, to);
        r.failures = 0;
        return { logs: logs, rpc: r.url };
      } catch (e) {
        lastErr = e;
        r.failures = (r.failures || 0) + 1;
        if (r.failures >= 3) { r.cooldownUntil = Date.now() + 120000; r.failures = 0; }
      }
    }
    throw lastErr || new Error("No RPC could return transfer logs");
  }
  async function getLogsRetry(from, to, latest) {
    var lastErr = null;
    for (var attempt = 0; attempt < 3; attempt++) {
      try { return await getLogs(from, to, latest); }
      catch (e) {
        lastErr = e;
        LOG_RPCS.forEach(function (r) { r.cooldownUntil = 0; });
        await new Promise(function (res) { setTimeout(res, 1500 * (attempt + 1)); });
      }
    }
    throw lastErr;
  }
  function spanFor() { return GROUP_BLOCKS; }

  /** Mark transactions where QCOIN left the PancakeSwap pair (buy) or entered it (sell). */
  function indexPairFlows(logs) {
    logs.forEach(function (l) {
      if (!l.topics || l.topics.length < 3) return;
      var h = l.transactionHash;
      if (!hist.pairTx[h]) hist.pairTx[h] = {};
      if (topicAddr(l.topics[1]) === PAIR.toLowerCase()) hist.pairTx[h].sold = true;
      if (topicAddr(l.topics[2]) === PAIR.toLowerCase()) hist.pairTx[h].bought = true;
    });
  }
  function retag(items) {
    items.forEach(function (it) {
      var px = hist.pairTx[it.hash];
      if (!px) return;
      if (it.dir === "in" && px.sold && it.tag !== "buy") { it.tag = "buy"; it.routed = it.from !== PAIR.toLowerCase(); }
      if (it.dir === "out" && px.bought && it.tag !== "sell") { it.tag = "sell"; it.routed = it.to !== PAIR.toLowerCase(); }
    });
  }

  function logToItem(l, addr) {
    var from = topicAddr(l.topics[1]);
    var to = topicAddr(l.topics[2]);
    var me = addr.toLowerCase();
    var dir = to === me ? (from === me ? "self" : "in") : "out";
    var cp = dir === "in" ? from : to;
    var tag = "";
    if (dir === "in" && from === PAIR.toLowerCase()) tag = "buy";
    else if (dir === "out" && to === PAIR.toLowerCase()) tag = "sell";
    else if (from === ZERO) tag = "mint";
    var raw = BigInt(l.data && l.data !== "0x" ? l.data : "0x0");
    return {
      hash: l.transactionHash,
      logIndex: parseInt(l.logIndex, 16) || 0,
      block: parseInt(l.blockNumber, 16),
      ts: l.blockTimestamp ? parseInt(l.blockTimestamp, 16) : 0,
      from: from, to: to, dir: dir, counterparty: cp, tag: tag,
      amount: Number(raw / 10n ** 12n) / 1e6
    };
  }

  async function fillTimestamps(items) {
    var missing = {};
    items.forEach(function (it) { if (!it.ts) missing[it.block] = true; });
    var blocks = Object.keys(missing);
    for (var i = 0; i < blocks.length; i++) {
      try {
        var b = await blockRpc("eth_getBlockByNumber", [hexNum(blocks[i]), false]);
        var ts = parseInt(b.timestamp, 16);
        items.forEach(function (it) { if (String(it.block) === blocks[i]) it.ts = ts; });
      } catch (e) {}
    }
  }

  function mergeItems(newItems) {
    var map = {};
    hist.items.forEach(function (it) { map[it.hash + ":" + it.logIndex] = it; });
    newItems.forEach(function (it) { map[it.hash + ":" + it.logIndex] = it; });
    hist.items = Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return b.block - a.block || b.logIndex - a.logIndex; });
  }

  var histRun = 0;
  async function loadHistory(opts) {
    opts = opts || {};
    var addr = watchAddress();
    if (!addr) { hist.addr = ""; hist.items = []; renderHistory(); return; }
    if (hist.loading && hist.addr.toLowerCase() === addr.toLowerCase() && !opts.restart) return;
    var run = ++histRun;
    if (hist.addr.toLowerCase() !== addr.toLowerCase() || opts.restart) {
      hist.addr = addr; hist.items = []; hist.scannedTo = 0; hist.done = false;
      var c = loadHistCache(addr);
      if (c && Array.isArray(c.items)) { hist.items = c.items; hist.pairTx = c.pairTx || {}; hist.scannedTo = c.scannedTo || 0; hist.coveredFrom = c.coveredFrom || 0; retag(hist.items); }
      else { hist.pairTx = {}; hist.coveredFrom = 0; }
    }
    hist.loading = true; hist.error = ""; hist.startedAt = Date.now();
    renderHistory();
    try {
      var latest = parseInt(await blockRpc("eth_blockNumber", []), 16);
      hist.latest = latest;
      var ranges = [];
      // Cache model: blocks [coveredFrom, scannedTo] have been scanned (newest-first backfill).
      // Fresh address: backfill DEPLOY_BLOCK..latest, newest chunks first.
      var jobs = []; // {r:[from,to], kind:'back'|'fwd'}
      var back = [];
      var backfillEnd;
      if (hist.coveredFrom) backfillEnd = hist.coveredFrom - 1;
      else if (hist.scannedTo) backfillEnd = DEPLOY_BLOCK - 1; // complete earlier scan
      else backfillEnd = latest; // never scanned
      var f = DEPLOY_BLOCK;
      while (f <= backfillEnd) {
        var sp = spanFor();
        var t = Math.min(f + sp - 1, backfillEnd);
        back.push([f, t]);
        f = t + 1;
      }
      back.reverse();
      var fwd = [];
      if (hist.scannedTo) {
        f = hist.scannedTo + 1;
        while (f <= latest) {
          var sp2 = spanFor();
          var t2 = Math.min(f + sp2 - 1, latest);
          fwd.push([f, t2]);
          f = t2 + 1;
        }
      }
      fwd.forEach(function (r) { jobs.push({ r: r, kind: "fwd" }); });
      back.forEach(function (r) { jobs.push({ r: r, kind: "back" }); });
      ranges = jobs;
      hist.rangesTotal = jobs.length;
      hist.rangesDone = 0;
      var CONC = 3;
      var scanTopAtStart = latest;
      for (var i = 0; i < jobs.length; i += CONC) {
        if (run !== histRun) return;
        var batch = jobs.slice(i, i + CONC);
        var results = await Promise.all(batch.map(function (j) { return getLogsRetry(j.r[0], j.r[1], latest); }));
        if (run !== histRun) return;
        var items = [];
        results.forEach(function (res) {
          res.logs.forEach(function (l) {
            if (!l.topics || l.topics.length < 3) return;
            if (topicAddr(l.topics[1]) === addr.toLowerCase() || topicAddr(l.topics[2]) === addr.toLowerCase()) items.push(logToItem(l, addr));
          });
          indexPairFlows(res.logs);
        });
        await fillTimestamps(items);
        if (run !== histRun) return;
        mergeItems(items);
        retag(hist.items);
        batch.forEach(function (j) {
          if (j.kind === "fwd") hist.scannedTo = Math.max(hist.scannedTo || 0, j.r[1]);
          else {
            if (!hist.coveredFrom && !hist.scannedTo) hist.scannedTo = scanTopAtStart;
            hist.coveredFrom = j.r[0];
            if (!hist.scannedTo) hist.scannedTo = scanTopAtStart;
          }
        });
        hist.rangesDone += batch.length;
        saveHistCache();
        renderHistory();
      }
      if (!jobs.length || hist.scannedTo < latest) hist.scannedTo = Math.max(hist.scannedTo || 0, latest);
      if (hist.coveredFrom && hist.coveredFrom <= DEPLOY_BLOCK) hist.coveredFrom = DEPLOY_BLOCK;
      saveHistCache();
      hist.done = true;
    } catch (e) {
      hist.error = "Could not load the full history from BNB Smart Chain right now. " + (hist.items.length ? "Showing saved transfers." : "Tap Refresh to try again.");
    }
    if (run !== histRun) return;
    hist.loading = false;
    renderHistory();
  }

  /* ---------------- receive QR ---------------- */

  function qrSvg(text, size) {
    if (!window.QChainQR || !window.QChainQR.renderSVG) throw new Error("QR library missing");
    return window.QChainQR.renderSVG(text, size || 240);
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
    try {
      var ta = document.createElement("textarea");
      ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      var ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }
  function receiveShareText(addr) {
    return "My QCOIN (BEP-20) address on BNB Smart Chain:\n" + addr + "\n\nSend only BEP-20 tokens on BNB Smart Chain (BSC) to this address.";
  }
  async function shareAddress(addr) {
    var text = receiveShareText(addr);
    var p = nativePlugin();
    if (p) {
      try { await p.share({ title: "My QCOIN address", text: text }); return "shared"; } catch (e) {}
    }
    if (navigator.share) {
      try { await navigator.share({ title: "My QCOIN address", text: text }); return "shared"; } catch (e) { if (e && e.name === "AbortError") return "cancelled"; }
    }
    return (await copyText(text)) ? "copied" : "failed";
  }

  /* ---------------- UI ---------------- */

  var CSS = [
    ".q26-tools{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:10px 0 2px}",
    ".q26-tools button{display:flex;flex-direction:column;align-items:center;gap:3px;padding:9px 4px;border-radius:12px;border:1px solid rgba(243,186,47,.4);background:rgba(243,186,47,.08);color:#fff;font-size:12px;font-weight:700;cursor:pointer;position:relative}",
    ".q26-tools button .ic{font-size:19px;line-height:1}",
    ".q26-tools .q26-dot{position:absolute;top:5px;right:8px;min-width:16px;height:16px;border-radius:999px;background:#ff5252;color:#fff;font-size:10px;line-height:16px;padding:0 4px}",
    ".q26-overlay{position:fixed;inset:0;z-index:10000;background:rgba(3,6,12,.72);display:flex;align-items:flex-end;justify-content:center}",
    ".q26-sheet{width:100%;max-width:560px;max-height:92vh;overflow:auto;background:#0e1526;border:1px solid rgba(243,186,47,.45);border-radius:18px 18px 0 0;padding:16px 16px calc(18px + env(safe-area-inset-bottom,0px));color:#fff;box-shadow:0 -10px 40px rgba(0,0,0,.5)}",
    "@media (min-width:640px){.q26-overlay{align-items:center}.q26-sheet{border-radius:18px}}",
    ".q26-sheet-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}",
    ".q26-sheet-head h3{margin:0;font-size:17px;font-weight:800}",
    ".q26-sub{font-size:12px;opacity:.78;line-height:1.45;margin:4px 0 10px}",
    ".q26-note{font-size:12px;line-height:1.45;padding:8px 10px;border-radius:10px;background:rgba(0,229,255,.07);border:1px solid rgba(0,229,255,.3);margin:8px 0}",
    ".q26-warn{font-size:12.5px;line-height:1.45;padding:10px 12px;border-radius:10px;background:rgba(255,179,0,.1);border:1px solid rgba(255,179,0,.5);color:#ffd27a;margin:10px 0}",
    ".q26-badges{display:flex;gap:6px;flex-wrap:wrap;margin-top:4px}",
    ".q26-badge{font-size:10px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;padding:3px 7px;border-radius:999px;border:1px solid rgba(243,186,47,.5);color:#f3ba2f}",
    ".q26-form{display:grid;gap:8px;margin:8px 0}",
    ".q26-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}",
    ".q26-row label{font-size:13px;flex:1 1 150px}",
    ".q26-row input{flex:1 1 120px;min-width:0;padding:9px 10px;border-radius:10px;border:1px solid var(--border,#22304f);background:#0b1222;color:#fff}",
    ".q26-msg{font-size:12px;min-height:15px;margin:4px 0}.q26-msg.err{color:#ff5252}.q26-msg.ok{color:#00e676}",
    ".q26-alert{display:flex;justify-content:space-between;gap:8px;align-items:center;padding:10px;border-radius:12px;border:1px solid var(--border,#22304f);background:rgba(7,11,20,.55);margin-bottom:8px}",
    ".q26-alert .t{font-weight:700;font-size:14px}.q26-alert .s{font-size:11.5px;opacity:.75;margin-top:2px}",
    ".q26-alert.hit{border-color:rgba(0,230,118,.5)}",
    ".q26-tx{display:block;padding:10px;border-radius:12px;border:1px solid var(--border,#22304f);background:rgba(7,11,20,.55);margin-bottom:8px;color:#fff;text-decoration:none}",
    ".q26-tx-top{display:flex;justify-content:space-between;gap:8px;align-items:center}",
    ".q26-tx .amt{font-weight:800;font-size:14px}.q26-tx .amt.in{color:#00e676}.q26-tx .amt.out{color:#ff8a80}",
    ".q26-tx .meta{font-size:11.5px;opacity:.78;margin-top:3px;display:flex;gap:8px;flex-wrap:wrap}",
    ".q26-tag{font-size:10px;font-weight:800;padding:2px 7px;border-radius:999px;text-transform:uppercase;letter-spacing:.03em}",
    ".q26-tag.buy{background:rgba(0,230,118,.15);color:#00e676;border:1px solid rgba(0,230,118,.4)}",
    ".q26-tag.sell{background:rgba(255,82,82,.15);color:#ff8a80;border:1px solid rgba(255,82,82,.4)}",
    ".q26-tag.mint{background:rgba(0,229,255,.12);color:#00e5ff;border:1px solid rgba(0,229,255,.4)}",
    ".q26-dir{font-size:12px;font-weight:700}",
    ".q26-progress{height:6px;border-radius:999px;background:rgba(255,255,255,.08);overflow:hidden;margin:6px 0}",
    ".q26-progress > div{height:100%;background:linear-gradient(90deg,#f3ba2f,#00e5ff);transition:width .3s}",
    ".q26-qr{display:flex;justify-content:center;margin:10px 0}.q26-qr svg{background:#fff;border-radius:12px;padding:6px;max-width:100%;height:auto}",
    ".q26-addr{font-family:monospace;font-size:13px;word-break:break-all;text-align:center;padding:8px;border-radius:10px;background:rgba(7,11,20,.55);border:1px solid var(--border,#22304f)}",
    ".q26-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.q26-actions .btn{flex:1 1 auto}",
    ".q26-banner{position:fixed;left:12px;right:12px;top:calc(env(safe-area-inset-top,0px) + 10px);z-index:10001;background:#14203a;border:1px solid #f3ba2f;border-radius:12px;padding:10px 12px;display:none;flex-direction:column;gap:2px;box-shadow:0 8px 30px rgba(0,0,0,.5);color:#fff}",
    ".q26-banner.show{display:flex}.q26-banner strong{color:#f3ba2f;font-size:14px}.q26-banner span{font-size:12.5px}"
  ].join("\n");

  var overlay = null;
  var openView = "";
  function closeSheet() {
    if (overlay) overlay.remove();
    overlay = null; openView = "";
  }
  function openSheet(view) {
    closeSheet();
    openView = view;
    overlay = document.createElement("div");
    overlay.className = "q26-overlay";
    overlay.id = "q26Overlay";
    overlay.innerHTML = '<div class="q26-sheet" role="dialog" aria-modal="true" id="q26Sheet"></div>';
    overlay.addEventListener("click", function (e) { if (e.target === overlay) closeSheet(); });
    document.body.appendChild(overlay);
    if (view === "alerts") { renderAlerts(); refreshPermission().then(renderAlerts); pullAlertsNative().then(renderAlerts); }
    if (view === "history") { renderHistory(); loadHistory(); }
    if (view === "receive") renderReceive();
  }
  function sheet() { return overlay ? overlay.querySelector("#q26Sheet") : null; }
  function head(title, sub) {
    return '<div class="q26-sheet-head"><div><h3>' + title + '</h3><div class="q26-badges"><span class="q26-badge">QCOIN &middot; BNB Smart Chain</span><span class="q26-badge">&#128065; Read-only</span></div></div>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-q26="close" aria-label="Close">&#10005;</button></div>' + (sub ? '<div class="q26-sub">' + sub + "</div>" : "");
  }
  function bindClose(s) {
    var c = s.querySelector('[data-q26="close"]');
    if (c) c.addEventListener("click", closeSheet);
  }

  function bgText() {
    var p = nativePlugin();
    if (p && alertState.bg && alertState.bg.scheduled) {
      return "Alerts are checked while the app is open, and in the background about every 15 minutes (Android decides the exact time and may delay checks to save battery)." +
        (alertState.bg.lastCheck ? " Last background check: " + ago(alertState.bg.lastCheck) + "." : "");
    }
    if (p) return "Alerts are checked while the app is open. Background checks start once you add an alert" + (alertState.bg && alertState.bg.error ? " (background scheduling is unavailable on this device)" : "") + ".";
    return "Alerts check while the app is open.";
  }

  function renderAlerts() {
    var s = sheet();
    if (!s || openView !== "alerts") return;
    var list = loadAlerts();
    var price = alertState.price;
    var b = base();
    if (!price && b && b.getState && b.getState().price) price = b.getState().price.priceUsd;
    var perm = alertState.perm;
    var permHtml = "";
    if (perm && !perm.granted) {
      permHtml = '<div class="q26-note">Notifications are off for QChain Wallet. Alerts will still appear inside the app. ' +
        (perm.state === "denied" ? "To get phone notifications, allow notifications for QChain Wallet in Android Settings." : '<button type="button" class="btn btn-primary btn-sm" data-q26="perm">Allow notifications</button>') + "</div>";
    }
    var items = list.length ? list.map(function (a) {
      var st = a.triggered
        ? "Triggered " + ago(a.triggeredAt) + " at " + fmtPrice(a.triggeredPrice) + (a.triggeredBy === "background" ? " (background check)" : "")
        : "Watching &middot; set " + ago(a.createdAt);
      return '<div class="q26-alert' + (a.triggered ? " hit" : "") + '" data-alert-id="' + esc(a.id) + '"><div><div class="t">' + esc(alertLabel(a)) + '</div><div class="s">' + st + '</div></div>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-q26-del="' + esc(a.id) + '">Delete</button></div>';
    }).join("") : '<div class="q26-sub" data-q26="empty">No alerts yet. Add one above.</div>';

    s.innerHTML = head("&#128276; QCOIN price alerts", "Current QCOIN price: <strong data-q26=\"price\">" + esc(fmtPrice(price)) + "</strong>") +
      '<div class="q26-note" data-q26="bgnote">' + esc(bgText()) + "</div>" + permHtml +
      '<div class="q26-form">' +
      '<div class="q26-row"><label for="q26Above">Alert me if QCOIN goes above</label><input id="q26Above" data-q26="above" type="text" inputmode="decimal" placeholder="e.g. 0.000002" /><button type="button" class="btn btn-primary btn-sm" data-q26="addAbove">Set</button></div>' +
      '<div class="q26-row"><label for="q26Below">Alert me if QCOIN goes below</label><input id="q26Below" data-q26="below" type="text" inputmode="decimal" placeholder="e.g. 0.0000015" /><button type="button" class="btn btn-primary btn-sm" data-q26="addBelow">Set</button></div>' +
      '<div class="q26-row"><label for="q26Pct">Alert me if QCOIN moves &plusmn; % from now</label><input id="q26Pct" data-q26="pct" type="text" inputmode="decimal" placeholder="e.g. 10" /><button type="button" class="btn btn-primary btn-sm" data-q26="addPct">Set</button></div>' +
      '</div><div class="q26-msg" data-q26="msg"></div>' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin:6px 0"><strong style="font-size:14px">Your alerts</strong><button type="button" class="btn btn-ghost btn-sm" data-q26="check">Check now</button></div>' +
      '<div data-q26="list">' + items + "</div>" +
      '<div class="q26-sub">Each alert notifies you once. Prices come from the QCOIN/USDT PancakeSwap pool. Alerts are saved only on this device.</div>';
    bindClose(s);
    var msg = function (t, cls) { var m = s.querySelector('[data-q26="msg"]'); m.textContent = t; m.className = "q26-msg " + (cls || ""); };
    var parseNum = function (v) { var n = Number(String(v || "").replace(/,/g, "").trim()); return isFinite(n) ? n : NaN; };
    var afterAdd = async function (text) {
      await pushAlertsNative();
      if (!alertState.perm || !alertState.perm.granted) await requestPermission();
      await updateBackgroundSchedule();
      renderAlerts();
      var s2 = sheet();
      if (s2) { var m = s2.querySelector('[data-q26="msg"]'); if (m) { m.textContent = text; m.className = "q26-msg ok"; } }
      renderCardButtons();
      checkAlerts(true);
    };
    var addLevel = function (type) {
      var v = parseNum(s.querySelector('[data-q26="' + type + '"]').value);
      if (!(v > 0)) { msg("Enter a price greater than 0, for example 0.000002.", "err"); return; }
      if (price > 0 && type === "above" && v <= price) { msg("That price is not above the current price (" + fmtPrice(price) + ").", "err"); return; }
      if (price > 0 && type === "below" && v >= price) { msg("That price is not below the current price (" + fmtPrice(price) + ").", "err"); return; }
      addAlert({ type: type, target: v });
      afterAdd("Alert set: " + (type === "above" ? "above " : "below ") + fmtPrice(v));
    };
    s.querySelector('[data-q26="addAbove"]').addEventListener("click", function () { addLevel("above"); });
    s.querySelector('[data-q26="addBelow"]').addEventListener("click", function () { addLevel("below"); });
    s.querySelector('[data-q26="addPct"]').addEventListener("click", async function () {
      var v = parseNum(s.querySelector('[data-q26="pct"]').value);
      if (!(v > 0) || v > 10000) { msg("Enter a percentage greater than 0, for example 10.", "err"); return; }
      var p;
      try { p = await currentPrice(false); } catch (e) { msg("Could not read the current price. Try again.", "err"); return; }
      addAlert({ type: "pct", pct: v, basePrice: p });
      afterAdd("Alert set: moves ±" + v + "% from " + fmtPrice(p));
    });
    var permBtn = s.querySelector('[data-q26="perm"]');
    if (permBtn) permBtn.addEventListener("click", function () { requestPermission(); });
    s.querySelector('[data-q26="check"]').addEventListener("click", function () { checkAlerts(true); });
    s.querySelectorAll("[data-q26-del]").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        deleteAlert(btn.getAttribute("data-q26-del"));
        await pushAlertsNative();
        await updateBackgroundSchedule();
        renderAlerts();
        renderCardButtons();
      });
    });
  }

  function txHtml(it) {
    var isIn = it.dir === "in";
    var sign = it.dir === "self" ? "" : isIn ? "+" : "−";
    var dirText = it.dir === "self" ? "Self transfer" : isIn ? "Received" : "Sent";
    var tag = it.tag === "buy" ? '<span class="q26-tag buy">Buy on PancakeSwap</span>' : it.tag === "sell" ? '<span class="q26-tag sell">Sell</span>' : it.tag === "mint" ? '<span class="q26-tag mint">Created at launch</span>' : "";
    var cpLabel = isIn ? "From " : "To ";
    var cp = it.counterparty === ZERO ? "token creation" : short(it.counterparty) + (it.counterparty === PAIR.toLowerCase() ? " (PancakeSwap pool)" : it.routed ? " (via PancakeSwap route)" : "");
    return '<a class="q26-tx" data-tx="' + esc(it.hash) + '" href="https://bscscan.com/tx/' + esc(it.hash) + '" target="_blank" rel="noopener noreferrer">' +
      '<div class="q26-tx-top"><span class="q26-dir">' + (isIn ? "&#11015;&#65039; " : "&#11014;&#65039; ") + dirText + " " + tag + '</span><span class="amt ' + (isIn ? "in" : "out") + '">' + sign + fmtAmount(it.amount) + " QCOIN</span></div>" +
      '<div class="meta"><span>' + cpLabel + esc(cp) + "</span><span>" + esc(fmtTime(it.ts)) + "</span><span>View on BscScan &#8599;</span></div></a>";
  }

  function renderHistory() {
    var s = sheet();
    if (!s || openView !== "history") return;
    var addr = watchAddress();
    var body;
    if (!addr) {
      body = '<div class="q26-note">Add your BNB Smart Chain address on the QCOIN card first to see its real QCOIN transfers.</div>';
    } else {
      var pctDone = hist.done ? 100 : Math.max(0, Math.min(99, Math.round((hist.rangesDone || 0) / Math.max(1, hist.rangesTotal || 1) * 100)));
      var status = hist.loading
        ? "Scanning BNB Smart Chain (newest first)… " + pctDone + "%"
        : hist.error ? hist.error
        : hist.done ? "Up to date &middot; " + hist.items.length + " transfer" + (hist.items.length === 1 ? "" : "s") : "";
      body = '<div class="bscq-addr-row" style="font-size:12px"><span>Address</span> <code>' + esc(addr) + "</code></div>" +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span class="q26-sub" data-q26="hstatus" style="margin:0">' + status + '</span><button type="button" class="btn btn-ghost btn-sm" data-q26="hreload">&#8635; Refresh</button></div>' +
        (hist.loading ? '<div class="q26-progress"><div style="width:' + pctDone + '%"></div></div>' : "") +
        '<div data-q26="hlist" style="margin-top:8px">' + (hist.items.length ? hist.items.map(txHtml).join("") : (!hist.loading && !hist.error && hist.done ? '<div class="q26-sub">No QCOIN transfers found for this address.</div>' : "")) + "</div>" +
        '<div class="q26-sub">Real QCOIN (BEP-20) transfers read from public BNB Smart Chain nodes, from the QCOIN launch (Dec 29, 2026). Tap a transfer to open it on BscScan. BNB transfers are not shown.</div>';
    }
    s.innerHTML = head("&#128220; QCOIN history") + body;
    bindClose(s);
    var r = s.querySelector('[data-q26="hreload"]');
    if (r) r.addEventListener("click", function () { loadHistory(); });
  }

  function renderReceive() {
    var s = sheet();
    if (!s || openView !== "receive") return;
    var addr = watchAddress();
    var body;
    if (!addr) {
      body = '<div class="q26-note">Add your BNB Smart Chain address on the QCOIN card first to show its receive QR code.</div>';
    } else {
      var svg = "";
      try { svg = qrSvg(addr, 240); } catch (e) { svg = '<div class="q26-sub">QR code unavailable</div>'; }
      body = '<div class="q26-qr" data-q26="qr" data-qr-text="' + esc(addr) + '">' + svg + "</div>" +
        '<div class="q26-addr" data-q26="raddr">' + esc(addr) + "</div>" +
        '<div class="q26-warn">&#9888;&#65039; Send only <strong>BEP-20 tokens on BNB Smart Chain (BSC)</strong>, such as QCOIN, USDT (BEP-20) or BNB, to this address. Tokens sent on another network (Ethereum, Tron, Solana, etc.) can be lost.</div>' +
        '<div class="q26-actions"><button type="button" class="btn btn-primary btn-sm" data-q26="rcopy">&#128203; Copy address</button>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-q26="rshare">&#128228; Share</button></div>' +
        '<div class="q26-msg" data-q26="rmsg"></div>' +
        '<div class="q26-sub">The QR code contains your plain public address, which MetaMask, Trust Wallet and other BSC wallets can scan. It is generated on this device and works offline.</div>';
    }
    s.innerHTML = head("&#128229; Receive QCOIN") + body;
    bindClose(s);
    var m = function (t, cls) { var el = s.querySelector('[data-q26="rmsg"]'); if (el) { el.textContent = t; el.className = "q26-msg " + (cls || ""); } };
    var c = s.querySelector('[data-q26="rcopy"]');
    if (c) c.addEventListener("click", async function () { m((await copyText(addr)) ? "Address copied." : "Copy failed. Long-press the address to copy it.", "ok"); });
    var sh = s.querySelector('[data-q26="rshare"]');
    if (sh) sh.addEventListener("click", async function () {
      var r = await shareAddress(addr);
      if (r === "copied") m("Sharing is not available here, so the address was copied instead.", "ok");
      else if (r === "failed") m("Could not share. Use Copy address instead.", "err");
    });
  }

  function renderCardButtons() {
    document.querySelectorAll("[data-q26-tools]").forEach(function (t) {
      var n = loadAlerts().filter(function (a) { return !a.triggered; }).length;
      var dot = t.querySelector(".q26-dot");
      if (n && !dot) { dot = document.createElement("span"); dot.className = "q26-dot"; t.querySelector('[data-q26-open="alerts"]').appendChild(dot); }
      if (dot) { if (n) dot.textContent = String(n); else dot.remove(); }
    });
  }

  function insertTools() {
    var style = document.createElement("style");
    style.textContent = CSS;
    document.head.appendChild(style);
    document.querySelectorAll("[data-bscq-card]").forEach(function (card) {
      if (card.querySelector("[data-q26-tools]")) return;
      var tools = document.createElement("div");
      tools.className = "q26-tools";
      tools.setAttribute("data-q26-tools", card.getAttribute("data-bscq-card"));
      tools.innerHTML = '<button type="button" data-q26-open="receive"><span class="ic">&#128229;</span>Receive</button>' +
        '<button type="button" data-q26-open="history"><span class="ic">&#128220;</span>History</button>' +
        '<button type="button" data-q26-open="alerts"><span class="ic">&#128276;</span>Price alerts</button>';
      var actions = card.querySelector(".bscq-actions");
      if (actions) actions.parentNode.insertBefore(tools, actions);
      else card.appendChild(tools);
      tools.querySelectorAll("[data-q26-open]").forEach(function (b) {
        b.addEventListener("click", function () { openSheet(b.getAttribute("data-q26-open")); });
      });
    });
    renderCardButtons();
  }

  async function init() {
    insertTools();
    await refreshPermission();
    await pullAlertsNative();
    await updateBackgroundSchedule();
    renderCardButtons();
    setTimeout(function () { checkAlerts(false); }, 4000);
    setInterval(function () { if (!document.hidden) checkAlerts(false); }, 60000);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) { pullAlertsNative().then(function () { checkAlerts(true); }); refreshPermission(); }
    });
    window.addEventListener("online", function () { checkAlerts(false); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeSheet(); });
  }

  window.QChainQcoinTools = {
    evaluateAlert: evaluateAlert, alertLabel: alertLabel, addAlert: addAlert, deleteAlert: deleteAlert,
    loadAlerts: loadAlerts, checkAlerts: checkAlerts, logToItem: logToItem, loadHistory: loadHistory,
    getHistory: function () { return JSON.parse(JSON.stringify(hist)); },
    qrSvg: qrSvg, receiveShareText: receiveShareText, openSheet: openSheet, closeSheet: closeSheet,
    nativePlugin: nativePlugin, DEPLOY_BLOCK: DEPLOY_BLOCK, DEPLOY_TX: DEPLOY_TX, LOG_RPCS: LOG_RPCS,
    getAlertState: function () { return JSON.parse(JSON.stringify(alertState)); }
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(init, 0); });
  else setTimeout(init, 0);
})();
