/* QChain Wallet v2.7.0 — Real BNB Smart Chain coins with logos.
 * Adds QCN and QMEME (BEP-20) next to QCOIN and BNB: a real on-chain asset list,
 * a coin detail page with Send / Receive / History / Price alerts, and the
 * approved coin logos everywhere these coins appear.
 * Read-only by design, like the QCOIN card: only public data is read and no
 * private key or seed phrase is ever requested or stored for BNB Smart Chain.
 */
(function () {
  "use strict";

  var TOKENS = {
    QCOIN: { symbol: "QCOIN", name: "QCoin", address: "0x3902139EC6f793E2c3Cba332f7099530E2F3F3c5", logo: "coins/qcoin-128.png", supply: "100,000,000", color: "#f3ba2f" },
    QCN: { symbol: "QCN", name: "QChain", address: "0xf5e36EE1b60b72d8806Df3b692e4fdb7937137DF", logo: "coins/qcn-128.png", supply: "21,000,000", color: "#4f8cff" },
    QMEME: { symbol: "QMEME", name: "QChain Meme", address: "0xCf372e001fd0f001b57Af53F78daE466f4Bd484A", logo: "coins/qmeme-128.png", supply: "1,000,000,000,000", color: "#a855f7" }
  };
  var ORDER = ["QCOIN", "QCN", "QMEME"];
  var USDT = "0x55d398326f99059fF775485246999027B3197955";
  var ORDERBOOK = "0x953106E2D100F262d5fD16441bc91252933F2c7E";
  var SEL_ACTIVE_ORDERS = "0xab9f52a1"; // getActiveOrders(address,address,uint256,uint256)
  var SEL_BALANCE_OF = "0x70a08231";
  var TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  var ZERO = "0x0000000000000000000000000000000000000000";
  var SCAN_START = 142594000; // just before QCN and QMEME were deployed (block 142594582 / 142594586)
  var RPCS = [
    "https://bsc-dataseed.bnbchain.org",
    "https://bsc-dataseed1.binance.org",
    "https://bsc-rpc.publicnode.com",
    "https://bsc.drpc.org",
    "https://bsc-dataseed2.bnbchain.org"
  ];
  // Keyless public RPCs that serve historical eth_getLogs (most free nodes only
  // serve the latest few thousand blocks). thirdweb allows 1000 blocks per query.
  var LOG_RPCS = [
    { url: "https://56.rpc.thirdweb.com", span: 1000 },
    { url: "https://bsc-rpc.publicnode.com", span: 9999, recentOnly: true },
    { url: "https://bsc.rpc.sentio.xyz", span: 100 }
  ];
  var LS_ADDR = "qchain_bsc_watch_address_v250";
  var LS_CACHE = "qchain_bsc_coins_cache_v270";
  var LS_ALERTS = "qchain_coin_alerts_v270";
  var LS_HIST = "qchain_coin_history_v270:";
  var TIMEOUT_MS = 20000;

  var state = { addr: "", balances: null, bnb: null, prices: {}, at: 0, loading: false, error: false, priceError: false };
  try {
    var c0 = JSON.parse(localStorage.getItem(LS_CACHE) || "null");
    if (c0 && typeof c0 === "object") { state.balances = c0.balances || null; state.bnb = c0.bnb; state.prices = c0.prices || {}; state.at = c0.at || 0; state.cacheAddr = c0.addr || ""; }
  } catch (e) {}

  function watchAddress() {
    var b = window.QChainBscQcoin;
    var a = b && b.getState ? b.getState().watchAddr : "";
    if (!a) { try { a = localStorage.getItem(LS_ADDR) || ""; } catch (e) {} }
    return /^0x[0-9a-fA-F]{40}$/.test(a || "") ? a.trim() : "";
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function short(a) { return a ? a.slice(0, 6) + "…" + a.slice(-4) : ""; }
  function padAddr(a) { return a.toLowerCase().replace(/^0x/, "").padStart(64, "0"); }
  function hexNum(n) { return "0x" + Number(n).toString(16); }
  function topicAddr(t) { return "0x" + String(t).slice(-40).toLowerCase(); }
  function fromUnits(v, d) { return Number(v / 10n ** BigInt(d - 6)) / 1e6; }
  function fmtPrice(p) {
    if (p == null || !isFinite(p) || p <= 0) return "—";
    if (p >= 1) return "$" + p.toLocaleString("en-US", { maximumFractionDigits: 4 });
    if (p >= 0.0001) return "$" + p.toFixed(6);
    return "$" + p.toFixed(12).replace(/0+$/, "").replace(/\.$/, "");
  }
  function fmtAmount(n, maxDec) {
    if (n == null || !isFinite(n)) return "—";
    if (n > 0 && n < 0.0001) return "<0.0001";
    return n.toLocaleString("en-US", { maximumFractionDigits: maxDec == null ? 4 : maxDec });
  }
  function fmtUsd(n) {
    if (n == null || !isFinite(n)) return "—";
    if (n > 0 && n < 0.01) return "<$0.01";
    return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtTime(ts) {
    if (!ts) return "";
    return new Date(ts * 1000).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  function ago(ms) {
    if (!ms) return "never";
    var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 60) return s + "s ago";
    if (s < 3600) return Math.round(s / 60) + "m ago";
    if (s < 86400) return Math.round(s / 3600) + "h ago";
    return Math.round(s / 86400) + "d ago";
  }
  function logoImg(sym, cls) {
    var t = TOKENS[sym];
    if (!t) return "";
    return '<img class="q27-logo ' + (cls || "") + '" src="' + t.logo + '" alt="' + esc(sym) + ' logo" width="40" height="40" />';
  }
  var BNB_ICON = '<span class="q27-logo q27-bnb" aria-hidden="true"><svg viewBox="0 0 32 32" width="40" height="40"><circle cx="16" cy="16" r="16" fill="#f3ba2f"/><path fill="#fff" d="M12.1 14.4 16 10.5l3.9 3.9 2.3-2.3L16 5.9 9.8 12.1l2.3 2.3zM6 16l2.3-2.3L10.6 16l-2.3 2.3L6 16zm6.1 1.6L16 21.5l3.9-3.9 2.3 2.3L16 26.1l-6.2-6.2 2.3-2.3zM21.4 16l2.3-2.3L26 16l-2.3 2.3L21.4 16zM18.3 16 16 13.7 14.3 15.4l-.2.2-.4.4 2.3 2.3 2.3-2.3z"/></svg></span>';

  async function postJson(url, body, timeout) {
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var t = setTimeout(function () { if (ctrl) ctrl.abort(); }, timeout || TIMEOUT_MS);
    try {
      var res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctrl ? ctrl.signal : undefined });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } finally { clearTimeout(t); }
  }
  var rpcIdx = 0;
  async function rpcBatch(calls) {
    var lastErr = null;
    for (var i = 0; i < RPCS.length; i++) {
      var url = RPCS[(rpcIdx + i) % RPCS.length];
      try {
        var body = calls.map(function (c, k) { return { jsonrpc: "2.0", id: k + 1, method: c.method, params: c.params }; });
        var out = await postJson(url, body);
        var arr = Array.isArray(out) ? out : [out];
        var results = calls.map(function (_, k) {
          var r = arr.find(function (x) { return x && x.id === k + 1; });
          if (!r || r.error || typeof r.result !== "string") throw new Error("rpc error");
          return r.result;
        });
        rpcIdx = (rpcIdx + i) % RPCS.length;
        return results;
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error("All BSC RPCs failed");
  }
  async function rpcOne(method, params) {
    var r = await rpcBatch([{ method: method, params: params }]);
    return r[0];
  }

  /* ---------------- balances & prices ---------------- */

  async function fetchBalances(addr) {
    var calls = ORDER.map(function (s) { return { method: "eth_call", params: [{ to: TOKENS[s].address, data: SEL_BALANCE_OF + padAddr(addr) }, "latest"] }; });
    calls.push({ method: "eth_getBalance", params: [addr, "latest"] });
    var r = await rpcBatch(calls);
    var out = {};
    ORDER.forEach(function (s, i) { out[s] = fromUnits(BigInt(r[i] === "0x" ? "0x0" : r[i]), 18); });
    return { tokens: out, bnb: fromUnits(BigInt(r[3] === "0x" ? "0x0" : r[3]), 18) };
  }

  function decodeOrders(hex) {
    var h = hex.replace(/^0x/, "");
    var w = function (i) { return BigInt("0x" + h.slice(i * 64, i * 64 + 64)); };
    if (h.length < 128) return [];
    var off = Number(w(0)) / 32;
    var n = Number(w(off));
    var orders = [];
    for (var k = 0; k < n; k++) {
      var b = off + 1 + k * 12;
      if ((b + 12) * 64 > h.length) break;
      orders.push({ id: Number(w(b)), isSell: w(b + 4) !== 0n, price: Number(w(b + 5)) / 1e18, remaining: fromUnits(w(b + 7), 18), expiresAt: Number(w(b + 10)), active: w(b + 11) !== 0n });
    }
    return orders;
  }
  /** Best (lowest) active sell price on the QExchange on-chain order book, in USDT. */
  async function fetchOrderBookPrice(sym) {
    var data = SEL_ACTIVE_ORDERS + padAddr(TOKENS[sym].address) + padAddr(USDT) + (0).toString(16).padStart(64, "0") + (50).toString(16).padStart(64, "0");
    var r = await rpcBatch([{ method: "eth_call", params: [{ to: ORDERBOOK, data: data }, "latest"] }]);
    var now = Date.now() / 1000;
    var sells = decodeOrders(r[0]).filter(function (o) { return o.isSell && o.active && o.remaining > 0 && o.price > 0 && (!o.expiresAt || o.expiresAt > now); });
    if (!sells.length) return null;
    return Math.min.apply(null, sells.map(function (o) { return o.price; }));
  }
  async function fetchQcoinPrice() {
    var b = window.QChainBscQcoin;
    if (b && b.getState && b.getState().price && b.getState().price.priceUsd > 0 && Date.now() - (b.getState().priceAt || 0) < 120000) {
      var st = b.getState();
      return { priceUsd: st.price.priceUsd, change24h: st.price.change24h, source: "PancakeSwap QCOIN/USDT pool" };
    }
    if (b && b.fetchPrice) {
      var p = await b.fetchPrice();
      return { priceUsd: p.priceUsd, change24h: p.change24h, source: "PancakeSwap QCOIN/USDT pool" };
    }
    throw new Error("price unavailable");
  }
  async function fetchBnbPrice() {
    try {
      var ctrl = new AbortController();
      var t = setTimeout(function () { ctrl.abort(); }, 10000);
      var res = await fetch("https://api.binance.com/api/v3/ticker/price?symbol=BNBUSDT", { signal: ctrl.signal });
      clearTimeout(t);
      var j = await res.json();
      var p = Number(j.price);
      return p > 0 ? p : null;
    } catch (e) { return null; }
  }

  async function refresh() {
    if (state.loading) return;
    state.loading = true;
    renderAll();
    var addr = watchAddress();
    state.addr = addr;
    var jobs = [
      addr ? fetchBalances(addr) : Promise.resolve(null),
      fetchQcoinPrice(),
      fetchOrderBookPrice("QCN"),
      fetchOrderBookPrice("QMEME"),
      fetchBnbPrice()
    ];
    var r = await Promise.allSettled(jobs);
    if (addr && addr === watchAddress()) {
      if (r[0].status === "fulfilled" && r[0].value) {
        state.balances = r[0].value.tokens; state.bnb = r[0].value.bnb; state.cacheAddr = addr; state.error = false; state.at = Date.now();
      } else state.error = true;
    }
    if (!addr) { state.balances = null; state.bnb = null; }
    var prices = Object.assign({}, state.prices);
    if (r[1].status === "fulfilled" && r[1].value) prices.QCOIN = r[1].value;
    if (r[2].status === "fulfilled") prices.QCN = r[2].value ? { priceUsd: r[2].value, source: "QExchange order book (lowest sell order)" } : null;
    if (r[3].status === "fulfilled") prices.QMEME = r[3].value ? { priceUsd: r[3].value, source: "QExchange order book (lowest sell order)" } : null;
    if (r[4].status === "fulfilled" && r[4].value) prices.BNB = { priceUsd: r[4].value };
    state.prices = prices;
    state.priceError = r[1].status !== "fulfilled" && r[2].status !== "fulfilled";
    state.loading = false;
    try { localStorage.setItem(LS_CACHE, JSON.stringify({ addr: state.cacheAddr, balances: state.balances, bnb: state.bnb, prices: state.prices, at: state.at })); } catch (e) {}
    renderAll();
    checkCoinAlerts();
    if (detail && detail.view === "detail") renderDetail();
  }

  function priceOf(sym) {
    var p = state.prices[sym];
    return p && p.priceUsd > 0 ? p.priceUsd : null;
  }
  function balOf(sym) {
    var addr = watchAddress();
    if (!addr || !state.balances) return null;
    if (state.cacheAddr && state.cacheAddr.toLowerCase() !== addr.toLowerCase()) return null;
    if (sym === "BNB") return state.bnb;
    return state.balances[sym];
  }

  /* ---------------- logos elsewhere ---------------- */

  function applyLogos() {
    document.querySelectorAll(".bscq-logo").forEach(function (el) {
      if (el.querySelector("img")) return;
      el.innerHTML = logoImg("QCOIN", "lg");
      el.classList.add("q27-logo-holder");
    });
    // Testnet asset rows and directory cards for QCN / QCOIN.
    document.querySelectorAll('[data-asset-row="QCN"] .v22-coin-icon, [data-asset-row="QCOIN"] .v22-coin-icon').forEach(function (el) {
      if (el.querySelector("img")) return;
      var row = el.closest("[data-asset-row]");
      el.innerHTML = logoImg(row.getAttribute("data-asset-row"));
      el.classList.add("q27-logo-holder");
    });
    document.querySelectorAll("#v22DirectoryGrid .v22-dir-card").forEach(function (card) {
      var strong = card.querySelector(".v22-dir-head strong");
      var icon = card.querySelector(".v22-coin-icon");
      if (!strong || !icon || icon.querySelector("img")) return;
      var sym = (strong.textContent || "").split(" ")[0].trim();
      if (sym === "QCN" || sym === "QTM" || sym === "QCOIN") { icon.innerHTML = logoImg(sym === "QTM" ? "QCN" : sym); icon.classList.add("q27-logo-holder"); }
    });
    // QCOIN sheet headers (receive, history, alerts).
    document.querySelectorAll("#q26Sheet .q26-sheet-head > div").forEach(function (d) {
      if (d.querySelector(".q27-logo")) return;
      var img = document.createElement("span");
      img.innerHTML = logoImg("QCOIN", "md");
      d.classList.add("q27-head-with-logo");
      d.insertBefore(img.firstChild, d.firstChild);
    });
    // Send button on the QCOIN card tools (same read-only pattern as Receive).
    document.querySelectorAll("[data-q26-tools]").forEach(function (tools) {
      tools.style.gridTemplateColumns = "repeat(4,1fr)";
      if (tools.querySelector('[data-q27-send]')) return;
      var b = document.createElement("button");
      b.type = "button";
      b.setAttribute("data-q27-send", "QCOIN");
      b.innerHTML = '<span class="ic">&#128228;</span>Send';
      tools.insertBefore(b, tools.firstChild);
      b.addEventListener("click", function () { openDetail("QCOIN", "send"); });
    });
  }

  /* ---------------- asset list ---------------- */

  function listHtml(kind) {
    return '<div class="card q27-list-card" data-q27-list="' + kind + '">' +
      '<div class="q27-list-head"><div><h2>BNB Smart Chain coins</h2><p class="q27-sub">Real QCOIN, QCN and QMEME (BEP-20) and BNB. Tap a coin for Send, Receive, History and alerts.</p></div>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-q27-refresh title="Refresh">&#8635;</button></div>' +
      '<div class="q27-rows" data-q27-rows></div>' +
      '<div class="q27-total" data-q27-total></div>' +
      '<div class="q27-foot" data-q27-foot></div></div>';
  }
  function rowHtml(sym) {
    var addr = watchAddress();
    var bal = balOf(sym);
    var price = priceOf(sym);
    var isBnb = sym === "BNB";
    var name = isBnb ? "BNB" : TOKENS[sym].name;
    var sub = isBnb ? "Native coin · gas" : "BEP-20";
    var val = bal != null && price ? fmtUsd(bal * price) : (bal != null ? "" : "");
    return '<button type="button" class="q27-row" data-q27-coin="' + sym + '">' +
      (isBnb ? BNB_ICON : logoImg(sym)) +
      '<span class="q27-row-main"><span class="q27-row-sym">' + sym + ' <span class="q27-row-name">' + esc(name === sym ? "" : name) + '</span></span>' +
      '<span class="q27-row-sub">' + esc(sub) + (price ? " · " + fmtPrice(price) : "") + '</span>' +
      (isBnb ? "" : '<span class="q27-row-sub q27-row-contract">' + esc(short(TOKENS[sym].address)) + "</span>") + '</span>' +
      '<span class="q27-row-right"><span class="q27-row-bal">' + (!addr ? "—" : bal == null ? (state.loading ? "…" : "—") : fmtAmount(bal, isBnb ? 6 : 4)) + '</span>' +
      '<span class="q27-row-usd">' + esc(val) + '</span></span>' +
      '<span class="q27-chev" aria-hidden="true">&#8250;</span></button>';
  }
  function renderLists() {
    var addr = watchAddress();
    document.querySelectorAll("[data-q27-list]").forEach(function (card) {
      var rows = card.querySelector("[data-q27-rows]");
      rows.innerHTML = ORDER.map(rowHtml).join("") + rowHtml("BNB");
      rows.querySelectorAll("[data-q27-coin]").forEach(function (b) {
        b.addEventListener("click", function () { openDetail(b.getAttribute("data-q27-coin"), "detail"); });
      });
      var total = 0, known = false;
      ORDER.concat(["BNB"]).forEach(function (s) { var b = balOf(s), p = priceOf(s); if (b != null && p) { total += b * p; known = true; } });
      card.querySelector("[data-q27-total]").innerHTML = addr && known ? '<span>Estimated value</span><strong>' + fmtUsd(total) + "</strong>" : "";
      var foot = card.querySelector("[data-q27-foot]");
      if (!addr) foot.textContent = "Add your BNB Smart Chain address on the QCOIN card above to see your real balances.";
      else if (state.error) foot.textContent = "Could not refresh balances from BNB Smart Chain. " + (state.at ? "Showing saved balances from " + ago(state.at) + "." : "Tap ↻ to try again.");
      else foot.textContent = state.loading ? "Reading balances from BNB Smart Chain…" : "Balances read from BNB Smart Chain · updated " + ago(state.at) + " · read-only";
      var rf = card.querySelector("[data-q27-refresh]");
      if (!rf.dataset.bound) { rf.dataset.bound = "1"; rf.addEventListener("click", function () { refresh(); if (window.QChainBscQcoin && window.QChainBscQcoin.refresh) window.QChainBscQcoin.refresh(); }); }
    });
  }
  function insertLists() {
    document.querySelectorAll("[data-bscq-card]").forEach(function (card) {
      var kind = card.getAttribute("data-bscq-card");
      if (document.querySelector('[data-q27-list="' + kind + '"]')) return;
      var holder = document.createElement("div");
      holder.innerHTML = listHtml(kind);
      card.parentNode.insertBefore(holder.firstChild, card.nextSibling);
    });
  }
  function renderAll() { applyLogos(); renderLists(); }

  /* ---------------- detail page & sheets ---------------- */

  var detail = null; // { sym, view }
  var overlay = null;

  function closeDetail() {
    if (overlay) overlay.remove();
    overlay = null; detail = null;
    document.body.classList.remove("q27-open");
  }
  function openDetail(sym, view) {
    if (overlay) overlay.remove();
    detail = { sym: sym, view: view || "detail" };
    overlay = document.createElement("div");
    overlay.className = "q27-overlay";
    overlay.id = "q27Overlay";
    overlay.innerHTML = '<div class="q27-page" role="dialog" aria-modal="true" id="q27Page"></div>';
    overlay.addEventListener("click", function (e) { if (e.target === overlay) closeDetail(); });
    document.body.appendChild(overlay);
    document.body.classList.add("q27-open");
    renderDetail();
    if (detail.view === "history") loadHistory(sym);
  }
  function page() { return overlay ? overlay.querySelector("#q27Page") : null; }

  function detailHead(sym, title) {
    var back = detail.view !== "detail";
    return '<div class="q27-page-head">' +
      (back ? '<button type="button" class="q27-iconbtn" data-q27="back" aria-label="Back">&#8592;</button>' : "") +
      (sym === "BNB" ? BNB_ICON : logoImg(sym, "md")) +
      '<div class="q27-page-title"><h3>' + title + '</h3><div class="q27-badges"><span class="q27-badge">BNB Smart Chain</span>' + (sym === "BNB" ? "" : '<span class="q27-badge">BEP-20</span>') + '<span class="q27-badge ro">&#128065; Read-only</span></div></div>' +
      '<button type="button" class="q27-iconbtn" data-q27="close" aria-label="Close">&#10005;</button></div>';
  }
  function bindHead(p) {
    var c = p.querySelector('[data-q27="close"]');
    if (c) c.addEventListener("click", closeDetail);
    var b = p.querySelector('[data-q27="back"]');
    if (b) b.addEventListener("click", function () { detail.view = "detail"; renderDetail(); });
  }

  function renderDetail() {
    var p = page();
    if (!p || !detail) return;
    var sym = detail.sym;
    if (detail.view === "send") return renderSend(p);
    if (detail.view === "receive") return renderReceive(p);
    if (detail.view === "history") return renderHistory(p);
    if (detail.view === "alerts") return renderAlerts(p);
    var addr = watchAddress();
    var bal = balOf(sym);
    var price = priceOf(sym);
    var t = TOKENS[sym];
    var pinfo = state.prices[sym];
    var chg = pinfo && pinfo.change24h != null && isFinite(pinfo.change24h) ? pinfo.change24h : null;
    var alerts = sym === "BNB" ? 0 : loadAlerts(sym).filter(function (a) { return !a.triggered; }).length;
    var html = detailHead(sym, sym === "BNB" ? "BNB" : sym + " · " + esc(t.name)) +
      '<div class="q27-hero">' + (sym === "BNB" ? BNB_ICON.replace("q27-bnb", "q27-bnb xl") : logoImg(sym, "xl")) +
      '<div class="q27-hero-bal">' + (!addr ? "—" : bal == null ? (state.loading ? "…" : "—") : fmtAmount(bal, 6)) + ' <span>' + sym + '</span></div>' +
      '<div class="q27-hero-usd">' + (bal != null && price ? "≈ " + fmtUsd(bal * price) : "") + "</div></div>" +
      '<div class="q27-actions">' +
      '<button type="button" data-q27-view="send"><span class="ic">&#128228;</span>Send</button>' +
      '<button type="button" data-q27-view="receive"><span class="ic">&#128229;</span>Receive</button>' +
      (sym === "BNB" ? "" : '<button type="button" data-q27-view="history"><span class="ic">&#128220;</span>History</button>') +
      (sym === "BNB" ? "" : '<button type="button" data-q27-view="alerts"><span class="ic">&#128276;</span>Alerts' + (alerts ? '<span class="q27-dot">' + alerts + "</span>" : "") + "</button>") +
      "</div>" +
      '<div class="q27-grid">' +
      '<div class="q27-box"><span class="label">Price (USDT)</span><strong>' + fmtPrice(price) + "</strong>" + (chg != null ? '<span class="' + (chg > 0 ? "q27-up" : chg < 0 ? "q27-down" : "") + '">' + (chg > 0 ? "+" : "") + chg.toFixed(2) + "% 24h</span>" : "") + "</div>" +
      '<div class="q27-box"><span class="label">Network</span><strong>BNB Smart Chain</strong></div>' +
      (t ? '<div class="q27-box"><span class="label">Total supply</span><strong>' + t.supply + "</strong></div>" : "") +
      (t ? '<div class="q27-box"><span class="label">Decimals</span><strong>18</strong></div>' : "") +
      "</div>" +
      (pinfo && pinfo.source ? '<div class="q27-sub">Price source: ' + esc(pinfo.source) + ".</div>" : "") +
      (t ? '<div class="q27-contract"><span class="label">Contract</span><code>' + t.address + '</code><button type="button" class="btn btn-ghost btn-sm" data-q27="copyc">&#128203; Copy</button></div>' : "") +
      '<div class="q27-contract"><span class="label">Your address</span><code>' + (addr ? esc(addr) : "Not added yet") + "</code></div>" +
      '<div class="q27-links">' +
      (t ? '<a class="btn btn-ghost btn-sm" target="_blank" rel="noopener noreferrer" href="https://bscscan.com/token/' + t.address + (addr ? "?a=" + addr : "") + '">&#128270; BscScan</a>' : '<a class="btn btn-ghost btn-sm" target="_blank" rel="noopener noreferrer" href="https://bscscan.com/address/' + (addr || "") + '">&#128270; BscScan</a>') +
      (sym !== "BNB" ? '<a class="btn btn-ghost btn-sm" target="_blank" rel="noopener noreferrer" href="https://qexchange.onrender.com">&#128200; QExchange</a>' : "") +
      (sym === "QCOIN" ? '<a class="btn btn-sm q27-buy" target="_blank" rel="noopener noreferrer" href="https://pancakeswap.finance/swap?chain=bsc&inputCurrency=' + USDT + "&outputCurrency=" + t.address + '">&#129374; PancakeSwap</a>' : "") +
      "</div>" +
      '<div class="q27-msg" data-q27="msg"></div>' +
      '<div class="q27-sub">This wallet only reads public blockchain data for BNB Smart Chain. It never asks for your private key or seed phrase.</div>';
    p.innerHTML = html;
    bindHead(p);
    p.querySelectorAll("[data-q27-view]").forEach(function (b) {
      b.addEventListener("click", function () {
        var v = b.getAttribute("data-q27-view");
        if (sym === "QCOIN" && (v === "history" || v === "alerts" || v === "receive") && window.QChainQcoinTools && window.QChainQcoinTools.openSheet) {
          closeDetail();
          window.QChainQcoinTools.openSheet(v);
          setTimeout(applyLogos, 0);
          return;
        }
        detail.view = v;
        renderDetail();
        if (v === "history") loadHistory(sym);
      });
    });
    var cc = p.querySelector('[data-q27="copyc"]');
    if (cc) cc.addEventListener("click", async function () { var ok = await copyText(t.address); msg(p, ok ? "Contract address copied." : "Contract: " + t.address, ok ? "ok" : ""); });
  }

  function msg(p, text, cls) {
    var m = p.querySelector('[data-q27="msg"]');
    if (m) { m.textContent = text; m.className = "q27-msg " + (cls || ""); }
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
  function qrSvg(text) {
    if (!window.QChainQR || !window.QChainQR.renderSVG) throw new Error("QR library missing");
    return window.QChainQR.renderSVG(text, 230);
  }

  function needAddr(sym) {
    return '<div class="q27-note">Add your BNB Smart Chain address on the QCOIN card first to use ' + esc(sym) + " Send and Receive.</div>";
  }

  function renderSend(p) {
    var sym = detail.sym;
    var addr = watchAddress();
    var bal = balOf(sym);
    var t = TOKENS[sym];
    var body;
    if (!addr) body = needAddr(sym);
    else {
      body = '<div class="q27-sendcoin">' + (sym === "BNB" ? BNB_ICON : logoImg(sym, "md")) + '<div><strong>Send ' + sym + "</strong><div class=\"q27-sub\" style=\"margin:0\">Available: " + (bal == null ? "—" : fmtAmount(bal, 6)) + " " + sym + "</div></div></div>" +
        '<div class="q27-warn">&#128274; QChain Wallet is <strong>read-only</strong> on BNB Smart Chain: it never holds your private key, so it cannot sign a transfer. Send ' + sym + " from the wallet that holds your key (for example MetaMask or Trust Wallet) with the same address.</div>" +
        '<div class="q27-steps"><div><b>1.</b> Open MetaMask or Trust Wallet and switch to <b>BNB Smart Chain</b>.</div>' +
        "<div><b>2.</b> Choose <b>" + sym + "</b>" + (t ? " (contract " + short(t.address) + ")" : "") + " and tap <b>Send</b>.</div>" +
        "<div><b>3.</b> Paste the recipient's 0x address, enter the amount, and keep a little BNB for the network fee.</div></div>" +
        '<div class="q27-contract"><span class="label">Sending from</span><code>' + esc(addr) + "</code></div>" +
        (t ? '<div class="q27-contract"><span class="label">' + sym + ' contract (BEP-20)</span><code>' + t.address + "</code></div>" : "") +
        '<div class="q27-actions-row"><button type="button" class="btn btn-primary btn-sm" data-q27="copyfrom">&#128203; Copy my address</button>' +
        (t ? '<button type="button" class="btn btn-ghost btn-sm" data-q27="copyc">&#128203; Copy contract</button>' : "") +
        '<a class="btn btn-ghost btn-sm" target="_blank" rel="noopener noreferrer" href="https://metamask.app.link/send/' + (t ? t.address + "@56" : "bnb@56") + '">&#129418; Open MetaMask</a></div>' +
        '<div class="q27-msg" data-q27="msg"></div>';
    }
    p.innerHTML = detailHead(sym, "&#128228; Send " + sym) + body;
    bindHead(p);
    var cf = p.querySelector('[data-q27="copyfrom"]');
    if (cf) cf.addEventListener("click", async function () { var ok = await copyText(addr); msg(p, ok ? "Your address was copied." : "Copy failed. Long-press the address to copy it.", ok ? "ok" : "err"); });
    var cc = p.querySelector('[data-q27="copyc"]');
    if (cc) cc.addEventListener("click", async function () { var ok = await copyText(t.address); msg(p, ok ? sym + " contract copied. In MetaMask use Import tokens and paste it if " + sym + " is not listed." : "Contract: " + t.address, ok ? "ok" : ""); });
  }

  function renderReceive(p) {
    var sym = detail.sym;
    var addr = watchAddress();
    var t = TOKENS[sym];
    var body;
    if (!addr) body = needAddr(sym);
    else {
      var svg;
      try { svg = qrSvg(addr); } catch (e) { svg = '<div class="q27-sub">QR code unavailable</div>'; }
      body = '<div class="q27-recvcoin">' + (sym === "BNB" ? BNB_ICON : logoImg(sym)) + "<strong>Receive " + sym + " on BNB Smart Chain</strong></div>" +
        '<div class="q27-qr" data-qr-text="' + esc(addr) + '">' + svg + "</div>" +
        '<div class="q27-addr">' + esc(addr) + "</div>" +
        '<div class="q27-warn">&#9888;&#65039; Send only <strong>' + sym + " on BNB Smart Chain (BEP-20 / BSC)</strong> to this address. Tokens sent on another network can be lost.</div>" +
        (t ? '<div class="q27-contract"><span class="label">' + sym + ' contract</span><code>' + t.address + "</code></div>" : "") +
        '<div class="q27-actions-row"><button type="button" class="btn btn-primary btn-sm" data-q27="rcopy">&#128203; Copy address</button>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-q27="rshare">&#128228; Share</button></div>' +
        '<div class="q27-msg" data-q27="msg"></div>';
    }
    p.innerHTML = detailHead(sym, "&#128229; Receive " + sym) + body;
    bindHead(p);
    var c = p.querySelector('[data-q27="rcopy"]');
    if (c) c.addEventListener("click", async function () { var ok = await copyText(addr); msg(p, ok ? "Address copied." : "Copy failed. Long-press the address to copy it.", ok ? "ok" : "err"); });
    var sh = p.querySelector('[data-q27="rshare"]');
    if (sh) sh.addEventListener("click", async function () {
      var text = "My " + sym + " address on BNB Smart Chain:\n" + addr + (t ? "\n" + sym + " contract (BEP-20): " + t.address : "") + "\n\nSend only BNB Smart Chain (BSC) assets to this address.";
      try {
        if (navigator.share) { await navigator.share({ title: "My " + sym + " address", text: text }); return; }
      } catch (e) { if (e && e.name === "AbortError") return; }
      var ok = await copyText(text);
      msg(p, ok ? "Sharing is not available here, so the address was copied instead." : "Could not share. Use Copy address.", ok ? "ok" : "err");
    });
  }

  /* ---------------- history (QCN, QMEME) ---------------- */

  var hist = {}; // sym -> { addr, items, scannedTo, coveredFrom, loading, done, error, rangesDone, rangesTotal, run }
  function hstate(sym) {
    if (!hist[sym]) hist[sym] = { addr: "", items: [], scannedTo: 0, coveredFrom: 0, loading: false, done: false, error: "", run: 0 };
    return hist[sym];
  }
  function loadHistCache(sym, addr) {
    try { return JSON.parse(localStorage.getItem(LS_HIST + sym + ":" + addr.toLowerCase()) || "null"); } catch (e) { return null; }
  }
  function saveHistCache(sym) {
    var h = hstate(sym);
    try { localStorage.setItem(LS_HIST + sym + ":" + h.addr.toLowerCase(), JSON.stringify({ items: h.items.slice(0, 300), scannedTo: h.scannedTo, coveredFrom: h.coveredFrom })); } catch (e) {}
  }
  function pause(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }
  async function logsVia(r, token, from, to, latest) {
    if (r.recentOnly && latest - from > 9000) throw new Error("range too old for this RPC");
    var out = [];
    for (var f = from; f <= to; f += r.span) {
      var t = Math.min(f + r.span - 1, to);
      var j = null;
      for (var attempt = 0; attempt < 4; attempt++) {
        try {
          j = await postJson(r.url, { jsonrpc: "2.0", id: 1, method: "eth_getLogs", params: [{ address: token, fromBlock: hexNum(f), toBlock: hexNum(t), topics: [TRANSFER_TOPIC] }] }, 30000);
          if (j && j.error) throw new Error(j.error.message || "rpc error");
          if (!j || !Array.isArray(j.result)) throw new Error("bad result");
          break;
        } catch (e) {
          j = null;
          if (attempt === 3) throw e;
          await pause(1200 * (attempt + 1));
        }
      }
      out = out.concat(j.result);
      await pause(120);
    }
    return out;
  }
  async function getLogs(token, from, to, latest) {
    var lastErr = null;
    for (var i = 0; i < LOG_RPCS.length; i++) {
      try { return await logsVia(LOG_RPCS[i], token, from, to, latest); }
      catch (e) { lastErr = e; }
    }
    throw lastErr || new Error("No RPC could return transfer logs");
  }
  function logToItem(l, addr, sym) {
    var from = topicAddr(l.topics[1]);
    var to = topicAddr(l.topics[2]);
    var me = addr.toLowerCase();
    var dir = to === me ? (from === me ? "self" : "in") : "out";
    var raw = BigInt(l.data && l.data !== "0x" ? l.data : "0x0");
    return { hash: l.transactionHash, logIndex: parseInt(l.logIndex, 16) || 0, block: parseInt(l.blockNumber, 16), ts: l.blockTimestamp ? parseInt(l.blockTimestamp, 16) : 0, from: from, to: to, dir: dir, counterparty: dir === "in" ? from : to, mint: from === ZERO, sym: sym, amount: fromUnits(raw, 18) };
  }
  async function fillTimestamps(items) {
    var missing = {};
    items.forEach(function (it) { if (!it.ts) missing[it.block] = true; });
    var blocks = Object.keys(missing).slice(0, 40);
    for (var i = 0; i < blocks.length; i++) {
      try {
        var b = await rpcOne("eth_getBlockByNumber", [hexNum(blocks[i]), false]);
        var ts = parseInt(b.timestamp, 16);
        items.forEach(function (it) { if (String(it.block) === blocks[i]) it.ts = ts; });
      } catch (e) {}
    }
  }
  async function loadHistory(sym) {
    if (sym === "QCOIN" || sym === "BNB") return;
    var h = hstate(sym);
    var addr = watchAddress();
    if (!addr) { h.addr = ""; h.items = []; renderDetail(); return; }
    if (h.loading && h.addr.toLowerCase() === addr.toLowerCase()) return;
    var run = ++h.run;
    if (h.addr.toLowerCase() !== addr.toLowerCase()) {
      h.addr = addr; h.items = []; h.scannedTo = 0; h.coveredFrom = 0; h.done = false;
      var c = loadHistCache(sym, addr);
      if (c && Array.isArray(c.items)) { h.items = c.items; h.scannedTo = c.scannedTo || 0; h.coveredFrom = c.coveredFrom || 0; }
    }
    h.loading = true; h.error = "";
    renderDetail();
    try {
      var latest = parseInt(await rpcOne("eth_blockNumber", []), 16);
      // Jobs of CHUNK blocks, newest first: forward scan of new blocks, then backfill to deployment.
      var CHUNK = 10000;
      var fwd = [], back = [], f;
      if (h.scannedTo) { for (f = h.scannedTo + 1; f <= latest;) { var t1 = Math.min(f + CHUNK - 1, latest); fwd.push({ r: [f, t1], kind: "fwd" }); f = t1 + 1; } }
      var backEnd = h.coveredFrom ? h.coveredFrom - 1 : (h.scannedTo ? SCAN_START - 1 : latest);
      for (f = SCAN_START; f <= backEnd;) { var t2 = Math.min(f + CHUNK - 1, backEnd); back.push({ r: [f, t2], kind: "back" }); f = t2 + 1; }
      back.reverse();
      var jobs = fwd.concat(back);
      h.rangesTotal = jobs.length; h.rangesDone = 0;
      var me = "0x" + padAddr(addr);
      var top = latest;
      for (var i = 0; i < jobs.length; i++) {
        if (run !== h.run) return;
        var logs = await getLogs(TOKENS[sym].address, jobs[i].r[0], jobs[i].r[1], latest);
        if (run !== h.run) return;
        var meL = addr.toLowerCase();
        var items = logs.filter(function (l) { return l.topics && l.topics.length >= 3 && (topicAddr(l.topics[1]) === meL || topicAddr(l.topics[2]) === meL); }).map(function (l) { return logToItem(l, addr, sym); });
        await fillTimestamps(items);
        var map = {};
        h.items.concat(items).forEach(function (it) { map[it.hash + ":" + it.logIndex] = it; });
        h.items = Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return b.block - a.block || b.logIndex - a.logIndex; });
        if (jobs[i].kind === "fwd") h.scannedTo = Math.max(h.scannedTo || 0, jobs[i].r[1]);
        else {
          if (!h.scannedTo) h.scannedTo = top;
          h.coveredFrom = jobs[i].r[0];
        }
        h.rangesDone++;
        saveHistCache(sym);
        if (detail && detail.sym === sym && detail.view === "history") renderDetail();
      }
      h.scannedTo = Math.max(h.scannedTo || 0, latest);
      if (!h.coveredFrom) h.coveredFrom = SCAN_START;
      saveHistCache(sym);
      h.done = true;
    } catch (e) {
      h.error = "Could not load the full history from BNB Smart Chain right now. " + (h.items.length ? "Showing saved transfers." : "Tap Refresh to try again.");
    }
    if (run !== h.run) return;
    h.loading = false;
    if (detail && detail.sym === sym && detail.view === "history") renderDetail();
  }
  function txHtml(it, sym) {
    var isIn = it.dir === "in";
    var sign = it.dir === "self" ? "" : isIn ? "+" : "−";
    var dirText = it.dir === "self" ? "Self transfer" : isIn ? "Received" : "Sent";
    var cp = it.counterparty === ZERO ? "token creation" : short(it.counterparty) + (it.counterparty === ORDERBOOK.toLowerCase() ? " (QExchange order book)" : "");
    return '<a class="q27-tx" href="https://bscscan.com/tx/' + esc(it.hash) + '" target="_blank" rel="noopener noreferrer">' +
      logoImg(sym, "sm") +
      '<span class="q27-tx-main"><span class="q27-tx-top"><span>' + (isIn ? "&#11015;&#65039; " : "&#11014;&#65039; ") + dirText + (it.mint ? ' <span class="q27-tag">Created at launch</span>' : "") + '</span><span class="amt ' + (isIn ? "in" : "out") + '">' + sign + fmtAmount(it.amount) + " " + sym + "</span></span>" +
      '<span class="meta"><span>' + (isIn ? "From " : "To ") + esc(cp) + "</span><span>" + esc(fmtTime(it.ts)) + "</span><span>BscScan &#8599;</span></span></span></a>";
  }
  function renderHistory(p) {
    var sym = detail.sym;
    var h = hstate(sym);
    var addr = watchAddress();
    var body;
    if (!addr) body = '<div class="q27-note">Add your BNB Smart Chain address on the QCOIN card first to see its real ' + sym + " transfers.</div>";
    else {
      var pct = h.done ? 100 : Math.max(0, Math.min(99, Math.round((h.rangesDone || 0) / Math.max(1, h.rangesTotal || 1) * 100)));
      var status = h.loading ? "Scanning BNB Smart Chain (newest first)… " + pct + "%" : h.error ? h.error : h.done ? "Up to date · " + h.items.length + " transfer" + (h.items.length === 1 ? "" : "s") : "";
      body = '<div class="q27-sub">Address <code>' + esc(addr) + "</code></div>" +
        '<div class="q27-hist-bar"><span class="q27-sub" style="margin:0">' + esc(status) + '</span><button type="button" class="btn btn-ghost btn-sm" data-q27="hreload">&#8635; Refresh</button></div>' +
        (h.loading ? '<div class="q27-progress"><div style="width:' + pct + '%"></div></div>' : "") +
        '<div class="q27-txlist">' + (h.items.length ? h.items.map(function (it) { return txHtml(it, sym); }).join("") : (!h.loading && !h.error && h.done ? '<div class="q27-sub">No ' + sym + " transfers found for this address.</div>" : "")) + "</div>" +
        '<div class="q27-sub">Real ' + sym + " (BEP-20) transfers read from public BNB Smart Chain nodes. Tap a transfer to open it on BscScan.</div>";
    }
    p.innerHTML = detailHead(sym, "&#128220; " + sym + " history") + body;
    bindHead(p);
    var r = p.querySelector('[data-q27="hreload"]');
    if (r) r.addEventListener("click", function () { loadHistory(sym); });
  }

  /* ---------------- price alerts (QCN, QMEME; QCOIN uses its own alerts) ---------------- */

  function loadAlerts(sym) {
    try { var a = JSON.parse(localStorage.getItem(LS_ALERTS) || "{}"); return Array.isArray(a[sym]) ? a[sym] : []; } catch (e) { return []; }
  }
  function saveAlerts(sym, list) {
    var a = {};
    try { a = JSON.parse(localStorage.getItem(LS_ALERTS) || "{}") || {}; } catch (e) {}
    a[sym] = list;
    try { localStorage.setItem(LS_ALERTS, JSON.stringify(a)); } catch (e) {}
  }
  function alertHit(a, price) {
    if (!a || a.triggered || !(price > 0)) return null;
    if (a.type === "above") return price >= a.target ? "above" : null;
    if (a.type === "below") return price <= a.target ? "below" : null;
    if (a.type === "pct" && a.basePrice > 0) {
      var ch = (price - a.basePrice) / a.basePrice * 100;
      if (ch >= a.pct) return "up";
      if (ch <= -a.pct) return "down";
    }
    return null;
  }
  function alertLabel(a) {
    if (a.type === "above") return "Above " + fmtPrice(a.target);
    if (a.type === "below") return "Below " + fmtPrice(a.target);
    return "Moves ±" + a.pct + "% from " + fmtPrice(a.basePrice);
  }
  function banner(sym, title, body) {
    var b = document.getElementById("q27Banner");
    if (!b) {
      b = document.createElement("div");
      b.id = "q27Banner";
      b.className = "q27-banner";
      document.body.appendChild(b);
    }
    b.innerHTML = logoImg(sym, "md") + '<div><strong>' + esc(title) + "</strong><span>" + esc(body) + '</span></div><button type="button" class="q27-iconbtn" aria-label="Dismiss">&#10005;</button>';
    b.classList.add("show");
    b.querySelector("button").onclick = function () { b.classList.remove("show"); };
    try {
      if (typeof Notification !== "undefined" && Notification.permission === "granted") new Notification(title, { body: body, icon: TOKENS[sym].logo });
    } catch (e) {}
  }
  function checkCoinAlerts() {
    ["QCN", "QMEME"].forEach(function (sym) {
      var price = priceOf(sym);
      if (!price) return;
      var list = loadAlerts(sym);
      var changed = false;
      list.forEach(function (a) {
        var hit = alertHit(a, price);
        if (!hit) return;
        a.triggered = true; a.triggeredAt = Date.now(); a.triggeredPrice = price;
        changed = true;
        banner(sym, sym + " price alert: " + (hit === "above" ? "above " + fmtPrice(a.target) : hit === "below" ? "below " + fmtPrice(a.target) : "moved " + (hit === "up" ? "+" : "−") + a.pct + "%"), sym + " is now " + fmtPrice(price) + " (QExchange order book).");
      });
      if (changed) saveAlerts(sym, list);
    });
    if (detail && detail.view === "alerts") renderDetail();
  }
  function renderAlerts(p) {
    var sym = detail.sym;
    var price = priceOf(sym);
    var list = loadAlerts(sym);
    var items = list.length ? list.map(function (a) {
      var st = a.triggered ? "Triggered " + ago(a.triggeredAt) + " at " + fmtPrice(a.triggeredPrice) : "Watching · set " + ago(a.createdAt);
      return '<div class="q27-alert' + (a.triggered ? " hit" : "") + '">' + logoImg(sym, "sm") + '<div class="q27-alert-main"><div class="t">' + esc(alertLabel(a)) + '</div><div class="s">' + st + '</div></div><button type="button" class="btn btn-ghost btn-sm" data-q27-del="' + esc(a.id) + '">Delete</button></div>';
    }).join("") : '<div class="q27-sub">No alerts yet. Add one above.</div>';
    p.innerHTML = detailHead(sym, "&#128276; " + sym + " price alerts") +
      '<div class="q27-sub">Current ' + sym + " price: <strong>" + fmtPrice(price) + "</strong> (QExchange order book)</div>" +
      '<div class="q27-form">' +
      '<div class="q27-frow"><label>Alert me if ' + sym + ' goes above</label><input data-q27="above" type="text" inputmode="decimal" placeholder="e.g. ' + (sym === "QCN" ? "1.10" : "0.00000002") + '" /><button type="button" class="btn btn-primary btn-sm" data-q27="addAbove">Set</button></div>' +
      '<div class="q27-frow"><label>Alert me if ' + sym + ' goes below</label><input data-q27="below" type="text" inputmode="decimal" placeholder="e.g. ' + (sym === "QCN" ? "0.90" : "0.000000005") + '" /><button type="button" class="btn btn-primary btn-sm" data-q27="addBelow">Set</button></div>' +
      '<div class="q27-frow"><label>Alert me if ' + sym + ' moves ± % from now</label><input data-q27="pct" type="text" inputmode="decimal" placeholder="e.g. 10" /><button type="button" class="btn btn-primary btn-sm" data-q27="addPct">Set</button></div>' +
      '</div><div class="q27-msg" data-q27="msg"></div>' +
      '<div class="q27-hist-bar"><strong style="font-size:14px">Your alerts</strong><button type="button" class="btn btn-ghost btn-sm" data-q27="acheck">Check now</button></div>' +
      "<div>" + items + "</div>" +
      '<div class="q27-sub">Each alert notifies you once. Alerts are checked while the app is open and are saved only on this device.</div>';
    bindHead(p);
    var num = function (k) { var n = Number(String(p.querySelector('[data-q27="' + k + '"]').value || "").replace(/,/g, "").trim()); return isFinite(n) ? n : NaN; };
    var add = function (a, text) {
      a.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      a.createdAt = Date.now();
      var l = loadAlerts(sym); l.push(a); saveAlerts(sym, l);
      renderDetail();
      msg(page(), text, "ok");
    };
    var level = function (type) {
      var v = num(type);
      if (!(v > 0)) { msg(p, "Enter a price greater than 0.", "err"); return; }
      if (price > 0 && type === "above" && v <= price) { msg(p, "That price is not above the current price (" + fmtPrice(price) + ").", "err"); return; }
      if (price > 0 && type === "below" && v >= price) { msg(p, "That price is not below the current price (" + fmtPrice(price) + ").", "err"); return; }
      add({ type: type, target: v }, "Alert set: " + type + " " + fmtPrice(v));
    };
    p.querySelector('[data-q27="addAbove"]').addEventListener("click", function () { level("above"); });
    p.querySelector('[data-q27="addBelow"]').addEventListener("click", function () { level("below"); });
    p.querySelector('[data-q27="addPct"]').addEventListener("click", function () {
      var v = num("pct");
      if (!(v > 0) || v > 10000) { msg(p, "Enter a percentage greater than 0, for example 10.", "err"); return; }
      if (!(price > 0)) { msg(p, "Could not read the current price. Try again.", "err"); return; }
      add({ type: "pct", pct: v, basePrice: price }, "Alert set: moves ±" + v + "% from " + fmtPrice(price));
    });
    p.querySelector('[data-q27="acheck"]').addEventListener("click", function () { refresh(); });
    p.querySelectorAll("[data-q27-del]").forEach(function (b) {
      b.addEventListener("click", function () {
        saveAlerts(sym, loadAlerts(sym).filter(function (a) { return a.id !== b.getAttribute("data-q27-del"); }));
        renderDetail();
      });
    });
  }

  /* ---------------- QUSDT removal (retired) ---------------- */

  var LEGACY = "Q" + "USDT";
  function scrubText(s) {
    if (!s || s.indexOf(LEGACY) < 0 && s.toLowerCase().indexOf(LEGACY.toLowerCase()) < 0) return s;
    return s.replace(new RegExp(LEGACY, "g"), "USDT (demo)").replace(new RegExp(LEGACY.toLowerCase(), "g"), "usdt-demo");
  }
  function scrubDom(root) {
    if (!root) return;
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var n;
    while ((n = walker.nextNode())) {
      var p = n.parentNode;
      if (p && (p.nodeName === "SCRIPT" || p.nodeName === "STYLE")) continue;
      var v = scrubText(n.nodeValue);
      if (v !== n.nodeValue) n.nodeValue = v;
    }
    var els = root.querySelectorAll ? root.querySelectorAll("[placeholder],[title],[aria-label],option") : [];
    Array.prototype.forEach.call(els, function (el) {
      ["placeholder", "title", "aria-label"].forEach(function (a) {
        if (el.hasAttribute(a)) { var v = scrubText(el.getAttribute(a)); if (v !== el.getAttribute(a)) el.setAttribute(a, v); }
      });
    });
  }
  function watchRetired() {
    scrubDom(document.body);
    if (typeof MutationObserver === "undefined") return;
    new MutationObserver(function (muts) {
      muts.forEach(function (m) {
        if (m.type === "characterData") {
          var v = scrubText(m.target.nodeValue);
          if (v !== m.target.nodeValue) m.target.nodeValue = v;
        } else {
          Array.prototype.forEach.call(m.addedNodes, function (nd) {
            if (nd.nodeType === 3) { var v = scrubText(nd.nodeValue); if (v !== nd.nodeValue) nd.nodeValue = v; }
            else if (nd.nodeType === 1) scrubDom(nd);
          });
        }
      });
      applyLogosSoon();
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  }
  var logoTimer = null;
  function applyLogosSoon() {
    if (logoTimer) return;
    logoTimer = setTimeout(function () { logoTimer = null; applyLogos(); }, 150);
  }

  /* ---------------- styles ---------------- */

  var CSS = [
    ".q27-logo{width:40px;height:40px;border-radius:50%;object-fit:cover;flex:0 0 auto;display:inline-block;vertical-align:middle}",
    ".q27-logo.lg{width:42px;height:42px}.q27-logo.md{width:32px;height:32px}.q27-logo.sm{width:26px;height:26px}.q27-logo.xl{width:72px;height:72px}",
    ".q27-bnb{display:inline-grid;place-items:center}.q27-bnb svg{width:40px;height:40px;display:block}.q27-bnb.xl svg{width:72px;height:72px}",
    ".q27-logo-holder{background:transparent!important;border-color:transparent!important;padding:0!important;overflow:visible;display:grid;place-items:center}",
    ".bscq-logo.q27-logo-holder{box-shadow:none}",
    ".q27-logo-holder img{width:100%;height:100%}",
    ".q26-sheet-head > div.q27-head-with-logo{display:grid;grid-template-columns:auto 1fr;column-gap:10px;align-items:center}",
    ".q27-head-with-logo > .q27-logo{grid-row:1 / span 2}",
    ".q27-list-card{margin-bottom:16px;border:1px solid rgba(243,186,47,.35)}",
    ".q27-list-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:8px}",
    ".q27-list-head h2{font-size:17px;margin:0 0 2px}",
    ".q27-sub{font-size:12px;opacity:.78;line-height:1.45;margin:2px 0 8px}",
    ".q27-rows{display:flex;flex-direction:column;gap:8px}",
    ".q27-row{display:flex;align-items:center;gap:10px;width:100%;text-align:left;padding:10px;border-radius:14px;border:1px solid var(--border,#22304f);background:rgba(7,11,20,.55);color:inherit;cursor:pointer;font:inherit}",
    ".q27-row:active{transform:scale(.99)}",
    ".q27-row-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column}",
    ".q27-row-sym{font-weight:800;font-size:15px;white-space:nowrap}.q27-row-name{font-weight:500;font-size:12px;opacity:.75;margin-left:4px}",
    ".q27-row-sub{font-size:11.5px;white-space:nowrap;opacity:.72;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".q27-row-right{display:flex;flex-direction:column;align-items:flex-end}",
    ".q27-row-bal{font-weight:800;font-size:14px}.q27-row-usd{font-size:11.5px;color:#f3ba2f}",
    ".q27-chev{font-size:22px;opacity:.6;margin-left:2px}",
    ".q27-total{display:flex;justify-content:space-between;margin-top:10px;font-size:13px}.q27-total strong{color:#f3ba2f}",
    ".q27-foot{font-size:11.5px;opacity:.7;margin-top:6px}",
    "body.q27-open{overflow:hidden}",
    ".q27-overlay{position:fixed;inset:0;z-index:10050;background:#070b14;display:flex;justify-content:center;overflow:auto}",
    ".q27-page{width:100%;max-width:560px;min-height:100%;background:#0b1120;color:#fff;padding:calc(12px + env(safe-area-inset-top,0px)) 16px calc(24px + env(safe-area-inset-bottom,0px))}",
    ".q27-page-head{display:flex;align-items:center;gap:10px;margin-bottom:12px}",
    ".q27-page-title{flex:1 1 auto;min-width:0}.q27-page-title h3{margin:0;font-size:18px;font-weight:800}",
    ".q27-iconbtn{width:36px;height:36px;border-radius:50%;border:1px solid var(--border,#22304f);background:rgba(255,255,255,.05);color:#fff;font-size:17px;cursor:pointer;flex:0 0 auto}",
    ".q27-badges{display:flex;gap:6px;flex-wrap:wrap;margin-top:4px}",
    ".q27-badge{font-size:10px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;padding:3px 7px;border-radius:999px;border:1px solid rgba(243,186,47,.5);color:#f3ba2f}",
    ".q27-badge.ro{border-color:rgba(0,229,255,.45);color:#00e5ff}",
    ".q27-hero{display:flex;flex-direction:column;align-items:center;gap:6px;padding:14px 0 10px}",
    ".q27-hero-bal{font-size:28px;font-weight:900;word-break:break-all;text-align:center}.q27-hero-bal span{font-size:16px;opacity:.8}",
    ".q27-hero-usd{font-size:14px;color:#f3ba2f;font-weight:700;min-height:18px}",
    ".q27-actions{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:8px 0 14px}",
    ".q27-actions button{display:flex;flex-direction:column;align-items:center;gap:3px;padding:10px 4px;border-radius:12px;border:1px solid rgba(243,186,47,.4);background:rgba(243,186,47,.08);color:#fff;font-size:12px;font-weight:700;cursor:pointer;position:relative}",
    ".q27-actions button .ic{font-size:19px;line-height:1}",
    ".q27-dot{position:absolute;top:4px;right:8px;min-width:16px;height:16px;border-radius:999px;background:#ff5252;color:#fff;font-size:10px;line-height:16px;padding:0 4px}",
    ".q27-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px}",
    ".q27-box{background:rgba(7,11,20,.55);border:1px solid var(--border,#22304f);border-radius:12px;padding:10px 12px;display:flex;flex-direction:column;gap:2px}",
    ".q27-box .label,.q27-contract .label{font-size:11px;opacity:.72}",
    ".q27-box strong{font-size:14px}",
    ".q27-up{color:#00e676;font-size:12px}.q27-down{color:#ff5252;font-size:12px}",
    ".q27-contract{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;margin:6px 0}.q27-contract code{word-break:break-all;font-size:12px}",
    ".q27-links,.q27-actions-row{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}",
    ".q27-buy{background:#f3ba2f;color:#1a1200}",
    ".q27-msg{font-size:12px;min-height:15px;margin:6px 0}.q27-msg.err{color:#ff5252}.q27-msg.ok{color:#00e676}",
    ".q27-note{font-size:12.5px;line-height:1.45;padding:10px;border-radius:10px;background:rgba(0,229,255,.07);border:1px solid rgba(0,229,255,.3);margin:8px 0}",
    ".q27-warn{font-size:12.5px;line-height:1.5;padding:10px 12px;border-radius:10px;background:rgba(255,179,0,.1);border:1px solid rgba(255,179,0,.5);color:#ffd27a;margin:10px 0}",
    ".q27-steps{display:grid;gap:6px;font-size:13px;line-height:1.45;margin:8px 0}",
    ".q27-sendcoin,.q27-recvcoin{display:flex;align-items:center;gap:10px;margin:6px 0}",
    ".q27-recvcoin{justify-content:center}",
    ".q27-qr{display:flex;justify-content:center;margin:10px 0}.q27-qr svg{background:#fff;border-radius:12px;padding:6px;max-width:100%;height:auto}",
    ".q27-addr{font-family:monospace;font-size:13px;word-break:break-all;text-align:center;padding:8px;border-radius:10px;background:rgba(7,11,20,.55);border:1px solid var(--border,#22304f)}",
    ".q27-hist-bar{display:flex;justify-content:space-between;align-items:center;gap:8px;margin:6px 0}",
    ".q27-progress{height:6px;border-radius:999px;background:rgba(255,255,255,.08);overflow:hidden;margin:6px 0}.q27-progress > div{height:100%;background:linear-gradient(90deg,#f3ba2f,#00e5ff);transition:width .3s}",
    ".q27-tx{display:flex;gap:10px;align-items:center;padding:10px;border-radius:12px;border:1px solid var(--border,#22304f);background:rgba(7,11,20,.55);margin-bottom:8px;color:#fff;text-decoration:none}",
    ".q27-tx-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:3px}",
    ".q27-tx-top{display:flex;justify-content:space-between;gap:8px;font-size:13px;font-weight:700}",
    ".q27-tx .amt.in{color:#00e676}.q27-tx .amt.out{color:#ff8a80}",
    ".q27-tx .meta{font-size:11.5px;opacity:.78;display:flex;gap:8px;flex-wrap:wrap}",
    ".q27-tag{white-space:nowrap;font-size:10px;font-weight:800;padding:2px 6px;border-radius:999px;background:rgba(0,229,255,.12);color:#00e5ff;border:1px solid rgba(0,229,255,.4)}",
    ".q27-form{display:grid;gap:8px;margin:8px 0}",
    ".q27-frow{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.q27-frow label{font-size:13px;flex:1 1 150px}",
    ".q27-frow input{flex:1 1 110px;min-width:0;padding:9px 10px;border-radius:10px;border:1px solid var(--border,#22304f);background:#0b1222;color:#fff}",
    ".q27-alert{display:flex;gap:10px;align-items:center;padding:10px;border-radius:12px;border:1px solid var(--border,#22304f);background:rgba(7,11,20,.55);margin-bottom:8px}",
    ".q27-alert.hit{border-color:rgba(0,230,118,.5)}.q27-alert-main{flex:1 1 auto}.q27-alert .t{font-weight:700;font-size:14px}.q27-alert .s{font-size:11.5px;opacity:.75}",
    ".q27-banner{position:fixed;left:12px;right:12px;top:calc(env(safe-area-inset-top,0px) + 10px);z-index:10060;background:#14203a;border:1px solid #f3ba2f;border-radius:12px;padding:10px 12px;display:none;align-items:center;gap:10px;box-shadow:0 8px 30px rgba(0,0,0,.5);color:#fff}",
    ".q27-banner.show{display:flex}.q27-banner div{flex:1 1 auto;display:flex;flex-direction:column}.q27-banner strong{color:#f3ba2f;font-size:14px}.q27-banner span{font-size:12.5px}"
  ].join("\n");

  function init() {
    var style = document.createElement("style");
    style.textContent = CSS;
    document.head.appendChild(style);
    insertLists();
    watchRetired();
    renderAll();
    refresh();
    var lastAddr = watchAddress();
    setInterval(function () {
      var a = watchAddress();
      if (a !== lastAddr) { lastAddr = a; refresh(); if (detail) renderDetail(); }
      applyLogos();
    }, 1500);
    document.querySelectorAll('[data-tab="wallet"], [data-tab="assets"]').forEach(function (btn) {
      btn.addEventListener("click", function () { setTimeout(renderAll, 50); });
    });
    window.addEventListener("online", function () { refresh(); });
    setInterval(function () { if (!document.hidden) refresh(); }, 60000);
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && overlay) closeDetail(); });
  }

  window.QChainBscCoins = {
    TOKENS: TOKENS, refresh: refresh, openDetail: openDetail, closeDetail: closeDetail, decodeOrders: decodeOrders,
    fetchBalances: fetchBalances, fetchOrderBookPrice: fetchOrderBookPrice, loadHistory: loadHistory,
    getState: function () { return JSON.parse(JSON.stringify(state)); },
    getHistory: function (sym) { return JSON.parse(JSON.stringify(hstate(sym))); }
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(init, 0); });
  else setTimeout(init, 0);
})();
