/* QChain Wallet v2.9.1 — Daily Checklist, Staking Yield Calculator, Tx Filter/CSV Export */
(() => {
  const $ = (id) => document.getElementById(id);
  const LS_MISSIONS = "qchain_daily_missions_v1";

  const MISSIONS = [
    { id: "mine", title: "Daily Mining Check-In", desc: "Claim your daily QTM mining reward", icon: "⛏" },
    { id: "tx", title: "Active QTM User", desc: "Send QTM or claim the testnet faucet", icon: "⚡" },
    { id: "yield", title: "Grow Your Stack", desc: "Stake QTM or buy a mining boost in Shop", icon: "🔒" },
    { id: "refer", title: "Invite a Miner", desc: "Copy or share your QTM referral code", icon: "🤝" },
  ];

  const POOL_CALC_META = {
    "flexible-7d": { name: "Flexible / 7-Day", days: 7, apy: 12 },
    "quantum-30d": { name: "30-Day Yield", days: 30, apy: 24 },
    "quantum-90d": { name: "90-Day Quantum Lock", days: 90, apy: 42 },
    "quantum-180d": { name: "180-Day Quantum Vault", days: 180, apy: 55 },
  };

  let allWalletTxs = [];
  let activeWalletAddr = "";
  let txFilter = "all";
  let txSearch = "";

  function todayUtcKey() {
    return new Date().toISOString().slice(0, 10);
  }

  function loadMissionStore() {
    try { return JSON.parse(localStorage.getItem(LS_MISSIONS) || "{}"); } catch { return {}; }
  }

  function saveMissionStore(store) {
    try { localStorage.setItem(LS_MISSIONS, JSON.stringify(store)); } catch {}
  }

  function getAddrDayState(addr) {
    const store = loadMissionStore();
    const key = (addr || "default") + ":" + todayUtcKey();
    if (!store[key]) store[key] = { completed: {}, claimed: {}, totalBonusQtm: 0 };
    const totalKey = (addr || "default") + ":lifetimeBonusQtm";
    return { store, key, day: store[key], totalKey, lifetimeBonus: Number(store[totalKey] || 0) };
  }

  function esc(s) {
    return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // ==================== 1. DAILY MISSIONS & REWARDS ====================
  function renderMissions(addr) {
    if (addr) activeWalletAddr = addr;
    const { day } = getAddrDayState(activeWalletAddr);
    const doneCount = MISSIONS.filter((m) => !!day.completed[m.id]).length;
    const pct = Math.round((doneCount / MISSIONS.length) * 100);

    const pill = $("walletMissionPill");
    if (pill) pill.textContent = `Daily tasks: ${doneCount}/${MISSIONS.length}`;

    const countEl = $("missionsProgressLabel");
    if (countEl) countEl.textContent = `${doneCount} / ${MISSIONS.length} Completed`;
    const bar = $("missionsProgressBar");
    if (bar) bar.style.width = pct + "%";

    const list = $("dailyMissionsList");
    if (!list) return;
    list.innerHTML = MISSIONS.map((m) => {
      const done = !!day.completed[m.id];
      const actionHtml = done ? '<span class="tag tag-mine">✓ Done</span>' : '<span class="tag">To do</span>';
      return `<div class="mission-row ${done ? "mission-done" : ""}">
        <div class="mission-left">
          <span class="mission-icon">${m.icon}</span>
          <div>
            <div class="mission-title">${esc(m.title)}</div>
            <div class="list-sub">${esc(m.desc)}</div>
          </div>
        </div>
        <div class="mission-right">${actionHtml}</div>
      </div>`;
    }).join("");

  }

  function recordMission(missionId, addr) {
    if (addr) activeWalletAddr = addr;
    const { store, key, day } = getAddrDayState(activeWalletAddr);
    if (!day.completed[missionId]) {
      day.completed[missionId] = Date.now();
      store[key] = day;
      saveMissionStore(store);
    }
    renderMissions(activeWalletAddr);
  }

  // ==================== 2. TRANSACTION HISTORY FILTER, SEARCH & CSV EXPORT ====================
  function txCategory(tx) {
    const t = tx.type || "";
    if (t === "shop_purchase" || t === "shop" || /^QTM Shop(?: Purchase)?:/.test(tx.memo || "")) return "shop";
    if (t === "mining_reward" || t === "referral_bonus") return "mined";
    if (t === "stake" || t === "stake_reward" || t === "unstake") return "staking";
    
    if (tx.to === activeWalletAddr) return "received";
    return "sent";
  }

  function getFilteredTxs() {
    const q = txSearch.trim().toLowerCase();
    return allWalletTxs.filter((tx) => {
      if (txFilter !== "all" && txCategory(tx) !== txFilter) return false;
      if (q) {
        const hay = `${tx.hash || ""} ${tx.from || ""} ${tx.to || ""} ${tx.memo || ""} ${tx.type || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderFilteredWalletTxs() {
    const list = $("walletHistoryList");
    if (!list) return;
    const filtered = getFilteredTxs();
    const countEl = $("txFilterCount");
    if (countEl) countEl.textContent = `${filtered.length} of ${allWalletTxs.length}`;
    if (!allWalletTxs.length) {
      list.innerHTML = '<div class="empty-state">No transactions yet. Claim Daily Mining or Testnet Faucet to start!</div>';
      return;
    }
    if (!filtered.length) {
      list.innerHTML = '<div class="empty-state">No transactions match your current filter or search.</div>';
      return;
    }
    const labels = {
      mining_reward: "MINING", faucet: "FAUCET", referral_bonus: "REFERRAL",
      stake: "STAKE", stake_reward: "YIELD", unstake: "UNSTAKE", swap: "SWAP", shop_purchase: "SHOP",
    };
    const shortAddr = (a) => (a && a.length > 16 ? a.slice(0, 10) + "..." + a.slice(-6) : a || "—");
    list.innerHTML = filtered.slice(0, 50).map((tx) => {
      const isIn = tx.to === activeWalletAddr;
      const typeLabel = txCategory(tx) === "shop" ? "SHOP" : labels[tx.type] || (isIn ? "RECEIVED" : "SENT");
      const tagClass = (tx.type === "mining_reward" || tx.type === "referral_bonus" || tx.type === "stake_reward") ? "tag tag-mine" : tx.type === "faucet" ? "tag tag-faucet" : "tag";
      const counterparty = isIn ? "From " + shortAddr(tx.from) : "To " + shortAddr(tx.to);
      const memo = typeof tx.memo === "string" ? tx.memo.replace(/\bQCN\b/g, "QTM") : "";
      const amt = Number(tx.amountQcn || 0).toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
      return `<div class="list-item">
        <div class="list-left">
          <div class="list-title"><span class="${tagClass}">${typeLabel}</span> <span>${esc(memo || counterparty)}</span></div>
          <div class="list-sub">Block #${tx.blockHeight || 0} · ${shortAddr(tx.hash)}</div>
        </div>
        <div class="list-right">
          <div class="${isIn ? "amt-in" : "amt-out"}">${isIn ? "+" : "-"}${amt} QTM</div>
          <div class="list-sub">${new Date(tx.timestamp || Date.now()).toLocaleTimeString()}</div>
        </div>
      </div>`;
    }).join("");
  }

  function csvCell(v) {
    const s = String(v == null ? "" : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  async function exportTxsCsv() {
    const rows = getFilteredTxs();
    const status = $("txExportStatus");
    if (!rows.length) {
      if (status) { status.textContent = "No transactions to export."; status.className = "status-msg err"; }
      return;
    }
    const header = ["Timestamp", "Type", "Direction", "Amount_QTM", "From", "To", "Memo", "Block", "TxHash"];
    const lines = [header.join(",")].concat(rows.map((tx) => {
      const isIn = tx.to === activeWalletAddr;
      return [
        new Date(tx.timestamp || Date.now()).toISOString(),
        tx.type || (isIn ? "received" : "sent"),
        isIn ? "IN" : "OUT",
        Number(tx.amountQcn || 0).toFixed(4),
        tx.from || "",
        tx.to || "",
        (tx.memo || "").replace(/\bQCN\b/g, "QTM"),
        tx.blockHeight || 0,
        tx.hash || "",
      ].map(csvCell).join(",");
    }));
    const csvText = lines.join("\n");
    try {
      const filename = "qchain-qtm-history-" + todayUtcKey() + ".csv";
      if (nativeFiles()) {
        const saved = await saveNativeFile(filename, "text/csv", csvText);
        if (status) {
          status.textContent = saved ? "✓ Saved " + rows.length + " transaction(s) to CSV." : "Export cancelled.";
          status.className = saved ? "status-msg ok" : "status-msg";
        }
        return;
      }
      const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (status) {
        status.textContent = "✓ Exported " + rows.length + " transaction(s) to CSV!";
        status.className = "status-msg ok";
      }
    } catch (e) {
      if (status) {
        status.textContent = e.message || "Could not export transactions.";
        status.className = "status-msg err";
      }
    }
  }

  function nativeFiles() {
    const c = window.Capacitor;
    return c && c.isNativePlatform && c.isNativePlatform() && c.Plugins && c.Plugins.QcoinNative || null;
  }
  async function saveNativeFile(filename, mimeType, content) {
    const plugin = nativeFiles();
    if (!plugin || !plugin.saveFile) throw new Error("File saving is unavailable on this device.");
    const result = await plugin.saveFile({ filename, mimeType, content });
    return !!result.saved;
  }

  // ==================== 3. LIVE STAKING YIELD CALCULATOR ====================
  function updateStakingCalculator() {
    const selectedCard = document.querySelector("#stakePoolsGrid .pool-card.selected");
    const poolId = selectedCard ? selectedCard.dataset.pool : "flexible-7d";
    const meta = POOL_CALC_META[poolId] || POOL_CALC_META["flexible-7d"];
    const amtInput = $("stakeAmountInput");
    const amt = Math.max(0, parseFloat(amtInput && amtInput.value ? amtInput.value : "0") || 0);
    const daily = amt * (meta.apy / 100) / 365;
    const monthly = daily * 30;
    const term = daily * meta.days;
    const elDaily = $("calcDailyYield");
    const elMonth = $("calcMonthlyYield");
    const elTerm = $("calcTermYield");
    const elTermLbl = $("calcTermLabel");
    if (elDaily) elDaily.textContent = `+${daily.toFixed(4)} QTM`;
    if (elMonth) elMonth.textContent = `+${monthly.toFixed(3)} QTM`;
    if (elTerm) elTerm.textContent = `+${term.toFixed(2)} QTM`;
    if (elTermLbl) elTermLbl.textContent = `${meta.days}-Day Term (${meta.apy}% APY)`;
  }

  function init() {
    // Wire Tx Filter Chips & Search & CSV Export
    document.querySelectorAll("#txFilterBar .tx-filter-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        txFilter = btn.dataset.txFilter || "all";
        document.querySelectorAll("#txFilterBar .tx-filter-chip").forEach((b) => b.classList.toggle("active", b === btn));
        renderFilteredWalletTxs();
      });
    });
    const searchEl = $("txSearchInput");
    if (searchEl) {
      searchEl.addEventListener("input", () => {
        txSearch = searchEl.value || "";
        renderFilteredWalletTxs();
      });
    }
    const expBtn = $("btnExportTxCsv");
    if (expBtn) expBtn.addEventListener("click", exportTxsCsv);

    // Wire Wallet mission pill -> opens Mine tab scrolled to missions
    const pill = $("walletMissionPill");
    if (pill) {
      pill.addEventListener("click", () => {
        if (window.QChainCore && window.QChainCore.switchTab) window.QChainCore.switchTab("mine");
        setTimeout(() => { const el = $("dailyMissionsCard"); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); }, 150);
      });
    }

    // Wire Live Staking Yield Calculator
    const stakeInput = $("stakeAmountInput");
    if (stakeInput) stakeInput.addEventListener("input", updateStakingCalculator);
    document.querySelectorAll("#stakePoolsGrid .pool-card").forEach((card) => {
      card.addEventListener("click", () => setTimeout(updateStakingCalculator, 20));
    });
    document.querySelectorAll(".stake-pct-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        const balTxt = ($("stakeSpendableBal") && $("stakeSpendableBal").textContent) || "0";
        const bal = parseFloat(balTxt.replace(/[^0-9.]/g, "")) || 0;
        const pct = parseFloat(chip.dataset.pct || "0");
        if (stakeInput && bal > 0 && pct > 0) {
          stakeInput.value = Math.max(0, Math.floor(bal * pct * 100) / 100).toFixed(2);
          updateStakingCalculator();
        }
      });
    });

    updateStakingCalculator();
    renderMissions("");
  }

  window.QChainV29 = {
    onWalletTxs(addr, txs) {
      activeWalletAddr = addr || activeWalletAddr;
      allWalletTxs = Array.isArray(txs) ? txs : [];
      renderFilteredWalletTxs();
      renderMissions(activeWalletAddr);
    },
    recordMission,
    renderMissions,
    updateStakingCalculator,
    nativeFiles,
    saveNativeFile,
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
