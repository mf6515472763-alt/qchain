package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"

	"qchain/internal/auth"
	"qchain/internal/chain"
	pq "qchain/internal/crypto"
)

type Server struct {
	node   *chain.Node
	auth   *auth.Store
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
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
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
	s.mux.HandleFunc("/api/auth/export-key", s.handleAuthExportKey)
	s.mux.HandleFunc("/api/kyc/submit", s.handleKYCSubmit)
	s.mux.HandleFunc("/api/kyc/status", s.handleKYCStatus)
	s.mux.HandleFunc("/api/admin/kyc", s.handleAdminKYCList)
	s.mux.HandleFunc("/api/admin/kyc/review", s.handleAdminKYCReview)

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
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if u, _, err := s.currentUser(r); err == nil && u.WalletAddress != "" {
		writeError(w, http.StatusForbidden, auth.ErrOneWalletPerUser.Error()+" ("+u.WalletAddress+")")
		return
	}
	kp, err := pq.GenerateKeyPair()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"address":       kp.Address,
		"publicKeyHex":  kp.PubHex,
		"privateKeyHex": kp.PrivHex,
		"cryptoSpec":    pq.CryptoStandard,
		"pubKeyBytes":   pq.PublicKeySize,
		"privKeyBytes":  pq.PrivateKeySize,
		"sigBytes":      pq.SignatureSize,
	})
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
		PrivateKeyHex string  `json:"privateKeyHex"`
		To            string  `json:"to"`
		AmountQCN     float64 `json:"amountQcn"`
		Memo          string  `json:"memo"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	tx, blk, err := s.node.SendFromPrivKey(req.PrivateKeyHex, strings.TrimSpace(req.To), req.AmountQCN, strings.TrimSpace(req.Memo))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	acct, _ := s.node.GetAccount(tx.From)
	writeJSON(w, http.StatusOK, map[string]any{
		"transaction": tx,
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
		"version":     "1.2.0",
		"chain":       st.ChainName,
		"symbol":      st.Symbol,
		"blockHeight": st.BlockHeight,
		"totalTxs":    st.TotalTxs,
		"uptimeSec":   st.UptimeSec,
	})
}

func (s *Server) handleWalletImport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		PrivateKeyHex string `json:"privateKeyHex"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	kp, err := pq.KeyPairFromPrivHex(req.PrivateKeyHex)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if u, _, err := s.currentUser(r); err == nil && u.WalletAddress != "" && u.WalletAddress != kp.Address {
		writeError(w, http.StatusForbidden, auth.ErrOneWalletPerUser.Error()+" ("+u.WalletAddress+")")
		return
	}
	acct, txs := s.node.GetAccount(kp.Address)
	writeJSON(w, http.StatusOK, map[string]any{
		"address":       kp.Address,
		"publicKeyHex":  kp.PubHex,
		"privateKeyHex": kp.PrivHex,
		"cryptoSpec":    pq.CryptoStandard,
		"account":       acct,
		"transactions":  txs,
	})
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
	status, err := s.node.GetMiningStatus(addr)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) handleMineClaim(w http.ResponseWriter, r *http.Request) {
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
	addr := strings.TrimSpace(req.Address)
	tx, blk, status, err := s.node.ClaimDailyMining(addr)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	acct, _ := s.node.GetAccount(addr)
	writeJSON(w, http.StatusOK, map[string]any{
		"transaction": tx,
		"block":       blk,
		"status":      status,
		"account":     acct,
	})
}

func (s *Server) handleMineLeaderboard(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 {
		limit = 20
	}
	writeJSON(w, http.StatusOK, s.node.GetMiningLeaderboard(limit))
}

// ==================== REFERRAL HANDLERS ====================

func (s *Server) handleReferralCode(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	code, err := s.node.GetReferralCode(addr)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"address":    addr,
		"code":       code,
		"inviteLink": fmt.Sprintf("https://qchain.network/?ref=%s", code),
	})
}

func (s *Server) handleReferralApply(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address string `json:"address"`
		Code    string `json:"code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	addr := strings.TrimSpace(req.Address)
	tx, blk, stats, err := s.node.ApplyReferralCode(addr, req.Code)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	acct, _ := s.node.GetAccount(addr)
	writeJSON(w, http.StatusOK, map[string]any{
		"transaction": tx,
		"block":       blk,
		"stats":       stats,
		"account":     acct,
	})
}

func (s *Server) handleReferralStats(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	stats, err := s.node.GetReferralStats(addr)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, stats)
}

// ==================== STAKING HANDLERS ====================

func (s *Server) handleStakePools(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"pools": s.node.GetStakePools(),
	})
}

func (s *Server) handleStakeCreate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		PrivateKeyHex string  `json:"privateKeyHex"`
		PoolID        string  `json:"poolId"`
		AmountQCN     float64 `json:"amountQcn"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	pos, tx, blk, err := s.node.CreateStake(req.PrivateKeyHex, strings.TrimSpace(req.PoolID), req.AmountQCN)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	acct, _ := s.node.GetAccount(pos.Address)
	writeJSON(w, http.StatusOK, map[string]any{
		"position":    pos,
		"transaction": tx,
		"block":       blk,
		"account":     acct,
	})
}

func (s *Server) handleStakePositions(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	summary, err := s.node.GetStakePositions(addr)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, summary)
}

func (s *Server) handleStakeClaim(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address    string `json:"address"`
		PositionID string `json:"positionId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	addr := strings.TrimSpace(req.Address)
	pos, tx, blk, err := s.node.ClaimStakeRewards(addr, strings.TrimSpace(req.PositionID))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	acct, _ := s.node.GetAccount(addr)
	writeJSON(w, http.StatusOK, map[string]any{
		"position":    pos,
		"transaction": tx,
		"block":       blk,
		"account":     acct,
	})
}

func (s *Server) handleStakeUnstake(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Address    string `json:"address"`
		PositionID string `json:"positionId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	addr := strings.TrimSpace(req.Address)
	pos, tx, blk, err := s.node.Unstake(addr, strings.TrimSpace(req.PositionID))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	acct, _ := s.node.GetAccount(addr)
	writeJSON(w, http.StatusOK, map[string]any{
		"position":    pos,
		"transaction": tx,
		"block":       blk,
		"account":     acct,
	})
}

// ==================== SWAP / DEX HANDLERS ====================

func (s *Server) handleSwapPools(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"pools": s.node.GetSwapPools(),
	})
}

func (s *Server) handleSwapQuote(w http.ResponseWriter, r *http.Request) {
	fromToken := strings.TrimSpace(r.URL.Query().Get("from"))
	toToken := strings.TrimSpace(r.URL.Query().Get("to"))
	amount, err := strconv.ParseFloat(strings.TrimSpace(r.URL.Query().Get("amount")), 64)
	if err != nil || amount <= 0 {
		writeError(w, http.StatusBadRequest, "invalid amount")
		return
	}
	quote, err := s.node.GetSwapQuote(fromToken, toToken, amount)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, quote)
}

func (s *Server) handleSwapExecute(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		PrivateKeyHex string  `json:"privateKeyHex"`
		FromToken     string  `json:"fromToken"`
		ToToken       string  `json:"toToken"`
		AmountIn      float64 `json:"amountIn"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	swapRec, tx, blk, bals, err := s.node.ExecuteSwap(req.PrivateKeyHex, req.FromToken, req.ToToken, req.AmountIn)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	acct, _ := s.node.GetAccount(swapRec.Address)
	writeJSON(w, http.StatusOK, map[string]any{
		"swap":        swapRec,
		"transaction": tx,
		"block":       blk,
		"balances":    bals,
		"account":     acct,
	})
}

func (s *Server) handleSwapBalances(w http.ResponseWriter, r *http.Request) {
	addr := strings.TrimSpace(r.URL.Query().Get("address"))
	bals, err := s.node.GetSwapBalances(addr)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, bals)
}
