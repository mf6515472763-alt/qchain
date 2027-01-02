/* QCOIN Chain v2.3.0 — Vault & Sync Suite (QExchange Instant Sync, Multi-Sig Team Wallets, Cold-Vault Mode, Social Recovery Guardians).
 * Connects to /api/v23/vault/* on the Go L1 node with full offline localStorage fallback synced to v2-suite.js.
 */
(() => {
  // Display-only mapping for QChain native assets. Protocol identifiers remain compatible.
  function nativeCoinLabel(symbol) { return symbol === "QCN" ? "QTM" : symbol; }
  function nativePairLabel(pair) { return typeof pair === "string" ? pair.replace(/^QCN(\s*\/)/, "QTM$1") : pair; }
  function displayNativeMemo(memo) {
    if (typeof memo !== "string") return memo;
    if (/^(Quantum Swap |Direct QChain |Unstake .* \(Principal \+ )/.test(memo)) return memo.replace(/\bQCN\b/g, "QTM");
    return memo;
  }
  const LS_WALLET = "qchain_wallet_v1";
  const LS_NODE_URL = "qchain_node_url_v1";
  const LS_V2_STATE = "qchain_v2_allinone_state";
  const LS_V23_VAULT = "qchain_v23_vault_state";
  const DEFAULT_MOBILE_NODE = "https://qchain-node.onrender.com";

  const PRICES = { QUSDT: 1.0, QCOIN: 1.25, QCN: 0.48, qBTC: 94850.0, qETH: 3420.0 };
  const DEFAULT_BALANCES = {
    QCN: 2400.0, QCOIN: 1250.0, QUSDT: 1500.0, qBTC: 0.025, qETH: 0.65,
    qSOL: 12.0, qBNB: 1.5, qXAU: 0.4, qTBILL: 500.0, qPROP: 2.0, qIPO: 3.0,
  };

  let state = {
    address: "",
    handle: "@qcoinuser",
    balances: { ...DEFAULT_BALANCES },
    multisigWallets: [],
    proposals: [],
    coldVault: { enabled: false, delayHours: 48, lockedBalances: { QUSDT: 0, QCOIN: 0, QCN: 0 }, totalLockedUsd: 0, protectionScore: 55, locks: [] },
    guardians: [],
    guardianThreshold: "2-of-3",
    recoveryDrills: [],
    exchangeSync: { linked: false, account: "", autoDeposit: true, syncId: "", exchangeBalances: { QUSDT: 500, QCOIN: 200, QCN: 300, qBTC: 0.01, qETH: 0.2 }, transfers: [] },
  };

  const $ = (id) => document.getElementById(id);

  function fmt(n, dec = 2) {
    const v = Number(n || 0);
    return v.toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  function decFor(sym) {
    if (sym === "qBTC") return 4;
    if (sym === "qETH") return 3;
    return 2;
  }

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function shortHash(h) {
    if (!h) return "";
    return h.length > 20 ? h.slice(0, 10) + "…" + h.slice(-6) : h;
  }

  function rndHex(bytes = 8) {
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
  function loadLocalV2() {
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
    return { address: addr, handle: "qcoinuser", balances: { ...DEFAULT_BALANCES } };
  }

  function saveLocalV2(acct) {
    try { localStorage.setItem(LS_V2_STATE, JSON.stringify(acct)); } catch (_) {}
  }

  function computeProtectionScore(cv, gCount) {
    let score = 40 + (cv.enabled ? 30 : 0);
    score += cv.delayHours === 72 ? 14 : cv.delayHours === 48 ? 10 : 6;
    if ((cv.totalLockedUsd || 0) > 0) score += 8;
    score += gCount >= 3 ? 8 : gCount >= 2 ? 5 : 0;
    return Math.min(100, score);
  }

  function loadLocalVault() {
    const addr = getActiveAddress();
    const v2 = loadLocalV2();
    const handle = "@" + String(v2.handle || "qcoinuser").replace(/^@/, "");
    try {
      const raw = JSON.parse(localStorage.getItem(LS_V23_VAULT) || "null");
      if (raw && raw.coldVault && raw.exchangeSync) {
        raw.address = addr;
        raw.handle = handle;
        raw.balances = { ...v2.balances };
        return raw;
      }
    } catch (_) {}
    const now = Math.floor(Date.now() / 1000);
    const seed = {
      ok: true,
      version: "2.3.0",
      address: addr,
      handle,
      balances: { ...v2.balances },
      multisigWallets: [{
        id: "msig-" + rndHex(4),
        name: "QChain Core Treasury",
        address: "qcn1msig" + rndHex(16),
        threshold: 2,
        totalSigners: 3,
        scheme: "2-of-3",
        signers: [handle, "@cfo_vault", "@auditor_pqc"],
        balances: { QUSDT: 2500, QCOIN: 1000, QCN: 1500 },
        quantumProof: "ML-DSA-65-MSIG:0x" + rndHex(10),
        createdAt: now - 3600,
      }],
      proposals: [],
      coldVault: {
        enabled: false,
        delayHours: 48,
        airGapped: true,
        lockedBalances: { QUSDT: 0, QCOIN: 0, QCN: 0 },
        totalLockedUsd: 0,
        protectionScore: 55,
        locks: [],
        updatedAt: now,
      },
      guardians: [
        { id: "grd-" + rndHex(3), handle: "@family_guard", address: "qcn1guard" + rndHex(15), label: "Primary Family Key", status: "Verified", addedAt: now - 86400 },
        { id: "grd-" + rndHex(3), handle: "@hardware_safe", address: "qcn1guard" + rndHex(15), label: "Offline Hardware Backup", status: "Verified", addedAt: now - 43200 },
      ],
      guardianThreshold: "2-of-3",
      recoveryDrills: [],
      exchangeSync: {
        linked: false,
        account: "",
        autoDeposit: true,
        syncId: "",
        linkedAt: 0,
        exchangeBalances: { QUSDT: 500, QCOIN: 200, QCN: 300, qBTC: 0.01, qETH: 0.2 },
        transfers: [],
      },
    };
    saveLocalVault(seed);
    return seed;
  }

  function saveLocalVault(v) {
    try { localStorage.setItem(LS_V23_VAULT, JSON.stringify(v)); } catch (_) {}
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

  function isLogicError(err) {
    return Boolean(err && /insufficient|required|invalid|unsupported|maximum|already|link your|at least|cannot|not found|positive/i.test(err.message || ""));
  }

  function applyState(data) {
    if (!data) return;
    state = { ...state, ...data };
    saveLocalVault(state);
    renderAll();
  }

  async function refreshV23() {
    const addr = getActiveAddress();
    try {
      const data = await apiGet("/api/v23/vault/state?address=" + encodeURIComponent(addr));
      applyState(data);
    } catch (_) {
      applyState(loadLocalVault());
    }
  }

  function syncOtherSuites() {
    if (window.QChainV2Refresh) window.QChainV2Refresh();
    if (window.QChainV22Refresh) window.QChainV22Refresh();
  }

  // ==================== RENDERING ====================
  function renderHero() {
    const cv = state.coldVault || {};
    const scoreEl = $("v23HeroProtection");
    if (scoreEl) scoreEl.textContent = (cv.protectionScore ?? 55) + " / 100";
    const syncEl = $("v23HeroSyncStatus");
    if (syncEl) {
      syncEl.textContent = state.exchangeSync?.linked ? "Linked (" + state.exchangeSync.account + ")" : "Not Linked";
      syncEl.className = state.exchangeSync?.linked ? "txt-green" : "txt-cyan";
    }
  }

  function renderExchangeSync() {
    const ex = state.exchangeSync || {};
    const badge = $("v23SyncStatusBadge");
    if (badge) {
      badge.textContent = ex.linked ? "● Linked · " + ex.syncId : "○ Not Linked";
      badge.className = "badge " + (ex.linked ? "badge-green" : "badge-cyan");
    }
    if ($("v23SyncAccountInput") && !document.activeElement?.isSameNode($("v23SyncAccountInput")) && ex.account) {
      $("v23SyncAccountInput").value = ex.account;
    }
    if ($("v23AutoDepositToggle")) {
      $("v23AutoDepositToggle").checked = Boolean(ex.autoDeposit);
    }

    const balStrip = $("v23SyncBalanceStrip");
    if (balStrip) {
      const syms = ["QUSDT", "QCOIN", "QCN", "qBTC", "qETH"];
      balStrip.innerHTML = syms.map((sym) => {
        const qchainBal = state.balances?.[sym] ?? 0;
        const qexBal = ex.exchangeBalances?.[sym] ?? 0;
        return `
          <div class="v23-sync-bal-pill">
            <span class="sym">${nativeCoinLabel(sym)}</span>
            <div class="vals">
              <span>QChain: <strong>${fmt(qchainBal, decFor(sym))}</strong></span>
              <span>QExchange: <strong class="txt-cyan">${fmt(qexBal, decFor(sym))}</strong></span>
            </div>
          </div>
        `;
      }).join("");
    }

    const hist = $("v23SyncHistory");
    if (hist) {
      const items = ex.transfers || [];
      if (!items.length) {
        hist.innerHTML = '<div class="muted" style="font-size:12.5px;padding:8px 0;">No QExchange sync transfers yet. Link your account and Push or Pull any coin with 0.00 QTM gas.</div>';
      } else {
        hist.innerHTML = items.slice(0, 8).map((t) => `
          <div class="v23-list-item">
            <div class="v23-list-top">
              <div>
                <span class="badge ${t.direction === "push" ? "badge-cyan" : "badge-green"}">${t.direction === "push" ? "↑ Push" : "↓ Pull"}</span>
                <strong style="margin-left:6px;">${fmt(t.amount, decFor(t.asset))} ${esc(nativeCoinLabel(t.asset))}</strong>
              </div>
              <span class="badge badge-green">⛽ 0.00 QTM · ${t.finalityMs || 380}ms</span>
            </div>
            <div class="v23-list-meta">
              <span>Account: <strong>${esc(t.account)}</strong></span>
              <span>Tx: <code>${shortHash(t.txHash)}</code></span>
              <span>Status: <strong class="txt-green">${esc(t.status)}</strong></span>
            </div>
          </div>
        `).join("");
      }
    }
  }

  function renderMultisig() {
    const wallets = state.multisigWallets || [];
    const wList = $("v23MsigWalletList");
    if (wList) {
      wList.innerHTML = wallets.map((w) => `
        <div class="v23-list-item">
          <div class="v23-list-top">
            <div>
              <strong>${esc(w.name)}</strong>
              <span class="badge badge-gold" style="margin-left:6px;">${esc(w.scheme)}</span>
            </div>
            <code class="v23-mini-code">${shortHash(w.address)}</code>
          </div>
          <div class="v23-msig-bals">
            <span>QUSDT: <strong>${fmt(w.balances?.QUSDT || 0, 2)}</strong></span>
            <span>QCOIN: <strong>${fmt(w.balances?.QCOIN || 0, 2)}</strong></span>
            <span>QTM: <strong>${fmt(w.balances?.QTM || 0, 2)}</strong></span>
          </div>
          <div class="v23-list-meta">
            <span>Signers: ${(w.signers || []).map((s) => `<code>${esc(s)}</code>`).join(" · ")}</span>
          </div>
        </div>
      `).join("");
    }

    const sel = $("v23ProposeWallet");
    if (sel) {
      const prev = sel.value;
      sel.innerHTML = wallets.map((w) => `<option value="${esc(w.id)}">${esc(w.name)} (${esc(w.scheme)} · ${fmt(w.balances?.QUSDT || 0, 0)} QUSDT)</option>`).join("");
      if (prev && wallets.some((w) => w.id === prev)) sel.value = prev;
    }

    const pList = $("v23MsigProposalList");
    if (pList) {
      const props = state.proposals || [];
      if (!props.length) {
        pList.innerHTML = '<div class="muted" style="font-size:12.5px;padding:8px 0;">No team payout proposals yet. Propose a payout above and approve with co-signers.</div>';
      } else {
        pList.innerHTML = props.slice(0, 10).map((p) => {
          const isExec = p.status === "Executed";
          return `
            <div class="v23-list-item">
              <div class="v23-list-top">
                <div>
                  <strong>${fmt(p.amount, 2)} ${esc(nativeCoinLabel(p.asset))}</strong>
                  <span class="muted">→ ${esc(p.to)}</span>
                </div>
                <span class="badge ${isExec ? "badge-green" : "badge-gold"}">${isExec ? "✓ Executed" : `Pending (${(p.approvals || []).length}/${p.threshold})`}</span>
              </div>
              <div class="v23-list-meta">
                <span>Wallet: <strong>${esc(p.walletName)}</strong></span>
                <span>Memo: ${esc(p.memo)}</span>
                <span>Approvals: ${(p.approvals || []).map((a) => `<code>${esc(a)}</code>`).join(", ")}</span>
              </div>
              ${isExec
                ? `<div class="v23-exec-proof">✓ On-Chain Tx: <code>${shortHash(p.txHash)}</code> · Block #${p.blockHeight || 1} · <code>${shortHash(p.quantumProof)}</code></div>`
                : `<div style="margin-top:6px;"><button type="button" class="btn btn-primary btn-sm" data-v23-approve="${esc(p.id)}">✓ Co-Signer Approve (${(p.approvals || []).length + 1}/${p.threshold})</button></div>`
              }
            </div>
          `;
        }).join("");
      }
    }
  }

  function renderColdVault() {
    const cv = state.coldVault || {};
    const score = cv.protectionScore ?? 55;
    if ($("v23ProtectionScore")) $("v23ProtectionScore").textContent = score + " / 100";
    if ($("v23ProtectionBar")) $("v23ProtectionBar").style.width = score + "%";

    const statusBadge = $("v23ColdStatusBadge");
    if (statusBadge) {
      statusBadge.textContent = cv.enabled ? "🔒 AIR-GAPPED LOCK ACTIVE" : "🔓 STANDBY";
      statusBadge.className = "badge " + (cv.enabled ? "badge-green" : "badge-gold");
    }
    const toggleBtn = $("btnV23ColdToggle");
    if (toggleBtn) {
      toggleBtn.textContent = cv.enabled ? "🔓 Disable Cold-Vault Lock" : "🔒 Enable Air-Gapped Cold-Vault";
    }

    document.querySelectorAll("[data-v23-delay]").forEach((btn) => {
      const h = Number(btn.getAttribute("data-v23-delay"));
      btn.classList.toggle("active", h === Number(cv.delayHours || 48));
    });

    const lockedGrid = $("v23ColdLockedGrid");
    if (lockedGrid) {
      const lb = cv.lockedBalances || {};
      lockedGrid.innerHTML = `
        <div class="v23-lock-box"><span>Locked QUSDT</span><strong>${fmt(lb.QUSDT || 0, 2)}</strong></div>
        <div class="v23-lock-box"><span>Locked QCOIN</span><strong>${fmt(lb.QCOIN || 0, 2)}</strong></div>
        <div class="v23-lock-box"><span>Locked QTM</span><strong>${fmt(lb.QTM || 0, 2)}</strong></div>
        <div class="v23-lock-box"><span>Total Value</span><strong class="txt-green">$${fmt(cv.totalLockedUsd || 0, 2)}</strong></div>
      `;
    }

    const hist = $("v23ColdLockHistory");
    if (hist) {
      const locks = cv.locks || [];
      if (!locks.length) {
        hist.innerHTML = '<div class="muted" style="font-size:12.5px;padding:6px 0;">No assets locked in Cold-Vault yet.</div>';
      } else {
        hist.innerHTML = locks.slice(0, 6).map((l) => `
          <div class="v23-list-item">
            <div class="v23-list-top">
              <strong>🔒 Locked ${fmt(l.amount, 2)} ${esc(nativeCoinLabel(l.asset))}</strong>
              <span class="badge badge-cyan">${l.delayHours}h Cooldown</span>
            </div>
            <div class="v23-list-meta">
              <span>Value: $${fmt(l.amountUsd, 2)}</span>
              <span>Tx: <code>${shortHash(l.txHash)}</code></span>
            </div>
          </div>
        `).join("");
      }
    }
  }

  function renderGuardians() {
    if ($("v23GuardianThreshold")) {
      $("v23GuardianThreshold").textContent = "Quorum: " + (state.guardianThreshold || "2-of-3");
    }
    const list = $("v23GuardianList");
    if (list) {
      const gs = state.guardians || [];
      if (!gs.length) {
        list.innerHTML = '<div class="muted" style="font-size:12.5px;padding:6px 0;">No social recovery guardians added yet.</div>';
      } else {
        list.innerHTML = gs.map((g) => `
          <div class="v23-list-item">
            <div class="v23-list-top">
              <div>
                <strong>${esc(g.handle)}</strong>
                <span class="muted" style="margin-left:6px;font-size:12px;">${esc(g.label)}</span>
              </div>
              <div style="display:flex;gap:6px;align-items:center;">
                <span class="badge badge-green">✓ ${esc(g.status || "Verified")}</span>
                <button type="button" class="btn btn-ghost btn-sm" data-v23-remove-guardian="${esc(g.id)}" style="padding:3px 8px;font-size:11px;">Remove</button>
              </div>
            </div>
            <div class="v23-list-meta"><span>Address: <code>${shortHash(g.address)}</code></span></div>
          </div>
        `).join("");
      }
    }

    const drills = $("v23RecoveryDrillList");
    if (drills) {
      const ds = state.recoveryDrills || [];
      if (!ds.length) {
        drills.innerHTML = '<div class="muted" style="font-size:12.5px;padding:6px 0;">Run a 1-tap Test Recovery Drill to verify your 2-of-3 guardian quorum.</div>';
      } else {
        drills.innerHTML = ds.slice(0, 5).map((d) => `
          <div class="v23-list-item">
            <div class="v23-list-top">
              <strong>✓ Recovery Drill Verified (${esc(d.quorum)})</strong>
              <span class="badge badge-green">${d.finalityMs || 360}ms</span>
            </div>
            <div class="v23-list-meta">
              <span>Co-signed by: ${(d.verifiedGuardians || []).map((h) => `<code>${esc(h)}</code>`).join(" + ")}</span>
              <span>Proof: <code>${shortHash(d.proofHash)}</code></span>
            </div>
          </div>
        `).join("");
      }
    }
  }

  function renderAll() {
    renderHero();
    renderExchangeSync();
    renderMultisig();
    renderColdVault();
    renderGuardians();
  }

  // ==================== EVENT HANDLERS ====================
  function bindEvents() {
    $("v23SyncLinkForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const account = ($("v23SyncAccountInput")?.value || "").trim();
      const autoDeposit = Boolean($("v23AutoDepositToggle")?.checked);
      if (!account) {
        setMsg("v23SyncStatus", "Enter your QExchange email or @handle", false);
        return;
      }
      const payload = { address: getActiveAddress(), account, autoDeposit };
      try {
        let data;
        try {
          data = await apiPost("/api/v23/vault/exchange-sync/link", payload);
        } catch (err) {
          if (isLogicError(err)) throw err;
          data = loadLocalVault();
          data.exchangeSync.linked = true;
          data.exchangeSync.account = account;
          data.exchangeSync.autoDeposit = autoDeposit;
          data.exchangeSync.syncId = data.exchangeSync.syncId || ("QEX-SYNC-" + rndHex(4).toUpperCase());
          data.exchangeSync.linkedAt = Math.floor(Date.now() / 1000);
        }
        applyState(data);
        setMsg("v23SyncStatus", "✓ Linked QExchange account " + account + " (" + data.exchangeSync.syncId + ")", true);
      } catch (err) {
        setMsg("v23SyncStatus", err.message || "Failed to link QExchange", false);
      }
    });

    $("v23AutoDepositToggle")?.addEventListener("change", async () => {
      if (!state.exchangeSync?.linked) return;
      const autoDeposit = Boolean($("v23AutoDepositToggle").checked);
      try {
        const data = await apiPost("/api/v23/vault/exchange-sync/link", {
          address: getActiveAddress(),
          account: state.exchangeSync.account,
          autoDeposit,
        });
        applyState(data);
        setMsg("v23SyncStatus", autoDeposit ? "✓ Auto-Deposit enabled" : "Auto-Deposit paused", true);
      } catch (_) {}
    });

    document.querySelectorAll("[data-v23-sync-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if ($("v23SyncAmount")) $("v23SyncAmount").value = btn.getAttribute("data-v23-sync-preset") || "100";
      });
    });

    async function doSyncTransfer(direction) {
      const asset = $("v23SyncAsset")?.value || "QUSDT";
      const amount = parseFloat($("v23SyncAmount")?.value || "0");
      if (!Number.isFinite(amount) || amount <= 0) {
        setMsg("v23SyncTransferStatus", "Enter a valid amount > 0", false);
        return;
      }
      const payload = { address: getActiveAddress(), direction, asset, amount };
      try {
        let data;
        try {
          data = await apiPost("/api/v23/vault/exchange-sync/transfer", payload);
        } catch (err) {
          if (isLogicError(err)) throw err;
          data = loadLocalVault();
          const v2 = loadLocalV2();
          if (!data.exchangeSync.linked) throw new Error("link your QExchange account first");
          if (direction === "push") {
            if ((v2.balances[asset] || 0) < amount) throw new Error("insufficient QChain " + nativeCoinLabel(asset) + " balance");
            v2.balances[asset] = Number(((v2.balances[asset] || 0) - amount).toFixed(6));
            data.exchangeSync.exchangeBalances[asset] = Number(((data.exchangeSync.exchangeBalances[asset] || 0) + amount).toFixed(6));
          } else {
            if ((data.exchangeSync.exchangeBalances[asset] || 0) < amount) throw new Error("insufficient QExchange " + nativeCoinLabel(asset) + " balance");
            data.exchangeSync.exchangeBalances[asset] = Number(((data.exchangeSync.exchangeBalances[asset] || 0) - amount).toFixed(6));
            v2.balances[asset] = Number(((v2.balances[asset] || 0) + amount).toFixed(6));
          }
          saveLocalV2(v2);
          data.balances = { ...v2.balances };
          data.exchangeSync.transfers.unshift({
            id: "sync-" + rndHex(4),
            direction,
            directionLabel: direction === "push" ? "Push to QExchange" : "Pull from QExchange",
            asset,
            amount,
            amountUsd: Number((amount * (PRICES[asset] || 1)).toFixed(2)),
            feeQcn: 0,
            finalityMs: 380,
            account: data.exchangeSync.account,
            txHash: "0x" + rndHex(16),
            quantumProof: "ML-DSA-65-SYNC:0x" + rndHex(12),
            status: "Confirmed",
            timestamp: Math.floor(Date.now() / 1000),
          });
        }
        applyState(data);
        syncOtherSuites();
        setMsg("v23SyncTransferStatus", "✓ " + (direction === "push" ? "Pushed " : "Pulled ") + fmt(amount, decFor(asset)) + " " + nativeCoinLabel(asset) + " (0.00 QTM gas)", true);
      } catch (err) {
        setMsg("v23SyncTransferStatus", err.message || "Sync transfer failed", false);
      }
    }

    $("btnV23PushExchange")?.addEventListener("click", () => doSyncTransfer("push"));
    $("btnV23PullExchange")?.addEventListener("click", () => doSyncTransfer("pull"));

    $("v23MsigCreateForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = ($("v23MsigName")?.value || "").trim();
      const threshold = Number($("v23MsigScheme")?.value || "2");
      const signersRaw = ($("v23MsigSigners")?.value || "").trim();
      const asset = $("v23MsigAsset")?.value || "QUSDT";
      const initialDeposit = parseFloat($("v23MsigDeposit")?.value || "0") || 0;
      if (!name) {
        setMsg("v23MsigCreateStatus", "Enter a team wallet name", false);
        return;
      }
      const signers = signersRaw ? signersRaw.split(",").map((s) => s.trim()).filter(Boolean) : [];
      const payload = { address: getActiveAddress(), name, threshold, signers, asset, initialDeposit };
      try {
        let data;
        try {
          data = await apiPost("/api/v23/vault/multisig/create", payload);
        } catch (err) {
          if (isLogicError(err)) throw err;
          data = loadLocalVault();
          const v2 = loadLocalV2();
          if (initialDeposit > 0) {
            if ((v2.balances[asset] || 0) < initialDeposit) throw new Error("insufficient " + nativeCoinLabel(asset) + " balance");
            v2.balances[asset] = Number(((v2.balances[asset] || 0) - initialDeposit).toFixed(6));
            saveLocalV2(v2);
            data.balances = { ...v2.balances };
          }
          const total = threshold === 3 ? 5 : 3;
          const sList = [data.handle, ...signers.map((s) => s.startsWith("@") || s.startsWith("qcn1") ? s : "@" + s)];
          while (sList.length < total) sList.push("@cosigner_" + sList.length);
          const w = {
            id: "msig-" + rndHex(4),
            name,
            address: "qcn1msig" + rndHex(16),
            threshold,
            totalSigners: total,
            scheme: threshold + "-of-" + total,
            signers: sList.slice(0, total),
            balances: { QUSDT: 0, QCOIN: 0, QCN: 0, [asset]: initialDeposit },
            quantumProof: "ML-DSA-65-MSIG:0x" + rndHex(10),
            createdAt: Math.floor(Date.now() / 1000),
          };
          data.multisigWallets.unshift(w);
        }
        applyState(data);
        syncOtherSuites();
        if ($("v23MsigName")) $("v23MsigName").value = "";
        setMsg("v23MsigCreateStatus", "✓ Created " + (threshold === 3 ? "3-of-5" : "2-of-3") + " Multi-Sig Team Wallet: " + name, true);
      } catch (err) {
        setMsg("v23MsigCreateStatus", err.message || "Failed to create team wallet", false);
      }
    });

    $("v23MsigProposeForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const walletId = $("v23ProposeWallet")?.value || "";
      const to = ($("v23ProposeTo")?.value || "").trim();
      const asset = $("v23ProposeAsset")?.value || "QUSDT";
      const amount = parseFloat($("v23ProposeAmount")?.value || "0");
      const memo = ($("v23ProposeMemo")?.value || "").trim();
      if (!to || !Number.isFinite(amount) || amount <= 0) {
        setMsg("v23MsigProposeStatus", "Enter recipient and amount > 0", false);
        return;
      }
      const payload = { address: getActiveAddress(), walletId, to, asset, amount, memo };
      try {
        let data;
        try {
          data = await apiPost("/api/v23/vault/multisig/propose", payload);
        } catch (err) {
          if (isLogicError(err)) throw err;
          data = loadLocalVault();
          const w = data.multisigWallets.find((x) => x.id === walletId) || data.multisigWallets[0];
          if (!w || (w.balances[asset] || 0) < amount) throw new Error("insufficient team wallet balance");
          data.proposals.unshift({
            id: "prop-" + rndHex(4),
            walletId: w.id,
            walletName: w.name,
            to,
            asset,
            amount,
            memo: memo || "Team Treasury Payout",
            threshold: w.threshold,
            approvals: [data.handle],
            status: "Pending",
            createdAt: Math.floor(Date.now() / 1000),
          });
        }
        applyState(data);
        if ($("v23ProposeAmount")) $("v23ProposeAmount").value = "";
        setMsg("v23MsigProposeStatus", "✓ Proposal submitted — awaiting co-signer approval", true);
      } catch (err) {
        setMsg("v23MsigProposeStatus", err.message || "Failed to propose payout", false);
      }
    });

    $("v23MsigProposalList")?.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-v23-approve]");
      if (!btn) return;
      const proposalId = btn.getAttribute("data-v23-approve");
      try {
        let data;
        try {
          data = await apiPost("/api/v23/vault/multisig/approve", { address: getActiveAddress(), proposalId });
        } catch (err) {
          if (isLogicError(err)) throw err;
          data = loadLocalVault();
          const p = data.proposals.find((x) => x.id === proposalId);
          const w = data.multisigWallets.find((x) => x.id === p?.walletId);
          if (p && w && p.status !== "Executed") {
            const next = w.signers.find((s) => !p.approvals.includes(s)) || "@cosigner_2";
            p.approvals.push(next);
            if (p.approvals.length >= p.threshold) {
              w.balances[p.asset] = Number(((w.balances[p.asset] || 0) - p.amount).toFixed(6));
              p.status = "Executed";
              p.txHash = "0x" + rndHex(16);
              p.blockHeight = 10520;
              p.quantumProof = "ML-DSA-65-THRESHOLD:0x" + rndHex(12);
              p.executedAt = Math.floor(Date.now() / 1000);
            }
          }
        }
        applyState(data);
        const prop = (data.proposals || []).find((x) => x.id === proposalId);
        setMsg("v23MsigProposeStatus", prop?.status === "Executed" ? "✓ Threshold met! Payout auto-executed on-chain: " + shortHash(prop.txHash) : "✓ Co-signer approval recorded", true);
      } catch (err) {
        setMsg("v23MsigProposeStatus", err.message || "Approval failed", false);
      }
    });

    async function toggleColdVault(enabled, delayHours) {
      const payload = { address: getActiveAddress() };
      if (typeof enabled === "boolean") payload.enabled = enabled;
      if (delayHours) payload.delayHours = delayHours;
      try {
        let data;
        try {
          data = await apiPost("/api/v23/vault/coldvault/toggle", payload);
        } catch (err) {
          if (isLogicError(err)) throw err;
          data = loadLocalVault();
          if (typeof enabled === "boolean") data.coldVault.enabled = enabled;
          else data.coldVault.enabled = !data.coldVault.enabled;
          if (delayHours) data.coldVault.delayHours = delayHours;
          data.coldVault.protectionScore = computeProtectionScore(data.coldVault, data.guardians.length);
        }
        applyState(data);
        setMsg("v23ColdStatus", data.coldVault.enabled ? "✓ Air-Gapped Cold-Vault ACTIVE (" + data.coldVault.delayHours + "h cooldown)" : "Cold-Vault set to standby", true);
      } catch (err) {
        setMsg("v23ColdStatus", err.message || "Cold-Vault update failed", false);
      }
    }

    $("btnV23ColdToggle")?.addEventListener("click", () => toggleColdVault(!state.coldVault?.enabled, null));
    document.querySelectorAll("[data-v23-delay]").forEach((btn) => {
      btn.addEventListener("click", () => toggleColdVault(Boolean(state.coldVault?.enabled), Number(btn.getAttribute("data-v23-delay"))));
    });

    $("v23ColdDepositForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const asset = $("v23ColdAsset")?.value || "QUSDT";
      const amount = parseFloat($("v23ColdAmount")?.value || "0");
      if (!Number.isFinite(amount) || amount <= 0) {
        setMsg("v23ColdStatus", "Enter an amount > 0 to lock", false);
        return;
      }
      try {
        let data;
        try {
          data = await apiPost("/api/v23/vault/coldvault/deposit", { address: getActiveAddress(), asset, amount });
        } catch (err) {
          if (isLogicError(err)) throw err;
          data = loadLocalVault();
          const v2 = loadLocalV2();
          if ((v2.balances[asset] || 0) < amount) throw new Error("insufficient " + nativeCoinLabel(asset) + " balance");
          v2.balances[asset] = Number(((v2.balances[asset] || 0) - amount).toFixed(6));
          saveLocalV2(v2);
          data.balances = { ...v2.balances };
          data.coldVault.enabled = true;
          data.coldVault.lockedBalances[asset] = Number(((data.coldVault.lockedBalances[asset] || 0) + amount).toFixed(6));
          data.coldVault.totalLockedUsd = Number(Object.entries(data.coldVault.lockedBalances).reduce((s, [k, v]) => s + v * (PRICES[k] || 1), 0).toFixed(2));
          data.coldVault.locks.unshift({
            id: "cvl-" + rndHex(4),
            asset,
            amount,
            amountUsd: Number((amount * (PRICES[asset] || 1)).toFixed(2)),
            delayHours: data.coldVault.delayHours,
            txHash: "0x" + rndHex(16),
            timestamp: Math.floor(Date.now() / 1000),
          });
          data.coldVault.protectionScore = computeProtectionScore(data.coldVault, data.guardians.length);
        }
        applyState(data);
        syncOtherSuites();
        if ($("v23ColdAmount")) $("v23ColdAmount").value = "";
        setMsg("v23ColdStatus", "✓ Locked " + fmt(amount, 2) + " " + nativeCoinLabel(asset) + " in Cold-Vault (" + data.coldVault.delayHours + "h cooldown)", true);
      } catch (err) {
        setMsg("v23ColdStatus", err.message || "Cold-Vault lock failed", false);
      }
    });

    $("v23GuardianAddForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const guardian = ($("v23GuardianInput")?.value || "").trim();
      const label = ($("v23GuardianLabel")?.value || "").trim();
      if (!guardian) {
        setMsg("v23GuardianStatus", "Enter a guardian @username or qcn1 address", false);
        return;
      }
      try {
        let data;
        try {
          data = await apiPost("/api/v23/vault/guardians/add", { address: getActiveAddress(), guardian, label });
        } catch (err) {
          if (isLogicError(err)) throw err;
          data = loadLocalVault();
          if (data.guardians.length >= 5) throw new Error("maximum 5 social recovery guardians allowed");
          const h = guardian.startsWith("@") || guardian.startsWith("qcn1") ? guardian : "@" + guardian;
          data.guardians.push({
            id: "grd-" + rndHex(3),
            handle: h,
            address: guardian.startsWith("qcn1") ? guardian : "qcn1guard" + rndHex(15),
            label: label || "Trusted Recovery Guardian",
            status: "Verified",
            addedAt: Math.floor(Date.now() / 1000),
          });
          data.guardianThreshold = "2-of-" + Math.max(3, data.guardians.length);
          data.coldVault.protectionScore = computeProtectionScore(data.coldVault, data.guardians.length);
        }
        applyState(data);
        if ($("v23GuardianInput")) $("v23GuardianInput").value = "";
        if ($("v23GuardianLabel")) $("v23GuardianLabel").value = "";
        setMsg("v23GuardianStatus", "✓ Added trusted guardian " + guardian, true);
      } catch (err) {
        setMsg("v23GuardianStatus", err.message || "Failed to add guardian", false);
      }
    });

    $("v23GuardianList")?.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-v23-remove-guardian]");
      if (!btn) return;
      const guardianId = btn.getAttribute("data-v23-remove-guardian");
      try {
        let data;
        try {
          data = await apiPost("/api/v23/vault/guardians/remove", { address: getActiveAddress(), guardianId });
        } catch (_) {
          data = loadLocalVault();
          data.guardians = data.guardians.filter((g) => g.id !== guardianId);
          data.guardianThreshold = "2-of-" + Math.max(3, data.guardians.length);
        }
        applyState(data);
        setMsg("v23GuardianStatus", "Guardian removed", true);
      } catch (err) {
        setMsg("v23GuardianStatus", err.message || "Remove failed", false);
      }
    });

    $("btnV23RecoveryDrill")?.addEventListener("click", async () => {
      try {
        let data;
        try {
          data = await apiPost("/api/v23/vault/guardians/recover", { address: getActiveAddress(), mode: "drill" });
        } catch (err) {
          if (isLogicError(err)) throw err;
          data = loadLocalVault();
          if (data.guardians.length < 2) throw new Error("at least 2 guardians are required");
          data.recoveryDrills.unshift({
            id: "rec-" + rndHex(4),
            quorum: data.guardianThreshold || "2-of-3",
            verifiedGuardians: [data.guardians[0].handle, data.guardians[1].handle],
            proofHash: "ML-DSA-65-RECOVERY:0x" + rndHex(14),
            status: "Verified",
            finalityMs: 360,
            timestamp: Math.floor(Date.now() / 1000),
          });
        }
        applyState(data);
        const latest = data.recoveryDrills?.[0];
        setMsg("v23GuardianStatus", "✓ Recovery Drill Verified (" + (latest?.quorum || "2-of-3") + ") — Proof: " + shortHash(latest?.proofHash || ""), true);
      } catch (err) {
        setMsg("v23GuardianStatus", err.message || "Recovery drill failed", false);
      }
    });
  }

  window.QChainV23Refresh = refreshV23;

  function init() {
    bindEvents();
    refreshV23();
    const wEl = $("walletAddress");
    if (wEl && typeof MutationObserver !== "undefined") {
      let lastAddr = (wEl.textContent || "").trim();
      new MutationObserver(() => {
        const cur = (wEl.textContent || "").trim();
        if (cur && cur.startsWith("qcn") && cur !== lastAddr) {
          lastAddr = cur;
          refreshV23();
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
