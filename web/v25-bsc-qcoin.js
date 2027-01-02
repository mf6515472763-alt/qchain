/* QChain Wallet v2.5.0 — Real QCOIN on BNB Smart Chain (read-only).
 * Shows the real on-chain QCOIN (BEP-20) and BNB balance of a BSC watch address,
 * plus the live QCOIN/USDT price, liquidity and 24h change.
 * Read-only by design: only a public 0x address is stored locally. No seed phrase
 * or private key is ever requested or stored for BNB Smart Chain.
 * Price: DexScreener (keyless) -> fallback PancakeSwap v2 getReserves via public BSC RPCs.
 */
(function () {
  "use strict";

  var QCOIN = "0x3902139EC6f793E2c3Cba332f7099530E2F3F3c5";
  var PAIR = "0xf6D91C1E73f2F9124eA636B3EeCE4BBA8e672ED9";
  var USDT = "0x55d398326f99059fF775485246999027B3197955";
  var RPCS = [
    "https://bsc-dataseed.bnbchain.org",
    "https://bsc-dataseed1.binance.org",
    "https://bsc-rpc.publicnode.com",
    "https://bsc.drpc.org",
    "https://bsc-dataseed2.bnbchain.org"
  ];
  var DEXSCREENER = "https://api.dexscreener.com/latest/dex/pairs/bsc/" + PAIR;
  var BUY_URL = "https://pancakeswap.finance/swap?chain=bsc&inputCurrency=" + USDT + "&outputCurrency=" + QCOIN;
  var SCAN_TOKEN = "https://bscscan.com/token/" + QCOIN;
  var LS_ADDR = "qchain_bsc_watch_address_v250";
  var LS_CACHE = "qchain_bsc_qcoin_cache_v250";
  var LS_HIST = "qchain_bsc_qcoin_price_hist_v250";
  var STALE_MS = 3 * 60 * 1000;
  var TIMEOUT_MS = 12000;

  function isValidBscAddress(a) {
    return typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a.trim());
  }
  function hexToBigInt(h) {
    if (!h || h === "0x") return 0n;
    return BigInt(h);
  }
  function unitsToNumber(v, decimals) {
    var neg = v < 0n;
    if (neg) v = -v;
    var base = 10n ** BigInt(decimals);
    var n = Number(v / base) + Number(v % base) / Number(base);
    return neg ? -n : n;
  }
  function padAddr(a) {
    return a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  }
  function decodeReserves(hex) {
    var h = hex.replace(/^0x/, "");
    if (h.length < 128) throw new Error("bad reserves");
    return { r0: BigInt("0x" + h.slice(0, 64)), r1: BigInt("0x" + h.slice(64, 128)) };
  }
  function priceFromReserves(r0, r1, token0) {
    var qcoinIs0 = token0.toLowerCase() === QCOIN.toLowerCase();
    var q = unitsToNumber(qcoinIs0 ? r0 : r1, 18);
    var u = unitsToNumber(qcoinIs0 ? r1 : r0, 18);
    if (!(q > 0)) throw new Error("empty pool");
    return { priceUsd: u / q, liquidityUsd: u * 2, reserveQcoin: q, reserveUsdt: u };
  }
  function fmtPrice(p) {
    if (p == null || !isFinite(p)) return "—";
    if (p === 0) return "$0";
    if (p >= 1) return "$" + p.toLocaleString("en-US", { maximumFractionDigits: 4 });
    if (p >= 0.0001) return "$" + p.toFixed(6);
    return "$" + p.toFixed(10).replace(/0+$/, "").replace(/\.$/, "");
  }
  function fmtAmount(n, maxDec) {
    if (n == null || !isFinite(n)) return "—";
    return n.toLocaleString("en-US", { maximumFractionDigits: maxDec == null ? 4 : maxDec });
  }
  function fmtUsd(n) {
    if (n == null || !isFinite(n)) return "—";
    if (n > 0 && n < 0.01) return "<$0.01";
    return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function ago(ts) {
    if (!ts) return "never";
    var s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 60) return s + "s ago";
    if (s < 3600) return Math.round(s / 60) + "m ago";
    if (s < 86400) return Math.round(s / 3600) + "h ago";
    return Math.round(s / 86400) + "d ago";
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  async function fetchJson(url, opts) {
    var ctrl = new AbortController();
    var t = setTimeout(function () { ctrl.abort(); }, TIMEOUT_MS);
    try {
      var res = await fetch(url, Object.assign({}, opts || {}, { signal: ctrl.signal }));
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } finally {
      clearTimeout(t);
    }
  }

  var rpcIdx = 0;
  async function rpcBatch(calls) {
    var lastErr = null;
    for (var i = 0; i < RPCS.length; i++) {
      var url = RPCS[(rpcIdx + i) % RPCS.length];
      try {
        var body = calls.map(function (c, k) { return { jsonrpc: "2.0", id: k + 1, method: c.method, params: c.params }; });
        var out = await fetchJson(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        var arr = Array.isArray(out) ? out : [out];
        var results = calls.map(function (_, k) {
          var r = arr.find(function (x) { return x && x.id === k + 1; });
          if (!r || r.error || typeof r.result !== "string") throw new Error("rpc error");
          return r.result;
        });
        rpcIdx = (rpcIdx + i) % RPCS.length;
        return { results: results, rpc: url };
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error("All BSC RPCs failed");
  }

  async function fetchBalances(addr) {
    if (!isValidBscAddress(addr)) throw new Error("invalid address");
    var r = await rpcBatch([
      { method: "eth_call", params: [{ to: QCOIN, data: "0x70a08231" + padAddr(addr) }, "latest"] },
      { method: "eth_getBalance", params: [addr, "latest"] }
    ]);
    return { qcoin: unitsToNumber(hexToBigInt(r.results[0]), 18), bnb: unitsToNumber(hexToBigInt(r.results[1]), 18), rpc: r.rpc };
  }

  async function fetchPriceDexScreener() {
    var j = await fetchJson(DEXSCREENER);
    var p = (j && (j.pair || (j.pairs && j.pairs[0]))) || null;
    if (!p || !p.priceUsd) throw new Error("no dexscreener pair");
    if (p.baseToken && p.baseToken.address && p.baseToken.address.toLowerCase() !== QCOIN.toLowerCase()) throw new Error("unexpected pair");
    var priceUsd = Number(p.priceUsd);
    if (!(priceUsd > 0)) throw new Error("bad price");
    return {
      priceUsd: priceUsd,
      liquidityUsd: p.liquidity && p.liquidity.usd != null ? Number(p.liquidity.usd) : null,
      change24h: p.priceChange && p.priceChange.h24 != null ? Number(p.priceChange.h24) : null,
      volume24h: p.volume && p.volume.h24 != null ? Number(p.volume.h24) : null,
      source: "DexScreener"
    };
  }

  function loadHist() {
    try { return JSON.parse(localStorage.getItem(LS_HIST) || "[]"); } catch (e) { return []; }
  }
  function recordPrice(price) {
    var now = Date.now();
    var h = loadHist().filter(function (x) { return x && now - x.t < 3 * 86400 * 1000; });
    if (!h.length || now - h[h.length - 1].t > 10 * 60 * 1000) h.push({ t: now, p: price });
    try { localStorage.setItem(LS_HIST, JSON.stringify(h)); } catch (e) {}
  }
  function estimateChange24h(price) {
    var now = Date.now();
    var target = now - 86400 * 1000;
    var h = loadHist().filter(function (x) { return x.t <= now - 20 * 3600 * 1000; });
    if (!h.length) return null;
    var best = h[0];
    h.forEach(function (x) { if (Math.abs(x.t - target) < Math.abs(best.t - target)) best = x; });
    if (!(best.p > 0)) return null;
    return ((price - best.p) / best.p) * 100;
  }

  async function fetchPriceReserves() {
    var r = await rpcBatch([
      { method: "eth_call", params: [{ to: PAIR, data: "0x0902f1ac" }, "latest"] },
      { method: "eth_call", params: [{ to: PAIR, data: "0x0dfe1681" }, "latest"] }
    ]);
    var d = decodeReserves(r.results[0]);
    var token0 = "0x" + r.results[1].replace(/^0x/, "").slice(24);
    var pr = priceFromReserves(d.r0, d.r1, token0);
    return { priceUsd: pr.priceUsd, liquidityUsd: pr.liquidityUsd, change24h: estimateChange24h(pr.priceUsd), volume24h: null, source: "PancakeSwap pool (BSC RPC)" };
  }

  async function fetchPrice() {
    try {
      return await fetchPriceDexScreener();
    } catch (e) {
      return await fetchPriceReserves();
    }
  }

  var watchAddr = "";
  try { var a0 = localStorage.getItem(LS_ADDR) || ""; if (isValidBscAddress(a0)) watchAddr = a0.trim(); } catch (e) {}
  var cache = null;
  try { cache = JSON.parse(localStorage.getItem(LS_CACHE) || "null"); } catch (e) {}
  var state = {
    price: cache && cache.price ? cache.price : null,
    priceAt: cache && cache.priceAt ? cache.priceAt : 0,
    balances: cache && cache.balances ? cache.balances : null,
    priceError: false,
    balanceError: false,
    loading: false,
    lastAttempt: 0
  };

  function saveCache() {
    try { localStorage.setItem(LS_CACHE, JSON.stringify({ price: state.price, priceAt: state.priceAt, balances: state.balances })); } catch (e) {}
  }

  async function refresh() {
    if (state.loading) return;
    state.loading = true;
    state.lastAttempt = Date.now();
    render();
    var addr = watchAddr;
    var res = await Promise.allSettled([fetchPrice(), addr ? fetchBalances(addr) : Promise.resolve(null)]);
    var pr = res[0], br = res[1];
    if (pr.status === "fulfilled" && pr.value) {
      state.price = pr.value;
      state.priceAt = Date.now();
      state.priceError = false;
      recordPrice(pr.value.priceUsd);
    } else {
      state.priceError = true;
    }
    if (addr && addr === watchAddr) {
      if (br.status === "fulfilled" && br.value) {
        state.balances = { addr: addr, qcoin: br.value.qcoin, bnb: br.value.bnb, at: Date.now() };
        state.balanceError = false;
      } else {
        state.balanceError = true;
      }
    }
    state.loading = false;
    saveCache();
    render();
  }

  var CSS = [
    ".bscq-card{position:relative;border:1px solid rgba(243,186,47,.45);background:linear-gradient(160deg,rgba(243,186,47,.10),rgba(14,21,38,.96) 55%);overflow:hidden}",
    ".bscq-card::before{content:'';position:absolute;inset:0 0 auto 0;height:3px;background:linear-gradient(90deg,#f3ba2f,#00e5ff)}",
    ".bscq-head{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-bottom:12px}",
    ".bscq-title{display:flex;gap:10px;align-items:center}",
    ".bscq-logo{width:42px;height:42px;border-radius:50%;display:grid;place-items:center;font-weight:900;font-size:20px;color:#1a1200;background:radial-gradient(circle at 35% 30%,#ffe28a,#f3ba2f 55%,#b8860b);box-shadow:0 0 18px rgba(243,186,47,.35)}",
    ".bscq-title h2{font-size:17px;font-weight:800;margin:0}",
    ".bscq-badges{display:flex;gap:6px;flex-wrap:wrap;margin-top:3px}",
    ".bscq-badge{font-size:10px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;padding:3px 7px;border-radius:999px;border:1px solid rgba(243,186,47,.5);color:#f3ba2f;background:rgba(243,186,47,.08)}",
    ".bscq-badge.ro{border-color:rgba(0,229,255,.45);color:#00e5ff;background:rgba(0,229,255,.07)}",
    ".bscq-status{font-size:11px;font-weight:700;padding:4px 9px;border-radius:999px;background:rgba(0,230,118,.12);color:#00e676;border:1px solid rgba(0,230,118,.35)}",
    ".bscq-status.stale{background:rgba(255,179,0,.12);color:#ffb300;border-color:rgba(255,179,0,.4)}",
    ".bscq-status.loading{background:rgba(0,229,255,.1);color:#00e5ff;border-color:rgba(0,229,255,.35)}",
    ".bscq-bal{display:grid;grid-template-columns:1.4fr 1fr;gap:10px;margin:6px 0 12px}",
    ".bscq-box{background:rgba(7,11,20,.55);border:1px solid var(--border,#22304f);border-radius:12px;padding:10px 12px}",
    ".bscq-box .label{display:block;font-size:11px;opacity:.75;margin-bottom:3px}",
    ".bscq-big{font-size:24px;font-weight:900;line-height:1.15;word-break:break-all}",
    ".bscq-usd{font-size:13px;color:#f3ba2f;font-weight:700;margin-top:2px}",
    ".bscq-market{display:grid;grid-template-columns:1.25fr 1fr 0.9fr;gap:8px;margin-bottom:12px}",
    ".bscq-market .bscq-box strong{font-size:14px;display:block;white-space:nowrap}",
    ".bscq-up{color:#00e676}.bscq-down{color:#ff5252}",
    ".bscq-addr-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px;margin-bottom:10px}",
    ".bscq-addr-row code{font-size:12px;word-break:break-all}",
    ".bscq-form{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}",
    ".bscq-form input{flex:1 1 220px;min-width:0;padding:10px 12px;border-radius:10px;border:1px solid var(--border,#22304f);background:#0b1222;color:#fff;font-family:monospace}",
    ".bscq-msg{font-size:12px;margin:4px 0 8px;min-height:14px}",
    ".bscq-msg.err{color:#ff5252}.bscq-msg.ok{color:#00e676}",
    ".bscq-actions{display:flex;gap:8px;flex-wrap:wrap}",
    ".bscq-actions .btn,.bscq-actions a.btn{flex:1 1 auto;text-align:center;text-decoration:none}",
    ".bscq-buy{background:linear-gradient(90deg,#f3ba2f,#ffd86b)!important;color:#1a1200!important;font-weight:800!important;border:none!important}",
    ".bscq-foot{font-size:11px;opacity:.7;margin-top:10px;line-height:1.45;word-break:break-all}",
    ".bscq-testnet-note{font-size:12px;padding:8px 10px;border-radius:10px;border:1px dashed rgba(0,229,255,.35);margin-bottom:12px;opacity:.9}",
    ".bscq-ptr{position:fixed;top:calc(env(safe-area-inset-top,0px) + 6px);left:50%;transform:translate(-50%,-60px);z-index:9999;background:#0e1526;border:1px solid #f3ba2f;color:#f3ba2f;padding:6px 14px;border-radius:999px;font-size:12px;font-weight:700;transition:transform .15s;pointer-events:none}",
    ".bscq-ptr.show{transform:translate(-50%,0)}",
    "@media (max-width:420px){.bscq-bal{grid-template-columns:1fr}.bscq-big{font-size:21px}.bscq-market .bscq-box{padding:8px}.bscq-market .bscq-box strong{font-size:12.5px}}"
  ].join("\n");

  function cardHtml(kind) {
    return '<div class="card bscq-card" id="bscqCard_' + kind + '" data-bscq-card="' + kind + '">' +
      '<div class="bscq-head"><div class="bscq-title"><div class="bscq-logo" aria-hidden="true">Q</div><div>' +
      '<h2>QCOIN (BNB Smart Chain)</h2>' +
      '<div class="bscq-badges"><span class="bscq-badge">&#9679; Mainnet &middot; Real</span><span class="bscq-badge">BEP-20</span><span class="bscq-badge ro">&#128065; Read-only</span></div>' +
      '</div></div><div style="display:flex;gap:6px;align-items:center">' +
      '<span class="bscq-status loading" data-bscq="status">Loading&hellip;</span>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-bscq="refresh" title="Refresh">&#8635;</button></div></div>' +
      '<div data-bscq="addrArea"></div>' +
      '<div class="bscq-bal">' +
      '<div class="bscq-box"><span class="label">QCOIN balance (BSC)</span><div class="bscq-big" data-bscq="qcoin">&mdash;</div><div class="bscq-usd" data-bscq="value">&mdash;</div></div>' +
      '<div class="bscq-box"><span class="label">BNB balance (gas)</span><div class="bscq-big" data-bscq="bnb" style="font-size:19px">&mdash;</div><div class="bscq-usd" style="color:inherit;opacity:.7">BNB Smart Chain</div></div>' +
      '</div>' +
      '<div class="bscq-market">' +
      '<div class="bscq-box"><span class="label">Price (USDT)</span><strong data-bscq="price">&mdash;</strong></div>' +
      '<div class="bscq-box"><span class="label">Liquidity</span><strong data-bscq="liq">&mdash;</strong></div>' +
      '<div class="bscq-box"><span class="label">24h change</span><strong data-bscq="chg">&mdash;</strong></div>' +
      '</div>' +
      '<div class="bscq-actions">' +
      '<a class="btn btn-sm bscq-buy" href="' + BUY_URL + '" target="_blank" rel="noopener noreferrer">&#129374; Buy on PancakeSwap</a>' +
      '<a class="btn btn-ghost btn-sm" data-bscq="scan" href="' + SCAN_TOKEN + '" target="_blank" rel="noopener noreferrer">&#128270; View on BscScan</a>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-bscq="copy">&#128203; Copy contract</button>' +
      '</div>' +
      '<div class="bscq-msg" data-bscq="msg"></div>' +
      '<div class="bscq-foot">Contract: <code>' + QCOIN + '</code> &middot; Pair: QCOIN/USDT on PancakeSwap v2. Pull down to refresh. This card only reads public blockchain data; it never asks for a seed phrase or private key.</div>' +
      '</div>';
  }

  function cards() { return Array.prototype.slice.call(document.querySelectorAll("[data-bscq-card]")); }
  function q(card, name) { return card.querySelector('[data-bscq="' + name + '"]'); }

  function renderAddrArea(card) {
    var area = q(card, "addrArea");
    var editing = card.dataset.editing === "1" || !watchAddr;
    if (!editing) {
      area.innerHTML = '<div class="bscq-addr-row"><span class="label">Watching BSC address</span> <code>' + esc(watchAddr) + '</code>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-bscq="edit">Change</button>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-bscq="remove">Remove</button></div>';
    } else {
      area.innerHTML = '<div class="label" style="font-size:12px">Add your BNB Smart Chain address to see its real QCOIN balance (for example from MetaMask or Trust Wallet). Only the public address is saved on this device.</div>' +
        '<div class="bscq-form"><input type="text" autocomplete="off" spellcheck="false" placeholder="0x&hellip; BSC address" data-bscq="input" value="' + esc(watchAddr) + '" />' +
        '<button type="button" class="btn btn-primary btn-sm" data-bscq="save">Save address</button>' +
        (watchAddr ? '<button type="button" class="btn btn-ghost btn-sm" data-bscq="cancel">Cancel</button>' : "") + '</div>' +
        '<div class="bscq-msg" data-bscq="addrMsg"></div>';
    }
    var save = q(card, "save");
    if (save) {
      save.addEventListener("click", function () {
        var v = (q(card, "input").value || "").trim();
        var m = q(card, "addrMsg");
        if (!isValidBscAddress(v)) {
          m.className = "bscq-msg err";
          m.textContent = /^qcn1/i.test(v) ? "That is a QChain (qcn1) address. Paste a BNB Smart Chain address starting with 0x." : "Invalid address. A BSC address is 0x followed by 40 hex characters.";
          return;
        }
        watchAddr = v;
        try { localStorage.setItem(LS_ADDR, v); } catch (e) {}
        cards().forEach(function (c) { c.dataset.editing = "0"; renderAddrArea(c); });
        state.balanceError = false;
        render();
        refresh();
      });
      q(card, "input").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); save.click(); } });
    }
    var cancel = q(card, "cancel");
    if (cancel) cancel.addEventListener("click", function () { card.dataset.editing = "0"; renderAddrArea(card); });
    var edit = q(card, "edit");
    if (edit) edit.addEventListener("click", function () { card.dataset.editing = "1"; renderAddrArea(card); q(card, "input").focus(); });
    var rm = q(card, "remove");
    if (rm) rm.addEventListener("click", function () {
      watchAddr = "";
      try { localStorage.removeItem(LS_ADDR); } catch (e) {}
      state.balances = null;
      saveCache();
      cards().forEach(function (c) { c.dataset.editing = "0"; renderAddrArea(c); });
      render();
    });
  }

  function render() {
    var p = state.price;
    var b = state.balances && watchAddr && state.balances.addr.toLowerCase() === watchAddr.toLowerCase() ? state.balances : null;
    var offline = typeof navigator !== "undefined" && navigator.onLine === false;
    var newest = Math.max(state.priceAt || 0, b ? b.at : 0);
    var failed = state.priceError || (watchAddr && state.balanceError);
    var statusText, statusCls = "";
    if (state.loading) { statusText = "Updating…"; statusCls = "loading"; }
    else if (failed || offline) { statusText = (offline ? "Offline" : "Can't update") + (newest ? " · showing data from " + ago(newest) : ""); statusCls = "stale"; }
    else if (newest && Date.now() - newest > STALE_MS) { statusText = "Updated " + ago(newest); statusCls = "stale"; }
    else if (newest) { statusText = "Live · " + ago(newest); }
    else statusText = "Not loaded";

    cards().forEach(function (card) {
      q(card, "status").textContent = statusText;
      q(card, "status").className = "bscq-status " + statusCls;
      if (!watchAddr) {
        q(card, "qcoin").textContent = "—";
        q(card, "value").textContent = "Add a BSC address above";
        q(card, "bnb").textContent = "—";
      } else if (!b) {
        q(card, "qcoin").textContent = state.loading ? "…" : "Unavailable";
        q(card, "value").textContent = state.balanceError ? "Could not reach BSC network" : "";
        q(card, "bnb").textContent = state.loading ? "…" : "—";
      } else {
        q(card, "qcoin").textContent = fmtAmount(b.qcoin, 4) + " QCOIN";
        q(card, "bnb").textContent = fmtAmount(b.bnb, 6) + " BNB";
        q(card, "value").textContent = p ? "≈ " + fmtUsd(b.qcoin * p.priceUsd) : "USD value unavailable";
      }
      q(card, "price").textContent = p ? fmtPrice(p.priceUsd) : (state.loading ? "…" : "Unavailable");
      q(card, "liq").textContent = p && p.liquidityUsd != null ? fmtUsd(p.liquidityUsd) : "—";
      var chgEl = q(card, "chg");
      if (p && p.change24h != null && isFinite(p.change24h)) {
        chgEl.textContent = (p.change24h > 0 ? "+" : "") + p.change24h.toFixed(2) + "%";
        chgEl.className = p.change24h > 0 ? "bscq-up" : p.change24h < 0 ? "bscq-down" : "";
      } else {
        chgEl.textContent = "—";
        chgEl.className = "";
      }
      q(card, "scan").href = watchAddr ? SCAN_TOKEN + "?a=" + watchAddr : SCAN_TOKEN;
    });
  }

  function setMsg(text, cls) {
    cards().forEach(function (c) { var m = q(c, "msg"); m.textContent = text; m.className = "bscq-msg " + (cls || ""); });
    if (text) setTimeout(function () { cards().forEach(function (c) { var m = q(c, "msg"); if (m.textContent === text) m.textContent = ""; }); }, 3000);
  }

  async function copyContract() {
    var ok = false;
    try { await navigator.clipboard.writeText(QCOIN); ok = true; } catch (e) {}
    if (!ok) {
      try {
        var ta = document.createElement("textarea");
        ta.value = QCOIN; ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select(); ok = document.execCommand("copy"); ta.remove();
      } catch (e) {}
    }
    setMsg(ok ? "Contract address copied: " + QCOIN : "Contract: " + QCOIN, ok ? "ok" : "");
  }

  function bindCard(card) {
    q(card, "refresh").addEventListener("click", function () { refresh(); });
    q(card, "copy").addEventListener("click", copyContract);
    renderAddrArea(card);
  }

  function insertCards() {
    var style = document.createElement("style");
    style.textContent = CSS;
    document.head.appendChild(style);

    var walletTab = document.getElementById("tab-wallet");
    if (walletTab) {
      var holder = document.createElement("div");
      holder.innerHTML = cardHtml("wallet");
      walletTab.insertBefore(holder.firstElementChild, walletTab.firstElementChild);
      var summary = walletTab.querySelector(".wallet-summary");
      if (summary) {
        var badges = summary.querySelector(".wallet-top > div > div");
        if (badges && !badges.querySelector(".bscq-testnet-badge")) {
          var s = document.createElement("span");
          s.className = "badge badge-purple bscq-testnet-badge";
          s.textContent = "QChain Testnet · qcn1 wallet";
          badges.appendChild(s);
        }
      }
    }
    var assetsTab = document.getElementById("tab-assets");
    if (assetsTab) {
      var h2 = document.createElement("div");
      h2.innerHTML = cardHtml("assets") + '<div class="bscq-testnet-note"><strong>Below: QChain Testnet assets.</strong> The QTM, QCOIN, QUSDT and other balances in this tab live on the QChain testnet and are separate from the real BNB Smart Chain QCOIN above.</div>';
      var kids = Array.prototype.slice.call(h2.childNodes).reverse();
      kids.forEach(function (k) { assetsTab.insertBefore(k, assetsTab.firstChild); });
    }
    cards().forEach(bindCard);

    var ptr = document.createElement("div");
    ptr.className = "bscq-ptr";
    ptr.id = "bscqPtr";
    ptr.textContent = "Pull to refresh QCOIN";
    document.body.appendChild(ptr);
  }

  function setupPullToRefresh() {
    var startY = null, pulling = false, dist = 0;
    var ptr = document.getElementById("bscqPtr");
    var THRESH = 80;
    window.addEventListener("touchstart", function (e) {
      if (window.scrollY <= 0 && e.touches.length === 1) { startY = e.touches[0].clientY; pulling = true; dist = 0; }
    }, { passive: true });
    window.addEventListener("touchmove", function (e) {
      if (!pulling || startY == null) return;
      dist = e.touches[0].clientY - startY;
      if (dist > 10 && window.scrollY <= 0) {
        ptr.textContent = dist >= THRESH ? "Release to refresh QCOIN" : "Pull to refresh QCOIN";
        ptr.classList.add("show");
      } else if (dist <= 0) {
        ptr.classList.remove("show");
      }
    }, { passive: true });
    var end = function () {
      if (pulling && dist >= THRESH && window.scrollY <= 0) refresh();
      pulling = false; startY = null; dist = 0;
      setTimeout(function () { ptr.classList.remove("show"); }, 400);
    };
    window.addEventListener("touchend", end, { passive: true });
    window.addEventListener("touchcancel", end, { passive: true });
  }

  function init() {
    insertCards();
    setupPullToRefresh();
    render();
    refresh();
    document.querySelectorAll('[data-tab="wallet"], [data-tab="assets"]').forEach(function (btn) {
      btn.addEventListener("click", function () { if (Date.now() - state.lastAttempt > 20000) refresh(); });
    });
    window.addEventListener("online", function () { refresh(); });
    window.addEventListener("offline", function () { render(); });
    document.addEventListener("visibilitychange", function () { if (!document.hidden && Date.now() - state.lastAttempt > 30000) refresh(); });
    setInterval(function () { if (!document.hidden) refresh(); }, 60000);
    setInterval(function () { if (!state.loading) render(); }, 15000);
  }

  window.QChainBscQcoin = {
    QCOIN: QCOIN, PAIR: PAIR, USDT: USDT, RPCS: RPCS, BUY_URL: BUY_URL,
    isValidBscAddress: isValidBscAddress, unitsToNumber: unitsToNumber, decodeReserves: decodeReserves,
    priceFromReserves: priceFromReserves, fmtPrice: fmtPrice,
    fetchBalances: fetchBalances, fetchPrice: fetchPrice, fetchPriceDexScreener: fetchPriceDexScreener,
    fetchPriceReserves: fetchPriceReserves, refresh: refresh,
    getState: function () { return Object.assign({ watchAddr: watchAddr }, state); }
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
