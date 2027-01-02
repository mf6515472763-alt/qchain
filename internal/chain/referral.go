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

func ReferralCodeForAddress(addr string) string {
	h := sha3.Sum256([]byte("qchain-ref-v1:" + strings.ToLower(strings.TrimSpace(addr))))
	return "QTM-" + strings.ToUpper(hex.EncodeToString(h[:3]))
}

func legacyReferralCodeForAddress(addr string) string {
	h := sha3.Sum256([]byte("qchain-ref-v1:" + strings.ToLower(strings.TrimSpace(addr))))
	return "QCN-" + strings.ToUpper(hex.EncodeToString(h[:3]))
}

func (n *Node) ensureReferralCodeLocked(addr string) string {
	code := ReferralCodeForAddress(addr)
	if _, ok := n.refCodeToAddr[code]; !ok {
		n.refCodeToAddr[code] = addr
	}
	legacy := legacyReferralCodeForAddress(addr)
	if _, ok := n.refCodeToAddr[legacy]; !ok {
		n.refCodeToAddr[legacy] = addr
	}
	return code
}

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
		InviterBonusQTM: FormatQCN(ReferralInviterBonus),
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
	needed := ReferralWelcomeBonus + ReferralInviterBonus + 2*DefaultTxFee
	if poolAcct == nil || poolAcct.Balance < needed {
		n.mu.Unlock()
		return nil, nil, nil, errors.New("QTM 10B rewards pool exhausted")
	}

	nonce := poolAcct.Nonce
	for _, ptx := range n.mempool {
		if ptx.From == n.miningPoolKey.Address {
			nonce++
		}
	}
	n.mu.Unlock()

	memoInvitee := fmt.Sprintf("QTM Referral Welcome Bonus (%s)", code)
	tx, err := CreateAndSignTx(n.miningPoolKey, addr, ReferralWelcomeBonus, DefaultTxFee, nonce, memoInvitee)
	if err != nil {
		return nil, nil, nil, err
	}
	tx.Type = "referral_bonus"

	memoInviter := fmt.Sprintf("QTM Referrer Invite Bonus (%s)", ReferralCodeForAddress(addr))
	txInviter, err := CreateAndSignTx(n.miningPoolKey, referrer, ReferralInviterBonus, DefaultTxFee, nonce+1, memoInviter)
	if err != nil {
		return nil, nil, nil, err
	}
	txInviter.Type = "referral_bonus"

	if err := n.SubmitTx(tx); err != nil {
		return nil, nil, nil, err
	}
	if err := n.SubmitTx(txInviter); err != nil {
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
		BonusQCN: FormatQCN(ReferralInviterBonus),
	})
	n.mu.Unlock()

	stats, err := n.GetReferralStats(addr)
	if err != nil {
		return tx.Summary(), blk, nil, err
	}
	n.broadcast(Event{Type: "referral", Data: stats})
	return tx.Summary(), blk, stats, nil
}
