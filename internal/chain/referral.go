package chain

import (
	"crypto/sha3"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"strings"

	pq "qchain/internal/crypto"
)

// ReferralCodeForAddress generates a deterministic short referral code (e.g. QCN-A7F3B2) for any qcn1 address.
func ReferralCodeForAddress(addr string) string {
	h := sha3.Sum256([]byte("qchain-ref-v1:" + strings.ToLower(strings.TrimSpace(addr))))
	return "QCN-" + strings.ToUpper(hex.EncodeToString(h[:3]))
}

func (n *Node) ensureReferralCodeLocked(addr string) string {
	code := ReferralCodeForAddress(addr)
	if _, ok := n.refCodeToAddr[code]; !ok {
		n.refCodeToAddr[code] = addr
	}
	return code
}

// referralBoostUnlocked must be called with n.mu held (RLock or Lock).
func (n *Node) referralBoostUnlocked(addr string) (teamCount int, boostPct float64, boostMult float64) {
	friends := n.referrals[addr]
	teamCount = len(friends)
	boost := float64(teamCount) * ReferralBoostPerUser
	if boost > ReferralMaxBoost {
		boost = ReferralMaxBoost
	}
	boostPct = math.Round(boost * 100)
	boostMult = math.Round((1.0+boost)*100) / 100
	return teamCount, boostPct, boostMult
}

func (n *Node) GetReferralCode(addr string) (string, error) {
	if !pq.IsValidAddress(addr) {
		return "", errors.New("invalid qcn1 address")
	}
	n.mu.Lock()
	code := n.ensureReferralCodeLocked(addr)
	n.mu.Unlock()
	return code, nil
}

func (n *Node) GetReferralStats(addr string) (*ReferralStats, error) {
	if !pq.IsValidAddress(addr) {
		return nil, errors.New("invalid qcn1 address")
	}
	n.mu.Lock()
	code := n.ensureReferralCodeLocked(addr)
	refBy := n.referredBy[addr]
	var refByCode string
	if refBy != "" {
		refByCode = ReferralCodeForAddress(refBy)
	}
	teamCount, boostPct, boostMult := n.referralBoostUnlocked(addr)
	origFriends := n.referrals[addr]
	friends := make([]ReferralEntry, len(origFriends))
	copy(friends, origFriends)
	n.mu.Unlock()

	return &ReferralStats{
		Address:         addr,
		Code:            code,
		ReferredBy:      refBy,
		ReferredByCode:  refByCode,
		TeamCount:       teamCount,
		BoostPercent:    boostPct,
		BoostMultiplier: boostMult,
		MaxBoostPercent: math.Round(ReferralMaxBoost * 100),
		WelcomeBonusQCN: FormatQCN(ReferralWelcomeBonus),
		Friends:         friends,
	}, nil
}

func (n *Node) ApplyReferralCode(addr, rawCode string) (*Transaction, *Block, *ReferralStats, error) {
	if !pq.IsValidAddress(addr) {
		return nil, nil, nil, errors.New("invalid qcn1 address")
	}
	code := strings.ToUpper(strings.TrimSpace(rawCode))
	if code == "" {
		return nil, nil, nil, errors.New("referral code is required")
	}

	n.refMu.Lock()
	defer n.refMu.Unlock()

	n.mu.Lock()
	n.ensureReferralCodeLocked(addr)
	if existing := n.referredBy[addr]; existing != "" {
		n.mu.Unlock()
		return nil, nil, nil, errors.New("referral code already applied for this wallet")
	}
	referrer, ok := n.refCodeToAddr[code]
	if !ok {
		n.mu.Unlock()
		return nil, nil, nil, fmt.Errorf("referral code %s not found", code)
	}
	if referrer == addr {
		n.mu.Unlock()
		return nil, nil, nil, errors.New("cannot apply your own referral code")
	}

	poolAcct := n.accounts[n.miningPoolKey.Address]
	nonce := poolAcct.Nonce
	for _, ptx := range n.mempool {
		if ptx.From == n.miningPoolKey.Address {
			nonce++
		}
	}
	n.mu.Unlock()

	memo := fmt.Sprintf("Referral Welcome Bonus (%s)", code)
	tx, err := CreateAndSignTx(n.miningPoolKey, addr, ReferralWelcomeBonus, DefaultTxFee, nonce, memo)
	if err != nil {
		return nil, nil, nil, err
	}
	tx.Type = "referral_bonus"

	if err := n.SubmitTx(tx); err != nil {
		return nil, nil, nil, err
	}
	blk, err := n.ProduceBlockFromMempool()
	if err != nil {
		return nil, nil, nil, err
	}

	now := n.now().UnixMilli()
	n.mu.Lock()
	n.referredBy[addr] = referrer
	n.referrals[referrer] = append(n.referrals[referrer], ReferralEntry{
		Address:  addr,
		Code:     ReferralCodeForAddress(addr),
		JoinedAt: now,
		BonusQCN: FormatQCN(ReferralWelcomeBonus),
	})
	n.mu.Unlock()

	stats, err := n.GetReferralStats(addr)
	if err != nil {
		return tx.Summary(), blk, nil, err
	}
	n.broadcast(Event{Type: "referral", Data: stats})
	return tx.Summary(), blk, stats, nil
}
