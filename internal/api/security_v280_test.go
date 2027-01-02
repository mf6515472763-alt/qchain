package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"qchain/internal/auth"
	"qchain/internal/chain"
	pq "qchain/internal/crypto"
)

func TestSecurityRateLimitSybilPhishingAndAuthShopBuy(t *testing.T) {
	node := chain.NewNode()
	st, err := auth.NewStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	srv := NewServer(node, st, t.TempDir())

	// 1. Register user with device-generated ML-DSA-65 proof
	kp, _ := pq.GenerateKeyPair()
	regRR := doReq(t, srv, "POST", "/api/auth/register",
		signedRegisterBody(t, kp, "Sec Tester", "sec@qchain.io", "+923009998877", "StrongPass999!", "sec-reg-1"), nil)
	if regRR.Code != http.StatusCreated {
		t.Fatalf("register failed: %d %s", regRR.Code, regRR.Body.String())
	}
	var regResp struct {
		Token string `json:"token"`
		User  struct {
			WalletAddress string `json:"walletAddress"`
		} `json:"user"`
	}
	_ = json.Unmarshal(regRR.Body.Bytes(), &regResp)
	addr := regResp.User.WalletAddress
	if _, _, err := node.FaucetClaim(addr); err != nil {
		t.Fatalf("faucet failed: %v", err)
	}

	// 2. /api/shop/buy rejects unauthenticated requests & works with Bearer + ML-DSA-65 signed action
	unauth := doReq(t, srv, "POST", "/api/shop/buy", map[string]string{"itemId": "turbo-24h"}, nil)
	if unauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on unauthenticated /api/shop/buy, got %d", unauth.Code)
	}
	tsShop := time.Now().UnixMilli()
	shopBody := signedActionFields(t, kp, fmt.Sprintf("shop-buy|%s|%s|%d|%s", addr, "turbo-24h", tsShop, "sec-shop-1"), tsShop, "sec-shop-1")
	shopBody["itemId"] = "turbo-24h"
	authed := doReq(t, srv, "POST", "/api/shop/buy", shopBody, map[string]string{"Authorization": "Bearer " + regResp.Token})
	if authed.Code != http.StatusOK {
		t.Fatalf("expected 200 on authenticated signed /api/shop/buy, got %d: %s", authed.Code, authed.Body.String())
	}

	// 3. Phishing / suspicious tx check detects blocklisted & invalid addresses
	phishRR := doReq(t, srv, "POST", "/api/security/check-tx", map[string]any{
		"from": addr, "to": "qcn1000000000000000000000000000000000000dead", "amountQtm": 10,
	}, nil)
	if phishRR.Code != http.StatusOK {
		t.Fatalf("check-tx failed: %d", phishRR.Code)
	}
	var rep struct {
		RiskLevel string `json:"riskLevel"`
		Blocked   bool   `json:"blocked"`
	}
	_ = json.Unmarshal(phishRR.Body.Bytes(), &rep)
	if !rep.Blocked || (rep.RiskLevel != "blocked" && rep.RiskLevel != "high") {
		t.Fatalf("expected high-risk blocked report for blocklisted address, got %+v", rep)
	}

	// 4. Anti-Sybil guard: 4th distinct wallet mining from same IP within 1h is blocked with 429
	for i := 0; i < 4; i++ {
		mkp, _ := pq.GenerateKeyPair()
		tsM := time.Now().UnixMilli()
		nonceM := fmt.Sprintf("syb-%d", i)
		mBody := signedActionFields(t, mkp, fmt.Sprintf("mine-claim|%s|%d|%s", mkp.Address, tsM, nonceM), tsM, nonceM)
		mBody["address"] = mkp.Address
		body, _ := json.Marshal(mBody)
		req := httptest.NewRequest("POST", "/api/mine/claim", strings.NewReader(string(body)))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = "203.0.113.55:12345"
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if i < 3 && rr.Code != http.StatusOK {
			t.Fatalf("wallet %d should succeed, got %d %s", i, rr.Code, rr.Body.String())
		}
		if i == 3 && rr.Code != http.StatusTooManyRequests {
			t.Fatalf("4th distinct wallet from same IP should hit anti-Sybil 429, got %d %s", rr.Code, rr.Body.String())
		}
	}

	// 5. DDoS / auth brute-force rate limit
	hit429 := false
	for i := 0; i < 25; i++ {
		body, _ := json.Marshal(map[string]string{"identifier": "nobody@example.com", "password": "wrongpass123"})
		req := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(string(body)))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = "198.51.100.99:55555"
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code == http.StatusTooManyRequests {
			hit429 = true
			break
		}
	}
	if !hit429 {
		t.Fatal("expected DDoS/auth rate limiter to return HTTP 429")
	}

	// 6. Security status endpoint returns real counters
	stRes := doReq(t, srv, "GET", "/api/security/status", nil, nil)
	if stRes.Code != http.StatusOK || !strings.Contains(stRes.Body.String(), "ML-DSA-65") {
		t.Fatalf("security status failed: %d %s", stRes.Code, stRes.Body.String())
	}

	// 7. Measure real local benchmark
	bench, err := node.RunBenchmark(200)
	if err != nil {
		t.Fatalf("RunBenchmark failed: %v", err)
	}
	t.Logf("LOCAL MEASURED BENCHMARK (200 ML-DSA-65 txs, %d cores): Sign=%.1f TPS, ParallelVerify=%.1f TPS, Exec=%.1f TPS, EndToEnd=%.1f TPS, Finality=%.2f ms",
		bench.CPUCores, bench.SignTPS, bench.SigVerifyTPS, bench.ExecTPS, bench.EndToEndTPS, bench.FinalityMs)
}
