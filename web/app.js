(() => {
  // Display-only mapping for QChain native assets. Protocol identifiers remain compatible.
  function nativeCoinLabel(symbol) { return symbol === "QCN" ? "QTM" : symbol; }
  function nativePairLabel(pair) { return typeof pair === "string" ? pair.replace(/^QCN(\s*\/)/, "QTM$1") : pair; }
  function displayNativeMemo(memo) {
    if (typeof memo !== "string") return memo;
    if (/^(Quantum Swap |Direct QChain |Unstake .* \(Principal \+ )/.test(memo)) return memo.replace(/\bQCN\b/g, "QTM");
    return memo;
  }
  const LS_WALLET = "qchain_wallet_v2";
  const LS_NODE_URL = "qchain_node_url_v2";
  const LS_LOCAL_STATE = "qchain_local_state_v3";
  const LS_AUTH_TOKEN = "qchain_auth_token_v1";
  const LS_AUTH_USER = "qchain_auth_user_v1";
  const LS_ACCOUNT_VAULT = "qchain_account_vault_v1";

  const LS_DEVICE_KEY = "qchain_device_key_v1";
  const MAX_SUPPLY_QTM = 10000000000; // 10,000,000,000 QTM (10 Billion fixed cap)
  const MINING_POOL_QTM = 4000000000; // 40% = 4,000,000,000 QTM Mining & Referral Pool
  const HALVING_INTERVAL_MS = 90 * 24 * 3600 * 1000; // 90 days
  const MINING_GENESIS_MS = Date.UTC(2027, 0, 1, 0, 0, 0); // 2027-01-01T00:00:00Z
  const MIN_HALVING_REWARD_QTM = 0.15625;
  const ENC_PREFIX = "qenc:v1:";

  const KNOWN_PHISHING_ADDRS = {
    "qcn1000000000000000000000000000000000000dead": "Known burn/blackhole address",
    "qcn1deadbeefdeadbeefdeadbeefdeadbeefdeadbeef": "Reported phishing/scam address",
    "qcn1111111111111111111111111111111111111111": "Known invalid sink address",
  };

  function getOrCreateDeviceKeyHex() {
    let k = localStorage.getItem(LS_DEVICE_KEY);
    if (!k || k.length !== 64) {
      k = randomHex(32);
      try { localStorage.setItem(LS_DEVICE_KEY, k); } catch {}
    }
    return k;
  }

  function hexToBytes(hex) {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return out;
  }

  function bytesToHex(bytes) {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function sha256HexLocal(str) {
    if (crypto && crypto.subtle) {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
      return bytesToHex(new Uint8Array(buf));
    }
    return hashPasswordLocal("qchain-sha", str);
  }

  async function deriveAesKey(secretStr, saltHex) {
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey("raw", enc.encode(secretStr), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: hexToBytes(saltHex), iterations: 60000, hash: "SHA-256" },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  }

  async function encryptSecretLocal(plain, secretStr) {
    if (!plain || plain.startsWith(ENC_PREFIX)) return plain;
    if (crypto && crypto.subtle) {
      const saltHex = randomHex(16);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const key = await deriveAesKey(secretStr, saltHex);
      const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain));
      return ENC_PREFIX + saltHex + ":" + bytesToHex(iv) + ":" + bytesToHex(new Uint8Array(ct));
    }
    return plain;
  }

  async function decryptSecretLocal(cipher, secretStr) {
    if (!cipher || !cipher.startsWith(ENC_PREFIX)) return cipher || "";
    if (!(crypto && crypto.subtle)) return "";
    const parts = cipher.slice(ENC_PREFIX.length).split(":");
    if (parts.length !== 3) return "";
    try {
      const key = await deriveAesKey(secretStr, parts[0]);
      const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: hexToBytes(parts[1]) }, key, hexToBytes(parts[2]));
      return new TextDecoder().decode(pt);
    } catch {
      return "";
    }
  }

  async function persistWalletEncrypted(w) {
    if (!w || !w.address) return;
    const copy = {
      address: w.address,
      publicKeyHex: w.publicKeyHex || "",
      cryptoSpec: w.cryptoSpec || "NIST FIPS 204 · ML-DSA-65",
      encryptedPrivateKey: w.privateKeyHex ? await encryptSecretLocal(w.privateKeyHex, getOrCreateDeviceKeyHex()) : (w.encryptedPrivateKey || ""),
    };
    localStorage.setItem(LS_WALLET, JSON.stringify(copy));
  }

  async function loadWalletDecrypted() {
    try {
      const saved = JSON.parse(localStorage.getItem(LS_WALLET) || "null");
      if (!saved || !saved.address) return null;
      if (saved.encryptedPrivateKey) {
        const priv = await decryptSecretLocal(saved.encryptedPrivateKey, getOrCreateDeviceKeyHex());
        if (priv) {
          return { address: saved.address, publicKeyHex: saved.publicKeyHex, privateKeyHex: priv, cryptoSpec: saved.cryptoSpec };
        }
      }
      // Seamless migration of legacy plaintext LS_WALLET to encrypted storage
      if (saved.privateKeyHex) {
        await persistWalletEncrypted(saved);
        return saved;
      }
    } catch {}
    return null;
  }

  // Vault addresses for on-device signed Stake & Swap transactions
  let cachedStakingVaultAddr = "";
  let cachedDexVaultAddr = "";

  async function fetchVaultAddresses() {
    if (cachedStakingVaultAddr && cachedDexVaultAddr) {
      return { stakingVaultAddress: cachedStakingVaultAddr, dexVaultAddress: cachedDexVaultAddr };
    }
    try {
      const h = await apiFetch("/api/health", { timeoutMs: 12000, retries: 1 });
      if (h.stakingVaultAddress) cachedStakingVaultAddr = h.stakingVaultAddress;
      if (h.dexVaultAddress) cachedDexVaultAddr = h.dexVaultAddress;
    } catch {}
    if (!cachedStakingVaultAddr) {
      try {
        const sp = await apiFetch("/api/stake/pools");
        if (sp.stakingVaultAddress) cachedStakingVaultAddr = sp.stakingVaultAddress;
      } catch {}
    }
    if (!cachedDexVaultAddr) {
      try {
        const sw = await apiFetch("/api/swap/pools");
        if (sw.dexVaultAddress) cachedDexVaultAddr = sw.dexVaultAddress;
      } catch {}
    }
    return { stakingVaultAddress: cachedStakingVaultAddr, dexVaultAddress: cachedDexVaultAddr };
  }

  async function fetchCurrentNonce(addr) {
    const b = await apiFetch("/api/wallet/balance?address=" + encodeURIComponent(addr));
    return Number(b.nonce || 0);
  }

  function migrateLegacyLocalAddressState(oldAddr, newAddr) {
    if (!oldAddr || !newAddr || oldAddr === newAddr) return;
    const s = loadLocalState();
    if (s.balances && s.balances[oldAddr] != null) {
      s.balances[newAddr] = Number(((s.balances[newAddr] || 0) + Number(s.balances[oldAddr] || 0)).toFixed(6));
      delete s.balances[oldAddr];
    }
    if (s.mining && s.mining[oldAddr]) {
      s.mining[newAddr] = s.mining[oldAddr];
      delete s.mining[oldAddr];
    }
    if (s.referrals && s.referrals[oldAddr]) {
      s.referrals[newAddr] = s.referrals[oldAddr];
      delete s.referrals[oldAddr];
    }
    if (s.refOwners) {
      for (const code of Object.keys(s.refOwners)) {
        if (s.refOwners[code] === oldAddr) s.refOwners[code] = newAddr;
      }
      s.refOwners[localRefCode(newAddr)] = newAddr;
    }
    if (s.shopPurchases && s.shopPurchases[oldAddr]) {
      s.shopPurchases[newAddr] = (s.shopPurchases[newAddr] || []).concat(s.shopPurchases[oldAddr]);
      delete s.shopPurchases[oldAddr];
    }
    if (s.stakes && s.stakes[oldAddr]) {
      s.stakes[newAddr] = (s.stakes[newAddr] || []).concat(s.stakes[oldAddr].map((p) => ({ ...p, address: newAddr })));
      delete s.stakes[oldAddr];
    }
    if (s.swapBalances && s.swapBalances[oldAddr]) {
      s.swapBalances[newAddr] = s.swapBalances[oldAddr];
      delete s.swapBalances[oldAddr];
    }
    if (s.swapHistory && s.swapHistory[oldAddr]) {
      s.swapHistory[newAddr] = (s.swapHistory[newAddr] || []).concat(s.swapHistory[oldAddr]);
      delete s.swapHistory[oldAddr];
    }
    if (Array.isArray(s.txs)) {
      s.txs = s.txs.map((t) => ({
        ...t,
        from: t.from === oldAddr ? newAddr : t.from,
        to: t.to === oldAddr ? newAddr : t.to,
      }));
    }
    saveLocalState(s);
  }

  async function ensureRealMLDSA65Wallet(w) {
    if (w && w.privateKeyHex && window.QChainSigner && window.QChainSigner.isRealMLDSA65PrivateKey(w.privateKeyHex)) {
      const derived = await window.QChainSigner.importPrivateKey(w.privateKeyHex);
      if (w.address && w.address !== derived.address) {
        migrateLegacyLocalAddressState(w.address, derived.address);
      }
      return { wallet: derived, migratedFrom: null };
    }
    const oldAddr = w && w.address ? w.address : null;
    const fresh = await window.QChainSigner.generateKeyPair();
    if (oldAddr) {
      migrateLegacyLocalAddressState(oldAddr, fresh.address);
    }
    return { wallet: fresh, migratedFrom: oldAddr };
  }

  function requestOnlineSyncConsent(vaultEntry) {
    return new Promise((resolve) => {
      const modal = $("onlineSyncConsentModal");
      if (!modal) return resolve(false);
      const fieldsEl = $("onlineSyncFields");
      if (fieldsEl && vaultEntry) {
        fieldsEl.textContent = `Full name (${vaultEntry.fullName || "QChain User"}), email (${vaultEntry.email || ""}), phone (${vaultEntry.phone || ""}), country (${vaultEntry.country || "Global"}), DOB, and your public wallet address.`;
      }
      modal.classList.remove("hidden");
      const btnYes = $("btnConfirmOnlineSync");
      const btnNo = $("btnDeclineOnlineSync");
      const cleanup = (ans) => {
        modal.classList.add("hidden");
        btnYes.removeEventListener("click", onYes);
        btnNo.removeEventListener("click", onNo);
        resolve(ans);
      };
      const onYes = () => cleanup(true);
      const onNo = () => cleanup(false);
      btnYes.addEventListener("click", onYes);
      btnNo.addEventListener("click", onNo);
    });
  }

  function computeLocalHalvingInfo(nowMs, poolRemQtm) {
    let timeEra = 1;
    if (nowMs > MINING_GENESIS_MS) {
      timeEra = 1 + Math.floor((nowMs - MINING_GENESIS_MS) / HALVING_INTERVAL_MS);
    }
    let supplyEra = 1;
    const used = Math.max(0, MINING_POOL_QTM - poolRemQtm);
    const usedFrac = used / MINING_POOL_QTM;
    if (usedFrac >= 0.9375) supplyEra = 5;
    else if (usedFrac >= 0.875) supplyEra = 4;
    else if (usedFrac >= 0.75) supplyEra = 3;
    else if (usedFrac >= 0.50) supplyEra = 2;

    const era = Math.min(10, Math.max(timeEra, supplyEra));
    let base = 0;
    if (poolRemQtm > 0) {
      base = Math.max(MIN_HALVING_REWARD_QTM, 10 / Math.pow(2, era - 1));
      if (base > poolRemQtm) base = poolRemQtm;
    }
    const nextHalvingAt = MINING_GENESIS_MS + timeEra * HALVING_INTERVAL_MS;
    const nextHalvingInSec = Math.max(0, Math.ceil((nextHalvingAt - nowMs) / 1000));
    const nextHalvingRateQtm = poolRemQtm <= 0 ? 0 : Math.max(MIN_HALVING_REWARD_QTM, 10 / Math.pow(2, era));
    return { era, baseRewardQtm: Number(base.toFixed(6)), nextHalvingAt, nextHalvingInSec, nextHalvingRateQtm: Number(nextHalvingRateQtm.toFixed(6)) };
  }

  function getLocalShopEffects(s, addr, nowMs) {
    const list = (s.shopPurchases && s.shopPurchases[addr]) || [];
    let boostPct = 0;
    let hasStreakShield = false;
    let hasPioneerBadge = false;
    const active = [];
    for (const p of list) {
      const isAct = Boolean(p.permanent || (p.expiresAt && p.expiresAt > nowMs));
      if (!isAct) continue;
      active.push({ ...p, active: true });
      if (p.boostPct > 0) boostPct += p.boostPct;
      if (p.itemId === "streak-shield-7d") hasStreakShield = true;
      if (p.itemId === "pioneer-badge") hasPioneerBadge = true;
    }
    if (boostPct > 300) boostPct = 300;
    return { boostPct, multiplier: Number((1 + boostPct / 100).toFixed(2)), hasStreakShield, hasPioneerBadge, active };
  }

  function assessTxRiskLocal(from, to, amountQtm) {
    const f = (from || "").trim().toLowerCase();
    const t = (to || "").trim().toLowerCase();
    const reasons = [];
    let score = 0;
    if (!/^qcn1[0-9a-f]{40}$/.test(t)) {
      return { from: f, to: t, amountQtm, riskLevel: "blocked", score: 100, blocked: true, reasons: ["Invalid qcn1 destination address format"] };
    }
    if (KNOWN_PHISHING_ADDRS[t]) {
      return { from: f, to: t, amountQtm, riskLevel: "blocked", score: 100, blocked: true, reasons: ["Blocked destination: " + KNOWN_PHISHING_ADDRS[t]] };
    }
    if (f && f === t) { score += 25; reasons.push("Self-transfer detected"); }
    const s = loadLocalState();
    const bal = s.balances[f] || (account && account.balanceQcn) || 0;
    if (bal > 0 && amountQtm >= bal * 0.8) {
      score += 35;
      reasons.push("High-value transfer: >=80% of your QTM balance");
    }
    const cutoff = Date.now() - 60000;
    let recentOut = 0;
    const seen = new Set();
    for (const tx of (s.txs || [])) {
      if ((tx.from || "").toLowerCase() === f) {
        if (tx.timestamp >= cutoff) recentOut++;
        const rcpt = (tx.to || "").toLowerCase();
        if (!seen.has(rcpt)) {
          seen.add(rcpt);
          if (rcpt !== t && /^qcn1[0-9a-f]{40}$/.test(rcpt)) {
            const ha = t.slice(4), hb = rcpt.slice(4);
            if (ha.slice(0, 4) === hb.slice(0, 4) && ha.slice(-4) === hb.slice(-4)) {
              score += 60;
              reasons.push("Possible address-poisoning lookalike of recent recipient " + shortAddr(rcpt));
            }
          }
        }
      }
    }
    if (recentOut >= 3) { score += 35; reasons.push("Rapid outgoing burst (" + recentOut + " transfers in 60s)"); }
    const riskLevel = score >= 80 ? "high" : score >= 35 ? "medium" : "low";
    return { from: f, to: t, amountQtm, riskLevel, score, blocked: false, reasons };
  }

  let authToken = localStorage.getItem(LS_AUTH_TOKEN) || "";
  let authUser = null;
  let kycStatus = { status: "unverified" };
  let kycIdFrontData = "";
  let kycSelfieData = "";
  let lastExportedBackupJson = "";
  const RING_CIRCUMFERENCE = 2 * Math.PI * 94; // 590.62

  let wallet = null;
  let account = { balanceQcn: 0, nonce: 0, txCount: 0 };
  let miningStatus = null;
  let referralStats = null;
  let stakeSummary = { totalStakedQcn: 0, totalPendingQcn: 0, totalClaimedQcn: 0, positions: [] };
  let stakeSummaryLoadedAt = Date.now();
  let selectedPoolId = "flexible-7d";
  let swapBalances = { QTM: 0, USDT: 0, BTC: 0, SOL: 0 };
  let localMode = false;
  let countdownTimer = null;

  const POOL_META = {
    "flexible-7d": { id: "flexible-7d", name: "Flexible / 7-Day", lockDays: 7, apy: 12, minStakeQcn: 1 },
    "quantum-30d": { id: "quantum-30d", name: "30-Day Yield", lockDays: 30, apy: 24, minStakeQcn: 5 },
    "quantum-90d": { id: "quantum-90d", name: "90-Day Quantum Lock", lockDays: 90, apy: 42, minStakeQcn: 10 },
    "quantum-180d": { id: "quantum-180d", name: "180-Day Quantum Vault", lockDays: 180, apy: 55, minStakeQcn: 25 },
  };

  const $ = (id) => document.getElementById(id);

  // Default live QChain L1 node (Render). Used out of the box on mobile APK unless the user saves a custom URL.
  const DEFAULT_MOBILE_NODE_URL = "https://qchain-node.onrender.com";

  function isNativeApp() {
    return Boolean(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  }

  function defaultNodeUrl() {
    return isNativeApp() ? DEFAULT_MOBILE_NODE_URL : "";
  }

  function getConfiguredNodeUrl() {
    const saved = (localStorage.getItem(LS_NODE_URL) || "").trim().replace(/\/+$/, "");
    if (saved) return saved;
    return defaultNodeUrl();
  }

  function apiBase() {
    const cfg = getConfiguredNodeUrl();
    if (cfg) return cfg;
    if (isNativeApp()) return DEFAULT_MOBILE_NODE_URL;
    return "";
  }

  async function apiFetch(path, opts = {}) {
    // Local-only accounts do not send wallet or account data to the QChain server.
    if (authToken && authToken.startsWith("local_")) {
      const allowed = ["/api/health", "/api/auth/login", "/api/auth/register", "/api/auth/reset-password"];
      if (!allowed.includes(path)) throw new Error("OFFLINE_LOCAL_MODE");
    }
    const base = apiBase();
    if (base === null) throw new Error("OFFLINE_LOCAL_MODE");
    const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    if (authToken && !headers.Authorization) {
      headers.Authorization = "Bearer " + authToken;
    }
    const timeoutMs = opts.timeoutMs || 22000;
    const maxRetries = opts.retries ?? (opts.method && opts.method !== "GET" ? 1 : 2);
    let lastErr = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(base + path, {
          ...opts,
          headers,
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        // Any valid HTTP response from the QChain node proves it is reachable!
        if (res.status < 502) {
          setConnBadge("live", "Live L1 Node");
        }
        if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < maxRetries) {
          setConnBadge("connecting", "Waking Node...");
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          continue;
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const err = new Error(data.error || "Request failed (" + res.status + ")");
          err.status = res.status;
          err.code = data.code || "";
          err.isHttpError = true;
          throw err;
        }
        return data;
      } catch (e) {
        clearTimeout(timer);
        if (e && e.isHttpError) throw e;
        lastErr = e;
        if (attempt < maxRetries) {
          setConnBadge("connecting", "Waking Node...");
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          continue;
        }
      }
    }
    const netErr = new Error(lastErr && lastErr.name === "AbortError" ? "Node request timed out" : (lastErr && lastErr.message) || "Network unreachable");
    netErr.isNetworkError = true;
    throw netErr;
  }

  async function checkNodeHealth({ silent = false, maxAttempts = 3 } = {}) {
    const base = apiBase();
    if (base === null) {
      setConnBadge("local", "Local Mode");
      return false;
    }
    if (!silent && !(localMode && authToken && authToken.startsWith("local_"))) setConnBadge("connecting", "Waking Node...");
    for (let i = 0; i < maxAttempts; i++) {
      try {
        const h = await apiFetch("/api/health", { timeoutMs: 15000, retries: 0 });
        if (h && h.ok) {
          if (localMode && authToken && authToken.startsWith("local_")) {
            setConnBadge("local", "Local Mode");
          } else {
            setConnBadge("live", "Live L1 Node");
          }
          return true;
        }
      } catch {
        if (i < maxAttempts - 1) {
          if (!silent) setConnBadge("connecting", "Waking Node...");
          await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
        }
      }
    }
    setConnBadge("local", "Local Mode");
    return false;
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
    return "QTM-" + ((h >>> 0).toString(16).toUpperCase().padStart(6, "0")).slice(0, 6);
  }

  function defaultLocalPools() {
    return [
      { id: "QTM-USDT", pair: "QTM / USDT", tokenA: "QCN", tokenB: "USDT", reserveA: 1000000, reserveB: 250000, feePct: 0.25, totalVolumeQcn: 0, swapCount: 0 },
      { id: "QTM-BTC", pair: "QTM / BTC", tokenA: "QCN", tokenB: "BTC", reserveA: 1000000, reserveB: 2.5, feePct: 0.25, totalVolumeQcn: 0, swapCount: 0 },
      { id: "QTM-SOL", pair: "QTM / SOL", tokenA: "QCN", tokenB: "SOL", reserveA: 1000000, reserveB: 1250, feePct: 0.25, totalVolumeQcn: 0, swapCount: 0 },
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
        s.shopPurchases = s.shopPurchases || {};
        s.refCodeToAddr = s.refCodeToAddr || {};
        s.coinSymbol = "QTM";
        s.maxSupplyQtm = MAX_SUPPLY_QTM;
        if (typeof s.poolDistributedQtm !== "number") {
          const mined = Object.values(s.miners || {}).reduce((a, m) => a + (Number(m.totalMinedQcn) || 0), 0);
          s.poolDistributedQtm = Math.min(MINING_POOL_QTM, mined);
        }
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
      shopPurchases: {},
      refCodeToAddr: {},
      coinSymbol: "QTM",
      maxSupplyQtm: MAX_SUPPLY_QTM,
      poolDistributedQtm: 0,
      blocks: [
        { height: 0, hash: randomHex(32), txCount: 0, finalityMs: 0.8, timestamp: Date.now(), proposer: "QChain-Local-Val" }
      ],
    };
  }
  function saveLocalState(s) {
    localStorage.setItem(LS_LOCAL_STATE, JSON.stringify(s));
  }

  async function localCreateWallet() {
    return await window.QChainSigner.generateKeyPair();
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
    if (!/^(QTM|QCN)-[0-9A-Z]{4,8}$/.test(code)) throw new Error("Enter a valid QTM-XXXXXX referral code");
    const myCode = localRefCode(addr);
    const myLegacy = "QTM-" + myCode.slice(4);
    if (code === myCode || code === myLegacy) throw new Error("Cannot apply your own referral code");
    const s = loadLocalState();
    s.refCodeToAddr[myCode] = addr;
    s.refCodeToAddr[myLegacy] = addr;
    if (s.referredBy[addr]) throw new Error("Referral code already applied for this wallet");
    const poolRem = Math.max(0, MINING_POOL_QTM - (s.poolDistributedQtm || 0));
    if (poolRem < 15) throw new Error("QTM 10B rewards pool exhausted");
    const referrerAddr = s.refCodeToAddr[code] || "";
    s.referredBy[addr] = code;
    s.balances[addr] = Number(((s.balances[addr] || 0) + 5).toFixed(6));
    s.poolDistributedQtm = Math.min(MINING_POOL_QTM, (s.poolDistributedQtm || 0) + 5);
    const now = Date.now();
    if (referrerAddr && referrerAddr !== addr) {
      s.balances[referrerAddr] = Number(((s.balances[referrerAddr] || 0) + 10).toFixed(6));
      s.poolDistributedQtm = Math.min(MINING_POOL_QTM, (s.poolDistributedQtm || 0) + 10);
      s.referrals[referrerAddr] = s.referrals[referrerAddr] || [];
      s.referrals[referrerAddr].push({ address: addr, code: myCode, joinedAt: now, bonusQcn: 10 });
    }
    s.height += 1; s.totalTxs += 1;
    const tx = {
      hash: randomHex(32), from: "qcn1000000000000000000000000000000000000mine", to: addr,
      amountQcn: 5, feeQcn: 0.001, type: "referral_bonus", memo: "QTM Referral Welcome Bonus (" + code + ")",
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
    const shop = getLocalShopEffects(s, addr, now);
    const poolRem = Math.max(0, MINING_POOL_QTM - (s.poolDistributedQtm || 0));
    const hi = computeLocalHalvingInfo(now, poolRem);
    if (!rec) {
      const mult = Number((1.0 * ref.boostMultiplier * shop.multiplier).toFixed(2));
      const rew = Math.min(poolRem, Number((hi.baseRewardQtm * mult).toFixed(4)));
      return {
        address: addr, coinSymbol: "QTM", canClaim: poolRem > 0, secondsRemaining: 0, streak: 0, nextStreak: 1,
        baseRewardQcn: hi.baseRewardQtm, streakMultiplier: 1.0, referralTeamCount: ref.teamCount,
        referralBoostPct: ref.boostPercent, referralMultiplier: ref.boostMultiplier,
        shopBoostPct: shop.boostPct, shopMultiplier: shop.multiplier, hasStreakShield: shop.hasStreakShield, activeBoosts: shop.active,
        multiplier: mult, nextRewardQcn: rew, totalMinedQcn: 0,
        claimsCount: 0, lastClaimAt: 0, nextClaimAt: 0, miningPoolRemainingQcn: poolRem,
        halvingEra: hi.era, nextHalvingAt: hi.nextHalvingAt, nextHalvingInSec: hi.nextHalvingInSec, nextHalvingRateQtm: hi.nextHalvingRateQtm,
      };
    }
    const canClaim = now >= rec.nextClaimAt && poolRem > 0;
    const secs = now >= rec.nextClaimAt ? 0 : Math.ceil((rec.nextClaimAt - now) / 1000);
    const graceMs = (shop.hasStreakShield ? 72 : 48) * 3600 * 1000;
    const nextStreak = (now - rec.lastClaimAt <= graceMs) ? rec.streak + 1 : 1;
    const streakMult = Math.round((1 + 0.1 * Math.min(nextStreak - 1, 10)) * 10) / 10;
    const mult = Number((streakMult * ref.boostMultiplier * shop.multiplier).toFixed(2));
    const rew = Math.min(poolRem, Number((hi.baseRewardQtm * mult).toFixed(4)));
    return {
      address: addr, coinSymbol: "QTM", canClaim, secondsRemaining: secs, streak: rec.streak, nextStreak,
      baseRewardQcn: hi.baseRewardQtm, streakMultiplier: streakMult, referralTeamCount: ref.teamCount,
      referralBoostPct: ref.boostPercent, referralMultiplier: ref.boostMultiplier,
      shopBoostPct: shop.boostPct, shopMultiplier: shop.multiplier, hasStreakShield: shop.hasStreakShield, activeBoosts: shop.active,
      multiplier: mult, nextRewardQcn: rew,
      totalMinedQcn: rec.totalMinedQcn, claimsCount: rec.claimsCount,
      lastClaimAt: rec.lastClaimAt, nextClaimAt: rec.nextClaimAt,
      miningPoolRemainingQcn: poolRem,
      halvingEra: hi.era, nextHalvingAt: hi.nextHalvingAt, nextHalvingInSec: hi.nextHalvingInSec, nextHalvingRateQtm: hi.nextHalvingRateQtm,
    };
  }

  function localClaimMining(addr) {
    const st = localGetMiningStatus(addr);
    if (!st.canClaim) throw new Error("Daily mining already claimed; wait for 24h countdown.");
    const s = loadLocalState();
    const now = Date.now();
    const poolRem = Math.max(0, MINING_POOL_QTM - (s.poolDistributedQtm || 0));
    const reward = Math.min(poolRem, st.nextRewardQcn);
    if (reward <= 0) throw new Error("QTM 10B supply mining pool exhausted");
    s.balances[addr] = Number(((s.balances[addr] || 0) + reward).toFixed(6));
    s.poolDistributedQtm = Math.min(MINING_POOL_QTM, Number(((s.poolDistributedQtm || 0) + reward).toFixed(6)));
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
    if (amount <= 0 || bal < amount + 0.001) throw new Error("Insufficient QTM balance (need amount + 0.001 QTM fee)");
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
    if (amountQcn < pool.minStakeQcn) throw new Error(`Minimum stake for ${pool.name} is ${pool.minStakeQcn} QTM`);
    const s = loadLocalState();
    const bal = s.balances[addr] || 0;
    if (bal < amountQcn + 0.001) throw new Error("Insufficient QTM balance");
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
      if ((s.balances[addr] || 0) < amountIn + 0.001) throw new Error("Insufficient QTM balance");
      s.balances[addr] = Number(((s.balances[addr] || 0) - amountIn - 0.001).toFixed(6));
      s.tokenBalances[addr][toToken] = (s.tokenBalances[addr][toToken] || 0) + q.amountOut;
      const p = s.swapPools.find((x) => x.tokenB === toToken);
      p.reserveA += amountIn - q.feeAmount; p.reserveB -= q.amountOut; p.totalVolumeQcn += amountIn; p.swapCount += 1;
    } else if (toToken === "QCN") {
      if ((s.tokenBalances[addr][fromToken] || 0) + 1e-12 < amountIn) throw new Error("Insufficient " + nativeCoinLabel(fromToken) + " balance");
      s.tokenBalances[addr][fromToken] = Math.max(0, (s.tokenBalances[addr][fromToken] || 0) - amountIn);
      s.balances[addr] = Number(((s.balances[addr] || 0) + q.amountOut).toFixed(6));
      const p = s.swapPools.find((x) => x.tokenB === fromToken);
      p.reserveB += amountIn - q.feeAmount; p.reserveA -= q.amountOut; p.totalVolumeQcn += q.amountOut; p.swapCount += 1;
    } else {
      if ((s.tokenBalances[addr][fromToken] || 0) + 1e-12 < amountIn) throw new Error("Insufficient " + nativeCoinLabel(fromToken) + " balance");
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
  function setConnBadge(modeOrIsLocal, label) {
    let mode = modeOrIsLocal;
    if (typeof modeOrIsLocal === "boolean") mode = modeOrIsLocal ? "local" : "live";
    if (authToken && authToken.startsWith("local_")) {
      mode = "local";
      label = "Local Mode";
    }
    const isLocal = mode === "local";
    localMode = isLocal;
    const pillClass = mode === "connecting" ? "pill pill-connecting" : isLocal ? "pill pill-local" : "pill pill-live";
    const pill = $("connPill");
    if (pill) pill.className = pillClass;
    if ($("connText")) $("connText").textContent = label;
    const authPill = $("authConnPill");
    if (authPill) authPill.className = pillClass;
    if ($("authConnText")) $("authConnText").textContent = label;
    if ($("localModeBanner")) $("localModeBanner").classList.toggle("hidden", !isLocal);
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
    const saved = await loadWalletDecrypted();
    if (saved && saved.address && saved.privateKeyHex) {
      wallet = saved;
      renderWalletIdentity();
      return;
    }
    await createNewWallet();
  }

  async function createNewWallet() {
    wallet = await window.QChainSigner.generateKeyPair();
    await persistWalletEncrypted(wallet);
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
    $("stakeSpendableBal").textContent = fmtNum(account.balanceQcn, 4) + " QTM";
  }

  function renderWalletStats(acct, txs) {
    $("walletBalance").textContent = fmtNum(acct.balanceQcn, 4);
    if (window.QChainV29 && window.QChainV29.onWalletTxs && wallet) {
      window.QChainV29.onWalletTxs(wallet.address, txs || []);
      return;
    }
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
          <div class="list-title"><span class="${tagClass}">${typeLabel}</span> <span>${displayNativeMemo(tx.memo) || counterparty}</span></div>
          <div class="list-sub">Block #${tx.blockHeight} · ${shortAddr(tx.hash)}</div>
        </div>
        <div class="list-right">
          <div class="${isIn ? "amt-in" : "amt-out"}">${isIn ? "+" : "-"}${fmtNum(tx.amountQcn, 4)} QTM</div>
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
        apiFetch("/api/mine/leaderboard?limit=15&address=" + encodeURIComponent(wallet.address)),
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
      const nowMs = Date.now();
      const miners = Object.values(s.miners).map((m) => ({
        ...m,
        pioneerBadge: getLocalShopEffects(s, m.address, nowMs).hasPioneerBadge,
      })).sort((a, b) => b.totalMinedQcn - a.totalMinedQcn);
      const totalMinedQcn = miners.reduce((a, m) => a + m.totalMinedQcn, 0);
      const yourIdx = miners.findIndex((m) => m.address === wallet.address);
      renderLeaderboard({
        coinSymbol: "QTM",
        totalMiners: miners.length, activeToday: miners.length, totalMinedQcn,
        miningPoolTotalQcn: MINING_POOL_QTM, miningPoolRemainingQcn: Math.max(0, MINING_POOL_QTM - (s.poolDistributedQtm || totalMinedQcn)),
        yourRank: yourIdx >= 0 ? yourIdx + 1 : 0,
        yourMinedQtm: yourIdx >= 0 ? miners[yourIdx].totalMinedQcn : 0,
        miners,
      });
    }
  }

  function renderReferrals(ref) {
    if (!ref) return;
    $("refMyCode").textContent = ref.code || "QTM-......";
    $("refTeamCount").textContent = String(ref.teamCount || 0);
    $("refBoostPct").textContent = `+${Math.round(ref.boostPercent || 0)}%`;
    $("refBoostBadge").textContent = `🚀 Team Boost: +${Math.round(ref.boostPercent || 0)}% (${Number(ref.boostMultiplier || 1).toFixed(2)}x)`;
    if (ref.referredByCode) {
      $("refAppliedNote").textContent = `✓ Linked to referrer code ${ref.referredByCode} (+5 QTM welcome bonus received)`;
      $("refCodeInput").disabled = true;
      $("btnApplyRef").disabled = true;
    } else {
      $("refAppliedNote").textContent = "Have a friend's code? Apply it once for +5 QTM (and +10 QTM for your friend).";
      $("refCodeInput").disabled = false;
      $("btnApplyRef").disabled = false;
    }
    const fBox = $("refFriendsList");
    if (fBox) {
      const friends = ref.friends || [];
      if (!friends.length) {
        fBox.innerHTML = '<div class="empty-state">No invited friends yet. Share your QTM referral code above!</div>';
      } else {
        fBox.innerHTML = friends.map((f) => `
          <div class="list-item">
            <div class="list-left">
              <div class="list-title"><code>${shortAddr(f.address)}</code> <span class="tag">${escapeHtml(f.code || "")}</span></div>
              <div class="list-sub">Joined ${f.joinedAt ? new Date(f.joinedAt).toLocaleDateString() : "recently"}</div>
            </div>
            <div class="list-right"><div class="amt-in">+${fmtNum(f.bonusQcn || 10, 0)} QTM</div></div>
          </div>
        `).join("");
      }
    }
  }

  function renderMining(st) {
    const boostStr = st.referralBoostPct > 0 ? ` · +${Math.round(st.referralBoostPct)}% Team` : "";
    const shopStr = st.shopBoostPct > 0 ? ` · +${Math.round(st.shopBoostPct)}% Shop` : "";
    $("mineStreakBadge").textContent = `🔥 Day ${st.streak} Streak · ${Number(st.multiplier).toFixed(2)}x${boostStr}${shopStr}`;
    $("mineRateVal").textContent = `${fmtNum(st.nextRewardQcn, 2)} QTM/day`;
    $("mineTotalVal").textContent = `${fmtNum(st.totalMinedQcn, 2)} QTM`;
    $("mineClaimsVal").textContent = String(st.claimsCount || 0);
    $("mineNextReward").textContent = `+${fmtNum(st.nextRewardQcn, 2)} QTM`;
    if ($("mineShopBoostVal")) {
      $("mineShopBoostVal").textContent = `+${Math.round(st.shopBoostPct || 0)}% (${Number(st.shopMultiplier || 1).toFixed(2)}x)`;
    }
    if ($("mineHalvingEra")) {
      $("mineHalvingEra").textContent = `Era ${st.halvingEra || 1} · ${fmtNum(st.baseRewardQcn ?? 10, 2)} QTM/day base`;
    }
    if ($("mineNextHalvingRate")) {
      $("mineNextHalvingRate").textContent = `${fmtNum(st.nextHalvingRateQtm ?? 5, 2)} QTM/day (-50%)`;
    }
    const poolRem = st.miningPoolRemainingQcn ?? MINING_POOL_QTM;
    $("minePoolRem").textContent = `${fmtNum(poolRem, 0)} QTM left`;
    $("minePoolFill").style.width = Math.max(1, (poolRem / MINING_POOL_QTM) * 100).toFixed(2) + "%";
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
    const wBtn = $("btnWalletClaimMine");
    const wMeta = $("walletMineMeta");
    if (miningStatus.canClaim) {
      $("mineRingLabel").textContent = "READY TO MINE";
      $("mineCountdown").textContent = "CLAIM NOW";
      $("mineRingProgress").style.strokeDashoffset = "0";
      btn.disabled = false;
      btn.textContent = `⛏ Mine +${fmtNum(miningStatus.nextRewardQcn, 2)} QTM`;
      if (wBtn) {
        wBtn.disabled = false;
        wBtn.textContent = `⛏ Mine +${fmtNum(miningStatus.nextRewardQcn, 2)} QTM`;
      }
      if (wMeta) wMeta.textContent = `Ready · Day ${miningStatus.streak || 0} Streak`;
    } else {
      $("mineRingLabel").textContent = "NEXT CLAIM IN";
      $("mineCountdown").textContent = fmtHMS(secs);
      const frac = 1 - Math.min(1, secs / 86400);
      $("mineRingProgress").style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - frac));
      btn.disabled = true;
      btn.textContent = `⏳ Next in ${fmtHMS(secs)}`;
      if (wBtn) {
        wBtn.disabled = true;
        wBtn.textContent = `⏳ Next in ${fmtHMS(secs)}`;
      }
      if (wMeta) wMeta.textContent = `Mined · Day ${miningStatus.streak || 1} Streak`;
    }
  }

  function renderLeaderboard(lb) {
    $("lbTotalMiners").textContent = String(lb.totalMiners || 0);
    $("lbActiveToday").textContent = String(lb.activeToday || 0);
    $("lbTotalMined").textContent = `${fmtNum(lb.totalMinedQcn, 1)} QTM`;
    const rankEl = $("lbYourRank");
    if (rankEl) {
      if (lb.yourRank && lb.yourRank > 0) {
        rankEl.innerHTML = `Your Rank: <strong>#${lb.yourRank} of ${lb.totalMiners}</strong> · ${fmtNum(lb.yourMinedQtm || 0, 2)} QTM mined`;
      } else {
        rankEl.innerHTML = 'Your Rank: <strong>Unranked</strong> · Claim QTM to join the leaderboard';
      }
    }
    const box = $("leaderboardList");
    const miners = lb.miners || [];
    if (!miners.length) {
      box.innerHTML = '<div class="empty-state">Be the first miner today — tap Claim QTM!</div>';
      return;
    }
    box.innerHTML = miners.map((m, idx) => `
      <div class="list-item">
        <div class="list-left">
          <div class="list-title"><span>#${idx + 1}</span> <code>${shortAddr(m.address)}</code> ${wallet && m.address === wallet.address ? '<span class="tag tag-mine">YOU</span>' : ''} ${m.pioneerBadge ? '<span class="tag" style="background:rgba(255,215,64,0.18);color:#ffd740;">⚡ Pioneer</span>' : ''}</div>
          <div class="list-sub">Streak: Day ${m.streak} · Claims: ${m.claimsCount}</div>
        </div>
        <div class="list-right">
          <div class="amt-in">${fmtNum(m.totalMinedQcn, 2)} QTM</div>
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
    const ids = new Set((pools || []).map((p) => p.id));
    pools.forEach((p) => {
      const el = document.querySelector(`[data-tvl="${p.id}"]`);
      if (el) el.textContent = `${fmtNum(p.totalStakedQcn, 2)} QTM`;
    });
    const card180 = document.querySelector('#stakePoolsGrid .pool-card[data-pool="quantum-180d"]');
    if (card180) {
      const tvl180 = card180.querySelector('[data-tvl="quantum-180d"]');
      if (!localMode && ids.size > 0 && !ids.has("quantum-180d")) {
        card180.dataset.serverUnsupported = "1";
        card180.style.display = "none";
        if (selectedPoolId === "quantum-180d") {
          selectedPoolId = "flexible-7d";
          document.querySelectorAll(".pool-card").forEach((c) => c.classList.toggle("selected", c.dataset.pool === selectedPoolId));
          $("selectedPoolLabel").textContent = "Flexible / 7-Day (12% APY)";
        }
      } else {
        delete card180.dataset.serverUnsupported;
        card180.style.display = "";
      }
    }
    if (window.QChainV29 && window.QChainV29.updateStakingCalculator) window.QChainV29.updateStakingCalculator();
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
      if (span) span.textContent = `+${cur.toFixed(6)} QTM`;
    });
    $("stakeLivePending").textContent = `${liveTotalPending.toFixed(6)} QTM`;
  }

  function renderStakePositions(sum) {
    $("stakeTotalStaked").textContent = `${fmtNum(sum.totalStakedQcn, 2)} QTM`;
    $("stakeLivePending").textContent = `${Number(sum.totalPendingQcn || 0).toFixed(6)} QTM`;
    $("stakeTotalClaimed").textContent = `${fmtNum(sum.totalClaimedQcn, 4)} QTM`;
    const box = $("stakePositionsList");
    const list = sum.positions || [];
    if (!list.length) {
      box.innerHTML = '<div class="empty-state">No stake positions yet. Select a pool above and stake QTM to start earning yield!</div>';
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
            Staked: <strong>${fmtNum(p.amountQcn, 2)} QTM</strong> · Claimed: ${fmtNum(p.claimedRewardQcn, 4)} QTM
            ${p.status === "active" ? ` · Pending: <strong style="color:var(--green);" data-pos-pending="${p.id}">+${Number(p.pendingRewardQcn || 0).toFixed(6)} QTM</strong>` : ""}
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
          else {
          const proof = await window.QChainSigner.signAction(wallet.privateKeyHex, (ts, nonce) => `stake-claim|${wallet.address}|${b.dataset.id}|${ts}|${nonce}`);
          r = await apiFetch("/api/stake/claim", { method: "POST", body: JSON.stringify({ address: wallet.address, positionId: b.dataset.id, publicKeyHex: proof.publicKeyHex, timestamp: proof.timestamp, actionNonce: proof.actionNonce, signatureHex: proof.signatureHex }) });
        }
          setStatus("stakeStatusMsg", `✓ Claimed +${fmtNum(r.transaction.amountQcn, 6)} QTM staking yield!`, true);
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
          else {
          const proof = await window.QChainSigner.signAction(wallet.privateKeyHex, (ts, nonce) => `stake-unstake|${wallet.address}|${b.dataset.id}|${ts}|${nonce}`);
          r = await apiFetch("/api/stake/unstake", { method: "POST", body: JSON.stringify({ address: wallet.address, positionId: b.dataset.id, publicKeyHex: proof.publicKeyHex, timestamp: proof.timestamp, actionNonce: proof.actionNonce, signatureHex: proof.signatureHex }) });
        }
          setStatus("stakeStatusMsg", `✓ Unstaked! Returned ${fmtNum(r.transaction.amountQcn, 4)} QTM to wallet.`, true);
          await refreshAll();
        } catch (e) { setStatus("stakeStatusMsg", e.message, false); }
      });
    });
  }

  // ==================== QUANTUM SWAP / DEX ====================
  async function refreshSwap() {
    if (!wallet || !$("swapForm")) return;
    try {
      const [poolsRes, balRes] = await Promise.all([
        apiFetch("/api/swap/pools"),
        apiFetch("/api/swap/balances?address=" + encodeURIComponent(wallet.address)),
      ]);
      swapBalances = balRes.balances || { QTM: 0, USDT: 0, BTC: 0, SOL: 0 };
      renderSwapBalances(swapBalances);
      renderSwapPools(poolsRes.pools || []);
      renderSwapHistory(balRes.history || []);
    } catch {
      const s = loadLocalState();
      const tb = s.tokenBalances[wallet.address] || { USDT: 0, BTC: 0, SOL: 0 };
      swapBalances = { QTM: s.balances[wallet.address] || 0, USDT: tb.USDT || 0, BTC: tb.BTC || 0, SOL: tb.SOL || 0 };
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
    $("swapFromAvail").textContent = fmtToken(fromT, b[fromT] || 0) + " " + nativeCoinLabel(fromT);
    $("swapToAvail").textContent = fmtToken(toT, b[toT] || 0) + " " + nativeCoinLabel(toT);
  }

  function renderSwapPools(pools) {
    const box = $("swapPoolsList");
    if (!pools.length) { box.innerHTML = '<div class="empty-state">No pools</div>'; return; }
    box.innerHTML = pools.map((p) => `
      <div class="list-item">
        <div class="list-left">
          <div class="list-title"><span class="tag tag-faucet">${nativePairLabel(p.pair)}</span> <span>1 QTM = ${fmtToken(p.tokenB, p.priceAinB)} ${p.tokenB}</span></div>
          <div class="list-sub">Reserves: ${fmtNum(p.reserveA, 0)} QTM · ${fmtToken(p.tokenB, p.reserveB)} ${p.tokenB}</div>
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
      box.innerHTML = '<div class="empty-state">No swaps yet. Swap QTM ↔ USDT, BTC, or SOL on the left!</div>';
      return;
    }
    box.innerHTML = hist.slice(0, 15).map((h) => `
      <div class="list-item">
        <div class="list-left">
          <div class="list-title"><span class="tag tag-mine">SWAP</span> <strong>${fmtToken(h.fromToken, h.amountIn)} ${nativeCoinLabel(h.fromToken)} → ${fmtToken(h.toToken, h.amountOut)} ${nativeCoinLabel(h.toToken)}</strong></div>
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
      $("swapRouteVal").textContent = `${nativeCoinLabel(fromT)} → ${nativeCoinLabel(toT)}`;
      return;
    }
    try {
      let q;
      if (localMode) q = localSwapQuote(fromT, toT, amt);
      else q = await apiFetch(`/api/swap/quote?from=${encodeURIComponent(fromT)}&to=${encodeURIComponent(toT)}&amount=${amt}`);
      $("swapAmountOut").value = fmtToken(toT, q.amountOut);
      $("swapRateVal").textContent = `1 ${nativeCoinLabel(fromT)} = ${fmtToken(toT, q.exchangeRate)} ${nativeCoinLabel(toT)}`;
      $("swapFeeVal").textContent = `${fmtToken(fromT, q.feeAmount)} ${nativeCoinLabel(fromT)} (0.25%)`;
      $("swapImpactVal").textContent = `${Number(q.priceImpactPct).toFixed(3)}%`;
      $("swapRouteVal").textContent = (q.route || [fromT, toT]).map(nativeCoinLabel).join(" → ");
    } catch {
      $("swapAmountOut").value = "";
    }
  }

  // ==================== EXPLORER ====================
  async function refreshExplorer() {
    if (!$("explorerBlocksList")) return;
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
          <div class="amt-in">${fmtNum(t.amountQcn, 2)} QTM</div>
          <div class="list-sub">Block #${t.blockHeight}</div>
        </div>
      </div>
    `).join("");
  }

  async function refreshAll() {
    await Promise.all([refreshMining(), refreshWallet(), refreshStaking(), refreshSwap(), refreshExplorer()]);
  }

  // ==================== TABS & EVENTS ====================
  const V2_HUB_TABS = new Set(["defi", "rwa", "proton", "ai", "quantum", "bridge", "launchpad", "vault", "zkstudio", "assets"]);
  function switchTab(tab) {
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === "tab-" + tab));
    document.querySelectorAll(".tab-btn, .bnav-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    document.querySelectorAll(".v2-jump-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    const hub = $("v2HubBar");
    if (hub) hub.classList.toggle("hidden", !V2_HUB_TABS.has(tab));
    if (tab === "mine" || tab === "wallet") refreshMining();
    if (tab === "shop" && window.QChainV28Hub && window.QChainV28Hub.renderShop) window.QChainV28Hub.renderShop();
    if (tab === "stake") refreshStaking();
    if (tab === "swap") refreshSwap();
  }

  document.querySelectorAll(".tab-btn, .bnav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Shared mining claim handler used by both Wallet screen button and Mine tab button
  async function handleClaimMining() {
    if (!wallet) return;
    $("btnClaimMine").disabled = true;
    if ($("btnWalletClaimMine")) $("btnWalletClaimMine").disabled = true;
    setStatus("mineStatusMsg", "Claiming daily QTM mining reward...", true);
    if ($("walletMineStatusMsg")) setStatus("walletMineStatusMsg", "Signing & finalizing daily QTM mining reward...", true);
    try {
      let res;
      if (localMode) res = localClaimMining(wallet.address);
      else {
        try {
          const proof = await window.QChainSigner.signAction(wallet.privateKeyHex, (ts, nonce) => `mine-claim|${wallet.address}|${ts}|${nonce}`);
          res = await apiFetch("/api/mine/claim", { method: "POST", body: JSON.stringify({ address: wallet.address, publicKeyHex: proof.publicKeyHex, timestamp: proof.timestamp, actionNonce: proof.actionNonce, signatureHex: proof.signatureHex }) });
        } catch (e) {
          if (e.message === "OFFLINE_LOCAL_MODE") res = localClaimMining(wallet.address);
          else throw e;
        }
      }
      if (window.QChainV29) window.QChainV29.recordMission("mine", wallet.address);
      const okMsg = `✓ Mined +${fmtNum(res.transaction.amountQcn, 2)} QTM! Tx ${shortAddr(res.transaction.hash)}`;
      setStatus("mineStatusMsg", okMsg, true);
      if ($("walletMineStatusMsg")) setStatus("walletMineStatusMsg", okMsg, true);
      await refreshAll();
    } catch (e) {
      setStatus("mineStatusMsg", e.message, false);
      if ($("walletMineStatusMsg")) setStatus("walletMineStatusMsg", e.message, false);
      updateMiningCountdownUI();
    }
  }

  $("btnClaimMine").addEventListener("click", handleClaimMining);
  if ($("btnWalletClaimMine")) $("btnWalletClaimMine").addEventListener("click", handleClaimMining);
  if ($("btnWalletOpenMine")) $("btnWalletOpenMine").addEventListener("click", () => switchTab("mine"));

  // Referrals
  $("btnCopyRefCode").addEventListener("click", async () => {
    const code = $("refMyCode").textContent;
    await navigator.clipboard.writeText(code).catch(() => {});
    if (window.QChainV29) window.QChainV29.recordMission("refer", wallet && wallet.address);
    $("btnCopyRefCode").textContent = "✓ Copied!";
    setTimeout(() => ($("btnCopyRefCode").textContent = "📋 Copy"), 1500);
  });

  $("btnShareRefLink").addEventListener("click", async () => {
    if (window.QChainV29) window.QChainV29.recordMission("refer", wallet && wallet.address);
    const code = $("refMyCode").textContent;
    const msg = `Join me on Quantum Coin (QTM) / QChain! Use my referral code ${code} for +5 QTM instant bonus & daily mobile mining: https://qchain-node.onrender.com/?ref=${code}`;
    if (navigator.share) {
      await navigator.share({ title: "QChain (QTM) Invite", text: msg }).catch(() => {});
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
    setStatus("refStatusMsg", "Applying referral code & minting +5 QTM bonus...", true);
    try {
      if (localMode) localApplyReferral(wallet.address, code);
      else {
        const upCode = code.toUpperCase();
        const proof = await window.QChainSigner.signAction(wallet.privateKeyHex, (ts, nonce) => `referral-apply|${wallet.address}|${upCode}|${ts}|${nonce}`);
        await apiFetch("/api/referral/apply", { method: "POST", body: JSON.stringify({ address: wallet.address, code: upCode, publicKeyHex: proof.publicKeyHex, timestamp: proof.timestamp, actionNonce: proof.actionNonce, signatureHex: proof.signatureHex }) });
      }
      setStatus("refStatusMsg", `✓ Referral ${code} applied! +5.00 QTM added to your wallet.`, true);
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
        if (window.QChainV29) window.QChainV29.updateStakingCalculator();
      } else {
        $("stakeAmountInput").value = v;
        if (window.QChainV29) window.QChainV29.updateStakingCalculator();
      }
    });
  });

  $("stakeForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!wallet) return;
    const amt = parseFloat($("stakeAmountInput").value);
    setStatus("stakeStatusMsg", "Submitting stake...", true);
    try {
      let r;
      if (localMode) r = localStakeCreate(wallet.address, selectedPoolId, amt);
      else {
        const { stakingVaultAddress } = await fetchVaultAddresses();
        if (!stakingVaultAddress) throw new Error("Could not fetch staking vault address from node");
        const nonce = await fetchCurrentNonce(wallet.address);
        const amountMicro = Math.round(amt * 1e6);
        const signedTx = await window.QChainSigner.signTransaction({
          privateKeyHex: wallet.privateKeyHex,
          to: stakingVaultAddress,
          amountMicro,
          feeMicro: 1000,
          nonce,
          timestamp: Date.now(),
          memo: `Stake ${selectedPoolId}`,
        });
        r = await apiFetch("/api/stake/create", { method: "POST", body: JSON.stringify({ poolId: selectedPoolId, amountQcn: amt, signedTx }) });
      }
      if (window.QChainV29) window.QChainV29.recordMission("yield", wallet.address);
      setStatus("stakeStatusMsg", `✓ Staked ${fmtNum(amt, 2)} QTM in ${r.position.poolName} (${r.position.apy}% APY)!`, true);
      $("stakeAmountInput").value = "";
      await refreshAll();
    } catch (e) {
      setStatus("stakeStatusMsg", e.message, false);
    }
  });

  $("btnRefreshStake").addEventListener("click", refreshStaking);

  // Swap DEX (optional — removed from v2.9.0 simplified mobile UI)
  if ($("swapForm")) {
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
    setStatus("swapStatusMsg", `Swapping ${amountIn} ${nativeCoinLabel(fromToken)} → ${nativeCoinLabel(toToken)} on Quantum AMM...`, true);
    try {
      let r;
      if (localMode) r = localSwapExecute(wallet.address, fromToken, toToken, amountIn);
      else if (fromToken === "QCN" || fromToken === "QTM") {
        const { dexVaultAddress } = await fetchVaultAddresses();
        if (!dexVaultAddress) throw new Error("Could not fetch DEX vault address from node");
        const nonce = await fetchCurrentNonce(wallet.address);
        const amountMicro = Math.round(amountIn * 1e6);
        const signedTx = await window.QChainSigner.signTransaction({
          privateKeyHex: wallet.privateKeyHex,
          to: dexVaultAddress,
          amountMicro,
          feeMicro: 1000,
          nonce,
          timestamp: Date.now(),
          memo: `Quantum Swap ${amountIn} ${nativeCoinLabel(fromToken)} -> ${nativeCoinLabel(toToken)}`,
        });
        r = await apiFetch("/api/swap/execute", {
          method: "POST",
          body: JSON.stringify({ fromToken, toToken, amountIn, signedTx }),
        });
      } else {
        const amountInStr = String(amountIn);
        const proof = await window.QChainSigner.signAction(
          wallet.privateKeyHex,
          (ts, nonce) => `swap-token|${wallet.address}|${fromToken.toUpperCase()}|${toToken.toUpperCase()}|${amountInStr}|${ts}|${nonce}`
        );
        r = await apiFetch("/api/swap/execute", {
          method: "POST",
          body: JSON.stringify({
            address: wallet.address,
            fromToken,
            toToken,
            amountIn,
            amountInStr,
            publicKeyHex: proof.publicKeyHex,
            timestamp: proof.timestamp,
            actionNonce: proof.actionNonce,
            signatureHex: proof.signatureHex,
          }),
        });
      }
      setStatus("swapStatusMsg", `✓ Swapped ${fmtToken(fromToken, amountIn)} ${nativeCoinLabel(fromToken)} → ${fmtToken(toToken, r.swap.amountOut)} ${nativeCoinLabel(toToken)}!`, true);
      await refreshAll();
    } catch (e) {
      setStatus("swapStatusMsg", e.message, false);
    }
  });

  if ($("btnRefreshSwap")) $("btnRefreshSwap").addEventListener("click", refreshSwap);
  }

  // Wallet Faucet & Send
  $("btnFaucet").addEventListener("click", async () => {
    if (!wallet) return;
    setStatus("sendStatusMsg", "Requesting 1,000 QTM from Testnet Faucet...", true);
    try {
      if (localMode) localFaucet(wallet.address);
      else await apiFetch("/api/faucet", { method: "POST", body: JSON.stringify({ address: wallet.address }) });
      setStatus("sendStatusMsg", "✓ Received +1,000 QTM from QChain Testnet Faucet!", true);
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
      else {
        const nonce = await fetchCurrentNonce(wallet.address);
        const amountMicro = Math.round(amountQcn * 1e6);
        const signedTx = await window.QChainSigner.signTransaction({
          privateKeyHex: wallet.privateKeyHex,
          to,
          amountMicro,
          feeMicro: 1000,
          nonce,
          timestamp: Date.now(),
          memo,
        });
        res = await apiFetch("/api/tx/send", {
          method: "POST",
          body: JSON.stringify({ signedTx }),
        });
      }
      if (window.QChainV29) window.QChainV29.recordMission("tx", wallet.address);
      setStatus("sendStatusMsg", `✓ Sent ${fmtNum(amountQcn, 4)} QTM! Tx ${shortAddr(res.transaction.hash)} finalized in Block #${res.transaction.blockHeight}`, true);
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
      await navigator.share({ title: "My QChain (QTM) Address", text: wallet.address }).catch(() => {});
    } else {
      await navigator.clipboard.writeText(wallet.address).catch(() => {});
      setStatus("sendStatusMsg", "Address copied to clipboard for sharing.", true);
    }
  });

  $("btnNewWallet").addEventListener("click", () => {
    if (authUser) {
      setStatus("sendStatusMsg", "🔒 1 Account = 1 Wallet policy: your account is permanently bound to this quantum wallet.", false);
      return;
    }
    if (confirm("Create a brand-new quantum wallet? Make sure you backed up your current private key first.")) {
      createNewWallet();
    }
  });

  // Key Import / Backup Modal
  let keyModalMode = "backup";
  $("btnBackupWallet").addEventListener("click", () => {
    if (authUser) {
      switchTab("security");
      $("exportKeyPassword").focus();
      return;
    }
    if (!wallet) return;
    keyModalMode = "backup";
    $("keyModalTitle").textContent = "Backup ML-DSA-65 Private Key";
    $("keyModalDesc").textContent = "Store this hex key safely offline. Anyone with it can spend your QTM.";
    $("keyModalTextarea").value = wallet.privateKeyHex;
    $("keyModalTextarea").readOnly = true;
    $("btnKeyModalAction").textContent = "Done";
    $("btnKeyModalCopy").classList.remove("hidden");
    setStatus("keyModalStatus", "", true);
    $("keyModal").classList.remove("hidden");
  });

  $("btnImportWallet").addEventListener("click", () => {
    if (authUser) {
      setStatus("sendStatusMsg", "🔒 1 Account = 1 Wallet policy: cannot switch wallets while signed in.", false);
      return;
    }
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
      const imported = await window.QChainSigner.importPrivateKey(hex);
      wallet = { address: imported.address, publicKeyHex: imported.publicKeyHex, privateKeyHex: imported.privateKeyHex, cryptoSpec: imported.cryptoSpec };
      persistWalletEncrypted(wallet);
      renderWalletIdentity();
      await refreshAll();
      $("keyModal").classList.add("hidden");
    } catch (e) {
      setStatus("keyModalStatus", e.message, false);
    }
  });

  // Settings Modal
  const openSettings = () => {
    $("nodeUrlInput").value = localStorage.getItem(LS_NODE_URL) || defaultNodeUrl();
    setStatus("settingsStatusMsg", "", true);
    $("settingsModal").classList.remove("hidden");
  };
  $("btnOpenSettings").addEventListener("click", openSettings);
  if ($("btnBannerConnect")) $("btnBannerConnect").addEventListener("click", openSettings);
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
    $("nodeUrlInput").value = defaultNodeUrl();
    await checkNodeHealth({ silent: false, maxAttempts: 2 });
    await refreshAll();
    setStatus("settingsStatusMsg", "Reset to default live QChain node.", true);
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


  // ==================== v1.2.1: LOCAL ACCOUNT VAULT (Render Free-Tier Resilient) ====================
  function normalizeIdentifier(id) {
    const s = String(id || "").trim();
    if (!s) return "";
    if (s.includes("@")) return s.toLowerCase();
    const hasPlus = s.startsWith("+");
    const digits = s.replace(/[^0-9]/g, "");
    return hasPlus ? "+" + digits : digits;
  }

  async function hashPasswordLocal(salt, password) {
    const input = salt + ":" + password;
    if (window.crypto && crypto.subtle && crypto.subtle.digest) {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
      return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
    }
    // Pure-JS fallback hash (FNV-1a 64-bit pair) for non-secure HTTP contexts
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < input.length; i++) {
      const c = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = Math.imul(h2 ^ (c + i), 2246822519) >>> 0;
    }
    return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
  }

  function loadAccountVault() {
    try {
      const arr = JSON.parse(localStorage.getItem(LS_ACCOUNT_VAULT) || "[]");
      return Array.isArray(arr) ? arr : [];
    } catch { return []; }
  }

  function saveAccountVault(arr) {
    try { localStorage.setItem(LS_ACCOUNT_VAULT, JSON.stringify(arr)); } catch {}
  }

  function findVaultAccount(identifier) {
    const norm = normalizeIdentifier(identifier);
    if (!norm) return null;
    const list = loadAccountVault();
    return list.find((a) => normalizeIdentifier(a.email) === norm || (a.phone && normalizeIdentifier(a.phone) === norm)) || null;
  }

  async function saveVaultAccount(user, walletBundle, password) {
    if (!user || !user.email) return;
    const list = loadAccountVault();
    const normEmail = normalizeIdentifier(user.email);
    const idx = list.findIndex((a) => normalizeIdentifier(a.email) === normEmail);
    const prev = idx >= 0 ? list[idx] : {};
    let pwSalt = prev.pwSalt || randomHex(12);
    let pwHash = prev.pwHash || "";
    if (password) {
      pwSalt = randomHex(12);
      pwHash = await hashPasswordLocal(pwSalt, password);
    }
    const entry = {
      id: user.id || prev.id || "usr_local_" + randomHex(8),
      fullName: user.fullName || prev.fullName || "QChain User",
      email: normEmail,
      phone: user.phone || prev.phone || "",
      country: user.country || prev.country || "Global",
      dateOfBirth: user.dateOfBirth || prev.dateOfBirth || "1995-01-01",
      emailVerified: Boolean(user.emailVerified ?? prev.emailVerified),
      phoneVerified: Boolean(user.phoneVerified ?? prev.phoneVerified),
      kycStatus: user.kycStatus || prev.kycStatus || "unverified",
      pwSalt,
      pwHash,
      privKeyHash: (walletBundle && walletBundle.privateKeyHex) ? await sha256HexLocal(walletBundle.privateKeyHex) : (prev.privKeyHash || ""),
      wallet: (walletBundle && walletBundle.address)
        ? {
            address: walletBundle.address,
            publicKeyHex: walletBundle.publicKeyHex || "",
            cryptoSpec: walletBundle.cryptoSpec || "NIST FIPS 204 ML-DSA-65",
            encryptedPrivateKey: (walletBundle.privateKeyHex && password)
              ? await encryptSecretLocal(walletBundle.privateKeyHex, password)
              : (walletBundle.privateKeyHex ? await encryptSecretLocal(walletBundle.privateKeyHex, getOrCreateDeviceKeyHex()) : (prev.wallet && prev.wallet.encryptedPrivateKey) || ""),
          }
        : prev.wallet,
      updatedAt: Date.now(),
    };
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    saveAccountVault(list);
  }

  async function verifyVaultPassword(entry, password) {
    if (!entry || !entry.pwSalt || !entry.pwHash) return false;
    const h = await hashPasswordLocal(entry.pwSalt, password);
    return h === entry.pwHash;
  }

  function vaultEntryToUser(entry) {
    return {
      id: entry.id,
      fullName: entry.fullName,
      email: entry.email,
      phone: entry.phone,
      country: entry.country,
      dateOfBirth: entry.dateOfBirth,
      walletAddress: entry.wallet ? entry.wallet.address : "",
      walletPublicKeyHex: entry.wallet ? entry.wallet.publicKeyHex : "",
      walletCryptoSpec: (entry.wallet && entry.wallet.cryptoSpec) || "NIST FIPS 204 ML-DSA-65",
      walletBound: Boolean(entry.wallet && entry.wallet.address),
      emailVerified: Boolean(entry.emailVerified),
      phoneVerified: Boolean(entry.phoneVerified),
      kycStatus: entry.kycStatus || "unverified",
    };
  }

  // ==================== v1.2.1: AUTH, 1-WALLET LOCK, PROFILE & KYC ====================
  function showAuthGate(mode = "login") {
    $("authGate").classList.remove("hidden");
    $("verifyStep").classList.add("hidden");
    $("resetForm").classList.add("hidden");
    $("authModeTabs").classList.remove("hidden");
    if (mode === "register") {
      $("btnAuthTabRegister").classList.add("active");
      $("btnAuthTabLogin").classList.remove("active");
      $("registerForm").classList.remove("hidden");
      $("loginForm").classList.add("hidden");
    } else if (mode === "verify") {
      $("authModeTabs").classList.add("hidden");
      $("loginForm").classList.add("hidden");
      $("registerForm").classList.add("hidden");
      $("verifyStep").classList.remove("hidden");
    } else if (mode === "reset") {
      $("authModeTabs").classList.add("hidden");
      $("loginForm").classList.add("hidden");
      $("registerForm").classList.add("hidden");
      $("resetForm").classList.remove("hidden");
      setStatus("resetStatusMsg", "", true);
    } else {
      $("btnAuthTabLogin").classList.add("active");
      $("btnAuthTabRegister").classList.remove("active");
      $("loginForm").classList.remove("hidden");
      $("registerForm").classList.add("hidden");
    }
  }

  function hideAuthGate() {
    $("authGate").classList.add("hidden");
  }

  function showDevCodeBanner(code, note) {
    if (note) $("verifyDesc").textContent = note;
    if (code) {
      $("devCodeValue").textContent = code;
      $("devCodeBanner").classList.remove("hidden");
    } else {
      $("devCodeBanner").classList.add("hidden");
    }
  }

  function applyAuthSession(token, user, boundWallet) {
    if (token) {
      authToken = token;
      localStorage.setItem(LS_AUTH_TOKEN, token);
    }
    if (user) {
      authUser = user;
      localStorage.setItem(LS_AUTH_USER, JSON.stringify(user));
    }
    if (boundWallet && boundWallet.address && boundWallet.privateKeyHex) {
      wallet = boundWallet;
      persistWalletEncrypted(wallet);
      renderWalletIdentity();
    }
    renderAuthUI();
  }

  function clearAuthSession() {
    authToken = "";
    authUser = null;
    kycStatus = { status: "unverified" };
    wallet = null;
    localStorage.removeItem(LS_AUTH_TOKEN);
    localStorage.removeItem(LS_AUTH_USER);
    localStorage.removeItem(LS_WALLET);
    renderAuthUI();
  }

  function renderAuthUI() {
    const pill = $("accountPillText");
    const boundBadge = $("walletBoundBadge");
    const wKycBadge = $("walletKycBadge");
    const topBanner = $("kycTopBanner");

    if (!authUser) {
      if (pill) pill.textContent = "Sign In";
      if (boundBadge) boundBadge.classList.add("hidden");
      if (wKycBadge) wKycBadge.classList.add("hidden");
      if (topBanner) topBanner.classList.add("hidden");
      if ($("btnNewWallet")) $("btnNewWallet").classList.remove("hidden");
      if ($("btnImportWallet")) $("btnImportWallet").classList.remove("hidden");
      return;
    }

    const firstName = (authUser.fullName || authUser.email || "Account").split(" ")[0];
    if (pill) pill.textContent = firstName;

    // 1-Wallet lock in Wallet tab
    if (boundBadge) boundBadge.classList.remove("hidden");
    if ($("btnNewWallet")) $("btnNewWallet").classList.add("hidden");
    if ($("btnImportWallet")) $("btnImportWallet").classList.add("hidden");

    // Security & Profile fields
    $("profFullName").value = authUser.fullName || "";
    $("profEmail").value = authUser.email || "";
    $("profPhone").value = authUser.phone || "";
    $("profCountry").value = authUser.country || "";
    $("profDob").value = authUser.dateOfBirth || "";
    $("secBoundAddr").textContent = authUser.walletAddress || (wallet && wallet.address) || "—";

    if (authToken && authToken.startsWith("local_")) {
      $("secVerifyBadge").textContent = "Saved on this device";
      $("secVerifyBadge").className = "badge badge-cyan";
      $("secUnverifiedBar").classList.add("hidden");
    } else if (authUser.emailVerified) {
      $("secVerifyBadge").textContent = "✓ Email & Phone Verified";
      $("secVerifyBadge").className = "badge badge-green";
      $("secUnverifiedBar").classList.add("hidden");
    } else {
      $("secVerifyBadge").textContent = "Pending 6-Digit Verification";
      $("secVerifyBadge").className = "badge badge-gold";
      $("secUnverifiedBar").classList.remove("hidden");
    }

    // Prefill KYC form if blank
    if ($("kycLegalName") && !$("kycLegalName").value) $("kycLegalName").value = authUser.fullName || "";
    if ($("kycCountry") && !$("kycCountry").value) $("kycCountry").value = authUser.country || "";

    renderKycStatusUI();
  }

  function renderKycStatusUI() {
    if (!$("kycStatusBadge")) return;
    const st = (kycStatus && kycStatus.status) || (authUser && authUser.kycStatus) || "unverified";
    const badge = $("kycStatusBadge");
    const title = $("kycStatusTitle");
    const sub = $("kycStatusSub");
    const meta = $("kycStatusMeta");

    if (st === "verified") {
      badge.textContent = "✓ KYC Verified";
      badge.className = "badge badge-green";
      title.textContent = "Identity Verified";
      sub.textContent = "Your 1-account, 1-quantum-wallet identity is verified with full transfer, mining & staking privileges.";
    } else if (st === "pending") {
      badge.textContent = "⏳ Pending Review";
      badge.className = "badge badge-gold";
      title.textContent = "KYC Submitted · Awaiting Admin Review";
      sub.textContent = "Your government ID and selfie have been received and are awaiting approval.";
    } else if (st === "rejected") {
      badge.textContent = "✕ Rejected";
      badge.className = "badge badge-red";
      title.textContent = "KYC Rejected — Resubmission Required";
      sub.textContent = (kycStatus && kycStatus.rejectionReason) || "Please upload clear ID and selfie photos and resubmit.";
    } else {
      badge.textContent = "Unverified";
      badge.className = "badge badge-gold";
      title.textContent = "Not Yet Submitted";
      sub.textContent = "Submit your government ID and a clear selfie below for verification.";
    }

    const parts = [];
    if (kycStatus && kycStatus.idType) parts.push(kycStatus.idType + " " + (kycStatus.idNumberMasked || ""));
    if (kycStatus && kycStatus.submittedAt && !String(kycStatus.submittedAt).startsWith("0001")) {
      parts.push("Submitted: " + new Date(kycStatus.submittedAt).toLocaleString());
    }
    meta.textContent = parts.join(" · ");
  }

  function escapeHtml(s) {
    return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  async function refreshAuthSession() {
    if (!wallet) {
      const savedW = await loadWalletDecrypted();
      if (savedW && savedW.address && savedW.privateKeyHex) wallet = savedW;
    }
    if (!authToken) {
      showAuthGate("login");
      return false;
    }
    try {
      const me = await apiFetch("/api/auth/me");
      authUser = me.user;
      kycStatus = me.kyc || { status: authUser.kycStatus || "unverified" };
      localStorage.setItem(LS_AUTH_USER, JSON.stringify(authUser));
      renderAuthUI();
      // Ensure local wallet matches bound address
      if (!wallet || wallet.address !== authUser.walletAddress) {
        // User has a valid session token but cleared local wallet private key -> prompt sign-in to decrypt bound wallet
        showAuthGate("login");
        setStatus("loginStatusMsg", "Please sign in with your password to unlock your bound quantum wallet.", false);
        return false;
      }
      hideAuthGate();
      return true;
    } catch (e) {
      const cachedUser = (() => { try { return JSON.parse(localStorage.getItem(LS_AUTH_USER) || "null"); } catch { return null; } })();
      if (e.isNetworkError || String(e.message || "").includes("OFFLINE_LOCAL_MODE")) {
        // Offline fallback: keep cached user & wallet if available
        if (cachedUser && wallet) {
          authUser = cachedUser;
          setConnBadge("local", "Local Mode");
          renderAuthUI();
          hideAuthGate();
          return true;
        }
        showAuthGate("login");
        return false;
      }
      // Server returned 401 (e.g. Render Free Tier restarted and cleared sessions)
      const prevEmail = cachedUser && cachedUser.email ? cachedUser.email : "";
      clearAuthSession();
      showAuthGate("login");
      if (prevEmail) {
        $("loginIdentifier").value = prevEmail;
        if (findVaultAccount(prevEmail)) {
          setStatus("loginStatusMsg", "Enter your password to sync your account with the live QChain server.", true);
        }
      }
      return false;
    }
  }

  // Image file reader with automatic canvas compression if > 2MB (keeps under 3MB server limit)
  function readImageFileAsDataURI(file) {
    return new Promise((resolve, reject) => {
      if (!file) return reject(new Error("No file selected"));
      if (!new RegExp("^image/(jpeg|jpg|png)$", "i").test(file.type)) {
        return reject(new Error("Please select a JPEG or PNG image"));
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Failed to read image"));
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        if (file.size <= 1.8 * 1024 * 1024) {
          return resolve(dataUrl);
        }
        const img = new Image();
        img.onerror = () => resolve(dataUrl);
        img.onload = () => {
          const maxDim = 1400;
          let w = img.width, h = img.height;
          if (w > maxDim || h > maxDim) {
            const scale = maxDim / Math.max(w, h);
            w = Math.round(w * scale);
            h = Math.round(h * scale);
          }
          const canvas = document.createElement("canvas");
          canvas.width = w; canvas.height = h;
          canvas.getContext("2d").drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL("image/jpeg", 0.82));
        };
        img.src = dataUrl;
      };
      reader.readAsDataURL(file);
    });
  }

  // Auth Gate Tab Switching
  $("btnAuthTabLogin").addEventListener("click", () => showAuthGate("login"));
  $("btnAuthTabRegister").addEventListener("click", () => showAuthGate("register"));
  if ($("btnAuthSettings")) $("btnAuthSettings").addEventListener("click", openSettings);
  if ($("btnShowReset")) $("btnShowReset").addEventListener("click", () => {
    const curId = $("loginIdentifier").value.trim();
    if (curId) $("resetIdentifier").value = curId;
    showAuthGate("reset");
  });
  if ($("btnBackToLogin")) $("btnBackToLogin").addEventListener("click", () => showAuthGate("login"));
  $("btnAccountPill").addEventListener("click", () => {
    if (authUser) switchTab("security");
    else showAuthGate("login");
  });
  if ($("btnBannerOpenKyc")) $("btnBannerOpenKyc").addEventListener("click", () => switchTab("security"));

  // Helper: unlock local device private key from vault or local wallet storage
  async function unlockLocalDeviceWallet(vaultEntry, password, expectedAddress) {
    let decPriv = "";
    if (vaultEntry && vaultEntry.wallet) {
      decPriv = vaultEntry.wallet.encryptedPrivateKey
        ? (await decryptSecretLocal(vaultEntry.wallet.encryptedPrivateKey, password) || await decryptSecretLocal(vaultEntry.wallet.encryptedPrivateKey, getOrCreateDeviceKeyHex()))
        : (vaultEntry.wallet.privateKeyHex || "");
    }
    if (!decPriv) {
      const savedW = await loadWalletDecrypted();
      if (savedW && savedW.privateKeyHex) decPriv = savedW.privateKeyHex;
    }
    if (decPriv && window.QChainSigner && window.QChainSigner.isRealMLDSA65PrivateKey(decPriv)) {
      const kp = await window.QChainSigner.importPrivateKey(decPriv);
      if (!expectedAddress || kp.address === expectedAddress) return kp;
    }
    if (decPriv && vaultEntry && vaultEntry.wallet) {
      return { ...vaultEntry.wallet, privateKeyHex: decPriv };
    }
    return null;
  }

  // Login Form (non-custodial: private key stays on device; explicit consent before online re-sync)
  $("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const identifier = $("loginIdentifier").value.trim();
    const password = $("loginPassword").value;
    setStatus("loginStatusMsg", "Signing in & unlocking device quantum wallet...", true);
    try {
      const res = await apiFetch("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ identifier, password }),
      });
      const vaultEntry = findVaultAccount(identifier) || findVaultAccount(res.user.email);
      let deviceWallet = await unlockLocalDeviceWallet(vaultEntry, password, res.user.walletAddress);
      if (!deviceWallet || deviceWallet.address !== res.user.walletAddress) {
        // User signed in on a new device without their local private key -> prompt local import
        applyAuthSession(res.token, res.user, null);
        $("loginPassword").value = "";
        setStatus("loginStatusMsg", "Signed in, but your quantum private key is only stored on your original device. Open Backup / Import Key to restore it locally.", false);
        hideAuthGate();
        renderAuthUI();
        await refreshAll();
        return;
      }
      await saveVaultAccount(res.user, deviceWallet, password);
      applyAuthSession(res.token, res.user, deviceWallet);
      $("loginPassword").value = "";
      const kyc = await apiFetch("/api/kyc/status").catch(() => ({ status: res.user.kycStatus || "unverified" }));
      kycStatus = kyc;
      renderAuthUI();
      hideAuthGate();
      await refreshAll();
    } catch (err) {
      const vaultEntry = findVaultAccount(identifier);
      // Case 1: Node is offline / unreachable -> allow local vault sign-in
      if (err.isNetworkError || String(err.message || "").includes("OFFLINE_LOCAL_MODE")) {
        if (vaultEntry && await verifyVaultPassword(vaultEntry, password)) {
          const localUser = vaultEntryToUser(vaultEntry);
          setConnBadge("local", "Local Mode");
          let unlockedWallet = await unlockLocalDeviceWallet(vaultEntry, password, null);
          const mig = await ensureRealMLDSA65Wallet(unlockedWallet);
          unlockedWallet = mig.wallet;
          localUser.walletAddress = unlockedWallet.address;
          localUser.walletPublicKeyHex = unlockedWallet.publicKeyHex;
          if (mig.migratedFrom) await saveVaultAccount(localUser, unlockedWallet, password);
          applyAuthSession("local_" + randomHex(12), localUser, unlockedWallet);
          $("loginPassword").value = "";
          kycStatus = { status: localUser.kycStatus || "unverified" };
          renderAuthUI();
          hideAuthGate();
          await refreshAll();
          return;
        }
        setStatus("loginStatusMsg", "Cannot reach QChain node right now. Please wait a moment and try again, or create an account in Local Mode.", false);
        return;
      }

      // Case 2: Node responded with 401/404 -> check if local vault exists (e.g. Render restarted or local user connecting online)
      if (vaultEntry) {
        const pwOk = await verifyVaultPassword(vaultEntry, password);
        if (!pwOk) {
          setStatus("loginStatusMsg", "Incorrect password for this account. Tap 'Forgot Password / Reset Account?' below if needed.", false);
          return;
        }
        let unlockedWallet = await unlockLocalDeviceWallet(vaultEntry, password, null);
        const mig = await ensureRealMLDSA65Wallet(unlockedWallet);
        unlockedWallet = mig.wallet;

        // NEVER silently upload personal data — ask explicit consent first!
        const consented = await requestOnlineSyncConsent(vaultEntry);
        if (!consented) {
          const localUser = vaultEntryToUser(vaultEntry);
          localUser.walletAddress = unlockedWallet.address;
          localUser.walletPublicKeyHex = unlockedWallet.publicKeyHex;
          if (mig.migratedFrom) await saveVaultAccount(localUser, unlockedWallet, password);
          setConnBadge("local", "Local Mode");
          applyAuthSession("local_" + randomHex(12), localUser, unlockedWallet);
          $("loginPassword").value = "";
          kycStatus = { status: localUser.kycStatus || "unverified" };
          renderAuthUI();
          hideAuthGate();
          await refreshAll();
          setStatus("mineStatusMsg", "Staying in Local Mode — no personal data was uploaded.", true);
          return;
        }

        setStatus("loginStatusMsg", "Signing ML-DSA-65 proof on device & syncing public account...", true);
        try {
          const emailNorm = String(vaultEntry.email || "").trim().toLowerCase();
          const proof = await window.QChainSigner.signAction(
            unlockedWallet.privateKeyHex,
            (ts, nonce) => `register|${emailNorm}|${unlockedWallet.address}|${ts}|${nonce}`
          );
          const regRes = await apiFetch("/api/auth/register", {
            method: "POST",
            body: JSON.stringify({
              fullName: vaultEntry.fullName || "QChain User",
              email: vaultEntry.email,
              phone: vaultEntry.phone || "+10000000000",
              country: vaultEntry.country || "Global",
              dateOfBirth: vaultEntry.dateOfBirth || "1995-01-01",
              password,
              publicKeyHex: unlockedWallet.publicKeyHex,
              walletProofTs: proof.timestamp,
              walletProofNonce: proof.actionNonce,
              walletProofSigHex: proof.signatureHex,
            }),
          });
          if (vaultEntry.emailVerified && regRes.devVerificationCode && regRes.token) {
            authToken = regRes.token;
            await apiFetch("/api/auth/verify", {
              method: "POST",
              body: JSON.stringify({ code: regRes.devVerificationCode }),
            }).catch(() => {});
            regRes.user.emailVerified = true;
            regRes.user.phoneVerified = true;
          }
          await saveVaultAccount(regRes.user, unlockedWallet, password);
          applyAuthSession(regRes.token, regRes.user, unlockedWallet);
          $("loginPassword").value = "";
          kycStatus = { status: regRes.user.kycStatus || "unverified" };
          renderAuthUI();
          hideAuthGate();
          await refreshAll();
          setStatus("mineStatusMsg", mig.migratedFrom
            ? "✓ Upgraded to on-device ML-DSA-65 wallet (local balances preserved) & synced online!"
            : "✓ Welcome back! Public account synced with live QChain node (private key stayed on device).", true);
          return;
        } catch (syncErr) {
          setStatus("loginStatusMsg", syncErr.message || "Could not re-sync account. Try Forgot Password / Reset.", false);
          return;
        }
      }

      setStatus("loginStatusMsg", err.message, false);
    }
  });

  // Register Form (non-custodial: keypair generated & proof signed strictly on device!)
  $("registerForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const pw = $("regPassword").value;
    const cpw = $("regConfirmPassword").value;
    if (pw !== cpw) {
      setStatus("registerStatusMsg", "Passwords do not match.", false);
      return;
    }
    if (pw.length < 8) {
      setStatus("registerStatusMsg", "Password must be at least 8 characters.", false);
      return;
    }
    const consentBox = $("regConsentCheck");
    if (consentBox && !consentBox.checked) {
      setStatus("registerStatusMsg", "Please check the consent box before creating an online account.", false);
      return;
    }
    const fullName = $("regFullName").value.trim();
    const email = $("regEmail").value.trim();
    const phone = $("regPhone").value.trim();
    const country = $("regCountry").value.trim();
    const dateOfBirth = $("regDob").value;

    setStatus("registerStatusMsg", "Generating NIST ML-DSA-65 quantum keypair on your device...", true);
    let deviceWallet;
    try {
      deviceWallet = await window.QChainSigner.generateKeyPair();
    } catch (wErr) {
      setStatus("registerStatusMsg", "Device signer error: " + (wErr.message || wErr), false);
      return;
    }

    try {
      const emailNorm = email.toLowerCase();
      const proof = await window.QChainSigner.signAction(
        deviceWallet.privateKeyHex,
        (ts, nonce) => `register|${emailNorm}|${deviceWallet.address}|${ts}|${nonce}`
      );
      const res = await apiFetch("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({
          fullName,
          email,
          phone,
          country,
          dateOfBirth,
          password: pw,
          publicKeyHex: deviceWallet.publicKeyHex,
          walletProofTs: proof.timestamp,
          walletProofNonce: proof.actionNonce,
          walletProofSigHex: proof.signatureHex,
        }),
      });
      await saveVaultAccount(res.user, deviceWallet, pw);
      applyAuthSession(res.token, res.user, deviceWallet);
      kycStatus = { status: "unverified" };
      $("regPassword").value = "";
      $("regConfirmPassword").value = "";
      showAuthGate("verify");
      $("verifyDesc").textContent = `Enter the 6-digit code sent to ${res.user.email} to complete registration.`;
      showDevCodeBanner(res.devVerificationCode || "", res.verificationNote || "");
    } catch (err) {
      if (err.isNetworkError || String(err.message || "").includes("OFFLINE_LOCAL_MODE")) {
        if (findVaultAccount(email) || findVaultAccount(phone)) {
          setStatus("registerStatusMsg", "An account with this email or phone already exists on this device. Tap Sign In instead.", false);
          return;
        }
        const localUser = {
          id: "usr_local_" + randomHex(8),
          fullName,
          email: email.toLowerCase(),
          phone,
          country,
          dateOfBirth,
          walletAddress: deviceWallet.address,
          walletPublicKeyHex: deviceWallet.publicKeyHex,
          walletCryptoSpec: deviceWallet.cryptoSpec,
          walletBound: true,
          emailVerified: true,
          phoneVerified: true,
          kycStatus: "unverified",
          createdAt: new Date().toISOString(),
        };
        await saveVaultAccount(localUser, deviceWallet, pw);
        setConnBadge("local", "Local Mode");
        applyAuthSession("local_" + randomHex(12), localUser, deviceWallet);
        kycStatus = { status: "unverified" };
        $("regPassword").value = "";
        $("regConfirmPassword").value = "";
        renderAuthUI();
        hideAuthGate();
        await refreshAll();
        return;
      }
      setStatus("registerStatusMsg", err.message, false);
    }
  });

  // Forgot Password / Reset Account Form (non-custodial: signs reset proof on device, NEVER sends privateKeyHex!)
  if ($("resetForm")) {
    $("resetForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const identifier = $("resetIdentifier").value.trim();
      const privKeyInput = $("resetPrivateKey").value.trim();
      const newPw = $("resetNewPassword").value;
      const confirmPw = $("resetConfirmPassword").value;

      if (newPw.length < 8) {
        setStatus("resetStatusMsg", "New password must be at least 8 characters.", false);
        return;
      }
      if (newPw !== confirmPw) {
        setStatus("resetStatusMsg", "New passwords do not match.", false);
        return;
      }
      if (!privKeyInput) {
        setStatus("resetStatusMsg", "Please paste your backed-up ML-DSA-65 private key (verified locally on your device).", false);
        return;
      }

      setStatus("resetStatusMsg", "Verifying private key & signing reset proof locally on device...", true);
      let kp;
      try {
        kp = await window.QChainSigner.importPrivateKey(privKeyInput);
      } catch (kErr) {
        setStatus("resetStatusMsg", "Invalid ML-DSA-65 private key: " + (kErr.message || kErr), false);
        return;
      }

      const vaultEntry = findVaultAccount(identifier);
      try {
        const proof = await window.QChainSigner.signAction(
          kp.privateKeyHex,
          (ts, nonce) => `reset-password|${identifier.toLowerCase()}|${kp.address}|${ts}|${nonce}`
        );
        const res = await apiFetch("/api/auth/reset-password", {
          method: "POST",
          body: JSON.stringify({
            identifier,
            newPassword: newPw,
            publicKeyHex: proof.publicKeyHex,
            timestamp: proof.timestamp,
            actionNonce: proof.actionNonce,
            signatureHex: proof.signatureHex,
          }),
        });
        await saveVaultAccount(res.user, kp, newPw);
        applyAuthSession(res.token, res.user, kp);
        $("resetNewPassword").value = "";
        $("resetConfirmPassword").value = "";
        $("resetPrivateKey").value = "";
        hideAuthGate();
        await refreshAll();
        setStatus("mineStatusMsg", "✓ Password reset via on-device ML-DSA-65 proof (private key never left your device).", true);
      } catch (err) {
        if (vaultEntry) {
          const consented = await requestOnlineSyncConsent(vaultEntry);
          if (!consented) {
            const localUser = vaultEntryToUser(vaultEntry);
            localUser.walletAddress = kp.address;
            localUser.walletPublicKeyHex = kp.publicKeyHex;
            await saveVaultAccount(localUser, kp, newPw);
            setConnBadge("local", "Local Mode");
            applyAuthSession("local_" + randomHex(12), localUser, kp);
            $("resetPrivateKey").value = "";
            hideAuthGate();
            await refreshAll();
            return;
          }
          try {
            const emailNorm = String(vaultEntry.email || "").trim().toLowerCase();
            const proof = await window.QChainSigner.signAction(
              kp.privateKeyHex,
              (ts, nonce) => `register|${emailNorm}|${kp.address}|${ts}|${nonce}`
            );
            const regRes = await apiFetch("/api/auth/register", {
              method: "POST",
              body: JSON.stringify({
                fullName: vaultEntry.fullName || "QChain User",
                email: vaultEntry.email,
                phone: vaultEntry.phone || "+10000000000",
                country: vaultEntry.country || "Global",
                dateOfBirth: vaultEntry.dateOfBirth || "1995-01-01",
                password: newPw,
                publicKeyHex: kp.publicKeyHex,
                walletProofTs: proof.timestamp,
                walletProofNonce: proof.actionNonce,
                walletProofSigHex: proof.signatureHex,
              }),
            });
            await saveVaultAccount(regRes.user, kp, newPw);
            applyAuthSession(regRes.token, regRes.user, kp);
            $("resetNewPassword").value = "";
            $("resetConfirmPassword").value = "";
            $("resetPrivateKey").value = "";
            hideAuthGate();
            await refreshAll();
            setStatus("mineStatusMsg", "✓ Password reset & public account synced with live QChain node!", true);
            return;
          } catch (syncErr) {
            setStatus("resetStatusMsg", syncErr.message || err.message, false);
            return;
          }
        }
        setStatus("resetStatusMsg", err.message, false);
      }
    });
  }

  // 6-Digit Verify Step
  $("btnFillDevCode").addEventListener("click", () => {
    $("verifyCodeInput").value = $("devCodeValue").textContent.trim();
    $("verifyCodeInput").focus();
  });

  $("verifyCodeForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    setStatus("verifyStatusMsg", "Verifying code...", true);
    try {
      const res = await apiFetch("/api/auth/verify", {
        method: "POST",
        body: JSON.stringify({ code: $("verifyCodeInput").value.trim() }),
      });
      if (res.user) {
        authUser = res.user;
        localStorage.setItem(LS_AUTH_USER, JSON.stringify(authUser));
        await saveVaultAccount(authUser, wallet, null);
      }
      renderAuthUI();
      $("verifyCodeInput").value = "";
      hideAuthGate();
      renderWalletIdentity();
      await refreshAll();
      setStatus("profileStatusMsg", "✓ Email & phone verified!", true);
    } catch (err) {
      setStatus("verifyStatusMsg", err.message, false);
    }
  });

  $("btnResendCode").addEventListener("click", async () => {
    setStatus("verifyStatusMsg", "Generating new 6-digit code...", true);
    try {
      const res = await apiFetch("/api/auth/resend-code", { method: "POST", body: JSON.stringify({}) });
      showDevCodeBanner(res.devVerificationCode || "", res.verificationNote || "");
      setStatus("verifyStatusMsg", "✓ New verification code ready.", true);
    } catch (err) {
      setStatus("verifyStatusMsg", err.message, false);
    }
  });

  $("btnSkipVerify").addEventListener("click", async () => {
    hideAuthGate();
    renderWalletIdentity();
    await refreshAll();
  });

  $("btnSecOpenVerify").addEventListener("click", async () => {
    showAuthGate("verify");
    try {
      const res = await apiFetch("/api/auth/resend-code", { method: "POST", body: JSON.stringify({}) });
      showDevCodeBanner(res.devVerificationCode || "", res.verificationNote || "");
    } catch {}
  });

  // Profile Update Form
  $("profileForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    setStatus("profileStatusMsg", "Saving profile...", true);
    try {
      const profile = {
        fullName: $("profFullName").value.trim(),
        phone: $("profPhone").value.trim(),
        country: $("profCountry").value.trim(),
        dateOfBirth: $("profDob").value,
      };
      let res;
      if (authToken && authToken.startsWith("local_")) {
        const vault = loadAccountVault();
        const idx = vault.findIndex((v) => v.email === normalizeIdentifier(authUser.email));
        if (idx < 0) throw new Error("Local account not found. Please sign in again.");
        vault[idx] = { ...vault[idx], ...profile, updatedAt: Date.now() };
        localStorage.setItem(LS_ACCOUNT_VAULT, JSON.stringify(vault));
        res = { user: { ...authUser, ...profile } };
      } else {
        res = await apiFetch("/api/auth/profile", { method: "PUT", body: JSON.stringify(profile) });
      }
      authUser = res.user;
      localStorage.setItem(LS_AUTH_USER, JSON.stringify(authUser));
      renderAuthUI();
      setStatus("profileStatusMsg", "✓ Personal details saved.", true);
    } catch (err) {
      setStatus("profileStatusMsg", err.message, false);
    }
  });

  // Export Quantum Private Key Form (100% on-device — server NEVER has your private key)
  $("exportKeyForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const pw = $("exportKeyPassword").value;
    setStatus("exportKeyStatus", "Verifying password & unlocking local device key...", true);
    try {
      const vaultEntry = authUser ? findVaultAccount(authUser.email) : null;
      if (vaultEntry && !(await verifyVaultPassword(vaultEntry, pw))) {
        throw new Error("Incorrect password");
      }
      const unlocked = await unlockLocalDeviceWallet(vaultEntry, pw, authUser ? authUser.walletAddress : null);
      if (!unlocked || !unlocked.privateKeyHex) {
        throw new Error("Private key is not present on this device.");
      }
      const backupObj = {
        walletType: "QChain Post-Quantum Non-Custodial Wallet",
        cryptoSpec: unlocked.cryptoSpec || "NIST FIPS 204 · ML-DSA-65",
        address: unlocked.address,
        publicKeyHex: unlocked.publicKeyHex,
        privateKeyHex: unlocked.privateKeyHex,
        accountEmail: authUser ? authUser.email : "",
        exportedAt: new Date().toISOString(),
      };
      lastExportedBackupJson = JSON.stringify(backupObj, null, 2);
      $("exportKeyPassword").value = "";
      $("exportKeyOutput").value = unlocked.privateKeyHex;
      $("exportKeyOutput").classList.remove("hidden");
      $("btnDownloadBackup").classList.remove("hidden");
      setStatus("exportKeyStatus", "✓ Quantum private key unlocked locally on your device. Keep it offline and secret.", true);
    } catch (err) {
      setStatus("exportKeyStatus", err.message, false);
    }
  });

  $("btnDownloadBackup").addEventListener("click", async () => {
    if (!lastExportedBackupJson) return;
    if (window.QChainV29 && window.QChainV29.nativeFiles()) {
      try {
        const saved = await window.QChainV29.saveNativeFile(
          "qchain-wallet-backup-" + (wallet ? wallet.address.slice(0, 12) : "key") + ".json",
          "application/json", lastExportedBackupJson);
        setStatus("exportKeyStatus", saved ? "✓ Backup saved." : "Backup save cancelled.", saved);
      } catch (e) {
        setStatus("exportKeyStatus", e.message || "Could not save backup.", false);
      }
      return;
    }
    const blob = new Blob([lastExportedBackupJson], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "qchain-wallet-backup-" + (wallet ? wallet.address.slice(0, 12) : "key") + ".json";
    a.click();
    URL.revokeObjectURL(url);
  });

  // Change Password Form
  $("changePassForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const np = $("cpNew").value;
    if (np !== $("cpConfirm").value) {
      setStatus("cpStatusMsg", "New passwords do not match.", false);
      return;
    }
    setStatus("cpStatusMsg", "Updating password & re-encrypting wallet key...", true);
    try {
      if (authToken && authToken.startsWith("local_")) {
        if (np.length < 8) throw new Error("New password must be at least 8 characters.");
        const entry = findVaultAccount(authUser.email);
        if (!await verifyVaultPassword(entry, $("cpCurrent").value)) throw new Error("Current password is incorrect.");
        if (!wallet || !wallet.privateKeyHex) throw new Error("Unlock your wallet first.");
        await saveVaultAccount(authUser, wallet, np);
        const saved = findVaultAccount(authUser.email);
        if (!await verifyVaultPassword(saved, np)) throw new Error("Could not save the new password on this device.");
        $("cpCurrent").value = "";
        $("cpNew").value = "";
        $("cpConfirm").value = "";
        setStatus("cpStatusMsg", "✓ Password updated on this device.", true);
        return;
      }
      const res = await apiFetch("/api/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ currentPassword: $("cpCurrent").value, newPassword: np }),
      });
      if (authUser && wallet) {
        await saveVaultAccount(authUser, wallet, np);
      }
      $("cpCurrent").value = "";
      $("cpNew").value = "";
      $("cpConfirm").value = "";
      setStatus("cpStatusMsg", "✓ " + (res.message || "Password updated & local key re-encrypted."), true);
    } catch (err) {
      setStatus("cpStatusMsg", err.message, false);
    }
  });

  // Sign Out
  // Delete Account & Local Data (Google Play Account Deletion Compliance)
  if ($("deleteAccountForm")) {
    $("deleteAccountForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const pw = $("delAcctPassword").value;
      const checked = $("delAcctConfirmCheck").checked;
      if (!checked) {
        setStatus("delAcctStatusMsg", "Please confirm that you have backed up your private key.", false);
        return;
      }
      if (!pw) {
        setStatus("delAcctStatusMsg", "Enter your current password to delete your account.", false);
        return;
      }
      const btn = $("btnDeleteAccount");
      btn.disabled = true;
      btn.textContent = "Deleting...";
      try {
        if (!localMode && authToken) {
          try {
            await apiFetch("/api/auth/delete-account", {
              method: "POST",
              body: JSON.stringify({ password: pw }),
            });
          } catch (err) {
            const msg = String((err && err.message) || err || "");
            if (msg.includes("404") || msg.toLowerCase().includes("not found")) {
              // Older node without /api/auth/delete-account yet: still verify local vault password if present & wipe local device data
              if (authUser && authUser.email) {
                const saved = findVaultAccount(authUser.email);
                if (saved && !(await verifyVaultPassword(saved, pw))) {
                  throw new Error("Password is incorrect");
                }
              }
              await apiFetch("/api/auth/logout", { method: "POST" }).catch(() => {});
            } else {
              throw err;
            }
          }
        } else if (authUser && authUser.email) {
          const saved = findVaultAccount(authUser.email);
          if (saved && !(await verifyVaultPassword(saved, pw))) {
            throw new Error("Password is incorrect");
          }
        }
        // Remove account from on-device account vault & clear local wallet key
        if (authUser && authUser.email) {
          const normEmail = normalizeIdentifier(authUser.email);
          const list = loadAccountVault().filter((a) => normalizeIdentifier(a.email) !== normEmail);
          saveAccountVault(list);
        }
        if (wallet && wallet.address) {
          try { localStorage.removeItem("qchain_local_vault_" + wallet.address.toLowerCase()); } catch {}
        }
        $("delAcctPassword").value = "";
        $("delAcctConfirmCheck").checked = false;
        clearAuthSession();
        showAuthGate("login");
        setStatus("loginStatusMsg", "✓ Account and on-device wallet data deleted.", true);
      } catch (err) {
        setStatus("delAcctStatusMsg", (err && err.message) || "Could not delete account", false);
      } finally {
        btn.disabled = false;
        btn.textContent = "🗑 Delete Account Permanently";
      }
    });
  }

  // Android Hardware / Gesture Back Button Handler
  window.QChainHandleBack = function () {
    const q27 = document.getElementById("q27Overlay");
    if (q27 && !q27.classList.contains("hidden")) {
      const closeBtn = q27.querySelector("[data-q27-close], .q27-close, button");
      if (closeBtn) closeBtn.click(); else q27.classList.add("hidden");
      return true;
    }
    const q26 = document.getElementById("q26Sheet");
    if (q26 && !q26.classList.contains("hidden")) {
      const closeBtn = q26.querySelector("[data-q26-close], .q26-close");
      if (closeBtn) closeBtn.click(); else q26.classList.add("hidden");
      return true;
    }
    for (const id of ["settingsModal", "keyModal", "onlineSyncConsentModal"]) {
      const m = $(id);
      if (m && !m.classList.contains("hidden")) {
        m.classList.add("hidden");
        return true;
      }
    }
    const authGate = $("authGate");
    if (authGate && !authGate.classList.contains("hidden")) {
      const resetCard = $("authResetCard");
      const verifyCard = $("authVerifyCard");
      if ((resetCard && !resetCard.classList.contains("hidden")) || (verifyCard && !verifyCard.classList.contains("hidden"))) {
        showAuthGate("login");
        return true;
      }
      return false;
    }
    const activeTab = document.querySelector(".tab-panel.active");
    if (activeTab && activeTab.id && activeTab.id !== "tab-wallet") {
      const wBtn = document.querySelector('.bnav-btn[data-tab="wallet"]');
      if (wBtn) { wBtn.click(); return true; }
    }
    return false;
  };

  $("btnSignOut").addEventListener("click", async () => {
    try { await apiFetch("/api/auth/logout", { method: "POST" }); } catch {}
    clearAuthSession();
    showAuthGate("login");
  });

  // KYC File Uploads (optional — removed from v2.9.0 UI)
  if ($("kycIdFrontFile")) $("kycIdFrontFile").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      kycIdFrontData = await readImageFileAsDataURI(file);
      $("kycIdFrontPreview").src = kycIdFrontData;
      $("kycIdFrontPreview").classList.remove("hidden");
      setStatus("kycFormStatus", "", true);
    } catch (err) {
      setStatus("kycFormStatus", err.message, false);
    }
  });

  if ($("kycSelfieFile")) $("kycSelfieFile").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      kycSelfieData = await readImageFileAsDataURI(file);
      $("kycSelfiePreview").src = kycSelfieData;
      $("kycSelfiePreview").classList.remove("hidden");
      setStatus("kycFormStatus", "", true);
    } catch (err) {
      setStatus("kycFormStatus", err.message, false);
    }
  });

  // KYC Submit Form (optional)
  if ($("kycForm")) $("kycForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const kycConsent = $("kycConsentCheck");
    if (kycConsent && !kycConsent.checked) {
      setStatus("kycFormStatus", "Please check the KYC upload consent box before submitting.", false);
      return;
    }
    if (!kycIdFrontData || !kycSelfieData) {
      setStatus("kycFormStatus", "Please upload both your Government ID Front photo and your Selfie photo.", false);
      return;
    }
    setStatus("kycFormStatus", "Uploading encrypted KYC submission...", true);
    try {
      const res = await apiFetch("/api/kyc/submit", {
        method: "POST",
        body: JSON.stringify({
          legalName: $("kycLegalName").value.trim(),
          country: $("kycCountry").value.trim(),
          idType: $("kycIdType").value,
          idNumber: $("kycIdNumber").value.trim(),
          idFrontImage: kycIdFrontData,
          selfieImage: kycSelfieData,
        }),
      });
      kycStatus = res.kyc || { status: "pending" };
      if (authUser) {
        authUser.kycStatus = kycStatus.status;
        localStorage.setItem(LS_AUTH_USER, JSON.stringify(authUser));
      }
      renderAuthUI();
      setStatus("kycFormStatus", "✓ KYC submitted! Status is now Pending Admin Review.", true);
    } catch (err) {
      setStatus("kycFormStatus", err.message, false);
    }
  });

  // Admin KYC Review Modal
  if ($("btnOpenAdminKyc")) $("btnOpenAdminKyc").addEventListener("click", () => {
    $("adminKycModal").classList.remove("hidden");
    setStatus("adminKycStatus", "", true);
  });
  if ($("btnCloseAdminKyc")) $("btnCloseAdminKyc").addEventListener("click", () => $("adminKycModal").classList.add("hidden"));

  async function loadAdminKycQueue() {
    const key = $("adminKeyInput").value.trim();
    if (!key) {
      setStatus("adminKycStatus", "Enter your Admin Key first.", false);
      return;
    }
    setStatus("adminKycStatus", "Loading KYC submissions...", true);
    try {
      const res = await apiFetch("/api/admin/kyc", { headers: { "X-Admin-Key": key } });
      const items = res.submissions || [];
      setStatus("adminKycStatus", "✓ Loaded " + items.length + " KYC submission(s).", true);
      const box = $("adminKycList");
      if (!items.length) {
        box.innerHTML = '<div class="empty-state">No KYC submissions yet.</div>';
        return;
      }
      box.innerHTML = items.map((it) => {
        const badgeCls = it.status === "verified" ? "badge-green" : it.status === "rejected" ? "badge-red" : "badge-gold";
        return `<div class="admin-kyc-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>${escapeHtml(it.legalName)}</strong>
            <span class="badge ${badgeCls}">${escapeHtml(it.status)}</span>
          </div>
          <div class="muted" style="font-size:12px;margin-top:4px;">
            ${escapeHtml(it.userEmail)} · ${escapeHtml(it.userPhone)} · ${escapeHtml(it.country)}<br/>
            ${escapeHtml(it.idType)}: <strong>${escapeHtml(it.idNumber)}</strong> · Wallet: <code>${shortAddr(it.walletAddress)}</code>
          </div>
          <div class="admin-kyc-imgs">
            <img src="${it.idFrontImage}" alt="ID Front" />
            <img src="${it.selfieImage}" alt="Selfie" />
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-primary btn-sm adm-approve" data-uid="${escapeHtml(it.userId)}">✓ Approve KYC</button>
            <button type="button" class="btn btn-ghost btn-sm adm-reject" data-uid="${escapeHtml(it.userId)}" style="color:#ff6b6b;border-color:rgba(255,82,82,0.4);">✕ Reject</button>
          </div>
        </div>`;
      }).join("");

      box.querySelectorAll(".adm-approve").forEach((b) => {
        b.addEventListener("click", async () => {
          try {
            await apiFetch("/api/admin/kyc/review", {
              method: "POST",
              headers: { "X-Admin-Key": key },
              body: JSON.stringify({ userId: b.dataset.uid, action: "approve" }),
            });
            await loadAdminKycQueue();
            if (authToken) await refreshAuthSession();
          } catch (err) { setStatus("adminKycStatus", err.message, false); }
        });
      });

      box.querySelectorAll(".adm-reject").forEach((b) => {
        b.addEventListener("click", async () => {
          const reason = prompt("Rejection reason (shown to user):", "Blurry ID or selfie photo; please resubmit.") || "Document verification failed.";
          try {
            await apiFetch("/api/admin/kyc/review", {
              method: "POST",
              headers: { "X-Admin-Key": key },
              body: JSON.stringify({ userId: b.dataset.uid, action: "reject", reason }),
            });
            await loadAdminKycQueue();
            if (authToken) await refreshAuthSession();
          } catch (err) { setStatus("adminKycStatus", err.message, false); }
        });
      });
    } catch (err) {
      setStatus("adminKycStatus", err.message, false);
    }
  }

  if ($("btnLoadAdminKyc")) $("btnLoadAdminKyc").addEventListener("click", loadAdminKycQueue);

  // Expose safe core hooks for v2.8.0 QTM Hub (Shop, Network Switcher, Halving Ticker, Security Scanner)
  window.QChainCore = {
    getWallet: () => wallet,
    getAccount: () => account,
    getMiningStatus: () => miningStatus,
    apiFetch,
    loadLocalState,
    saveLocalState,
    getLocalShopEffects,
    computeLocalHalvingInfo,
    assessTxRiskLocal,
    switchTab,
    refreshAll,
    refreshMining,
    refreshWallet,
    shortAddr,
    fmtNum,
    setStatus,
    randomHex,
    MINING_POOL_QTM,
    MAX_SUPPLY_QTM,
  };

  // Boot
  (async function boot() {
    // Support ?ref=QTM-XXXXXX deep link prefill
    const params = new URLSearchParams(location.search);
    if (params.get("ref")) {
      $("refCodeInput").value = params.get("ref").trim().toUpperCase();
    }
    // Always probe live QChain node health immediately so connection badge never sticks on Connecting
    const [nodeOnline, authed] = await Promise.all([
      checkNodeHealth({ silent: false, maxAttempts: 3 }),
      refreshAuthSession(),
    ]);
    if (authed) {
      renderWalletIdentity();
      await refreshAll();
    } else if (!nodeOnline && localMode) {
      // Node unreachable and not signed in — keep auth gate open so user can sign in or create local account
      setConnBadge("local", "Local Mode");
    }
    countdownTimer = setInterval(() => {
      updateMiningCountdownUI();
      tickStakeRewardsUI();
    }, 1000);
    setInterval(() => { if (!localMode && authUser) refreshExplorer(); }, 8000);
    setInterval(() => { checkNodeHealth({ silent: true, maxAttempts: 1 }); }, 30000);
  })();
})();
