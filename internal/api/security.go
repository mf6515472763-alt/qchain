package api

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"runtime"
	"strings"
	"sync"
	"time"

	pq "qchain/internal/crypto"
)

type rateBucket struct {
	timestamps []time.Time
}

type SecurityGuard struct {
	mu          sync.Mutex
	ipHits      map[string]*rateBucket
	sybilClaims map[string]map[string]time.Time // ip -> addr -> lastClaimTime
	seenNonces  map[string]time.Time            // replay protection for signed actions
	blockedReqs uint64
	sybilBlocks uint64
	phishChecks uint64
	phishBlocks uint64
}

func NewSecurityGuard() *SecurityGuard {
	return &SecurityGuard{
		ipHits:      make(map[string]*rateBucket),
		sybilClaims: make(map[string]map[string]time.Time),
		seenNonces:  make(map[string]time.Time),
	}
}

func clientIP(r *http.Request) string {
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		parts := strings.Split(xff, ",")
		if len(parts) > 0 && strings.TrimSpace(parts[0]) != "" {
			return strings.TrimSpace(parts[0])
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	if r.RemoteAddr != "" {
		return r.RemoteAddr
	}
	return "unknown"
}

// AllowRequest enforces sliding-window per-IP rate limits to defend against DDoS floods and brute-force bots.
func (g *SecurityGuard) AllowRequest(ip, scope string, maxReqs int, window time.Duration) bool {
	now := time.Now()
	cutoff := now.Add(-window)
	key := scope + "|" + ip

	g.mu.Lock()
	defer g.mu.Unlock()

	b, ok := g.ipHits[key]
	if !ok {
		b = &rateBucket{timestamps: make([]time.Time, 0, maxReqs)}
		g.ipHits[key] = b
	}
	// prune old
	kept := b.timestamps[:0]
	for _, ts := range b.timestamps {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	if len(kept) >= maxReqs {
		b.timestamps = kept
		g.blockedReqs++
		return false
	}
	b.timestamps = append(kept, now)
	return true
}

// AllowSybilAction limits how many distinct wallet addresses can mine or claim referrals from the same IP in 1 hour.
func (g *SecurityGuard) AllowSybilAction(ip, addr string, maxWalletsPerHour int) bool {
	if addr == "" {
		return true
	}
	now := time.Now()
	cutoff := now.Add(-1 * time.Hour)

	g.mu.Lock()
	defer g.mu.Unlock()

	m, ok := g.sybilClaims[ip]
	if !ok {
		m = make(map[string]time.Time)
		g.sybilClaims[ip] = m
	}
	for a, ts := range m {
		if ts.Before(cutoff) {
			delete(m, a)
		}
	}
	if _, exists := m[addr]; exists {
		m[addr] = now
		return true
	}
	if len(m) >= maxWalletsPerHour {
		g.sybilBlocks++
		return false
	}
	m[addr] = now
	return true
}

// VerifySignedAction verifies an ML-DSA-65 ActionContext signature, timestamp freshness (±5m), and nonce uniqueness.
func (g *SecurityGuard) VerifySignedAction(pubKeyHex, sigHex, expectedAddr, actionMsg string, ts int64, nonce string) (string, error) {
	addr, pubBytes, err := pq.DeriveAddressFromPubHex(pubKeyHex)
	if err != nil {
		return "", errors.New("valid device ML-DSA-65 publicKeyHex is required")
	}
	if expectedAddr != "" && addr != expectedAddr {
		return "", errors.New("signed action public key does not match address")
	}
	nonce = strings.TrimSpace(nonce)
	if nonce == "" {
		return "", errors.New("actionNonce is required")
	}
	nowMs := time.Now().UnixMilli()
	diff := nowMs - ts
	if diff < 0 {
		diff = -diff
	}
	if ts <= 0 || diff > int64((5*time.Minute)/time.Millisecond) {
		return "", errors.New("signed action timestamp expired or out of window")
	}
	sigBytes, err := hex.DecodeString(strings.TrimPrefix(strings.TrimSpace(sigHex), "0x"))
	if err != nil || len(sigBytes) != pq.SignatureSize {
		return "", errors.New("invalid ML-DSA-65 action signature")
	}
	if !pq.VerifyAction(pubBytes, []byte(actionMsg), sigBytes) {
		return "", errors.New("ML-DSA-65 action signature verification failed")
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	cutoff := time.Now().Add(-10 * time.Minute)
	for k, t := range g.seenNonces {
		if t.Before(cutoff) {
			delete(g.seenNonces, k)
		}
	}
	key := addr + "|" + nonce
	if _, exists := g.seenNonces[key]; exists {
		return "", errors.New("actionNonce already used (replay blocked)")
	}
	g.seenNonces[key] = time.Now()
	return addr, nil
}

func (g *SecurityGuard) RecordPhishCheck(blocked bool) {
	g.mu.Lock()
	g.phishChecks++
	if blocked {
		g.phishBlocks++
	}
	g.mu.Unlock()
}

func (g *SecurityGuard) Stats() map[string]any {
	g.mu.Lock()
	defer g.mu.Unlock()
	return map[string]any{
		"cryptoStandard":      pq.CryptoStandard,
		"hashStandard":        pq.HashStandard,
		"publicKeyBytes":      pq.PublicKeySize,
		"signatureBytes":      pq.SignatureSize,
		"parallelVerifyCores": runtime.NumCPU(),
		"rateLimitBlocks":     g.blockedReqs,
		"sybilBlocks":         g.sybilBlocks,
		"phishingChecks":      g.phishChecks,
		"phishingBlocks":      g.phishBlocks,
		"protections": []map[string]any{
			{"id": "mldsa65", "name": "Post-Quantum ML-DSA-65 Signatures", "status": "active", "scope": "chain", "detail": "NIST FIPS 204 ML-DSA-65 + SHA3-256 with domain separation"},
			{"id": "replay", "name": "Replay & Double-Spend Protection", "status": "active", "scope": "chain", "detail": "Strict monotonic nonces, tx hash deduplication & mempool spend checks"},
			{"id": "ddos", "name": "DDoS & Request Flood Rate Limiter", "status": "active", "scope": "server", "detail": "Per-IP sliding-window rate limits with HTTP 429 protection"},
			{"id": "bruteforce", "name": "Brute-Force Login Lockout", "status": "active", "scope": "server", "detail": "Account lockout after repeated failed sign-in attempts"},
			{"id": "sybil", "name": "Anti-Bot & Sybil Mining Guard", "status": "active", "scope": "server", "detail": "Limits multi-wallet mining/referral farming per IP window"},
			{"id": "phishing", "name": "Phishing & Suspicious Tx Guard", "status": "active", "scope": "wallet+server", "detail": "Blocks known scam addresses, detects lookalikes & balance-drain anomalies"},
			{"id": "local_enc", "name": "Encrypted Local Keys & KYC Storage", "status": "active", "scope": "wallet+server", "detail": "AES-256-GCM encryption for local wallet keys and server KYC documents"},
		},
	}
}

func (s *Server) handleSecurityStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.sec.Stats())
}

func (s *Server) handleSecurityCheckTx(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		From      string  `json:"from"`
		To        string  `json:"to"`
		AmountQTM float64 `json:"amountQtm"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	rep := s.node.AssessTransactionRisk(req.From, req.To, req.AmountQTM)
	s.sec.RecordPhishCheck(rep.Blocked)
	writeJSON(w, http.StatusOK, rep)
}
