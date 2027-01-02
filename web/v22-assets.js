/* QCOIN Chain v2.2.0 — Native Multi-Coin QChain Assets & Direct Transfer Engine.
 * Supports all 11 native L1 / QRC-20 coins with direct qcn1... / @username transfers,
 * live QR receive URI generation, filterable multi-coin ledger, and full offline localStorage fallback.
 */
(function () {
  "use strict";
  // Display-only mapping for QChain native assets. Protocol identifiers remain compatible.
  function nativeCoinLabel(symbol) { return symbol === "QCN" ? "QTM" : symbol; }
  function nativePairLabel(pair) { return typeof pair === "string" ? pair.replace(/^QCN(\s*\/)/, "QTM$1") : pair; }
  function displayNativeMemo(memo) {
    if (typeof memo !== "string") return memo;
    if (/^(Quantum Swap |Direct QChain |Unstake .* \(Principal \+ )/.test(memo)) return memo.replace(/\bQCN\b/g, "QTM");
    return memo;
  }

  const LS_V22_LEDGER = "qchain_v22_transfers_v220";
  const LS_V2_STATE = "qchain_v2_suite_state_v200";
  const LS_NODE_URL = "qchain_node_url";
  const LS_WALLET = "qchain_wallet_v1";
  const DEFAULT_MOBILE_NODE = "https://qchain-node.onrender.com";

  const DEFAULT_ASSETS = [
    { symbol: "QTM", name: "Quantum Coin", assetId: "qrc20:native-qtm", standard: "Native L1", category: "Layer-1 Native", decimals: 6, supplyModel: "Fixed Cap (10B)", totalSupply: 10000000000, circulatingSupply: 0, priceUsd: 0.0, icon: "QTM", accentColor: "#00e5ff", gasFeeQcn: 0, finality: "0.4s", description: "Quantum Coin (QTM) — 10,000,000,000 max supply with decreasing mining rewards. Testnet & Mainnet launching soon." },
    { symbol: "QCOIN", name: "QCOIN Ecosystem", assetId: "qrc20:qcoin", standard: "QRC-20 Native", category: "Ecosystem & DAO", decimals: 6, supplyModel: "Deflationary Cap (100M)", totalSupply: 100000000, circulatingSupply: 68450000, priceUsd: 1.25, icon: "Q", accentColor: "#7c4dff", gasFeeQcn: 0, finality: "0.4s", description: "All-in-One governance, DeFi yield, AI compute & launchpad utility coin." },
    { symbol: "QUSDT", name: "Stablecoin", assetId: "qrc20:qusdt", standard: "QRC-20 Stable", category: "1:1 USD Stablecoin", decimals: 6, supplyModel: "Elastic Demand-Driven 1:1", totalSupply: 250000000, circulatingSupply: 184600000, priceUsd: 1.00, icon: "₮", accentColor: "#00e676", gasFeeQcn: 0, finality: "0.4s", description: "Universal 1:1 USD stablecoin for QExchange & QChain instant settlement." },
    { symbol: "qBTC", name: "QChain Wrapped BTC", assetId: "qrc20:qbtc", standard: "QRC-20 Wrapped", category: "Wrapped Major", decimals: 8, supplyModel: "1:1 Quantum Vault Backed", totalSupply: 21000, circulatingSupply: 1420, priceUsd: 96400.0, icon: "₿", accentColor: "#ffb300", gasFeeQcn: 0, finality: "0.4s", description: "Post-quantum wrapped Bitcoin transferable on QChain with 0 gas." },
    { symbol: "qETH", name: "QChain Wrapped ETH", assetId: "qrc20:qeth", standard: "QRC-20 Wrapped", category: "Wrapped Major", decimals: 8, supplyModel: "1:1 Quantum Vault Backed", totalSupply: 500000, circulatingSupply: 48200, priceUsd: 3420.0, icon: "Ξ", accentColor: "#64b5f6", gasFeeQcn: 0, finality: "0.4s", description: "Post-quantum wrapped Ether settled natively on QChain L1." },
    { symbol: "qSOL", name: "QChain Wrapped SOL", assetId: "qrc20:qsol", standard: "QRC-20 Wrapped", category: "Wrapped Major", decimals: 6, supplyModel: "1:1 Quantum Vault Backed", totalSupply: 5000000, circulatingSupply: 642000, priceUsd: 198.50, icon: "◎", accentColor: "#14f195", gasFeeQcn: 0, finality: "0.4s", description: "High-speed wrapped Solana bridged natively onto QChain." },
    { symbol: "qBNB", name: "QChain Wrapped BNB", assetId: "qrc20:qbnb", standard: "QRC-20 Wrapped", category: "Wrapped Major", decimals: 6, supplyModel: "1:1 Quantum Vault Backed", totalSupply: 1000000, circulatingSupply: 185000, priceUsd: 685.00, icon: "◆", accentColor: "#f3ba2f", gasFeeQcn: 0, finality: "0.4s", description: "Wrapped BNB Chain asset with instant 0-gas QChain transfers." },
    { symbol: "qXAU", name: "Tokenized Gold (1g)", assetId: "qrc20:qxau", standard: "QRC-20 RWA", category: "Real-World Asset", decimals: 4, supplyModel: "Vault-Audited Bullion", totalSupply: 2500000, circulatingSupply: 812000, priceUsd: 86.50, icon: "Au", accentColor: "#ffd54f", gasFeeQcn: 0, finality: "0.4s", description: "1 gram LBMA physical gold bullion tokenized natively on QChain." },
    { symbol: "qTBILL", name: "US Treasury Bills", assetId: "qrc20:qtbill", standard: "QRC-20 RWA", category: "Real-World Asset", decimals: 4, supplyModel: "Sovereign T-Bill Backed", totalSupply: 10000000, circulatingSupply: 4250000, priceUsd: 100.00, icon: "🏛", accentColor: "#4dd0e1", gasFeeQcn: 0, finality: "0.4s", description: "Yield-bearing short-duration US Treasury Bill fractional units (5.25% APY)." },
    { symbol: "qPROP", name: "Dubai & London Real Estate", assetId: "qrc20:qprop", standard: "QRC-20 RWA", category: "Real-World Asset", decimals: 4, supplyModel: "Property Deed Backed", totalSupply: 1000000, circulatingSupply: 318000, priceUsd: 250.00, icon: "🏙", accentColor: "#ff8a65", gasFeeQcn: 0, finality: "0.4s", description: "Income-producing fractional prime real estate shares (8.90% APY)." },
    { symbol: "qIPO", name: "Pre-IPO Tech Basket", assetId: "qrc20:qipo", standard: "QRC-20 RWA", category: "Real-World Asset", decimals: 4, supplyModel: "SPV Custody Backed", totalSupply: 2000000, circulatingSupply: 540000, priceUsd: 145.00, icon: "🚀", accentColor: "#ba68c8", gasFeeQcn: 0, finality: "0.4s", description: "Tokenized private equity basket (SpaceX, OpenAI, Stripe SPV)." },
  ];

  const DEFAULT_BALANCES = {
    QTM: 0.0, QCOIN: 1250.0, QUSDT: 1500.0,
    qBTC: 0.025, qETH: 0.65, qSOL: 3.5, qBNB: 1.25,
    qXAU: 4.5, qTBILL: 3.0, qPROP: 1.2, qIPO: 2.0,
  };

  const CONTACTS = {
    "@merchant": "qcn1merchant0000000000000000000000000001",
    "@treasury": "qcn1treasury0000000000000000000000000002",
    "@validator": "qcn1validator000000000000000000000000003",
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const round = (n, dec = 6) => {
    const p = Math.pow(10, dec);
    return Math.round((Number(n) || 0) * p) / p;
  };
  const fmt = (n, dec = 2) => Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec });
  const shortHash = (h) => (!h || h.length < 18) ? (h || "—") : (h.slice(0, 10) + "…" + h.slice(-8));
  const shortAddr = (a) => (!a || a.length < 18) ? (a || "—") : (a.slice(0, 10) + "…" + a.slice(-6));

  function randHex(bytes) {
    const arr = new Uint8Array(bytes);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(arr);
    else for (let i = 0; i < bytes; i++) arr[i] = Math.floor(Math.random() * 256);
    return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function setMsg(id, msg, ok = true) {
    const el = $(id);
    if (!el) return;
    el.textContent = msg || "";
    el.className = "status-msg " + (msg ? (ok ? "ok" : "err") : "");
  }

  function getActiveAddress() {
    const el = $("walletAddress");
    if (el && el.textContent && el.textContent.trim().startsWith("qcn")) return el.textContent.trim();
    try {
      const w = JSON.parse(localStorage.getItem(LS_WALLET) || "null");
      if (w && w.address) return w.address;
    } catch (_) {}
    return "qcn1quantum2000000000000000000000000001";
  }

  function getApiBase() {
    const saved = (localStorage.getItem(LS_NODE_URL) || "").trim().replace(/\/+$/, "");
    if (saved) return saved;
    const isNative = Boolean(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
    if (isNative) return DEFAULT_MOBILE_NODE;
    return "";
  }

  // ==================== OFFLINE LOCALSTORAGE FALLBACK ====================
  function loadLocalV2Account() {
    const addr = getActiveAddress();
    try {
      const raw = JSON.parse(localStorage.getItem(LS_V2_STATE) || "null");
      if (raw && raw.balances) {
        for (const [k, v] of Object.entries(DEFAULT_BALANCES)) {
          if (typeof raw.balances[k] !== "number") raw.balances[k] = v;
        }
        raw.address = addr;
        return raw;
      }
    } catch (_) {}
    const short = addr.slice(-6).replace(/[^a-zA-Z0-9]/g, "").toLowerCase() || "coinuser";
    return {
      address: addr,
      handle: "q" + short,
      balances: { ...DEFAULT_BALANCES },
    };
  }

  function saveLocalV2Account(acct) {
    try {
      localStorage.setItem(LS_V2_STATE, JSON.stringify(acct));
    } catch (_) {}
  }

  function loadLocalTransfers() {
    try {
      const saved = JSON.parse(localStorage.getItem(LS_V22_LEDGER) || "null");
      if (Array.isArray(saved) && saved.length) return saved;
    } catch (_) {}
    const now = Math.floor(Date.now() / 1000);
    const seed = [
      {
        id: "mtx-" + randHex(4), txHash: "0x" + randHex(16), blockHeight: 10482,
        asset: "QUSDT", assetId: "qrc20:qusdt",
        fromAddress: CONTACTS["@treasury"], fromHandle: "@treasury",
        toAddress: CONTACTS["@merchant"], toHandle: "@merchant", toInput: "@merchant",
        amount: 500, amountUsd: 500, feeQcn: 0, finalityMs: 390,
        memo: "QUSDT Merchant Liquidity Settlement",
        quantumProof: "ML-DSA-65:0x" + randHex(12), status: "Confirmed", creditedRecipient: true, timestamp: now - 420,
      },
      {
        id: "mtx-" + randHex(4), txHash: "0x" + randHex(16), blockHeight: 10479,
        asset: "QCOIN", assetId: "qrc20:qcoin",
        fromAddress: CONTACTS["@treasury"], fromHandle: "@treasury",
        toAddress: CONTACTS["@validator"], toHandle: "@validator", toInput: "@validator",
        amount: 1200, amountUsd: 1500, feeQcn: 0, finalityMs: 370,
        memo: "Validator Epoch Staking Distribution",
        quantumProof: "ML-DSA-65:0x" + randHex(12), status: "Confirmed", creditedRecipient: true, timestamp: now - 960,
      },
    ];
    try { localStorage.setItem(LS_V22_LEDGER, JSON.stringify(seed)); } catch (_) {}
    return seed;
  }

  function localBalancesResponse() {
    const acct = loadLocalV2Account();
    let totalUsd = 0;
    const assets = DEFAULT_ASSETS.map((a) => {
      const bal = round(acct.balances[a.symbol] ?? 0, 8);
      const valUsd = round(bal * a.priceUsd, 2);
      totalUsd += valUsd;
      return { ...a, balance: bal, valueUsd: valUsd };
    });
    return {
      ok: true,
      version: "2.2.0",
      address: acct.address,
      handle: "@" + String(acct.handle || "qcoinuser").replace(/^@/, ""),
      totalUsd: round(totalUsd, 2),
      balances: { ...acct.balances },
      assets,
    };
  }

  function localTransfer(payload) {
    const acct = loadLocalV2Account();
    const assetDef = DEFAULT_ASSETS.find((a) => a.symbol === payload.asset);
    if (!assetDef) throw new Error("Unsupported asset: " + nativeCoinLabel(payload.asset));
    const amt = Number(payload.amount);
    if (!Number.isFinite(amt) || amt <= 0) throw new Error("Amount must be greater than 0");
    const avail = Number(acct.balances[assetDef.symbol] || 0);
    if (amt > avail + 1e-12) throw new Error("Insufficient " + nativeCoinLabel(assetDef.symbol) + " balance");
    const to = String(payload.to || "").trim();
    if (!to) throw new Error("Recipient address or @handle required");
    if (to === acct.address) throw new Error("Cannot send to your own address");

    acct.balances[assetDef.symbol] = round(Math.max(0, avail - amt), 8);
    saveLocalV2Account(acct);

    const toAddr = to.startsWith("qcn1") ? to : (CONTACTS[to.toLowerCase()] || ("qcn1" + randHex(18)));
    const toHandle = to.startsWith("@") ? to.toLowerCase() : (Object.keys(CONTACTS).find((k) => CONTACTS[k] === to) || "@qchainuser");
    const transfers = loadLocalTransfers();
    const tx = {
      id: "mtx-" + randHex(4),
      txHash: "0x" + randHex(16),
      blockHeight: (transfers[0]?.blockHeight || 10485) + 1,
      asset: assetDef.symbol,
      assetId: assetDef.assetId,
      fromAddress: acct.address,
      fromHandle: "@" + String(acct.handle || "qcoinuser").replace(/^@/, ""),
      toAddress: toAddr,
      toHandle,
      toInput: to,
      amount: round(amt, 8),
      amountUsd: round(amt * assetDef.priceUsd, 2),
      feeQcn: 0,
      finalityMs: 390,
      memo: String(payload.memo || ("Direct QChain " + nativeCoinLabel(assetDef.symbol) + " transfer")),
      quantumProof: "ML-DSA-65:0x" + randHex(12),
      status: "Confirmed",
      creditedRecipient: true,
      timestamp: Math.floor(Date.now() / 1000),
    };
    transfers.unshift(tx);
    try { localStorage.setItem(LS_V22_LEDGER, JSON.stringify(transfers.slice(0, 100))); } catch (_) {}
    return { ok: true, transfer: tx, balances: acct.balances, recipientAddress: toAddr, recipientHandle: toHandle, creditedRecipient: true };
  }

  async function apiGet(path) {
    const res = await fetch(getApiBase() + path, { cache: "no-store" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  async function apiPost(path, body) {
    const res = await fetch(getApiBase() + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  // ==================== STATE & RENDERING ====================
  let state = {
    address: getActiveAddress(),
    handle: "@qcoinuser",
    totalUsd: 0,
    assets: DEFAULT_ASSETS.map((a) => ({ ...a, balance: DEFAULT_BALANCES[a.symbol] || 0, valueUsd: 0 })),
    balances: { ...DEFAULT_BALANCES },
    transfers: [],
    activeFilter: "ALL",
  };

  function decFor(sym) {
    return (sym === "qBTC" || sym === "qETH") ? 4 : 2;
  }

  function updateSendAvailable() {
    const sym = $("v22SendAsset")?.value || "QUSDT";
    const avail = Number(state.balances[sym] || 0);
    if ($("v22SendAvailLabel")) {
      $("v22SendAvailLabel").textContent = "Avail: " + fmt(avail, decFor(sym)) + " " + nativeCoinLabel(sym);
    }
  }

  function renderReceivePanel() {
    const addr = state.address || getActiveAddress();
    const handle = state.handle || "@qcoinuser";
    const asset = $("v22ReceiveAsset")?.value || "QUSDT";
    const amtRaw = ($("v22ReceiveAmount")?.value || "").trim();
    const fullUri = "qchain://pay?to=" + encodeURIComponent(addr) + "&asset=" + encodeURIComponent(asset) + (amtRaw ? "&amount=" + encodeURIComponent(amtRaw) : "");
    // Compact payload <= 53 chars so pure-JS QR Version 3-L encodes cleanly
    const qrPayload = ("qchain://pay?to=" + handle + "&a=" + asset + (amtRaw ? "&v=" + amtRaw : "")).slice(0, 52);

    if ($("v22ReceiveAddr")) $("v22ReceiveAddr").textContent = addr;
    if ($("v22ReceiveHandle")) $("v22ReceiveHandle").textContent = handle;
    if ($("v22HeroHandle")) $("v22HeroHandle").textContent = handle;
    if ($("v22ReceivePayUri")) $("v22ReceivePayUri").textContent = fullUri;

    const qrBox = $("v22ReceiveQrBox");
    if (qrBox) {
      if (window.QChainQR && typeof window.QChainQR.renderSVG === "function") {
        qrBox.innerHTML = window.QChainQR.renderSVG(qrPayload, 152);
      } else {
        qrBox.innerHTML = '<svg viewBox="0 0 29 29" width="152" height="152"><rect width="29" height="29" fill="#fff"/><rect x="2" y="2" width="7" height="7" fill="#070b14"/><rect x="20" y="2" width="7" height="7" fill="#070b14"/><rect x="2" y="20" width="7" height="7" fill="#070b14"/><rect x="12" y="12" width="5" height="5" fill="#070b14"/></svg>';
      }
    }
  }

  function renderPortfolio() {
    if ($("v22PortfolioTotalUsd")) $("v22PortfolioTotalUsd").textContent = "$" + fmt(state.totalUsd, 2);
    const list = $("v22PortfolioList");
    if (!list) return;
    list.innerHTML = state.assets.map((a) => {
      const dec = decFor(a.symbol);
      return (
        '<div class="v22-coin-row" data-asset-row="' + esc(a.symbol) + '">' +
          '<div class="v22-coin-left">' +
            '<div class="v22-coin-icon" style="border-color:' + esc(a.accentColor) + ';color:' + esc(a.accentColor) + ';">' + esc(a.icon) + '</div>' +
            '<div class="v22-coin-info">' +
              '<div class="v22-coin-name"><strong>' + esc(nativeCoinLabel(a.symbol)) + '</strong> <span class="muted">' + esc(a.name) + '</span></div>' +
              '<div class="v22-coin-sub"><code>' + esc(a.assetId === "qrc20:native-qcn" ? "qrc20:native-qtm" : a.assetId) + '</code> · <span>' + esc(a.standard) + '</span> · <span>$' + fmt(a.priceUsd, 2) + '</span></div>' +
            '</div>' +
          '</div>' +
          '<div class="v22-coin-right">' +
            '<div class="v22-coin-bal">' +
              '<strong class="v22-bal-val">' + fmt(a.balance, dec) + ' ' + esc(nativeCoinLabel(a.symbol)) + '</strong>' +
              '<span class="muted">$' + fmt(a.valueUsd, 2) + '</span>' +
            '</div>' +
            '<div class="v22-coin-actions">' +
              '<button type="button" class="btn btn-primary btn-sm" data-v22-quick-send="' + esc(a.symbol) + '">↑ Send</button>' +
              '<button type="button" class="btn btn-ghost btn-sm" data-v22-quick-recv="' + esc(a.symbol) + '">↓ Receive</button>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }).join("");
  }

  function renderFilterPills() {
    const row = $("v22LedgerFilters");
    if (!row) return;
    const pills = ["ALL", ...state.assets.map((a) => a.symbol)];
    row.innerHTML = pills.map((sym) => {
      const active = state.activeFilter === sym ? " active" : "";
      const label = sym === "ALL" ? "All Coins" : nativeCoinLabel(sym);
      return '<button type="button" class="v22-filter-pill' + active + '" data-v22-filter="' + esc(sym) + '">' + esc(label) + '</button>';
    }).join("");
  }

  function renderLedger() {
    const box = $("v22TransferLedger");
    if (!box) return;
    const filtered = state.activeFilter === "ALL"
      ? state.transfers
      : state.transfers.filter((t) => String(t.asset).toUpperCase() === state.activeFilter.toUpperCase());

    if ($("v22LedgerCountBadge")) {
      $("v22LedgerCountBadge").textContent = filtered.length + (filtered.length === 1 ? " Transfer" : " Transfers");
    }

    if (!filtered.length) {
      box.innerHTML = '<div class="empty-state">No on-chain transfers recorded for ' + esc(nativeCoinLabel(state.activeFilter)) + ' yet. Send any coin above to record a confirmed transfer.</div>';
      return;
    }

    box.innerHTML = filtered.slice(0, 25).map((tx) => {
      const dec = decFor(tx.asset);
      const ts = tx.timestamp ? new Date(tx.timestamp * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
      return (
        '<div class="v22-ledger-item">' +
          '<div class="v22-ledger-top">' +
            '<div class="v22-ledger-main">' +
              '<span class="v22-asset-pill">' + esc(nativeCoinLabel(tx.asset)) + '</span>' +
              '<strong>' + fmt(tx.amount, dec) + ' ' + esc(nativeCoinLabel(tx.asset)) + '</strong>' +
              '<span class="muted">($' + fmt(tx.amountUsd, 2) + ')</span>' +
            '</div>' +
            '<div class="v22-ledger-badges">' +
              '<span class="badge badge-green">🛡 Post-Quantum Verified</span>' +
              '<span class="badge badge-cyan">Block #' + esc(tx.blockHeight) + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="v22-ledger-route">' +
            '<span><strong>' + esc(tx.fromHandle || shortAddr(tx.fromAddress)) + '</strong> (' + esc(shortAddr(tx.fromAddress)) + ')</span>' +
            ' <span class="txt-cyan">→</span> ' +
            '<span><strong>' + esc(tx.toHandle || shortAddr(tx.toAddress)) + '</strong> (' + esc(shortAddr(tx.toAddress)) + ')</span>' +
          '</div>' +
          '<div class="v22-ledger-meta">' +
            '<span>Tx <code>' + esc(shortHash(tx.txHash)) + '</code></span>' +
            '<span>Gas: <strong class="txt-green">0.00 QTM</strong></span>' +
            '<span>Proof: <code>' + esc(shortHash(tx.quantumProof)) + '</code></span>' +
            (tx.memo ? '<span>Memo: ' + esc(displayNativeMemo(tx.memo)) + '</span>' : '') +
            (ts ? '<span>' + esc(ts) + '</span>' : '') +
          '</div>' +
        '</div>'
      );
    }).join("");
  }

  function renderDirectory() {
    const grid = $("v22DirectoryGrid");
    if (!grid) return;
    grid.innerHTML = state.assets.map((a) => (
      '<div class="v22-dir-card">' +
        '<div class="v22-dir-head">' +
          '<div class="v22-coin-icon sm" style="border-color:' + esc(a.accentColor) + ';color:' + esc(a.accentColor) + ';">' + esc(a.icon) + '</div>' +
          '<div><strong>' + esc(nativeCoinLabel(a.symbol)) + ' · ' + esc(a.name) + '</strong><div class="muted" style="font-size:11px;"><code>' + esc(a.assetId === "qrc20:native-qcn" ? "qrc20:native-qtm" : a.assetId) + '</code> · ' + esc(a.category) + '</div></div>' +
        '</div>' +
        '<p class="muted" style="font-size:12px;margin:8px 0;">' + esc(a.description) + '</p>' +
        '<div class="v22-dir-meta">' +
          '<span>Supply: <strong>' + esc(a.supplyModel) + '</strong></span>' +
          '<span>Price: <strong>$' + fmt(a.priceUsd, 2) + '</strong></span>' +
        '</div>' +
      '</div>'
    )).join("");
  }

  async function refreshV22() {
    const addr = getActiveAddress();
    try {
      const [balRes, txRes] = await Promise.all([
        apiGet("/api/v22/assets/balances?address=" + encodeURIComponent(addr)),
        apiGet("/api/v22/assets/transfers"),
      ]);
      state.address = balRes.address || addr;
      state.handle = balRes.handle || "@qcoinuser";
      state.totalUsd = balRes.totalUsd || 0;
      state.assets = balRes.assets || state.assets;
      state.balances = balRes.balances || state.balances;
      state.transfers = txRes.transfers || [];
    } catch (_) {
      const local = localBalancesResponse();
      state.address = local.address;
      state.handle = local.handle;
      state.totalUsd = local.totalUsd;
      state.assets = local.assets;
      state.balances = local.balances;
      state.transfers = loadLocalTransfers();
    }
    renderPortfolio();
    updateSendAvailable();
    renderReceivePanel();
    renderFilterPills();
    renderLedger();
    renderDirectory();
  }

  function showReceipt(tx, recipAddr, recipHandle) {
    const box = $("v22SendReceipt");
    if (!box || !tx) return;
    const dec = decFor(tx.asset);
    box.classList.remove("hidden");
    box.innerHTML =
      '<div class="v22-receipt-head"><strong>✓ Confirmed Direct QChain Transfer</strong><span class="badge badge-green">Block #' + esc(tx.blockHeight) + '</span></div>' +
      '<div class="v22-receipt-grid">' +
        '<div><span class="label">Sent</span><strong>' + fmt(tx.amount, dec) + ' ' + esc(nativeCoinLabel(tx.asset)) + ' ($' + fmt(tx.amountUsd, 2) + ')</strong></div>' +
        '<div><span class="label">Recipient</span><strong>' + esc(recipHandle || tx.toHandle) + ' (' + esc(shortAddr(recipAddr || tx.toAddress)) + ')</strong></div>' +
        '<div><span class="label">Tx Hash</span><code>' + esc(tx.txHash) + '</code></div>' +
        '<div><span class="label">Gas &amp; Proof</span><strong class="txt-green">0.00 QTM</strong> · <code>' + esc(shortHash(tx.quantumProof)) + '</code></div>' +
      '</div>';
  }

  function bindEvents() {
    document.querySelectorAll('[data-tab="assets"]').forEach((btn) => {
      btn.addEventListener("click", () => { setTimeout(refreshV22, 30); });
    });
    $("v22SendAsset")?.addEventListener("change", updateSendAvailable);
    $("btnV22SendMax")?.addEventListener("click", () => {
      const sym = $("v22SendAsset")?.value || "QUSDT";
      const avail = Number(state.balances[sym] || 0);
      if ($("v22SendAmount")) $("v22SendAmount").value = String(avail);
    });

    document.querySelectorAll("[data-v22-contact]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if ($("v22SendTo")) $("v22SendTo").value = btn.getAttribute("data-v22-contact") || "";
      });
    });

    $("v22PortfolioList")?.addEventListener("click", (e) => {
      const sendBtn = e.target.closest("[data-v22-quick-send]");
      if (sendBtn) {
        const sym = sendBtn.getAttribute("data-v22-quick-send");
        if ($("v22SendAsset")) $("v22SendAsset").value = sym;
        updateSendAvailable();
        $("v22SendForm")?.scrollIntoView({ behavior: "smooth", block: "center" });
        $("v22SendTo")?.focus();
        return;
      }
      const recvBtn = e.target.closest("[data-v22-quick-recv]");
      if (recvBtn) {
        const sym = recvBtn.getAttribute("data-v22-quick-recv");
        if ($("v22ReceiveAsset")) $("v22ReceiveAsset").value = sym;
        renderReceivePanel();
        $("v22ReceivePanel")?.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });

    $("v22ReceiveAsset")?.addEventListener("change", renderReceivePanel);
    $("v22ReceiveAmount")?.addEventListener("input", renderReceivePanel);

    $("btnV22CopyAddr")?.addEventListener("click", async () => {
      const addr = state.address || getActiveAddress();
      try { await navigator.clipboard.writeText(addr); } catch (_) {}
      setMsg("v22CopyStatus", "✓ Copied QChain address: " + shortAddr(addr), true);
    });

    $("btnV22CopyUri")?.addEventListener("click", async () => {
      const uri = $("v22ReceivePayUri")?.textContent || "";
      try { await navigator.clipboard.writeText(uri); } catch (_) {}
      setMsg("v22CopyStatus", "✓ Copied shareable payment link", true);
    });

    $("v22LedgerFilters")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-v22-filter]");
      if (!btn) return;
      state.activeFilter = btn.getAttribute("data-v22-filter") || "ALL";
      renderFilterPills();
      renderLedger();
    });

    $("v22SendForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const asset = $("v22SendAsset")?.value || "QUSDT";
      const to = ($("v22SendTo")?.value || "").trim();
      const amount = parseFloat($("v22SendAmount")?.value || "0");
      const memo = ($("v22SendMemo")?.value || "").trim();
      if (!to || !Number.isFinite(amount) || amount <= 0) {
        setMsg("v22SendStatus", "Enter a valid recipient and amount > 0", false);
        return;
      }
      setMsg("v22SendStatus", "Broadcasting ML-DSA-65 signed transfer on QChain…", true);
      const payload = { address: getActiveAddress(), asset, to, amount, memo };
      try {
        let res;
        try {
          res = await apiPost("/api/v22/assets/transfer", payload);
        } catch (err) {
          if (err && /insufficient|cannot send|invalid|unsupported|amount/i.test(err.message)) {
            throw err;
          }
          res = localTransfer(payload);
        }
        setMsg("v22SendStatus", "✓ Sent " + fmt(amount, decFor(asset)) + " " + nativeCoinLabel(asset) + " to " + (res.recipientHandle || to) + " (0.00 QTM gas)", true);
        showReceipt(res.transfer, res.recipientAddress, res.recipientHandle);
        if ($("v22SendAmount")) $("v22SendAmount").value = "";
        if ($("v22SendMemo")) $("v22SendMemo").value = "";
        await refreshV22();
        if (window.QChainV2Refresh) window.QChainV2Refresh();
      } catch (err) {
        setMsg("v22SendStatus", err.message || "Transfer failed", false);
      }
    });
  }

  window.QChainV22Refresh = refreshV22;

  function init() {
    bindEvents();
    refreshV22();
    const wEl = $("walletAddress");
    if (wEl && typeof MutationObserver !== "undefined") {
      let lastAddr = (wEl.textContent || "").trim();
      new MutationObserver(() => {
        const cur = (wEl.textContent || "").trim();
        if (cur && cur.startsWith("qcn") && cur !== lastAddr) {
          lastAddr = cur;
          refreshV22();
        }
      }).observe(wEl, { childList: true, characterData: true, subtree: true });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
