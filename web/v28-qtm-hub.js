/* QChain Wallet v2.8.0 — Quantum Coin (QTM) Shop, Network Switcher, Halving Countdown & AI/Quantum Security Scanner */
(() => {
  const $ = (id) => document.getElementById(id);

  const SHOP_CATALOG = [
    { id: "turbo-24h", name: "Quantum Turbo +50%", desc: "+50% QTM mining rate for 24 hours", costQtm: 15, boostPct: 50, durationSec: 24 * 3600, permanent: false, icon: "⚡" },
    { id: "overclock-72h", name: "Overclock Rig +100%", desc: "+100% QTM mining rate for 72 hours", costQtm: 40, boostPct: 100, durationSec: 72 * 3600, permanent: false, icon: "🔥" },
    { id: "quantum-core-7d", name: "Quantum Core +150%", desc: "+150% QTM mining rate for 7 days", costQtm: 90, boostPct: 150, durationSec: 7 * 24 * 3600, permanent: false, icon: "💎" },
    { id: "streak-shield-7d", name: "Streak Shield (7d)", desc: "Extends daily mining streak grace window from 48h to 72h for 7 days", costQtm: 25, boostPct: 0, durationSec: 7 * 24 * 3600, permanent: false, icon: "🛡" },
    { id: "pioneer-badge", name: "Quantum Pioneer Badge", desc: "Permanent Quantum Pioneer badge on the QTM Leaderboard", costQtm: 50, boostPct: 0, durationSec: 0, permanent: true, icon: "🏆" },
  ];

  // Inject compact mobile-friendly styles (360px - 412px tested)
  const style = document.createElement("style");
  style.textContent = `
    .pill-net-soon { background: rgba(255, 193, 7, 0.14); color: #ffd54f; border: 1px solid rgba(255, 193, 7, 0.35); cursor: pointer; font-weight: 700; }
    .pill-net-soon .dot { background: #ffd54f; }
    .qtm-net-banner { border: 1px solid rgba(0, 229, 255, 0.25); background: linear-gradient(135deg, rgba(0,229,255,0.06), rgba(124,77,255,0.08)); }
    .qtm-net-row { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; }
    .qtm-net-title { font-size: 14px; font-weight: 700; margin-bottom: 3px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .qtm-badge-sym { display: inline-block; padding: 2px 7px; border-radius: 6px; background: linear-gradient(135deg,#00e5ff,#7c4dff); color: #050811; font-weight: 900; font-size: 11px; letter-spacing: 0.5px; }
    .qtm-net-pills { display: flex; gap: 6px; flex-wrap: wrap; }
    .qtm-net-opt { background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.12); color: #cbd5e1; }
    .qtm-net-opt.active { background: rgba(0,229,255,0.16); border-color: rgba(0,229,255,0.5); color: #00e5ff; }
    .qtm-net-opt.locked { opacity: 0.85; border-style: dashed; }
    .qtm-halving-box { background: rgba(0,229,255,0.06); border: 1px solid rgba(0,229,255,0.2); border-radius: 10px; padding: 10px 12px; margin-bottom: 12px; }
    .qtm-halving-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
    .qtm-halving-grid strong { display: block; font-size: 12.5px; color: #00e5ff; margin-top: 2px; }
    .qtm-your-rank { background: rgba(124,77,255,0.12); border: 1px solid rgba(124,77,255,0.35); border-radius: 8px; padding: 8px 12px; font-size: 12.5px; margin-bottom: 10px; color: #e2e8f0; }
    .qtm-shop-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 12px; }
    .qtm-shop-card { background: var(--card, #111827); border: 1px solid rgba(255,255,255,0.08); border-radius: 12px; padding: 14px; display: flex; flex-direction: column; justify-content: space-between; gap: 10px; }
    .qtm-shop-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
    .qtm-shop-title { font-weight: 800; font-size: 14px; }
    .qtm-shop-price { font-weight: 800; color: #00e5ff; font-size: 13px; white-space: nowrap; }
    .qtm-sec-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
    .qtm-sec-item { background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 10px 12px; }
    .qtm-sec-top { display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 4px; font-size: 13px; }
    .qtm-sec-item p { margin: 0; font-size: 11.5px; line-height: 1.4; }
    @media (max-width: 480px) {
      .qtm-halving-grid { grid-template-columns: 1fr; gap: 6px; }
      .qtm-shop-grid, .qtm-sec-grid { grid-template-columns: 1fr; }
    }
  `;
  document.head.appendChild(style);

  let buyInFlight = false;

  function fmtDur(ms) {
    if (ms <= 0) return "Expired";
    const s = Math.floor(ms / 1000);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (d > 0) return `${d}d ${h}h ${m}m`;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  }

  function updateHalvingCountdown() {
    const el = $("mineHalvingCountdown");
    if (!el || !window.QChainCore) return;
    const st = window.QChainCore.getMiningStatus();
    if (st && st.nextHalvingAt) {
      const rem = Math.max(0, st.nextHalvingAt - Date.now());
      el.textContent = fmtDur(rem);
    }
  }

  function openMainnetModal() {
    const m = $("mainnetSoonModal");
    if (m) m.classList.remove("hidden");
  }
  function closeMainnetModal() {
    const m = $("mainnetSoonModal");
    if (m) m.classList.add("hidden");
  }

  function wireNetworkSwitcher() {
    const btnTop = $("btnNetworkSwitch");
    if (btnTop) btnTop.addEventListener("click", openMainnetModal);
    document.querySelectorAll("[data-net-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.dataset.netMode === "mainnet") {
          openMainnetModal();
        }
      });
    });
    if ($("btnCloseMainnetModal")) $("btnCloseMainnetModal").addEventListener("click", closeMainnetModal);
    if ($("btnStayTestnet")) $("btnStayTestnet").addEventListener("click", closeMainnetModal);
  }

  async function loadShopInventory() {
    const core = window.QChainCore;
    if (!core) return null;
    const w = core.getWallet();
    if (!w) return null;
    try {
      return await core.apiFetch("/api/shop/inventory?address=" + encodeURIComponent(w.address));
    } catch {
      const s = core.loadLocalState();
      const now = Date.now();
      const eff = core.getLocalShopEffects(s, w.address, now);
      const hist = ((s.shopPurchases && s.shopPurchases[w.address]) || []).map((p) => ({
        ...p,
        active: Boolean(p.permanent || (p.expiresAt && p.expiresAt > now)),
      }));
      return {
        address: w.address,
        activeBoostPct: eff.boostPct,
        activeMultiplier: eff.multiplier,
        hasStreakShield: eff.hasStreakShield,
        hasPioneerBadge: eff.hasPioneerBadge,
        activePurchases: eff.active,
        history: hist,
      };
    }
  }

  function localBuyShopItem(item) {
    const core = window.QChainCore;
    const w = core.getWallet();
    if (!w) throw new Error("Sign in first to purchase from the QTM Shop.");
    const s = core.loadLocalState();
    const bal = Number(s.balances[w.address] || 0);
    s.shopPurchases = s.shopPurchases || {};
    const list = s.shopPurchases[w.address] || [];
    if (item.permanent && list.some((p) => p.itemId === item.id)) {
      throw new Error("You already own " + item.name);
    }
    if (bal < item.costQtm) {
      throw new Error("Insufficient QTM balance (need " + item.costQtm + " QTM, have " + core.fmtNum(bal, 2) + " QTM)");
    }
    // Single atomic deduction; return spent QTM to the 4B Mining Pool (preserves 10B cap)
    s.balances[w.address] = Number((bal - item.costQtm).toFixed(6));
    s.poolDistributedQtm = Math.max(0, Number(((s.poolDistributedQtm || 0) - item.costQtm).toFixed(6)));
    const now = Date.now();
    const purchase = {
      id: "shop_" + now + "_" + item.id,
      itemId: item.id,
      itemName: item.name,
      costQtm: item.costQtm,
      boostPct: item.boostPct,
      purchasedAt: now,
      expiresAt: item.permanent ? 0 : now + item.durationSec * 1000,
      permanent: item.permanent,
      active: true,
    };
    list.unshift(purchase);
    s.shopPurchases[w.address] = list;
    s.height += 1;
    s.totalTxs += 1;
    s.txs.unshift({
      hash: core.randomHex(32),
      from: w.address,
      to: "qcn1000000000000000000000000000000000000mine",
      amountQcn: item.costQtm,
      feeQcn: 0,
      type: "shop_purchase",
      memo: "QTM Shop: " + item.name,
      timestamp: now,
      blockHeight: s.height,
      status: "finalized",
    });
    core.saveLocalState(s);
    return purchase;
  }

  async function buyShopItem(itemId) {
    if (buyInFlight || !window.QChainCore) return;
    const item = SHOP_CATALOG.find((x) => x.id === itemId);
    if (!item) return;
    buyInFlight = true;
    const core = window.QChainCore;
    core.setStatus("shopStatusMsg", "Purchasing " + item.name + "...", true);
    try {
      try {
        // Authenticated + ML-DSA-65 device-signed call — NEVER sends privateKeyHex over the wire!
        const w = core.getWallet();
        if (!w || !w.privateKeyHex) throw new Error("Unlock your device wallet first.");
        const proof = await window.QChainSigner.signAction(
          w.privateKeyHex,
          (ts, nonce) => `shop-buy|${w.address}|${item.id}|${ts}|${nonce}`
        );
        await core.apiFetch("/api/shop/buy", {
          method: "POST",
          body: JSON.stringify({
            itemId: item.id,
            publicKeyHex: proof.publicKeyHex,
            timestamp: proof.timestamp,
            actionNonce: proof.actionNonce,
            signatureHex: proof.signatureHex,
          }),
        });
      } catch (e) {
        if (!(localStorage.getItem("qchain_auth_token_v1") || "").startsWith("local_")) {
          throw e;
        }
        localBuyShopItem(item);
      }
      if (window.QChainV29) window.QChainV29.recordMission("yield", core.getWallet().address);
      core.setStatus("shopStatusMsg", "✓ Purchased " + item.name + " for " + item.costQtm + " QTM!", true);
      await core.refreshAll();
      await renderShop();
    } catch (err) {
      core.setStatus("shopStatusMsg", err.message || "Purchase failed", false);
    } finally {
      buyInFlight = false;
    }
  }

  async function renderShop() {
    const core = window.QChainCore;
    const grid = $("shopCatalogGrid");
    if (!core || !grid) return;
    const acct = core.getAccount() || { balanceQcn: 0 };
    const inv = await loadShopInventory();

    if ($("shopBalanceBadge")) $("shopBalanceBadge").textContent = "Balance: " + core.fmtNum(acct.balanceQcn || 0, 2) + " QTM";
    if ($("shopActiveBoost") && inv) $("shopActiveBoost").textContent = `+${Math.round(inv.activeBoostPct || 0)}% (${Number(inv.activeMultiplier || 1).toFixed(2)}x)`;
    if ($("shopStreakShield") && inv) $("shopStreakShield").textContent = inv.hasStreakShield ? "Active (72h grace)" : "Inactive";
    if ($("shopPioneerBadge") && inv) $("shopPioneerBadge").textContent = inv.hasPioneerBadge ? "⚡ Owned" : "Not Owned";

    grid.innerHTML = SHOP_CATALOG.map((item) => {
      const ownedPerm = Boolean(item.permanent && inv && inv.hasPioneerBadge);
      return `
        <div class="qtm-shop-card">
          <div>
            <div class="qtm-shop-head">
              <div class="qtm-shop-title">${item.icon} ${item.name}</div>
              <div class="qtm-shop-price">${item.costQtm} QTM</div>
            </div>
            <p class="muted" style="font-size:12px;margin:6px 0 0;">${item.desc}</p>
          </div>
          <button type="button" class="btn btn-primary btn-sm qtm-buy-btn" data-shop-id="${item.id}" ${ownedPerm ? "disabled" : ""}>
            ${ownedPerm ? "✓ Owned" : "Buy for " + item.costQtm + " QTM"}
          </button>
        </div>
      `;
    }).join("");

    grid.querySelectorAll(".qtm-buy-btn").forEach((b) => {
      b.addEventListener("click", () => buyShopItem(b.dataset.shopId));
    });

    const histBox = $("shopHistoryList");
    if (histBox && inv) {
      const hist = inv.history || [];
      if (!hist.length) {
        histBox.innerHTML = '<div class="empty-state">No shop purchases yet. Buy a boost above to accelerate your QTM mining!</div>';
      } else {
        const now = Date.now();
        histBox.innerHTML = hist.map((p) => {
          const status = p.permanent ? "Permanent" : (p.expiresAt > now ? "Active · " + fmtDur(p.expiresAt - now) + " left" : "Expired");
          const tagCls = (p.permanent || p.expiresAt > now) ? "tag tag-mine" : "tag";
          return `
            <div class="list-item">
              <div class="list-left">
                <div class="list-title">${p.itemName} <span class="${tagCls}">${status}</span></div>
                <div class="list-sub">Purchased ${new Date(p.purchasedAt).toLocaleString()}</div>
              </div>
              <div class="list-right"><div class="amt-out">-${core.fmtNum(p.costQtm, 0)} QTM</div></div>
            </div>
          `;
        }).join("");
      }
    }
  }

  function wireSecurityScanner() {
    const btn = $("btnSecCheckAddr");
    if (!btn) return;
    btn.addEventListener("click", async () => {
      const core = window.QChainCore;
      if (!core) return;
      const to = ($("secCheckAddrInput").value || "").trim();
      const w = core.getWallet();
      if (!to) {
        core.setStatus("secCheckResult", "Enter a qcn1... address to scan.", false);
        return;
      }
      let rep = null;
      try {
        rep = await core.apiFetch("/api/security/check-tx", {
          method: "POST",
          body: JSON.stringify({ from: w ? w.address : "", to, amountQtm: 1 }),
        });
      } catch {
        rep = core.assessTxRiskLocal(w ? w.address : "", to, 1);
      }
      if (rep.blocked || rep.riskLevel === "high") {
        core.setStatus("secCheckResult", "⚠ RISK (" + rep.riskLevel.toUpperCase() + "): " + (rep.reasons || []).join("; "), false);
      } else if (rep.riskLevel === "medium") {
        core.setStatus("secCheckResult", "⚠ CAUTION (MEDIUM): " + (rep.reasons || []).join("; "), false);
      } else {
        core.setStatus("secCheckResult", "✓ Low risk — valid qcn1 address, not on phishing blocklist.", true);
      }
    });
  }

  // Boot v2.8.0 Hub
  window.addEventListener("DOMContentLoaded", () => {
    wireNetworkSwitcher();
    wireSecurityScanner();
    if ($("btnRefreshShop")) $("btnRefreshShop").addEventListener("click", renderShop);
    document.querySelectorAll('[data-tab="shop"]').forEach((el) => {
      el.addEventListener("click", () => setTimeout(renderShop, 50));
    });
    setTimeout(renderShop, 600);
    setInterval(updateHalvingCountdown, 1000);
  });

  window.QChainV28Hub = { renderShop, buyShopItem, updateHalvingCountdown };
})();
