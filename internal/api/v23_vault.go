package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
)

// ==================== V2.3.0: VAULT & QEXCHANGE INSTANT SYNC ====================

type V23MultisigWallet struct {
	ID           string             `json:"id"`
	Name         string             `json:"name"`
	Address      string             `json:"address"`
	Threshold    int                `json:"threshold"`
	TotalSigners int                `json:"totalSigners"`
	Scheme       string             `json:"scheme"`
	Signers      []string           `json:"signers"`
	Balances     map[string]float64 `json:"balances"`
	QuantumProof string             `json:"quantumProof"`
	CreatedAt    int64              `json:"createdAt"`
}

type V23MultisigProposal struct {
	ID           string   `json:"id"`
	WalletID     string   `json:"walletId"`
	WalletName   string   `json:"walletName"`
	To           string   `json:"to"`
	Asset        string   `json:"asset"`
	Amount       float64  `json:"amount"`
	Memo         string   `json:"memo"`
	Threshold    int      `json:"threshold"`
	Approvals    []string `json:"approvals"`
	Status       string   `json:"status"` // Pending | Executed
	TxHash       string   `json:"txHash,omitempty"`
	BlockHeight  uint64   `json:"blockHeight,omitempty"`
	QuantumProof string   `json:"quantumProof,omitempty"`
	CreatedAt    int64    `json:"createdAt"`
	ExecutedAt   int64    `json:"executedAt,omitempty"`
}

type V23ColdVaultLock struct {
	ID            string  `json:"id"`
	Asset         string  `json:"asset"`
	Amount        float64 `json:"amount"`
	AmountUSD     float64 `json:"amountUsd"`
	DelayHours    int     `json:"delayHours"`
	TxHash        string  `json:"txHash"`
	UnlockReadyAt int64   `json:"unlockReadyAt"`
	Timestamp     int64   `json:"timestamp"`
}

type V23ColdVaultState struct {
	Enabled         bool               `json:"enabled"`
	DelayHours      int                `json:"delayHours"`
	AirGapped       bool               `json:"airGapped"`
	LockedBalances  map[string]float64 `json:"lockedBalances"`
	TotalLockedUSD  float64            `json:"totalLockedUsd"`
	ProtectionScore int                `json:"protectionScore"`
	Locks           []V23ColdVaultLock `json:"locks"`
	UpdatedAt       int64              `json:"updatedAt"`
}

type V23Guardian struct {
	ID      string `json:"id"`
	Handle  string `json:"handle"`
	Address string `json:"address"`
	Label   string `json:"label"`
	Status  string `json:"status"`
	AddedAt int64  `json:"addedAt"`
}

type V23RecoveryDrill struct {
	ID                string   `json:"id"`
	Quorum            string   `json:"quorum"`
	VerifiedGuardians []string `json:"verifiedGuardians"`
	ProofHash         string   `json:"proofHash"`
	Status            string   `json:"status"`
	FinalityMs        int      `json:"finalityMs"`
	Timestamp         int64    `json:"timestamp"`
}

type V23SyncTransfer struct {
	ID           string  `json:"id"`
	Direction    string  `json:"direction"` // push | pull
	DirectionLbl string  `json:"directionLabel"`
	Asset        string  `json:"asset"`
	Amount       float64 `json:"amount"`
	AmountUSD    float64 `json:"amountUsd"`
	FeeQcn       float64 `json:"feeQcn"`
	FinalityMs   int     `json:"finalityMs"`
	Account      string  `json:"account"`
	TxHash       string  `json:"txHash"`
	QuantumProof string  `json:"quantumProof"`
	Status       string  `json:"status"`
	Timestamp    int64   `json:"timestamp"`
}

type V23ExchangeSyncState struct {
	Linked           bool               `json:"linked"`
	Account          string             `json:"account"`
	AutoDeposit      bool               `json:"autoDeposit"`
	SyncID           string             `json:"syncId"`
	LinkedAt         int64              `json:"linkedAt"`
	ExchangeBalances map[string]float64 `json:"exchangeBalances"`
	Transfers        []V23SyncTransfer  `json:"transfers"`
}

type V23UserVault struct {
	Address         string
	MultisigWallets []*V23MultisigWallet
	Proposals       []*V23MultisigProposal
	ColdVault       V23ColdVaultState
	Guardians       []V23Guardian
	RecoveryDrills  []V23RecoveryDrill
	ExchangeSync    V23ExchangeSyncState
}

type V23Store struct {
	mu     sync.RWMutex
	vaults map[string]*V23UserVault
}

func NewV23Store() *V23Store {
	return &V23Store{
		vaults: make(map[string]*V23UserVault),
	}
}

func v23AssetPriceUSD(sym string) float64 {
	switch sym {
	case "QUSDT":
		return 1.0
	case "QCOIN":
		return 1.25
	case "QCN":
		return 0.48
	case "qBTC":
		return 94850.0
	case "qETH":
		return 3420.0
	default:
		return 1.0
	}
}

func v23NormalizeVaultAsset(raw string, allowMajors bool) string {
	s := strings.TrimSpace(raw)
	switch strings.ToUpper(s) {
	case "QUSDT":
		return "QUSDT"
	case "QCOIN":
		return "QCOIN"
	case "QCN":
		return "QCN"
	case "QBTC", "BTC":
		if allowMajors {
			return "qBTC"
		}
	case "QETH", "ETH":
		if allowMajors {
			return "qETH"
		}
	}
	return ""
}

func v23NormalizeHandle(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if strings.HasPrefix(strings.ToLower(s), "qcn1") {
		return strings.ToLower(s)
	}
	if !strings.HasPrefix(s, "@") {
		return "@" + strings.ToLower(s)
	}
	return strings.ToLower(s)
}

func v23ComputeProtectionScore(cv *V23ColdVaultState, guardianCount int) int {
	score := 40
	if cv.Enabled {
		score += 30
	}
	switch cv.DelayHours {
	case 24:
		score += 6
	case 48:
		score += 10
	case 72:
		score += 14
	}
	if cv.TotalLockedUSD > 0 {
		score += 8
	}
	if guardianCount >= 3 {
		score += 8
	} else if guardianCount >= 2 {
		score += 5
	}
	if score > 100 {
		score = 100
	}
	return score
}

func v23CalcLockedUSD(locked map[string]float64) float64 {
	total := 0.0
	for sym, bal := range locked {
		total += bal * v23AssetPriceUSD(sym)
	}
	return v2Round(total, 2)
}

func (st *V23Store) getOrCreateLocked(addr, userHandle string) *V23UserVault {
	if addr == "" {
		addr = "qcn1quantum2000000000000000000000000001"
	}
	if v, ok := st.vaults[addr]; ok {
		return v
	}
	now := time.Now().Unix()
	h := userHandle
	if h == "" {
		h = "@qcoinuser"
	}
	if !strings.HasPrefix(h, "@") {
		h = "@" + h
	}
	seedWallet := &V23MultisigWallet{
		ID:           "msig-" + v2RandomHex(4),
		Name:         "QChain Core Treasury",
		Address:      "qcn1msig" + v2RandomHex(16),
		Threshold:    2,
		TotalSigners: 3,
		Scheme:       "2-of-3",
		Signers:      []string{h, "@cfo_vault", "@auditor_pqc"},
		Balances: map[string]float64{
			"QUSDT": 2500.0,
			"QCOIN": 1000.0,
			"QCN":   1500.0,
		},
		QuantumProof: "ML-DSA-65-MSIG:0x" + v2RandomHex(10),
		CreatedAt:    now - 7200,
	}
	cv := V23ColdVaultState{
		Enabled:    false,
		DelayHours: 48,
		AirGapped:  true,
		LockedBalances: map[string]float64{
			"QUSDT": 0,
			"QCOIN": 0,
			"QCN":   0,
		},
		TotalLockedUSD: 0,
		Locks:          []V23ColdVaultLock{},
		UpdatedAt:      now,
	}
	guardians := []V23Guardian{
		{
			ID:      "grd-" + v2RandomHex(3),
			Handle:  "@family_guard",
			Address: "qcn1guard" + v2RandomHex(15),
			Label:   "Primary Family Key",
			Status:  "Verified",
			AddedAt: now - 86400,
		},
		{
			ID:      "grd-" + v2RandomHex(3),
			Handle:  "@hardware_safe",
			Address: "qcn1guard" + v2RandomHex(15),
			Label:   "Offline Hardware Backup",
			Status:  "Verified",
			AddedAt: now - 43200,
		},
	}
	cv.ProtectionScore = v23ComputeProtectionScore(&cv, len(guardians))

	v := &V23UserVault{
		Address:         addr,
		MultisigWallets: []*V23MultisigWallet{seedWallet},
		Proposals:       []*V23MultisigProposal{},
		ColdVault:       cv,
		Guardians:       guardians,
		RecoveryDrills:  []V23RecoveryDrill{},
		ExchangeSync: V23ExchangeSyncState{
			Linked:      false,
			Account:     "",
			AutoDeposit: true,
			SyncID:      "",
			LinkedAt:    0,
			ExchangeBalances: map[string]float64{
				"QUSDT": 500.0,
				"QCOIN": 200.0,
				"QCN":   300.0,
				"qBTC":  0.01,
				"qETH":  0.2,
			},
			Transfers: []V23SyncTransfer{},
		},
	}
	st.vaults[addr] = v
	return v
}

func (s *Server) registerV23Routes() {
	s.mux.HandleFunc("/api/v23/vault/state", s.handleV23VaultState)
	s.mux.HandleFunc("/api/v23/vault/multisig/create", s.handleV23MultisigCreate)
	s.mux.HandleFunc("/api/v23/vault/multisig/propose", s.handleV23MultisigPropose)
	s.mux.HandleFunc("/api/v23/vault/multisig/approve", s.handleV23MultisigApprove)
	s.mux.HandleFunc("/api/v23/vault/coldvault/toggle", s.handleV23ColdVaultToggle)
	s.mux.HandleFunc("/api/v23/vault/coldvault/deposit", s.handleV23ColdVaultDeposit)
	s.mux.HandleFunc("/api/v23/vault/guardians/add", s.handleV23GuardiansAdd)
	s.mux.HandleFunc("/api/v23/vault/guardians/remove", s.handleV23GuardiansRemove)
	s.mux.HandleFunc("/api/v23/vault/guardians/recover", s.handleV23GuardiansRecover)
	s.mux.HandleFunc("/api/v23/vault/exchange-sync/link", s.handleV23ExchangeSyncLink)
	s.mux.HandleFunc("/api/v23/vault/exchange-sync/transfer", s.handleV23ExchangeSyncTransfer)
}

func (s *Server) buildV23StatePayload(addr string) map[string]any {
	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(addr)
	bals := make(map[string]float64, len(acct.Balances))
	for k, val := range acct.Balances {
		bals[k] = v2Round(val, 6)
	}
	handle := "@" + acct.Handle
	s.v2.mu.Unlock()

	s.v23.mu.Lock()
	v := s.v23.getOrCreateLocked(addr, handle)
	v.ColdVault.TotalLockedUSD = v23CalcLockedUSD(v.ColdVault.LockedBalances)
	v.ColdVault.ProtectionScore = v23ComputeProtectionScore(&v.ColdVault, len(v.Guardians))
	gCount := len(v.Guardians)
	denom := gCount
	if denom < 3 {
		denom = 3
	}
	payload := map[string]any{
		"ok":                true,
		"version":           "2.3.0",
		"address":           addr,
		"handle":            handle,
		"balances":          bals,
		"multisigWallets":   v.MultisigWallets,
		"proposals":         v.Proposals,
		"coldVault":         v.ColdVault,
		"guardians":         v.Guardians,
		"guardianThreshold": fmt.Sprintf("2-of-%d", denom),
		"recoveryDrills":    v.RecoveryDrills,
		"exchangeSync":      v.ExchangeSync,
	}
	s.v23.mu.Unlock()
	return payload
}

func (s *Server) handleV23VaultState(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	if addr == "" {
		addr = "qcn1quantum2000000000000000000000000001"
	}
	writeJSON(w, http.StatusOK, s.buildV23StatePayload(addr))
}

func (s *Server) handleV23MultisigCreate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address        string   `json:"address"`
		Name           string   `json:"name"`
		Threshold      int      `json:"threshold"`
		Signers        []string `json:"signers"`
		Asset          string   `json:"asset"`
		InitialDeposit float64  `json:"initialDeposit"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Address == "" {
		req.Address = "qcn1quantum2000000000000000000000000001"
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		writeError(w, http.StatusBadRequest, "team wallet name is required")
		return
	}
	threshold := req.Threshold
	totalSigners := 3
	if threshold == 3 {
		totalSigners = 5
	} else {
		threshold = 2
		totalSigners = 3
	}
	asset := v23NormalizeVaultAsset(req.Asset, false)
	if asset == "" {
		asset = "QUSDT"
	}
	if req.InitialDeposit < 0 {
		writeError(w, http.StatusBadRequest, "initialDeposit cannot be negative")
		return
	}

	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(req.Address)
	userHandle := "@" + acct.Handle
	if req.InitialDeposit > 0 {
		if acct.Balances[asset] < req.InitialDeposit {
			avail := acct.Balances[asset]
			s.v2.mu.Unlock()
			writeError(w, http.StatusBadRequest, fmt.Sprintf("insufficient %s balance (available: %.4f)", apiDisplayNativeCoin(asset), avail))
			return
		}
		acct.Balances[asset] = v2Round(acct.Balances[asset]-req.InitialDeposit, 6)
	}
	s.v2.mu.Unlock()

	signers := []string{userHandle}
	seen := map[string]bool{userHandle: true}
	for _, raw := range req.Signers {
		for _, part := range strings.Split(raw, ",") {
			norm := v23NormalizeHandle(part)
			if norm != "" && !seen[norm] {
				seen[norm] = true
				signers = append(signers, norm)
			}
		}
	}
	defaults := []string{"@cosigner_alpha", "@cosigner_beta", "@treasury_ops", "@pqc_auditor"}
	for _, d := range defaults {
		if len(signers) >= totalSigners {
			break
		}
		if !seen[d] {
			seen[d] = true
			signers = append(signers, d)
		}
	}
	if len(signers) > totalSigners {
		signers = signers[:totalSigners]
	}

	wallet := &V23MultisigWallet{
		ID:           "msig-" + v2RandomHex(4),
		Name:         name,
		Address:      "qcn1msig" + v2RandomHex(16),
		Threshold:    threshold,
		TotalSigners: len(signers),
		Scheme:       fmt.Sprintf("%d-of-%d", threshold, len(signers)),
		Signers:      signers,
		Balances: map[string]float64{
			"QUSDT": 0,
			"QCOIN": 0,
			"QCN":   0,
		},
		QuantumProof: "ML-DSA-65-MSIG:0x" + v2RandomHex(10),
		CreatedAt:    time.Now().Unix(),
	}
	if req.InitialDeposit > 0 {
		wallet.Balances[asset] = v2Round(req.InitialDeposit, 6)
	}

	s.v23.mu.Lock()
	v := s.v23.getOrCreateLocked(req.Address, userHandle)
	v.MultisigWallets = append([]*V23MultisigWallet{wallet}, v.MultisigWallets...)
	s.v23.mu.Unlock()

	payload := s.buildV23StatePayload(req.Address)
	payload["wallet"] = wallet
	writeJSON(w, http.StatusOK, payload)
}

func (s *Server) handleV23MultisigPropose(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address  string  `json:"address"`
		WalletID string  `json:"walletId"`
		To       string  `json:"to"`
		Asset    string  `json:"asset"`
		Amount   float64 `json:"amount"`
		Memo     string  `json:"memo"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Address == "" {
		req.Address = "qcn1quantum2000000000000000000000000001"
	}
	asset := v23NormalizeVaultAsset(req.Asset, false)
	if asset == "" {
		writeError(w, http.StatusBadRequest, "unsupported asset (use QUSDT, QCOIN, or QTM)")
		return
	}
	to := strings.TrimSpace(req.To)
	if to == "" || req.Amount <= 0 {
		writeError(w, http.StatusBadRequest, "recipient and positive amount are required")
		return
	}

	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(req.Address)
	userHandle := "@" + acct.Handle
	s.v2.mu.Unlock()

	s.v23.mu.Lock()
	v := s.v23.getOrCreateLocked(req.Address, userHandle)
	var target *V23MultisigWallet
	for _, mw := range v.MultisigWallets {
		if mw.ID == req.WalletID {
			target = mw
			break
		}
	}
	if target == nil && len(v.MultisigWallets) > 0 {
		target = v.MultisigWallets[0]
	}
	if target == nil {
		s.v23.mu.Unlock()
		writeError(w, http.StatusNotFound, "multi-sig wallet not found")
		return
	}
	if target.Balances[asset] < req.Amount {
		avail := target.Balances[asset]
		s.v23.mu.Unlock()
		writeError(w, http.StatusBadRequest, fmt.Sprintf("insufficient team wallet %s balance (available: %.4f)", apiDisplayNativeCoin(asset), avail))
		return
	}

	prop := &V23MultisigProposal{
		ID:         "prop-" + v2RandomHex(4),
		WalletID:   target.ID,
		WalletName: target.Name,
		To:         v23NormalizeHandle(to),
		Asset:      asset,
		Amount:     v2Round(req.Amount, 6),
		Memo:       strings.TrimSpace(req.Memo),
		Threshold:  target.Threshold,
		Approvals:  []string{userHandle},
		Status:     "Pending",
		CreatedAt:  time.Now().Unix(),
	}
	if prop.Memo == "" {
		prop.Memo = "Team Treasury Payout"
	}
	v.Proposals = append([]*V23MultisigProposal{prop}, v.Proposals...)
	s.v23.mu.Unlock()

	payload := s.buildV23StatePayload(req.Address)
	payload["proposal"] = prop
	writeJSON(w, http.StatusOK, payload)
}

func (s *Server) handleV23MultisigApprove(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address    string `json:"address"`
		ProposalID string `json:"proposalId"`
		Approver   string `json:"approver"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Address == "" {
		req.Address = "qcn1quantum2000000000000000000000000001"
	}

	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(req.Address)
	userHandle := "@" + acct.Handle
	s.v2.mu.Unlock()

	s.v23.mu.Lock()
	v := s.v23.getOrCreateLocked(req.Address, userHandle)
	var prop *V23MultisigProposal
	for _, p := range v.Proposals {
		if p.ID == req.ProposalID {
			prop = p
			break
		}
	}
	if prop == nil {
		s.v23.mu.Unlock()
		writeError(w, http.StatusNotFound, "proposal not found")
		return
	}
	if prop.Status == "Executed" {
		s.v23.mu.Unlock()
		payload := s.buildV23StatePayload(req.Address)
		payload["proposal"] = prop
		writeJSON(w, http.StatusOK, payload)
		return
	}

	var wallet *V23MultisigWallet
	for _, mw := range v.MultisigWallets {
		if mw.ID == prop.WalletID {
			wallet = mw
			break
		}
	}
	if wallet == nil {
		s.v23.mu.Unlock()
		writeError(w, http.StatusNotFound, "multi-sig wallet not found")
		return
	}

	approver := v23NormalizeHandle(req.Approver)
	alreadyApproved := func(h string) bool {
		for _, a := range prop.Approvals {
			if strings.EqualFold(a, h) {
				return true
			}
		}
		return false
	}
	if approver == "" || alreadyApproved(approver) {
		for _, signer := range wallet.Signers {
			if !alreadyApproved(signer) {
				approver = signer
				break
			}
		}
	}
	if approver == "" {
		approver = fmt.Sprintf("@cosigner_%d", len(prop.Approvals)+1)
	}
	if !alreadyApproved(approver) {
		prop.Approvals = append(prop.Approvals, approver)
	}

	executed := false
	if len(prop.Approvals) >= prop.Threshold {
		if wallet.Balances[prop.Asset] < prop.Amount {
			avail := wallet.Balances[prop.Asset]
			s.v23.mu.Unlock()
			writeError(w, http.StatusBadRequest, fmt.Sprintf("insufficient team wallet %s balance (available: %.4f)", apiDisplayNativeCoin(prop.Asset), avail))
			return
		}
		wallet.Balances[prop.Asset] = v2Round(wallet.Balances[prop.Asset]-prop.Amount, 6)
		prop.Status = "Executed"
		prop.TxHash = "0x" + v2RandomHex(16)
		st := s.node.GetStats()
		prop.BlockHeight = st.BlockHeight + 1
		prop.QuantumProof = "ML-DSA-65-THRESHOLD:0x" + v2RandomHex(12)
		prop.ExecutedAt = time.Now().Unix()
		executed = true
	}
	s.v23.mu.Unlock()

	payload := s.buildV23StatePayload(req.Address)
	payload["proposal"] = prop
	payload["executed"] = executed
	writeJSON(w, http.StatusOK, payload)
}

func (s *Server) handleV23ColdVaultToggle(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address    string `json:"address"`
		Enabled    *bool  `json:"enabled"`
		DelayHours int    `json:"delayHours"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Address == "" {
		req.Address = "qcn1quantum2000000000000000000000000001"
	}

	s.v23.mu.Lock()
	v := s.v23.getOrCreateLocked(req.Address, "")
	if req.Enabled != nil {
		v.ColdVault.Enabled = *req.Enabled
	} else {
		v.ColdVault.Enabled = !v.ColdVault.Enabled
	}
	if req.DelayHours == 24 || req.DelayHours == 48 || req.DelayHours == 72 {
		v.ColdVault.DelayHours = req.DelayHours
	}
	v.ColdVault.UpdatedAt = time.Now().Unix()
	v.ColdVault.TotalLockedUSD = v23CalcLockedUSD(v.ColdVault.LockedBalances)
	v.ColdVault.ProtectionScore = v23ComputeProtectionScore(&v.ColdVault, len(v.Guardians))
	s.v23.mu.Unlock()

	writeJSON(w, http.StatusOK, s.buildV23StatePayload(req.Address))
}

func (s *Server) handleV23ColdVaultDeposit(w http.ResponseWriter, r *http.Request) {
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
	if req.Address == "" {
		req.Address = "qcn1quantum2000000000000000000000000001"
	}
	asset := v23NormalizeVaultAsset(req.Asset, false)
	if asset == "" {
		writeError(w, http.StatusBadRequest, "unsupported asset (use QUSDT, QCOIN, or QTM)")
		return
	}
	if req.Amount <= 0 {
		writeError(w, http.StatusBadRequest, "amount must be positive")
		return
	}

	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(req.Address)
	if acct.Balances[asset] < req.Amount {
		avail := acct.Balances[asset]
		s.v2.mu.Unlock()
		writeError(w, http.StatusBadRequest, fmt.Sprintf("insufficient %s balance (available: %.4f)", apiDisplayNativeCoin(asset), avail))
		return
	}
	acct.Balances[asset] = v2Round(acct.Balances[asset]-req.Amount, 6)
	userHandle := "@" + acct.Handle
	s.v2.mu.Unlock()

	now := time.Now().Unix()
	s.v23.mu.Lock()
	v := s.v23.getOrCreateLocked(req.Address, userHandle)
	v.ColdVault.Enabled = true
	v.ColdVault.LockedBalances[asset] = v2Round(v.ColdVault.LockedBalances[asset]+req.Amount, 6)
	lockRec := V23ColdVaultLock{
		ID:            "cvl-" + v2RandomHex(4),
		Asset:         asset,
		Amount:        v2Round(req.Amount, 6),
		AmountUSD:     v2Round(req.Amount*v23AssetPriceUSD(asset), 2),
		DelayHours:    v.ColdVault.DelayHours,
		TxHash:        "0x" + v2RandomHex(16),
		UnlockReadyAt: now + int64(v.ColdVault.DelayHours*3600),
		Timestamp:     now,
	}
	v.ColdVault.Locks = append([]V23ColdVaultLock{lockRec}, v.ColdVault.Locks...)
	if len(v.ColdVault.Locks) > 25 {
		v.ColdVault.Locks = v.ColdVault.Locks[:25]
	}
	v.ColdVault.TotalLockedUSD = v23CalcLockedUSD(v.ColdVault.LockedBalances)
	v.ColdVault.ProtectionScore = v23ComputeProtectionScore(&v.ColdVault, len(v.Guardians))
	v.ColdVault.UpdatedAt = now
	s.v23.mu.Unlock()

	payload := s.buildV23StatePayload(req.Address)
	payload["lock"] = lockRec
	writeJSON(w, http.StatusOK, payload)
}

func (s *Server) handleV23GuardiansAdd(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address  string `json:"address"`
		Guardian string `json:"guardian"`
		Label    string `json:"label"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Address == "" {
		req.Address = "qcn1quantum2000000000000000000000000001"
	}
	norm := v23NormalizeHandle(req.Guardian)
	if norm == "" {
		writeError(w, http.StatusBadRequest, "guardian @username or qcn1 address is required")
		return
	}

	s.v23.mu.Lock()
	v := s.v23.getOrCreateLocked(req.Address, "")
	if len(v.Guardians) >= 5 {
		s.v23.mu.Unlock()
		writeError(w, http.StatusBadRequest, "maximum 5 social recovery guardians allowed")
		return
	}
	for _, g := range v.Guardians {
		if strings.EqualFold(g.Handle, norm) || strings.EqualFold(g.Address, norm) {
			s.v23.mu.Unlock()
			writeError(w, http.StatusBadRequest, "guardian already registered")
			return
		}
	}
	gAddr := norm
	gHandle := norm
	if strings.HasPrefix(norm, "@") {
		gAddr = "qcn1guard" + v2RandomHex(15)
	} else {
		gHandle = "@" + norm[len(norm)-6:]
	}
	lbl := strings.TrimSpace(req.Label)
	if lbl == "" {
		lbl = "Trusted Recovery Guardian"
	}
	grd := V23Guardian{
		ID:      "grd-" + v2RandomHex(3),
		Handle:  gHandle,
		Address: gAddr,
		Label:   lbl,
		Status:  "Verified",
		AddedAt: time.Now().Unix(),
	}
	v.Guardians = append(v.Guardians, grd)
	v.ColdVault.ProtectionScore = v23ComputeProtectionScore(&v.ColdVault, len(v.Guardians))
	s.v23.mu.Unlock()

	payload := s.buildV23StatePayload(req.Address)
	payload["guardian"] = grd
	writeJSON(w, http.StatusOK, payload)
}

func (s *Server) handleV23GuardiansRemove(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address    string `json:"address"`
		GuardianID string `json:"guardianId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Address == "" {
		req.Address = "qcn1quantum2000000000000000000000000001"
	}

	s.v23.mu.Lock()
	v := s.v23.getOrCreateLocked(req.Address, "")
	filtered := make([]V23Guardian, 0, len(v.Guardians))
	for _, g := range v.Guardians {
		if g.ID != req.GuardianID {
			filtered = append(filtered, g)
		}
	}
	v.Guardians = filtered
	v.ColdVault.ProtectionScore = v23ComputeProtectionScore(&v.ColdVault, len(v.Guardians))
	s.v23.mu.Unlock()

	writeJSON(w, http.StatusOK, s.buildV23StatePayload(req.Address))
}

func (s *Server) handleV23GuardiansRecover(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address string `json:"address"`
		Mode    string `json:"mode"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Address == "" {
		req.Address = "qcn1quantum2000000000000000000000000001"
	}

	s.v23.mu.Lock()
	v := s.v23.getOrCreateLocked(req.Address, "")
	if len(v.Guardians) < 2 {
		s.v23.mu.Unlock()
		writeError(w, http.StatusBadRequest, "at least 2 guardians are required for a 2-of-3 recovery drill")
		return
	}
	verified := []string{v.Guardians[0].Handle, v.Guardians[1].Handle}
	denom := len(v.Guardians)
	if denom < 3 {
		denom = 3
	}
	drill := V23RecoveryDrill{
		ID:                "rec-" + v2RandomHex(4),
		Quorum:            fmt.Sprintf("2-of-%d", denom),
		VerifiedGuardians: verified,
		ProofHash:         "ML-DSA-65-RECOVERY:0x" + v2RandomHex(14),
		Status:            "Verified",
		FinalityMs:        360,
		Timestamp:         time.Now().Unix(),
	}
	v.RecoveryDrills = append([]V23RecoveryDrill{drill}, v.RecoveryDrills...)
	if len(v.RecoveryDrills) > 15 {
		v.RecoveryDrills = v.RecoveryDrills[:15]
	}
	s.v23.mu.Unlock()

	payload := s.buildV23StatePayload(req.Address)
	payload["drill"] = drill
	writeJSON(w, http.StatusOK, payload)
}

func (s *Server) handleV23ExchangeSyncLink(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address     string `json:"address"`
		Account     string `json:"account"`
		AutoDeposit *bool  `json:"autoDeposit"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Address == "" {
		req.Address = "qcn1quantum2000000000000000000000000001"
	}
	acctInput := strings.TrimSpace(req.Account)

	s.v23.mu.Lock()
	v := s.v23.getOrCreateLocked(req.Address, "")
	if acctInput != "" {
		v.ExchangeSync.Account = acctInput
		v.ExchangeSync.Linked = true
		if v.ExchangeSync.SyncID == "" {
			v.ExchangeSync.SyncID = "QEX-SYNC-" + strings.ToUpper(v2RandomHex(4))
		}
		v.ExchangeSync.LinkedAt = time.Now().Unix()
	} else if !v.ExchangeSync.Linked {
		s.v23.mu.Unlock()
		writeError(w, http.StatusBadRequest, "enter a QExchange email or @handle to link")
		return
	}
	if req.AutoDeposit != nil {
		v.ExchangeSync.AutoDeposit = *req.AutoDeposit
	}
	s.v23.mu.Unlock()

	writeJSON(w, http.StatusOK, s.buildV23StatePayload(req.Address))
}

func (s *Server) handleV23ExchangeSyncTransfer(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address   string  `json:"address"`
		Direction string  `json:"direction"` // push | pull
		Asset     string  `json:"asset"`
		Amount    float64 `json:"amount"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Address == "" {
		req.Address = "qcn1quantum2000000000000000000000000001"
	}
	dir := strings.ToLower(strings.TrimSpace(req.Direction))
	if dir != "push" && dir != "pull" {
		writeError(w, http.StatusBadRequest, "direction must be 'push' or 'pull'")
		return
	}
	asset := v23NormalizeVaultAsset(req.Asset, true)
	if asset == "" {
		writeError(w, http.StatusBadRequest, "unsupported asset (use QUSDT, QCOIN, QTM, qBTC, or qETH)")
		return
	}
	if req.Amount <= 0 {
		writeError(w, http.StatusBadRequest, "amount must be positive")
		return
	}

	s.v23.mu.Lock()
	v := s.v23.getOrCreateLocked(req.Address, "")
	if !v.ExchangeSync.Linked {
		s.v23.mu.Unlock()
		writeError(w, http.StatusBadRequest, "link your QExchange account first")
		return
	}
	if dir == "pull" && v.ExchangeSync.ExchangeBalances[asset] < req.Amount {
		avail := v.ExchangeSync.ExchangeBalances[asset]
		s.v23.mu.Unlock()
		writeError(w, http.StatusBadRequest, fmt.Sprintf("insufficient QExchange %s balance (available: %.4f)", apiDisplayNativeCoin(asset), avail))
		return
	}
	linkedAcct := v.ExchangeSync.Account
	s.v23.mu.Unlock()

	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(req.Address)
	if dir == "push" {
		if acct.Balances[asset] < req.Amount {
			avail := acct.Balances[asset]
			s.v2.mu.Unlock()
			writeError(w, http.StatusBadRequest, fmt.Sprintf("insufficient QChain %s balance (available: %.4f)", apiDisplayNativeCoin(asset), avail))
			return
		}
		acct.Balances[asset] = v2Round(acct.Balances[asset]-req.Amount, 6)
	} else {
		acct.Balances[asset] = v2Round(acct.Balances[asset]+req.Amount, 6)
	}
	s.v2.mu.Unlock()

	dirLabel := "Push to QExchange"
	if dir == "pull" {
		dirLabel = "Pull from QExchange"
	}
	tr := V23SyncTransfer{
		ID:           "sync-" + v2RandomHex(4),
		Direction:    dir,
		DirectionLbl: dirLabel,
		Asset:        asset,
		Amount:       v2Round(req.Amount, 6),
		AmountUSD:    v2Round(req.Amount*v23AssetPriceUSD(asset), 2),
		FeeQcn:       0.0,
		FinalityMs:   380,
		Account:      linkedAcct,
		TxHash:       "0x" + v2RandomHex(16),
		QuantumProof: "ML-DSA-65-SYNC:0x" + v2RandomHex(12),
		Status:       "Confirmed",
		Timestamp:    time.Now().Unix(),
	}

	s.v23.mu.Lock()
	v = s.v23.getOrCreateLocked(req.Address, "")
	if dir == "push" {
		v.ExchangeSync.ExchangeBalances[asset] = v2Round(v.ExchangeSync.ExchangeBalances[asset]+req.Amount, 6)
	} else {
		v.ExchangeSync.ExchangeBalances[asset] = v2Round(v.ExchangeSync.ExchangeBalances[asset]-req.Amount, 6)
	}
	v.ExchangeSync.Transfers = append([]V23SyncTransfer{tr}, v.ExchangeSync.Transfers...)
	if len(v.ExchangeSync.Transfers) > 30 {
		v.ExchangeSync.Transfers = v.ExchangeSync.Transfers[:30]
	}
	s.v23.mu.Unlock()

	payload := s.buildV23StatePayload(req.Address)
	payload["transfer"] = tr
	writeJSON(w, http.StatusOK, payload)
}
