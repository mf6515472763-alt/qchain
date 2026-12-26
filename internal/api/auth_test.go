package api

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"qchain/internal/auth"
	"qchain/internal/chain"
)

func doReq(t *testing.T, srv http.Handler, method, path string, body any, headers map[string]string) *httptest.ResponseRecorder {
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
	srv.ServeHTTP(rr, req)
	return rr
}

func TestAuthAndKYCEndpointsEndToEnd(t *testing.T) {
	node := chain.NewNode()
	authStore, err := auth.NewStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	srv := NewServer(node, authStore, "")

	// 1. Register
	rr := doReq(t, srv, "POST", "/api/auth/register", map[string]any{
		"fullName":    "Test Trader",
		"email":       "trader@qchain.io",
		"phone":       "+923001112233",
		"country":     "Pakistan",
		"dateOfBirth": "1996-03-15",
		"password":    "QuantumPass99!",
	}, nil)
	if rr.Code != http.StatusCreated {
		t.Fatalf("register status %d: %s", rr.Code, rr.Body.String())
	}
	var reg struct {
		Token               string `json:"token"`
		DevVerificationCode string `json:"devVerificationCode"`
		User                struct {
			ID            string `json:"id"`
			WalletAddress string `json:"walletAddress"`
		} `json:"user"`
		Wallet struct {
			Address       string `json:"address"`
			PrivateKeyHex string `json:"privateKeyHex"`
		} `json:"wallet"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &reg)
	if reg.Token == "" || reg.DevVerificationCode == "" || reg.Wallet.Address == "" {
		t.Fatalf("incomplete register response: %s", rr.Body.String())
	}
	authHdr := map[string]string{"Authorization": "Bearer " + reg.Token}

	// 2. 1-wallet-per-user blocks /api/wallet/new when signed in
	rrNew := doReq(t, srv, "POST", "/api/wallet/new", nil, authHdr)
	if rrNew.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on /api/wallet/new for signed-in user, got %d: %s", rrNew.Code, rrNew.Body.String())
	}

	// 3. Verify 6-digit code
	rrVer := doReq(t, srv, "POST", "/api/auth/verify", map[string]any{"code": reg.DevVerificationCode}, authHdr)
	if rrVer.Code != http.StatusOK {
		t.Fatalf("verify failed %d: %s", rrVer.Code, rrVer.Body.String())
	}

	// 4. Profile update
	rrProf := doReq(t, srv, "PUT", "/api/auth/profile", map[string]any{"fullName": "Muhammad Faheem"}, authHdr)
	if rrProf.Code != http.StatusOK {
		t.Fatalf("profile update failed %d: %s", rrProf.Code, rrProf.Body.String())
	}

	// 5. Export key
	rrExp := doReq(t, srv, "POST", "/api/auth/export-key", map[string]any{"password": "QuantumPass99!"}, authHdr)
	if rrExp.Code != http.StatusOK {
		t.Fatalf("export-key failed %d: %s", rrExp.Code, rrExp.Body.String())
	}

	// 6. Submit KYC
	img := "data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02})
	rrKYC := doReq(t, srv, "POST", "/api/kyc/submit", map[string]any{
		"legalName":    "Muhammad Faheem",
		"country":      "Pakistan",
		"idType":       "CNIC",
		"idNumber":     "35202-9876543-1",
		"idFrontImage": img,
		"selfieImage":  img,
	}, authHdr)
	if rrKYC.Code != http.StatusOK {
		t.Fatalf("kyc submit failed %d: %s", rrKYC.Code, rrKYC.Body.String())
	}

	// 7. Admin KYC list & approve
	rrAdmDenied := doReq(t, srv, "GET", "/api/admin/kyc", nil, map[string]string{"X-Admin-Key": "wrong"})
	if rrAdmDenied.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for bad admin key, got %d", rrAdmDenied.Code)
	}
	adminHdr := map[string]string{"X-Admin-Key": auth.DefaultAdminKey}
	rrAdmList := doReq(t, srv, "GET", "/api/admin/kyc?status=pending", nil, adminHdr)
	if rrAdmList.Code != http.StatusOK {
		t.Fatalf("admin list failed %d: %s", rrAdmList.Code, rrAdmList.Body.String())
	}
	rrAdmRev := doReq(t, srv, "POST", "/api/admin/kyc/review", map[string]any{
		"userId": reg.User.ID,
		"action": "approve",
	}, adminHdr)
	if rrAdmRev.Code != http.StatusOK {
		t.Fatalf("admin approve failed %d: %s", rrAdmRev.Code, rrAdmRev.Body.String())
	}

	// 8. Check /api/kyc/status is verified
	rrStat := doReq(t, srv, "GET", "/api/kyc/status", nil, authHdr)
	if rrStat.Code != http.StatusOK || !bytes.Contains(rrStat.Body.Bytes(), []byte("verified")) {
		t.Fatalf("expected verified KYC status, got %d: %s", rrStat.Code, rrStat.Body.String())
	}
}
