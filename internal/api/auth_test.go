package api

import (
	"bytes"
	"encoding/base64"
	"encoding/hex"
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

func doReq(t *testing.T, h http.Handler, method, path string, body any, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode body: %v", err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	return rr
}

func signedRegisterBody(t *testing.T, kp *pq.KeyPair, fullName, email, phone, password, nonce string) map[string]any {
	t.Helper()
	ts := time.Now().UnixMilli()
	msg := fmt.Sprintf("register|%s|%s|%d|%s", auth.NormalizeEmail(email), kp.Address, ts, nonce)
	sig, err := pq.SignAction(kp.PrivateKey, []byte(msg))
	if err != nil {
		t.Fatalf("sign register proof: %v", err)
	}
	return map[string]any{
		"fullName":          fullName,
		"email":             email,
		"phone":             phone,
		"country":           "Pakistan",
		"dateOfBirth":       "1995-05-10",
		"password":          password,
		"publicKeyHex":      kp.PubHex,
		"walletProofTs":     ts,
		"walletProofNonce":  nonce,
		"walletProofSigHex": hex.EncodeToString(sig),
	}
}

func signedActionFields(t *testing.T, kp *pq.KeyPair, actionMsg string, ts int64, nonce string) map[string]any {
	t.Helper()
	sig, err := pq.SignAction(kp.PrivateKey, []byte(actionMsg))
	if err != nil {
		t.Fatalf("sign action: %v", err)
	}
	return map[string]any{
		"publicKeyHex": kp.PubHex,
		"timestamp":    ts,
		"actionNonce":  nonce,
		"signatureHex": hex.EncodeToString(sig),
	}
}

func TestAuthAndKYCEndpointsEndToEnd(t *testing.T) {
	t.Setenv("QCHAIN_ADMIN_KEY", "test-admin-key-123")
	node := chain.NewNode()
	st, err := auth.NewStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	srv := NewServer(node, st, t.TempDir())

	kp, err := pq.GenerateKeyPair()
	if err != nil {
		t.Fatalf("GenerateKeyPair: %v", err)
	}

	// 1. Register via device-signed proof (no privateKeyHex!)
	rr := doReq(t, srv, "POST", "/api/auth/register",
		signedRegisterBody(t, kp, "Alice Quantum", "alice@qchain.io", "+923001112233", "StrongPass123!", "n-reg-1"), nil)
	if rr.Code != http.StatusCreated {
		t.Fatalf("register status %d: %s", rr.Code, rr.Body.String())
	}
	if strings.Contains(rr.Body.String(), "privateKeyHex") {
		t.Fatalf("register response must NEVER include privateKeyHex: %s", rr.Body.String())
	}
	var regResp struct {
		Token               string          `json:"token"`
		User                auth.PublicUser `json:"user"`
		DevVerificationCode string          `json:"devVerificationCode"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &regResp)
	if regResp.Token == "" || regResp.User.WalletAddress != kp.Address {
		t.Fatalf("unexpected register response: %s", rr.Body.String())
	}
	authHdr := map[string]string{"Authorization": "Bearer " + regResp.Token}

	// 2. Verify code
	vrr := doReq(t, srv, "POST", "/api/auth/verify", map[string]any{"code": regResp.DevVerificationCode}, authHdr)
	if vrr.Code != http.StatusOK {
		t.Fatalf("verify failed %d: %s", vrr.Code, vrr.Body.String())
	}

	// 3. Login returns NO privateKeyHex
	lrr := doReq(t, srv, "POST", "/api/auth/login", map[string]any{"identifier": "alice@qchain.io", "password": "StrongPass123!"}, nil)
	if lrr.Code != http.StatusOK || strings.Contains(lrr.Body.String(), "privateKeyHex") {
		t.Fatalf("login failed or leaked privateKeyHex: %d %s", lrr.Code, lrr.Body.String())
	}

	// 4. Legacy wallet/new, wallet/import, auth/export-key all return 410 Gone
	for _, ep := range []string{"/api/wallet/new", "/api/wallet/create", "/api/wallet/import", "/api/auth/export-key"} {
		grr := doReq(t, srv, "POST", ep, map[string]any{}, authHdr)
		if grr.Code != http.StatusGone {
			t.Fatalf("expected 410 Gone on %s, got %d: %s", ep, grr.Code, grr.Body.String())
		}
	}

	// 5. KYC submit + admin approve
	pngBytes := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89}
	img := "data:image/png;base64," + base64.StdEncoding.EncodeToString(pngBytes)
	krr := doReq(t, srv, "POST", "/api/kyc/submit", map[string]any{
		"legalName": "Alice Quantum", "country": "Pakistan", "idType": "CNIC", "idNumber": "35202-7654321-9",
		"idFrontImage": img, "selfieImage": img,
	}, authHdr)
	if krr.Code != http.StatusOK {
		t.Fatalf("kyc submit failed %d: %s", krr.Code, krr.Body.String())
	}
	arr := doReq(t, srv, "POST", "/api/admin/kyc/review", map[string]any{"userId": regResp.User.ID, "action": "approve"}, map[string]string{"X-Admin-Key": "test-admin-key-123"})
	if arr.Code != http.StatusOK {
		t.Fatalf("kyc approve failed %d: %s", arr.Code, arr.Body.String())
	}
}

func TestNonCustodialSignedFlowsAndPrivateKeyRejection(t *testing.T) {
	node := chain.NewNode()
	st, err := auth.NewStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	srv := NewServer(node, st, t.TempDir())

	// Create two users with device-generated ML-DSA-65 keys
	kpA, _ := pq.GenerateKeyPair()
	kpB, _ := pq.GenerateKeyPair()

	regA := doReq(t, srv, "POST", "/api/auth/register", signedRegisterBody(t, kpA, "User A", "a@qchain.io", "+923001000001", "PassWord123!", "ra-1"), nil)
	if regA.Code != http.StatusCreated {
		t.Fatalf("regA failed: %d %s", regA.Code, regA.Body.String())
	}
	var parsedA struct{ Token string `json:"token"` }
	_ = json.Unmarshal(regA.Body.Bytes(), &parsedA)
	hdrA := map[string]string{"Authorization": "Bearer " + parsedA.Token}

	regB := doReq(t, srv, "POST", "/api/auth/register", signedRegisterBody(t, kpB, "User B", "b@qchain.io", "+923001000002", "PassWord123!", "rb-1"), nil)
	if regB.Code != http.StatusCreated {
		t.Fatalf("regB failed: %d %s", regB.Code, regB.Body.String())
	}

	// Verify privateKeyHex is rejected everywhere
	for _, ep := range []string{"/api/tx/send", "/api/stake/create", "/api/swap/execute", "/api/auth/reset-password", "/api/auth/register"} {
		bad := doReq(t, srv, "POST", ep, map[string]any{"privateKeyHex": kpA.PrivHex}, hdrA)
		if bad.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 rejecting privateKeyHex on %s, got %d: %s", ep, bad.Code, bad.Body.String())
		}
	}

	// 1. User A mines with signed action
	ts := time.Now().UnixMilli()
	mineA := signedActionFields(t, kpA, fmt.Sprintf("mine-claim|%s|%d|%s", kpA.Address, ts, "m-a-1"), ts, "m-a-1")
	mineA["address"] = kpA.Address
	mrA := doReq(t, srv, "POST", "/api/mine/claim", mineA, hdrA)
	if mrA.Code != http.StatusOK {
		t.Fatalf("mineA failed: %d %s", mrA.Code, mrA.Body.String())
	}

	// 2. Get User A's referral code, User B applies it with signed action
	refCodeResp := doReq(t, srv, "GET", "/api/referral/code?address="+kpA.Address, nil, nil)
	var refCodeObj struct{ Code string `json:"code"` }
	_ = json.Unmarshal(refCodeResp.Body.Bytes(), &refCodeObj)
	if refCodeObj.Code == "" {
		t.Fatalf("missing referral code")
	}
	tsRef := time.Now().UnixMilli()
	refApply := signedActionFields(t, kpB, fmt.Sprintf("referral-apply|%s|%s|%d|%s", kpB.Address, strings.ToUpper(refCodeObj.Code), tsRef, "ref-b-1"), tsRef, "ref-b-1")
	refApply["address"] = kpB.Address
	refApply["code"] = refCodeObj.Code
	rrRef := doReq(t, srv, "POST", "/api/referral/apply", refApply, nil)
	if rrRef.Code != http.StatusOK {
		t.Fatalf("referral apply failed: %d %s", rrRef.Code, rrRef.Body.String())
	}

	// 3. Leaderboard includes User A
	lbResp := doReq(t, srv, "GET", "/api/mine/leaderboard?limit=10&address="+kpA.Address, nil, nil)
	if lbResp.Code != http.StatusOK || !strings.Contains(lbResp.Body.String(), kpA.Address) {
		t.Fatalf("leaderboard missing User A: %d %s", lbResp.Code, lbResp.Body.String())
	}

	// 4. User A buys from Shop with Bearer + signed action (User A has 10 mined + 10 referral = 20 QTM >= 15 QTM turbo-24h)
	tsShop := time.Now().UnixMilli()
	shopBody := signedActionFields(t, kpA, fmt.Sprintf("shop-buy|%s|%s|%d|%s", kpA.Address, "turbo-24h", tsShop, "shop-a-1"), tsShop, "shop-a-1")
	shopBody["itemId"] = "turbo-24h"
	sr := doReq(t, srv, "POST", "/api/shop/buy", shopBody, hdrA)
	if sr.Code != http.StatusOK {
		t.Fatalf("shop buy failed: %d %s", sr.Code, sr.Body.String())
	}

	// 5. User A sends 2 QTM to User B via device-signed ML-DSA-65 tx
	txSend, err := chain.CreateAndSignTx(kpA, kpB.Address, 2*chain.MicroQCN, chain.DefaultTxFee, 0, "Signed P2P transfer")
	if err != nil {
		t.Fatalf("CreateAndSignTx: %v", err)
	}
	sendRes := doReq(t, srv, "POST", "/api/tx/send", map[string]any{"signedTx": txSend}, hdrA)
	if sendRes.Code != http.StatusOK {
		t.Fatalf("signed tx/send failed: %d %s", sendRes.Code, sendRes.Body.String())
	}

	// 6. User A stakes 1 QTM via device-signed tx to stakingVaultAddress
	txStake, err := chain.CreateAndSignTx(kpA, node.StakingVaultAddress(), 1*chain.MicroQCN, chain.DefaultTxFee, 1, "Stake Flexible / 7-Day (12% APY)")
	if err != nil {
		t.Fatalf("CreateAndSignTx stake: %v", err)
	}
	stakeRes := doReq(t, srv, "POST", "/api/stake/create", map[string]any{
		"poolId": "flexible-7d", "amountQcn": 1.0, "signedTx": txStake,
	}, hdrA)
	if stakeRes.Code != http.StatusOK {
		t.Fatalf("signed stake/create failed: %d %s", stakeRes.Code, stakeRes.Body.String())
	}

	// 7. User A swaps 1 QTM -> USDT via device-signed tx to dexVaultAddress
	txSwap, err := chain.CreateAndSignTx(kpA, node.DexVaultAddress(), 1*chain.MicroQCN, chain.DefaultTxFee, 2, "Quantum Swap 1 QCN -> QUSD")
	if err != nil {
		t.Fatalf("CreateAndSignTx swap: %v", err)
	}
	swapRes := doReq(t, srv, "POST", "/api/swap/execute", map[string]any{
		"fromToken": "QCN", "toToken": "USDT", "amountIn": 1.0, "signedTx": txSwap,
	}, hdrA)
	if swapRes.Code != http.StatusOK {
		t.Fatalf("signed swap/execute failed: %d %s", swapRes.Code, swapRes.Body.String())
	}
}
