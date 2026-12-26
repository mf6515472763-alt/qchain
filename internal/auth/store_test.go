package auth

import (
	"encoding/base64"
	"strings"
	"testing"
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

func TestAuthOneWalletAndKYCFullLifecycle(t *testing.T) {
	dir := t.TempDir()
	st, err := NewStore(dir)
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}

	// 1. Register user (strict 1-wallet auto-bound)
	reg, err := st.Register(RegisterInput{
		FullName:    "Muhammad Faheem",
		Email:       "Faheem@Example.com",
		Phone:       "+92 300 1234567",
		Country:     "Pakistan",
		DateOfBirth: "1995-05-10",
		Password:    "SecurePass123!",
	})
	if err != nil {
		t.Fatalf("Register failed: %v", err)
	}
	if !strings.HasPrefix(reg.Wallet.Address, "qcn1") {
		t.Fatalf("expected qcn1 wallet address, got %s", reg.Wallet.Address)
	}
	if reg.User.WalletAddress != reg.Wallet.Address || !reg.User.WalletBound {
		t.Fatalf("wallet not properly bound to user")
	}
	if len(reg.DevVerificationCode) != 6 {
		t.Fatalf("expected 6-digit dev verification code, got %q", reg.DevVerificationCode)
	}

	// 2. Duplicate email and duplicate phone blocked
	if _, err := st.Register(RegisterInput{
		FullName: "Dup Email", Email: "faheem@example.com", Phone: "+923009999999",
		Country: "Pakistan", DateOfBirth: "1990-01-01", Password: "Password123!",
	}); err != ErrEmailExists {
		t.Fatalf("expected ErrEmailExists, got %v", err)
	}
	if _, err := st.Register(RegisterInput{
		FullName: "Dup Phone", Email: "other@example.com", Phone: "+923001234567",
		Country: "Pakistan", DateOfBirth: "1990-01-01", Password: "Password123!",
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

	// 4. Login by phone + password, verify same 1 bound wallet returned
	loginRes, err := st.Login("+923001234567", "SecurePass123!")
	if err != nil {
		t.Fatalf("Login by phone failed: %v", err)
	}
	if loginRes.Wallet.Address != reg.Wallet.Address || loginRes.Wallet.PrivateKeyHex != reg.Wallet.PrivateKeyHex {
		t.Fatalf("login did not unlock the exact bound wallet")
	}

	// 5. Export wallet key requires password
	if _, err := st.ExportWalletKey(reg.User.ID, "WrongPass123!"); err == nil {
		t.Fatalf("expected wrong password to fail export-key")
	}
	exported, err := st.ExportWalletKey(reg.User.ID, "SecurePass123!")
	if err != nil || exported["privateKeyHex"] != reg.Wallet.PrivateKeyHex {
		t.Fatalf("ExportWalletKey failed: %v", err)
	}

	// 6. Change password re-encrypts bound wallet key cleanly
	if err := st.ChangePassword(reg.User.ID, "SecurePass123!", "NewSecurePass456!"); err != nil {
		t.Fatalf("ChangePassword failed: %v", err)
	}
	loginNew, err := st.Login("faheem@example.com", "NewSecurePass456!")
	if err != nil || loginNew.Wallet.PrivateKeyHex != reg.Wallet.PrivateKeyHex {
		t.Fatalf("Login with new password failed to decrypt wallet: %v", err)
	}

	// 7. Submit KYC -> Pending -> Admin Approve -> Verified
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

	list := st.ListKYCsAdmin("pending")
	if len(list) != 1 || list[0].UserID != reg.User.ID {
		t.Fatalf("expected 1 pending KYC in admin list, got %d", len(list))
	}

	approved, err := st.ReviewKYCAdmin(reg.User.ID, "approve", "")
	if err != nil || approved.Status != "verified" {
		t.Fatalf("ReviewKYCAdmin approve failed: %v", err)
	}

	// 8. Persistence across store reload
	st2, err := NewStore(dir)
	if err != nil {
		t.Fatalf("reload store failed: %v", err)
	}
	uReloaded, _, err := st2.Authenticate(loginNew.Token)
	if err != nil {
		t.Fatalf("session did not persist across reload: %v", err)
	}
	if uReloaded.KYCStatus != "verified" || uReloaded.WalletAddress != reg.Wallet.Address {
		t.Fatalf("reloaded user state mismatch: kyc=%s addr=%s", uReloaded.KYCStatus, uReloaded.WalletAddress)
	}

	// 9. Rate-limit failed logins (5 attempts)
	for i := 0; i < MaxLoginAttempts; i++ {
		if _, err := st2.Login("faheem@example.com", "BadPassword!"); err == nil {
			t.Fatalf("expected bad login to fail")
		}
	}
	if _, err := st2.Login("faheem@example.com", "NewSecurePass456!"); err == nil || !strings.Contains(err.Error(), "too many failed login attempts") {
		t.Fatalf("expected rate limit error after 5 failed attempts, got %v", err)
	}

	// 10. Logout revokes session
	if err := st2.Logout(loginNew.Token); err != nil {
		t.Fatalf("Logout failed: %v", err)
	}
	if _, _, err := st2.Authenticate(loginNew.Token); err == nil {
		t.Fatalf("expected logged out token to fail")
	}
}
