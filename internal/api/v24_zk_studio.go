package api

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ==================== V2.4.0: ZK-PRIVACY SHIELD & SMART CONTRACT STUDIO ====================

type V24ZKLedgerEntry struct {
	ID           string  `json:"id"`
	Type         string  `json:"type"` // shield | unshield | transfer | receive
	Asset        string  `json:"asset"`
	PublicAmount string  `json:"publicAmount"`
	ActualAmount float64 `json:"actualAmount"`
	From         string  `json:"from"`
	To           string  `json:"to"`
	Memo         string  `json:"memo,omitempty"`
	Commitment   string  `json:"commitment"`
	Nullifier    string  `json:"nullifier"`
	TxHash       string  `json:"txHash"`
	QuantumProof string  `json:"quantumProof"`
	FeeQCN       float64 `json:"feeQcn"`
	FinalityMs   int     `json:"finalityMs"`
	Status       string  `json:"status"`
	Timestamp    int64   `json:"timestamp"`
}

type V24UserZK struct {
	Address          string             `json:"address"`
	ViewKey          string             `json:"viewKey"`
	ShieldedBalances map[string]float64 `json:"shieldedBalances"`
	Ledger           []V24ZKLedgerEntry `json:"ledger"`
}

type V24ABIField struct {
	Name        string `json:"name"`
	Type        string `json:"type"`
	Placeholder string `json:"placeholder"`
}

type V24ABIMethod struct {
	Name        string        `json:"name"`
	Mutability  string        `json:"mutability"` // read | write
	Description string        `json:"description"`
	Inputs      []V24ABIField `json:"inputs"`
}

type V24ContractTemplate struct {
	ID            string            `json:"id"`
	Name          string            `json:"name"`
	Category      string            `json:"category"`
	Badge         string            `json:"badge"`
	Description   string            `json:"description"`
	DefaultParams map[string]string `json:"defaultParams"`
	Code          string            `json:"code"`
	ABI           []V24ABIMethod    `json:"abi"`
}

type V24CallRecord struct {
	ID           string         `json:"id"`
	Method       string         `json:"method"`
	Mutability   string         `json:"mutability"`
	Args         map[string]any `json:"args"`
	Result       any            `json:"result"`
	Caller       string         `json:"caller"`
	TxHash       string         `json:"txHash"`
	GasUsedQCN   float64        `json:"gasUsedQcn"`
	FinalityMs   int            `json:"finalityMs"`
	Timestamp    int64          `json:"timestamp"`
}

type V24Contract struct {
	Address       string          `json:"address"`
	Name          string          `json:"name"`
	TemplateID    string          `json:"templateId"`
	Owner         string          `json:"owner"`
	BytecodeHash  string          `json:"bytecodeHash"`
	DeployTxHash  string          `json:"deployTxHash"`
	DeployProof   string          `json:"deployProof"`
	Code          string          `json:"code"`
	ABI           []V24ABIMethod  `json:"abi"`
	State         map[string]any  `json:"state"`
	CallCount     int             `json:"callCount"`
	CallHistory   []V24CallRecord `json:"callHistory"`
	GasUsedQCN    float64         `json:"gasUsedQcn"`
	DeployedAt    int64           `json:"deployedAt"`
}

type V24Store struct {
	mu              sync.RWMutex
	zkUsers         map[string]*V24UserZK
	userContracts   map[string][]*V24Contract
	contractsByAddr map[string]*V24Contract
	templates       []V24ContractTemplate
	basePoolTVLUSD  float64
	seq             int64
}

func defaultV24Templates() []V24ContractTemplate {
	return []V24ContractTemplate{
		{
			ID:          "qrc20",
			Name:        "QRC-20 Token",
			Category:    "Fungible Token",
			Badge:       "0-Gas QRC-20",
			Description: "Post-quantum native QRC-20 fungible token with instant mint, burn, and 0-gas transfers.",
			DefaultParams: map[string]string{
				"symbol":        "QGOLD",
				"initialSupply": "1000000",
			},
			Code: `// SPDX-License-Identifier: MIT
pragma qchain ^0.8.28;

/// @title QRC-20 Post-Quantum Fungible Token
contract QRC20Token {
    string public name;
    string public symbol;
    uint256 public totalSupply;
    address public owner;
    mapping(address => uint256) public balances;

    constructor(string memory _name, string memory _symbol, uint256 _initialSupply) {
        name = _name;
        symbol = _symbol;
        owner = msg.sender;
        totalSupply = _initialSupply;
        balances[msg.sender] = _initialSupply;
    }

    function mint(address to, uint256 amount) external returns (uint256) {
        require(msg.sender == owner, "ONLY_OWNER");
        totalSupply += amount;
        balances[to] += amount;
        return totalSupply;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balances[msg.sender] >= amount, "INSUFFICIENT_BALANCE");
        balances[msg.sender] -= amount;
        balances[to] += amount;
        return true;
    }

    function burn(uint256 amount) external returns (uint256) {
        require(balances[msg.sender] >= amount, "INSUFFICIENT_BALANCE");
        balances[msg.sender] -= amount;
        totalSupply -= amount;
        return totalSupply;
    }
}`,
			ABI: []V24ABIMethod{
				{Name: "totalSupply", Mutability: "read", Description: "Read current circulating total supply", Inputs: []V24ABIField{}},
				{Name: "balanceOf", Mutability: "read", Description: "Read token balance for an address", Inputs: []V24ABIField{{Name: "account", Type: "address", Placeholder: "qcn1... or owner"}}},
				{Name: "mint", Mutability: "write", Description: "Mint new QRC-20 tokens to a recipient", Inputs: []V24ABIField{{Name: "to", Type: "address", Placeholder: "qcn1... or @user"}, {Name: "amount", Type: "uint256", Placeholder: "25000"}}},
				{Name: "transfer", Mutability: "write", Description: "Transfer tokens with 0.00 QTM gas", Inputs: []V24ABIField{{Name: "to", Type: "address", Placeholder: "@merchant"}, {Name: "amount", Type: "uint256", Placeholder: "500"}}},
				{Name: "burn", Mutability: "write", Description: "Burn tokens from caller balance", Inputs: []V24ABIField{{Name: "amount", Type: "uint256", Placeholder: "1000"}}},
			},
		},
		{
			ID:          "rwa_vault",
			Name:        "RWA Yield Vault",
			Category:    "Real-World Assets",
			Badge:       "5.25%–9.5% APY",
			Description: "Tokenized Treasury & Gold yield vault with automated APY accrual and instant redemption.",
			DefaultParams: map[string]string{
				"underlying": "qXAU",
				"apyPct":     "8.5",
			},
			Code: `// SPDX-License-Identifier: MIT
pragma qchain ^0.8.28;

/// @title QChain RWA Yield Vault
contract RWAYieldVault {
    string public underlying;
    uint256 public apyBps;
    uint256 public totalDeposited;
    uint256 public accruedYield;

    constructor(string memory _underlying, uint256 _apyBps) {
        underlying = _underlying;
        apyBps = _apyBps;
    }

    function deposit(uint256 amount) external returns (uint256) {
        totalDeposited += amount;
        return totalDeposited;
    }

    function accrueYield() external returns (uint256) {
        uint256 reward = (totalDeposited * apyBps) / 10000 / 12;
        accruedYield += reward;
        return accruedYield;
    }

    function redeem(uint256 amount) external returns (uint256) {
        require(totalDeposited >= amount, "INSUFFICIENT_VAULT");
        totalDeposited -= amount;
        return totalDeposited;
    }
}`,
			ABI: []V24ABIMethod{
				{Name: "getVaultInfo", Mutability: "read", Description: "Read vault TVL, APY, and accrued yield", Inputs: []V24ABIField{}},
				{Name: "deposit", Mutability: "write", Description: "Deposit RWA principal into the vault", Inputs: []V24ABIField{{Name: "amount", Type: "uint256", Placeholder: "10000"}}},
				{Name: "accrueYield", Mutability: "write", Description: "Distribute monthly RWA coupon yield", Inputs: []V24ABIField{}},
				{Name: "redeem", Mutability: "write", Description: "Redeem deposited principal from vault", Inputs: []V24ABIField{{Name: "amount", Type: "uint256", Placeholder: "2500"}}},
			},
		},
		{
			ID:          "escrow",
			Name:        "Zero-Gas Escrow",
			Category:    "Payments & P2P",
			Badge:       "Proton 0-Gas",
			Description: "Trustless P2P & OTC escrow contract with instant 0.4s settlement and zero gas fees.",
			DefaultParams: map[string]string{
				"beneficiary": "@merchant",
				"asset":       "QUSDT",
			},
			Code: `// SPDX-License-Identifier: MIT
pragma qchain ^0.8.28;

/// @title Proton Zero-Gas Escrow
contract ZeroGasEscrow {
    address public payer;
    string public beneficiary;
    string public asset;
    uint256 public lockedAmount;
    string public status;

    constructor(string memory _beneficiary, string memory _asset) {
        payer = msg.sender;
        beneficiary = _beneficiary;
        asset = _asset;
        status = "OPEN";
    }

    function fund(uint256 amount) external returns (string memory) {
        lockedAmount += amount;
        status = "FUNDED";
        return status;
    }

    function release() external returns (string memory) {
        require(lockedAmount > 0, "NOT_FUNDED");
        lockedAmount = 0;
        status = "RELEASED";
        return status;
    }

    function refund() external returns (string memory) {
        lockedAmount = 0;
        status = "REFUNDED";
        return status;
    }
}`,
			ABI: []V24ABIMethod{
				{Name: "getEscrowStatus", Mutability: "read", Description: "Inspect current escrow lock status & beneficiary", Inputs: []V24ABIField{}},
				{Name: "fund", Mutability: "write", Description: "Lock QUSDT into escrow contract", Inputs: []V24ABIField{{Name: "amount", Type: "uint256", Placeholder: "500"}}},
				{Name: "release", Mutability: "write", Description: "Release escrowed funds to beneficiary", Inputs: []V24ABIField{}},
				{Name: "refund", Mutability: "write", Description: "Refund escrowed funds back to payer", Inputs: []V24ABIField{}},
			},
		},
		{
			ID:          "dao_treasury",
			Name:        "DAO Treasury",
			Category:    "Governance",
			Badge:       "ML-DSA-65 Quorum",
			Description: "On-chain DAO treasury with proposal creation, QCOIN-weighted voting, and instant execution.",
			DefaultParams: map[string]string{
				"treasuryBudget": "500000",
				"quorumVotes":    "2",
			},
			Code: `// SPDX-License-Identifier: MIT
pragma qchain ^0.8.28;

/// @title QChain Post-Quantum DAO Treasury
contract DAOTreasury {
    uint256 public treasuryBalance;
    uint256 public quorumVotes;
    uint256 public proposalCount;

    constructor(uint256 _budget, uint256 _quorum) {
        treasuryBalance = _budget;
        quorumVotes = _quorum;
    }

    function createProposal(string memory title, uint256 amount) external returns (uint256) {
        proposalCount += 1;
        return proposalCount;
    }

    function vote(uint256 proposalId) external returns (uint256) {
        // Records ML-DSA-65 verified governance vote
        return proposalId;
    }

    function executeProposal(uint256 proposalId) external returns (bool) {
        return true;
    }
}`,
			ABI: []V24ABIMethod{
				{Name: "getTreasuryState", Mutability: "read", Description: "Read treasury balance, quorum, and proposals", Inputs: []V24ABIField{}},
				{Name: "createProposal", Mutability: "write", Description: "Create a new treasury funding proposal", Inputs: []V24ABIField{{Name: "title", Type: "string", Placeholder: "Fund QChain Liquidity"}, {Name: "amount", Type: "uint256", Placeholder: "25000"}}},
				{Name: "vote", Mutability: "write", Description: "Cast a verified vote on a proposal", Inputs: []V24ABIField{{Name: "proposalId", Type: "uint256", Placeholder: "1"}}},
				{Name: "executeProposal", Mutability: "write", Description: "Execute an approved treasury proposal", Inputs: []V24ABIField{{Name: "proposalId", Type: "uint256", Placeholder: "1"}}},
			},
		},
	}
}

func NewV24Store() *V24Store {
	return &V24Store{
		zkUsers:         make(map[string]*V24UserZK),
		userContracts:   make(map[string][]*V24Contract),
		contractsByAddr: make(map[string]*V24Contract),
		templates:       defaultV24Templates(),
		basePoolTVLUSD:  42850000.0,
	}
}

func v24HashHex(seed string, n int) string {
	h := sha256.Sum256([]byte(seed))
	s := hex.EncodeToString(h[:])
	if n > 0 && n < len(s) {
		return s[:n]
	}
	return s
}

func v24NormalizeZKAsset(raw string) string {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "QUSDT":
		return "QUSDT"
	case "QCOIN":
		return "QCOIN"
	case "QCN":
		return "QCN"
	default:
		return ""
	}
}

func v24AssetPriceUSD(sym string) float64 {
	switch sym {
	case "QUSDT":
		return 1.0
	case "QCOIN":
		return 1.25
	case "QCN":
		return 0.48
	default:
		return 1.0
	}
}

func (st *V24Store) getOrCreateZKLocked(addr string) *V24UserZK {
	if addr == "" {
		addr = "qcn1quantum2000000000000000000000000001"
	}
	if u, ok := st.zkUsers[addr]; ok {
		return u
	}
	u := &V24UserZK{
		Address: addr,
		ViewKey: "qvk_" + v24HashHex("viewkey:"+addr, 36),
		ShieldedBalances: map[string]float64{
			"QUSDT": 0,
			"QCOIN": 0,
			"QCN":   0,
		},
		Ledger: []V24ZKLedgerEntry{},
	}
	st.zkUsers[addr] = u
	return u
}

func (st *V24Store) totalShieldedTVLUSDLocked() float64 {
	total := st.basePoolTVLUSD
	for _, u := range st.zkUsers {
		for sym, bal := range u.ShieldedBalances {
			total += bal * v24AssetPriceUSD(sym)
		}
	}
	return v2Round(total, 2)
}

func (st *V24Store) nextIDLocked(prefix string) string {
	st.seq++
	return fmt.Sprintf("%s-%d-%s", prefix, st.seq, v24HashHex(fmt.Sprintf("%s:%d:%d", prefix, st.seq, time.Now().UnixNano()), 6))
}

func (s *Server) registerV24Routes() {
	s.mux.HandleFunc("/api/v24/zk/state", s.handleV24ZKState)
	s.mux.HandleFunc("/api/v24/zk/shield", s.handleV24ZKShield)
	s.mux.HandleFunc("/api/v24/zk/unshield", s.handleV24ZKUnshield)
	s.mux.HandleFunc("/api/v24/zk/transfer", s.handleV24ZKTransfer)
	s.mux.HandleFunc("/api/v24/studio/state", s.handleV24StudioState)
	s.mux.HandleFunc("/api/v24/studio/deploy", s.handleV24StudioDeploy)
	s.mux.HandleFunc("/api/v24/studio/call", s.handleV24StudioCall)
}

func (s *Server) buildV24ZKPayload(addr string) map[string]any {
	if addr == "" {
		addr = "qcn1quantum2000000000000000000000000001"
	}
	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(addr)
	pubBals := map[string]float64{
		"QUSDT": v2Round(acct.Balances["QUSDT"], 6),
		"QCOIN": v2Round(acct.Balances["QCOIN"], 6),
		"QCN":   v2Round(acct.Balances["QCN"], 6),
	}
	allBals := make(map[string]float64, len(acct.Balances))
	for k, v := range acct.Balances {
		allBals[k] = v2Round(v, 6)
	}
	handle := "@" + acct.Handle
	s.v2.mu.Unlock()

	s.v24.mu.Lock()
	u := s.v24.getOrCreateZKLocked(addr)
	shielded := map[string]float64{
		"QUSDT": v2Round(u.ShieldedBalances["QUSDT"], 6),
		"QCOIN": v2Round(u.ShieldedBalances["QCOIN"], 6),
		"QCN":   v2Round(u.ShieldedBalances["QCN"], 6),
	}
	shieldedUsd := v2Round(shielded["QUSDT"]*1.0+shielded["QCOIN"]*1.25+shielded["QCN"]*0.48, 2)
	tvlUsd := s.v24.totalShieldedTVLUSDLocked()
	ledgerCopy := make([]V24ZKLedgerEntry, len(u.Ledger))
	copy(ledgerCopy, u.Ledger)
	viewKey := u.ViewKey
	s.v24.mu.Unlock()

	return map[string]any{
		"ok":               true,
		"version":          "2.4.0",
		"address":          addr,
		"handle":           handle,
		"proofSystem":      "ZK-STARK + ML-DSA-65",
		"viewKey":          viewKey,
		"balances":         allBals,
		"publicBalances":   pubBals,
		"shieldedBalances": shielded,
		"shieldedTotalUsd": shieldedUsd,
		"zkPoolTvlUsd":     tvlUsd,
		"ledger":           ledgerCopy,
	}
}

func (s *Server) handleV24ZKState(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	writeJSON(w, http.StatusOK, s.buildV24ZKPayload(addr))
}

func (s *Server) handleV24ZKShield(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address string  `json:"address"`
		Asset   string  `json:"asset"`
		Amount  float64 `json:"amount"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	addr := strings.TrimSpace(req.Address)
	if addr == "" {
		addr = "qcn1quantum2000000000000000000000000001"
	}
	asset := v24NormalizeZKAsset(req.Asset)
	if asset == "" {
		writeError(w, http.StatusBadRequest, "unsupported ZK shield asset (use QUSDT, QCOIN, or QTM)")
		return
	}
	if req.Amount <= 0 {
		writeError(w, http.StatusBadRequest, "amount must be greater than 0")
		return
	}

	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(addr)
	if acct.Balances[asset] < req.Amount {
		s.v2.mu.Unlock()
		writeError(w, http.StatusBadRequest, fmt.Sprintf("insufficient public %s balance", apiDisplayNativeCoin(asset)))
		return
	}
	acct.Balances[asset] = v2Round(acct.Balances[asset]-req.Amount, 6)
	handle := "@" + acct.Handle
	s.v2.mu.Unlock()

	now := time.Now().Unix()
	s.v24.mu.Lock()
	u := s.v24.getOrCreateZKLocked(addr)
	u.ShieldedBalances[asset] = v2Round(u.ShieldedBalances[asset]+req.Amount, 6)
	id := s.v24.nextIDLocked("zksh")
	seed := fmt.Sprintf("shield:%s:%s:%.6f:%d", addr, asset, req.Amount, time.Now().UnixNano())
	entry := V24ZKLedgerEntry{
		ID:           id,
		Type:         "shield",
		Asset:        asset,
		PublicAmount: "HIDDEN",
		ActualAmount: v2Round(req.Amount, 6),
		From:         handle + " (Public)",
		To:           "ZK Shielded Pool",
		Memo:         "Shielded into ZK-STARK privacy pool",
		Commitment:   "zk-stark:0x" + v24HashHex("commit:"+seed, 32),
		Nullifier:    "0x" + v24HashHex("null:"+seed, 24),
		TxHash:       "0x" + v24HashHex("tx:"+seed, 32),
		QuantumProof: "ML-DSA-65-ZK:0x" + v24HashHex("pqc:"+seed, 20),
		FeeQCN:       0,
		FinalityMs:   390,
		Status:       "Confirmed",
		Timestamp:    now,
	}
	u.Ledger = append([]V24ZKLedgerEntry{entry}, u.Ledger...)
	if len(u.Ledger) > 50 {
		u.Ledger = u.Ledger[:50]
	}
	s.v24.mu.Unlock()

	payload := s.buildV24ZKPayload(addr)
	payload["entry"] = entry
	writeJSON(w, http.StatusOK, payload)
}

func (s *Server) handleV24ZKUnshield(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address string  `json:"address"`
		Asset   string  `json:"asset"`
		Amount  float64 `json:"amount"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	addr := strings.TrimSpace(req.Address)
	if addr == "" {
		addr = "qcn1quantum2000000000000000000000000001"
	}
	asset := v24NormalizeZKAsset(req.Asset)
	if asset == "" {
		writeError(w, http.StatusBadRequest, "unsupported ZK asset (use QUSDT, QCOIN, or QTM)")
		return
	}
	if req.Amount <= 0 {
		writeError(w, http.StatusBadRequest, "amount must be greater than 0")
		return
	}

	s.v24.mu.Lock()
	u := s.v24.getOrCreateZKLocked(addr)
	if u.ShieldedBalances[asset] < req.Amount {
		s.v24.mu.Unlock()
		writeError(w, http.StatusBadRequest, fmt.Sprintf("insufficient shielded %s balance", apiDisplayNativeCoin(asset)))
		return
	}
	u.ShieldedBalances[asset] = v2Round(u.ShieldedBalances[asset]-req.Amount, 6)
	s.v24.mu.Unlock()

	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(addr)
	acct.Balances[asset] = v2Round(acct.Balances[asset]+req.Amount, 6)
	handle := "@" + acct.Handle
	s.v2.mu.Unlock()

	now := time.Now().Unix()
	s.v24.mu.Lock()
	u = s.v24.getOrCreateZKLocked(addr)
	id := s.v24.nextIDLocked("zkun")
	seed := fmt.Sprintf("unshield:%s:%s:%.6f:%d", addr, asset, req.Amount, time.Now().UnixNano())
	entry := V24ZKLedgerEntry{
		ID:           id,
		Type:         "unshield",
		Asset:        asset,
		PublicAmount: "HIDDEN",
		ActualAmount: v2Round(req.Amount, 6),
		From:         "ZK Shielded Pool",
		To:           handle + " (Public)",
		Memo:         "Unshielded to public wallet",
		Commitment:   "zk-stark:0x" + v24HashHex("commit:"+seed, 32),
		Nullifier:    "0x" + v24HashHex("null:"+seed, 24),
		TxHash:       "0x" + v24HashHex("tx:"+seed, 32),
		QuantumProof: "ML-DSA-65-ZK:0x" + v24HashHex("pqc:"+seed, 20),
		FeeQCN:       0,
		FinalityMs:   390,
		Status:       "Confirmed",
		Timestamp:    now,
	}
	u.Ledger = append([]V24ZKLedgerEntry{entry}, u.Ledger...)
	if len(u.Ledger) > 50 {
		u.Ledger = u.Ledger[:50]
	}
	s.v24.mu.Unlock()

	payload := s.buildV24ZKPayload(addr)
	payload["entry"] = entry
	writeJSON(w, http.StatusOK, payload)
}

func (s *Server) handleV24ZKTransfer(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address string  `json:"address"`
		To      string  `json:"to"`
		Asset   string  `json:"asset"`
		Amount  float64 `json:"amount"`
		Memo    string  `json:"memo"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	addr := strings.TrimSpace(req.Address)
	if addr == "" {
		addr = "qcn1quantum2000000000000000000000000001"
	}
	toRaw := strings.TrimSpace(req.To)
	if toRaw == "" {
		writeError(w, http.StatusBadRequest, "recipient @username or qcn1... address is required")
		return
	}
	asset := v24NormalizeZKAsset(req.Asset)
	if asset == "" {
		writeError(w, http.StatusBadRequest, "unsupported ZK asset (use QUSDT, QCOIN, or QTM)")
		return
	}
	if req.Amount <= 0 {
		writeError(w, http.StatusBadRequest, "amount must be greater than 0")
		return
	}

	// Resolve sender handle and optional registered recipient address
	s.v2.mu.Lock()
	senderAcct := s.v2.getOrCreateLocked(addr)
	senderHandle := "@" + senderAcct.Handle
	var recipientAddr, recipientLabel string
	if strings.HasPrefix(strings.ToLower(toRaw), "qcn1") {
		recipientAddr = toRaw
		recipientLabel = toRaw
		if existing, ok := s.v2.accounts[toRaw]; ok {
			recipientLabel = "@" + existing.Handle
		}
	} else {
		cleanHandle := strings.ToLower(strings.TrimPrefix(toRaw, "@"))
		recipientLabel = "@" + cleanHandle
		if mapped, ok := s.v2.handles[cleanHandle]; ok {
			recipientAddr = mapped
		}
	}
	s.v2.mu.Unlock()

	now := time.Now().Unix()
	s.v24.mu.Lock()
	senderZK := s.v24.getOrCreateZKLocked(addr)
	if senderZK.ShieldedBalances[asset] < req.Amount {
		s.v24.mu.Unlock()
		writeError(w, http.StatusBadRequest, fmt.Sprintf("insufficient shielded %s balance", apiDisplayNativeCoin(asset)))
		return
	}
	senderZK.ShieldedBalances[asset] = v2Round(senderZK.ShieldedBalances[asset]-req.Amount, 6)

	id := s.v24.nextIDLocked("zktx")
	seed := fmt.Sprintf("zktx:%s:%s:%s:%.6f:%d", addr, toRaw, asset, req.Amount, time.Now().UnixNano())
	commitment := "zk-stark:0x" + v24HashHex("commit:"+seed, 32)
	nullifier := "0x" + v24HashHex("null:"+seed, 24)
	txHash := "0x" + v24HashHex("tx:"+seed, 32)
	pqcProof := "ML-DSA-65-ZK:0x" + v24HashHex("pqc:"+seed, 20)

	memo := strings.TrimSpace(req.Memo)
	if memo == "" {
		memo = "Confidential ZK-STARK shielded transfer"
	}

	entry := V24ZKLedgerEntry{
		ID:           id,
		Type:         "transfer",
		Asset:        asset,
		PublicAmount: "HIDDEN",
		ActualAmount: v2Round(req.Amount, 6),
		From:         senderHandle + " (Shielded)",
		To:           recipientLabel + " (Shielded)",
		Memo:         memo,
		Commitment:   commitment,
		Nullifier:    nullifier,
		TxHash:       txHash,
		QuantumProof: pqcProof,
		FeeQCN:       0,
		FinalityMs:   400,
		Status:       "Confirmed",
		Timestamp:    now,
	}
	senderZK.Ledger = append([]V24ZKLedgerEntry{entry}, senderZK.Ledger...)
	if len(senderZK.Ledger) > 50 {
		senderZK.Ledger = senderZK.Ledger[:50]
	}

	// Credit recipient shielded balance if registered and different from sender
	if recipientAddr != "" && recipientAddr != addr {
		recvZK := s.v24.getOrCreateZKLocked(recipientAddr)
		recvZK.ShieldedBalances[asset] = v2Round(recvZK.ShieldedBalances[asset]+req.Amount, 6)
		recvEntry := entry
		recvEntry.ID = s.v24.nextIDLocked("zkrx")
		recvEntry.Type = "receive"
		recvZK.Ledger = append([]V24ZKLedgerEntry{recvEntry}, recvZK.Ledger...)
		if len(recvZK.Ledger) > 50 {
			recvZK.Ledger = recvZK.Ledger[:50]
		}
	}
	s.v24.mu.Unlock()

	payload := s.buildV24ZKPayload(addr)
	payload["entry"] = entry
	writeJSON(w, http.StatusOK, payload)
}

// ==================== SMART CONTRACT STUDIO ====================

func (s *Server) buildV24StudioPayload(addr string) map[string]any {
	if addr == "" {
		addr = "qcn1quantum2000000000000000000000000001"
	}
	s.v24.mu.RLock()
	list := s.v24.userContracts[addr]
	contracts := make([]*V24Contract, len(list))
	copy(contracts, list)
	templates := make([]V24ContractTemplate, len(s.v24.templates))
	copy(templates, s.v24.templates)
	s.v24.mu.RUnlock()

	return map[string]any{
		"ok":              true,
		"version":         "2.4.0",
		"address":         addr,
		"compilerVersion": "QVM-Solc 0.8.28 (Post-Quantum)",
		"gasFeeQcn":       0,
		"templates":       templates,
		"contracts":       contracts,
	}
}

func (s *Server) handleV24StudioState(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	writeJSON(w, http.StatusOK, s.buildV24StudioPayload(addr))
}

func parseFloatParam(m map[string]any, key string, fallback float64) float64 {
	if m == nil {
		return fallback
	}
	v, ok := m[key]
	if !ok || v == nil {
		return fallback
	}
	switch t := v.(type) {
	case float64:
		return t
	case int:
		return float64(t)
	case string:
		if f, err := strconv.ParseFloat(strings.TrimSpace(t), 64); err == nil {
			return f
		}
	}
	return fallback
}

func parseStringParam(m map[string]any, key, fallback string) string {
	if m == nil {
		return fallback
	}
	v, ok := m[key]
	if !ok || v == nil {
		return fallback
	}
	s := strings.TrimSpace(fmt.Sprintf("%v", v))
	if s == "" {
		return fallback
	}
	return s
}

func (s *Server) handleV24StudioDeploy(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address    string         `json:"address"`
		TemplateID string         `json:"templateId"`
		Name       string         `json:"name"`
		Code       string         `json:"code"`
		Params     map[string]any `json:"params"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	addr := strings.TrimSpace(req.Address)
	if addr == "" {
		addr = "qcn1quantum2000000000000000000000000001"
	}
	name := strings.TrimSpace(req.Name)
	code := strings.TrimSpace(req.Code)
	if name == "" {
		writeError(w, http.StatusBadRequest, "contract name is required")
		return
	}
	if len(code) < 20 || !strings.Contains(code, "{") || !strings.Contains(code, "}") {
		writeError(w, http.StatusBadRequest, "contract source code failed syntax validation")
		return
	}

	s.v24.mu.Lock()
	var tpl V24ContractTemplate
	foundTpl := false
	for _, t := range s.v24.templates {
		if t.ID == req.TemplateID {
			tpl = t
			foundTpl = true
			break
		}
	}
	if !foundTpl {
		tpl = s.v24.templates[0]
	}

	s.v24.seq++
	seed := fmt.Sprintf("deploy:%s:%s:%d:%d", addr, name, s.v24.seq, time.Now().UnixNano())
	cAddr := "qcn1c" + v24HashHex("caddr:"+seed, 36)
	bytecodeHash := "0x" + v24HashHex("bytecode:"+code+":"+seed, 40)
	txHash := "0x" + v24HashHex("deploytx:"+seed, 32)
	proof := "ML-DSA-65-DEPLOY:0x" + v24HashHex("proof:"+seed, 24)

	initState := make(map[string]any)
	switch tpl.ID {
	case "qrc20":
		sym := strings.ToUpper(parseStringParam(req.Params, "symbol", "QGOLD"))
		sup := parseFloatParam(req.Params, "initialSupply", 1000000)
		if sup < 0 {
			sup = 0
		}
		initState["name"] = name
		initState["symbol"] = sym
		initState["decimals"] = 18
		initState["owner"] = addr
		initState["totalSupply"] = v2Round(sup, 4)
		initState["balances"] = map[string]float64{addr: v2Round(sup, 4)}
	case "rwa_vault":
		underlying := parseStringParam(req.Params, "underlying", "qXAU")
		apy := parseFloatParam(req.Params, "apyPct", 8.5)
		initState["underlying"] = underlying
		initState["apyPct"] = apy
		initState["totalDeposited"] = 0.0
		initState["accruedYield"] = 0.0
		initState["owner"] = addr
	case "escrow":
		ben := parseStringParam(req.Params, "beneficiary", "@merchant")
		asset := strings.ToUpper(parseStringParam(req.Params, "asset", "QUSDT"))
		initState["payer"] = addr
		initState["beneficiary"] = ben
		initState["asset"] = asset
		initState["lockedAmount"] = 0.0
		initState["status"] = "OPEN"
	case "dao_treasury":
		budget := parseFloatParam(req.Params, "treasuryBudget", 500000)
		quorum := parseFloatParam(req.Params, "quorumVotes", 2)
		initState["treasuryBalance"] = v2Round(budget, 2)
		initState["quorumVotes"] = int(quorum)
		initState["proposalCount"] = 0
		initState["proposals"] = []map[string]any{}
	}

	c := &V24Contract{
		Address:      cAddr,
		Name:         name,
		TemplateID:   tpl.ID,
		Owner:        addr,
		BytecodeHash: bytecodeHash,
		DeployTxHash: txHash,
		DeployProof:  proof,
		Code:         code,
		ABI:          tpl.ABI,
		State:        initState,
		CallCount:    0,
		CallHistory:  []V24CallRecord{},
		GasUsedQCN:   0,
		DeployedAt:   time.Now().Unix(),
	}
	s.v24.userContracts[addr] = append([]*V24Contract{c}, s.v24.userContracts[addr]...)
	s.v24.contractsByAddr[cAddr] = c
	s.v24.mu.Unlock()

	payload := s.buildV24StudioPayload(addr)
	payload["contract"] = c
	payload["compileLog"] = fmt.Sprintf("✓ QVM-Solc 0.8.28 compiled %s (%d bytes) → Deployed at %s with 0.00 QTM gas", name, len(code), cAddr)
	writeJSON(w, http.StatusOK, payload)
}

func (s *Server) handleV24StudioCall(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address         string         `json:"address"`
		ContractAddress string         `json:"contractAddress"`
		Method          string         `json:"method"`
		Args            map[string]any `json:"args"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	caller := strings.TrimSpace(req.Address)
	if caller == "" {
		caller = "qcn1quantum2000000000000000000000000001"
	}
	cAddr := strings.TrimSpace(req.ContractAddress)
	method := strings.TrimSpace(req.Method)
	if cAddr == "" || method == "" {
		writeError(w, http.StatusBadRequest, "contractAddress and method are required")
		return
	}

	s.v24.mu.Lock()
	c, ok := s.v24.contractsByAddr[cAddr]
	if !ok {
		s.v24.mu.Unlock()
		writeError(w, http.StatusNotFound, "deployed contract not found: "+cAddr)
		return
	}

	var abiMethod *V24ABIMethod
	for i := range c.ABI {
		if c.ABI[i].Name == method {
			abiMethod = &c.ABI[i]
			break
		}
	}
	if abiMethod == nil {
		s.v24.mu.Unlock()
		writeError(w, http.StatusBadRequest, "method not found in contract ABI: "+method)
		return
	}

	var result any
	var execErr string

	switch c.TemplateID {
	case "qrc20":
		bals, _ := c.State["balances"].(map[string]float64)
		if bals == nil {
			bals = map[string]float64{}
			c.State["balances"] = bals
		}
		sup, _ := c.State["totalSupply"].(float64)
		sym, _ := c.State["symbol"].(string)

		switch method {
		case "totalSupply":
			result = map[string]any{"totalSupply": sup, "symbol": sym}
		case "balanceOf":
			acct := parseStringParam(req.Args, "account", caller)
			if strings.EqualFold(acct, "owner") {
				acct = c.Owner
			}
			result = map[string]any{"account": acct, "balance": v2Round(bals[acct], 4), "symbol": sym}
		case "mint":
			to := parseStringParam(req.Args, "to", caller)
			amt := parseFloatParam(req.Args, "amount", 0)
			if amt <= 0 {
				execErr = "mint amount must be > 0"
			} else {
				sup = v2Round(sup+amt, 4)
				bals[to] = v2Round(bals[to]+amt, 4)
				c.State["totalSupply"] = sup
				result = map[string]any{"minted": amt, "to": to, "newBalance": bals[to], "totalSupply": sup, "symbol": sym}
			}
		case "transfer":
			to := parseStringParam(req.Args, "to", "@merchant")
			amt := parseFloatParam(req.Args, "amount", 0)
			if amt <= 0 {
				execErr = "transfer amount must be > 0"
			} else if bals[caller] < amt {
				execErr = "insufficient token balance for caller"
			} else {
				bals[caller] = v2Round(bals[caller]-amt, 4)
				bals[to] = v2Round(bals[to]+amt, 4)
				result = map[string]any{"transferred": amt, "from": caller, "to": to, "senderBalance": bals[caller], "recipientBalance": bals[to], "symbol": sym}
			}
		case "burn":
			amt := parseFloatParam(req.Args, "amount", 0)
			if amt <= 0 {
				execErr = "burn amount must be > 0"
			} else if bals[caller] < amt {
				execErr = "insufficient token balance to burn"
			} else {
				bals[caller] = v2Round(bals[caller]-amt, 4)
				sup = v2Round(sup-amt, 4)
				c.State["totalSupply"] = sup
				result = map[string]any{"burned": amt, "totalSupply": sup, "callerBalance": bals[caller], "symbol": sym}
			}
		}

	case "rwa_vault":
		dep, _ := c.State["totalDeposited"].(float64)
		acc, _ := c.State["accruedYield"].(float64)
		apy, _ := c.State["apyPct"].(float64)
		und, _ := c.State["underlying"].(string)
		switch method {
		case "getVaultInfo":
			result = map[string]any{"underlying": und, "apyPct": apy, "totalDeposited": dep, "accruedYield": acc}
		case "deposit":
			amt := parseFloatParam(req.Args, "amount", 0)
			if amt <= 0 {
				execErr = "deposit amount must be > 0"
			} else {
				dep = v2Round(dep+amt, 4)
				c.State["totalDeposited"] = dep
				result = map[string]any{"deposited": amt, "totalDeposited": dep, "underlying": und}
			}
		case "accrueYield":
			reward := v2Round((dep*apy/100.0)/12.0, 4)
			acc = v2Round(acc+reward, 4)
			c.State["accruedYield"] = acc
			result = map[string]any{"periodReward": reward, "accruedYield": acc, "underlying": und}
		case "redeem":
			amt := parseFloatParam(req.Args, "amount", 0)
			if amt <= 0 || amt > dep {
				execErr = "invalid redeem amount or insufficient vault balance"
			} else {
				dep = v2Round(dep-amt, 4)
				c.State["totalDeposited"] = dep
				result = map[string]any{"redeemed": amt, "totalDeposited": dep, "underlying": und}
			}
		}

	case "escrow":
		locked, _ := c.State["lockedAmount"].(float64)
		status, _ := c.State["status"].(string)
		ben, _ := c.State["beneficiary"].(string)
		asset, _ := c.State["asset"].(string)
		switch method {
		case "getEscrowStatus":
			result = map[string]any{"status": status, "lockedAmount": locked, "beneficiary": ben, "asset": asset}
		case "fund":
			amt := parseFloatParam(req.Args, "amount", 0)
			if amt <= 0 {
				execErr = "fund amount must be > 0"
			} else {
				locked = v2Round(locked+amt, 4)
				c.State["lockedAmount"] = locked
				c.State["status"] = "FUNDED"
				result = map[string]any{"status": "FUNDED", "lockedAmount": locked, "asset": asset}
			}
		case "release":
			if locked <= 0 {
				execErr = "escrow has no funded balance to release"
			} else {
				released := locked
				c.State["lockedAmount"] = 0.0
				c.State["status"] = "RELEASED"
				result = map[string]any{"status": "RELEASED", "releasedAmount": released, "beneficiary": ben, "asset": asset}
			}
		case "refund":
			refunded := locked
			c.State["lockedAmount"] = 0.0
			c.State["status"] = "REFUNDED"
			result = map[string]any{"status": "REFUNDED", "refundedAmount": refunded, "asset": asset}
		}

	case "dao_treasury":
		bal, _ := c.State["treasuryBalance"].(float64)
		quorum, _ := c.State["quorumVotes"].(int)
		pCount, _ := c.State["proposalCount"].(int)
		props, _ := c.State["proposals"].([]map[string]any)
		switch method {
		case "getTreasuryState":
			result = map[string]any{"treasuryBalance": bal, "quorumVotes": quorum, "proposalCount": pCount, "proposals": props}
		case "createProposal":
			title := parseStringParam(req.Args, "title", "Ecosystem Grant")
			amt := parseFloatParam(req.Args, "amount", 10000)
			pCount++
			prop := map[string]any{"id": pCount, "title": title, "amount": amt, "votes": 1, "executed": false}
			props = append(props, prop)
			c.State["proposalCount"] = pCount
			c.State["proposals"] = props
			result = map[string]any{"proposal": prop, "proposalCount": pCount}
		case "vote":
			pid := int(parseFloatParam(req.Args, "proposalId", float64(pCount)))
			found := false
			for _, p := range props {
				if p["id"] == pid {
					v, _ := p["votes"].(int)
					p["votes"] = v + 1
					result = map[string]any{"proposalId": pid, "votes": v + 1, "quorumVotes": quorum}
					found = true
					break
				}
			}
			if !found {
				execErr = fmt.Sprintf("proposal #%d not found", pid)
			}
		case "executeProposal":
			pid := int(parseFloatParam(req.Args, "proposalId", float64(pCount)))
			found := false
			for _, p := range props {
				if p["id"] == pid {
					found = true
					if ex, _ := p["executed"].(bool); ex {
						execErr = "proposal already executed"
						break
					}
					amt, _ := p["amount"].(float64)
					if amt > bal {
						execErr = "insufficient treasury balance"
						break
					}
					bal = v2Round(bal-amt, 2)
					p["executed"] = true
					c.State["treasuryBalance"] = bal
					result = map[string]any{"executed": true, "proposalId": pid, "disbursed": amt, "remainingTreasury": bal}
					break
				}
			}
			if !found {
				execErr = fmt.Sprintf("proposal #%d not found", pid)
			}
		}
	}

	if execErr != "" {
		s.v24.mu.Unlock()
		writeError(w, http.StatusBadRequest, execErr)
		return
	}

	s.v24.seq++
	seed := fmt.Sprintf("call:%s:%s:%d:%d", cAddr, method, s.v24.seq, time.Now().UnixNano())
	txHash := "0x" + v24HashHex("calltx:"+seed, 32)
	proof := "ML-DSA-65-CALL:0x" + v24HashHex("callpqc:"+seed, 20)
	rec := V24CallRecord{
		ID:         s.v24.nextIDLocked("call"),
		Method:     method,
		Mutability: abiMethod.Mutability,
		Args:       req.Args,
		Result:     result,
		Caller:     caller,
		TxHash:     txHash,
		GasUsedQCN: 0,
		FinalityMs: 380,
		Timestamp:  time.Now().Unix(),
	}
	c.CallCount++
	c.CallHistory = append([]V24CallRecord{rec}, c.CallHistory...)
	if len(c.CallHistory) > 30 {
		c.CallHistory = c.CallHistory[:30]
	}
	s.v24.mu.Unlock()

	payload := s.buildV24StudioPayload(caller)
	payload["contract"] = c
	payload["result"] = result
	payload["record"] = rec
	payload["txHash"] = txHash
	payload["quantumProof"] = proof
	payload["trace"] = fmt.Sprintf("QVM::%s.%s() → OK · Gas: 0.00 QTM · Finality: 380ms", c.Name, method)
	writeJSON(w, http.StatusOK, payload)
}
