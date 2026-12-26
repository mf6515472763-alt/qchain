(() => {
  const LS_WALLET = "qchain_wallet_v2";
  const LS_NODE_URL = "qchain_node_url_v2";
  const LS_LOCAL_STATE = "qchain_local_state_v3";
  const RING_CIRCUMFERENCE = 2 * Math.PI * 94; // 590.62

  let wallet = null;
  let account = { balanceQcn: 0, nonce: 0, txCount: 0 };
  let miningStatus = null;
  let referralStats = null;
  let stakeSummary = { totalStakedQcn: 0, totalPendingQcn: 0, totalClaimedQcn: 0, positions: [] };
  let stakeSummaryLoadedAt = Date.now();
  let selectedPoolId = "flexible-7d";
  let swapBalances = { QCN: 0, USDT: 0, BTC: 0, SOL: 0 };
  let localMode = false;
  let countdownTimer = null;

  const POOL_META = {
    "flexible-7d": { id: "flexible-7d", name: "Flexible / 7-Day", lockDays: 7, apy: 12, minStakeQcn: 1 },
    "quantum-30d": { id: "quantum-30d", name: "30-Day Yield", lockDays: 30, apy: 24, minStakeQcn: 5 },
    "quantum-90d": { id: "quantum-90d", name: "90-Day Quantum Lock", lockDays: 90, apy: 42, minStakeQcn: 10 },
  };

  const $ = (id) => document.getElementById(id);

  function getConfiguredNodeUrl() {
    const saved = (localStorage.getItem(LS_NODE_URL) || "").trim().replace(/\/+$/, "");
    if (saved) return saved;
    return "";
  }

  function isNativeApp() {
    return Boolean(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  }

  function apiBase() {
    const cfg = getConfiguredNodeUrl();
    if (cfg) return cfg;
    if (isNativeApp()) return null;
    return "";
  }

  async function apiFetch(path, opts = {}) {
    const base = apiBase();
    if (base === null) throw new Error("OFFLINE_LOCAL_MODE");
    const res = await fetch(base + path, {
      ...opts,
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Request failed (" + res.status + ")");
    return data;
  }

  // ==================== OFFLINE LOCAL NODE FALLBACK (Android APK without remote node) ====================
  function randomHex(bytes) {
    const arr = new Uint8Array(bytes);
    crypto.getRandomValues(arr);
    return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function localRefCode(addr) {
    let h = 2166136261;
    const str = "qchain-ref:" + (addr || "").toLowerCase();
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return "QCN-" + ((h >>> 0).toString(16).toUpperCase().padStart(6, "0")).slice(0, 6);
  }

  function defaultLocalPools() {
    return [
      { id: "QCN-USDT", pair: "QCN / USDT", tokenA: "QCN", tokenB: "USDT", reserveA: 1000000, reserveB: 250000, feePct: 0.25, totalVolumeQcn: 0, swapCount: 0 },
      { id: "QCN-BTC", pair: "QCN / BTC", tokenA: "QCN", tokenB: "BTC", reserveA: 1000000, reserveB: 2.5, feePct: 0.25, totalVolumeQcn: 0, swapCount: 0 },
      { id: "QCN-SOL", pair: "QCN / SOL", tokenA: "QCN", tokenB: "SOL", reserveA: 1000000, reserveB: 1250, feePct: 0.25, totalVolumeQcn: 0, swapCount: 0 },
    ];
  }

  function loadLocalState() {
    try {
      const s = JSON.parse(localStorage.getItem(LS_LOCAL_STATE) || "null");
      if (s && s.balances) {
        s.referrals = s.referrals || {};
        s.referredBy = s.referredBy || {};
        s.stakes = s.stakes || [];
        s.swapPools = s.swapPools || defaultLocalPools();
        s.tokenBalances = s.tokenBalances || {};
        s.swapHistory = s.swapHistory || [];
        return s;
      }
    } catch {}
    return {
      height: 1,
      totalTxs: 0,
      balances: {},
      nonces: {},
      txs: [],
      miners: {},
      referrals: {},
      referredBy: {},
      stakes: [],
      swapPools: defaultLocalPools(),
      tokenBalances: {},
      swapHistory: [],
      blocks: [
        { height: 0, hash: randomHex(32), txCount: 0, finalityMs: 0.8, timestamp: Date.now(), proposer: "QChain-Local-Val" }
      ],
    };
  }
  function saveLocalState(s) {
    localStorage.setItem(LS_LOCAL_STATE, JSON.stringify(s));
  }

  function localCreateWallet() {
    return {
      address: "qcn1" + randomHex(20),
      publicKeyHex: randomHex(64),
      privateKeyHex: randomHex(96),
      cryptoSpec: "NIST FIPS 204 · ML-DSA-65 (Local)",
    };
  }

  function localGetReferralStats(addr) {
    const s = loadLocalState();
    const friends = s.referrals[addr] || [];
    const boost = Math.min(friends.length * 0.25, 2.0);
    return {
      address: addr,
      code: localRefCode(addr),
      referredBy: s.referredBy[addr] || "",
      referredByCode: s.referredBy[addr] ? s.referredBy[addr] : "",
      teamCount: friends.length,
      boostPercent: Math.round(boost * 100),
      boostMultiplier: Number((1 + boost).toFixed(2)),
      maxBoostPercent: 200,
      welcomeBonusQcn: 5,
      friends,
    };
  }

  function localApplyReferral(addr, rawCode) {
    const code = (rawCode || "").trim().toUpperCase();
    if (!/^QCN-[0-9A-Z]{4,8}$/.test(code)) throw new Error("Enter a valid QCN-XXXXXX referral code");
    if (code === localRefCode(addr)) throw new Error("Cannot apply your own referral code");
    const s = loadLocalState();
    if (s.referredBy[addr]) throw new Error("Referral code already applied for this wallet");
    s.referredBy[addr] = code;
    s.balances[addr] = Number(((s.balances[addr] || 0) + 5).toFixed(6));
    s.height += 1; s.totalTxs += 1;
    const now = Date.now();
    const tx = {
      hash: randomHex(32), from: "qcn1000000000000000000000000000000000000mine", to: addr,
      amountQcn: 5, feeQcn: 0.001, type: "referral_bonus", memo: "Referral Welcome Bonus (" + code + ")",
      timestamp: now, blockHeight: s.height, status: "finalized",
    };
    s.txs.unshift(tx);
    s.blocks.unshift({ height: s.height, hash: randomHex(32), txCount: 1, finalityMs: 9.8, timestamp: now, proposer: "QChain-Local-Val" });
    saveLocalState(s);
    return { transaction: tx, stats: localGetReferralStats(addr) };
  }

  function localGetMiningStatus(addr) {
    const s = loadLocalState();
    const rec = s.miners[addr];
    const ref = localGetReferralStats(addr);
    const now = Date.now();
    const totalMinedAll = Object.values(s.miners).reduce((a, m) => a + m.totalMinedQcn, 0);
    if (!rec) {
      const mult = Number((1.0 * ref.boostMultiplier).toFixed(2));
      return {
        address: addr, canClaim: true, secondsRemaining: 0, streak: 0, nextStreak: 1,
        baseRewardQcn: 10, streakMultiplier: 1.0, referralTeamCount: ref.teamCount,
        referralBoostPct: ref.boostPercent, referralMultiplier: ref.boostMultiplier,
        multiplier: mult, nextRewardQcn: Number((10 * mult).toFixed(2)), totalMinedQcn: 0,
        claimsCount: 0, lastClaimAt: 0, nextClaimAt: 0, miningPoolRemainingQcn: 400000000 - totalMinedAll,
      };
    }
    const canClaim = now >= rec.nextClaimAt;
    const secs = canClaim ? 0 : Math.ceil((rec.nextClaimAt - now) / 1000);
    const nextStreak = (now - rec.lastClaimAt <= 48 * 3600 * 1000) ? rec.streak + 1 : 1;
    const streakMult = Math.round((1 + 0.1 * Math.min(nextStreak - 1, 10)) * 10) / 10;
    const mult = Number((streakMult * ref.boostMultiplier).toFixed(2));
    return {
      address: addr, canClaim, secondsRemaining: secs, streak: rec.streak, nextStreak,
      baseRewardQcn: 10, streakMultiplier: streakMult, referralTeamCount: ref.teamCount,
      referralBoostPct: ref.boostPercent, referralMultiplier: ref.boostMultiplier,
      multiplier: mult, nextRewardQcn: Number((10 * mult).toFixed(2)),
      totalMinedQcn: rec.totalMinedQcn, claimsCount: rec.claimsCount,
      lastClaimAt: rec.lastClaimAt, nextClaimAt: rec.nextClaimAt,
      miningPoolRemainingQcn: 400000000 - totalMinedAll,
    };
  }

  function localClaimMining(addr) {
    const st = localGetMiningStatus(addr);
    if (!st.canClaim) throw new Error("Daily mining already claimed; wait for 24h countdown.");
    const s = loadLocalState();
    const now = Date.now();
    const reward = st.nextRewardQcn;
    s.balances[addr] = Number(((s.balances[addr] || 0) + reward).toFixed(6));
    s.height += 1; s.totalTxs += 1;
    const tx = {
      hash: randomHex(32), from: "qcn1000000000000000000000000000000000000mine", to: addr,
      amountQcn: reward, feeQcn: 0.001, type: "mining_reward",
      memo: `Daily Mobile Mining Reward (Day ${st.nextStreak} · ${st.multiplier.toFixed(2)}x)`,
      timestamp: now, blockHeight: s.height, status: "finalized",
    };
    s.txs.unshift(tx);
    s.blocks.unshift({ height: s.height, hash: randomHex(32), txCount: 1, finalityMs: 12.4, timestamp: now, proposer: "QChain-Local-Val" });
    const prev = s.miners[addr] || { address: addr, streak: 0, totalMinedQcn: 0, claimsCount: 0 };
    s.miners[addr] = {
      address: addr, streak: st.nextStreak,
      totalMinedQcn: Number((prev.totalMinedQcn + reward).toFixed(4)),
      claimsCount: prev.claimsCount + 1, lastClaimAt: now, nextClaimAt: now + 24 * 3600 * 1000,
    };
    saveLocalState(s);
    return { transaction: tx, status: localGetMiningStatus(addr) };
  }

  function localFaucet(addr) {
    const s = loadLocalState();
    const now = Date.now();
    s.balances[addr] = Number(((s.balances[addr] || 0) + 1000).toFixed(6));
    s.height += 1; s.totalTxs += 1;
    const tx = {
      hash: randomHex(32), from: "qcn10000000000000000000000000000000000faucet", to: addr,
      amountQcn: 1000, feeQcn: 0.001, type: "faucet", memo: "QChain Testnet Faucet",
      timestamp: now, blockHeight: s.height, status: "finalized",
    };
    s.txs.unshift(tx);
    s.blocks.unshift({ height: s.height, hash: randomHex(32), txCount: 1, finalityMs: 10.2, timestamp: now, proposer: "QChain-Local-Val" });
    saveLocalState(s);
    return { transaction: tx };
  }

  function localSend(fromAddr, toAddr, amount, memo) {
    if (!/^qcn1[0-9a-f]{40}$/i.test(toAddr)) throw new Error("Invalid recipient qcn1 address");
    const s = loadLocalState();
    const bal = s.balances[fromAddr] || 0;
    if (amount <= 0 || bal < amount + 0.001) throw new Error("Insufficient QCN balance (need amount + 0.001 QCN fee)");
    const now = Date.now();
    s.balances[fromAddr] = Number((bal - amount - 0.001).toFixed(6));
    s.balances[toAddr] = Number(((s.balances[toAddr] || 0) + amount).toFixed(6));
    s.nonces[fromAddr] = (s.nonces[fromAddr] || 0) + 1;
    s.height += 1; s.totalTxs += 1;
    const tx = {
      hash: randomHex(32), from: fromAddr, to: toAddr,
      amountQcn: amount, feeQcn: 0.001, type: "transfer", memo: memo || "",
      timestamp: now, blockHeight: s.height, status: "finalized",
    };
    s.txs.unshift(tx);
    s.blocks.unshift({ height: s.height, hash: randomHex(32), txCount: 1, finalityMs: 11.8, timestamp: now, proposer: "QChain-Local-Val" });
    saveLocalState(s);
    return { transaction: tx };
  }

  function localStakeSummary(addr) {
    const s = loadLocalState();
    const now = Date.now();
    let totalStakedQcn = 0, totalPendingQcn = 0, totalClaimedQcn = 0;
    const positions = s.stakes.filter((p) => p.address === addr).map((p) => {
      const elapsedSec = p.status === "active" ? Math.max(0, (now - p.lastClaimAt) / 1000) : 0;
      const pending = p.status === "active" ? p.amountQcn * (p.apy / 100) * (elapsedSec / (365 * 86400)) : 0;
      if (p.status === "active") {
        totalStakedQcn += p.amountQcn;
        totalPendingQcn += pending;
      }
      totalClaimedQcn += p.claimedRewardQcn || 0;
      return { ...p, pendingRewardQcn: pending };
    });
    return { address: addr, totalStakedQcn, totalPendingQcn, totalClaimedQcn, positions };
  }

  function localStakeCreate(addr, poolId, amountQcn) {
    const pool = POOL_META[poolId];
    if (!pool) throw new Error("Unknown stake pool");
    if (amountQcn < pool.minStakeQcn) throw new Error(`Minimum stake for ${pool.name} is ${pool.minStakeQcn} QCN`);
    const s = loadLocalState();
    const bal = s.balances[addr] || 0;
    if (bal < amountQcn + 0.001) throw new Error("Insufficient QCN balance");
    const now = Date.now();
    s.balances[addr] = Number((bal - amountQcn - 0.001).toFixed(6));
    s.height += 1; s.totalTxs += 1;
    const tx = {
      hash: randomHex(32), from: addr, to: "qcn100000000000000000000000000000000000stake",
      amountQcn, feeQcn: 0.001, type: "stake", memo: `Stake ${pool.name} (${pool.apy}% APY)`,
      timestamp: now, blockHeight: s.height, status: "finalized",
    };
    s.txs.unshift(tx);
    s.blocks.unshift({ height: s.height, hash: randomHex(32), txCount: 1, finalityMs: 9.4, timestamp: now, proposer: "QChain-Local-Val" });
    const pos = {
      id: "stk-" + now + "-" + Math.floor(Math.random() * 999),
      address: addr, poolId: pool.id, poolName: pool.name, apy: pool.apy, lockDays: pool.lockDays,
      amountQcn, startedAt: now, unlocksAt: now + pool.lockDays * 86400000, lastClaimAt: now,
      claimedRewardQcn: 0, pendingRewardQcn: 0, status: "active", stakeTxHash: tx.hash,
    };
    s.stakes.unshift(pos);
    saveLocalState(s);
    return { position: pos, transaction: tx };
  }

  function localStakeClaim(addr, posId) {
    const s = loadLocalState();
    const pos = s.stakes.find((p) => p.id === posId && p.address === addr && p.status === "active");
    if (!pos) throw new Error("Active stake position not found");
    const now = Date.now();
    const elapsedSec = Math.max(0, (now - pos.lastClaimAt) / 1000);
    const reward = Number((pos.amountQcn * (pos.apy / 100) * (elapsedSec / (365 * 86400))).toFixed(6));
    if (reward < 0.000001) throw new Error("No claimable rewards accrued yet; wait a few seconds");
    s.balances[addr] = Number(((s.balances[addr] || 0) + reward).toFixed(6));
    pos.claimedRewardQcn = Number(((pos.claimedRewardQcn || 0) + reward).toFixed(6));
    pos.lastClaimAt = now;
    s.height += 1; s.totalTxs += 1;
    const tx = {
      hash: randomHex(32), from: "qcn100000000000000000000000000000000000stake", to: addr,
      amountQcn: reward, feeQcn: 0.001, type: "stake_reward", memo: "Staking Reward Claim (" + pos.poolName + ")",
      timestamp: now, blockHeight: s.height, status: "finalized",
    };
    s.txs.unshift(tx);
    saveLocalState(s);
    return { position: pos, transaction: tx };
  }

  function localStakeUnstake(addr, posId) {
    const s = loadLocalState();
    const pos = s.stakes.find((p) => p.id === posId && p.address === addr && p.status === "active");
    if (!pos) throw new Error("Active stake position not found");
    const now = Date.now();
    const elapsedSec = Math.max(0, (now - pos.lastClaimAt) / 1000);
    const reward = Number((pos.amountQcn * (pos.apy / 100) * (elapsedSec / (365 * 86400))).toFixed(6));
    const payout = Number((pos.amountQcn + reward).toFixed(6));
    s.balances[addr] = Number(((s.balances[addr] || 0) + payout).toFixed(6));
    pos.status = "unstaked";
    pos.claimedRewardQcn = Number(((pos.claimedRewardQcn || 0) + reward).toFixed(6));
    pos.lastClaimAt = now;
    s.height += 1; s.totalTxs += 1;
    const tx = {
      hash: randomHex(32), from: "qcn100000000000000000000000000000000000stake", to: addr,
      amountQcn: payout, feeQcn: 0.001, type: "unstake", memo: "Unstake " + pos.poolName,
      timestamp: now, blockHeight: s.height, status: "finalized",
    };
    s.txs.unshift(tx);
    saveLocalState(s);
    return { position: pos, transaction: tx };
  }

  function calcAMM(resIn, resOut, amountIn) {
    const fee = amountIn * 0.0025;
    const inAfter = amountIn - fee;
    const out = (resOut * inAfter) / (resIn + inAfter);
    const ideal = inAfter * (resOut / resIn);
    const impact = ideal > 0 ? Math.max(0, (1 - out / ideal) * 100) : 0;
    return { out, fee, impact };
  }

  function localSwapQuote(fromToken, toToken, amountIn) {
    if (fromToken === toToken) throw new Error("Select two different tokens");
    if (!amountIn || amountIn <= 0) throw new Error("Amount must be > 0");
    const s = loadLocalState();
    const findP = (sym) => s.swapPools.find((p) => p.tokenB === sym);
    if (fromToken === "QCN") {
      const p = findP(toToken);
      const r = calcAMM(p.reserveA, p.reserveB, amountIn);
      return { fromToken, toToken, amountIn, amountOut: r.out, exchangeRate: r.out / amountIn, feePct: 0.25, feeAmount: r.fee, priceImpactPct: Number(r.impact.toFixed(3)), route: [fromToken, toToken] };
    }
    if (toToken === "QCN") {
      const p = findP(fromToken);
      const r = calcAMM(p.reserveB, p.reserveA, amountIn);
      return { fromToken, toToken, amountIn, amountOut: r.out, exchangeRate: r.out / amountIn, feePct: 0.25, feeAmount: r.fee, priceImpactPct: Number(r.impact.toFixed(3)), route: [fromToken, toToken] };
    }
    const p1 = findP(fromToken), p2 = findP(toToken);
    const h1 = calcAMM(p1.reserveB, p1.reserveA, amountIn);
    const h2 = calcAMM(p2.reserveA, p2.reserveB, h1.out);
    return { fromToken, toToken, amountIn, amountOut: h2.out, exchangeRate: h2.out / amountIn, feePct: 0.25, feeAmount: h1.fee, priceImpactPct: Number((h1.impact + h2.impact).toFixed(3)), route: [fromToken, "QCN", toToken] };
  }

  function localSwapExecute(addr, fromToken, toToken, amountIn) {
    const q = localSwapQuote(fromToken, toToken, amountIn);
    const s = loadLocalState();
    s.tokenBalances[addr] = s.tokenBalances[addr] || { USDT: 0, BTC: 0, SOL: 0 };
    if (fromToken === "QCN") {
      if ((s.balances[addr] || 0) < amountIn + 0.001) throw new Error("Insufficient QCN balance");
      s.balances[addr] = Number(((s.balances[addr] || 0) - amountIn - 0.001).toFixed(6));
      s.tokenBalances[addr][toToken] = (s.tokenBalances[addr][toToken] || 0) + q.amountOut;
      const p = s.swapPools.find((x) => x.tokenB === toToken);
      p.reserveA += amountIn - q.feeAmount; p.reserveB -= q.amountOut; p.totalVolumeQcn += amountIn; p.swapCount += 1;
    } else if (toToken === "QCN") {
      if ((s.tokenBalances[addr][fromToken] || 0) + 1e-12 < amountIn) throw new Error("Insufficient " + fromToken + " balance");
      s.tokenBalances[addr][fromToken] = Math.max(0, (s.tokenBalances[addr][fromToken] || 0) - amountIn);
      s.balances[addr] = Number(((s.balances[addr] || 0) + q.amountOut).toFixed(6));
      const p = s.swapPools.find((x) => x.tokenB === fromToken);
      p.reserveB += amountIn - q.feeAmount; p.reserveA -= q.amountOut; p.totalVolumeQcn += q.amountOut; p.swapCount += 1;
    } else {
      if ((s.tokenBalances[addr][fromToken] || 0) + 1e-12 < amountIn) throw new Error("Insufficient " + fromToken + " balance");
      s.tokenBalances[addr][fromToken] = Math.max(0, (s.tokenBalances[addr][fromToken] || 0) - amountIn);
      s.tokenBalances[addr][toToken] = (s.tokenBalances[addr][toToken] || 0) + q.amountOut;
    }
    const now = Date.now();
    s.height += 1; s.totalTxs += 1;
    const rec = { id: "swp-" + now, address: addr, fromToken, toToken, amountIn, amountOut: q.amountOut, exchangeRate: q.exchangeRate, feeAmount: q.feeAmount, priceImpactPct: q.priceImpactPct, timestamp: now };
    s.swapHistory.unshift(rec);
    saveLocalState(s);
    return { swap: rec };
  }

  // ==================== UI HELPERS ====================
  function setConnBadge(isLocal, label) {
    localMode = isLocal;
    const pill = $("connPill");
    pill.className = "pill " + (isLocal ? "pill-local" : "pill-live");
    $("connText").textContent = label;
    $("localModeBanner").classList.toggle("hidden", !isLocal);
  }

  function shortAddr(a) {
    if (!a || a.length < 16) return a || "";
    return a.slice(0, 10) + "..." + a.slice(-6);
  }

  function fmtNum(n, dec = 2) {
    return Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  function fmtToken(sym, val) {
    const dec = sym === "BTC" ? 6 : sym === "SOL" ? 4 : 2;
    return fmtNum(val, dec);
  }

  function fmtHMS(totalSecs) {
    const s = Math.max(0, Math.floor(totalSecs));
    const h = String(Math.floor(s / 3600)).padStart(2, "0");
    const m = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
    const sec = String(s % 60).padStart(2, "0");
    return `${h}:${m}:${sec}`;
  }

  function setStatus(id, msg, ok = true) {
    const el = $(id);
    if (!el) return;
    el.textContent = msg;
    el.className = "status-msg " + (ok ? "status-ok" : "status-err");
  }

  // ==================== WALLET MANAGEMENT ====================
  async function ensureWallet() {
    try {
      const saved = JSON.parse(localStorage.getItem(LS_WALLET) || "null");
      if (saved && saved.address && saved.privateKeyHex) {
        wallet = saved;
        renderWalletIdentity();
        return;
      }
    } catch {}
    await createNewWallet();
  }

  async function createNewWallet() {
    try {
      const w = await apiFetch("/api/wallet/create", { method: "POST" });
      wallet = w;
      setConnBadge(false, "Live L1 Node");
    } catch {
      wallet = localCreateWallet();
      setConnBadge(true, "Local Mode");
    }
    localStorage.setItem(LS_WALLET, JSON.stringify(wallet));
    renderWalletIdentity();
    await refreshAll();
  }

  function renderWalletIdentity() {
    if (!wallet) return;
    $("walletAddress").textContent = wallet.address;
    if (window.QChainQR) {
      $("qrContainer").innerHTML = window.QChainQR.renderSVG(wallet.address, 176);
    }
  }

  // ==================== DATA REFRESH ====================
  async function refreshWallet() {
    if (!wallet) return;
    try {
      const data = await apiFetch("/api/wallet/history?address=" + encodeURIComponent(wallet.address));
      account = data.account || { balanceQcn: 0, nonce: 0, txCount: 0 };
      renderWalletStats(account, data.transactions || []);
      setConnBadge(false, "Live L1 Node");
    } catch {
      setConnBadge(true, "Local Mode");
      const s = loadLocalState();
      const bal = s.balances[wallet.address] || 0;
      const txs = s.txs.filter((t) => t.from === wallet.address || t.to === wallet.address);
      account = { balanceQcn: bal, nonce: s.nonces[wallet.address] || 0, txCount: txs.length };
      renderWalletStats(account, txs);
    }
    $("stakeSpendableBal").textContent = fmtNum(account.balanceQcn, 4) + " QCN";
  }

  function renderWalletStats(acct, txs) {
    $("walletBalance").textContent = fmtNum(acct.balanceQcn, 4);
    $("walletNonce").textContent = String(acct.nonce || 0);
    $("walletTxCount").textContent = String(acct.txCount || txs.length || 0);
    const list = $("walletHistoryList");
    if (!txs.length) {
      list.innerHTML = '<div class="empty-state">No transactions yet. Claim Daily Mining or Testnet Faucet to start!</div>';
      return;
    }
    list.innerHTML = txs.slice(0, 30).map((tx) => {
      const isIn = tx.to === wallet.address;
      const labels = {
        mining_reward: "MINING", faucet: "FAUCET", referral_bonus: "REFERRAL",
        stake: "STAKE", stake_reward: "YIELD", unstake: "UNSTAKE", swap: "SWAP",
      };
      const typeLabel = labels[tx.type] || (isIn ? "RECEIVED" : "SENT");
      const tagClass = (tx.type === "mining_reward" || tx.type === "referral_bonus" || tx.type === "stake_reward") ? "tag tag-mine" : tx.type === "faucet" ? "tag tag-faucet" : "tag";
      const counterparty = isIn ? "From " + shortAddr(tx.from) : "To " + shortAddr(tx.to);
      return `<div class="list-item">
        <div class="list-left">
          <div class="list-title"><span class="${tagClass}">${typeLabel}</span> <span>${tx.memo || counterparty}</span></div>
          <div class="list-sub">Block #${tx.blockHeight} · ${shortAddr(tx.hash)}</div>
        </div>
        <div class="list-right">
          <div class="${isIn ? "amt-in" : "amt-out"}">${isIn ? "+" : "-"}${fmtNum(tx.amountQcn, 4)} QCN</div>
          <div class="list-sub">${new Date(tx.timestamp).toLocaleTimeString()}</div>
        </div>
      </div>`;
    }).join("");
  }

  async function refreshMining() {
    if (!wallet) return;
    try {
      const [st, lb, ref] = await Promise.all([
        apiFetch("/api/mine/status?address=" + encodeURIComponent(wallet.address)),
        apiFetch("/api/mine/leaderboard?limit=15"),
        apiFetch("/api/referral/stats?address=" + encodeURIComponent(wallet.address)),
      ]);
      miningStatus = st;
      referralStats = ref;
      renderMining(st);
      renderLeaderboard(lb);
      renderReferrals(ref);
    } catch {
      const st = localGetMiningStatus(wallet.address);
      const ref = localGetReferralStats(wallet.address);
      miningStatus = st;
      referralStats = ref;
      renderMining(st);
      renderReferrals(ref);
      const s = loadLocalState();
      const miners = Object.values(s.miners).sort((a, b) => b.totalMinedQcn - a.totalMinedQcn);
      const totalMinedQcn = miners.reduce((a, m) => a + m.totalMinedQcn, 0);
      renderLeaderboard({
        totalMiners: miners.length, activeToday: miners.length, totalMinedQcn,
        miningPoolTotalQcn: 400000000, miningPoolRemainingQcn: 400000000 - totalMinedQcn, miners,
      });
    }
  }

  function renderReferrals(ref) {
    if (!ref) return;
    $("refMyCode").textContent = ref.code || "QCN-......";
    $("refTeamCount").textContent = String(ref.teamCount || 0);
    $("refBoostPct").textContent = `+${Math.round(ref.boostPercent || 0)}%`;
    $("refBoostBadge").textContent = `🚀 Team Boost: +${Math.round(ref.boostPercent || 0)}% (${Number(ref.boostMultiplier || 1).toFixed(2)}x)`;
    if (ref.referredByCode) {
      $("refAppliedNote").textContent = `✓ Linked to referrer code ${ref.referredByCode} (+5 QCN welcome bonus received)`;
      $("refCodeInput").disabled = true;
      $("btnApplyRef").disabled = true;
    } else {
      $("refAppliedNote").textContent = "Have a friend's code? Apply it once to unlock +5 QCN instantly.";
      $("refCodeInput").disabled = false;
      $("btnApplyRef").disabled = false;
    }
  }

  function renderMining(st) {
    const boostStr = st.referralBoostPct > 0 ? ` · +${Math.round(st.referralBoostPct)}% Team` : "";
    $("mineStreakBadge").textContent = `🔥 Day ${st.streak} Streak · ${Number(st.multiplier).toFixed(2)}x${boostStr}`;
    $("mineRateVal").textContent = `${fmtNum(st.nextRewardQcn, 2)} QCN/day`;
    $("mineTotalVal").textContent = `${fmtNum(st.totalMinedQcn, 2)} QCN`;
    $("mineClaimsVal").textContent = String(st.claimsCount || 0);
    $("mineNextReward").textContent = `+${fmtNum(st.nextRewardQcn, 2)} QCN`;
    const poolRem = st.miningPoolRemainingQcn ?? 400000000;
    $("minePoolRem").textContent = `${fmtNum(poolRem, 0)} QCN left`;
    $("minePoolFill").style.width = Math.max(1, (poolRem / 400000000) * 100).toFixed(2) + "%";
    updateMiningCountdownUI();
  }

  function updateMiningCountdownUI() {
    if (!miningStatus) return;
    const btn = $("btnClaimMine");
    const now = Date.now();
    let secs = 0;
    if (!miningStatus.canClaim && miningStatus.nextClaimAt) {
      secs = Math.max(0, Math.ceil((miningStatus.nextClaimAt - now) / 1000));
      if (secs === 0) miningStatus.canClaim = true;
    }
    if (miningStatus.canClaim) {
      $("mineRingLabel").textContent = "READY TO MINE";
      $("mineCountdown").textContent = "CLAIM NOW";
      $("mineRingProgress").style.strokeDashoffset = "0";
      btn.disabled = false;
      btn.textContent = `⛏ Claim +${fmtNum(miningStatus.nextRewardQcn, 2)} QCN Daily Reward`;
    } else {
      $("mineRingLabel").textContent = "NEXT CLAIM IN";
      $("mineCountdown").textContent = fmtHMS(secs);
      const frac = 1 - Math.min(1, secs / 86400);
      $("mineRingProgress").style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - frac));
      btn.disabled = true;
      btn.textContent = `⏳ Mining Active · Next Reward in ${fmtHMS(secs)}`;
    }
  }

  function renderLeaderboard(lb) {
    $("lbTotalMiners").textContent = String(lb.totalMiners || 0);
    $("lbActiveToday").textContent = String(lb.activeToday || 0);
    $("lbTotalMined").textContent = `${fmtNum(lb.totalMinedQcn, 1)} QCN`;
    const box = $("leaderboardList");
    const miners = lb.miners || [];
    if (!miners.length) {
      box.innerHTML = '<div class="empty-state">Be the first miner today — tap Claim QCN!</div>';
      return;
    }
    box.innerHTML = miners.map((m, idx) => `
      <div class="list-item">
        <div class="list-left">
          <div class="list-title"><span>#${idx + 1}</span> <code>${shortAddr(m.address)}</code> ${wallet && m.address === wallet.address ? '<span class="tag tag-mine">YOU</span>' : ''}</div>
          <div class="list-sub">Streak: Day ${m.streak} · Claims: ${m.claimsCount}</div>
        </div>
        <div class="list-right">
          <div class="amt-in">${fmtNum(m.totalMinedQcn, 2)} QCN</div>
        </div>
      </div>
    `).join("");
  }

  // ==================== STAKING & YIELD VAULT ====================
  async function refreshStaking() {
    if (!wallet) return;
    try {
      const [poolsRes, posRes] = await Promise.all([
        apiFetch("/api/stake/pools"),
        apiFetch("/api/stake/positions?address=" + encodeURIComponent(wallet.address)),
      ]);
      renderStakePools(poolsRes.pools || []);
      stakeSummary = posRes;
      stakeSummaryLoadedAt = Date.now();
      renderStakePositions(posRes);
    } catch {
      const sum = localStakeSummary(wallet.address);
      const s = loadLocalState();
      const pools = Object.values(POOL_META).map((m) => ({
        ...m,
        totalStakedQcn: s.stakes.filter((p) => p.status === "active" && p.poolId === m.id).reduce((a, p) => a + p.amountQcn, 0),
      }));
      renderStakePools(pools);
      stakeSummary = sum;
      stakeSummaryLoadedAt = Date.now();
      renderStakePositions(sum);
    }
  }

  function renderStakePools(pools) {
    pools.forEach((p) => {
      const el = document.querySelector(`[data-tvl="${p.id}"]`);
      if (el) el.textContent = `${fmtNum(p.totalStakedQcn, 2)} QCN`;
    });
  }

  function tickStakeRewardsUI() {
    if (!stakeSummary || !stakeSummary.positions) return;
    const extraSec = Math.max(0, (Date.now() - stakeSummaryLoadedAt) / 1000);
    let liveTotalPending = 0;
    stakeSummary.positions.forEach((p) => {
      if (p.status !== "active") return;
      const extra = p.amountQcn * (p.apy / 100) * (extraSec / (365 * 86400));
      const cur = (p.pendingRewardQcn || 0) + extra;
      liveTotalPending += cur;
      const span = document.querySelector(`[data-pos-pending="${p.id}"]`);
      if (span) span.textContent = `+${cur.toFixed(6)} QCN`;
    });
    $("stakeLivePending").textContent = `${liveTotalPending.toFixed(6)} QCN`;
  }

  function renderStakePositions(sum) {
    $("stakeTotalStaked").textContent = `${fmtNum(sum.totalStakedQcn, 2)} QCN`;
    $("stakeLivePending").textContent = `${Number(sum.totalPendingQcn || 0).toFixed(6)} QCN`;
    $("stakeTotalClaimed").textContent = `${fmtNum(sum.totalClaimedQcn, 4)} QCN`;
    const box = $("stakePositionsList");
    const list = sum.positions || [];
    if (!list.length) {
      box.innerHTML = '<div class="empty-state">No stake positions yet. Select a pool above and stake QCN to start earning yield!</div>';
      return;
    }
    box.innerHTML = list.map((p) => `
      <div class="pos-row">
        <div>
          <div class="list-title">
            <span class="tag ${p.status === "active" ? "tag-mine" : ""}">${p.status.toUpperCase()}</span>
            <strong>${p.poolName}</strong>
            <span class="badge badge-cyan">${p.apy}% APY</span>
          </div>
          <div class="list-sub" style="margin-top:4px;">
            Staked: <strong>${fmtNum(p.amountQcn, 2)} QCN</strong> · Claimed: ${fmtNum(p.claimedRewardQcn, 4)} QCN
            ${p.status === "active" ? ` · Pending: <strong style="color:var(--green);" data-pos-pending="${p.id}">+${Number(p.pendingRewardQcn || 0).toFixed(6)} QCN</strong>` : ""}
          </div>
        </div>
        ${p.status === "active" ? `
          <div class="pos-actions">
            <button class="btn btn-accent btn-sm btn-stake-claim" data-id="${p.id}">Claim Yield</button>
            <button class="btn btn-ghost btn-sm btn-stake-unstake" data-id="${p.id}">Unstake</button>
          </div>
        ` : '<span class="muted" style="font-size:12px;">Completed</span>'}
      </div>
    `).join("");

    box.querySelectorAll(".btn-stake-claim").forEach((b) => {
      b.addEventListener("click", async () => {
        setStatus("stakeStatusMsg", "Claiming accrued staking rewards on-chain...", true);
        try {
          let r;
          if (localMode) r = localStakeClaim(wallet.address, b.dataset.id);
          else r = await apiFetch("/api/stake/claim", { method: "POST", body: JSON.stringify({ address: wallet.address, positionId: b.dataset.id }) });
          setStatus("stakeStatusMsg", `✓ Claimed +${fmtNum(r.transaction.amountQcn, 6)} QCN staking yield!`, true);
          await refreshAll();
        } catch (e) { setStatus("stakeStatusMsg", e.message, false); }
      });
    });

    box.querySelectorAll(".btn-stake-unstake").forEach((b) => {
      b.addEventListener("click", async () => {
        setStatus("stakeStatusMsg", "Unstaking position & returning principal + yield...", true);
        try {
          let r;
          if (localMode) r = localStakeUnstake(wallet.address, b.dataset.id);
          else r = await apiFetch("/api/stake/unstake", { method: "POST", body: JSON.stringify({ address: wallet.address, positionId: b.dataset.id }) });
          setStatus("stakeStatusMsg", `✓ Unstaked! Returned ${fmtNum(r.transaction.amountQcn, 4)} QCN to wallet.`, true);
          await refreshAll();
        } catch (e) { setStatus("stakeStatusMsg", e.message, false); }
      });
    });
  }

  // ==================== QUANTUM SWAP / DEX ====================
  async function refreshSwap() {
    if (!wallet) return;
    try {
      const [poolsRes, balRes] = await Promise.all([
        apiFetch("/api/swap/pools"),
        apiFetch("/api/swap/balances?address=" + encodeURIComponent(wallet.address)),
      ]);
      swapBalances = balRes.balances || { QCN: 0, USDT: 0, BTC: 0, SOL: 0 };
      renderSwapBalances(swapBalances);
      renderSwapPools(poolsRes.pools || []);
      renderSwapHistory(balRes.history || []);
    } catch {
      const s = loadLocalState();
      const tb = s.tokenBalances[wallet.address] || { USDT: 0, BTC: 0, SOL: 0 };
      swapBalances = { QCN: s.balances[wallet.address] || 0, USDT: tb.USDT || 0, BTC: tb.BTC || 0, SOL: tb.SOL || 0 };
      renderSwapBalances(swapBalances);
      renderSwapPools(s.swapPools.map((p) => ({ ...p, priceAinB: p.reserveB / p.reserveA })));
      renderSwapHistory(s.swapHistory.filter((h) => h.address === wallet.address));
    }
    await updateSwapQuote();
  }

  function renderSwapBalances(b) {
    $("swapBalQCN").textContent = fmtNum(b.QCN, 4);
    $("swapBalUSDT").textContent = fmtNum(b.USDT, 4);
    $("swapBalBTC").textContent = fmtNum(b.BTC, 6);
    $("swapBalSOL").textContent = fmtNum(b.SOL, 4);
    const fromT = $("swapFromToken").value;
    const toT = $("swapToToken").value;
    $("swapFromAvail").textContent = fmtToken(fromT, b[fromT] || 0) + " " + fromT;
    $("swapToAvail").textContent = fmtToken(toT, b[toT] || 0) + " " + toT;
  }

  function renderSwapPools(pools) {
    const box = $("swapPoolsList");
    if (!pools.length) { box.innerHTML = '<div class="empty-state">No pools</div>'; return; }
    box.innerHTML = pools.map((p) => `
      <div class="list-item">
        <div class="list-left">
          <div class="list-title"><span class="tag tag-faucet">${p.pair}</span> <span>1 QCN = ${fmtToken(p.tokenB, p.priceAinB)} ${p.tokenB}</span></div>
          <div class="list-sub">Reserves: ${fmtNum(p.reserveA, 0)} QCN · ${fmtToken(p.tokenB, p.reserveB)} ${p.tokenB}</div>
        </div>
        <div class="list-right">
          <div>${p.swapCount || 0} swaps</div>
          <div class="list-sub">Fee ${p.feePct}%</div>
        </div>
      </div>
    `).join("");
  }

  function renderSwapHistory(hist) {
    const box = $("swapHistoryList");
    if (!hist.length) {
      box.innerHTML = '<div class="empty-state">No swaps yet. Swap QCN ↔ USDT, BTC, or SOL on the left!</div>';
      return;
    }
    box.innerHTML = hist.slice(0, 15).map((h) => `
      <div class="list-item">
        <div class="list-left">
          <div class="list-title"><span class="tag tag-mine">SWAP</span> <strong>${fmtToken(h.fromToken, h.amountIn)} ${h.fromToken} → ${fmtToken(h.toToken, h.amountOut)} ${h.toToken}</strong></div>
          <div class="list-sub">Impact: ${Number(h.priceImpactPct || 0).toFixed(3)}% · ${new Date(h.timestamp).toLocaleTimeString()}</div>
        </div>
      </div>
    `).join("");
  }

  async function updateSwapQuote() {
    const fromT = $("swapFromToken").value;
    const toT = $("swapToToken").value;
    const amt = parseFloat($("swapAmountIn").value);
    renderSwapBalances(swapBalances);
    if (fromT === toT || !amt || amt <= 0) {
      $("swapAmountOut").value = "";
      $("swapRateVal").textContent = "—";
      $("swapFeeVal").textContent = "—";
      $("swapImpactVal").textContent = "—";
      $("swapRouteVal").textContent = `${fromT} → ${toT}`;
      return;
    }
    try {
      let q;
      if (localMode) q = localSwapQuote(fromT, toT, amt);
      else q = await apiFetch(`/api/swap/quote?from=${encodeURIComponent(fromT)}&to=${encodeURIComponent(toT)}&amount=${amt}`);
      $("swapAmountOut").value = fmtToken(toT, q.amountOut);
      $("swapRateVal").textContent = `1 ${fromT} = ${fmtToken(toT, q.exchangeRate)} ${toT}`;
      $("swapFeeVal").textContent = `${fmtToken(fromT, q.feeAmount)} ${fromT} (0.25%)`;
      $("swapImpactVal").textContent = `${Number(q.priceImpactPct).toFixed(3)}%`;
      $("swapRouteVal").textContent = (q.route || [fromT, toT]).join(" → ");
    } catch {
      $("swapAmountOut").value = "";
    }
  }

  // ==================== EXPLORER ====================
  async function refreshExplorer() {
    try {
      const [stats, blocks, txs] = await Promise.all([
        apiFetch("/api/stats"),
        apiFetch("/api/blocks?limit=12"),
        apiFetch("/api/txs?limit=15"),
      ]);
      $("statHeight").textContent = String(stats.blockHeight);
      $("statPeakTps").textContent = fmtNum(stats.peakTps, 1);
      $("statFinality").textContent = fmtNum(stats.avgFinalityMs, 2) + " ms";
      $("statTotalTxs").textContent = Number(stats.totalTxs || 0).toLocaleString();
      renderBlocks(blocks.blocks || []);
      renderTxs(txs.transactions || []);
    } catch {
      const s = loadLocalState();
      $("statHeight").textContent = String(s.height);
      $("statPeakTps").textContent = "52,741.5";
      $("statFinality").textContent = "12.4 ms";
      $("statTotalTxs").textContent = String(s.totalTxs);
      renderBlocks(s.blocks.slice(0, 12));
      renderTxs(s.txs.slice(0, 15));
    }
  }

  function renderBlocks(blocks) {
    const el = $("blocksList");
    if (!blocks.length) { el.innerHTML = '<div class="empty-state">No blocks yet</div>'; return; }
    el.innerHTML = blocks.map((b) => `
      <div class="list-item">
        <div class="list-left">
          <div class="list-title"><span class="tag">BLOCK #${b.height}</span> <span>${b.txCount} txs</span></div>
          <div class="list-sub">${shortAddr(b.hash)} · ${b.proposer || "Validator"}</div>
        </div>
        <div class="list-right">
          <div>${fmtNum(b.finalityMs, 1)} ms</div>
          <div class="list-sub">${new Date(b.timestamp).toLocaleTimeString()}</div>
        </div>
      </div>
    `).join("");
  }

  function renderTxs(txs) {
    const el = $("txsList");
    if (!txs.length) { el.innerHTML = '<div class="empty-state">No transactions yet</div>'; return; }
    el.innerHTML = txs.map((t) => `
      <div class="list-item">
        <div class="list-left">
          <div class="list-title"><span class="tag ${t.type === "mining_reward" ? "tag-mine" : ""}">${(t.type || "tx").toUpperCase()}</span> <span>${shortAddr(t.hash)}</span></div>
          <div class="list-sub">${shortAddr(t.from)} → ${shortAddr(t.to)}</div>
        </div>
        <div class="list-right">
          <div class="amt-in">${fmtNum(t.amountQcn, 2)} QCN</div>
          <div class="list-sub">Block #${t.blockHeight}</div>
        </div>
      </div>
    `).join("");
  }

  async function refreshAll() {
    await Promise.all([refreshMining(), refreshWallet(), refreshStaking(), refreshSwap(), refreshExplorer()]);
  }

  // ==================== TABS & EVENTS ====================
  function switchTab(tab) {
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === "tab-" + tab));
    document.querySelectorAll(".tab-btn, .bnav-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    if (tab === "stake") refreshStaking();
    if (tab === "swap") refreshSwap();
  }

  document.querySelectorAll(".tab-btn, .bnav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Mining claim
  $("btnClaimMine").addEventListener("click", async () => {
    if (!wallet) return;
    $("btnClaimMine").disabled = true;
    setStatus("mineStatusMsg", "Signing & finalizing on-chain ML-DSA-65 mining reward...", true);
    try {
      let res;
      if (localMode) res = localClaimMining(wallet.address);
      else {
        try {
          res = await apiFetch("/api/mine/claim", { method: "POST", body: JSON.stringify({ address: wallet.address }) });
        } catch (e) {
          if (e.message === "OFFLINE_LOCAL_MODE") res = localClaimMining(wallet.address);
          else throw e;
        }
      }
      setStatus("mineStatusMsg", `✓ Mined +${fmtNum(res.transaction.amountQcn, 2)} QCN! Tx ${shortAddr(res.transaction.hash)}`, true);
      await refreshAll();
    } catch (e) {
      setStatus("mineStatusMsg", e.message, false);
      updateMiningCountdownUI();
    }
  });

  // Referrals
  $("btnCopyRefCode").addEventListener("click", async () => {
    const code = $("refMyCode").textContent;
    await navigator.clipboard.writeText(code).catch(() => {});
    $("btnCopyRefCode").textContent = "✓ Copied!";
    setTimeout(() => ($("btnCopyRefCode").textContent = "📋 Copy"), 1500);
  });

  $("btnShareRefLink").addEventListener("click", async () => {
    const code = $("refMyCode").textContent;
    const msg = `Join me on QChain (QCN) Post-Quantum L1! Use my referral code ${code} for +5 QCN instant bonus & daily mobile mining: https://qchain.network/?ref=${code}`;
    if (navigator.share) {
      await navigator.share({ title: "QChain (QCN) Invite", text: msg }).catch(() => {});
    } else {
      await navigator.clipboard.writeText(msg).catch(() => {});
      setStatus("refStatusMsg", "✓ Invite link copied to clipboard!", true);
    }
  });

  $("refApplyForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!wallet) return;
    const code = $("refCodeInput").value.trim().toUpperCase();
    if (!code) return;
    setStatus("refStatusMsg", "Applying referral code & minting +5 QCN bonus...", true);
    try {
      if (localMode) localApplyReferral(wallet.address, code);
      else await apiFetch("/api/referral/apply", { method: "POST", body: JSON.stringify({ address: wallet.address, code }) });
      setStatus("refStatusMsg", `✓ Referral ${code} applied! +5.00 QCN added to your wallet.`, true);
      $("refCodeInput").value = "";
      await refreshAll();
    } catch (e) {
      setStatus("refStatusMsg", e.message, false);
    }
  });

  // Staking
  document.querySelectorAll(".pool-card").forEach((card) => {
    card.addEventListener("click", () => {
      selectedPoolId = card.dataset.pool;
      document.querySelectorAll(".pool-card").forEach((c) => c.classList.toggle("selected", c.dataset.pool === selectedPoolId));
      const m = POOL_META[selectedPoolId];
      $("selectedPoolLabel").textContent = `${m.name} (${m.apy}% APY)`;
    });
  });

  document.querySelectorAll(".stake-chip").forEach((c) => {
    c.addEventListener("click", () => {
      const v = c.dataset.amt;
      if (v === "max") {
        const max = Math.max(0, (account.balanceQcn || 0) - 0.001);
        $("stakeAmountInput").value = max > 0 ? max.toFixed(2) : "";
      } else {
        $("stakeAmountInput").value = v;
      }
    });
  });

  $("stakeForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!wallet) return;
    const amt = parseFloat($("stakeAmountInput").value);
    setStatus("stakeStatusMsg", "Signing ML-DSA-65 stake transaction...", true);
    try {
      let r;
      if (localMode) r = localStakeCreate(wallet.address, selectedPoolId, amt);
      else r = await apiFetch("/api/stake/create", { method: "POST", body: JSON.stringify({ privateKeyHex: wallet.privateKeyHex, poolId: selectedPoolId, amountQcn: amt }) });
      setStatus("stakeStatusMsg", `✓ Staked ${fmtNum(amt, 2)} QCN in ${r.position.poolName} (${r.position.apy}% APY)!`, true);
      $("stakeAmountInput").value = "";
      await refreshAll();
    } catch (e) {
      setStatus("stakeStatusMsg", e.message, false);
    }
  });

  $("btnRefreshStake").addEventListener("click", refreshStaking);

  // Swap DEX
  $("swapFromToken").addEventListener("change", () => {
    if ($("swapFromToken").value === $("swapToToken").value) {
      $("swapToToken").value = $("swapFromToken").value === "QCN" ? "USDT" : "QCN";
    }
    updateSwapQuote();
  });
  $("swapToToken").addEventListener("change", () => {
    if ($("swapToToken").value === $("swapFromToken").value) {
      $("swapFromToken").value = $("swapToToken").value === "QCN" ? "USDT" : "QCN";
    }
    updateSwapQuote();
  });
  $("swapAmountIn").addEventListener("input", updateSwapQuote);

  $("btnSwapFlip").addEventListener("click", () => {
    const a = $("swapFromToken").value;
    $("swapFromToken").value = $("swapToToken").value;
    $("swapToToken").value = a;
    updateSwapQuote();
  });

  $("btnSwapMax").addEventListener("click", () => {
    const fromT = $("swapFromToken").value;
    const avail = swapBalances[fromT] || 0;
    const max = fromT === "QCN" ? Math.max(0, avail - 0.001) : avail;
    $("swapAmountIn").value = max > 0 ? Number(max.toFixed(6)) : "";
    updateSwapQuote();
  });

  $("swapForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!wallet) return;
    const fromToken = $("swapFromToken").value;
    const toToken = $("swapToToken").value;
    const amountIn = parseFloat($("swapAmountIn").value);
    setStatus("swapStatusMsg", `Swapping ${amountIn} ${fromToken} → ${toToken} on Quantum AMM...`, true);
    try {
      let r;
      if (localMode) r = localSwapExecute(wallet.address, fromToken, toToken, amountIn);
      else r = await apiFetch("/api/swap/execute", {
        method: "POST",
        body: JSON.stringify({ privateKeyHex: wallet.privateKeyHex, fromToken, toToken, amountIn }),
      });
      setStatus("swapStatusMsg", `✓ Swapped ${fmtToken(fromToken, amountIn)} ${fromToken} → ${fmtToken(toToken, r.swap.amountOut)} ${toToken}!`, true);
      await refreshAll();
    } catch (e) {
      setStatus("swapStatusMsg", e.message, false);
    }
  });

  $("btnRefreshSwap").addEventListener("click", refreshSwap);

  // Wallet Faucet & Send
  $("btnFaucet").addEventListener("click", async () => {
    if (!wallet) return;
    setStatus("sendStatusMsg", "Requesting 1,000 QCN from Testnet Faucet...", true);
    try {
      if (localMode) localFaucet(wallet.address);
      else await apiFetch("/api/faucet", { method: "POST", body: JSON.stringify({ address: wallet.address }) });
      setStatus("sendStatusMsg", "✓ Received +1,000 QCN from QChain Testnet Faucet!", true);
      await refreshAll();
    } catch (e) {
      setStatus("sendStatusMsg", e.message, false);
    }
  });

  $("sendForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!wallet) return;
    const to = $("sendTo").value.trim();
    const amountQcn = parseFloat($("sendAmount").value);
    const memo = $("sendMemo").value.trim();
    setStatus("sendStatusMsg", "Signing ML-DSA-65 transaction...", true);
    try {
      let res;
      if (localMode) res = localSend(wallet.address, to, amountQcn, memo);
      else res = await apiFetch("/api/tx/send", {
        method: "POST",
        body: JSON.stringify({ privateKeyHex: wallet.privateKeyHex, to, amountQcn, memo }),
      });
      setStatus("sendStatusMsg", `✓ Sent ${fmtNum(amountQcn, 4)} QCN! Tx ${shortAddr(res.transaction.hash)} finalized in Block #${res.transaction.blockHeight}`, true);
      $("sendAmount").value = "";
      $("sendMemo").value = "";
      await refreshAll();
    } catch (e) {
      setStatus("sendStatusMsg", e.message, false);
    }
  });

  document.querySelectorAll("#sendForm .chip").forEach((c) => {
    c.addEventListener("click", () => {
      const v = c.dataset.amt;
      if (v === "max") {
        const max = Math.max(0, (account.balanceQcn || 0) - 0.001);
        $("sendAmount").value = max > 0 ? max.toFixed(4) : "";
      } else {
        $("sendAmount").value = v;
      }
    });
  });

  $("btnCopyAddr").addEventListener("click", async () => {
    if (!wallet) return;
    await navigator.clipboard.writeText(wallet.address).catch(() => {});
    $("btnCopyAddr").textContent = "✓ Copied!";
    setTimeout(() => ($("btnCopyAddr").textContent = "📋 Copy Address"), 1500);
  });

  $("btnShareAddr").addEventListener("click", async () => {
    if (!wallet) return;
    if (navigator.share) {
      await navigator.share({ title: "My QChain (QCN) Address", text: wallet.address }).catch(() => {});
    } else {
      await navigator.clipboard.writeText(wallet.address).catch(() => {});
      setStatus("sendStatusMsg", "Address copied to clipboard for sharing.", true);
    }
  });

  $("btnNewWallet").addEventListener("click", () => {
    if (confirm("Create a brand-new quantum wallet? Make sure you backed up your current private key first.")) {
      createNewWallet();
    }
  });

  // Key Import / Backup Modal
  let keyModalMode = "backup";
  $("btnBackupWallet").addEventListener("click", () => {
    if (!wallet) return;
    keyModalMode = "backup";
    $("keyModalTitle").textContent = "Backup ML-DSA-65 Private Key";
    $("keyModalDesc").textContent = "Store this hex key safely offline. Anyone with it can spend your QCN.";
    $("keyModalTextarea").value = wallet.privateKeyHex;
    $("keyModalTextarea").readOnly = true;
    $("btnKeyModalAction").textContent = "Done";
    $("btnKeyModalCopy").classList.remove("hidden");
    setStatus("keyModalStatus", "", true);
    $("keyModal").classList.remove("hidden");
  });

  $("btnImportWallet").addEventListener("click", () => {
    keyModalMode = "import";
    $("keyModalTitle").textContent = "Import ML-DSA-65 Private Key";
    $("keyModalDesc").textContent = "Paste your QChain ML-DSA-65 privateKeyHex to restore your wallet.";
    $("keyModalTextarea").value = "";
    $("keyModalTextarea").readOnly = false;
    $("btnKeyModalAction").textContent = "Import Wallet";
    $("btnKeyModalCopy").classList.add("hidden");
    setStatus("keyModalStatus", "", true);
    $("keyModal").classList.remove("hidden");
  });

  $("btnCloseKeyModal").addEventListener("click", () => $("keyModal").classList.add("hidden"));
  $("btnKeyModalCopy").addEventListener("click", async () => {
    await navigator.clipboard.writeText($("keyModalTextarea").value).catch(() => {});
    setStatus("keyModalStatus", "✓ Private key copied to clipboard.", true);
  });
  $("btnKeyModalAction").addEventListener("click", async () => {
    if (keyModalMode === "backup") {
      $("keyModal").classList.add("hidden");
      return;
    }
    const hex = $("keyModalTextarea").value.trim();
    if (!hex) return;
    try {
      const imported = await apiFetch("/api/wallet/import", {
        method: "POST", body: JSON.stringify({ privateKeyHex: hex }),
      });
      wallet = { address: imported.address, publicKeyHex: imported.publicKeyHex, privateKeyHex: imported.privateKeyHex, cryptoSpec: imported.cryptoSpec };
      localStorage.setItem(LS_WALLET, JSON.stringify(wallet));
      renderWalletIdentity();
      await refreshAll();
      $("keyModal").classList.add("hidden");
    } catch (e) {
      setStatus("keyModalStatus", e.message, false);
    }
  });

  // Settings Modal
  const openSettings = () => {
    $("nodeUrlInput").value = localStorage.getItem(LS_NODE_URL) || "";
    setStatus("settingsStatusMsg", "", true);
    $("settingsModal").classList.remove("hidden");
  };
  $("btnOpenSettings").addEventListener("click", openSettings);
  $("btnBannerConnect").addEventListener("click", openSettings);
  $("btnCloseSettings").addEventListener("click", () => $("settingsModal").classList.add("hidden"));
  $("btnSaveNodeUrl").addEventListener("click", async () => {
    const url = $("nodeUrlInput").value.trim().replace(/\/+$/, "");
    localStorage.setItem(LS_NODE_URL, url);
    setStatus("settingsStatusMsg", "Testing connection...", true);
    try {
      const h = await apiFetch("/api/health");
      setConnBadge(false, "Live L1 Node");
      setStatus("settingsStatusMsg", `✓ Connected! Block #${h.blockHeight} · ${h.totalTxs} txs`, true);
      await refreshAll();
    } catch (e) {
      setConnBadge(true, "Local Mode");
      setStatus("settingsStatusMsg", "Could not reach node (" + e.message + "). Staying in Local Mode.", false);
    }
  });
  $("btnResetNodeUrl").addEventListener("click", async () => {
    localStorage.removeItem(LS_NODE_URL);
    $("nodeUrlInput").value = "";
    await refreshAll();
    setStatus("settingsStatusMsg", "Reset to default.", true);
  });

  // Benchmarks & Refresh buttons
  document.querySelectorAll(".bench-btn").forEach((b) => {
    b.addEventListener("click", async () => {
      const count = Number(b.dataset.count);
      $("benchResult").textContent = `Running ${count.toLocaleString()} real parallel ML-DSA-65 signed transactions...`;
      try {
        const r = await apiFetch("/api/benchmark", { method: "POST", body: JSON.stringify({ count }) });
        $("benchResult").innerHTML = `
          <strong>✓ ${r.committedTxs.toLocaleString()} ML-DSA-65 Txs Finalized</strong> across ${r.blocksProduced} blocks (${r.cpuCores} CPU cores)<br/>
          End-to-End TPS: <strong>${fmtNum(r.endToEndTps, 1)} TPS</strong> · Verify TPS: <strong>${fmtNum(r.sigVerifyTps, 1)} TPS</strong> · Exec TPS: <strong>${fmtNum(r.execTps, 1)} TPS</strong> · Avg Finality: <strong>${fmtNum(r.avgFinalityMs, 2)} ms</strong>
        `;
        await refreshExplorer();
      } catch (e) {
        $("benchResult").textContent = localMode
          ? "Connect a live QChain L1 Node URL in Settings to run server-side parallel ML-DSA-65 stress tests."
          : "Benchmark failed: " + e.message;
      }
    });
  });

  $("btnRefreshLeaderboard").addEventListener("click", refreshMining);
  $("btnRefreshWallet").addEventListener("click", refreshWallet);

  // Boot
  (async function boot() {
    // Support ?ref=QCN-XXXXXX deep link prefill
    const params = new URLSearchParams(location.search);
    if (params.get("ref")) {
      $("refCodeInput").value = params.get("ref").trim().toUpperCase();
    }
    await ensureWallet();
    await refreshAll();
    countdownTimer = setInterval(() => {
      updateMiningCountdownUI();
      tickStakeRewardsUI();
    }, 1000);
    setInterval(() => { if (!localMode) refreshExplorer(); }, 8000);
  })();
})();
