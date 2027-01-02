package auth

import (
	"os"
	"path/filepath"
	"strings"
	"encoding/hex"
	"fmt"
	"testing"
	"time"

	pq "qchain/internal/crypto"
)

func TestSecurityAdminKeyNoDefaultAndKYCEncryptionAtRest(t *testing.T) {
	t.Setenv("QCHAIN_ADMIN_KEY", "")
	dir := t.TempDir()
	st, err := NewStore(dir)
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}

	// DefaultAdminKey fallback must not exist
	if st.VerifyAdminKey("QCHAIN-ADMIN-2026") || st.VerifyAdminKey("") {
		t.Fatal("admin key verification must fail when QCHAIN_ADMIN_KEY is not configured")
	}

	kpSec, _ := pq.GenerateKeyPair()
	tsSec := time.Now().UnixMilli()
	sigSec, _ := pq.SignAction(kpSec.PrivateKey, []byte(fmt.Sprintf("register|%s|%s|%d|%s", NormalizeEmail("sec@example.com"), kpSec.Address, tsSec, "sec-1")))
	reg, err := st.Register(RegisterInput{
		PublicKeyHex: kpSec.PubHex, WalletProofTs: tsSec, WalletProofNonce: "sec-1", WalletProofSigHex: hex.EncodeToString(sigSec),
		FullName:    "Test User",
		Email:       "sec@example.com",
		Phone:       "+923001112222",
		Country:     "Pakistan",
		DateOfBirth: "1995-01-01",
		Password:    "StrongPass123!",
	})
	if err != nil {
		t.Fatalf("Register failed: %v", err)
	}

	secretID := "42101-9876543-1"
	imgStub := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
	view, err := st.SubmitKYC(reg.User.ID, KYCSubmitInput{
		LegalName:    "Test User",
		Country:      "Pakistan",
		IDType:       "CNIC",
		IDNumber:     secretID,
		IDFrontImage: imgStub,
		SelfieImage:  imgStub,
	})
	if err != nil {
		t.Fatalf("SubmitKYC failed: %v", err)
	}
	if !strings.HasSuffix(view.IDNumberMasked, "43-1") {
		t.Fatalf("unexpected masked ID: %s", view.IDNumberMasked)
	}

	// Verify plaintext ID number and image base64 do NOT appear in qchain_auth.json on disk
	raw, err := os.ReadFile(filepath.Join(dir, "qchain_auth.json"))
	if err != nil {
		t.Fatalf("read qchain_auth.json failed: %v", err)
	}
	if strings.Contains(string(raw), secretID) {
		t.Fatal("plaintext KYC ID number leaked into qchain_auth.json!")
	}
	if strings.Contains(string(raw), "iVBORw0KGgo") {
		t.Fatal("plaintext KYC image leaked into qchain_auth.json!")
	}

	// Verify admin list decrypts properly
	list := st.ListKYCsAdmin("pending")
	if len(list) != 1 || list[0].IDNumber != secretID || list[0].IDFrontImage != imgStub {
		t.Fatalf("decrypted admin KYC mismatch: %+v", list)
	}
}
