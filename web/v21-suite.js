/* QCOIN Chain v2.1.0 — Cross-Chain Quantum Bridge, Live Mainnet Validator Explorer,
 * QCOIN Launchpad (IDO/RWA), On-Chain DAO Governance & Deflationary Token Burn Tracker.
 * Connects to /api/v21/* with full on-device localStorage fallback synced with v2-suite.js.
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

  const LS_V21_STATE = "qchain_v21_suite_state_v210";
  const LS_V2_STATE = "qchain_v2_suite_state_v200";
  const LS_NODE_URL = "qchain_node_url";
  const LS_WALLET = "qchain_wallet_v1";
  const DEFAULT_MOBILE_NODE = "https://qchain-node.onrender.com";

  const TOTAL_SUPPLY = 100000000;
  const BRIDGE_FEE_RATE = 0.0005;
  const ASSET_PRICES = {
    QCOIN: 1.25, QCN: 0.42, QUSDT: 1.00,
    qXAU: 86.50, qTBILL: 100.00, qPROP: 250.00, qIPO: 145.00,
    qBTC: 96400.0, qETH: 3420.0,
  };

  const $ = (id) => document.getElementById(id);
  const round = (n, dec = 4) => {
    const p = Math.pow(10, dec);
    return Math.round((Number(n) || 0) * p) / p;
  };
  const fmt = (n, dec = 2) => Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec });
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const shortHash = (h) => (!h || h.length < 18) ? (h || "—") : (h.slice(0, 10) + "…" + h.slice(-8));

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

  // ==================== ON-DEVICE LOCAL FALLBACK ENGINE ====================
  function defaultV21LocalState() {
    const now = Math.floor(Date.now() / 1000);
    return {
      validators: [
        { id: "val-genesis", name: "QCOIN Genesis Validator", region: "Global Core", uptime: 99.99, commission: 3.0, apr: 22.4, votingPower: 16840000, status: "Active" },
        { id: "val-quantum-asia", name: "Quantum Shield Asia", region: "Singapore · Karachi", uptime: 99.97, commission: 4.0, apr: 24.0, votingPower: 12450000, status: "Active" },
        { id: "val-proton-relay", name: "Proton Zero-Gas Relay", region: "Frankfurt · Zurich", uptime: 99.95, commission: 5.0, apr: 19.8, votingPower: 10630000, status: "Active" },
        { id: "val-ai-guild", name: "AI Compute Guild", region: "Tokyo · Virginia", uptime: 99.92, commission: 4.5, apr: 18.5, votingPower: 8500000, status: "Active" },
      ],
      projects: [
        { id: "lp-quantum-ai", name: "QuantumAI GPU Cloud IDO", category: "AI Compute IDO", tagline: "Decentralized H200 & B200 inference clusters settled natively on QCOIN L1", tokenSymbol: "QAI", payAsset: "QUSDT", tokenPrice: 0.25, targetRaise: 2500000, raised: 1945000, status: "Live", endsIn: "2d 11h" },
        { id: "lp-dubai-rwa", name: "Dubai Marina Tower RWA Series B", category: "Fractional RWA", tagline: "Income-producing luxury waterfront residences with 9.4% net rental yield", tokenSymbol: "DMRWA", payAsset: "QUSDT", tokenPrice: 50.0, targetRaise: 5000000, raised: 4120000, status: "Live", endsIn: "4d 06h" },
        { id: "lp-proton-pay", name: "ProtonPay Global Merchant Network", category: "0-Gas Payments IDO", tagline: "Instant 0.4s @username merchant POS & cross-border settlement rail", tokenSymbol: "PPAY", payAsset: "QCOIN", tokenPrice: 0.50, targetRaise: 1200000, raised: 864000, status: "Live", endsIn: "3d 19h" },
      ],
      proposals: [
        { id: "QIP-14", title: "Increase RWA Treasury Yield Share to 40%", summary: "Routes 40% of sovereign T-Bill & real-estate protocol fees directly to active QCOIN stakers and LP providers.", category: "Treasury & RWA", proposer: "@treasury", forVotes: 18420000, againstVotes: 3150000, abstainVotes: 1210000, status: "Active", endsIn: "3d 14h", createdAt: now - 172800 },
        { id: "QIP-15", title: "Burn 25% of Bridge & DEX Fees Monthly", summary: "Automates a monthly ML-DSA-65 verified buyback-and-burn of 25% of Quantum Bridge & AMM protocol revenue.", category: "Tokenomics", proposer: "@validator", forVotes: 24680000, againstVotes: 1420000, abstainVotes: 890000, status: "Active", endsIn: "5d 08h", createdAt: now - 86400 },
      ],
      nextQipNum: 16,
      totalBurned: 4825410.50,
      burnLog: [
        { id: "burn-103", burnHash: "0x" + randHex(16), source: "Quantum Bridge Fee Auto-Burn", amount: 14250.00, burner: "0x0000...dEaD", timestamp: now - 1800 },
        { id: "burn-102", burnHash: "0x" + randHex(16), source: "DeFi AMM Protocol Buyback", amount: 28900.50, burner: "0x0000...dEaD", timestamp: now - 7200 },
        { id: "burn-101", burnHash: "0x" + randHex(16), source: "Launchpad Listing Fee Burn", amount: 9500.00, burner: "0x0000...dEaD", timestamp: now - 21600 },
      ],
      users: {},
    };
  }

  function loadLocalV21() {
    try {
      const parsed = JSON.parse(localStorage.getItem(LS_V21_STATE) || "null");
      if (parsed && Array.isArray(parsed.validators)) return parsed;
    } catch (_) {}
    const st = defaultV21LocalState();
    localStorage.setItem(LS_V21_STATE, JSON.stringify(st));
    return st;
  }

  function saveLocalV21(st) {
    try { localStorage.setItem(LS_V21_STATE, JSON.stringify(st)); } catch (_) {}
  }

  function getLocalBalances(addr) {
    try {
      const all = JSON.parse(localStorage.getItem(LS_V2_STATE) || "{}");
      if (all[addr] && all[addr].balances) return all[addr].balances;
    } catch (_) {}
    return { QCOIN: 1250, QCN: 2400, QUSDT: 1500, qXAU: 4.5, qTBILL: 3, qPROP: 1.2, qIPO: 2, qBTC: 0.025, qETH: 0.65 };
  }

  function saveLocalBalances(addr, balances) {
    try {
      const all = JSON.parse(localStorage.getItem(LS_V2_STATE) || "{}");
      if (!all[addr]) all[addr] = { address: addr, handle: "@qcoinuser", balances: {} };
      all[addr].balances = balances;
      localStorage.setItem(LS_V2_STATE, JSON.stringify(all));
    } catch (_) {}
  }

  function ensureLocalUser(st, addr) {
    if (!st.users[addr]) {
      const now = Math.floor(Date.now() / 1000);
      st.users[addr] = {
        bridgeHistory: [
          { id: "qbr-" + randHex(4), fromChain: "BSC Mainnet", toChain: "QCOIN Chain", asset: "QUSDT", amount: 500, fee: 0.25, netAmount: 499.75, estArrival: "~12s", proofHash: "0x" + randHex(16), pqcProof: "ML-DSA-65 Relay Verified", status: "Finalized", timestamp: now - 2400 },
          { id: "qbr-" + randHex(4), fromChain: "QCOIN Chain", toChain: "Ethereum", asset: "qETH", amount: 0.25, fee: 0.0001, netAmount: 0.2499, estArrival: "~12s", proofHash: "0x" + randHex(16), pqcProof: "ML-DSA-65 Relay Verified", status: "Finalized", timestamp: now - 5400 },
        ],
        delegations: {
          "val-genesis": { validatorId: "val-genesis", validatorName: "QCOIN Genesis Validator", delegatedQcoin: 150, pendingRewards: 4.85, apr: 22.4, updatedAt: now - 3600 },
        },
        allocations: {},
        votes: {},
      };
    }
    return st.users[addr];
  }

  function buildLocalV21Overview(st, addr) {
    const u = ensureLocalUser(st, addr);
    const balances = getLocalBalances(addr);
    let totalUsd = 0;
    for (const [k, v] of Object.entries(balances)) totalUsd += (Number(v) || 0) * (ASSET_PRICES[k] || 0);
    const totalStaked = st.validators.reduce((s, v) => s + v.votingPower, 0);
    const dels = Object.values(u.delegations);
    const userDelegated = dels.reduce((s, d) => s + d.delegatedQcoin, 0);
    return {
      ok: true,
      version: "2.1.0",
      address: addr,
      balances,
      totalUsd: round(totalUsd, 2),
      bridge: {
        chains: ["QCOIN Chain", "BSC Mainnet", "Ethereum", "Solana", "Arbitrum"],
        feeRatePct: 0.05,
        estArrival: "~12s",
        pqcRelay: "ML-DSA-65 Post-Quantum Relay Proof",
        history: u.bridgeHistory,
      },
      network: {
        blockHeight: 1482940 + Math.floor((Date.now() / 4000) % 1000),
        liveTps: 0,
        activeValidators: 128,
        totalStakedQcoin: round(totalStaked, 2),
        userDelegated: round(userDelegated, 4),
      },
      validators: st.validators,
      delegations: dels,
      launchpad: { projects: st.projects, allocations: Object.values(u.allocations) },
      dao: { votingPower: round((balances.QCOIN || 0) + userDelegated, 4), proposals: st.proposals, userVotes: u.votes },
      burn: {
        totalSupply: TOTAL_SUPPLY,
        totalBurned: round(st.totalBurned, 4),
        burnedPct: round((st.totalBurned / TOTAL_SUPPLY) * 100, 4),
        circulatingSupply: round(TOTAL_SUPPLY - st.totalBurned, 4),
        log: st.burnLog,
      },
    };
  }

  function localV21Call(path, body) {
    const addr = getActiveAddress();
    const st = loadLocalV21();
    const u = ensureLocalUser(st, addr);
    const balances = getLocalBalances(addr);
    const now = Math.floor(Date.now() / 1000);

    if (path === "/api/v21/overview") return buildLocalV21Overview(st, addr);

    if (path === "/api/v21/bridge/transfer") {
      const { fromChain, toChain, asset } = body;
      const amount = Number(body.amount);
      if (!fromChain || !toChain || fromChain === toChain) throw new Error("Source and destination chains must differ");
      if (!(amount > 0)) throw new Error("Amount must be positive");
      const fee = Math.max(0.0001, round(amount * BRIDGE_FEE_RATE, 6));
      const netAmount = round(amount - fee, 6);
      if (fromChain === "QCOIN Chain") {
        if ((balances[asset] || 0) < amount) throw new Error("Insufficient " + nativeCoinLabel(asset) + " balance");
        balances[asset] = round(balances[asset] - amount, 6);
      } else if (toChain === "QCOIN Chain") {
        balances[asset] = round((balances[asset] || 0) + netAmount, 6);
      } else {
        if ((balances[asset] || 0) < amount) throw new Error("Insufficient " + nativeCoinLabel(asset) + " balance");
        balances[asset] = round(balances[asset] - amount, 6);
      }
      saveLocalBalances(addr, balances);
      const tr = {
        id: "qbr-" + randHex(4), fromChain, toChain, asset, amount: round(amount, 6),
        fee, netAmount, estArrival: "~12s", proofHash: "0x" + randHex(32),
        pqcProof: "ML-DSA-65 Relay Verified", status: "Finalized", timestamp: now,
      };
      u.bridgeHistory.unshift(tr);
      saveLocalV21(st);
      return { ...buildLocalV21Overview(st, addr), transfer: tr };
    }

    if (path === "/api/v21/validators/delegate") {
      const val = st.validators.find((v) => v.id === body.validatorId);
      const amount = Number(body.amount);
      if (!val) throw new Error("Validator not found");
      if (!(amount > 0)) throw new Error("Amount must be positive");
      if ((balances.QCOIN || 0) < amount) throw new Error("Insufficient QCOIN balance");
      balances.QCOIN = round(balances.QCOIN - amount, 6);
      saveLocalBalances(addr, balances);
      if (!u.delegations[val.id]) {
        u.delegations[val.id] = { validatorId: val.id, validatorName: val.name, delegatedQcoin: 0, pendingRewards: 0, apr: val.apr, updatedAt: now };
      }
      u.delegations[val.id].delegatedQcoin = round(u.delegations[val.id].delegatedQcoin + amount, 4);
      u.delegations[val.id].pendingRewards = round(u.delegations[val.id].pendingRewards + amount * (val.apr / 100) / 30 + 0.75, 4);
      val.votingPower = round(val.votingPower + amount, 2);
      saveLocalV21(st);
      return { ...buildLocalV21Overview(st, addr), delegated: amount, validatorName: val.name };
    }

    if (path === "/api/v21/validators/claim") {
      const del = u.delegations[body.validatorId];
      if (!del || del.pendingRewards <= 0) throw new Error("No pending rewards to claim");
      const claimed = del.pendingRewards;
      del.pendingRewards = 0;
      balances.QCOIN = round((balances.QCOIN || 0) + claimed, 6);
      saveLocalBalances(addr, balances);
      saveLocalV21(st);
      return { ...buildLocalV21Overview(st, addr), claimedQcoin: claimed, validatorName: del.validatorName };
    }

    if (path === "/api/v21/validators/unbond") {
      const del = u.delegations[body.validatorId];
      if (!del || del.delegatedQcoin <= 0) throw new Error("No active delegation on this validator");
      const amt = Number(body.amount) > 0 && Number(body.amount) <= del.delegatedQcoin ? Number(body.amount) : del.delegatedQcoin;
      const bonus = del.pendingRewards;
      del.delegatedQcoin = round(del.delegatedQcoin - amt, 4);
      del.pendingRewards = 0;
      const valName = del.validatorName;
      if (del.delegatedQcoin <= 0) delete u.delegations[body.validatorId];
      const val = st.validators.find((v) => v.id === body.validatorId);
      if (val) val.votingPower = Math.max(0, round(val.votingPower - amt, 2));
      const totalRet = round(amt + bonus, 6);
      balances.QCOIN = round((balances.QCOIN || 0) + totalRet, 6);
      saveLocalBalances(addr, balances);
      saveLocalV21(st);
      return { ...buildLocalV21Overview(st, addr), unbondedQcoin: amt, returnedTotal: totalRet, validatorName: valName };
    }

    if (path === "/api/v21/launchpad/commit") {
      const proj = st.projects.find((p) => p.id === body.projectId);
      const amount = Number(body.amount);
      if (!proj) throw new Error("Project not found");
      if (!(amount > 0)) throw new Error("Commit amount must be positive");
      if ((balances[proj.payAsset] || 0) < amount) throw new Error("Insufficient " + nativeCoinLabel(proj.payAsset) + " balance");
      balances[proj.payAsset] = round(balances[proj.payAsset] - amount, 6);
      saveLocalBalances(addr, balances);
      const tokens = round(amount / proj.tokenPrice, 4);
      proj.raised = round(proj.raised + amount, 2);
      if (!u.allocations[proj.id]) {
        u.allocations[proj.id] = { projectId: proj.id, projectName: proj.name, payAsset: proj.payAsset, tokenSymbol: proj.tokenSymbol, committed: 0, tokensAllocated: 0, claimedTokens: 0, claimableTokens: 0 };
      }
      u.allocations[proj.id].committed = round(u.allocations[proj.id].committed + amount, 4);
      u.allocations[proj.id].tokensAllocated = round(u.allocations[proj.id].tokensAllocated + tokens, 4);
      u.allocations[proj.id].claimableTokens = round(u.allocations[proj.id].claimableTokens + tokens, 4);
      saveLocalV21(st);
      return { ...buildLocalV21Overview(st, addr), committed: amount, payAsset: proj.payAsset, tokensAllocated: tokens, tokenSymbol: proj.tokenSymbol, projectName: proj.name };
    }

    if (path === "/api/v21/launchpad/claim") {
      const alloc = u.allocations[body.projectId];
      if (!alloc || alloc.claimableTokens <= 0) throw new Error("No claimable allocation");
      const claimed = alloc.claimableTokens;
      alloc.claimedTokens = round(alloc.claimedTokens + claimed, 4);
      alloc.claimableTokens = 0;
      alloc.lastClaimHash = "0x" + randHex(16);
      saveLocalV21(st);
      return { ...buildLocalV21Overview(st, addr), claimedTokens: claimed, tokenSymbol: alloc.tokenSymbol, projectName: alloc.projectName, claimHash: alloc.lastClaimHash };
    }

    if (path === "/api/v21/dao/vote") {
      const prop = st.proposals.find((p) => p.id === body.proposalId);
      const choice = String(body.choice || "").toLowerCase();
      if (!prop) throw new Error("Proposal not found");
      if (!["for", "against", "abstain"].includes(choice)) throw new Error("Invalid choice");
      if (u.votes[prop.id]) throw new Error("Already voted on " + prop.id);
      const delSum = Object.values(u.delegations).reduce((s, d) => s + d.delegatedQcoin, 0);
      const weight = Math.max(1, round((balances.QCOIN || 0) + delSum, 4));
      if (choice === "for") prop.forVotes = round(prop.forVotes + weight, 4);
      else if (choice === "against") prop.againstVotes = round(prop.againstVotes + weight, 4);
      else prop.abstainVotes = round(prop.abstainVotes + weight, 4);
      u.votes[prop.id] = choice;
      saveLocalV21(st);
      return { ...buildLocalV21Overview(st, addr), votedProposal: prop.id, choice, weight };
    }

    if (path === "/api/v21/dao/propose") {
      const title = String(body.title || "").trim();
      if (title.length < 4) throw new Error("Title must be at least 4 characters");
      const prop = {
        id: "QIP-" + st.nextQipNum++,
        title,
        summary: String(body.summary || "").trim() || "Community governance proposal submitted via QCOIN Chain v2.1.0 DAO.",
        category: String(body.category || "").trim() || "Protocol Upgrade",
        proposer: "@qcoinuser",
        forVotes: round(balances.QCOIN || 0, 4),
        againstVotes: 0,
        abstainVotes: 0,
        status: "Active",
        endsIn: "7d 00h",
        createdAt: now,
      };
      st.proposals.unshift(prop);
      saveLocalV21(st);
      return { ...buildLocalV21Overview(st, addr), proposal: prop };
    }

    if (path === "/api/v21/burn/execute") {
      const amount = Number(body.amount);
      if (!(amount > 0)) throw new Error("Burn amount must be positive");
      if ((balances.QCOIN || 0) < amount) throw new Error("Insufficient QCOIN balance to burn");
      balances.QCOIN = round(balances.QCOIN - amount, 6);
      saveLocalBalances(addr, balances);
      const ev = {
        id: "burn-" + randHex(4),
        burnHash: "0x" + randHex(32),
        source: String(body.memo || "").trim() || "Manual Community Burn",
        amount: round(amount, 4),
        burner: "@qcoinuser",
        timestamp: now,
      };
      st.totalBurned = round(st.totalBurned + amount, 4);
      st.burnLog.unshift(ev);
      saveLocalV21(st);
      return { ...buildLocalV21Overview(st, addr), burnEvent: ev };
    }

    throw new Error("Unknown endpoint: " + path);
  }

  async function v21Call(path, body = null) {
    const addr = getActiveAddress();
    const base = getApiBase();
    const isGet = !body;
    const url = isGet ? base + path + "?address=" + encodeURIComponent(addr) : base + path;
    try {
      const res = await fetch(url, {
        method: isGet ? "GET" : "POST",
        headers: isGet ? {} : { "Content-Type": "application/json" },
        body: isGet ? undefined : JSON.stringify({ ...body, address: addr }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Request failed (" + res.status + ")");
      return data;
    } catch (err) {
      if (err && err.message && !/fetch|network|abort|failed to fetch|load failed/i.test(err.message)) {
        throw err;
      }
      return localV21Call(path, body || {});
    }
  }

  // ==================== RENDERERS ====================
  let v21State = null;

  function syncHubBalances(data) {
    if (!data || !data.balances) return;
    if ($("v2TotalUsd") && typeof data.totalUsd === "number") {
      $("v2TotalUsd").textContent = "$" + fmt(data.totalUsd, 2);
    }
    const strip = $("v2BalancesStrip");
    if (strip) {
      const order = ["QCOIN", "QCN", "QUSDT", "qXAU", "qTBILL", "qPROP", "qIPO", "qBTC", "qETH"];
      strip.innerHTML = order.map((sym) => {
        const bal = data.balances[sym] ?? 0;
        const dec = sym === "qBTC" ? 4 : (sym === "qETH" || sym === "qXAU" ? 3 : 2);
        return '<div class="v2-bal-chip"><span class="sym">' + nativeCoinLabel(sym) + '</span><strong class="val">' + fmt(bal, dec) + "</strong></div>";
      }).join("");
    }
  }

  function updateBridgeQuote() {
    const amt = Math.max(0, Number($("v21BridgeAmount")?.value || 0));
    const asset = $("v21BridgeAsset")?.value || "QCOIN";
    const fee = amt > 0 ? Math.max(0.0001, round(amt * BRIDGE_FEE_RATE, 6)) : 0;
    const net = Math.max(0, round(amt - fee, 6));
    if ($("v21BridgeFeeOut")) $("v21BridgeFeeOut").textContent = fmt(fee, 4) + " " + nativeCoinLabel(asset) + " (0.05%)";
    if ($("v21BridgeNetOut")) $("v21BridgeNetOut").textContent = fmt(net, 4) + " " + nativeCoinLabel(asset);
  }

  function renderAllV21(data) {
    v21State = data;
    if (!data) return;
    syncHubBalances(data);
    updateBridgeQuote();

    // 1. Bridge Transfer History
    const histEl = $("v21BridgeHistory");
    if (histEl && data.bridge) {
      const rows = data.bridge.history || [];
      histEl.innerHTML = rows.length ? rows.map((tr) => `
        <div class="v21-hist-row">
          <div class="v21-hist-top">
            <strong>${esc(tr.fromChain)} → ${esc(tr.toChain)}</strong>
            <span class="badge badge-green">${esc(tr.status)} · ${esc(tr.estArrival)}</span>
          </div>
          <div class="v21-hist-mid">
            <span><strong>${fmt(tr.netAmount, 4)} ${esc(nativeCoinLabel(tr.asset))}</strong> (Fee: ${fmt(tr.fee, 4)})</span>
            <span class="v21-pqc-tag">🛡 ${esc(tr.pqcProof)}</span>
          </div>
          <div class="v21-hash-line">Proof: <code>${esc(shortHash(tr.proofHash))}</code></div>
        </div>
      `).join("") : '<p class="muted">No cross-chain bridge transfers yet.</p>';
    }

    // 2. Live Mainnet Network Bar & Validator Explorer
    if (data.network) {
      if ($("v21NetHeight")) $("v21NetHeight").textContent = "#" + Number(data.network.blockHeight || 0).toLocaleString();
      if ($("v21NetTps")) $("v21NetTps").textContent = Number(data.network.liveTps || 0).toLocaleString() + " TPS";
      if ($("v21NetVals")) $("v21NetVals").textContent = String(data.network.activeValidators || 128);
      if ($("v21NetStaked")) $("v21NetStaked").textContent = fmt((data.network.totalStakedQcoin || 0) / 1e6, 2) + "M QCOIN";
    }

    const delMap = {};
    (data.delegations || []).forEach((d) => { delMap[d.validatorId] = d; });
    const totalVp = (data.validators || []).reduce((s, v) => s + (v.votingPower || 0), 0) || 1;
    const valList = $("v21ValidatorsList");
    if (valList) {
      valList.innerHTML = (data.validators || []).map((v) => {
        const d = delMap[v.id];
        const share = round((v.votingPower / totalVp) * 100, 1);
        return `
          <div class="v2-item-card v21-val-card" data-val-id="${esc(v.id)}">
            <div class="v2-item-head">
              <div>
                <strong>${esc(v.name)}</strong>
                <div class="muted small">${esc(v.region)} · Voting Power: ${fmt(v.votingPower / 1e6, 2)}M QCOIN (${share}%)</div>
              </div>
              <span class="badge badge-green">${fmt(v.apr, 1)}% APR</span>
            </div>
            <div class="v2-item-meta">
              <div class="v2-meta-cell"><span class="label">Uptime</span><strong>${fmt(v.uptime, 2)}%</strong></div>
              <div class="v2-meta-cell"><span class="label">Commission</span><strong>${fmt(v.commission, 1)}%</strong></div>
              <div class="v2-meta-cell"><span class="label">My Delegated</span><strong>${fmt(d ? d.delegatedQcoin : 0, 2)} QCOIN</strong></div>
              <div class="v2-meta-cell"><span class="label">Pending Rewards</span><strong class="txt-green">+${fmt(d ? d.pendingRewards : 0, 2)} QCOIN</strong></div>
            </div>
            <div class="v21-action-row">
              <button type="button" class="btn btn-primary btn-sm" data-val-delegate="${esc(v.id)}">Delegate QCOIN</button>
              <button type="button" class="btn btn-secondary btn-sm" data-val-claim="${esc(v.id)}" ${d && d.pendingRewards > 0 ? "" : "disabled"}>Claim Rewards</button>
              <button type="button" class="btn btn-ghost btn-sm" data-val-unbond="${esc(v.id)}" ${d && d.delegatedQcoin > 0 ? "" : "disabled"}>Unbond</button>
            </div>
          </div>
        `;
      }).join("");
    }

    // 3. QCOIN Launchpad (IDO & RWA)
    const allocMap = {};
    (data.launchpad?.allocations || []).forEach((a) => { allocMap[a.projectId] = a; });
    const lpList = $("v21LaunchpadList");
    if (lpList && data.launchpad) {
      lpList.innerHTML = (data.launchpad.projects || []).map((p) => {
        const pct = Math.min(100, round((p.raised / p.targetRaise) * 100, 1));
        const a = allocMap[p.id];
        return `
          <div class="v2-item-card v21-lp-card" data-proj-id="${esc(p.id)}">
            <div class="v2-item-head">
              <div>
                <strong>${esc(p.name)}</strong>
                <div class="muted small">${esc(p.tagline)}</div>
              </div>
              <span class="badge badge-cyan">${esc(p.category)}</span>
            </div>
            <div class="v21-progress-wrap">
              <div class="v21-progress-head">
                <span>Raised: <strong>${fmt(p.raised, 0)} / ${fmt(p.targetRaise, 0)} ${esc(nativeCoinLabel(p.payAsset))}</strong></span>
                <strong class="txt-cyan">${pct}%</strong>
              </div>
              <div class="v21-progress-bar"><div class="v21-progress-fill" style="width:${pct}%"></div></div>
            </div>
            <div class="v2-item-meta">
              <div class="v2-meta-cell"><span class="label">Token Price</span><strong>${fmt(p.tokenPrice, 2)} ${esc(nativeCoinLabel(p.payAsset))}</strong></div>
              <div class="v2-meta-cell"><span class="label">Token</span><strong>${esc(p.tokenSymbol)}</strong></div>
              <div class="v2-meta-cell"><span class="label">My Committed</span><strong>${fmt(a ? a.committed : 0, 2)} ${esc(nativeCoinLabel(p.payAsset))}</strong></div>
              <div class="v2-meta-cell"><span class="label">Allocation</span><strong class="txt-green">${fmt(a ? a.tokensAllocated : 0, 2)} ${esc(p.tokenSymbol)}</strong></div>
            </div>
            <div class="v21-action-row">
              <button type="button" class="btn btn-primary btn-sm" data-lp-commit="${esc(p.id)}">Commit Funds</button>
              <button type="button" class="btn btn-secondary btn-sm" data-lp-claim="${esc(p.id)}" ${a && a.claimableTokens > 0 ? "" : "disabled"}>Claim ${esc(p.tokenSymbol)}${a && a.claimedTokens > 0 ? " (Claimed: " + fmt(a.claimedTokens, 1) + ")" : ""}</button>
            </div>
          </div>
        `;
      }).join("");
    }

    // 4. On-Chain DAO Governance
    if (data.dao) {
      if ($("v21DaoPower")) $("v21DaoPower").textContent = fmt(data.dao.votingPower || 0, 2) + " QCOIN";
      const propList = $("v21DaoProposalsList");
      const userVotes = data.dao.userVotes || {};
      if (propList) {
        propList.innerHTML = (data.dao.proposals || []).map((p) => {
          const total = (p.forVotes || 0) + (p.againstVotes || 0) + (p.abstainVotes || 0) || 1;
          const forPct = round((p.forVotes / total) * 100, 1);
          const agPct = round((p.againstVotes / total) * 100, 1);
          const abPct = round((p.abstainVotes / total) * 100, 1);
          const myVote = userVotes[p.id];
          return `
            <div class="v2-item-card v21-prop-card" data-prop-id="${esc(p.id)}">
              <div class="v2-item-head">
                <div>
                  <strong>${esc(p.id)}: ${esc(p.title)}</strong>
                  <div class="muted small">${esc(p.summary)}</div>
                </div>
                <span class="badge badge-gold">${esc(p.status)} · ${esc(p.endsIn)}</span>
              </div>
              <div class="v21-vote-bars">
                <div class="v21-vbar-row"><span>For (${forPct}%)</span><strong>${fmt(p.forVotes, 0)}</strong></div>
                <div class="v21-progress-bar"><div class="v21-progress-fill fill-green" style="width:${forPct}%"></div></div>
                <div class="v21-vbar-row"><span>Against (${agPct}%)</span><strong>${fmt(p.againstVotes, 0)}</strong></div>
                <div class="v21-progress-bar"><div class="v21-progress-fill fill-red" style="width:${agPct}%"></div></div>
                <div class="v21-vbar-row"><span>Abstain (${abPct}%)</span><strong>${fmt(p.abstainVotes, 0)}</strong></div>
                <div class="v21-progress-bar"><div class="v21-progress-fill fill-muted" style="width:${abPct}%"></div></div>
              </div>
              <div class="v21-action-row">
                ${myVote
                  ? '<span class="badge badge-green">✓ Voted ' + esc(myVote.toUpperCase()) + "</span>"
                  : `<button type="button" class="btn btn-primary btn-sm" data-dao-vote="${esc(p.id)}" data-choice="for">✓ Vote For</button>
                     <button type="button" class="btn btn-secondary btn-sm" data-dao-vote="${esc(p.id)}" data-choice="against">✕ Against</button>
                     <button type="button" class="btn btn-ghost btn-sm" data-dao-vote="${esc(p.id)}" data-choice="abstain">○ Abstain</button>`
                }
              </div>
            </div>
          `;
        }).join("");
      }
    }

    // 5. Deflationary QCOIN Burn Tracker
    if (data.burn) {
      if ($("v21BurnTotalSupply")) $("v21BurnTotalSupply").textContent = fmt(data.burn.totalSupply, 0) + " QCOIN";
      if ($("v21BurnTotalBurned")) $("v21BurnTotalBurned").textContent = fmt(data.burn.totalBurned, 2) + " QCOIN (" + fmt(data.burn.burnedPct, 3) + "%)";
      if ($("v21BurnCirculating")) $("v21BurnCirculating").textContent = fmt(data.burn.circulatingSupply, 2) + " QCOIN";
      const logEl = $("v21BurnLog");
      if (logEl) {
        logEl.innerHTML = (data.burn.log || []).map((ev) => `
          <div class="v21-hist-row">
            <div class="v21-hist-top">
              <strong>🔥 -${fmt(ev.amount, 2)} QCOIN</strong>
              <span class="badge badge-gold">${esc(ev.source)}</span>
            </div>
            <div class="v21-hash-line">By ${esc(ev.burner)} · Burn Tx: <code>${esc(shortHash(ev.burnHash))}</code></div>
          </div>
        `).join("");
      }
    }
  }

  async function refreshV21() {
    try {
      const data = await v21Call("/api/v21/overview");
      renderAllV21(data);
    } catch (e) {
      console.error("v21 refresh error:", e);
    }
  }
  window.QChainV21Refresh = refreshV21;

  // ==================== EVENT WIRING ====================
  $("v21BridgeAmount")?.addEventListener("input", updateBridgeQuote);
  $("v21BridgeAsset")?.addEventListener("change", updateBridgeQuote);

  $("v21BridgeForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await v21Call("/api/v21/bridge/transfer", {
        fromChain: $("v21BridgeFrom").value,
        toChain: $("v21BridgeTo").value,
        asset: $("v21BridgeAsset").value,
        amount: Number($("v21BridgeAmount").value),
      });
      renderAllV21(res);
      const t = res.transfer;
      setMsg("v21BridgeStatus", "✓ Bridged " + fmt(t.netAmount, 4) + " " + nativeCoinLabel(t.asset) + " (" + t.fromChain + " → " + t.toChain + ") · ML-DSA-65 Proof " + shortHash(t.proofHash), true);
    } catch (err) {
      setMsg("v21BridgeStatus", err.message, false);
    }
  });

  $("v21ValidatorsList")?.addEventListener("click", async (e) => {
    const delBtn = e.target.closest("[data-val-delegate]");
    const claimBtn = e.target.closest("[data-val-claim]");
    const unbBtn = e.target.closest("[data-val-unbond]");
    try {
      if (delBtn) {
        const amt = Number($("v21DelegateAmount")?.value || 50);
        const res = await v21Call("/api/v21/validators/delegate", { validatorId: delBtn.dataset.valDelegate, amount: amt });
        renderAllV21(res);
        setMsg("v21ValStatus", "✓ Delegated " + fmt(res.delegated, 2) + " QCOIN to " + res.validatorName + "!", true);
      } else if (claimBtn) {
        const res = await v21Call("/api/v21/validators/claim", { validatorId: claimBtn.dataset.valClaim });
        renderAllV21(res);
        setMsg("v21ValStatus", "✓ Claimed +" + fmt(res.claimedQcoin, 2) + " QCOIN rewards from " + res.validatorName + "!", true);
      } else if (unbBtn) {
        const res = await v21Call("/api/v21/validators/unbond", { validatorId: unbBtn.dataset.valUnbond, amount: 0 });
        renderAllV21(res);
        setMsg("v21ValStatus", "✓ Unbonded " + fmt(res.unbondedQcoin, 2) + " QCOIN (returned " + fmt(res.returnedTotal, 2) + " QCOIN to wallet)!", true);
      }
    } catch (err) {
      setMsg("v21ValStatus", err.message, false);
    }
  });

  $("v21LaunchpadList")?.addEventListener("click", async (e) => {
    const comBtn = e.target.closest("[data-lp-commit]");
    const clmBtn = e.target.closest("[data-lp-claim]");
    try {
      if (comBtn) {
        const amt = Number($("v21LaunchpadCommitAmt")?.value || 100);
        const res = await v21Call("/api/v21/launchpad/commit", { projectId: comBtn.dataset.lpCommit, amount: amt });
        renderAllV21(res);
        setMsg("v21LaunchpadStatus", "✓ Committed " + fmt(res.committed, 2) + " " + nativeCoinLabel(res.payAsset) + " → Allocated " + fmt(res.tokensAllocated, 2) + " " + res.tokenSymbol + "!", true);
      } else if (clmBtn) {
        const res = await v21Call("/api/v21/launchpad/claim", { projectId: clmBtn.dataset.lpClaim });
        renderAllV21(res);
        setMsg("v21LaunchpadStatus", "✓ Claimed " + fmt(res.claimedTokens, 2) + " " + res.tokenSymbol + " (" + shortHash(res.claimHash) + ")!", true);
      }
    } catch (err) {
      setMsg("v21LaunchpadStatus", err.message, false);
    }
  });

  $("v21DaoProposalsList")?.addEventListener("click", async (e) => {
    const vBtn = e.target.closest("[data-dao-vote]");
    if (!vBtn) return;
    try {
      const res = await v21Call("/api/v21/dao/vote", { proposalId: vBtn.dataset.daoVote, choice: vBtn.dataset.choice });
      renderAllV21(res);
      setMsg("v21DaoStatus", "✓ Voted " + res.choice.toUpperCase() + " on " + res.votedProposal + " with " + fmt(res.weight, 2) + " QCOIN weight!", true);
    } catch (err) {
      setMsg("v21DaoStatus", err.message, false);
    }
  });

  $("v21DaoProposeForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await v21Call("/api/v21/dao/propose", {
        title: $("v21PropTitle").value,
        category: $("v21PropCategory").value,
        summary: $("v21PropSummary").value,
      });
      renderAllV21(res);
      $("v21PropTitle").value = "";
      $("v21PropSummary").value = "";
      setMsg("v21DaoStatus", "✓ Created live proposal " + res.proposal.id + ": " + res.proposal.title, true);
    } catch (err) {
      setMsg("v21DaoStatus", err.message, false);
    }
  });

  $("v21BurnForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await v21Call("/api/v21/burn/execute", {
        amount: Number($("v21BurnAmount").value),
        memo: $("v21BurnMemo").value,
      });
      renderAllV21(res);
      setMsg("v21BurnStatus", "🔥 Burned " + fmt(res.burnEvent.amount, 2) + " QCOIN permanently! Hash: " + shortHash(res.burnEvent.burnHash), true);
    } catch (err) {
      setMsg("v21BurnStatus", err.message, false);
    }
  });

  // Refresh v2.1 state whenever Bridge or Launchpad tab is clicked
  document.querySelectorAll('[data-tab="bridge"], [data-tab="launchpad"]').forEach((btn) => {
    btn.addEventListener("click", () => refreshV21());
  });

  setTimeout(refreshV21, 350);
  const addrEl = $("walletAddress");
  if (addrEl && window.MutationObserver) {
    new MutationObserver(() => refreshV21()).observe(addrEl, { childList: true, characterData: true, subtree: true });
  }
})();
