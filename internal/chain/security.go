package chain

import (
	"fmt"
	"strings"
	"time"

	pq "qchain/internal/crypto"
)

// KnownPhishingAddresses holds reported scam/phishing addresses blocked by default.
var KnownPhishingAddresses = map[string]string{
	"qcn1000000000000000000000000000000000000dead": "Known burn/blackhole address",
	"qcn1deadbeefdeadbeefdeadbeefdeadbeefdeadbeef": "Reported phishing/scam address",
	"qcn1111111111111111111111111111111111111111": "Known invalid sink address",
}

type TxRiskReport struct {
	From          string   `json:"from"`
	To            string   `json:"to"`
	AmountQTM     float64  `json:"amountQtm"`
	RiskLevel     string   `json:"riskLevel"` // low | medium | high | blocked
	Score         int      `json:"score"`     // 0..100
	Blocked       bool     `json:"blocked"`
	Reasons       []string `json:"reasons"`
	LookalikeOf   string   `json:"lookalikeOf,omitempty"`
}

// isLookalikeAddress detects address poisoning / typosquatting:
// same first 4 hex chars and last 4 hex chars after "qcn1", but different address.
func isLookalikeAddress(a, b string) bool {
	a = strings.ToLower(strings.TrimSpace(a))
	b = strings.ToLower(strings.TrimSpace(b))
	if a == b || !pq.IsValidAddress(a) || !pq.IsValidAddress(b) {
		return false
	}
	ha := a[len(pq.AddressPrefix):]
	hb := b[len(pq.AddressPrefix):]
	return ha[:4] == hb[:4] && ha[len(ha)-4:] == hb[len(hb)-4:]
}

// AssessTransactionRisk evaluates an outgoing QTM transaction for phishing,
// address poisoning, balance-drain anomalies, and rapid automated bot bursts.
func (n *Node) AssessTransactionRisk(from, to string, amountQTM float64) *TxRiskReport {
	from = strings.ToLower(strings.TrimSpace(from))
	to = strings.ToLower(strings.TrimSpace(to))
	rep := &TxRiskReport{
		From:      from,
		To:        to,
		AmountQTM: amountQTM,
		RiskLevel: "low",
		Score:     0,
		Reasons:   make([]string, 0),
	}

	if !pq.IsValidAddress(to) {
		rep.Score = 100
		rep.RiskLevel = "blocked"
		rep.Blocked = true
		rep.Reasons = append(rep.Reasons, "Invalid destination address format")
		return rep
	}

	if reason, bad := KnownPhishingAddresses[to]; bad {
		rep.Score = 100
		rep.RiskLevel = "blocked"
		rep.Blocked = true
		rep.Reasons = append(rep.Reasons, "Blocked destination: "+reason)
		return rep
	}

	if from != "" && from == to {
		rep.Score += 25
		rep.Reasons = append(rep.Reasons, "Self-transfer detected (sender and recipient are identical)")
	}

	n.mu.RLock()
	acct := n.accounts[from]
	txs := n.accountTxs[from]
	n.mu.RUnlock()

	// Check high-value drain (>80% of available balance in a single transaction)
	if acct != nil && acct.Balance > 0 {
		balQTM := FormatQCN(acct.Balance)
		if amountQTM > 0 && amountQTM >= balQTM*0.80 {
			rep.Score += 35
			rep.Reasons = append(rep.Reasons, fmt.Sprintf("High-value transfer: %.2f QTM is >=80%% of your %.2f QTM balance", amountQTM, balQTM))
		}
	}

	// Check recent outgoing velocity (bot/automated drain burst: >=3 outgoing txs in 60s)
	// and check for address-poisoning lookalikes against recent recipients
	cutoffMs := n.now().Add(-60 * time.Second).UnixMilli()
	recentOut := 0
	seenRecipients := make(map[string]struct{})
	for _, t := range txs {
		if strings.ToLower(t.From) == from {
			if t.Timestamp >= cutoffMs {
				recentOut++
			}
			rcpt := strings.ToLower(t.To)
			if _, ok := seenRecipients[rcpt]; !ok {
				seenRecipients[rcpt] = struct{}{}
				if isLookalikeAddress(to, rcpt) {
					rep.Score += 60
					rep.LookalikeOf = rcpt
					rep.Reasons = append(rep.Reasons, fmt.Sprintf("Possible address-poisoning / phishing lookalike of recent recipient %s", rcpt))
				}
			}
		}
	}
	if recentOut >= 3 {
		rep.Score += 35
		rep.Reasons = append(rep.Reasons, fmt.Sprintf("Rapid outgoing burst: %d transfers in the last 60 seconds", recentOut))
	}

	if rep.Score >= 80 {
		rep.RiskLevel = "high"
	} else if rep.Score >= 35 {
		rep.RiskLevel = "medium"
	}
	return rep
}
