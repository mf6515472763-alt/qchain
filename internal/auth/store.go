package auth

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/smtp"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	pq "qchain/internal/crypto"
)

const (
	// Admin key must be set via QCHAIN_ADMIN_KEY environment variable; no hardcoded default fallback.
	SessionTTL          = 30 * 24 * time.Hour
	VerifyCodeTTL       = 15 * time.Minute
	LoginWindow         = 15 * time.Minute
	MaxLoginAttempts    = 5
	MaxKYCImageBytes    = 3 * 1024 * 1024 // 3 MB
	pbkdf2Iterations    = 150000
	walletKdfIterations = 100000
)

var (
	ErrEmailExists      = errors.New("an account with this email already exists")
	ErrPhoneExists      = errors.New("an account with this phone number already exists")
	ErrInvalidCreds     = errors.New("invalid email/phone or password")
	ErrAccountNotFound  = errors.New("no account found for this email/phone — tap Create Account to register")
	ErrRateLimited      = errors.New("too many failed login attempts; please try again later")
	ErrUnauthorized     = errors.New("unauthorized: please sign in")
	ErrUserNotFound     = errors.New("user not found")
	ErrInvalidCode      = errors.New("invalid verification code")
	ErrCodeExpired      = errors.New("verification code has expired; please request a new code")
	ErrKYCNotFound      = errors.New("KYC submission not found")
	ErrOneWalletPerUser = errors.New("1 account = 1 wallet policy: your account is permanently bound to a single quantum wallet")
	ErrNonCustodial     = errors.New("non-custodial wallet: private keys stay on your device and are never stored on or sent to the server")
)

type User struct {
	ID                  string    `json:"id"`
	FullName            string    `json:"fullName"`
	Email               string    `json:"email"`
	Phone               string    `json:"phone"`
	Country             string    `json:"country"`
	DateOfBirth         string    `json:"dateOfBirth"`
	PasswordSaltHex     string    `json:"passwordSaltHex"`
	PasswordHashHex     string    `json:"passwordHashHex"`
	WalletAddress       string    `json:"walletAddress"`
	WalletPublicKeyHex  string    `json:"walletPublicKeyHex"`
	WalletCryptoSpec    string    `json:"walletCryptoSpec"`
	WalletSaltHex       string    `json:"walletSaltHex"`
	WalletPrivEncHex    string    `json:"walletPrivEncHex"`
	WalletPrivNonceHex  string    `json:"walletPrivNonceHex"`
	EmailVerified       bool      `json:"emailVerified"`
	PhoneVerified       bool      `json:"phoneVerified"`
	VerifyCode          string    `json:"verifyCode,omitempty"`
	VerifyCodeExpiresAt time.Time `json:"verifyCodeExpiresAt,omitempty"`
	KYCStatus           string    `json:"kycStatus"`
	CreatedAt           time.Time `json:"createdAt"`
	UpdatedAt           time.Time `json:"updatedAt"`
}

type PublicUser struct {
	ID                 string    `json:"id"`
	FullName           string    `json:"fullName"`
	Email              string    `json:"email"`
	Phone              string    `json:"phone"`
	Country            string    `json:"country"`
	DateOfBirth        string    `json:"dateOfBirth"`
	WalletAddress      string    `json:"walletAddress"`
	WalletPublicKeyHex string    `json:"walletPublicKeyHex"`
	WalletCryptoSpec   string    `json:"walletCryptoSpec"`
	WalletBound        bool      `json:"walletBound"`
	EmailVerified      bool      `json:"emailVerified"`
	PhoneVerified      bool      `json:"phoneVerified"`
	KYCStatus          string    `json:"kycStatus"`
	CreatedAt          time.Time `json:"createdAt"`
	UpdatedAt          time.Time `json:"updatedAt"`
}

func (u *User) Public() PublicUser {
	status := u.KYCStatus
	if status == "" {
		status = "unverified"
	}
	return PublicUser{
		ID:                 u.ID,
		FullName:           u.FullName,
		Email:              u.Email,
		Phone:              u.Phone,
		Country:            u.Country,
		DateOfBirth:        u.DateOfBirth,
		WalletAddress:      u.WalletAddress,
		WalletPublicKeyHex: u.WalletPublicKeyHex,
		WalletCryptoSpec:   u.WalletCryptoSpec,
		WalletBound:        u.WalletAddress != "",
		EmailVerified:      u.EmailVerified,
		PhoneVerified:      u.PhoneVerified,
		KYCStatus:          status,
		CreatedAt:          u.CreatedAt,
		UpdatedAt:          u.UpdatedAt,
	}
}

type WalletBundle struct {
	Address      string `json:"address"`
	PublicKeyHex string `json:"publicKeyHex"`
	CryptoSpec   string `json:"cryptoSpec"`
	NonCustodial bool   `json:"nonCustodial"`
}

type Session struct {
	ID        string    `json:"id"`
	UserID    string    `json:"userId"`
	CreatedAt time.Time `json:"createdAt"`
	ExpiresAt time.Time `json:"expiresAt"`
}

type KYCRecord struct {
	UserID          string    `json:"userId"`
	UserEmail       string    `json:"userEmail"`
	UserPhone       string    `json:"userPhone"`
	WalletAddress   string    `json:"walletAddress"`
	LegalName       string    `json:"legalName"`
	Country         string    `json:"country"`
	IDType          string    `json:"idType"`
	IDNumber        string    `json:"idNumber"`
	IDFrontImage    string    `json:"idFrontImage"`
	SelfieImage     string    `json:"selfieImage"`
	Status          string    `json:"status"`
	SubmittedAt     time.Time `json:"submittedAt"`
	ReviewedAt      time.Time `json:"reviewedAt,omitempty"`
	RejectionReason string    `json:"rejectionReason,omitempty"`
}

type KYCStatusView struct {
	Status          string    `json:"status"`
	LegalName       string    `json:"legalName,omitempty"`
	Country         string    `json:"country,omitempty"`
	IDType          string    `json:"idType,omitempty"`
	IDNumberMasked  string    `json:"idNumberMasked,omitempty"`
	SubmittedAt     time.Time `json:"submittedAt,omitempty"`
	ReviewedAt      time.Time `json:"reviewedAt,omitempty"`
	RejectionReason string    `json:"rejectionReason,omitempty"`
	HasIDFront      bool      `json:"hasIdFront"`
	HasSelfie       bool      `json:"hasSelfie"`
}

type RegisterInput struct {
	FullName              string `json:"fullName"`
	Email                 string `json:"email"`
	Phone                 string `json:"phone"`
	Country               string `json:"country"`
	DateOfBirth           string `json:"dateOfBirth"`
	Password              string `json:"password"`
	PublicKeyHex          string `json:"publicKeyHex"`
	WalletProofTs         int64  `json:"walletProofTs"`
	WalletProofNonce      string `json:"walletProofNonce"`
	WalletProofSigHex     string `json:"walletProofSigHex"`
	ExistingPrivateKeyHex string `json:"existingPrivateKeyHex,omitempty"`
	PrivateKeyHex         string `json:"privateKeyHex,omitempty"`
}

type RegisterResult struct {
	Token               string       `json:"token"`
	ExpiresAt           time.Time    `json:"expiresAt"`
	User                PublicUser   `json:"user"`
	Wallet              WalletBundle `json:"wallet"`
	SMTPConfigured      bool         `json:"smtpConfigured"`
	DevVerificationCode string       `json:"devVerificationCode,omitempty"`
	VerificationNote    string       `json:"verificationNote"`
}

type LoginResult struct {
	Token     string       `json:"token"`
	ExpiresAt time.Time    `json:"expiresAt"`
	User      PublicUser   `json:"user"`
	Wallet    WalletBundle `json:"wallet"`
}

type ProfileUpdateInput struct {
	FullName    string `json:"fullName"`
	Phone       string `json:"phone"`
	Country     string `json:"country"`
	DateOfBirth string `json:"dateOfBirth"`
}

type KYCSubmitInput struct {
	LegalName    string `json:"legalName"`
	Country      string `json:"country"`
	IDType       string `json:"idType"`
	IDNumber     string `json:"idNumber"`
	IDFrontImage string `json:"idFrontImage"`
	SelfieImage  string `json:"selfieImage"`
}

type persistedState struct {
	Users    map[string]*User      `json:"users"`
	Sessions map[string]*Session   `json:"sessions"`
	KYCs     map[string]*KYCRecord `json:"kycs"`
}

type Store struct {
	mu           sync.RWMutex
	dataDir      string
	statePath    string
	serverSecret []byte
	adminKey     string

	users       map[string]*User
	emailIndex  map[string]string
	phoneIndex  map[string]string
	walletIndex map[string]string
	sessions    map[string]*Session
	kycs        map[string]*KYCRecord

	failedLogins map[string][]time.Time
	seenProofs   map[string]time.Time
}

func NewStore(dataDir string) (*Store, error) {
	if strings.TrimSpace(dataDir) == "" {
		dataDir = strings.TrimSpace(os.Getenv("DATA_DIR"))
	}
	if dataDir == "" {
		dataDir = "./data"
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}

	secret, err := loadOrCreateServerSecret(dataDir)
	if err != nil {
		return nil, err
	}

	adminKey := strings.TrimSpace(os.Getenv("QCHAIN_ADMIN_KEY"))

	s := &Store{
		dataDir:      dataDir,
		statePath:    filepath.Join(dataDir, "qchain_auth.json"),
		serverSecret: secret,
		adminKey:     adminKey,
		users:        make(map[string]*User),
		emailIndex:   make(map[string]string),
		phoneIndex:   make(map[string]string),
		walletIndex:  make(map[string]string),
		sessions:     make(map[string]*Session),
		kycs:         make(map[string]*KYCRecord),
		failedLogins: make(map[string][]time.Time),
		seenProofs:   make(map[string]time.Time),
	}

	if err := s.load(); err != nil {
		return nil, err
	}
	return s, nil
}

func loadOrCreateServerSecret(dataDir string) ([]byte, error) {
	if envKey := strings.TrimSpace(os.Getenv("QCHAIN_ENC_KEY")); envKey != "" {
		sum := sha256.Sum256([]byte(envKey))
		return sum[:], nil
	}
	keyPath := filepath.Join(dataDir, "server.key")
	if raw, err := os.ReadFile(keyPath); err == nil {
		decoded, decErr := hex.DecodeString(strings.TrimSpace(string(raw)))
		if decErr == nil && len(decoded) == 32 {
			return decoded, nil
		}
	}
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		return nil, fmt.Errorf("generate server secret: %w", err)
	}
	if err := os.WriteFile(keyPath, []byte(hex.EncodeToString(secret)+"\n"), 0o600); err != nil {
		return nil, fmt.Errorf("write server secret: %w", err)
	}
	return secret, nil
}

func (s *Store) load() error {
	raw, err := os.ReadFile(s.statePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("read auth store: %w", err)
	}
	var ps persistedState
	if err := json.Unmarshal(raw, &ps); err != nil {
		return fmt.Errorf("parse auth store: %w", err)
	}
	if ps.Users != nil {
		s.users = ps.Users
	}
	if ps.Sessions != nil {
		s.sessions = ps.Sessions
	}
	if ps.KYCs != nil {
		s.kycs = ps.KYCs
	}
	now := time.Now().UTC()
	for id, u := range s.users {
		if u.Email != "" {
			s.emailIndex[u.Email] = id
		}
		if u.Phone != "" {
			s.phoneIndex[u.Phone] = id
		}
		if u.WalletAddress != "" {
			s.walletIndex[u.WalletAddress] = id
		}
	}
	for sid, sess := range s.sessions {
		if now.After(sess.ExpiresAt) {
			delete(s.sessions, sid)
		}
	}
	return nil
}

func (s *Store) saveLocked() error {
	ps := persistedState{
		Users:    s.users,
		Sessions: s.sessions,
		KYCs:     s.kycs,
	}
	data, err := json.MarshalIndent(ps, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.statePath + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.statePath)
}

func (s *Store) AdminKey() string {
	return s.adminKey
}

func (s *Store) VerifyAdminKey(provided string) bool {
	if provided == "" || s.adminKey == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(provided), []byte(s.adminKey)) == 1
}

func NormalizeEmail(email string) string {
	return strings.ToLower(strings.TrimSpace(email))
}

func NormalizePhone(phone string) string {
	phone = strings.TrimSpace(phone)
	var b strings.Builder
	for i, r := range phone {
		if r == '+' && i == 0 {
			b.WriteRune(r)
		} else if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func isValidEmail(email string) bool {
	at := strings.IndexByte(email, '@')
	if at <= 0 || at >= len(email)-3 {
		return false
	}
	domain := email[at+1:]
	dot := strings.LastIndexByte(domain, '.')
	return dot > 0 && dot < len(domain)-1 && !strings.ContainsAny(email, " \t\r\n")
}

func isValidPhone(phone string) bool {
	digits := strings.TrimPrefix(phone, "+")
	return len(digits) >= 7 && len(digits) <= 16
}

func randomHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func generateSixDigitCode() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%06d", n.Int64()), nil
}

func hashPassword(password string) (saltHex, hashHex string, err error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", "", err
	}
	dk, err := pbkdf2.Key(sha256.New, password, salt, pbkdf2Iterations, 32)
	if err != nil {
		return "", "", err
	}
	return hex.EncodeToString(salt), hex.EncodeToString(dk), nil
}

func verifyPassword(password, saltHex, expectedHashHex string) bool {
	salt, err := hex.DecodeString(saltHex)
	if err != nil {
		return false
	}
	expected, err := hex.DecodeString(expectedHashHex)
	if err != nil {
		return false
	}
	dk, err := pbkdf2.Key(sha256.New, password, salt, pbkdf2Iterations, 32)
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(dk, expected) == 1
}

func (s *Store) deriveWalletKey(password string, salt []byte) ([]byte, error) {
	pwKey, err := pbkdf2.Key(sha256.New, password, salt, walletKdfIterations, 32)
	if err != nil {
		return nil, err
	}
	mac := hmac.New(sha256.New, s.serverSecret)
	mac.Write(pwKey)
	mac.Write(salt)
	return mac.Sum(nil), nil
}

func (s *Store) encryptWalletPriv(privHex, password string) (saltHex, nonceHex, cipherHex string, err error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", "", "", err
	}
	key, err := s.deriveWalletKey(password, salt)
	if err != nil {
		return "", "", "", err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", "", "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", "", "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", "", "", err
	}
	ct := gcm.Seal(nil, nonce, []byte(privHex), nil)
	return hex.EncodeToString(salt), hex.EncodeToString(nonce), hex.EncodeToString(ct), nil
}

func (s *Store) decryptWalletPriv(u *User, password string) (string, error) {
	salt, err := hex.DecodeString(u.WalletSaltHex)
	if err != nil {
		return "", errors.New("corrupted wallet salt")
	}
	nonce, err := hex.DecodeString(u.WalletPrivNonceHex)
	if err != nil {
		return "", errors.New("corrupted wallet nonce")
	}
	ct, err := hex.DecodeString(u.WalletPrivEncHex)
	if err != nil {
		return "", errors.New("corrupted wallet ciphertext")
	}
	key, err := s.deriveWalletKey(password, salt)
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	pt, err := gcm.Open(nil, nonce, ct, nil)
	if err != nil {
		return "", errors.New("failed to decrypt wallet key")
	}
	return string(pt), nil
}

func (s *Store) signSessionID(sessionID string) string {
	mac := hmac.New(sha256.New, s.serverSecret)
	mac.Write([]byte("qchain-session-v1:"))
	mac.Write([]byte(sessionID))
	return sessionID + "." + hex.EncodeToString(mac.Sum(nil))
}

func (s *Store) verifySessionToken(token string) (string, bool) {
	parts := strings.Split(strings.TrimSpace(token), ".")
	if len(parts) != 2 || len(parts[0]) < 16 {
		return "", false
	}
	expected := s.signSessionID(parts[0])
	if subtle.ConstantTimeCompare([]byte(token), []byte(expected)) != 1 {
		return "", false
	}
	return parts[0], true
}

func (s *Store) createSessionLocked(userID string) (string, time.Time, error) {
	sid, err := randomHex(24)
	if err != nil {
		return "", time.Time{}, err
	}
	now := time.Now().UTC()
	exp := now.Add(SessionTTL)
	s.sessions[sid] = &Session{
		ID:        sid,
		UserID:    userID,
		CreatedAt: now,
		ExpiresAt: exp,
	}
	return s.signSessionID(sid), exp, nil
}

func sendVerificationEmailSMTP(toEmail, fullName, code string) (sent bool, err error) {
	host := strings.TrimSpace(os.Getenv("SMTP_HOST"))
	if host == "" {
		return false, nil
	}
	port := strings.TrimSpace(os.Getenv("SMTP_PORT"))
	if port == "" {
		port = "587"
	}
	user := strings.TrimSpace(os.Getenv("SMTP_USER"))
	pass := os.Getenv("SMTP_PASS")
	from := strings.TrimSpace(os.Getenv("SMTP_FROM"))
	if from == "" {
		from = user
	}
	if from == "" {
		from = "no-reply@qchain.network"
	}

	subject := "QChain Wallet Verification Code: " + code
	body := fmt.Sprintf("Hello %s,\r\n\r\nYour QChain (QTM) 6-digit security verification code is: %s\r\n\r\nThis code expires in 15 minutes.\r\n\r\n— QChain Security Team", fullName, code)
	msg := fmt.Sprintf("From: %s\r\nTo: %s\r\nSubject: %s\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n%s", from, toEmail, subject, body)

	var a smtp.Auth
	if user != "" {
		a = smtp.PlainAuth("", user, pass, host)
	}
	if err := smtp.SendMail(host+":"+port, a, from, []string{toEmail}, []byte(msg)); err != nil {
		return false, err
	}
	return true, nil
}

func (s *Store) verifyWalletActionProofLocked(pubKeyHex, expectedMsg string, ts int64, nonce, sigHex string) (string, string, error) {
	addr, pubBytes, err := pq.DeriveAddressFromPubHex(pubKeyHex)
	if err != nil {
		return "", "", fmt.Errorf("invalid wallet public key: %w", err)
	}
	if strings.TrimSpace(nonce) == "" {
		return "", "", errors.New("wallet proof nonce is required")
	}
	nowMs := time.Now().UnixMilli()
	diff := nowMs - ts
	if diff < 0 {
		diff = -diff
	}
	if ts <= 0 || diff > int64((5*time.Minute)/time.Millisecond) {
		return "", "", errors.New("wallet proof timestamp expired or out of window")
	}
	sigBytes, err := hex.DecodeString(strings.TrimPrefix(strings.TrimSpace(sigHex), "0x"))
	if err != nil || len(sigBytes) != pq.SignatureSize {
		return "", "", errors.New("invalid ML-DSA-65 proof signature")
	}
	if !pq.VerifyAction(pubBytes, []byte(expectedMsg), sigBytes) {
		return "", "", errors.New("ML-DSA-65 wallet ownership proof verification failed")
	}
	// Replay protection
	cutoff := time.Now().Add(-10 * time.Minute)
	for k, t := range s.seenProofs {
		if t.Before(cutoff) {
			delete(s.seenProofs, k)
		}
	}
	replayKey := addr + "|" + nonce
	if _, seen := s.seenProofs[replayKey]; seen {
		return "", "", errors.New("wallet proof nonce already used")
	}
	s.seenProofs[replayKey] = time.Now()
	return addr, hex.EncodeToString(pubBytes), nil
}

func (s *Store) Register(in RegisterInput) (*RegisterResult, error) {
	fullName := strings.TrimSpace(in.FullName)
	email := NormalizeEmail(in.Email)
	phone := NormalizePhone(in.Phone)
	country := strings.TrimSpace(in.Country)
	dob := strings.TrimSpace(in.DateOfBirth)
	password := in.Password

	if len(fullName) < 2 {
		return nil, errors.New("full name must be at least 2 characters")
	}
	if !isValidEmail(email) {
		return nil, errors.New("please enter a valid email address")
	}
	if !isValidPhone(phone) {
		return nil, errors.New("please enter a valid phone number (7–16 digits, optional +)")
	}
	if len(country) < 2 {
		return nil, errors.New("please select or enter your country")
	}
	if len(dob) < 6 {
		return nil, errors.New("please enter your date of birth")
	}
	if len(password) < 8 {
		return nil, errors.New("password must be at least 8 characters")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if _, exists := s.emailIndex[email]; exists {
		return nil, ErrEmailExists
	}
	if _, exists := s.phoneIndex[phone]; exists {
		return nil, ErrPhoneExists
	}

	if strings.TrimSpace(in.ExistingPrivateKeyHex) != "" || strings.TrimSpace(in.PrivateKeyHex) != "" {
		return nil, ErrNonCustodial
	}
	derivedAddr, _, err := pq.DeriveAddressFromPubHex(in.PublicKeyHex)
	if err != nil {
		return nil, fmt.Errorf("valid device-generated ML-DSA-65 publicKeyHex is required: %w", err)
	}
	proofMsg := fmt.Sprintf("register|%s|%s|%d|%s", email, derivedAddr, in.WalletProofTs, strings.TrimSpace(in.WalletProofNonce))
	walletAddr, walletPubHex, err := s.verifyWalletActionProofLocked(in.PublicKeyHex, proofMsg, in.WalletProofTs, in.WalletProofNonce, in.WalletProofSigHex)
	if err != nil {
		return nil, err
	}
	if _, taken := s.walletIndex[walletAddr]; taken {
		return nil, ErrOneWalletPerUser
	}

	pwSalt, pwHash, err := hashPassword(password)
	if err != nil {
		return nil, fmt.Errorf("hash password: %w", err)
	}

	code, err := generateSixDigitCode()
	if err != nil {
		return nil, fmt.Errorf("generate verification code: %w", err)
	}

	uid, err := randomHex(12)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	u := &User{
		ID:                  "usr_" + uid,
		FullName:            fullName,
		Email:               email,
		Phone:               phone,
		Country:             country,
		DateOfBirth:         dob,
		PasswordSaltHex:     pwSalt,
		PasswordHashHex:     pwHash,
		WalletAddress:       walletAddr,
		WalletPublicKeyHex:  walletPubHex,
		WalletCryptoSpec:    pq.CryptoStandard,
		EmailVerified:       false,
		PhoneVerified:       false,
		VerifyCode:          code,
		VerifyCodeExpiresAt: now.Add(VerifyCodeTTL),
		KYCStatus:           "unverified",
		CreatedAt:           now,
		UpdatedAt:           now,
	}

	token, exp, err := s.createSessionLocked(u.ID)
	if err != nil {
		return nil, err
	}

	s.users[u.ID] = u
	s.emailIndex[email] = u.ID
	s.phoneIndex[phone] = u.ID
	s.walletIndex[u.WalletAddress] = u.ID

	if err := s.saveLocked(); err != nil {
		return nil, fmt.Errorf("persist user: %w", err)
	}

	smtpSent, smtpErr := sendVerificationEmailSMTP(u.Email, u.FullName, code)
	res := &RegisterResult{
		Token:          token,
		ExpiresAt:      exp,
		User:           u.Public(),
		SMTPConfigured: smtpSent,
		Wallet: WalletBundle{
			Address:      walletAddr,
			PublicKeyHex: walletPubHex,
			CryptoSpec:   pq.CryptoStandard,
			NonCustodial: true,
		},
	}
	if smtpSent {
		res.VerificationNote = "A 6-digit verification code was sent to " + u.Email
	} else {
		res.DevVerificationCode = code
		if smtpErr != nil {
			res.VerificationNote = "Instant verification code (SMTP delivery fallback): " + code
		} else {
			res.VerificationNote = "Instant verification code (testnet mode, SMTP not configured): " + code
		}
	}
	return res, nil
}

func (s *Store) findUserByIdentifierLocked(identifier string) *User {
	idTrim := strings.TrimSpace(identifier)
	if idTrim == "" {
		return nil
	}
	if uid, ok := s.emailIndex[NormalizeEmail(idTrim)]; ok {
		return s.users[uid]
	}
	if uid, ok := s.phoneIndex[NormalizePhone(idTrim)]; ok {
		return s.users[uid]
	}
	return nil
}

func (s *Store) pruneAttemptsLocked(key string, now time.Time) []time.Time {
	cutoff := now.Add(-LoginWindow)
	prev := s.failedLogins[key]
	kept := prev[:0]
	for _, ts := range prev {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	if len(kept) == 0 {
		delete(s.failedLogins, key)
		return nil
	}
	s.failedLogins[key] = kept
	return kept
}

func (s *Store) Login(identifier, password string) (*LoginResult, error) {
	identifier = strings.TrimSpace(identifier)
	if identifier == "" || password == "" {
		return nil, ErrInvalidCreds
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	now := time.Now().UTC()
	u := s.findUserByIdentifierLocked(identifier)
	rateKey := NormalizeEmail(identifier)
	if u != nil {
		rateKey = u.ID
	}

	attempts := s.pruneAttemptsLocked(rateKey, now)
	if len(attempts) >= MaxLoginAttempts {
		oldest := attempts[0]
		waitMins := int(time.Until(oldest.Add(LoginWindow)).Minutes()) + 1
		if waitMins < 1 {
			waitMins = 1
		}
		return nil, fmt.Errorf("%w (try again in ~%d min)", ErrRateLimited, waitMins)
	}

	if u == nil {
		s.failedLogins[rateKey] = append(attempts, now)
		return nil, ErrAccountNotFound
	}
	if !verifyPassword(password, u.PasswordSaltHex, u.PasswordHashHex) {
		s.failedLogins[rateKey] = append(attempts, now)
		return nil, ErrInvalidCreds
	}

	delete(s.failedLogins, rateKey)

	token, exp, err := s.createSessionLocked(u.ID)
	if err != nil {
		return nil, err
	}
	if err := s.saveLocked(); err != nil {
		return nil, err
	}

	return &LoginResult{
		Token:     token,
		ExpiresAt: exp,
		User:      u.Public(),
		Wallet: WalletBundle{
			Address:      u.WalletAddress,
			PublicKeyHex: u.WalletPublicKeyHex,
			CryptoSpec:   u.WalletCryptoSpec,
			NonCustodial: true,
		},
	}, nil
}

func (s *Store) Authenticate(token string) (*User, string, error) {
	sid, ok := s.verifySessionToken(token)
	if !ok {
		return nil, "", ErrUnauthorized
	}

	s.mu.RLock()
	defer s.mu.RUnlock()

	sess, exists := s.sessions[sid]
	if !exists || time.Now().UTC().After(sess.ExpiresAt) {
		return nil, "", ErrUnauthorized
	}
	u, exists := s.users[sess.UserID]
	if !exists {
		return nil, "", ErrUnauthorized
	}
	copyUser := *u
	return &copyUser, sid, nil
}

func (s *Store) Logout(token string) error {
	sid, ok := s.verifySessionToken(token)
	if !ok {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.sessions, sid)
	return s.saveLocked()
}

func (s *Store) VerifyCode(userID, identifier, code string) (*PublicUser, error) {
	code = strings.TrimSpace(code)
	if len(code) != 6 {
		return nil, ErrInvalidCode
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	var u *User
	if userID != "" {
		u = s.users[userID]
	} else if identifier != "" {
		u = s.findUserByIdentifierLocked(identifier)
	}
	if u == nil {
		return nil, ErrUserNotFound
	}
	if u.EmailVerified && u.PhoneVerified {
		pub := u.Public()
		return &pub, nil
	}
	if u.VerifyCode == "" || subtle.ConstantTimeCompare([]byte(u.VerifyCode), []byte(code)) != 1 {
		return nil, ErrInvalidCode
	}
	if time.Now().UTC().After(u.VerifyCodeExpiresAt) {
		return nil, ErrCodeExpired
	}

	u.EmailVerified = true
	u.PhoneVerified = true
	u.VerifyCode = ""
	u.VerifyCodeExpiresAt = time.Time{}
	u.UpdatedAt = time.Now().UTC()

	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	pub := u.Public()
	return &pub, nil
}

func (s *Store) ResendCode(userID, identifier string) (smtpSent bool, devCode string, note string, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	var u *User
	if userID != "" {
		u = s.users[userID]
	} else if identifier != "" {
		u = s.findUserByIdentifierLocked(identifier)
	}
	if u == nil {
		return false, "", "", ErrUserNotFound
	}

	code, err := generateSixDigitCode()
	if err != nil {
		return false, "", "", err
	}
	now := time.Now().UTC()
	u.VerifyCode = code
	u.VerifyCodeExpiresAt = now.Add(VerifyCodeTTL)
	u.UpdatedAt = now

	if err := s.saveLocked(); err != nil {
		return false, "", "", err
	}

	sent, smtpErr := sendVerificationEmailSMTP(u.Email, u.FullName, code)
	if sent {
		return true, "", "A new 6-digit verification code was sent to " + u.Email, nil
	}
	if smtpErr != nil {
		return false, code, "Instant verification code (SMTP fallback): " + code, nil
	}
	return false, code, "Instant verification code (testnet mode, SMTP not configured): " + code, nil
}

func (s *Store) UpdateProfile(userID string, in ProfileUpdateInput) (*PublicUser, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	u, exists := s.users[userID]
	if !exists {
		return nil, ErrUserNotFound
	}

	if fn := strings.TrimSpace(in.FullName); fn != "" {
		if len(fn) < 2 {
			return nil, errors.New("full name must be at least 2 characters")
		}
		u.FullName = fn
	}
	if ph := strings.TrimSpace(in.Phone); ph != "" {
		norm := NormalizePhone(ph)
		if !isValidPhone(norm) {
			return nil, errors.New("invalid phone number")
		}
		if norm != u.Phone {
			if otherID, taken := s.phoneIndex[norm]; taken && otherID != u.ID {
				return nil, ErrPhoneExists
			}
			delete(s.phoneIndex, u.Phone)
			u.Phone = norm
			s.phoneIndex[norm] = u.ID
		}
	}
	if c := strings.TrimSpace(in.Country); c != "" {
		u.Country = c
	}
	if dob := strings.TrimSpace(in.DateOfBirth); dob != "" {
		u.DateOfBirth = dob
	}
	u.UpdatedAt = time.Now().UTC()

	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	pub := u.Public()
	return &pub, nil
}

func (s *Store) ChangePassword(userID, currentPassword, newPassword string) error {
	if len(newPassword) < 8 {
		return errors.New("new password must be at least 8 characters")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	u, exists := s.users[userID]
	if !exists {
		return ErrUserNotFound
	}
	if !verifyPassword(currentPassword, u.PasswordSaltHex, u.PasswordHashHex) {
		return errors.New("current password is incorrect")
	}

	pwSalt, pwHash, err := hashPassword(newPassword)
	if err != nil {
		return err
	}

	u.PasswordSaltHex = pwSalt
	u.PasswordHashHex = pwHash
	u.WalletSaltHex = ""
	u.WalletPrivNonceHex = ""
	u.WalletPrivEncHex = ""
	u.UpdatedAt = time.Now().UTC()

	return s.saveLocked()
}

func (s *Store) DeleteAccount(userID, password string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	u, exists := s.users[userID]
	if !exists {
		return ErrUserNotFound
	}
	if !verifyPassword(password, u.PasswordSaltHex, u.PasswordHashHex) {
		return errors.New("password is incorrect")
	}

	delete(s.emailIndex, strings.ToLower(strings.TrimSpace(u.Email)))
	if u.Phone != "" {
		delete(s.phoneIndex, NormalizePhone(u.Phone))
	}
	if u.WalletAddress != "" {
		delete(s.walletIndex, strings.ToLower(strings.TrimSpace(u.WalletAddress)))
	}
	delete(s.kycs, userID)
	for sid, sess := range s.sessions {
		if sess != nil && sess.UserID == userID {
			delete(s.sessions, sid)
		}
	}
	delete(s.users, userID)
	return s.saveLocked()
}

func (s *Store) ExportWalletKey(userID, password string) (map[string]any, error) {
	return nil, ErrNonCustodial
}

func isValidIDType(t string) bool {
	switch t {
	case "CNIC", "Passport", "National ID", "Driver's License":
		return true
	default:
		return false
	}
}

func validateBase64Image(label, raw string) error {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return fmt.Errorf("%s image is required", label)
	}
	payload := raw
	if strings.HasPrefix(raw, "data:") {
		comma := strings.IndexByte(raw, ',')
		if comma < 0 {
			return fmt.Errorf("%s has invalid data URI", label)
		}
		header := strings.ToLower(raw[:comma])
		if !strings.Contains(header, "image/jpeg") && !strings.Contains(header, "image/jpg") && !strings.Contains(header, "image/png") {
			return fmt.Errorf("%s must be a JPEG or PNG image", label)
		}
		payload = raw[comma+1:]
	}
	decoded, err := base64.StdEncoding.DecodeString(payload)
	if err != nil {
		decoded, err = base64.RawStdEncoding.DecodeString(payload)
		if err != nil {
			return fmt.Errorf("%s is not valid base64", label)
		}
	}
	if len(decoded) == 0 {
		return fmt.Errorf("%s image is empty", label)
	}
	if len(decoded) > MaxKYCImageBytes {
		return fmt.Errorf("%s exceeds 3MB limit", label)
	}
	return nil
}

func maskIDNumber(id string) string {
	id = strings.TrimSpace(id)
	if len(id) <= 4 {
		return strings.Repeat("*", len(id))
	}
	return strings.Repeat("*", len(id)-4) + id[len(id)-4:]
}

func (s *Store) SubmitKYC(userID string, in KYCSubmitInput) (*KYCStatusView, error) {
	legalName := strings.TrimSpace(in.LegalName)
	country := strings.TrimSpace(in.Country)
	idType := strings.TrimSpace(in.IDType)
	idNumber := strings.TrimSpace(in.IDNumber)

	if len(legalName) < 2 {
		return nil, errors.New("legal name is required")
	}
	if len(country) < 2 {
		return nil, errors.New("country is required")
	}
	if !isValidIDType(idType) {
		return nil, errors.New("idType must be one of: CNIC, Passport, National ID, Driver's License")
	}
	if len(idNumber) < 4 {
		return nil, errors.New("valid ID number is required")
	}
	if err := validateBase64Image("idFrontImage", in.IDFrontImage); err != nil {
		return nil, err
	}
	if err := validateBase64Image("selfieImage", in.SelfieImage); err != nil {
		return nil, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	u, exists := s.users[userID]
	if !exists {
		return nil, ErrUserNotFound
	}

	now := time.Now().UTC()
	rec := &KYCRecord{
		UserID:        u.ID,
		UserEmail:     u.Email,
		UserPhone:     u.Phone,
		WalletAddress: u.WalletAddress,
		LegalName:     legalName,
		Country:       country,
		IDType:        idType,
		IDNumber:      s.encryptKYCField(idNumber),
		IDFrontImage:  s.encryptKYCField(strings.TrimSpace(in.IDFrontImage)),
		SelfieImage:   s.encryptKYCField(strings.TrimSpace(in.SelfieImage)),
		Status:        "pending",
		SubmittedAt:   now,
	}
	s.kycs[u.ID] = rec
	u.KYCStatus = "pending"
	u.UpdatedAt = now

	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	view := s.toKYCStatusView(rec)
	return &view, nil
}

const kycEncPrefix = "enc:v1:"

func (s *Store) encryptKYCField(plain string) string {
	if plain == "" || strings.HasPrefix(plain, kycEncPrefix) {
		return plain
	}
	block, err := aes.NewCipher(s.serverSecret)
	if err != nil {
		return plain
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return plain
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return plain
	}
	ct := gcm.Seal(nil, nonce, []byte(plain), nil)
	return kycEncPrefix + hex.EncodeToString(nonce) + ":" + hex.EncodeToString(ct)
}

func (s *Store) decryptKYCField(val string) string {
	if !strings.HasPrefix(val, kycEncPrefix) {
		return val
	}
	rest := strings.TrimPrefix(val, kycEncPrefix)
	parts := strings.SplitN(rest, ":", 2)
	if len(parts) != 2 {
		return ""
	}
	nonce, err1 := hex.DecodeString(parts[0])
	ct, err2 := hex.DecodeString(parts[1])
	if err1 != nil || err2 != nil {
		return ""
	}
	block, err := aes.NewCipher(s.serverSecret)
	if err != nil {
		return ""
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return ""
	}
	pt, err := gcm.Open(nil, nonce, ct, nil)
	if err != nil {
		return ""
	}
	return string(pt)
}

func (s *Store) toKYCStatusView(rec *KYCRecord) KYCStatusView {
	if rec == nil {
		return KYCStatusView{Status: "unverified"}
	}
	return KYCStatusView{
		Status:          rec.Status,
		LegalName:       rec.LegalName,
		Country:         rec.Country,
		IDType:          rec.IDType,
		IDNumberMasked:  maskIDNumber(s.decryptKYCField(rec.IDNumber)),
		SubmittedAt:     rec.SubmittedAt,
		ReviewedAt:      rec.ReviewedAt,
		RejectionReason: rec.RejectionReason,
		HasIDFront:      rec.IDFrontImage != "",
		HasSelfie:       rec.SelfieImage != "",
	}
}

func (s *Store) GetKYCStatus(userID string) (*KYCStatusView, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	if _, exists := s.users[userID]; !exists {
		return nil, ErrUserNotFound
	}
	view := s.toKYCStatusView(s.kycs[userID])
	return &view, nil
}

func (s *Store) ListKYCsAdmin(statusFilter string) []*KYCRecord {
	s.mu.RLock()
	defer s.mu.RUnlock()

	filter := strings.ToLower(strings.TrimSpace(statusFilter))
	out := make([]*KYCRecord, 0, len(s.kycs))
	for _, rec := range s.kycs {
		if filter != "" && rec.Status != filter {
			continue
		}
		cp := *rec
		cp.IDNumber = s.decryptKYCField(rec.IDNumber)
		cp.IDFrontImage = s.decryptKYCField(rec.IDFrontImage)
		cp.SelfieImage = s.decryptKYCField(rec.SelfieImage)
		out = append(out, &cp)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].SubmittedAt.After(out[j].SubmittedAt)
	})
	return out
}

func (s *Store) ReviewKYCAdmin(userID, action, reason string) (*KYCRecord, error) {
	action = strings.ToLower(strings.TrimSpace(action))
	if action != "approve" && action != "reject" {
		return nil, errors.New("action must be 'approve' or 'reject'")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	rec, exists := s.kycs[userID]
	if !exists {
		return nil, ErrKYCNotFound
	}
	u, uExists := s.users[userID]

	now := time.Now().UTC()
	if action == "approve" {
		rec.Status = "verified"
		rec.RejectionReason = ""
	} else {
		rec.Status = "rejected"
		rec.RejectionReason = strings.TrimSpace(reason)
		if rec.RejectionReason == "" {
			rec.RejectionReason = "Document verification failed; please resubmit clear photos."
		}
	}
	rec.ReviewedAt = now
	if uExists {
		u.KYCStatus = rec.Status
		u.UpdatedAt = now
	}

	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	cp := *rec
	return &cp, nil
}

func (s *Store) ResetPassword(identifier, newPassword, pubKeyHex string, ts int64, nonce, sigHex string) (*LoginResult, error) {
	identifier = strings.TrimSpace(identifier)
	if identifier == "" {
		return nil, errors.New("email or phone is required")
	}
	if len(newPassword) < 8 {
		return nil, errors.New("new password must be at least 8 characters")
	}
	derivedAddr, _, err := pq.DeriveAddressFromPubHex(pubKeyHex)
	if err != nil {
		return nil, errors.New("valid ML-DSA-65 public key is required to reset password")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	u := s.findUserByIdentifierLocked(identifier)
	if u == nil {
		return nil, ErrAccountNotFound
	}
	if u.WalletAddress != derivedAddr {
		return nil, errors.New("wallet public key does not match the bound wallet for this account")
	}

	proofMsg := fmt.Sprintf("reset-password|%s|%s|%d|%s", strings.ToLower(identifier), derivedAddr, ts, strings.TrimSpace(nonce))
	_, walletPubHex, err := s.verifyWalletActionProofLocked(pubKeyHex, proofMsg, ts, nonce, sigHex)
	if err != nil {
		return nil, err
	}

	pwSalt, pwHash, err := hashPassword(newPassword)
	if err != nil {
		return nil, err
	}
	u.PasswordSaltHex = pwSalt
	u.PasswordHashHex = pwHash
	u.WalletPublicKeyHex = walletPubHex
	u.WalletSaltHex = ""
	u.WalletPrivNonceHex = ""
	u.WalletPrivEncHex = ""
	u.UpdatedAt = time.Now().UTC()
	delete(s.failedLogins, u.ID)

	token, exp, err := s.createSessionLocked(u.ID)
	if err != nil {
		return nil, err
	}
	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	return &LoginResult{
		Token:     token,
		ExpiresAt: exp,
		User:      u.Public(),
		Wallet: WalletBundle{
			Address:      u.WalletAddress,
			PublicKeyHex: u.WalletPublicKeyHex,
			CryptoSpec:   u.WalletCryptoSpec,
			NonCustodial: true,
		},
	}, nil
}
