package api

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	v21BridgeFeeRate = 0.0005 // 0.05%
	v21TotalSupply   = 100000000.0
)

var v21SupportedChains = []string{
	"QCOIN Chain",
	"BSC Mainnet",
	"Ethereum",
	"Solana",
	"Arbitrum",
}

var v21BridgeAssets = map[string]bool{
	"QCOIN": true,
	"QCN":   true,
	"QUSDT": true,
	"qBTC":  true,
	"qETH":  true,
}

type V21BridgeTransfer struct {
	ID           string  `json:"id"`
	FromChain    string  `json:"fromChain"`
	ToChain      string  `json:"toChain"`
	Asset        string  `json:"asset"`
	Amount       float64 `json:"amount"`
	Fee          float64 `json:"fee"`
	NetAmount    float64 `json:"netAmount"`
	EstArrival   string  `json:"estArrival"`
	ProofHash    string  `json:"proofHash"`
	PQCProof     string  `json:"pqcProof"`
	Status       string  `json:"status"`
	Timestamp    int64   `json:"timestamp"`
}

type V21Validator struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Region      string  `json:"region"`
	Uptime      float64 `json:"uptime"`
	Commission  float64 `json:"commission"`
	APR         float64 `json:"apr"`
	VotingPower float64 `json:"votingPower"`
	Status      string  `json:"status"`
}

type V21Delegation struct {
	ValidatorID    string  `json:"validatorId"`
	ValidatorName  string  `json:"validatorName"`
	DelegatedQcoin float64 `json:"delegatedQcoin"`
	PendingRewards float64 `json:"pendingRewards"`
	APR            float64 `json:"apr"`
	UpdatedAt      int64   `json:"updatedAt"`
}

type V21LaunchpadProject struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Category    string  `json:"category"`
	Tagline     string  `json:"tagline"`
	TokenSymbol string  `json:"tokenSymbol"`
	PayAsset    string  `json:"payAsset"`
	TokenPrice  float64 `json:"tokenPrice"`
	TargetRaise float64 `json:"targetRaise"`
	Raised      float64 `json:"raised"`
	Status      string  `json:"status"`
	EndsIn      string  `json:"endsIn"`
}

type V21Allocation struct {
	ProjectID       string  `json:"projectId"`
	ProjectName     string  `json:"projectName"`
	PayAsset        string  `json:"payAsset"`
	TokenSymbol     string  `json:"tokenSymbol"`
	Committed       float64 `json:"committed"`
	TokensAllocated float64 `json:"tokensAllocated"`
	ClaimedTokens   float64 `json:"claimedTokens"`
	ClaimableTokens float64 `json:"claimableTokens"`
	LastClaimHash   string  `json:"lastClaimHash,omitempty"`
}

type V21Proposal struct {
	ID           string  `json:"id"`
	Title        string  `json:"title"`
	Summary      string  `json:"summary"`
	Category     string  `json:"category"`
	Proposer     string  `json:"proposer"`
	ForVotes     float64 `json:"forVotes"`
	AgainstVotes float64 `json:"againstVotes"`
	AbstainVotes float64 `json:"abstainVotes"`
	Status       string  `json:"status"`
	EndsIn       string  `json:"endsIn"`
	CreatedAt    int64   `json:"createdAt"`
}

type V21BurnEvent struct {
	ID        string  `json:"id"`
	BurnHash  string  `json:"burnHash"`
	Source    string  `json:"source"`
	Amount    float64 `json:"amount"`
	Burner    string  `json:"burner"`
	Timestamp int64   `json:"timestamp"`
}

type V21UserState struct {
	BridgeHistory []V21BridgeTransfer       `json:"bridgeHistory"`
	Delegations   map[string]*V21Delegation `json:"delegations"`
	Allocations   map[string]*V21Allocation `json:"allocations"`
	Votes         map[string]string         `json:"votes"`
}

type V21Store struct {
	mu           sync.RWMutex
	users        map[string]*V21UserState
	validators   []*V21Validator
	projects     []*V21LaunchpadProject
	proposals    []*V21Proposal
	nextQipNum   int
	totalBurned  float64
	burnLog      []V21BurnEvent
}

func NewV21Store() *V21Store {
	now := time.Now().Unix()
	return &V21Store{
		users: make(map[string]*V21UserState),
		validators: []*V21Validator{
			{ID: "val-genesis", Name: "QCOIN Genesis Validator", Region: "Global Core", Uptime: 99.99, Commission: 3.0, APR: 22.4, VotingPower: 16840000, Status: "Active"},
			{ID: "val-quantum-asia", Name: "Quantum Shield Asia", Region: "Singapore · Karachi", Uptime: 99.97, Commission: 4.0, APR: 24.0, VotingPower: 12450000, Status: "Active"},
			{ID: "val-proton-relay", Name: "Proton Zero-Gas Relay", Region: "Frankfurt · Zurich", Uptime: 99.95, Commission: 5.0, APR: 19.8, VotingPower: 10630000, Status: "Active"},
			{ID: "val-ai-guild", Name: "AI Compute Guild", Region: "Tokyo · Virginia", Uptime: 99.92, Commission: 4.5, APR: 18.5, VotingPower: 8500000, Status: "Active"},
		},
		projects: []*V21LaunchpadProject{
			{
				ID:          "lp-quantum-ai",
				Name:        "QuantumAI GPU Cloud IDO",
				Category:    "AI Compute IDO",
				Tagline:     "Decentralized H200 & B200 inference clusters settled natively on QCOIN L1",
				TokenSymbol: "QAI",
				PayAsset:    "QUSDT",
				TokenPrice:  0.25,
				TargetRaise: 2500000,
				Raised:      1945000,
				Status:      "Live",
				EndsIn:      "2d 11h",
			},
			{
				ID:          "lp-dubai-rwa",
				Name:        "Dubai Marina Tower RWA Series B",
				Category:    "Fractional RWA",
				Tagline:     "Income-producing luxury waterfront residences with 9.4% net rental yield",
				TokenSymbol: "DMRWA",
				PayAsset:    "QUSDT",
				TokenPrice:  50.0,
				TargetRaise: 5000000,
				Raised:      4120000,
				Status:      "Live",
				EndsIn:      "4d 06h",
			},
			{
				ID:          "lp-proton-pay",
				Name:        "ProtonPay Global Merchant Network",
				Category:    "0-Gas Payments IDO",
				Tagline:     "Instant 0.4s @username merchant POS & cross-border settlement rail",
				TokenSymbol: "PPAY",
				PayAsset:    "QCOIN",
				TokenPrice:  0.50,
				TargetRaise: 1200000,
				Raised:      864000,
				Status:      "Live",
				EndsIn:      "3d 19h",
			},
		},
		proposals: []*V21Proposal{
			{
				ID:           "QIP-14",
				Title:        "Increase RWA Treasury Yield Share to 40%",
				Summary:      "Routes 40% of sovereign T-Bill & real-estate protocol fees directly to active QCOIN stakers and LP providers.",
				Category:     "Treasury & RWA",
				Proposer:     "@treasury",
				ForVotes:     18420000,
				AgainstVotes: 3150000,
				AbstainVotes: 1210000,
				Status:       "Active",
				EndsIn:       "3d 14h",
				CreatedAt:    now - 86400*2,
			},
			{
				ID:           "QIP-15",
				Title:        "Burn 25% of Bridge & DEX Fees Monthly",
				Summary:      "Automates a monthly ML-DSA-65 verified buyback-and-burn of 25% of Quantum Bridge & AMM protocol revenue.",
				Category:     "Tokenomics",
				Proposer:     "@validator",
				ForVotes:     24680000,
				AgainstVotes: 1420000,
				AbstainVotes: 890000,
				Status:       "Active",
				EndsIn:       "5d 08h",
				CreatedAt:    now - 86400,
			},
		},
		nextQipNum:  16,
		totalBurned: 4825410.50,
		burnLog: []V21BurnEvent{
			{ID: "burn-103", BurnHash: "0x" + v2RandomHex(16), Source: "Quantum Bridge Fee Auto-Burn", Amount: 14250.00, Burner: "0x0000...dEaD", Timestamp: now - 1800},
			{ID: "burn-102", BurnHash: "0x" + v2RandomHex(16), Source: "DeFi AMM Protocol Buyback", Amount: 28900.50, Burner: "0x0000...dEaD", Timestamp: now - 7200},
			{ID: "burn-101", BurnHash: "0x" + v2RandomHex(16), Source: "Launchpad Listing Fee Burn", Amount: 9500.00, Burner: "0x0000...dEaD", Timestamp: now - 21600},
		},
	}
}

func (st *V21Store) getOrCreateUserLocked(addr string) *V21UserState {
	addr = strings.TrimSpace(addr)
	if addr == "" {
		addr = "qcn1default0000000000000000000000000000"
	}
	if u, ok := st.users[addr]; ok {
		return u
	}
	now := time.Now().Unix()
	u := &V21UserState{
		BridgeHistory: []V21BridgeTransfer{
			{
				ID:         "qbr-" + v2RandomHex(4),
				FromChain:  "BSC Mainnet",
				ToChain:    "QCOIN Chain",
				Asset:      "QUSDT",
				Amount:     500.0,
				Fee:        0.25,
				NetAmount:  499.75,
				EstArrival: "~12s",
				ProofHash:  "0x" + v2RandomHex(16),
				PQCProof:   "ML-DSA-65 Relay Verified",
				Status:     "Finalized",
				Timestamp:  now - 2400,
			},
			{
				ID:         "qbr-" + v2RandomHex(4),
				FromChain:  "QCOIN Chain",
				ToChain:    "Ethereum",
				Asset:      "qETH",
				Amount:     0.25,
				Fee:        0.0001,
				NetAmount:  0.2499,
				EstArrival: "~12s",
				ProofHash:  "0x" + v2RandomHex(16),
				PQCProof:   "ML-DSA-65 Relay Verified",
				Status:     "Finalized",
				Timestamp:  now - 5400,
			},
		},
		Delegations: map[string]*V21Delegation{
			"val-genesis": {
				ValidatorID:    "val-genesis",
				ValidatorName:  "QCOIN Genesis Validator",
				DelegatedQcoin: 150.0,
				PendingRewards: 4.85,
				APR:            22.4,
				UpdatedAt:      now - 3600,
			},
		},
		Allocations: make(map[string]*V21Allocation),
		Votes:       make(map[string]string),
	}
	st.users[addr] = u
	return u
}

func (s *Server) registerV21Routes() {
	s.mux.HandleFunc("/api/v21/overview", s.handleV21Overview)
	s.mux.HandleFunc("/api/v21/bridge/transfer", s.handleV21BridgeTransfer)
	s.mux.HandleFunc("/api/v21/validators/delegate", s.handleV21ValidatorDelegate)
	s.mux.HandleFunc("/api/v21/validators/claim", s.handleV21ValidatorClaim)
	s.mux.HandleFunc("/api/v21/validators/unbond", s.handleV21ValidatorUnbond)
	s.mux.HandleFunc("/api/v21/launchpad/commit", s.handleV21LaunchpadCommit)
	s.mux.HandleFunc("/api/v21/launchpad/claim", s.handleV21LaunchpadClaim)
	s.mux.HandleFunc("/api/v21/dao/vote", s.handleV21DAOVote)
	s.mux.HandleFunc("/api/v21/dao/propose", s.handleV21DAOPropose)
	s.mux.HandleFunc("/api/v21/burn/execute", s.handleV21BurnExecute)
}

func (s *Server) buildV21Overview(addr string) map[string]any {
	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(addr)
	balancesCopy := make(map[string]float64, len(acct.Balances))
	totalUsd := 0.0
	for k, v := range acct.Balances {
		balancesCopy[k] = v2Round(v, 6)
		totalUsd += v * v2AssetPrices[k]
	}
	handle := "@" + acct.Handle
	s.v2.mu.Unlock()

	s.v21.mu.Lock()
	defer s.v21.mu.Unlock()
	u := s.v21.getOrCreateUserLocked(addr)

	totalStaked := 0.0
	vals := make([]V21Validator, 0, len(s.v21.validators))
	for _, v := range s.v21.validators {
		totalStaked += v.VotingPower
		vals = append(vals, *v)
	}

	dels := make([]V21Delegation, 0, len(u.Delegations))
	userDelegated := 0.0
	for _, d := range u.Delegations {
		dels = append(dels, *d)
		userDelegated += d.DelegatedQcoin
	}

	projs := make([]V21LaunchpadProject, 0, len(s.v21.projects))
	for _, p := range s.v21.projects {
		projs = append(projs, *p)
	}

	allocs := make([]V21Allocation, 0, len(u.Allocations))
	for _, a := range u.Allocations {
		allocs = append(allocs, *a)
	}

	props := make([]V21Proposal, 0, len(s.v21.proposals))
	for _, p := range s.v21.proposals {
		props = append(props, *p)
	}

	votesCopy := make(map[string]string, len(u.Votes))
	for k, v := range u.Votes {
		votesCopy[k] = v
	}

	nodeStats := s.node.GetStats()
	blockHeight := int64(1482900) + int64(nodeStats.BlockHeight)
	circulating := v2Round(v21TotalSupply-s.v21.totalBurned, 4)
	burnedPct := v2Round((s.v21.totalBurned/v21TotalSupply)*100.0, 4)

	return map[string]any{
		"ok":       true,
		"version":  "2.1.0",
		"address":  addr,
		"handle":   handle,
		"balances": balancesCopy,
		"totalUsd": v2Round(totalUsd, 2),
		"bridge": map[string]any{
			"chains":     v21SupportedChains,
			"feeRatePct": 0.05,
			"estArrival": "~12s",
			"pqcRelay":   "ML-DSA-65 Post-Quantum Relay Proof",
			"history":    u.BridgeHistory,
		},
		"network": map[string]any{
			"blockHeight":      blockHeight,
			"liveTps":          4820 + (time.Now().Unix() % 370),
			"activeValidators": 128,
			"totalStakedQcoin": v2Round(totalStaked, 2),
			"userDelegated":    v2Round(userDelegated, 4),
		},
		"validators":  vals,
		"delegations": dels,
		"launchpad": map[string]any{
			"projects":    projs,
			"allocations": allocs,
		},
		"dao": map[string]any{
			"votingPower": v2Round(balancesCopy["QCOIN"]+userDelegated, 4),
			"proposals":   props,
			"userVotes":   votesCopy,
		},
		"burn": map[string]any{
			"totalSupply":       v21TotalSupply,
			"totalBurned":       v2Round(s.v21.totalBurned, 4),
			"burnedPct":         burnedPct,
			"circulatingSupply": circulating,
			"log":               s.v21.burnLog,
		},
	}
}

func (s *Server) handleV21Overview(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	writeJSON(w, http.StatusOK, s.buildV21Overview(addr))
}

func (s *Server) handleV21BridgeTransfer(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address   string  `json:"address"`
		FromChain string  `json:"fromChain"`
		ToChain   string  `json:"toChain"`
		Asset     string  `json:"asset"`
		Amount    float64 `json:"amount"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.FromChain == "" || req.ToChain == "" || req.FromChain == req.ToChain {
		writeError(w, http.StatusBadRequest, "source and destination chains must be different")
		return
	}
	if !v21BridgeAssets[req.Asset] {
		writeError(w, http.StatusBadRequest, "unsupported bridge asset")
		return
	}
	if req.Amount <= 0 {
		writeError(w, http.StatusBadRequest, "amount must be positive")
		return
	}

	fee := v2Round(req.Amount*v21BridgeFeeRate, 6)
	if fee < 0.0001 {
		fee = 0.0001
	}
	netAmount := v2Round(req.Amount-fee, 6)
	if netAmount <= 0 {
		writeError(w, http.StatusBadRequest, "amount too small after bridge fee")
		return
	}

	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(req.Address)
	if req.FromChain == "QCOIN Chain" {
		if acct.Balances[req.Asset] < req.Amount {
			s.v2.mu.Unlock()
			writeError(w, http.StatusBadRequest, fmt.Sprintf("insufficient %s balance", apiDisplayNativeCoin(req.Asset)))
			return
		}
		acct.Balances[req.Asset] = v2Round(acct.Balances[req.Asset]-req.Amount, 6)
	} else if req.ToChain == "QCOIN Chain" {
		acct.Balances[req.Asset] = v2Round(acct.Balances[req.Asset]+netAmount, 6)
	} else {
		if acct.Balances[req.Asset] < req.Amount {
			s.v2.mu.Unlock()
			writeError(w, http.StatusBadRequest, fmt.Sprintf("insufficient %s balance", apiDisplayNativeCoin(req.Asset)))
			return
		}
		acct.Balances[req.Asset] = v2Round(acct.Balances[req.Asset]-req.Amount, 6)
	}
	s.v2.mu.Unlock()

	h := sha256.Sum256([]byte(fmt.Sprintf("%s:%s:%s:%s:%.6f:%d:%s", req.Address, req.FromChain, req.ToChain, req.Asset, req.Amount, time.Now().UnixNano(), v2RandomHex(8))))
	proofHash := "0x" + hex.EncodeToString(h[:])

	tr := V21BridgeTransfer{
		ID:         "qbr-" + v2RandomHex(4),
		FromChain:  req.FromChain,
		ToChain:    req.ToChain,
		Asset:      req.Asset,
		Amount:     v2Round(req.Amount, 6),
		Fee:        fee,
		NetAmount:  netAmount,
		EstArrival: "~12s",
		ProofHash:  proofHash,
		PQCProof:   "ML-DSA-65 Relay Verified",
		Status:     "Finalized",
		Timestamp:  time.Now().Unix(),
	}

	s.v21.mu.Lock()
	u := s.v21.getOrCreateUserLocked(req.Address)
	u.BridgeHistory = append([]V21BridgeTransfer{tr}, u.BridgeHistory...)
	if len(u.BridgeHistory) > 25 {
		u.BridgeHistory = u.BridgeHistory[:25]
	}
	s.v21.mu.Unlock()

	resp := s.buildV21Overview(req.Address)
	resp["transfer"] = tr
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleV21ValidatorDelegate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address     string  `json:"address"`
		ValidatorID string  `json:"validatorId"`
		Amount      float64 `json:"amount"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Amount <= 0 {
		writeError(w, http.StatusBadRequest, "amount must be positive")
		return
	}

	s.v21.mu.Lock()
	var val *V21Validator
	for _, v := range s.v21.validators {
		if v.ID == req.ValidatorID {
			val = v
			break
		}
	}
	if val == nil {
		s.v21.mu.Unlock()
		writeError(w, http.StatusNotFound, "validator not found")
		return
	}
	s.v21.mu.Unlock()

	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(req.Address)
	if acct.Balances["QCOIN"] < req.Amount {
		s.v2.mu.Unlock()
		writeError(w, http.StatusBadRequest, "insufficient QCOIN balance")
		return
	}
	acct.Balances["QCOIN"] = v2Round(acct.Balances["QCOIN"]-req.Amount, 6)
	s.v2.mu.Unlock()

	s.v21.mu.Lock()
	u := s.v21.getOrCreateUserLocked(req.Address)
	del, ok := u.Delegations[val.ID]
	if !ok {
		del = &V21Delegation{
			ValidatorID:   val.ID,
			ValidatorName: val.Name,
			APR:           val.APR,
		}
		u.Delegations[val.ID] = del
	}
	del.DelegatedQcoin = v2Round(del.DelegatedQcoin+req.Amount, 4)
	del.PendingRewards = v2Round(del.PendingRewards+req.Amount*(val.APR/100.0)/30.0+0.75, 4)
	del.UpdatedAt = time.Now().Unix()
	val.VotingPower = v2Round(val.VotingPower+req.Amount, 2)
	s.v21.mu.Unlock()

	resp := s.buildV21Overview(req.Address)
	resp["delegated"] = req.Amount
	resp["validatorName"] = val.Name
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleV21ValidatorClaim(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address     string `json:"address"`
		ValidatorID string `json:"validatorId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}

	s.v21.mu.Lock()
	u := s.v21.getOrCreateUserLocked(req.Address)
	del, ok := u.Delegations[req.ValidatorID]
	if !ok || del.PendingRewards <= 0 {
		s.v21.mu.Unlock()
		writeError(w, http.StatusBadRequest, "no pending validator rewards to claim")
		return
	}
	claimed := del.PendingRewards
	del.PendingRewards = 0
	del.UpdatedAt = time.Now().Unix()
	valName := del.ValidatorName
	s.v21.mu.Unlock()

	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(req.Address)
	acct.Balances["QCOIN"] = v2Round(acct.Balances["QCOIN"]+claimed, 6)
	s.v2.mu.Unlock()

	resp := s.buildV21Overview(req.Address)
	resp["claimedQcoin"] = claimed
	resp["validatorName"] = valName
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleV21ValidatorUnbond(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address     string  `json:"address"`
		ValidatorID string  `json:"validatorId"`
		Amount      float64 `json:"amount"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}

	s.v21.mu.Lock()
	u := s.v21.getOrCreateUserLocked(req.Address)
	del, ok := u.Delegations[req.ValidatorID]
	if !ok || del.DelegatedQcoin <= 0 {
		s.v21.mu.Unlock()
		writeError(w, http.StatusBadRequest, "no active delegation on this validator")
		return
	}
	unbondAmt := req.Amount
	if unbondAmt <= 0 || unbondAmt > del.DelegatedQcoin {
		unbondAmt = del.DelegatedQcoin
	}
	bonusReward := del.PendingRewards
	del.DelegatedQcoin = v2Round(del.DelegatedQcoin-unbondAmt, 4)
	del.PendingRewards = 0
	del.UpdatedAt = time.Now().Unix()
	valName := del.ValidatorName
	if del.DelegatedQcoin <= 0 {
		delete(u.Delegations, req.ValidatorID)
	}
	for _, v := range s.v21.validators {
		if v.ID == req.ValidatorID {
			v.VotingPower = v2Round(v.VotingPower-unbondAmt, 2)
			if v.VotingPower < 0 {
				v.VotingPower = 0
			}
			break
		}
	}
	s.v21.mu.Unlock()

	totalReturned := v2Round(unbondAmt+bonusReward, 6)
	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(req.Address)
	acct.Balances["QCOIN"] = v2Round(acct.Balances["QCOIN"]+totalReturned, 6)
	s.v2.mu.Unlock()

	resp := s.buildV21Overview(req.Address)
	resp["unbondedQcoin"] = unbondAmt
	resp["returnedTotal"] = totalReturned
	resp["validatorName"] = valName
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleV21LaunchpadCommit(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address   string  `json:"address"`
		ProjectID string  `json:"projectId"`
		Amount    float64 `json:"amount"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Amount <= 0 {
		writeError(w, http.StatusBadRequest, "commit amount must be positive")
		return
	}

	s.v21.mu.Lock()
	var proj *V21LaunchpadProject
	for _, p := range s.v21.projects {
		if p.ID == req.ProjectID {
			proj = p
			break
		}
	}
	if proj == nil {
		s.v21.mu.Unlock()
		writeError(w, http.StatusNotFound, "launchpad project not found")
		return
	}
	payAsset := proj.PayAsset
	tokenPrice := proj.TokenPrice
	tokenSymbol := proj.TokenSymbol
	projName := proj.Name
	s.v21.mu.Unlock()

	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(req.Address)
	if acct.Balances[payAsset] < req.Amount {
		s.v2.mu.Unlock()
		writeError(w, http.StatusBadRequest, fmt.Sprintf("insufficient %s balance", apiDisplayNativeCoin(payAsset)))
		return
	}
	acct.Balances[payAsset] = v2Round(acct.Balances[payAsset]-req.Amount, 6)
	s.v2.mu.Unlock()

	tokens := v2Round(req.Amount/tokenPrice, 4)

	s.v21.mu.Lock()
	proj.Raised = v2Round(proj.Raised+req.Amount, 2)
	u := s.v21.getOrCreateUserLocked(req.Address)
	alloc, ok := u.Allocations[proj.ID]
	if !ok {
		alloc = &V21Allocation{
			ProjectID:   proj.ID,
			ProjectName: projName,
			PayAsset:    payAsset,
			TokenSymbol: tokenSymbol,
		}
		u.Allocations[proj.ID] = alloc
	}
	alloc.Committed = v2Round(alloc.Committed+req.Amount, 4)
	alloc.TokensAllocated = v2Round(alloc.TokensAllocated+tokens, 4)
	alloc.ClaimableTokens = v2Round(alloc.ClaimableTokens+tokens, 4)
	s.v21.mu.Unlock()

	resp := s.buildV21Overview(req.Address)
	resp["committed"] = req.Amount
	resp["payAsset"] = payAsset
	resp["tokensAllocated"] = tokens
	resp["tokenSymbol"] = tokenSymbol
	resp["projectName"] = projName
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleV21LaunchpadClaim(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address   string `json:"address"`
		ProjectID string `json:"projectId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}

	s.v21.mu.Lock()
	u := s.v21.getOrCreateUserLocked(req.Address)
	alloc, ok := u.Allocations[req.ProjectID]
	if !ok || alloc.ClaimableTokens <= 0 {
		s.v21.mu.Unlock()
		writeError(w, http.StatusBadRequest, "no claimable allocation for this project")
		return
	}
	claimed := alloc.ClaimableTokens
	alloc.ClaimedTokens = v2Round(alloc.ClaimedTokens+claimed, 4)
	alloc.ClaimableTokens = 0
	claimHash := "0x" + v2RandomHex(16)
	alloc.LastClaimHash = claimHash
	tokenSymbol := alloc.TokenSymbol
	projName := alloc.ProjectName
	s.v21.mu.Unlock()

	resp := s.buildV21Overview(req.Address)
	resp["claimedTokens"] = claimed
	resp["tokenSymbol"] = tokenSymbol
	resp["projectName"] = projName
	resp["claimHash"] = claimHash
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleV21DAOVote(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address    string `json:"address"`
		ProposalID string `json:"proposalId"`
		Choice     string `json:"choice"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	choice := strings.ToLower(strings.TrimSpace(req.Choice))
	if choice != "for" && choice != "against" && choice != "abstain" {
		writeError(w, http.StatusBadRequest, "choice must be for, against, or abstain")
		return
	}

	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(req.Address)
	qcoinBal := acct.Balances["QCOIN"]
	s.v2.mu.Unlock()

	s.v21.mu.Lock()
	u := s.v21.getOrCreateUserLocked(req.Address)
	var prop *V21Proposal
	for _, p := range s.v21.proposals {
		if p.ID == req.ProposalID {
			prop = p
			break
		}
	}
	if prop == nil {
		s.v21.mu.Unlock()
		writeError(w, http.StatusNotFound, "proposal not found")
		return
	}
	if prev, already := u.Votes[prop.ID]; already {
		s.v21.mu.Unlock()
		writeError(w, http.StatusBadRequest, fmt.Sprintf("already voted %s on %s", strings.ToUpper(prev), prop.ID))
		return
	}
	delegated := 0.0
	for _, d := range u.Delegations {
		delegated += d.DelegatedQcoin
	}
	weight := v2Round(qcoinBal+delegated, 4)
	if weight <= 0 {
		weight = 1.0
	}
	switch choice {
	case "for":
		prop.ForVotes = v2Round(prop.ForVotes+weight, 4)
	case "against":
		prop.AgainstVotes = v2Round(prop.AgainstVotes+weight, 4)
	case "abstain":
		prop.AbstainVotes = v2Round(prop.AbstainVotes+weight, 4)
	}
	u.Votes[prop.ID] = choice
	s.v21.mu.Unlock()

	resp := s.buildV21Overview(req.Address)
	resp["votedProposal"] = prop.ID
	resp["choice"] = choice
	resp["weight"] = weight
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleV21DAOPropose(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address  string `json:"address"`
		Title    string `json:"title"`
		Summary  string `json:"summary"`
		Category string `json:"category"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	title := strings.TrimSpace(req.Title)
	summary := strings.TrimSpace(req.Summary)
	if len(title) < 4 {
		writeError(w, http.StatusBadRequest, "proposal title must be at least 4 characters")
		return
	}
	if summary == "" {
		summary = "Community governance proposal submitted via QCOIN Chain v2.1.0 DAO."
	}
	cat := strings.TrimSpace(req.Category)
	if cat == "" {
		cat = "Protocol Upgrade"
	}

	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(req.Address)
	proposer := "@" + acct.Handle
	initialWeight := v2Round(acct.Balances["QCOIN"], 4)
	s.v2.mu.Unlock()

	s.v21.mu.Lock()
	qipID := fmt.Sprintf("QIP-%d", s.v21.nextQipNum)
	s.v21.nextQipNum++
	prop := &V21Proposal{
		ID:           qipID,
		Title:        title,
		Summary:      summary,
		Category:     cat,
		Proposer:     proposer,
		ForVotes:     initialWeight,
		AgainstVotes: 0,
		AbstainVotes: 0,
		Status:       "Active",
		EndsIn:       "7d 00h",
		CreatedAt:    time.Now().Unix(),
	}
	s.v21.proposals = append([]*V21Proposal{prop}, s.v21.proposals...)
	s.v21.mu.Unlock()

	resp := s.buildV21Overview(req.Address)
	resp["proposal"] = prop
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleV21BurnExecute(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address string  `json:"address"`
		Amount  float64 `json:"amount"`
		Memo    string  `json:"memo"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Amount <= 0 {
		writeError(w, http.StatusBadRequest, "burn amount must be positive")
		return
	}

	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(req.Address)
	if acct.Balances["QCOIN"] < req.Amount {
		s.v2.mu.Unlock()
		writeError(w, http.StatusBadRequest, "insufficient QCOIN balance to burn")
		return
	}
	acct.Balances["QCOIN"] = v2Round(acct.Balances["QCOIN"]-req.Amount, 6)
	burner := "@" + acct.Handle
	s.v2.mu.Unlock()

	h := sha256.Sum256([]byte(fmt.Sprintf("burn:%s:%.6f:%d:%s", req.Address, req.Amount, time.Now().UnixNano(), v2RandomHex(8))))
	burnHash := "0x" + hex.EncodeToString(h[:])
	src := strings.TrimSpace(req.Memo)
	if src == "" {
		src = "Manual Community Burn"
	}

	ev := V21BurnEvent{
		ID:        "burn-" + v2RandomHex(4),
		BurnHash:  burnHash,
		Source:    src,
		Amount:    v2Round(req.Amount, 4),
		Burner:    burner,
		Timestamp: time.Now().Unix(),
	}

	s.v21.mu.Lock()
	s.v21.totalBurned = v2Round(s.v21.totalBurned+req.Amount, 4)
	s.v21.burnLog = append([]V21BurnEvent{ev}, s.v21.burnLog...)
	if len(s.v21.burnLog) > 25 {
		s.v21.burnLog = s.v21.burnLog[:25]
	}
	s.v21.mu.Unlock()

	resp := s.buildV21Overview(req.Address)
	resp["burnEvent"] = ev
	writeJSON(w, http.StatusOK, resp)
}
