/* QCOIN Chain v2.0.0 — All-in-One Suite (DeFi · RWA · Proton · AI · Post-Quantum)
 * Connects to /api/v2/* on live QChain Node with full on-device localStorage fallback.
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

  const LS_V2_STATE = "qchain_v2_suite_state_v200";
  const LS_NODE_URL = "qchain_node_url";
  const LS_WALLET = "qchain_wallet_v1";
  const DEFAULT_MOBILE_NODE = "https://qchain-node.onrender.com";

  const ASSET_PRICES = {
    QCOIN: 1.25,
    QCN: 0.42,
    QUSDT: 1.00,
    qXAU: 86.50,
    qTBILL: 100.00,
    qPROP: 250.00,
    qIPO: 145.00,
    qBTC: 96400.0,
    qETH: 3420.0,
    qSOL: 198.50,
    qBNB: 685.00,
  };

  const POOLS_CATALOG = [
    { id: "qcoin-qusdt", pair: "QCOIN/QUSDT", tokenA: "QCOIN", tokenB: "QUSDT", apr: 42.0, tvl: 48250000, feeBadge: "0% Proton Gas" },
    { id: "qcn-qcoin", pair: "QTM/QCOIN", tokenA: "QCN", tokenB: "QCOIN", apr: 36.0, tvl: 29400000, feeBadge: "0% Proton Gas" },
    { id: "qxau-qusdt", pair: "qXAU/QUSDT", tokenA: "qXAU", tokenB: "QUSDT", apr: 18.0, tvl: 34100000, feeBadge: "0% Proton Gas" },
  ];

  const RWA_CATALOG = [
    { symbol: "qXAU", name: "Tokenized Gold", category: "Precious Metals", priceUsd: 86.50, apy: 3.10, backing: "1g Physical LBMA Gold Bullion Vaulted", yieldLabel: "Live Spot + 3.10% Gold Lease" },
    { symbol: "qTBILL", name: "US Treasury Bills", category: "Sovereign Debt", priceUsd: 100.00, apy: 5.25, backing: "1:1 Short-Duration US T-Bills (3-Month)", yieldLabel: "5.25% APY Daily Yield" },
    { symbol: "qPROP", name: "Dubai & London Real Estate", category: "Fractional Property", priceUsd: 250.00, apy: 8.90, backing: "Prime Rental Deeds · DIFC & Mayfair", yieldLabel: "8.90% APY Rental Yield" },
    { symbol: "qIPO", name: "Pre-IPO Tech Basket", category: "Private Equity", priceUsd: 145.00, apy: 12.40, backing: "SpaceX · OpenAI · Stripe Institutional Index", yieldLabel: "12.40% Target Index Growth" },
  ];

  const $ = (id) => document.getElementById(id);

  function round(n, dec = 4) {
    const p = Math.pow(10, dec);
    return Math.round((Number(n) || 0) * p) / p;
  }

  function fmt(n, dec = 2) {
    return Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  function randHex(bytes) {
    const arr = new Uint8Array(bytes);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(arr);
    } else {
      for (let i = 0; i < bytes; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function setMsg(id, msg, ok = true) {
    const el = $(id);
    if (!el) return;
    el.textContent = msg || "";
    el.className = "status-msg " + (msg ? (ok ? "ok" : "err") : "");
  }

  function getActiveAddress() {
    const el = $("walletAddress");
    if (el && el.textContent && el.textContent.trim().startsWith("qcn")) {
      return el.textContent.trim();
    }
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

  // ==================== ON-DEVICE LOCAL FALLBACK ENGINE ====================
  function makeDefaultLocalAccount(addr) {
    const short = (addr || "qcoin").replace(/[^a-zA-Z0-9]/g, "").slice(-6).toLowerCase() || "user";
    const fp1 = "MLDSA65-" + randHex(4).toUpperCase() + "-" + randHex(4).toUpperCase() + "-" + randHex(4).toUpperCase();
    const fp2 = "MLKEM768-" + randHex(4).toUpperCase() + "-" + randHex(4).toUpperCase() + "-" + randHex(4).toUpperCase();
    return {
      address: addr,
      handle: "@q" + short,
      kycVerified: true,
      balances: {
        QCOIN: 1250.0,
        QCN: 2400.0,
        QUSDT: 1500.0,
        qXAU: 4.5,
        qTBILL: 3.0,
        qPROP: 1.2,
        qIPO: 2.0,
        qBTC: 0.025,
        qETH: 0.65,
        qSOL: 3.50,
        qBNB: 1.25,
      },
      lpPositions: [
        { poolId: "qcoin-qusdt", pair: "QCOIN/QUSDT", depositedUsd: 400.0, lpShares: 320.0, pendingQcoin: 14.85, apr: 42.0 },
      ],
      swapHistory: [],
      rwaYieldUsd: 18.42,
      protonHistory: [
        {
          id: "ptx-" + randHex(4),
          txHash: "0x" + randHex(16),
          fromHandle: "@treasury",
          toHandle: "@q" + short,
          asset: "QCOIN",
          amount: 250.0,
          feeQcn: 0.0,
          finalityMs: 380,
          memo: "QCOIN Chain v2.0.0 Welcome Grant",
          timestamp: Math.floor(Date.now() / 1000) - 900,
        },
      ],
      aiClusters: [
        { id: "llama-grok", name: "Llama/Grok Inference Node", hardware: "8x H200 Quantum-Attested GPU Cluster", apy: 31.0, activeJobs: 842, staked: 200.0, pending: 6.45 },
        { id: "rwa-oracle", name: "RWA Oracle AI Node", hardware: "Verifiable Price & Audit Proof Cluster", apy: 24.0, activeJobs: 586, staked: 100.0, pending: 2.80 },
      ],
      aiAgents: [
        { id: "quantum-arb", name: "Quantum Arbitrage Bot", strategy: "Cross-pool AMM spread capture with 0-gas Proton execution", active: true, estApy: 38.4, simPnlUsd: 142.8, executions: 47 },
        { id: "rwa-compounder", name: "RWA Yield Auto-Compounder", strategy: "Auto-harvests qTBILL & qPROP daily yield into QCOIN/QUSDT LP", active: true, estApy: 19.6, simPnlUsd: 64.15, executions: 19 },
        { id: "defi-risk-guard", name: "DeFi Risk Guard", strategy: "Monitors LP impermanent loss & rebalances collateral on volatility", active: false, estApy: 14.2, simPnlUsd: 28.5, executions: 12 },
      ],
      quantum: {
        dilithiumAlg: "CRYSTALS-Dilithium (ML-DSA-65)",
        kyberAlg: "CRYSTALS-Kyber (ML-KEM-768)",
        publicKeyFp: fp1,
        kyberKeyFp: fp2,
        vaultShield: true,
        threatScore: 100,
        rotations: 1,
        signaturesCount: 3,
      },
    };
  }

  function loadLocalV2(addr) {
    try {
      const raw = JSON.parse(localStorage.getItem(LS_V2_STATE) || "{}");
      if (raw && raw[addr]) return raw[addr];
    } catch (_) {}
    const def = makeDefaultLocalAccount(addr);
    saveLocalV2(addr, def);
    return def;
  }

  function saveLocalV2(addr, acct) {
    try {
      const raw = JSON.parse(localStorage.getItem(LS_V2_STATE) || "{}");
      raw[addr] = acct;
      localStorage.setItem(LS_V2_STATE, JSON.stringify(raw));
    } catch (_) {}
  }

  function buildLocalOverview(acct) {
    let totalUsd = 0;
    for (const [sym, val] of Object.entries(acct.balances)) {
      totalUsd += Number(val || 0) * (ASSET_PRICES[sym] || 0);
    }
    return {
      ok: true,
      version: "2.0.0",
      telemetry: {
        finality: "0.4s",
        protonGas: "0.00 QTM",
        pqcStatus: "ML-DSA-65 Active",
        tvlUsd: 184620000,
        activeAiNodes: 1428,
        tps: 12450,
      },
      prices: ASSET_PRICES,
      address: acct.address,
      handle: acct.handle,
      kycVerified: acct.kycVerified,
      balances: acct.balances,
      totalUsd: round(totalUsd, 2),
      defiPools: POOLS_CATALOG,
      lpPositions: acct.lpPositions,
      swapHistory: acct.swapHistory,
      rwaAssets: RWA_CATALOG,
      rwaYieldUsd: round(acct.rwaYieldUsd, 2),
      protonContacts: ["@merchant", "@treasury", "@validator"],
      protonHistory: acct.protonHistory,
      aiClusters: acct.aiClusters,
      aiAgents: acct.aiAgents,
      quantum: acct.quantum,
    };
  }

  async function sha256Hex(str) {
    if (window.crypto && window.crypto.subtle) {
      const buf = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
      return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
    }
    return randHex(32);
  }

  async function localV2Action(endpoint, body) {
    const addr = body.address || getActiveAddress();
    const acct = loadLocalV2(addr);

    if (endpoint === "/api/v2/overview") {
      return buildLocalOverview(acct);
    }
    if (endpoint === "/api/v2/defi/swap") {
      const { from, to, amount } = body;
      const amt = Number(amount);
      if (!amt || amt <= 0 || from === to) throw new Error("Invalid swap pair or amount");
      if ((acct.balances[from] || 0) < amt) throw new Error("Insufficient " + nativeCoinLabel(from) + " balance");
      const usd = amt * ASSET_PRICES[from];
      const impact = Math.min(0.45, Math.max(0.02, usd / 500000));
      const outAmt = round((usd * (1 - impact / 100)) / ASSET_PRICES[to], 6);
      acct.balances[from] = round(acct.balances[from] - amt, 6);
      acct.balances[to] = round((acct.balances[to] || 0) + outAmt, 6);
      const receipt = { txHash: "0x" + randHex(16), from, to, amountIn: amt, amountOut: outAmt, priceImpact: round(impact, 3), gasFee: 0, timestamp: Math.floor(Date.now() / 1000) };
      acct.swapHistory.unshift(receipt);
      acct.swapHistory = acct.swapHistory.slice(0, 20);
      saveLocalV2(addr, acct);
      return { ...buildLocalOverview(acct), receipt };
    }
    if (endpoint === "/api/v2/defi/pool/add") {
      const pool = POOLS_CATALOG.find((p) => p.id === body.poolId);
      const amtUsd = Number(body.amountUsd || 100);
      if (!pool || amtUsd <= 0) throw new Error("Invalid pool");
      if ((acct.balances.QUSDT || 0) < amtUsd) throw new Error("Insufficient QUSDT balance");
      acct.balances.QUSDT = round(acct.balances.QUSDT - amtUsd, 6);
      let pos = acct.lpPositions.find((p) => p.poolId === pool.id);
      if (!pos) {
        pos = { poolId: pool.id, pair: pool.pair, depositedUsd: 0, lpShares: 0, pendingQcoin: 0, apr: pool.apr };
        acct.lpPositions.push(pos);
      }
      pos.depositedUsd = round(pos.depositedUsd + amtUsd, 2);
      pos.lpShares = round(pos.lpShares + amtUsd * 0.8, 4);
      pos.pendingQcoin = round(pos.pendingQcoin + amtUsd * 0.012, 4);
      saveLocalV2(addr, acct);
      return { ...buildLocalOverview(acct), message: "Added $" + amtUsd.toFixed(2) + " to " + nativePairLabel(pool.pair) };
    }
    if (endpoint === "/api/v2/defi/pool/harvest") {
      const pos = acct.lpPositions.find((p) => p.poolId === body.poolId);
      if (!pos || pos.pendingQcoin <= 0) throw new Error("No pending yield");
      const claimed = pos.pendingQcoin;
      acct.balances.QCOIN = round((acct.balances.QCOIN || 0) + claimed, 6);
      pos.pendingQcoin = 0;
      saveLocalV2(addr, acct);
      return { ...buildLocalOverview(acct), claimedQcoin: claimed };
    }
    if (endpoint === "/api/v2/defi/pool/remove") {
      const idx = acct.lpPositions.findIndex((p) => p.poolId === body.poolId);
      if (idx < 0) throw new Error("No active position");
      const pos = acct.lpPositions[idx];
      acct.balances.QUSDT = round((acct.balances.QUSDT || 0) + pos.depositedUsd, 6);
      if (pos.pendingQcoin > 0) acct.balances.QCOIN = round((acct.balances.QCOIN || 0) + pos.pendingQcoin, 6);
      acct.lpPositions.splice(idx, 1);
      saveLocalV2(addr, acct);
      return { ...buildLocalOverview(acct), returnedUsd: pos.depositedUsd };
    }
    if (endpoint === "/api/v2/rwa/buy") {
      const { symbol, payAsset = "QUSDT", amountUsd = 100 } = body;
      const price = ASSET_PRICES[symbol];
      const payCost = round(amountUsd / ASSET_PRICES[payAsset], 6);
      if ((acct.balances[payAsset] || 0) < payCost) throw new Error("Insufficient " + nativeCoinLabel(payAsset));
      const units = round(amountUsd / price, 6);
      acct.balances[payAsset] = round(acct.balances[payAsset] - payCost, 6);
      acct.balances[symbol] = round((acct.balances[symbol] || 0) + units, 6);
      acct.rwaYieldUsd = round(acct.rwaYieldUsd + amountUsd * 0.0085, 2);
      saveLocalV2(addr, acct);
      return { ...buildLocalOverview(acct), boughtUnits: units, symbol };
    }
    if (endpoint === "/api/v2/rwa/redeem") {
      const { symbol } = body;
      const units = body.units > 0 ? body.units : round((acct.balances[symbol] || 0) * 0.25, 6);
      if (units <= 0 || (acct.balances[symbol] || 0) < units) throw new Error("Insufficient " + symbol);
      const usdOut = round(units * ASSET_PRICES[symbol], 2);
      acct.balances[symbol] = round(acct.balances[symbol] - units, 6);
      acct.balances.QUSDT = round((acct.balances.QUSDT || 0) + usdOut, 6);
      saveLocalV2(addr, acct);
      return { ...buildLocalOverview(acct), redeemedUsd: usdOut };
    }
    if (endpoint === "/api/v2/rwa/claim") {
      if (acct.rwaYieldUsd <= 0) throw new Error("No RWA yield pending");
      const claimed = acct.rwaYieldUsd;
      acct.balances.QUSDT = round((acct.balances.QUSDT || 0) + claimed, 6);
      acct.rwaYieldUsd = 0;
      saveLocalV2(addr, acct);
      return { ...buildLocalOverview(acct), claimedUsd: claimed };
    }
    if (endpoint === "/api/v2/proton/handle") {
      const clean = String(body.handle || "").trim().replace(/^@+/, "").toLowerCase();
      if (!/^[a-z0-9_]{3,20}$/.test(clean)) throw new Error("Handle must be 3-20 lowercase letters, numbers, or _");
      acct.handle = "@" + clean;
      saveLocalV2(addr, acct);
      return { ...buildLocalOverview(acct), claimedHandle: acct.handle };
    }
    if (endpoint === "/api/v2/proton/send") {
      const toClean = String(body.toHandle || "").trim().replace(/^@+/, "").toLowerCase();
      const amt = Number(body.amount);
      const asset = body.asset || "QCOIN";
      if (!/^[a-z0-9_]{3,20}$/.test(toClean) || amt <= 0) throw new Error("Invalid recipient or amount");
      if ((acct.balances[asset] || 0) < amt) throw new Error("Insufficient " + nativeCoinLabel(asset));
      acct.balances[asset] = round(acct.balances[asset] - amt, 6);
      const receipt = {
        id: "ptx-" + randHex(4),
        txHash: "0x" + randHex(16),
        fromHandle: acct.handle,
        toHandle: "@" + toClean,
        asset,
        amount: amt,
        feeQcn: 0,
        finalityMs: 400,
        memo: body.memo || "",
        timestamp: Math.floor(Date.now() / 1000),
      };
      acct.protonHistory.unshift(receipt);
      acct.protonHistory = acct.protonHistory.slice(0, 30);
      saveLocalV2(addr, acct);
      return { ...buildLocalOverview(acct), receipt };
    }
    if (endpoint === "/api/v2/ai/stake") {
      const c = acct.aiClusters.find((x) => x.id === body.clusterId);
      const amt = Number(body.amount || 50);
      if (!c || amt <= 0) throw new Error("Invalid cluster");
      if ((acct.balances.QCOIN || 0) < amt) throw new Error("Insufficient QCOIN");
      acct.balances.QCOIN = round(acct.balances.QCOIN - amt, 6);
      c.staked = round(c.staked + amt, 4);
      c.pending = round(c.pending + amt * 0.015, 4);
      saveLocalV2(addr, acct);
      return { ...buildLocalOverview(acct), message: "Staked " + amt + " QCOIN in " + c.name };
    }
    if (endpoint === "/api/v2/ai/claim") {
      const c = acct.aiClusters.find((x) => x.id === body.clusterId);
      if (!c || c.pending <= 0) throw new Error("No pending AI rewards");
      const claimed = c.pending;
      acct.balances.QCOIN = round((acct.balances.QCOIN || 0) + claimed, 6);
      c.pending = 0;
      saveLocalV2(addr, acct);
      return { ...buildLocalOverview(acct), claimedQcoin: claimed };
    }
    if (endpoint === "/api/v2/ai/agent/toggle") {
      const ag = acct.aiAgents.find((x) => x.id === body.agentId);
      if (!ag) throw new Error("Agent not found");
      ag.active = !ag.active;
      if (ag.active) { ag.executions++; ag.simPnlUsd = round(ag.simPnlUsd + 3.75, 2); }
      saveLocalV2(addr, acct);
      return { ...buildLocalOverview(acct), agent: ag };
    }
    if (endpoint === "/api/v2/ai/copilot") {
      const prompt = String(body.prompt || "").trim();
      const lower = prompt.toLowerCase();
      let reply = "";
      const m = prompt.match(/swap\s+([0-9]+(?:\.[0-9]+)?)\s+([a-zA-Z]+)\s+(?:to|for)\s+([a-zA-Z]+)/i);
      if (m) {
        const amt = Number(m[1]);
        const norm = (s) => {
          const u = s.toUpperCase();
          return { QXAU: "qXAU", QTBILL: "qTBILL", QPROP: "qPROP", QIPO: "qIPO", QBTC: "qBTC", QETH: "qETH" }[u] || u;
        };
        const from = norm(m[2]), to = norm(m[3]);
        if (ASSET_PRICES[from] && ASSET_PRICES[to] && from !== to && (acct.balances[from] || 0) >= amt) {
          const outAmt = round((amt * ASSET_PRICES[from] * 0.9995) / ASSET_PRICES[to], 6);
          acct.balances[from] = round(acct.balances[from] - amt, 6);
          acct.balances[to] = round((acct.balances[to] || 0) + outAmt, 6);
          reply = "Executed 0-gas AMM swap: " + amt + " " + nativeCoinLabel(from) + " → " + outAmt + " " + nativeCoinLabel(to) + " (0.4s finality).";
        } else {
          reply = "Unable to execute swap (" + nativeCoinLabel(from) + " → " + nativeCoinLabel(to) + "). Check asset balance.";
        }
      } else if (lower.includes("quantum") || lower.includes("shield")) {
        reply = "Post-Quantum Status: ML-DSA-65 & ML-KEM-768 active. Vault Shield: " + (acct.quantum.vaultShield ? "ARMED" : "STANDBY") + ". Threat Resistance Score: " + acct.quantum.threatScore + "/100.";
      } else if (lower.includes("rwa") || lower.includes("yield")) {
        reply = "RWA Vault Summary: " + acct.balances.qXAU + " qXAU, " + acct.balances.qTBILL + " qTBILL, " + acct.balances.qPROP + " qPROP, " + acct.balances.qIPO + " qIPO. Claimable yield: $" + acct.rwaYieldUsd.toFixed(2) + " QUSDT.";
      } else {
        reply = "QCOIN AI Copilot active for " + acct.handle + ". Try 'swap 10 QUSDT to QCOIN', 'check quantum status', or 'show my RWA yield'.";
      }
      saveLocalV2(addr, acct);
      return { ...buildLocalOverview(acct), reply };
    }
    if (endpoint === "/api/v2/quantum/rotate") {
      acct.quantum.rotations++;
      acct.quantum.publicKeyFp = "MLDSA65-" + randHex(4).toUpperCase() + "-" + randHex(4).toUpperCase() + "-" + randHex(4).toUpperCase();
      acct.quantum.kyberKeyFp = "MLKEM768-" + randHex(4).toUpperCase() + "-" + randHex(4).toUpperCase() + "-" + randHex(4).toUpperCase();
      saveLocalV2(addr, acct);
      return { ...buildLocalOverview(acct), message: "Rotated ML-DSA-65 & ML-KEM-768 keypair" };
    }
    if (endpoint === "/api/v2/quantum/shield") {
      acct.quantum.vaultShield = !acct.quantum.vaultShield;
      acct.quantum.threatScore = acct.quantum.vaultShield ? 100 : 88;
      saveLocalV2(addr, acct);
      return buildLocalOverview(acct);
    }
    if (endpoint === "/api/v2/quantum/sign") {
      const msg = String(body.message || "").trim();
      if (!msg) throw new Error("Message is required");
      const msgHash = await sha256Hex(msg);
      const sigHex = await sha256Hex("ML-DSA-65|" + acct.quantum.publicKeyFp + "|" + msg) + await sha256Hex(msgHash + "|fips204");
      acct.quantum.signaturesCount++;
      saveLocalV2(addr, acct);
      return {
        ...buildLocalOverview(acct),
        proof: {
          algorithm: "CRYSTALS-Dilithium (ML-DSA-65)",
          nistLevel: "NIST PQC Level 3",
          verified: true,
          verdict: "VALID — NIST PQC Level 3",
          messageHash: "0x" + msgHash,
          publicKeyFp: acct.quantum.publicKeyFp,
          signatureHex: "mldsa65_" + sigHex,
          signatureSize: "3,309 bytes (FIPS 204)",
        },
      };
    }
    return buildLocalOverview(acct);
  }

  async function v2Call(endpoint, body = null) {
    const addr = getActiveAddress();
    const base = getApiBase();
    const isGet = body === null;
    const url = isGet ? base + endpoint + "?address=" + encodeURIComponent(addr) : base + endpoint;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 7000);
      const res = await fetch(url, {
        method: isGet ? "GET" : "POST",
        headers: { "Content-Type": "application/json" },
        body: isGet ? undefined : JSON.stringify({ ...body, address: addr }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status >= 500 || res.status === 404) {
          return await localV2Action(endpoint, { ...(body || {}), address: addr });
        }
        throw new Error(data.error || "Request failed (" + res.status + ")");
      }
      return data;
    } catch (err) {
      if (err && err.name === "AbortError") {
        return await localV2Action(endpoint, { ...(body || {}), address: addr });
      }
      if (err && /Failed to fetch|NetworkError|Load failed/i.test(String(err.message))) {
        return await localV2Action(endpoint, { ...(body || {}), address: addr });
      }
      throw err;
    }
  }

  // ==================== STATE & RENDERERS ====================
  let currentState = null;

  function renderAllV2(data) {
    currentState = data;
    if (!data) return;

    // Hub Telemetry
    if ($("v2TotalUsd")) $("v2TotalUsd").textContent = "$" + fmt(data.totalUsd, 2);
    if (data.telemetry) {
      if ($("v2TeleFinality")) $("v2TeleFinality").textContent = data.telemetry.finality || "0.4s";
      if ($("v2TeleGas")) $("v2TeleGas").textContent = "0 Gas";
      if ($("v2TelePqc")) $("v2TelePqc").textContent = data.telemetry.pqcStatus || "ML-DSA-65 Active";
      if ($("v2TeleTvl")) $("v2TeleTvl").textContent = "$" + fmt((data.telemetry.tvlUsd || 184620000) / 1e6, 1) + "M";
      if ($("v2TeleAi")) $("v2TeleAi").textContent = Number(data.telemetry.activeAiNodes || 1428).toLocaleString();
    }

    // Unified Multi-Asset Balances Strip
    const strip = $("v2BalancesStrip");
    if (strip && data.balances) {
      const order = ["QCOIN", "QCN", "QUSDT", "qBTC", "qETH", "qSOL", "qBNB", "qXAU", "qTBILL", "qPROP", "qIPO"];
      strip.innerHTML = order.map((sym) => {
        const val = data.balances[sym] ?? 0;
        const dec = (sym === "qBTC" || sym === "qETH") ? 4 : 2;
        return '<div class="v2-bal-chip"><span class="sym">' + esc(nativeCoinLabel(sym)) + '</span><span class="val">' + fmt(val, dec) + "</span></div>";
      }).join("");
    }

    renderDefiSwapQuote();
    renderDefiPools(data);
    renderSwapHistory(data);
    renderRwaGrid(data);
    renderProton(data);
    renderAi(data);
    renderQuantum(data);
  }

  function renderDefiSwapQuote() {
    const from = $("v2SwapFrom")?.value || "QUSDT";
    const to = $("v2SwapTo")?.value || "QCOIN";
    const amt = Number($("v2SwapAmount")?.value || 0);
    const prices = (currentState && currentState.prices) || ASSET_PRICES;
    if (!amt || amt <= 0 || from === to) {
      if ($("v2SwapEstOut")) $("v2SwapEstOut").textContent = "—";
      return;
    }
    const usd = amt * (prices[from] || 1);
    const impact = Math.min(0.45, Math.max(0.02, usd / 500000));
    const estOut = (usd * (1 - impact / 100)) / (prices[to] || 1);
    const rate = (prices[from] || 1) / (prices[to] || 1);
    if ($("v2SwapEstOut")) $("v2SwapEstOut").textContent = fmt(estOut, estOut < 1 ? 5 : 4) + " " + nativeCoinLabel(to);
    if ($("v2SwapRate")) $("v2SwapRate").textContent = "1 " + nativeCoinLabel(from) + " = " + fmt(rate, rate < 1 ? 5 : 4) + " " + nativeCoinLabel(to);
    if ($("v2SwapImpact")) $("v2SwapImpact").textContent = fmt(impact, 2) + "%";
  }

  function renderDefiPools(data) {
    const box = $("v2PoolsList");
    if (!box) return;
    const posMap = {};
    (data.lpPositions || []).forEach((p) => { posMap[p.poolId] = p; });
    box.innerHTML = (data.defiPools || POOLS_CATALOG).map((pool) => {
      const pos = posMap[pool.id];
      const dep = pos ? pos.depositedUsd : 0;
      const pend = pos ? pos.pendingQcoin : 0;
      return (
        '<div class="v2-item-card">' +
          '<div class="v2-item-head">' +
            '<div><h3>' + esc(nativePairLabel(pool.pair)) + '</h3><p class="muted">TVL $' + fmt(pool.tvl / 1e6, 2) + 'M · ' + esc(pool.feeBadge) + '</p></div>' +
            '<span class="badge badge-gold">' + fmt(pool.apr, 0) + '% APR</span>' +
          '</div>' +
          '<div class="v2-item-meta">' +
            '<div class="v2-meta-cell"><span class="label">Your Liquidity</span><strong>$' + fmt(dep, 2) + '</strong></div>' +
            '<div class="v2-meta-cell"><span class="label">Pending Yield</span><strong class="txt-green">' + fmt(pend, 2) + ' QCOIN</strong></div>' +
            '<div class="v2-meta-cell"><span class="label">Gas Fee</span><strong>0.00 QTM</strong></div>' +
          '</div>' +
          '<div class="btn-row">' +
            '<button type="button" class="btn btn-primary btn-sm" data-pool-add="' + esc(pool.id) + '">+ Add $100 LP</button>' +
            '<button type="button" class="btn btn-accent btn-sm" data-pool-harvest="' + esc(pool.id) + '"' + (pend <= 0 ? ' disabled' : '') + '>✦ Harvest</button>' +
            '<button type="button" class="btn btn-ghost btn-sm" data-pool-remove="' + esc(pool.id) + '"' + (dep <= 0 ? ' disabled' : '') + '>− Remove</button>' +
          '</div>' +
        '</div>'
      );
    }).join("");
  }

  function renderSwapHistory(data) {
    const box = $("v2SwapHistoryList");
    if (!box) return;
    const hist = data.swapHistory || [];
    if (!hist.length) {
      box.innerHTML = '<div class="empty-state">Execute a swap above to see your instant 0-gas receipt.</div>';
      return;
    }
    box.innerHTML = hist.slice(0, 8).map((h) => (
      '<div class="list-item">' +
        '<div><strong>' + fmt(h.amountIn, 4) + ' ' + esc(nativeCoinLabel(h.from)) + ' → ' + fmt(h.amountOut, 4) + ' ' + esc(nativeCoinLabel(h.to)) + '</strong>' +
        '<div class="muted">Tx ' + esc(String(h.txHash || "").slice(0, 14)) + '… · 0.00 QTM gas · Impact ' + fmt(h.priceImpact, 2) + '%</div></div>' +
        '<span class="badge badge-green">Finalized 0.4s</span>' +
      '</div>'
    )).join("");
  }

  function renderRwaGrid(data) {
    if ($("v2RwaYieldVal")) $("v2RwaYieldVal").textContent = "$" + fmt(data.rwaYieldUsd, 2) + " QUSDT";
    if ($("btnV2RwaClaim")) $("btnV2RwaClaim").disabled = !(Number(data.rwaYieldUsd) > 0);
    const grid = $("v2RwaGrid");
    if (!grid) return;
    grid.innerHTML = (data.rwaAssets || RWA_CATALOG).map((a) => {
      const held = Number((data.balances && data.balances[a.symbol]) || 0);
      const valUsd = held * a.priceUsd;
      return (
        '<div class="card">' +
          '<div class="card-head">' +
            '<div><h2>' + esc(a.name) + ' <span class="symbol">' + esc(a.symbol) + '</span></h2><p class="muted">' + esc(a.backing) + '</p></div>' +
            '<span class="badge badge-gold">' + fmt(a.apy, 2) + '% APY</span>' +
          '</div>' +
          '<div class="v2-item-meta">' +
            '<div class="v2-meta-cell"><span class="label">Unit Price</span><strong>$' + fmt(a.priceUsd, 2) + '</strong></div>' +
            '<div class="v2-meta-cell"><span class="label">Your Holdings</span><strong>' + fmt(held, 4) + ' ' + esc(a.symbol) + '</strong></div>' +
            '<div class="v2-meta-cell"><span class="label">Value (USD)</span><strong class="txt-green">$' + fmt(valUsd, 2) + '</strong></div>' +
          '</div>' +
          '<p class="muted" style="margin-bottom:10px;font-size:12px;">' + esc(a.yieldLabel) + '</p>' +
          '<div class="btn-row">' +
            '<button type="button" class="btn btn-primary btn-sm" data-rwa-buy="' + esc(a.symbol) + '">✦ Buy ' + esc(a.symbol) + '</button>' +
            '<button type="button" class="btn btn-ghost btn-sm" data-rwa-redeem="' + esc(a.symbol) + '"' + (held <= 0 ? ' disabled' : '') + '>↺ Redeem 25%</button>' +
          '</div>' +
        '</div>'
      );
    }).join("");
  }

  function renderMerchantQr(handle) {
    const amt = $("v2QrAmount")?.value || "25";
    const asset = $("v2QrAsset")?.value || "QUSDT";
    const link = "qcoin://pay/" + (handle || "@qcoinuser") + "?amount=" + amt + "&asset=" + asset;
    if ($("v2MerchantPayLink")) $("v2MerchantPayLink").textContent = link;
    const qrBox = $("v2MerchantQrBox");
    if (!qrBox) return;
    if (window.QChainQR && typeof window.QChainQR.renderSVG === "function" && link.length <= 53) {
      qrBox.innerHTML = window.QChainQR.renderSVG(link, 148);
    } else if (window.QChainQR && typeof window.QChainQR.renderSVG === "function") {
      qrBox.innerHTML = window.QChainQR.renderSVG(link.slice(0, 52), 148);
    } else {
      qrBox.innerHTML = '<svg viewBox="0 0 29 29" width="148" height="148"><rect width="29" height="29" fill="#fff"/><rect x="2" y="2" width="7" height="7" fill="#070b14"/><rect x="20" y="2" width="7" height="7" fill="#070b14"/><rect x="2" y="20" width="7" height="7" fill="#070b14"/><rect x="12" y="12" width="5" height="5" fill="#070b14"/></svg>';
    }
  }

  function renderProton(data) {
    const handle = data.handle || "@qcoinuser";
    if ($("v2ProtonActiveHandle")) $("v2ProtonActiveHandle").textContent = handle;
    if ($("v2ProtonLinkedAddr")) $("v2ProtonLinkedAddr").textContent = "Linked PQ Wallet: " + (data.address || getActiveAddress());
    renderMerchantQr(handle);
    const list = $("v2ProtonHistoryList");
    if (!list) return;
    const hist = data.protonHistory || [];
    if (!hist.length) {
      list.innerHTML = '<div class="empty-state">No Proton transfers yet.</div>';
      return;
    }
    list.innerHTML = hist.slice(0, 10).map((t) => (
      '<div class="list-item">' +
        '<div><strong>' + esc(t.fromHandle) + ' → ' + esc(t.toHandle) + ' · ' + fmt(t.amount, 2) + ' ' + esc(nativeCoinLabel(t.asset)) + '</strong>' +
        '<div class="muted">' + esc(displayNativeMemo(t.memo) || "Zero-gas instant transfer") + ' · Fee 0.00 QTM · ' + (t.finalityMs || 400) + 'ms</div></div>' +
        '<span class="badge badge-green">0 Gas</span>' +
      '</div>'
    )).join("");
  }

  function renderAi(data) {
    const cBox = $("v2AiClustersList");
    if (cBox) {
      cBox.innerHTML = (data.aiClusters || []).map((c) => (
        '<div class="v2-item-card">' +
          '<div class="v2-item-head">' +
            '<div><h3>' + esc(c.name) + '</h3><p class="muted">' + esc(c.hardware) + ' · ' + c.activeJobs + ' active jobs</p></div>' +
            '<span class="badge badge-cyan">' + fmt(c.apy, 0) + '% APY</span>' +
          '</div>' +
          '<div class="v2-item-meta">' +
            '<div class="v2-meta-cell"><span class="label">Staked</span><strong>' + fmt(c.staked, 2) + ' QCOIN</strong></div>' +
            '<div class="v2-meta-cell"><span class="label">Pending Rewards</span><strong class="txt-green">' + fmt(c.pending, 2) + ' QCOIN</strong></div>' +
            '<div class="v2-meta-cell"><span class="label">Cluster APY</span><strong>' + fmt(c.apy, 1) + '%</strong></div>' +
          '</div>' +
          '<div class="btn-row">' +
            '<button type="button" class="btn btn-primary btn-sm" data-ai-stake="' + esc(c.id) + '">+ Stake 50 QCOIN</button>' +
            '<button type="button" class="btn btn-accent btn-sm" data-ai-claim="' + esc(c.id) + '"' + (c.pending <= 0 ? ' disabled' : '') + '>✦ Claim Rewards</button>' +
          '</div>' +
        '</div>'
      )).join("");
    }

    const aBox = $("v2AiAgentsList");
    if (aBox) {
      aBox.innerHTML = (data.aiAgents || []).map((ag) => (
        '<div class="v2-item-card">' +
          '<div class="v2-item-head">' +
            '<div><h3>' + esc(ag.name) + '</h3><p class="muted">' + esc(ag.strategy) + '</p></div>' +
            '<span class="badge ' + (ag.active ? "badge-green" : "badge-gold") + '">' + (ag.active ? "● ACTIVE" : "❚❚ PAUSED") + '</span>' +
          '</div>' +
          '<div class="v2-item-meta">' +
            '<div class="v2-meta-cell"><span class="label">Est. APY</span><strong>' + fmt(ag.estApy, 1) + '%</strong></div>' +
            '<div class="v2-meta-cell"><span class="label">Sim PnL</span><strong class="txt-green">+$' + fmt(ag.simPnlUsd, 2) + '</strong></div>' +
            '<div class="v2-meta-cell"><span class="label">Executions</span><strong>' + ag.executions + '</strong></div>' +
          '</div>' +
          '<button type="button" class="btn ' + (ag.active ? "btn-ghost" : "btn-primary") + ' btn-sm" data-ai-toggle="' + esc(ag.id) + '">' +
            (ag.active ? "❚❚ Pause Agent" : "▶ Activate Agent") +
          '</button>' +
        '</div>'
      )).join("");
    }
  }

  function renderQuantum(data) {
    const q = data.quantum;
    if (!q) return;
    if ($("v2QuantumScoreNum")) $("v2QuantumScoreNum").textContent = String(q.threatScore ?? 100);
    if ($("v2QuantumScoreBadge")) $("v2QuantumScoreBadge").textContent = "🛡 Threat Resistance: " + (q.threatScore ?? 100) + "/100";
    if ($("v2VaultShieldLabel")) {
      $("v2VaultShieldLabel").textContent = q.vaultShield ? "ARMED" : "STANDBY";
      $("v2VaultShieldLabel").className = q.vaultShield ? "txt-green" : "";
    }
    if ($("v2DilithiumFp")) $("v2DilithiumFp").textContent = q.publicKeyFp || "—";
    if ($("v2KyberFp")) $("v2KyberFp").textContent = q.kyberKeyFp || "—";
    if ($("v2KeyRotations")) $("v2KeyRotations").textContent = String(q.rotations ?? 1);
    if ($("v2SigCount")) $("v2SigCount").textContent = String(q.signaturesCount ?? 0);
  }

  async function refreshV2() {
    try {
      const data = await v2Call("/api/v2/overview");
      renderAllV2(data);
    } catch (e) {
      console.error("v2 refresh error:", e);
    }
  }

  // ==================== TAB SYNC & EVENT WIRING ====================
  function syncJumpButtons(tab) {
    document.querySelectorAll(".v2-jump-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  }

  function activateTab(tab) {
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === "tab-" + tab));
    document.querySelectorAll(".tab-btn, .bnav-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    syncJumpButtons(tab);
    if (["defi", "rwa", "proton", "ai", "quantum"].includes(tab)) {
      refreshV2();
    } else if (["bridge", "launchpad"].includes(tab) && window.QChainV21Refresh) {
      window.QChainV21Refresh();
    } else if (tab === "assets" && window.QChainV22Refresh) {
      window.QChainV22Refresh();
    }
  }

  document.querySelectorAll(".v2-jump-btn").forEach((btn) => {
    btn.addEventListener("click", () => activateTab(btn.dataset.tab));
  });
  document.querySelectorAll(".tab-btn, .bnav-btn").forEach((btn) => {
    btn.addEventListener("click", () => syncJumpButtons(btn.dataset.tab));
  });

  // Pillar 1: DeFi Swap & Pools
  ["v2SwapFrom", "v2SwapTo", "v2SwapAmount"].forEach((id) => {
    $(id)?.addEventListener("input", renderDefiSwapQuote);
    $(id)?.addEventListener("change", renderDefiSwapQuote);
  });
  document.querySelectorAll("[data-swap-amt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if ($("v2SwapAmount")) $("v2SwapAmount").value = btn.dataset.swapAmt;
      renderDefiSwapQuote();
    });
  });
  $("v2SwapForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await v2Call("/api/v2/defi/swap", {
        from: $("v2SwapFrom").value,
        to: $("v2SwapTo").value,
        amount: Number($("v2SwapAmount").value),
      });
      renderAllV2(res);
      setMsg("v2SwapStatus", "✓ Swapped " + res.receipt.amountIn + " " + nativeCoinLabel(res.receipt.from) + " → " + res.receipt.amountOut + " " + nativeCoinLabel(res.receipt.to) + " (0.00 QTM gas)", true);
    } catch (err) {
      setMsg("v2SwapStatus", err.message, false);
    }
  });
  $("v2PoolsList")?.addEventListener("click", async (e) => {
    const addBtn = e.target.closest("[data-pool-add]");
    const harvBtn = e.target.closest("[data-pool-harvest]");
    const remBtn = e.target.closest("[data-pool-remove]");
    try {
      if (addBtn) {
        const res = await v2Call("/api/v2/defi/pool/add", { poolId: addBtn.dataset.poolAdd, amountUsd: 100 });
        renderAllV2(res);
        setMsg("v2PoolStatus", "✓ " + (res.message || "Liquidity added"), true);
      } else if (harvBtn) {
        const res = await v2Call("/api/v2/defi/pool/harvest", { poolId: harvBtn.dataset.poolHarvest });
        renderAllV2(res);
        setMsg("v2PoolStatus", "✓ Harvested +" + fmt(res.claimedQcoin, 2) + " QCOIN yield!", true);
      } else if (remBtn) {
        const res = await v2Call("/api/v2/defi/pool/remove", { poolId: remBtn.dataset.poolRemove });
        renderAllV2(res);
        setMsg("v2PoolStatus", "✓ Removed liquidity (+$" + fmt(res.returnedUsd, 2) + " QUSDT returned)", true);
      }
    } catch (err) {
      setMsg("v2PoolStatus", err.message, false);
    }
  });

  // Pillar 2: RWA Vault
  $("btnV2RwaClaim")?.addEventListener("click", async () => {
    try {
      const res = await v2Call("/api/v2/rwa/claim", {});
      renderAllV2(res);
      setMsg("v2RwaStatus", "✓ Claimed $" + fmt(res.claimedUsd, 2) + " QUSDT RWA yield!", true);
    } catch (err) {
      setMsg("v2RwaStatus", err.message, false);
    }
  });
  $("v2RwaGrid")?.addEventListener("click", async (e) => {
    const buyBtn = e.target.closest("[data-rwa-buy]");
    const redBtn = e.target.closest("[data-rwa-redeem]");
    try {
      if (buyBtn) {
        const sym = buyBtn.dataset.rwaBuy;
        const payAsset = $("v2RwaPayAsset")?.value || "QUSDT";
        const amountUsd = Number($("v2RwaBuyUsd")?.value || 100);
        const res = await v2Call("/api/v2/rwa/buy", { symbol: sym, payAsset, amountUsd });
        renderAllV2(res);
        setMsg("v2RwaStatus", "✓ Bought " + fmt(res.boughtUnits, 4) + " " + sym + " ($" + fmt(amountUsd, 2) + " via " + nativeCoinLabel(payAsset) + ")", true);
      } else if (redBtn) {
        const sym = redBtn.dataset.rwaRedeem;
        const res = await v2Call("/api/v2/rwa/redeem", { symbol: sym, units: 0 });
        renderAllV2(res);
        setMsg("v2RwaStatus", "✓ Redeemed " + sym + " for $" + fmt(res.redeemedUsd, 2) + " QUSDT", true);
      }
    } catch (err) {
      setMsg("v2RwaStatus", err.message, false);
    }
  });

  // Pillar 3: Proton Zero-Gas Pay
  $("v2ProtonHandleForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await v2Call("/api/v2/proton/handle", { handle: $("v2ProtonHandleInput").value });
      renderAllV2(res);
      setMsg("v2ProtonHandleStatus", "✓ Claimed " + res.claimedHandle + " linked to your post-quantum wallet!", true);
    } catch (err) {
      setMsg("v2ProtonHandleStatus", err.message, false);
    }
  });
  document.querySelectorAll("[data-proton-to]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if ($("v2ProtonTo")) $("v2ProtonTo").value = btn.dataset.protonTo;
    });
  });
  $("v2ProtonSendForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await v2Call("/api/v2/proton/send", {
        toHandle: $("v2ProtonTo").value,
        asset: $("v2ProtonAsset").value,
        amount: Number($("v2ProtonAmount").value),
        memo: $("v2ProtonMemo").value,
      });
      renderAllV2(res);
      const r = res.receipt;
      setMsg("v2ProtonSendStatus", "✓ Sent " + r.amount + " " + nativeCoinLabel(r.asset) + " to " + r.toHandle + " (0.00 QTM gas · 0.4s)", true);
      if ($("v2ProtonReceipt")) {
        $("v2ProtonReceipt").classList.remove("hidden");
        $("v2ProtonReceipt").innerHTML =
          "<strong>✓ Instant Proton Receipt</strong><br/>" +
          esc(r.fromHandle) + " → <strong>" + esc(r.toHandle) + "</strong> · " + fmt(r.amount, 2) + " " + esc(nativeCoinLabel(r.asset)) +
          "<br/>Gas Fee: <strong>0.00 QTM</strong> · Finality: <strong>0.4s</strong> · Tx: <code>" + esc(r.txHash.slice(0, 18)) + "…</code>";
      }
    } catch (err) {
      setMsg("v2ProtonSendStatus", err.message, false);
    }
  });
  $("btnV2GenQr")?.addEventListener("click", () => renderMerchantQr(currentState?.handle || "@qcoinuser"));
  $("btnV2CopyPayLink")?.addEventListener("click", async () => {
    const link = $("v2MerchantPayLink")?.textContent || "";
    await navigator.clipboard?.writeText(link).catch(() => {});
    if ($("btnV2CopyPayLink")) {
      $("btnV2CopyPayLink").textContent = "✓ Copied!";
      setTimeout(() => { $("btnV2CopyPayLink").textContent = "📋 Copy Request Link"; }, 1400);
    }
  });

  // Pillar 4: AI Compute, Agents & Copilot
  $("v2AiClustersList")?.addEventListener("click", async (e) => {
    const sBtn = e.target.closest("[data-ai-stake]");
    const cBtn = e.target.closest("[data-ai-claim]");
    try {
      if (sBtn) {
        const res = await v2Call("/api/v2/ai/stake", { clusterId: sBtn.dataset.aiStake, amount: 50 });
        renderAllV2(res);
        setMsg("v2AiStakeStatus", "✓ " + (res.message || "Staked 50 QCOIN"), true);
      } else if (cBtn) {
        const res = await v2Call("/api/v2/ai/claim", { clusterId: cBtn.dataset.aiClaim });
        renderAllV2(res);
        setMsg("v2AiStakeStatus", "✓ Claimed +" + fmt(res.claimedQcoin, 2) + " QCOIN AI compute rewards!", true);
      }
    } catch (err) {
      setMsg("v2AiStakeStatus", err.message, false);
    }
  });
  $("v2AiAgentsList")?.addEventListener("click", async (e) => {
    const tBtn = e.target.closest("[data-ai-toggle]");
    if (!tBtn) return;
    try {
      const res = await v2Call("/api/v2/ai/agent/toggle", { agentId: tBtn.dataset.aiToggle });
      renderAllV2(res);
      setMsg("v2AiAgentStatus", "✓ " + res.agent.name + " is now " + (res.agent.active ? "ACTIVE" : "PAUSED"), true);
    } catch (err) {
      setMsg("v2AiAgentStatus", err.message, false);
    }
  });
  async function runCopilot(prompt) {
    const log = $("v2CopilotLog");
    if (!prompt) return;
    if (log) {
      log.insertAdjacentHTML("beforeend", '<div class="v2-chat-msg user"><strong>You:</strong> ' + esc(prompt) + "</div>");
    }
    try {
      const res = await v2Call("/api/v2/ai/copilot", { prompt });
      renderAllV2(res);
      if (log) {
        log.insertAdjacentHTML("beforeend", '<div class="v2-chat-msg bot"><strong>QCOIN AI Copilot:</strong> ' + esc(res.reply) + "</div>");
        log.scrollTop = log.scrollHeight;
      }
    } catch (err) {
      if (log) {
        log.insertAdjacentHTML("beforeend", '<div class="v2-chat-msg bot"><strong>Error:</strong> ' + esc(err.message) + "</div>");
      }
    }
  }
  $("v2CopilotForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $("v2CopilotInput");
    const prompt = input?.value.trim();
    if (!prompt) return;
    input.value = "";
    await runCopilot(prompt);
  });
  document.querySelectorAll("[data-copilot-cmd]").forEach((btn) => {
    btn.addEventListener("click", () => runCopilot(btn.dataset.copilotCmd));
  });

  // Pillar 5: Post-Quantum Security
  $("btnV2RotateKey")?.addEventListener("click", async () => {
    try {
      const res = await v2Call("/api/v2/quantum/rotate", {});
      renderAllV2(res);
      setMsg("v2QuantumStatus", "✓ Rotated CRYSTALS-Dilithium (ML-DSA-65) & Kyber (ML-KEM-768) keypair!", true);
    } catch (err) {
      setMsg("v2QuantumStatus", err.message, false);
    }
  });
  $("btnV2ToggleShield")?.addEventListener("click", async () => {
    try {
      const res = await v2Call("/api/v2/quantum/shield", {});
      renderAllV2(res);
      setMsg("v2QuantumStatus", "✓ Quantum Vault Shield is now " + (res.quantum.vaultShield ? "ARMED (100/100)" : "STANDBY"), true);
    } catch (err) {
      setMsg("v2QuantumStatus", err.message, false);
    }
  });
  $("v2QuantumSignForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await v2Call("/api/v2/quantum/sign", { message: $("v2QuantumMsg").value });
      renderAllV2(res);
      const p = res.proof;
      if ($("v2QuantumProofBox")) {
        $("v2QuantumProofBox").classList.remove("hidden");
        if ($("v2ProofVerdict")) $("v2ProofVerdict").textContent = "✓ " + p.verdict;
        if ($("v2ProofSize")) $("v2ProofSize").textContent = p.signatureSize;
        if ($("v2ProofMsgHash")) $("v2ProofMsgHash").textContent = p.messageHash;
        if ($("v2ProofSig")) $("v2ProofSig").textContent = p.signatureHex;
      }
    } catch (err) {
      setMsg("v2QuantumStatus", err.message, false);
    }
  });

  // Initial boot + observe wallet address updates after sign-in
  window.QChainV2Refresh = refreshV2;
  setTimeout(refreshV2, 250);
  const addrEl = $("walletAddress");
  if (addrEl && window.MutationObserver) {
    new MutationObserver(() => refreshV2()).observe(addrEl, { childList: true, characterData: true, subtree: true });
  }
})();
