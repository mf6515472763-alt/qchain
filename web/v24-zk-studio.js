/* QCOIN Chain v2.4.0 — ZK-Privacy Shield & Smart Contract Studio.
 * Connects to /api/v24/zk/* and /api/v24/studio/* on the Go L1 node with full offline localStorage fallback synced to v2-suite.js.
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
  const LS_V24_ZK = "qchain_v24_zk_state";
  const LS_V24_STUDIO = "qchain_v24_studio_state";
  const DEFAULT_MOBILE_NODE = "https://qchain-node.onrender.com";

  const PRICES = { QUSDT: 1.0, QCOIN: 1.25, QCN: 0.48 };
  const DEFAULT_BALANCES = {
    QCN: 2400.0, QCOIN: 1250.0, QUSDT: 1500.0, qBTC: 0.025, qETH: 0.65,
    qSOL: 12.0, qBNB: 1.5, qXAU: 0.4, qTBILL: 500.0, qPROP: 2.0, qIPO: 3.0,
  };

  const OFFLINE_TEMPLATES = [
    {
      id: "qrc20",
      name: "QRC-20 Token",
      category: "Fungible Token",
      badge: "0-Gas QRC-20",
      description: "Post-quantum native QRC-20 fungible token with instant mint, burn, and 0-gas transfers.",
      defaultParams: { symbol: "QGOLD", initialSupply: "1000000" },
      code: `// SPDX-License-Identifier: MIT
pragma qchain ^0.8.28;

contract QRC20Token {
    string public name;
    string public symbol;
    uint256 public totalSupply;
    mapping(address => uint256) public balances;

    function mint(address to, uint256 amount) external returns (uint256) {
        totalSupply += amount;
        balances[to] += amount;
        return totalSupply;
    }
}`,
      abi: [
        { name: "totalSupply", mutability: "read", description: "Read current circulating total supply", inputs: [] },
        { name: "balanceOf", mutability: "read", description: "Read token balance for an address", inputs: [{ name: "account", type: "address", placeholder: "qcn1... or owner" }] },
        { name: "mint", mutability: "write", description: "Mint new QRC-20 tokens to a recipient", inputs: [{ name: "to", type: "address", placeholder: "qcn1... or @user" }, { name: "amount", type: "uint256", placeholder: "25000" }] },
        { name: "transfer", mutability: "write", description: "Transfer tokens with 0.00 QTM gas", inputs: [{ name: "to", type: "address", placeholder: "@merchant" }, { name: "amount", type: "uint256", placeholder: "500" }] },
        { name: "burn", mutability: "write", description: "Burn tokens from caller balance", inputs: [{ name: "amount", type: "uint256", placeholder: "1000" }] },
      ],
    },
    {
      id: "rwa_vault",
      name: "RWA Yield Vault",
      category: "Real-World Assets",
      badge: "5.25%–9.5% APY",
      description: "Tokenized Treasury & Gold yield vault with automated APY accrual and instant redemption.",
      defaultParams: { underlying: "qXAU", apyPct: "8.5" },
      code: `// SPDX-License-Identifier: MIT
pragma qchain ^0.8.28;

contract RWAYieldVault {
    string public underlying;
    uint256 public apyBps;
    uint256 public totalDeposited;
    uint256 public accruedYield;
}`,
      abi: [
        { name: "getVaultInfo", mutability: "read", description: "Read vault TVL, APY, and accrued yield", inputs: [] },
        { name: "deposit", mutability: "write", description: "Deposit RWA principal into the vault", inputs: [{ name: "amount", type: "uint256", placeholder: "10000" }] },
        { name: "accrueYield", mutability: "write", description: "Distribute monthly RWA coupon yield", inputs: [] },
        { name: "redeem", mutability: "write", description: "Redeem deposited principal from vault", inputs: [{ name: "amount", type: "uint256", placeholder: "2500" }] },
      ],
    },
    {
      id: "escrow",
      name: "Zero-Gas Escrow",
      category: "Payments & P2P",
      badge: "Proton 0-Gas",
      description: "Trustless P2P & OTC escrow contract with instant 0.4s settlement and zero gas fees.",
      defaultParams: { beneficiary: "@merchant", asset: "QUSDT" },
      code: `// SPDX-License-Identifier: MIT
pragma qchain ^0.8.28;

contract ZeroGasEscrow {
    string public beneficiary;
    string public asset;
    uint256 public lockedAmount;
    string public status;
}`,
      abi: [
        { name: "getEscrowStatus", mutability: "read", description: "Inspect current escrow lock status & beneficiary", inputs: [] },
        { name: "fund", mutability: "write", description: "Lock QUSDT into escrow contract", inputs: [{ name: "amount", type: "uint256", placeholder: "500" }] },
        { name: "release", mutability: "write", description: "Release escrowed funds to beneficiary", inputs: [] },
        { name: "refund", mutability: "write", description: "Refund escrowed funds back to payer", inputs: [] },
      ],
    },
    {
      id: "dao_treasury",
      name: "DAO Treasury",
      category: "Governance",
      badge: "ML-DSA-65 Quorum",
      description: "On-chain DAO treasury with proposal creation, QCOIN-weighted voting, and instant execution.",
      defaultParams: { treasuryBudget: "500000", quorumVotes: "2" },
      code: `// SPDX-License-Identifier: MIT
pragma qchain ^0.8.28;

contract DAOTreasury {
    uint256 public treasuryBalance;
    uint256 public quorumVotes;
    uint256 public proposalCount;
}`,
      abi: [
        { name: "getTreasuryState", mutability: "read", description: "Read treasury balance, quorum, and proposals", inputs: [] },
        { name: "createProposal", mutability: "write", description: "Create a new treasury funding proposal", inputs: [{ name: "title", type: "string", placeholder: "Fund QChain Liquidity" }, { name: "amount", type: "uint256", placeholder: "25000" }] },
        { name: "vote", mutability: "write", description: "Cast a verified vote on a proposal", inputs: [{ name: "proposalId", type: "uint256", placeholder: "1" }] },
        { name: "executeProposal", mutability: "write", description: "Execute an approved treasury proposal", inputs: [{ name: "proposalId", type: "uint256", placeholder: "1" }] },
      ],
    },
  ];

  let zkState = {
    address: "",
    handle: "@qcoinuser",
    proofSystem: "ZK-STARK + ML-DSA-65",
    viewKey: "qvk_000000000000000000000000000000000000",
    publicBalances: { QUSDT: 1500, QCOIN: 1250, QCN: 2400 },
    shieldedBalances: { QUSDT: 0, QCOIN: 0, QCN: 0 },
    shieldedTotalUsd: 0,
    zkPoolTvlUsd: 42850000,
    ledger: [],
  };

  let studioState = {
    compilerVersion: "QVM-Solc 0.8.28 (Post-Quantum)",
    templates: OFFLINE_TEMPLATES,
    contracts: [],
  };

  let viewKeyRevealed = false;
  let selectedTemplateId = "qrc20";
  let selectedContractAddr = "";
  let selectedMethodName = "";
  let lastCallOutput = null;

  const $ = (id) => document.getElementById(id);

  function fmt(n, dec = 2) {
    const v = Number(n || 0);
    return v.toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function shortHash(h) {
    if (!h) return "";
    return h.length > 22 ? h.slice(0, 12) + "…" + h.slice(-6) : h;
  }

  function rndHex(bytes = 12) {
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

  function isLogicError(err) {
    return Boolean(err && /insufficient|required|invalid|unsupported|failed|not found|must be|already/i.test(err.message || ""));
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
    return { address: addr, handle: "q" + addr.slice(-6), balances: { ...DEFAULT_BALANCES } };
  }

  function saveLocalV2(v2) {
    try { localStorage.setItem(LS_V2_STATE, JSON.stringify(v2)); } catch (_) {}
  }

  function loadLocalZK() {
    const v2 = loadLocalV2();
    try {
      const raw = JSON.parse(localStorage.getItem(LS_V24_ZK) || "null");
      if (raw && raw.address === v2.address) {
        raw.publicBalances = { QUSDT: v2.balances.QUSDT, QCOIN: v2.balances.QCOIN, QCN: v2.balances.QCN };
        raw.shieldedTotalUsd = Number(((raw.shieldedBalances.QUSDT || 0) * 1 + (raw.shieldedBalances.QCOIN || 0) * 1.25 + (raw.shieldedBalances.QCN || 0) * 0.48).toFixed(2));
        raw.zkPoolTvlUsd = Number((42850000 + raw.shieldedTotalUsd).toFixed(2));
        return raw;
      }
    } catch (_) {}
    return {
      ok: true,
      version: "2.4.0",
      address: v2.address,
      handle: "@" + (v2.handle || "qcoinuser").replace(/^@/, ""),
      proofSystem: "ZK-STARK + ML-DSA-65",
      viewKey: "qvk_" + rndHex(18),
      publicBalances: { QUSDT: v2.balances.QUSDT, QCOIN: v2.balances.QCOIN, QCN: v2.balances.QCN },
      shieldedBalances: { QUSDT: 0, QCOIN: 0, QCN: 0 },
      shieldedTotalUsd: 0,
      zkPoolTvlUsd: 42850000,
      ledger: [],
    };
  }

  function saveLocalZK(st) {
    try { localStorage.setItem(LS_V24_ZK, JSON.stringify(st)); } catch (_) {}
  }

  function loadLocalStudio() {
    const addr = getActiveAddress();
    try {
      const raw = JSON.parse(localStorage.getItem(LS_V24_STUDIO) || "null");
      if (raw && Array.isArray(raw.contracts)) {
        raw.templates = OFFLINE_TEMPLATES;
        return raw;
      }
    } catch (_) {}
    return {
      ok: true,
      version: "2.4.0",
      address: addr,
      compilerVersion: "QVM-Solc 0.8.28 (Post-Quantum)",
      templates: OFFLINE_TEMPLATES,
      contracts: [],
    };
  }

  function saveLocalStudio(st) {
    try { localStorage.setItem(LS_V24_STUDIO, JSON.stringify(st)); } catch (_) {}
  }

  function syncOtherSuites() {
    if (window.QChainV2Refresh) window.QChainV2Refresh();
    if (window.QChainV22Refresh) window.QChainV22Refresh();
    if (window.QChainV23Refresh) window.QChainV23Refresh();
  }

  // ==================== RENDERING: ZK-PRIVACY SHIELD ====================
  function renderZK() {
    const shUsdEl = $("v24HeroShieldedUsd");
    if (shUsdEl) shUsdEl.textContent = "$" + fmt(zkState.shieldedTotalUsd, 2);

    const tvlEl = $("v24HeroTvl");
    if (tvlEl) tvlEl.textContent = "$" + fmt((zkState.zkPoolTvlUsd || 42850000) / 1e6, 2) + "M";

    const vkEl = $("v24ViewKeyCode");
    if (vkEl) {
      const vk = zkState.viewKey || "qvk_...";
      vkEl.textContent = viewKeyRevealed ? vk : vk.slice(0, 10) + "••••••••••••••••••••" + vk.slice(-4);
    }

    const toggleBtn = $("btnV24ToggleViewKey");
    if (toggleBtn) {
      toggleBtn.textContent = viewKeyRevealed ? "🙈 Hide Amounts (Public View)" : "👁 Reveal with View Key";
      toggleBtn.classList.toggle("btn-primary", viewKeyRevealed);
      toggleBtn.classList.toggle("btn-ghost", !viewKeyRevealed);
    }

    const strip = $("v24ZKBalancesGrid");
    if (strip) {
      const assets = ["QUSDT", "QCOIN", "QCN"];
      strip.innerHTML = assets.map((sym) => {
        const pub = zkState.publicBalances?.[sym] ?? 0;
        const sh = zkState.shieldedBalances?.[sym] ?? 0;
        return `
          <div class="v24-zk-bal-card" data-zk-asset="${sym}">
            <div class="v24-zk-bal-head">
              <strong>${nativeCoinLabel(sym)}</strong>
              <span class="badge badge-cyan">$${fmt(sh * (PRICES[sym] || 1), 2)} Shielded</span>
            </div>
            <div class="v24-zk-bal-row">
              <span>Public Wallet</span>
              <strong id="v24PubBal_${nativeCoinLabel(sym)}">${fmt(pub, 2)} ${nativeCoinLabel(sym)}</strong>
            </div>
            <div class="v24-zk-bal-row v24-zk-bal-shielded">
              <span>🛡 Shielded Pool</span>
              <strong id="v24ShBal_${nativeCoinLabel(sym)}">${fmt(sh, 2)} ${nativeCoinLabel(sym)}</strong>
            </div>
          </div>
        `;
      }).join("");
    }

    const ledgerEl = $("v24ZKLedgerList");
    if (ledgerEl) {
      const list = zkState.ledger || [];
      if (!list.length) {
        ledgerEl.innerHTML = '<div class="empty-state">No confidential ZK transactions yet. Shield QUSDT, QCOIN, or QTM above to mint your first ZK-STARK commitment.</div>';
      } else {
        ledgerEl.innerHTML = list.map((tx) => {
          const typeBadge = tx.type === "shield"
            ? '<span class="badge badge-cyan">🛡 Shield</span>'
            : tx.type === "unshield"
              ? '<span class="badge badge-gold">🔓 Unshield</span>'
              : '<span class="badge badge-green">🕵️ Private Transfer</span>';
          const amtText = viewKeyRevealed
            ? `<strong class="txt-green v24-zk-amt-revealed">${fmt(tx.actualAmount, 2)} ${esc(nativeCoinLabel(tx.asset))}</strong> <span class="badge badge-cyan">View Key Decrypted</span>`
            : `<strong class="v24-zk-amt-hidden">HIDDEN</strong> <span class="muted">(${esc(nativeCoinLabel(tx.asset))})</span>`;
          return `
            <div class="v23-list-item v24-zk-ledger-row">
              <div class="v23-list-top">
                <div>${typeBadge} ${amtText}</div>
                <span class="badge badge-green">0.00 QTM Gas · ${tx.finalityMs || 400}ms</span>
              </div>
              <div class="v23-list-meta">
                <span>${esc(tx.from)} → ${esc(tx.to)}</span>
                <span>Commitment: <code>${esc(tx.commitment)}</code></span>
              </div>
              <div class="v23-list-meta">
                <span>Tx: <code>${shortHash(tx.txHash)}</code></span>
                <span>Proof: <code>${esc(tx.quantumProof || "ML-DSA-65-ZK")}</code></span>
              </div>
            </div>
          `;
        }).join("");
      }
    }
  }

  // ==================== RENDERING: SMART CONTRACT STUDIO ====================
  function getTemplateById(id) {
    const list = studioState.templates || OFFLINE_TEMPLATES;
    return list.find((t) => t.id === id) || list[0];
  }

  function renderTemplates() {
    const pillsEl = $("v24TemplatePills");
    const list = studioState.templates || OFFLINE_TEMPLATES;
    if (pillsEl) {
      pillsEl.innerHTML = list.map((t) => `
        <button type="button" class="v24-tpl-pill ${t.id === selectedTemplateId ? "active" : ""}" data-v24-tpl="${esc(t.id)}">
          <strong>${esc(t.name)}</strong>
          <span>${esc(t.badge)}</span>
        </button>
      `).join("");
      pillsEl.querySelectorAll("[data-v24-tpl]").forEach((btn) => {
        btn.addEventListener("click", () => {
          selectedTemplateId = btn.getAttribute("data-v24-tpl") || "qrc20";
          loadTemplateIntoEditor(selectedTemplateId);
          renderTemplates();
        });
      });
    }
  }

  function loadTemplateIntoEditor(tplId) {
    const tpl = getTemplateById(tplId);
    if (!tpl) return;
    if ($("v24ContractName")) $("v24ContractName").value = tpl.name.replace(/\s+/g, "");
    if ($("v24ContractCode")) $("v24ContractCode").value = tpl.code;
    if ($("v24TplDesc")) $("v24TplDesc").textContent = tpl.description;

    const paramsWrap = $("v24ConstructorParams");
    if (paramsWrap) {
      const entries = Object.entries(tpl.defaultParams || {});
      paramsWrap.innerHTML = entries.map(([k, v]) => `
        <label class="field">
          <span>Param: <code>${esc(k)}</code></span>
          <input type="text" data-v24-param="${esc(k)}" value="${esc(v)}" />
        </label>
      `).join("");
    }
  }

  function renderDeployedContracts() {
    const list = studioState.contracts || [];
    const countEl = $("v24DeployedCount");
    if (countEl) countEl.textContent = String(list.length);

    if (list.length > 0 && !list.some((c) => c.address === selectedContractAddr)) {
      selectedContractAddr = list[0].address;
    }

    const wrap = $("v24DeployedList");
    if (wrap) {
      if (!list.length) {
        wrap.innerHTML = '<div class="empty-state">No contracts deployed yet. Select a template above and click <strong>Compile &amp; Deploy on QChain</strong>.</div>';
      } else {
        wrap.innerHTML = list.map((c) => `
          <div class="v23-list-item v24-contract-card ${c.address === selectedContractAddr ? "selected" : ""}" data-v24-contract="${esc(c.address)}">
            <div class="v23-list-top">
              <div><strong>${esc(c.name)}</strong> <span class="badge badge-cyan">${esc(c.templateId)}</span></div>
              <span class="badge badge-green">Calls: ${c.callCount || 0} · 0.00 QTM</span>
            </div>
            <div class="v23-list-meta">
              <span>Address: <code class="v24-contract-addr">${esc(c.address)}</code></span>
            </div>
            <div class="v23-list-meta">
              <span>Bytecode: <code>${shortHash(c.bytecodeHash)}</code></span>
              <span>Proof: <code>${shortHash(c.deployProof)}</code></span>
            </div>
          </div>
        `).join("");
        wrap.querySelectorAll("[data-v24-contract]").forEach((card) => {
          card.addEventListener("click", () => {
            selectedContractAddr = card.getAttribute("data-v24-contract") || "";
            selectedMethodName = "";
            renderDeployedContracts();
            renderABICaller();
          });
        });
      }
    }
    renderABICaller();
  }

  function renderABICaller() {
    const c = (studioState.contracts || []).find((x) => x.address === selectedContractAddr);
    const panel = $("v24AbiCallerBody");
    const targetBadge = $("v24SelectedContractBadge");
    if (!c) {
      if (targetBadge) targetBadge.textContent = "No Contract Selected";
      if (panel) panel.innerHTML = '<div class="empty-state">Deploy a contract to unlock the interactive ABI Method Caller.</div>';
      return;
    }
    if (targetBadge) targetBadge.textContent = c.name + " · " + shortHash(c.address);

    const abi = c.abi || [];
    if (!selectedMethodName || !abi.some((m) => m.name === selectedMethodName)) {
      selectedMethodName = abi[0]?.name || "";
    }
    const activeMethod = abi.find((m) => m.name === selectedMethodName) || abi[0];

    if (panel) {
      const methodBtns = abi.map((m) => `
        <button type="button" class="v24-abi-btn ${m.name === selectedMethodName ? "active" : ""}" data-v24-method="${esc(m.name)}">
          <span class="v24-mut-dot ${m.mutability === "write" ? "write" : "read"}"></span>
          ${esc(m.name)}()
        </button>
      `).join("");

      const inputsHtml = (activeMethod?.inputs || []).map((inp) => `
        <label class="field">
          <span>${esc(inp.name)} <small class="muted">(${esc(inp.type)})</small></span>
          <input type="text" data-v24-arg="${esc(inp.name)}" placeholder="${esc(inp.placeholder || "")}" value="${inp.name === "to" ? getActiveAddress() : (inp.name === "amount" ? "5000" : "")}" />
        </label>
      `).join("");

      const stateJson = JSON.stringify(lastCallOutput || { contract: c.address, state: c.state }, null, 2);

      panel.innerHTML = `
        <div class="v24-abi-methods">${methodBtns}</div>
        <p class="muted" style="margin:6px 0 8px;font-size:12px;">
          <strong>${esc(activeMethod?.name || "")}()</strong> · ${activeMethod?.mutability === "write" ? "State-Mutating Write" : "Read-Only View"} — ${esc(activeMethod?.description || "")}
        </p>
        <form id="v24AbiCallForm" class="form-stack">
          ${inputsHtml ? '<div class="grid-2">' + inputsHtml + '</div>' : ''}
          <button id="btnV24ExecuteCall" type="submit" class="btn btn-primary btn-sm">⚡ Execute ${esc(activeMethod?.name || "")}() · 0.00 QTM Gas</button>
        </form>
        <div id="v24CallStatus" class="status-msg"></div>
        <div class="v24-output-box">
          <div class="v24-output-head">
            <span>Live QVM State &amp; Execution Output</span>
            <span class="badge badge-green">0.00 QTM Gas</span>
          </div>
          <pre id="v24CallOutputPre">${esc(stateJson)}</pre>
        </div>
      `;

      panel.querySelectorAll("[data-v24-method]").forEach((btn) => {
        btn.addEventListener("click", () => {
          selectedMethodName = btn.getAttribute("data-v24-method") || "";
          renderABICaller();
        });
      });

      $("v24AbiCallForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        await executeContractCall(c.address, selectedMethodName);
      });
    }
  }

  // ==================== ACTIONS ====================
  async function executeZKAction(kind) {
    const asset = kind === "shield"
      ? ($("v24ShieldAsset")?.value || "QUSDT")
      : kind === "unshield"
        ? ($("v24UnshieldAsset")?.value || "QUSDT")
        : ($("v24TransferAsset")?.value || "QUSDT");
    const amount = parseFloat(
      kind === "shield"
        ? ($("v24ShieldAmount")?.value || "0")
        : kind === "unshield"
          ? ($("v24UnshieldAmount")?.value || "0")
          : ($("v24TransferAmount")?.value || "0")
    );
    const statusId = kind === "shield" ? "v24ShieldStatus" : kind === "unshield" ? "v24UnshieldStatus" : "v24TransferStatus";

    if (!Number.isFinite(amount) || amount <= 0) {
      setMsg(statusId, "Enter a valid amount > 0", false);
      return;
    }

    const payload = { address: getActiveAddress(), asset, amount };
    if (kind === "transfer") {
      const to = ($("v24TransferTo")?.value || "").trim();
      const memo = ($("v24TransferMemo")?.value || "").trim();
      if (!to) {
        setMsg(statusId, "Enter a recipient @username or qcn1... address", false);
        return;
      }
      payload.to = to;
      payload.memo = memo;
    }

    try {
      let data;
      try {
        data = await apiPost("/api/v24/zk/" + kind, payload);
      } catch (err) {
        if (isLogicError(err)) throw err;
        // Offline localStorage fallback
        data = loadLocalZK();
        const v2 = loadLocalV2();
        if (kind === "shield") {
          if ((v2.balances[asset] || 0) < amount) throw new Error("insufficient public " + nativeCoinLabel(asset) + " balance");
          v2.balances[asset] = Number(((v2.balances[asset] || 0) - amount).toFixed(6));
          data.shieldedBalances[asset] = Number(((data.shieldedBalances[asset] || 0) + amount).toFixed(6));
          saveLocalV2(v2);
        } else if (kind === "unshield") {
          if ((data.shieldedBalances[asset] || 0) < amount) throw new Error("insufficient shielded " + nativeCoinLabel(asset) + " balance");
          data.shieldedBalances[asset] = Number(((data.shieldedBalances[asset] || 0) - amount).toFixed(6));
          v2.balances[asset] = Number(((v2.balances[asset] || 0) + amount).toFixed(6));
          saveLocalV2(v2);
        } else {
          if ((data.shieldedBalances[asset] || 0) < amount) throw new Error("insufficient shielded " + nativeCoinLabel(asset) + " balance");
          data.shieldedBalances[asset] = Number(((data.shieldedBalances[asset] || 0) - amount).toFixed(6));
        }
        data.publicBalances = { QUSDT: v2.balances.QUSDT, QCOIN: v2.balances.QCOIN, QCN: v2.balances.QCN };
        data.shieldedTotalUsd = Number(((data.shieldedBalances.QUSDT || 0) * 1 + (data.shieldedBalances.QCOIN || 0) * 1.25 + (data.shieldedBalances.QCN || 0) * 0.48).toFixed(2));
        data.zkPoolTvlUsd = Number((42850000 + data.shieldedTotalUsd).toFixed(2));
        data.ledger.unshift({
          id: "zk-" + rndHex(4),
          type: kind,
          asset,
          publicAmount: "HIDDEN",
          actualAmount: amount,
          from: kind === "shield" ? data.handle + " (Public)" : data.handle + " (Shielded)",
          to: kind === "shield" ? "ZK Shielded Pool" : kind === "unshield" ? data.handle + " (Public)" : payload.to + " (Shielded)",
          commitment: "zk-stark:0x" + rndHex(16),
          nullifier: "0x" + rndHex(12),
          txHash: "0x" + rndHex(16),
          quantumProof: "ML-DSA-65-ZK:0x" + rndHex(10),
          feeQcn: 0,
          finalityMs: 400,
          status: "Confirmed",
          timestamp: Math.floor(Date.now() / 1000),
        });
      }
      zkState = { ...zkState, ...data };
      saveLocalZK(zkState);
      renderZK();
      syncOtherSuites();
      const label = kind === "shield" ? "Shielded " : kind === "unshield" ? "Unshielded " : "Privately transferred ";
      setMsg(statusId, "✓ " + label + fmt(amount, 2) + " " + nativeCoinLabel(asset) + " · Commitment: " + shortHash(data.entry?.commitment || zkState.ledger[0]?.commitment), true);
    } catch (err) {
      setMsg(statusId, err.message || "ZK operation failed", false);
    }
  }

  async function deployContract() {
    const name = ($("v24ContractName")?.value || "").trim();
    const code = ($("v24ContractCode")?.value || "").trim();
    if (!name) {
      setMsg("v24DeployStatus", "Enter a contract name", false);
      return;
    }
    const params = {};
    document.querySelectorAll("[data-v24-param]").forEach((inp) => {
      params[inp.getAttribute("data-v24-param")] = inp.value;
    });

    const payload = {
      address: getActiveAddress(),
      templateId: selectedTemplateId,
      name,
      code,
      params,
    };

    try {
      let data;
      try {
        data = await apiPost("/api/v24/studio/deploy", payload);
      } catch (err) {
        if (isLogicError(err)) throw err;
        // Offline localStorage fallback
        data = loadLocalStudio();
        const tpl = getTemplateById(selectedTemplateId);
        const cAddr = "qcn1c" + rndHex(18);
        const sup = parseFloat(params.initialSupply || "1000000") || 1000000;
        const c = {
          address: cAddr,
          name,
          templateId: tpl.id,
          owner: payload.address,
          bytecodeHash: "0x" + rndHex(20),
          deployTxHash: "0x" + rndHex(16),
          deployProof: "ML-DSA-65-DEPLOY:0x" + rndHex(12),
          code,
          abi: tpl.abi,
          state: tpl.id === "qrc20"
            ? { name, symbol: (params.symbol || "QGOLD").toUpperCase(), decimals: 18, owner: payload.address, totalSupply: sup, balances: { [payload.address]: sup } }
            : { initialized: true, owner: payload.address, ...params },
          callCount: 0,
          callHistory: [],
          gasUsedQcn: 0,
          deployedAt: Math.floor(Date.now() / 1000),
        };
        data.contracts.unshift(c);
        data.contract = c;
        data.compileLog = "✓ QVM-Solc 0.8.28 compiled " + name + " → Deployed at " + cAddr + " (0.00 QTM gas)";
      }
      studioState = { ...studioState, templates: data.templates || studioState.templates, contracts: data.contracts || [] };
      saveLocalStudio(studioState);
      if (data.contract?.address) {
        selectedContractAddr = data.contract.address;
        selectedMethodName = "";
        lastCallOutput = { deployed: data.contract.address, bytecodeHash: data.contract.bytecodeHash, deployProof: data.contract.deployProof, state: data.contract.state };
      }
      renderDeployedContracts();
      setMsg("v24DeployStatus", data.compileLog || ("✓ Deployed at " + selectedContractAddr), true);
    } catch (err) {
      setMsg("v24DeployStatus", err.message || "Compile & deploy failed", false);
    }
  }

  async function executeContractCall(contractAddress, method) {
    const args = {};
    document.querySelectorAll("[data-v24-arg]").forEach((inp) => {
      args[inp.getAttribute("data-v24-arg")] = inp.value;
    });
    const payload = { address: getActiveAddress(), contractAddress, method, args };
    try {
      let data;
      try {
        data = await apiPost("/api/v24/studio/call", payload);
      } catch (err) {
        if (isLogicError(err)) throw err;
        data = loadLocalStudio();
        const c = data.contracts.find((x) => x.address === contractAddress);
        if (!c) throw new Error("contract not found");
        let res = { ok: true, state: c.state };
        if (c.templateId === "qrc20" && method === "mint") {
          const amt = parseFloat(args.amount || "0");
          const to = args.to || payload.address;
          c.state.totalSupply = Number(((c.state.totalSupply || 0) + amt).toFixed(4));
          c.state.balances[to] = Number(((c.state.balances[to] || 0) + amt).toFixed(4));
          res = { minted: amt, to, totalSupply: c.state.totalSupply, symbol: c.state.symbol };
        } else if (c.templateId === "qrc20" && method === "totalSupply") {
          res = { totalSupply: c.state.totalSupply, symbol: c.state.symbol };
        }
        c.callCount = (c.callCount || 0) + 1;
        data.contract = c;
        data.result = res;
        data.trace = "QVM::" + c.name + "." + method + "() → OK · Gas: 0.00 QTM · Finality: 380ms";
      }
      studioState = { ...studioState, contracts: data.contracts || studioState.contracts };
      saveLocalStudio(studioState);
      lastCallOutput = {
        trace: data.trace,
        method,
        txHash: data.txHash,
        gasUsedQcn: 0,
        result: data.result,
        contractState: data.contract?.state,
      };
      renderDeployedContracts();
      setMsg("v24CallStatus", "✓ " + (data.trace || "Executed " + method + "()"), true);
    } catch (err) {
      setMsg("v24CallStatus", err.message || "Contract call failed", false);
    }
  }

  async function refreshV24() {
    const addr = getActiveAddress();
    try {
      const [zk, st] = await Promise.all([
        apiGet("/api/v24/zk/state?address=" + encodeURIComponent(addr)),
        apiGet("/api/v24/studio/state?address=" + encodeURIComponent(addr)),
      ]);
      zkState = { ...zkState, ...zk };
      studioState = { ...studioState, ...st };
      saveLocalZK(zkState);
      saveLocalStudio(studioState);
    } catch (_) {
      zkState = loadLocalZK();
      studioState = loadLocalStudio();
    }
    renderZK();
    renderTemplates();
    if ($("v24ContractCode") && !$("v24ContractCode").value.trim()) {
      loadTemplateIntoEditor(selectedTemplateId);
    }
    renderDeployedContracts();
  }

  function bindEvents() {
    $("v24ShieldForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      executeZKAction("shield");
    });
    $("v24UnshieldForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      executeZKAction("unshield");
    });
    $("v24TransferForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      executeZKAction("transfer");
    });

    document.querySelectorAll("[data-v24-shield-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if ($("v24ShieldAmount")) $("v24ShieldAmount").value = btn.getAttribute("data-v24-shield-preset") || "100";
      });
    });

    $("btnV24ToggleViewKey")?.addEventListener("click", () => {
      viewKeyRevealed = !viewKeyRevealed;
      renderZK();
    });

    $("btnV24CopyViewKey")?.addEventListener("click", async () => {
      const vk = zkState.viewKey || "";
      try {
        await navigator.clipboard.writeText(vk);
        setMsg("v24ViewKeyStatus", "✓ Compliance View Key copied to clipboard", true);
      } catch (_) {
        setMsg("v24ViewKeyStatus", "View Key: " + vk, true);
      }
    });

    $("v24DeployForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      deployContract();
    });

    $("btnV24Refresh")?.addEventListener("click", refreshV24);

    document.querySelectorAll('[data-tab="zkstudio"]').forEach((btn) => {
      btn.addEventListener("click", () => {
        setTimeout(refreshV24, 60);
      });
    });
  }

  window.QChainV24Refresh = refreshV24;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      bindEvents();
      refreshV24();
    });
  } else {
    bindEvents();
    refreshV24();
  }
})();
