package api

import (
	"bytes"
	"encoding/json"
	"io"
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"qchain/internal/auth"
	"qchain/internal/chain"
	pq "qchain/internal/crypto"
)

type Server struct {
	node   *chain.Node
	auth   *auth.Store
	v2     *V2Store
	v21    *V21Store
	v22    *V22Store
	v23    *V23Store
	v24    *V24Store
	sec    *SecurityGuard
	webDir string
	mux    *http.ServeMux
}

func NewServer(node *chain.Node, authStore *auth.Store, webDir string) *Server {
	if authStore == nil {
		authStore, _ = auth.NewStore("")
	}
	s := &Server{
		node:   node,
		auth:   authStore,
		v2:     NewV2Store(),
		v21:    NewV21Store(),
		v22:    NewV22Store(),
		v23:    NewV23Store(),
		v24:    NewV24Store(),
		sec:    NewSecurityGuard(),
		webDir: webDir,
		mux:    http.NewServeMux(),
	}
	s.routes()
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Admin-Key")
	if strings.HasPrefix(r.URL.Path, "/api/") && r.URL.Path != "/api/events" {
		w.Header().Set("Cache-Control", "no-store")
	}
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	// Real DDoS / Request Flood & Brute-Force Rate Limiting
	if strings.HasPrefix(r.URL.Path, "/api/") && r.URL.Path != "/api/events" {
		ip := clientIP(r)
		if !s.sec.AllowRequest(ip, "api", 180, time.Minute) {
			w.Header().Set("Retry-After", "30")
			writeError(w, http.StatusTooManyRequests, "rate limit exceeded; slow down requests")
			return
		}
		if r.URL.Path == "/api/auth/login" || r.URL.Path == "/api/auth/register" || r.URL.Path == "/api/auth/reset-password" {
			if !s.sec.AllowRequest(ip, "auth", 20, time.Minute) {
				w.Header().Set("Retry-After", "60")
				writeError(w, http.StatusTooManyRequests, "too many authentication attempts; try again shortly")
				return
			}
		}
	}
	// Global Non-Custodial Guard: reject any API request containing a privateKeyHex or existingPrivateKeyHex
	if strings.HasPrefix(r.URL.Path, "/api/") && (r.Method == http.MethodPost || r.Method == http.MethodPut) && r.Body != nil {
		bodyBytes, err := io.ReadAll(io.LimitReader(r.Body, 10<<20))
		if err == nil {
			r.Body = io.NopCloser(bytes.NewReader(bodyBytes))
			if bytes.Contains(bodyBytes, []byte("privateKeyHex")) || bytes.Contains(bodyBytes, []byte("existingPrivateKeyHex")) {
				var probe map[string]any
				if json.Unmarshal(bodyBytes, &probe) == nil {
					if v, ok := probe["privateKeyHex"].(string); ok && strings.TrimSpace(v) != "" {
						writeError(w, http.StatusBadRequest, "Security policy: private keys must never be sent to the server. Sign requests locally on your device.")
						return
					}
					if v, ok := probe["existingPrivateKeyHex"].(string); ok && strings.TrimSpace(v) != "" {
						writeError(w, http.StatusBadRequest, "Security policy: private keys must never be sent to the server. Sign requests locally on your device.")
						return
					}
				}
			}
		}
	}
	s.mux.ServeHTTP(w, r)
}

func (s *Server) routes() {
	s.mux.HandleFunc("/api/stats", s.handleStats)
	s.mux.HandleFunc("/api/blocks", s.handleBlocks)
	s.mux.HandleFunc("/api/blocks/", s.handleBlockDetail)
	s.mux.HandleFunc("/api/txs", s.handleTxs)
	s.mux.HandleFunc("/api/txs/", s.handleTxDetail)
	s.mux.HandleFunc("/api/health", s.handleHealth)
	s.mux.HandleFunc("/api/wallet/new", s.handleWalletNew)
	s.mux.HandleFunc("/api/wallet/create", s.handleWalletNew)
	s.mux.HandleFunc("/api/wallet/import", s.handleWalletImport)
	s.mux.HandleFunc("/api/wallet/balance", s.handleWalletBalance)
	s.mux.HandleFunc("/api/wallet/history", s.handleWalletHistory)
	s.mux.HandleFunc("/api/account/", s.handleAccount)
	s.mux.HandleFunc("/api/faucet", s.handleFaucet)
	s.mux.HandleFunc("/api/tx/send", s.handleTxSend)
	s.mux.HandleFunc("/api/mine/status", s.handleMineStatus)
	s.mux.HandleFunc("/api/mine/claim", s.handleMineClaim)
	s.mux.HandleFunc("/api/mine/leaderboard", s.handleMineLeaderboard)
	s.mux.HandleFunc("/api/referral/code", s.handleReferralCode)
	s.mux.HandleFunc("/api/referral/apply", s.handleReferralApply)
	s.mux.HandleFunc("/api/referral/stats", s.handleReferralStats)
	s.mux.HandleFunc("/api/shop/catalog", s.handleShopCatalog)
	s.mux.HandleFunc("/api/shop/inventory", s.handleShopInventory)
	s.mux.HandleFunc("/api/shop/buy", s.handleShopBuy)
	s.mux.HandleFunc("/api/security/status", s.handleSecurityStatus)
	s.mux.HandleFunc("/api/security/check-tx", s.handleSecurityCheckTx)
	s.mux.HandleFunc("/api/stake/pools", s.handleStakePools)
	s.mux.HandleFunc("/api/stake/create", s.handleStakeCreate)
	s.mux.HandleFunc("/api/stake/positions", s.handleStakePositions)
	s.mux.HandleFunc("/api/stake/claim", s.handleStakeClaim)
	s.mux.HandleFunc("/api/stake/unstake", s.handleStakeUnstake)
	s.mux.HandleFunc("/api/swap/pools", s.handleSwapPools)
	s.mux.HandleFunc("/api/swap/quote", s.handleSwapQuote)
	s.mux.HandleFunc("/api/swap/execute", s.handleSwapExecute)
	s.mux.HandleFunc("/api/swap/balances", s.handleSwapBalances)
	s.mux.HandleFunc("/api/benchmark", s.handleBenchmark)
	s.mux.HandleFunc("/api/events", s.handleEvents)
	s.mux.HandleFunc("/api/auth/register", s.handleAuthRegister)
	s.mux.HandleFunc("/api/auth/login", s.handleAuthLogin)
	s.mux.HandleFunc("/api/auth/logout", s.handleAuthLogout)
	s.mux.HandleFunc("/api/auth/verify", s.handleAuthVerify)
	s.mux.HandleFunc("/api/auth/resend-code", s.handleAuthResendCode)
	s.mux.HandleFunc("/api/auth/me", s.handleAuthMe)
	s.mux.HandleFunc("/api/auth/profile", s.handleAuthProfile)
	s.mux.HandleFunc("/api/auth/change-password", s.handleAuthChangePassword)
	s.mux.HandleFunc("/api/auth/reset-password", s.handleAuthResetPassword)
	s.mux.HandleFunc("/api/auth/export-key", s.handleAuthExportKey)
	s.mux.HandleFunc("/api/auth/delete-account", s.handleAuthDeleteAccount)
	s.mux.HandleFunc("/api/kyc/submit", s.handleKYCSubmit)
	s.mux.HandleFunc("/api/kyc/status", s.handleKYCStatus)
	s.mux.HandleFunc("/api/admin/kyc", s.handleAdminKYCList)
	s.mux.HandleFunc("/api/admin/kyc/review", s.handleAdminKYCReview)
	s.registerV2Routes()
	s.registerV21Routes()
	s.registerV22Routes()
	s.registerV23Routes()
	s.registerV24Routes()

	// Static Web Explorer & Quantum Wallet
	fs := http.FileServer(http.Dir(s.webDir))
	s.mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			http.ServeFile(w, r, filepath.Join(s.webDir, "index.html"))
			return
		}
		fs.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]any{"error": msg})
}

func (s *Server) handleStats(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.node.GetStats())
}

func (s *Server) handleBlocks(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 {
		limit = 20
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"blocks": s.node.GetRecentBlocks(limit),
	})
}

func (s *Server) handleBlockDetail(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/api/blocks/")
	blk, txs, ok := s.node.GetBlock(id)
	if !ok {
		writeError(w, http.StatusNotFound, "block not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"block":        blk,
		"transactions": txs,
		"merkleValid":  s.node.VerifyBlockMerkleIntegrity(blk.Height),
	})
}

func (s *Server) handleTxs(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 {
		limit = 30
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"transactions": s.node.GetRecentTxs(limit),
	})
}

func (s *Server) handleTxDetail(w http.ResponseWriter, r *http.Request) {
	hash := strings.TrimPrefix(r.URL.Path, "/api/txs/")
	tx, ok := s.node.GetTx(hash)
	if !ok {
		writeError(w, http.StatusNotFound, "transaction not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"transaction": tx,
		"cryptoSpec":  pq.CryptoStandard,
	})
}

func (s *Server) handleWalletNew(w http.ResponseWriter, r *http.Request) {
	writeError(w, http.StatusGone, "Non-custodial wallet: generate ML-DSA-65 keys locally on your device. The server never generates or transmits private keys.")
}

func (s *Server) handleAccount(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimPrefix(r.URL.Path, "/api/account/")
	if !pq.IsValidAddress(addr) {
		writeError(w, http.StatusBadRequest, "invalid qcn1 address")
		return
	}
	acct, txs := s.node.GetAccount(addr)
	writeJSON(w, http.StatusOK, map[string]any{
		"account":      acct,
		"transactions": txs,
	})
}

func (s *Server) handleFaucet(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address string `json:"address"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	tx, blk, err := s.node.FaucetClaim(strings.TrimSpace(req.Address))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	acct, _ := s.node.GetAccount(strings.TrimSpace(req.Address))
	writeJSON(w, http.StatusOK, map[string]any{
		"transaction": tx,
		"block":       blk,
		"account":     acct,
	})
}

func (s *Server) handleTxSend(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		SignedTx      *chain.Transaction `json:"signedTx"`
		From          string             `json:"from"`
		To            string             `json:"to"`
		AmountMicro   uint64             `json:"amountMicro"`
		FeeMicro      uint64             `json:"feeMicro"`
		Nonce         uint64             `json:"nonce"`
		Timestamp     int64              `json:"timestamp"`
		Memo          string             `json:"memo"`
		PubKeyHex     string             `json:"pubKeyHex"`
		SignatureHex  string             `json:"signatureHex"`
		PrivateKeyHex string             `json:"privateKeyHex"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if strings.TrimSpace(req.PrivateKeyHex) != "" {
		writeError(w, http.StatusBadRequest, "Security policy: privateKeyHex is forbidden; sign the transaction locally with ML-DSA-65")
		return
	}
	var tx *chain.Transaction
	if req.SignedTx != nil {
		tx = req.SignedTx
	} else {
		tx = &chain.Transaction{
			From:         strings.TrimSpace(req.From),
			To:           strings.TrimSpace(req.To),
			Amount:       req.AmountMicro,
			Fee:          req.FeeMicro,
			Nonce:        req.Nonce,
			Timestamp:    req.Timestamp,
			Memo:         strings.TrimSpace(req.Memo),
			PubKeyHex:    strings.TrimSpace(req.PubKeyHex),
			SignatureHex: strings.TrimSpace(req.SignatureHex),
		}
	}
	committed, blk, err := s.node.SendSignedTx(tx)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	acct, _ := s.node.GetAccount(committed.From)
	writeJSON(w, http.StatusOK, map[string]any{
		"transaction": committed,
		"block":       blk,
		"account":     acct,
	})
}

func (s *Server) handleBenchmark(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Count int `json:"count"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	if req.Count <= 0 {
		req.Count = 1000
	}
	res, err := s.node.RunBenchmark(req.Count)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	ch := s.node.Subscribe()
	defer s.node.Unsubscribe(ch)

	// Send initial stats snapshot
	initBytes, _ := json.Marshal(s.node.GetStats())
	fmt.Fprintf(w, "event: stats\ndata: %s\n\n", initBytes)
	flusher.Flush()

	for {
		select {
		case <-r.Context().Done():
			return
		case ev, open := <-ch:
			if !open {
				return
			}
			b, err := json.Marshal(ev.Data)
			if err != nil {
				continue
			}
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Type, b)
			flusher.Flush()
		}
	}
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	st := s.node.GetStats()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"version":             "2.9.2",
		"nonCustodial":        true,
		"stakingVaultAddress": s.node.StakingVaultAddress(),
		"dexVaultAddress":     s.node.DexVaultAddress(),
		"allInOne":    true,
		"finalityMs":  400,
		"protonGas":   0,
		"pqc":         "ML-DSA-65 + ML-KEM-768",
		"chain":       st.ChainName,
		"symbol":      st.Symbol,
		"blockHeight": st.BlockHeight,
		"totalTxs":    st.TotalTxs,
		"uptimeSec":   st.UptimeSec,
	})
}

func (s *Server) handleWalletImport(w http.ResponseWriter, r *http.Request) {
	writeError(w, http.StatusGone, "Non-custodial wallet: import private keys locally on your device. Never transmit private keys to the server.")
}

func (s *Server) handleWalletBalance(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	if !pq.IsValidAddress(addr) {
		writeError(w, http.StatusBadRequest, "invalid qcn1 address")
		return
	}
	acct, _ := s.node.GetAccount(addr)
	writeJSON(w, http.StatusOK, map[string]any{
		"address":      acct.Address,
		"balanceMicro": acct.Balance,
		"balanceQcn":   acct.BalanceQCN,
		"nonce":        acct.Nonce,
		"txCount":      acct.TxCount,
		"account":      acct,
	})
}

func (s *Server) handleWalletHistory(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	if !pq.IsValidAddress(addr) {
		writeError(w, http.StatusBadRequest, "invalid qcn1 address")
		return
	}
	acct, txs := s.node.GetAccount(addr)
	writeJSON(w, http.StatusOK, map[string]any{
		"address":      addr,
		"account":      acct,
		"transactions": txs,
	})
}

func (s *Server) handleMineStatus(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	st, err := s.node.GetMiningStatus(addr)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (s *Server) handleMineClaim(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address      string `json:"address"`
		PublicKeyHex string `json:"publicKeyHex"`
		Timestamp    int64  `json:"timestamp"`
		ActionNonce  string `json:"actionNonce"`
		SignatureHex string `json:"signatureHex"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	addr := strings.TrimSpace(req.Address)
	msg := fmt.Sprintf("mine-claim|%s|%d|%s", addr, req.Timestamp, strings.TrimSpace(req.ActionNonce))
	verifiedAddr, err := s.sec.VerifySignedAction(req.PublicKeyHex, req.SignatureHex, addr, msg, req.Timestamp, req.ActionNonce)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	if !s.sec.AllowSybilAction(clientIP(r), verifiedAddr, 3) {
		w.Header().Set("Retry-After", "3600")
		writeError(w, http.StatusTooManyRequests, "anti-Sybil guard: too many wallets mining from this network address")
		return
	}
	tx, blk, st, err := s.node.ClaimDailyMining(verifiedAddr)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"transaction": tx,
		"block":       blk,
		"status":      st,
	})
}

func (s *Server) handleMineLeaderboard(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 {
		limit = 15
	}
	viewer := strings.TrimSpace(r.URL.Query().Get("address"))
	writeJSON(w, http.StatusOK, s.node.GetMiningLeaderboard(limit, viewer))
}

func (s *Server) handleShopCatalog(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"items": s.node.GetShopCatalog(), "coinSymbol": chain.CoinSymbol})
}

func (s *Server) handleShopInventory(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	inv, err := s.node.GetShopInventory(addr)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, inv)
}

func (s *Server) handleShopBuy(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	u, _, err := s.currentUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	var req struct {
		ItemID       string `json:"itemId"`
		PublicKeyHex string `json:"publicKeyHex"`
		Timestamp    int64  `json:"timestamp"`
		ActionNonce  string `json:"actionNonce"`
		SignatureHex string `json:"signatureHex"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	itemID := strings.TrimSpace(req.ItemID)
	msg := fmt.Sprintf("shop-buy|%s|%s|%d|%s", u.WalletAddress, itemID, req.Timestamp, strings.TrimSpace(req.ActionNonce))
	if _, err := s.sec.VerifySignedAction(req.PublicKeyHex, req.SignatureHex, u.WalletAddress, msg, req.Timestamp, req.ActionNonce); err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	purchase, inv, err := s.node.PurchaseShopItemAuthorized(u.WalletAddress, itemID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"purchase":  purchase,
		"inventory": inv,
	})
}

func (s *Server) handleReferralCode(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	code, err := s.node.GetReferralCode(addr)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"address": addr, "code": code})
}

func (s *Server) handleReferralStats(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	st, err := s.node.GetReferralStats(addr)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (s *Server) handleReferralApply(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address      string `json:"address"`
		Code         string `json:"code"`
		PublicKeyHex string `json:"publicKeyHex"`
		Timestamp    int64  `json:"timestamp"`
		ActionNonce  string `json:"actionNonce"`
		SignatureHex string `json:"signatureHex"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	addr := strings.TrimSpace(req.Address)
	code := strings.ToUpper(strings.TrimSpace(req.Code))
	msg := fmt.Sprintf("referral-apply|%s|%s|%d|%s", addr, code, req.Timestamp, strings.TrimSpace(req.ActionNonce))
	verifiedAddr, err := s.sec.VerifySignedAction(req.PublicKeyHex, req.SignatureHex, addr, msg, req.Timestamp, req.ActionNonce)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	if !s.sec.AllowSybilAction(clientIP(r), verifiedAddr, 3) {
		w.Header().Set("Retry-After", "3600")
		writeError(w, http.StatusTooManyRequests, "anti-Sybil guard: too many referral claims from this network address")
		return
	}
	tx, blk, st, err := s.node.ApplyReferralCode(verifiedAddr, code)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"transaction": tx,
		"block":       blk,
		"stats":       st,
	})
}

func (s *Server) handleStakePools(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"pools": s.node.GetStakePools(), "stakingVaultAddress": s.node.StakingVaultAddress()})
}

func (s *Server) handleStakePositions(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	sum, err := s.node.GetStakePositions(addr)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, sum)
}

func (s *Server) handleStakeCreate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		SignedTx      *chain.Transaction `json:"signedTx"`
		PoolID        string             `json:"poolId"`
		AmountQCN     float64            `json:"amountQcn"`
		PrivateKeyHex string             `json:"privateKeyHex"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if strings.TrimSpace(req.PrivateKeyHex) != "" {
		writeError(w, http.StatusBadRequest, "Security policy: privateKeyHex is forbidden; sign the stake transaction locally with ML-DSA-65")
		return
	}
	pos, tx, blk, err := s.node.CreateStakeSigned(req.SignedTx, req.PoolID, req.AmountQCN)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"position":    pos,
		"transaction": tx,
		"block":       blk,
	})
}

func (s *Server) handleStakeClaim(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address      string `json:"address"`
		PositionID   string `json:"positionId"`
		PublicKeyHex string `json:"publicKeyHex"`
		Timestamp    int64  `json:"timestamp"`
		ActionNonce  string `json:"actionNonce"`
		SignatureHex string `json:"signatureHex"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	addr := strings.TrimSpace(req.Address)
	posID := strings.TrimSpace(req.PositionID)
	msg := fmt.Sprintf("stake-claim|%s|%s|%d|%s", addr, posID, req.Timestamp, strings.TrimSpace(req.ActionNonce))
	verifiedAddr, err := s.sec.VerifySignedAction(req.PublicKeyHex, req.SignatureHex, addr, msg, req.Timestamp, req.ActionNonce)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	pos, tx, blk, err := s.node.ClaimStakeRewards(verifiedAddr, posID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"position":    pos,
		"transaction": tx,
		"block":       blk,
	})
}

func (s *Server) handleStakeUnstake(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address      string `json:"address"`
		PositionID   string `json:"positionId"`
		PublicKeyHex string `json:"publicKeyHex"`
		Timestamp    int64  `json:"timestamp"`
		ActionNonce  string `json:"actionNonce"`
		SignatureHex string `json:"signatureHex"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	addr := strings.TrimSpace(req.Address)
	posID := strings.TrimSpace(req.PositionID)
	msg := fmt.Sprintf("stake-unstake|%s|%s|%d|%s", addr, posID, req.Timestamp, strings.TrimSpace(req.ActionNonce))
	verifiedAddr, err := s.sec.VerifySignedAction(req.PublicKeyHex, req.SignatureHex, addr, msg, req.Timestamp, req.ActionNonce)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	pos, tx, blk, err := s.node.Unstake(verifiedAddr, posID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"position":    pos,
		"transaction": tx,
		"block":       blk,
	})
}

func (s *Server) handleSwapPools(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"pools": s.node.GetSwapPools(), "dexVaultAddress": s.node.DexVaultAddress()})
}

func (s *Server) handleSwapQuote(w http.ResponseWriter, r *http.Request) {
	fromT := strings.TrimSpace(r.URL.Query().Get("from"))
	toT := strings.TrimSpace(r.URL.Query().Get("to"))
	amt, _ := strconv.ParseFloat(r.URL.Query().Get("amount"), 64)
	q, err := s.node.GetSwapQuote(fromT, toT, amt)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, q)
}

func (s *Server) handleSwapBalances(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	bal, err := s.node.GetSwapBalances(addr)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, bal)
}

func (s *Server) handleSwapExecute(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		SignedTx      *chain.Transaction `json:"signedTx"`
		Address       string             `json:"address"`
		FromToken     string             `json:"fromToken"`
		ToToken       string             `json:"toToken"`
		AmountIn      float64            `json:"amountIn"`
		AmountInStr   string             `json:"amountInStr"`
		PublicKeyHex  string             `json:"publicKeyHex"`
		Timestamp     int64              `json:"timestamp"`
		ActionNonce   string             `json:"actionNonce"`
		SignatureHex  string             `json:"signatureHex"`
		PrivateKeyHex string             `json:"privateKeyHex"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if strings.TrimSpace(req.PrivateKeyHex) != "" {
		writeError(w, http.StatusBadRequest, "Security policy: privateKeyHex is forbidden; sign swaps locally with ML-DSA-65")
		return
	}
	fromNorm := strings.ToUpper(strings.TrimSpace(req.FromToken))
	toNorm := strings.ToUpper(strings.TrimSpace(req.ToToken))
	var addr string
	if fromNorm == "QCN" || fromNorm == "QTM" {
		if req.SignedTx == nil {
			writeError(w, http.StatusBadRequest, "device-signed transaction (signedTx) is required for QTM swaps")
			return
		}
		addr = strings.TrimSpace(req.SignedTx.From)
	} else {
		amtStr := strings.TrimSpace(req.AmountInStr)
		if amtStr == "" {
			amtStr = strconv.FormatFloat(req.AmountIn, 'f', -1, 64)
		}
		msg := fmt.Sprintf("swap-token|%s|%s|%s|%s|%d|%s", strings.TrimSpace(req.Address), fromNorm, toNorm, amtStr, req.Timestamp, strings.TrimSpace(req.ActionNonce))
		verifiedAddr, err := s.sec.VerifySignedAction(req.PublicKeyHex, req.SignatureHex, strings.TrimSpace(req.Address), msg, req.Timestamp, req.ActionNonce)
		if err != nil {
			writeError(w, http.StatusUnauthorized, err.Error())
			return
		}
		addr = verifiedAddr
	}
	rec, tx, blk, bal, err := s.node.ExecuteSwapSigned(req.SignedTx, addr, req.FromToken, req.ToToken, req.AmountIn)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"swap":        rec,
		"transaction": tx,
		"block":       blk,
		"balances":    bal,
	})
}
