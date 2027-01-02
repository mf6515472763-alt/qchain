package chain

import (
	"testing"
	"time"

	pq "qchain/internal/crypto"
)

func TestQTMHalvingAndSupplyCap(t *testing.T) {
	node := NewNode()
	defer node.Stop()

	// Start at QTM Mining Genesis (2027-01-01 00:00 UTC)
	baseTime := time.Unix(MiningGenesisUnix, 0).UTC()
	cur := baseTime
	node.nowFunc = func() time.Time { return cur }

	alice, _ := pq.GenerateKeyPair()

	// Era 1 (Day 0): base 10 QTM
	st1, err := node.GetMiningStatus(alice.Address)
	if err != nil || st1.HalvingEra != 1 || st1.BaseRewardQCN != 10.0 || st1.NextHalvingRateQTM != 5.0 {
		t.Fatalf("Era 1 mismatch: %+v err=%v", st1, err)
	}
	tx1, _, _, err := node.ClaimDailyMining(alice.Address)
	if err != nil || tx1.AmountQCN != 10.0 {
		t.Fatalf("Era 1 claim mismatch: tx=%+v err=%v", tx1, err)
	}

	// Advance 90 days -> Era 2: base 5.0 QTM (streak resets after >48h)
	cur = baseTime.Add(90 * 24 * time.Hour)
	st2, err := node.GetMiningStatus(alice.Address)
	if err != nil || st2.HalvingEra != 2 || st2.BaseRewardQCN != 5.0 || st2.NextHalvingRateQTM != 2.5 {
		t.Fatalf("Era 2 mismatch: %+v err=%v", st2, err)
	}
	tx2, _, _, err := node.ClaimDailyMining(alice.Address)
	if err != nil || tx2.AmountQCN != 5.0 {
		t.Fatalf("Era 2 claim mismatch: tx=%+v err=%v", tx2, err)
	}

	// Advance 180 days -> Era 3: base 2.5 QTM
	cur = baseTime.Add(180 * 24 * time.Hour)
	st3, err := node.GetMiningStatus(alice.Address)
	if err != nil || st3.HalvingEra != 3 || st3.BaseRewardQCN != 2.5 {
		t.Fatalf("Era 3 mismatch: %+v err=%v", st3, err)
	}

	// Enforce 1B supply cap: simulate near-empty mining pool (only 1 QTM + fee left)
	node.mu.Lock()
	node.accounts[node.miningPoolKey.Address].Balance = 300_000 + DefaultTxFee // 0.3 QTM left (< Era 5 0.625 QTM)
	node.mu.Unlock()

	txCap, _, _, err := node.ClaimDailyMining(alice.Address)
	if err != nil {
		t.Fatalf("capped claim failed: %v", err)
	}
	if txCap.Amount != 300_000 {
		t.Fatalf("expected capped claim of 0.3 QTM, got %f", txCap.AmountQCN)
	}

	// Pool is now empty -> next claim must fail cleanly
	cur = cur.Add(25 * time.Hour)
	if _, _, _, err := node.ClaimDailyMining(alice.Address); err == nil {
		t.Fatal("expected error when 1B supply mining pool is exhausted")
	}
}

func TestQTMShopDeductionBoostExpiryAndLeaderboard(t *testing.T) {
	node := NewNode()
	defer node.Stop()

	baseTime := time.Unix(MiningGenesisUnix, 0).UTC()
	cur := baseTime
	node.nowFunc = func() time.Time { return cur }

	alice, _ := pq.GenerateKeyPair()
	bob, _ := pq.GenerateKeyPair()

	// Fund Alice via faucet (1000 QTM)
	if _, _, err := node.FaucetClaim(alice.Address); err != nil {
		t.Fatalf("faucet failed: %v", err)
	}

	// Alice buys Quantum Turbo +50% (15 QTM, 24h)
	purch, _, _, inv, err := node.PurchaseShopItem(alice.PrivHex, "turbo-24h")
	if err != nil {
		t.Fatalf("PurchaseShopItem failed: %v", err)
	}
	if !purch.Active || inv.ActiveBoostPct != 50 || inv.ActiveMultiplier != 1.5 {
		t.Fatalf("unexpected shop inventory: %+v", inv)
	}
	// Verify balance deducted exactly once (1000 - 15 - 0.001 fee)
	acct, _ := node.GetAccount(alice.Address)
	expectedBal := FaucetAmount - 15*MicroQCN - DefaultTxFee
	if acct.Balance != expectedBal {
		t.Fatalf("balance deduction mismatch: got %d want %d", acct.Balance, expectedBal)
	}

	// Alice mines with +50% boost -> 10 * 1.5 = 15 QTM
	txMine, _, _, err := node.ClaimDailyMining(alice.Address)
	if err != nil || txMine.Amount != 15*MicroQCN {
		t.Fatalf("expected 15 QTM mined with +50%% shop boost, got %+v err=%v", txMine, err)
	}

	// Advance 25 hours -> Turbo boost expired -> back to 1.0x * 1.1x streak = 11 QTM
	cur = cur.Add(25 * time.Hour)
	invAfter, _ := node.GetShopInventory(alice.Address)
	if invAfter.ActiveBoostPct != 0 || len(invAfter.ActivePurchases) != 0 {
		t.Fatalf("expected boost to expire after 24h, got %+v", invAfter)
	}
	txMine2, _, _, err := node.ClaimDailyMining(alice.Address)
	if err != nil || txMine2.Amount != 11*MicroQCN {
		t.Fatalf("expected 11 QTM after boost expiry, got %+v err=%v", txMine2, err)
	}

	// Pioneer badge cannot be bought twice
	if _, _, _, _, err := node.PurchaseShopItem(alice.PrivHex, "pioneer-badge"); err != nil {
		t.Fatalf("pioneer badge purchase failed: %v", err)
	}
	if _, _, _, _, err := node.PurchaseShopItem(alice.PrivHex, "pioneer-badge"); err == nil {
		t.Fatal("expected duplicate pioneer badge purchase to fail")
	}

	// Bob mines 10 QTM; check leaderboard ranks Alice #1, Bob #2, and returns user's own rank
	if _, _, _, err := node.ClaimDailyMining(bob.Address); err != nil {
		t.Fatalf("bob mine failed: %v", err)
	}
	lbBob := node.GetMiningLeaderboard(10, bob.Address)
	if lbBob.TotalMiners != 2 || lbBob.YourRank != 2 || lbBob.Miners[0].Address != alice.Address || !lbBob.Miners[0].PioneerBadge {
		t.Fatalf("leaderboard mismatch: %+v", lbBob)
	}
}

func TestQTMReferralBothSidesAndLegacyCode(t *testing.T) {
	node := NewNode()
	defer node.Stop()

	alice, _ := pq.GenerateKeyPair()
	bob, _ := pq.GenerateKeyPair()

	code, err := node.GetReferralCode(alice.Address)
	if err != nil || code[:4] != "QTM-" {
		t.Fatalf("expected QTM- code, got %q err=%v", code, err)
	}
	// Self-referral rejected
	if _, _, _, err := node.ApplyReferralCode(alice.Address, code); err == nil {
		t.Fatal("expected self-referral to fail")
	}
	// Bob applies legacy QCN- version of Alice's code -> both get bonuses
	legacyCode := "QCN-" + code[4:]
	if _, _, _, err := node.ApplyReferralCode(bob.Address, legacyCode); err != nil {
		t.Fatalf("legacy referral code failed: %v", err)
	}
	bobAcct, _ := node.GetAccount(bob.Address)
	if bobAcct.Balance != ReferralWelcomeBonus {
		t.Fatalf("bob welcome bonus mismatch: %d", bobAcct.Balance)
	}
	aliceAcct, _ := node.GetAccount(alice.Address)
	if aliceAcct.Balance != ReferralInviterBonus {
		t.Fatalf("alice inviter bonus mismatch: %d", aliceAcct.Balance)
	}
	// Duplicate claim rejected
	if _, _, _, err := node.ApplyReferralCode(bob.Address, code); err == nil {
		t.Fatal("expected duplicate referral claim to fail")
	}
}
