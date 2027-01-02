package api

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

type V22AssetDef struct {
	Symbol            string  `json:"symbol"`
	Name              string  `json:"name"`
	AssetID           string  `json:"assetId"`
	Standard          string  `json:"standard"`
	Category          string  `json:"category"`
	Decimals          int     `json:"decimals"`
	SupplyModel       string  `json:"supplyModel"`
	TotalSupply       float64 `json:"totalSupply"`
	CirculatingSupply float64 `json:"circulatingSupply"`
	PriceUSD          float64 `json:"priceUsd"`
	Icon              string  `json:"icon"`
	AccentColor       string  `json:"accentColor"`
	GasFeeQCN         float64 `json:"gasFeeQcn"`
	Finality          string  `json:"finality"`
	Description       string  `json:"description"`
}

type V22Transfer struct {
	ID                string  `json:"id"`
	TxHash            string  `json:"txHash"`
	BlockHeight       uint64  `json:"blockHeight"`
	Asset             string  `json:"asset"`
	AssetID           string  `json:"assetId"`
	FromAddress       string  `json:"fromAddress"`
	FromHandle        string  `json:"fromHandle"`
	ToAddress         string  `json:"toAddress"`
	ToHandle          string  `json:"toHandle"`
	ToInput           string  `json:"toInput"`
	Amount            float64 `json:"amount"`
	AmountUSD         float64 `json:"amountUsd"`
	FeeQcn            float64 `json:"feeQcn"`
	FinalityMs        int     `json:"finalityMs"`
	Memo              string  `json:"memo"`
	QuantumProof      string  `json:"quantumProof"`
	Status            string  `json:"status"`
	CreditedRecipient bool    `json:"creditedRecipient"`
	Timestamp         int64   `json:"timestamp"`
}

type V22Store struct {
	mu        sync.RWMutex
	assetList []V22AssetDef
	assetMap  map[string]V22AssetDef
	transfers []V22Transfer
}

func defaultV22Assets() []V22AssetDef {
	return []V22AssetDef{
		{
			Symbol:            "QCN",
			Name:              "Quantum Coin",
			AssetID:           "qrc20:native-qcn",
			Standard:          "Native L1",
			Category:          "Layer-1 Gas",
			Decimals:          6,
			SupplyModel:       "Fixed Cap (10B)",
			TotalSupply:       10000000000,
			CirculatingSupply: 10000000000,
			PriceUSD:          0.42,
			Icon:              "◈",
			AccentColor:       "#00e5ff",
			GasFeeQCN:         0,
			Finality:          "0.4s",
			Description:       "Quantum Coin (QTM) — native Layer-1 gas, staking & validator consensus asset on QChain.",
		},
		{
			Symbol:            "QCOIN",
			Name:              "QCOIN Ecosystem",
			AssetID:           "qrc20:qcoin",
			Standard:          "QRC-20 Native",
			Category:          "Ecosystem & DAO",
			Decimals:          6,
			SupplyModel:       "Deflationary Cap (100M)",
			TotalSupply:       100000000,
			CirculatingSupply: 68450000,
			PriceUSD:          1.25,
			Icon:              "Q",
			AccentColor:       "#7c4dff",
			GasFeeQCN:         0,
			Finality:          "0.4s",
			Description:       "All-in-One governance, DeFi yield, AI compute & launchpad utility coin.",
		},
		{
			Symbol:            "QUSDT",
			Name:              "QUSDT Stablecoin",
			AssetID:           "qrc20:qusdt",
			Standard:          "QRC-20 Stable",
			Category:          "1:1 USD Stablecoin",
			Decimals:          6,
			SupplyModel:       "Elastic Demand-Driven 1:1",
			TotalSupply:       250000000,
			CirculatingSupply: 184600000,
			PriceUSD:          1.00,
			Icon:              "₮",
			AccentColor:       "#00e676",
			GasFeeQCN:         0,
			Finality:          "0.4s",
			Description:       "Universal 1:1 USD stablecoin for QExchange & QChain instant settlement.",
		},
		{
			Symbol:            "qBTC",
			Name:              "QChain Wrapped BTC",
			AssetID:           "qrc20:qbtc",
			Standard:          "QRC-20 Wrapped",
			Category:          "Wrapped Major",
			Decimals:          8,
			SupplyModel:       "1:1 Quantum Vault Backed",
			TotalSupply:       21000,
			CirculatingSupply: 1420,
			PriceUSD:          96400.0,
			Icon:              "₿",
			AccentColor:       "#ffb300",
			GasFeeQCN:         0,
			Finality:          "0.4s",
			Description:       "Post-quantum wrapped Bitcoin transferable on QChain with 0 gas.",
		},
		{
			Symbol:            "qETH",
			Name:              "QChain Wrapped ETH",
			AssetID:           "qrc20:qeth",
			Standard:          "QRC-20 Wrapped",
			Category:          "Wrapped Major",
			Decimals:          8,
			SupplyModel:       "1:1 Quantum Vault Backed",
			TotalSupply:       500000,
			CirculatingSupply: 48200,
			PriceUSD:          3420.0,
			Icon:              "Ξ",
			AccentColor:       "#64b5f6",
			GasFeeQCN:         0,
			Finality:          "0.4s",
			Description:       "Post-quantum wrapped Ether settled natively on QChain L1.",
		},
		{
			Symbol:            "qSOL",
			Name:              "QChain Wrapped SOL",
			AssetID:           "qrc20:qsol",
			Standard:          "QRC-20 Wrapped",
			Category:          "Wrapped Major",
			Decimals:          6,
			SupplyModel:       "1:1 Quantum Vault Backed",
			TotalSupply:       5000000,
			CirculatingSupply: 642000,
			PriceUSD:          198.50,
			Icon:              "◎",
			AccentColor:       "#14f195",
			GasFeeQCN:         0,
			Finality:          "0.4s",
			Description:       "High-speed wrapped Solana bridged natively onto QChain.",
		},
		{
			Symbol:            "qBNB",
			Name:              "QChain Wrapped BNB",
			AssetID:           "qrc20:qbnb",
			Standard:          "QRC-20 Wrapped",
			Category:          "Wrapped Major",
			Decimals:          6,
			SupplyModel:       "1:1 Quantum Vault Backed",
			TotalSupply:       1000000,
			CirculatingSupply: 185000,
			PriceUSD:          685.00,
			Icon:              "◆",
			AccentColor:       "#f3ba2f",
			GasFeeQCN:         0,
			Finality:          "0.4s",
			Description:       "Wrapped BNB Chain asset with instant 0-gas QChain transfers.",
		},
		{
			Symbol:            "qXAU",
			Name:              "Tokenized Gold (1g)",
			AssetID:           "qrc20:qxau",
			Standard:          "QRC-20 RWA",
			Category:          "Real-World Asset",
			Decimals:          4,
			SupplyModel:       "Vault-Audited Bullion",
			TotalSupply:       2500000,
			CirculatingSupply: 812000,
			PriceUSD:          86.50,
			Icon:              "Au",
			AccentColor:       "#ffd54f",
			GasFeeQCN:         0,
			Finality:          "0.4s",
			Description:       "1 gram LBMA physical gold bullion tokenized natively on QChain.",
		},
		{
			Symbol:            "qTBILL",
			Name:              "US Treasury Bills",
			AssetID:           "qrc20:qtbill",
			Standard:          "QRC-20 RWA",
			Category:          "Real-World Asset",
			Decimals:          4,
			SupplyModel:       "Sovereign T-Bill Backed",
			TotalSupply:       10000000,
			CirculatingSupply: 4250000,
			PriceUSD:          100.00,
			Icon:              "🏛",
			AccentColor:       "#4dd0e1",
			GasFeeQCN:         0,
			Finality:          "0.4s",
			Description:       "Yield-bearing short-duration US Treasury Bill fractional units (5.25% APY).",
		},
		{
			Symbol:            "qPROP",
			Name:              "Dubai & London Real Estate",
			AssetID:           "qrc20:qprop",
			Standard:          "QRC-20 RWA",
			Category:          "Real-World Asset",
			Decimals:          4,
			SupplyModel:       "Property Deed Backed",
			TotalSupply:       1000000,
			CirculatingSupply: 318000,
			PriceUSD:          250.00,
			Icon:              "🏙",
			AccentColor:       "#ff8a65",
			GasFeeQCN:         0,
			Finality:          "0.4s",
			Description:       "Income-producing fractional prime real estate shares (8.90% APY).",
		},
		{
			Symbol:            "qIPO",
			Name:              "Pre-IPO Tech Basket",
			AssetID:           "qrc20:qipo",
			Standard:          "QRC-20 RWA",
			Category:          "Real-World Asset",
			Decimals:          4,
			SupplyModel:       "SPV Custody Backed",
			TotalSupply:       2000000,
			CirculatingSupply: 540000,
			PriceUSD:          145.00,
			Icon:              "🚀",
			AccentColor:       "#ba68c8",
			GasFeeQCN:         0,
			Finality:          "0.4s",
			Description:       "Tokenized private equity basket (SpaceX, OpenAI, Stripe SPV).",
		},
	}
}

func NewV22Store() *V22Store {
	assets := defaultV22Assets()
	amap := make(map[string]V22AssetDef, len(assets))
	for _, a := range assets {
		amap[a.Symbol] = a
	}
	now := time.Now().Unix()
	seed := []V22Transfer{
		{
			ID:                "mtx-" + v2RandomHex(4),
			TxHash:            "0x" + v2RandomHex(16),
			BlockHeight:       10482,
			Asset:             "QUSDT",
			AssetID:           "qrc20:qusdt",
			FromAddress:       "qcn1treasury0000000000000000000000000002",
			FromHandle:        "@treasury",
			ToAddress:         "qcn1merchant0000000000000000000000000001",
			ToHandle:          "@merchant",
			ToInput:           "@merchant",
			Amount:            500.00,
			AmountUSD:         500.00,
			FeeQcn:            0.0,
			FinalityMs:        390,
			Memo:              "QUSDT Merchant Liquidity Settlement",
			QuantumProof:      "ML-DSA-65:0x" + v2RandomHex(12),
			Status:            "Confirmed",
			CreditedRecipient: true,
			Timestamp:         now - 420,
		},
		{
			ID:                "mtx-" + v2RandomHex(4),
			TxHash:            "0x" + v2RandomHex(16),
			BlockHeight:       10479,
			Asset:             "QCOIN",
			AssetID:           "qrc20:qcoin",
			FromAddress:       "qcn1treasury0000000000000000000000000002",
			FromHandle:        "@treasury",
			ToAddress:         "qcn1validator000000000000000000000000003",
			ToHandle:          "@validator",
			ToInput:           "@validator",
			Amount:            1200.00,
			AmountUSD:         1500.00,
			FeeQcn:            0.0,
			FinalityMs:        370,
			Memo:              "Validator Epoch Staking Distribution",
			QuantumProof:      "ML-DSA-65:0x" + v2RandomHex(12),
			Status:            "Confirmed",
			CreditedRecipient: true,
			Timestamp:         now - 960,
		},
		{
			ID:                "mtx-" + v2RandomHex(4),
			TxHash:            "0x" + v2RandomHex(16),
			BlockHeight:       10475,
			Asset:             "qBTC",
			AssetID:           "qrc20:qbtc",
			FromAddress:       "qcn1validator000000000000000000000000003",
			FromHandle:        "@validator",
			ToAddress:         "qcn1merchant0000000000000000000000000001",
			ToHandle:          "@merchant",
			ToInput:           "qcn1merchant0000000000000000000000000001",
			Amount:            0.015,
			AmountUSD:         1446.00,
			FeeQcn:            0.0,
			FinalityMs:        400,
			Memo:              "Direct QChain qBTC OTC Settlement",
			QuantumProof:      "ML-DSA-65:0x" + v2RandomHex(12),
			Status:            "Confirmed",
			CreditedRecipient: true,
			Timestamp:         now - 1800,
		},
	}
	return &V22Store{
		assetList: assets,
		assetMap:  amap,
		transfers: seed,
	}
}

func (s *Server) registerV22Routes() {
	s.mux.HandleFunc("/api/v22/assets/registry", s.handleV22AssetsRegistry)
	s.mux.HandleFunc("/api/v22/assets/balances", s.handleV22AssetsBalances)
	s.mux.HandleFunc("/api/v22/assets/transfer", s.handleV22AssetsTransfer)
	s.mux.HandleFunc("/api/v22/assets/transfers", s.handleV22AssetsTransfers)
}

func (s *Server) handleV22AssetsRegistry(w http.ResponseWriter, r *http.Request) {
	s.v22.mu.RLock()
	assets := make([]V22AssetDef, len(s.v22.assetList))
	copy(assets, s.v22.assetList)
	s.v22.mu.RUnlock()

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"version":  "2.2.0",
		"standard": "Native L1 + QRC-20",
		"count":    len(assets),
		"assets":   assets,
	})
}

func (s *Server) handleV22AssetsBalances(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	s.v2.mu.Lock()
	acct := s.v2.getOrCreateLocked(addr)
	balCopy := make(map[string]float64, len(acct.Balances))
	for k, v := range acct.Balances {
		balCopy[k] = v2Round(v, 8)
	}
	resolvedAddr := acct.Address
	resolvedHandle := "@" + acct.Handle
	s.v2.mu.Unlock()

	s.v22.mu.RLock()
	rows := make([]map[string]any, 0, len(s.v22.assetList))
	totalUsd := 0.0
	for _, a := range s.v22.assetList {
		bal := balCopy[a.Symbol]
		valUsd := v2Round(bal*a.PriceUSD, 2)
		totalUsd += valUsd
		rows = append(rows, map[string]any{
			"symbol":            a.Symbol,
			"name":              a.Name,
			"assetId":           a.AssetID,
			"standard":          a.Standard,
			"category":          a.Category,
			"decimals":          a.Decimals,
			"supplyModel":       a.SupplyModel,
			"totalSupply":       a.TotalSupply,
			"circulatingSupply": a.CirculatingSupply,
			"priceUsd":          a.PriceUSD,
			"icon":              a.Icon,
			"accentColor":       a.AccentColor,
			"gasFeeQcn":         a.GasFeeQCN,
			"finality":          a.Finality,
			"description":       a.Description,
			"balance":           bal,
			"valueUsd":          valUsd,
		})
	}
	s.v22.mu.RUnlock()

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"version":  "2.2.0",
		"address":  resolvedAddr,
		"handle":   resolvedHandle,
		"totalUsd": v2Round(totalUsd, 2),
		"balances": balCopy,
		"assets":   rows,
		"contacts": []map[string]string{
			{"handle": "@merchant", "address": "qcn1merchant0000000000000000000000000001"},
			{"handle": "@treasury", "address": "qcn1treasury0000000000000000000000000002"},
			{"handle": "@validator", "address": "qcn1validator000000000000000000000000003"},
		},
	})
}

var v22HandleCleanRe = regexp.MustCompile("[^a-zA-Z0-9_]")

func (s *Server) handleV22AssetsTransfer(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address string  `json:"address"`
		From    string  `json:"from"`
		Asset   string  `json:"asset"`
		To      string  `json:"to"`
		Amount  float64 `json:"amount"`
		Memo    string  `json:"memo"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}

	senderAddr := strings.TrimSpace(req.Address)
	if senderAddr == "" {
		senderAddr = strings.TrimSpace(req.From)
	}
	assetSym := strings.TrimSpace(req.Asset)
	toRaw := strings.TrimSpace(req.To)
	memo := strings.TrimSpace(req.Memo)
	if len(memo) > 120 {
		memo = memo[:120]
	}

	if req.Amount <= 0 {
		writeError(w, http.StatusBadRequest, "amount must be greater than 0")
		return
	}
	if toRaw == "" {
		writeError(w, http.StatusBadRequest, "recipient qcn1... address or @username handle is required")
		return
	}

	s.v22.mu.RLock()
	assetDef, ok := s.v22.assetMap[assetSym]
	if !ok {
		// Case-insensitive lookup fallback
		for k, v := range s.v22.assetMap {
			if strings.EqualFold(k, assetSym) {
				assetDef = v
				ok = true
				break
			}
		}
	}
	s.v22.mu.RUnlock()
	if !ok {
		writeError(w, http.StatusBadRequest, "unsupported QChain native asset: "+assetSym)
		return
	}
	assetSym = assetDef.Symbol

	s.v2.mu.Lock()
	sender := s.v2.getOrCreateLocked(senderAddr)

	// Resolve recipient by qcn1... address or @handle
	var toAddr, toHandle string
	if strings.HasPrefix(strings.ToLower(toRaw), "qcn1") {
		if len(toRaw) < 12 {
			s.v2.mu.Unlock()
			writeError(w, http.StatusBadRequest, "invalid QChain recipient address")
			return
		}
		toAddr = toRaw
		if existing, exists := s.v2.accounts[toAddr]; exists {
			toHandle = "@" + existing.Handle
		} else {
			// Check handles map reverse
			for h, a := range s.v2.handles {
				if a == toAddr {
					toHandle = "@" + h
					break
				}
			}
		}
	} else {
		cleanH := strings.ToLower(v22HandleCleanRe.ReplaceAllString(strings.TrimPrefix(toRaw, "@"), ""))
		if len(cleanH) < 2 {
			s.v2.mu.Unlock()
			writeError(w, http.StatusBadRequest, "invalid @username handle")
			return
		}
		toHandle = "@" + cleanH
		if mapped, exists := s.v2.handles[cleanH]; exists {
			toAddr = mapped
		} else {
			// Search accounts by handle
			for addr, acct := range s.v2.accounts {
				if strings.EqualFold(acct.Handle, cleanH) {
					toAddr = addr
					break
				}
			}
			// Deterministic QChain address for unregistered external @handle
			if toAddr == "" {
				hsum := sha256.Sum256([]byte("qchain-handle:" + cleanH))
				toAddr = "qcn1" + hex.EncodeToString(hsum[:])[:36]
				s.v2.handles[cleanH] = toAddr
			}
		}
	}

	if toAddr == sender.Address {
		s.v2.mu.Unlock()
		writeError(w, http.StatusBadRequest, "cannot send directly to your own QChain address")
		return
	}

	if sender.Balances[assetSym]+1e-12 < req.Amount {
		avail := sender.Balances[assetSym]
		s.v2.mu.Unlock()
		writeError(w, http.StatusBadRequest, fmt.Sprintf("insufficient %s balance (available: %.6f)", apiDisplayNativeCoin(assetSym), avail))
		return
	}

	// Deduct from sender
	sender.Balances[assetSym] = v2Round(sender.Balances[assetSym]-req.Amount, 8)
	if sender.Balances[assetSym] < 0 {
		sender.Balances[assetSym] = 0
	}

	// Credit recipient live account on the node
	recipient := s.v2.getOrCreateLocked(toAddr)
	recipient.Balances[assetSym] = v2Round(recipient.Balances[assetSym]+req.Amount, 8)
	if toHandle == "" {
		toHandle = "@" + recipient.Handle
	}

	if sender.Quantum != nil {
		sender.Quantum.SignaturesCount++
	}

	now := time.Now().Unix()
	txHash := "0x" + v2RandomHex(16)
	proofSum := sha256.Sum256([]byte(fmt.Sprintf("%s|%s|%s|%s|%.8f|%d", txHash, sender.Address, recipient.Address, assetSym, req.Amount, now)))
	quantumProof := "ML-DSA-65:0x" + hex.EncodeToString(proofSum[:])[:24]

	if memo == "" {
		memo = fmt.Sprintf("Direct QChain %s transfer", apiDisplayNativeCoin(assetSym))
	}

	// Record in sender's ProtonHistory for unified history visibility
	ptx := V2ProtonTransfer{
		ID:         "ptx-" + v2RandomHex(4),
		TxHash:     txHash,
		FromHandle: "@" + sender.Handle,
		ToHandle:   toHandle,
		Asset:      assetSym,
		Amount:     v2Round(req.Amount, 8),
		FeeQcn:     0.0,
		FinalityMs: 390,
		Memo:       memo,
		Timestamp:  now,
	}
	sender.ProtonHistory = append([]V2ProtonTransfer{ptx}, sender.ProtonHistory...)
	if len(sender.ProtonHistory) > 30 {
		sender.ProtonHistory = sender.ProtonHistory[:30]
	}
	recipient.ProtonHistory = append([]V2ProtonTransfer{ptx}, recipient.ProtonHistory...)
	if len(recipient.ProtonHistory) > 30 {
		recipient.ProtonHistory = recipient.ProtonHistory[:30]
	}

	senderBalCopy := make(map[string]float64, len(sender.Balances))
	totalUsd := 0.0
	for k, v := range sender.Balances {
		senderBalCopy[k] = v2Round(v, 8)
		totalUsd += v * v2AssetPrices[k]
	}
	fromAddr := sender.Address
	fromHandle := "@" + sender.Handle
	recipAddr := recipient.Address
	recipBal := recipient.Balances[assetSym]
	s.v2.mu.Unlock()

	height := uint64(10485)
	if s.node != nil {
		st := s.node.GetStats()
		if st.BlockHeight > 0 {
			height = st.BlockHeight
		}
	}

	transfer := V22Transfer{
		ID:                "mtx-" + v2RandomHex(4),
		TxHash:            txHash,
		BlockHeight:       height,
		Asset:             assetSym,
		AssetID:           assetDef.AssetID,
		FromAddress:       fromAddr,
		FromHandle:        fromHandle,
		ToAddress:         recipAddr,
		ToHandle:          toHandle,
		ToInput:           toRaw,
		Amount:            v2Round(req.Amount, 8),
		AmountUSD:         v2Round(req.Amount*assetDef.PriceUSD, 2),
		FeeQcn:            0.0,
		FinalityMs:        390,
		Memo:              memo,
		QuantumProof:      quantumProof,
		Status:            "Confirmed",
		CreditedRecipient: true,
		Timestamp:         now,
	}

	s.v22.mu.Lock()
	s.v22.transfers = append([]V22Transfer{transfer}, s.v22.transfers...)
	if len(s.v22.transfers) > 100 {
		s.v22.transfers = s.v22.transfers[:100]
	}
	s.v22.mu.Unlock()

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                true,
		"transfer":          transfer,
		"balances":          senderBalCopy,
		"totalUsd":          v2Round(totalUsd, 2),
		"recipientAddress":  recipAddr,
		"recipientHandle":   toHandle,
		"recipientBalance":  recipBal,
		"creditedRecipient": true,
	})
}

func (s *Server) handleV22AssetsTransfers(w http.ResponseWriter, r *http.Request) {
	assetFilter := strings.TrimSpace(r.URL.Query().Get("asset"))
	addrFilter := strings.TrimSpace(r.URL.Query().Get("address"))

	s.v22.mu.RLock()
	total := len(s.v22.transfers)
	out := make([]V22Transfer, 0, len(s.v22.transfers))
	for _, tx := range s.v22.transfers {
		if assetFilter != "" && !strings.EqualFold(assetFilter, "ALL") && !strings.EqualFold(tx.Asset, assetFilter) {
			continue
		}
		if addrFilter != "" {
			af := strings.ToLower(addrFilter)
			if !strings.EqualFold(tx.FromAddress, af) &&
				!strings.EqualFold(tx.ToAddress, af) &&
				!strings.EqualFold(tx.FromHandle, af) &&
				!strings.EqualFold(tx.ToHandle, af) {
				continue
			}
		}
		out = append(out, tx)
	}
	s.v22.mu.RUnlock()

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"count":     len(out),
		"total":     total,
		"transfers": out,
	})
}
