package auth

import (
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"strings"
	"testing"
	"time"

	pq "qchain/internal/crypto"
)

func sampleImageDataURI() string {
	pngBytes := []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(pngBytes)
}

func makeRegisterProof(t *testing.T, kp *pq.KeyPair, email, nonce string) (int64, string, string) {
	t.Helper()
	ts := time.Now().UnixMilli()
	msg := fmt.Sprintf("register|%s|%s|%d|%s", NormalizeEmail(email), kp.Address, ts, nonce)
	sig, err := pq.SignAction(kp.PrivateKey, []byte(msg))
	if err != nil {
		t.Fatalf("SignAction failed: %v", err)
	}
	return ts, nonce, hex.EncodeToString(sig)
}

func TestAuthOneWalletAndKYCFullLifecycle(t *testing.T) {
	dir := t.TempDir()
	st, err := NewStore(dir)
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}

	kp, err := pq.GenerateKeyPair()
	if err != nil {
		t.Fatalf("GenerateKeyPair failed: %v", err)
	}
	ts, nonce, sigHex := makeRegisterProof(t, kp, "Faheem@Example.com", "reg-1")

	// 0. Sending existingPrivateKeyHex is rejected
	if _, err := st.Register(RegisterInput{
		FullName: "Bad", Email: "bad@example.com", Phone: "+923001111111",
		Country: "Pakistan", DateOfBirth: "1995-05-10", Password: "SecurePass123!",
		ExistingPrivateKeyHex: kp.PrivHex,
	}); err != ErrNonCustodial {
		t.Fatalf("expected ErrNonCustodial when private key sent, got %v", err)
	}

	// 1. Register user (strict 1-wallet device-generated ML-DSA-65 proof)
	reg, err := st.Register(RegisterInput{
		FullName:          "Muhammad Faheem",
		Email:             "Faheem@Example.com",
		Phone:             "+92 300 1234567",
		Country:           "Pakistan",
		DateOfBirth:       "1995-05-10",
		Password:          "SecurePass123!",
		PublicKeyHex:      kp.PubHex,
		WalletProofTs:     ts,
		WalletProofNonce:  nonce,
		WalletProofSigHex: sigHex,
	})
	if err != nil {
		t.Fatalf("Register failed: %v", err)
	}
	if reg.Wallet.Address != kp.Address || !reg.Wallet.NonCustodial {
		t.Fatalf("expected device wallet %s (nonCustodial), got %+v", kp.Address, reg.Wallet)
	}
	if reg.User.WalletAddress != reg.Wallet.Address || !reg.User.WalletBound {
		t.Fatalf("wallet not properly bound to user")
	}
	if len(reg.DevVerificationCode) != 6 {
		t.Fatalf("expected 6-digit dev verification code, got %q", reg.DevVerificationCode)
	}

	// 2. Duplicate email and duplicate phone blocked
	kp2, _ := pq.GenerateKeyPair()
	ts2, n2, s2 := makeRegisterProof(t, kp2, "faheem@example.com", "reg-2")
	if _, err := st.Register(RegisterInput{
		FullName: "Dup Email", Email: "faheem@example.com", Phone: "+923009999999",
		Country: "Pakistan", DateOfBirth: "1990-01-01", Password: "Password123!",
		PublicKeyHex: kp2.PubHex, WalletProofTs: ts2, WalletProofNonce: n2, WalletProofSigHex: s2,
	}); err != ErrEmailExists {
		t.Fatalf("expected ErrEmailExists, got %v", err)
	}
	ts3, n3, s3 := makeRegisterProof(t, kp2, "other@example.com", "reg-3")
	if _, err := st.Register(RegisterInput{
		FullName: "Dup Phone", Email: "other@example.com", Phone: "+923001234567",
		Country: "Pakistan", DateOfBirth: "1990-01-01", Password: "Password123!",
		PublicKeyHex: kp2.PubHex, WalletProofTs: ts3, WalletProofNonce: n3, WalletProofSigHex: s3,
	}); err != ErrPhoneExists {
		t.Fatalf("expected ErrPhoneExists, got %v", err)
	}

	// 3. Verify 6-digit code
	if reg.DevVerificationCode != "000000" {
		if _, err := st.VerifyCode(reg.User.ID, "", "000000"); err == nil {
			t.Fatalf("expected wrong code to fail")
		}
	}
	verifiedUser, err := st.VerifyCode(reg.User.ID, "", reg.DevVerificationCode)
	if err != nil {
		t.Fatalf("VerifyCode failed: %v", err)
	}
	if !verifiedUser.EmailVerified || !verifiedUser.PhoneVerified {
		t.Fatalf("expected email and phone verified")
	}

	// 4. Login by phone + password, verify same bound public address returned (no private key)
	loginRes, err := st.Login("+923001234567", "SecurePass123!")
	if err != nil {
		t.Fatalf("Login by phone failed: %v", err)
	}
	if loginRes.Wallet.Address != reg.Wallet.Address || loginRes.Wallet.PublicKeyHex != kp.PubHex {
		t.Fatalf("login did not return exact bound public wallet")
	}

	// 5. Server-side ExportWalletKey is disabled (non-custodial)
	if _, err := st.ExportWalletKey(reg.User.ID, "SecurePass123!"); err != ErrNonCustodial {
		t.Fatalf("expected ErrNonCustodial from ExportWalletKey, got %v", err)
	}

	// 6. Change password works without touching private key
	if err := st.ChangePassword(reg.User.ID, "SecurePass123!", "NewSecurePass456!"); err != nil {
		t.Fatalf("ChangePassword failed: %v", err)
	}
	loginNew, err := st.Login("faheem@example.com", "NewSecurePass456!")
	if err != nil || loginNew.Wallet.Address != reg.Wallet.Address {
		t.Fatalf("Login with new password failed: %v", err)
	}

	// 7. ResetPassword via signed ML-DSA-65 proof (no private key sent)
	rstTs := time.Now().UnixMilli()
	rstNonce := "rst-1"
	rstMsg := fmt.Sprintf("reset-password|%s|%s|%d|%s", strings.ToLower("faheem@example.com"), kp.Address, rstTs, rstNonce)
	rstSig, _ := pq.SignAction(kp.PrivateKey, []byte(rstMsg))
	rstRes, err := st.ResetPassword("faheem@example.com", "ResetPass789!", kp.PubHex, rstTs, rstNonce, hex.EncodeToString(rstSig))
	if err != nil || rstRes.Wallet.Address != kp.Address {
		t.Fatalf("ResetPassword failed: %v", err)
	}

	// 8. Submit KYC -> Pending -> Admin Approve -> Verified
	kycView, err := st.SubmitKYC(reg.User.ID, KYCSubmitInput{
		LegalName:    "Muhammad Faheem",
		Country:      "Pakistan",
		IDType:       "CNIC",
		IDNumber:     "35202-1234567-1",
		IDFrontImage: sampleImageDataURI(),
		SelfieImage:  sampleImageDataURI(),
	})
	if err != nil {
		t.Fatalf("SubmitKYC failed: %v", err)
	}
	if kycView.Status != "pending" {
		t.Fatalf("expected pending KYC, got %s", kycView.Status)
	}
	if _, err := st.ReviewKYCAdmin(reg.User.ID, "approve", ""); err != nil {
		t.Fatalf("ReviewKYCAdmin approve failed: %v", err)
	}
	afterKyc, err := st.GetKYCStatus(reg.User.ID)
	if err != nil || afterKyc.Status != "verified" {
		t.Fatalf("expected verified KYC, got %+v (%v)", afterKyc, err)
	}
}
