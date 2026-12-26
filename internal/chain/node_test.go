package chain

import (
	"encoding/hex"
	"testing"
	"time"

	pq "qchain/internal/crypto"
)

func TestMLDSA65KeygenSignVerify(t *testing.T) {
	kp, err := pq.GenerateKeyPair()
	if err != nil {
		t.Fatalf("GenerateKeyPair failed: %v", err)
	}
	if !pq.IsValidAddress(kp.Address) {
		t.Fatalf("invalid qcn1 address: %s", kp.Address)
	}
	if len(kp.PubBytes) != pq.PublicKeySize || pq.PublicKeySize != 1952 {
		t.Fatalf("unexpected ML-DSA-65 pubkey size: %d", len(kp.PubBytes))
	}
	msg := []byte("qchain-test-message")
	sig, err := pq.SignTx(kp.PrivateKey, msg)
	if err != nil {
		t.Fatalf("SignTx failed: %v", err)
	}
	if len(sig) != pq.SignatureSize || pq.SignatureSize != 3309 {
		t.Fatalf("unexpected ML-DSA-65 signature size: %d", len(sig))
	}
	if !pq.VerifyTx(kp.PubBytes, msg, sig) {
		t.Fatalf("valid ML-DSA-65 signature failed verification")
	}
	// Restore from private key hex
	kp2, err := pq.KeyPairFromPrivHex(kp.PrivHex)
	if err != nil || kp2.Address != kp.Address {
		t.Fatalf("KeyPairFromPrivHex mismatch: err=%v addr=%s", err, kp2.Address)
	}
}

func TestTamperedTxRejection(t *testing.T) {
	node := NewNode()
	alice, _ := pq.GenerateKeyPair()
	bob, _ := pq.GenerateKeyPair()

	if _, _, err := node.FaucetClaim(alice.Address); err != nil {
		t.Fatalf("faucet claim failed: %v", err)
	}

	tx, err := CreateAndSignTx(alice, bob.Address, 10*MicroQCN, DefaultTxFee, 0, "legit")
	if err != nil {
		t.Fatalf("CreateAndSignTx failed: %v", err)
	}

	// Tamper 1: alter amount after signing
	tamperedAmount := *tx
	tamperedAmount.Amount = 500 * MicroQCN
	if err := node.SubmitTx(&tamperedAmount); err == nil {
		t.Fatalf("expected tampered amount tx to be rejected")
	}

	// Tamper 2: flip a bit in the ML-DSA-65 signature
	tamperedSig := *tx
	badSig := make([]byte, len(tx.sigBytes))
	copy(badSig, tx.sigBytes)
	badSig[0] ^= 0x01
	tamperedSig.sigBytes = badSig
	tamperedSig.SignatureHex = hex.EncodeToString(badSig)
	if err := node.SubmitTx(&tamperedSig); err == nil {
		t.Fatalf("expected tampered signature tx to be rejected")
	}

	// Tamper 3: forge From address (wrong pubkey -> address binding)
	tamperedFrom := *tx
	tamperedFrom.From = bob.Address
	if err := node.SubmitTx(&tamperedFrom); err == nil {
		t.Fatalf("expected forged From address tx to be rejected")
	}
}

func TestDoubleSpendAndNonceReplayRejection(t *testing.T) {
	node := NewNode()
	alice, _ := pq.GenerateKeyPair()
	bob, _ := pq.GenerateKeyPair()
	carol, _ := pq.GenerateKeyPair()

	if _, _, err := node.FaucetClaim(alice.Address); err != nil {
		t.Fatalf("faucet claim failed: %v", err)
	}

	// Valid spend of 600 QCN (nonce 0)
	tx1, err := CreateAndSignTx(alice, bob.Address, 600*MicroQCN, DefaultTxFee, 0, "tx1")
	if err != nil {
		t.Fatalf("sign tx1 failed: %v", err)
	}
	if err := node.SubmitTx(tx1); err != nil {
		t.Fatalf("submit tx1 failed: %v", err)
	}

	// Attempt double-spend of 600 QCN with nonce 1 while tx1 is in mempool (total 1200 > 1000 balance)
	txDouble, _ := CreateAndSignTx(alice, carol.Address, 600*MicroQCN, DefaultTxFee, 1, "double-spend")
	if err := node.SubmitTx(txDouble); err == nil {
		t.Fatalf("expected double-spend tx to be rejected")
	}

	// Commit tx1
	blk, err := node.ProduceBlockFromMempool()
	if err != nil || blk.TxCount != 1 {
		t.Fatalf("expected 1 committed tx, got blk=%v err=%v", blk, err)
	}

	// Attempt nonce replay (reuse nonce 0)
	txReplay, _ := CreateAndSignTx(alice, carol.Address, 10*MicroQCN, DefaultTxFee, 0, "replay")
	if err := node.SubmitTx(txReplay); err == nil {
		t.Fatalf("expected nonce replay tx to be rejected")
	}
}

func TestFaucetTransferAndMerkleIntegrity(t *testing.T) {
	node := NewNode()
	alice, _ := pq.GenerateKeyPair()
	bob, _ := pq.GenerateKeyPair()

	faucetTx, faucetBlk, err := node.FaucetClaim(alice.Address)
	if err != nil {
		t.Fatalf("FaucetClaim failed: %v", err)
	}
	if faucetTx.Amount != FaucetAmount || !faucetBlk.Finalized || faucetBlk.QuorumCount < 3 {
		t.Fatalf("unexpected faucet tx/block: tx=%+v blk=%+v", faucetTx, faucetBlk)
	}
	if !node.VerifyBlockMerkleIntegrity(faucetBlk.Height) {
		t.Fatalf("faucet block Merkle root integrity check failed")
	}

	// Alice sends 250 QCN to Bob
	sendTx, sendBlk, err := node.SendFromPrivKey(alice.PrivHex, bob.Address, 250.0, "quantum transfer")
	if err != nil {
		t.Fatalf("SendFromPrivKey failed: %v", err)
	}
	if sendTx.Status != "finalized" || !sendBlk.Finalized {
		t.Fatalf("send tx not finalized: %+v", sendTx)
	}
	if !node.VerifyBlockMerkleIntegrity(sendBlk.Height) {
		t.Fatalf("send block Merkle root integrity check failed")
	}

	aliceAcct, _ := node.GetAccount(alice.Address)
	bobAcct, _ := node.GetAccount(bob.Address)

	expectedAlice := FaucetAmount - 250*MicroQCN - DefaultTxFee
	if aliceAcct.Balance != expectedAlice || aliceAcct.Nonce != 1 {
		t.Fatalf("alice account mismatch: got bal=%d nonce=%d want bal=%d nonce=1", aliceAcct.Balance, aliceAcct.Nonce, expectedAlice)
	}
	if bobAcct.Balance != 250*MicroQCN {
		t.Fatalf("bob balance mismatch: got %d want %d", bobAcct.Balance, 250*MicroQCN)
	}
}

func TestParallelBenchmarkCommit(t *testing.T) {
	node := NewNode()
	res, err := node.RunBenchmark(1000)
	if err != nil {
		t.Fatalf("RunBenchmark failed: %v", err)
	}
	if res.CommittedTxs != 1000 || res.RejectedTxs != 0 {
		t.Fatalf("expected 1000 committed txs, got %+v", res)
	}
	stats := node.GetStats()
	if !node.VerifyBlockMerkleIntegrity(stats.BlockHeight) {
		t.Fatalf("benchmark block Merkle integrity failed")
	}
}

func TestDailyMiningAndCooldown(t *testing.T) {
	node := NewNode()
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	node.nowFunc = func() time.Time { return now }

	miner, err := pq.GenerateKeyPair()
	if err != nil {
		t.Fatalf("GenerateKeyPair failed: %v", err)
	}

	// Initial status: can claim Day 1 (10 QCN, 1.0x)
	st0, err := node.GetMiningStatus(miner.Address)
	if err != nil || !st0.CanClaim || st0.NextRewardQCN != 10.0 || st0.Multiplier != 1.0 {
		t.Fatalf("unexpected initial mining status: %+v err=%v", st0, err)
	}

	// Day 1 claim
	tx1, blk1, st1, err := node.ClaimDailyMining(miner.Address)
	if err != nil {
		t.Fatalf("Day 1 ClaimDailyMining failed: %v", err)
	}
	if tx1.Amount != 10*MicroQCN || tx1.Type != "mining_reward" || !blk1.Finalized {
		t.Fatalf("unexpected day 1 mining tx/blk: tx=%+v blk=%+v", tx1, blk1)
	}
	if st1.CanClaim || st1.Streak != 1 || st1.TotalMinedQCN != 10.0 || st1.SecondsRemaining <= 0 {
		t.Fatalf("unexpected status after Day 1 claim: %+v", st1)
	}

	// Immediate second claim must fail (24h cooldown)
	if _, _, _, err := node.ClaimDailyMining(miner.Address); err == nil {
		t.Fatalf("expected immediate second mining claim to fail due to 24h cooldown")
	}

	// Advance 23h59m — still blocked
	now = now.Add(23*time.Hour + 59*time.Minute)
	if _, _, _, err := node.ClaimDailyMining(miner.Address); err == nil {
		t.Fatalf("expected mining claim at 23h59m to fail due to 24h cooldown")
	}

	// Advance past 24h — Day 2 streak (11 QCN, 1.1x)
	now = now.Add(2 * time.Minute)
	tx2, _, st2, err := node.ClaimDailyMining(miner.Address)
	if err != nil {
		t.Fatalf("Day 2 ClaimDailyMining failed: %v", err)
	}
	if tx2.Amount != 11*MicroQCN || st2.Streak != 2 || st2.TotalMinedQCN != 21.0 {
		t.Fatalf("unexpected Day 2 mining result: tx=%+v st=%+v", tx2, st2)
	}

	// Advance 10 more consecutive days to verify 2.0x cap (20 QCN/day)
	for d := 3; d <= 12; d++ {
		now = now.Add(24*time.Hour + time.Second)
		tx, _, _, err := node.ClaimDailyMining(miner.Address)
		if err != nil {
			t.Fatalf("Day %d claim failed: %v", d, err)
		}
		if d >= 11 && tx.Amount != 20*MicroQCN {
			t.Fatalf("Day %d expected 2.0x cap (20 QCN), got %f", d, tx.AmountQCN)
		}
	}

	// Check leaderboard & wallet balance
	lb := node.GetMiningLeaderboard(10)
	if lb.TotalMiners != 1 || lb.ActiveToday != 1 || len(lb.Miners) != 1 || lb.Miners[0].Address != miner.Address {
		t.Fatalf("unexpected leaderboard: %+v", lb)
	}
	acct, txs := node.GetAccount(miner.Address)
	if acct.BalanceQCN != lb.TotalMinedQCN || len(txs) != 12 {
		t.Fatalf("miner account mismatch: bal=%f totalMined=%f txCount=%d", acct.BalanceQCN, lb.TotalMinedQCN, len(txs))
	}
}

func TestSendAndReceiveFromMinedBalance(t *testing.T) {
	node := NewNode()
	alice, _ := pq.GenerateKeyPair()
	bob, _ := pq.GenerateKeyPair()

	// Alice mines 10 QCN
	if _, _, _, err := node.ClaimDailyMining(alice.Address); err != nil {
		t.Fatalf("alice mine failed: %v", err)
	}
	// Alice sends 4 QCN to Bob
	tx, blk, err := node.SendFromPrivKey(alice.PrivHex, bob.Address, 4.0, "mined QCN transfer")
	if err != nil {
		t.Fatalf("alice send failed: %v", err)
	}
	if tx.Status != "finalized" || !blk.Finalized || tx.Type != "transfer" {
		t.Fatalf("unexpected send tx/blk: tx=%+v blk=%+v", tx, blk)
	}
	aliceAcct, aliceTxs := node.GetAccount(alice.Address)
	bobAcct, bobTxs := node.GetAccount(bob.Address)
	expectedAlice := 10*MicroQCN - 4*MicroQCN - DefaultTxFee
	if aliceAcct.Balance != expectedAlice || len(aliceTxs) != 2 {
		t.Fatalf("alice mismatch: bal=%d want=%d txs=%d", aliceAcct.Balance, expectedAlice, len(aliceTxs))
	}
	if bobAcct.Balance != 4*MicroQCN || len(bobTxs) != 1 {
		t.Fatalf("bob mismatch: bal=%d want=%d txs=%d", bobAcct.Balance, 4*MicroQCN, len(bobTxs))
	}
}

func TestReferralCodeBonusAndMiningBoost(t *testing.T) {
	node := NewNode()
	alice, _ := pq.GenerateKeyPair()
	bob, _ := pq.GenerateKeyPair()
	carol, _ := pq.GenerateKeyPair()

	code, err := node.GetReferralCode(alice.Address)
	if err != nil || len(code) != 10 || code[:4] != "QCN-" {
		t.Fatalf("unexpected referral code: %q err=%v", code, err)
	}
	// Deterministic check
	if code2, _ := node.GetReferralCode(alice.Address); code2 != code {
		t.Fatalf("referral code not deterministic: %s vs %s", code, code2)
	}
	// Self-referral must fail
	if _, _, _, err := node.ApplyReferralCode(alice.Address, code); err == nil {
		t.Fatalf("expected self-referral to fail")
	}

	// Bob applies Alice's code -> +5 QCN welcome bonus
	tx, blk, bobStats, err := node.ApplyReferralCode(bob.Address, code)
	if err != nil {
		t.Fatalf("Bob ApplyReferralCode failed: %v", err)
	}
	if tx.Amount != ReferralWelcomeBonus || tx.Type != "referral_bonus" || !blk.Finalized {
		t.Fatalf("unexpected referral bonus tx/blk: tx=%+v blk=%+v", tx, blk)
	}
	if bobStats.ReferredBy != alice.Address || bobStats.ReferredByCode != code {
		t.Fatalf("unexpected bob referral stats: %+v", bobStats)
	}
	bobAcct, _ := node.GetAccount(bob.Address)
	if bobAcct.Balance != ReferralWelcomeBonus {
		t.Fatalf("expected bob balance %d, got %d", ReferralWelcomeBonus, bobAcct.Balance)
	}

	// Duplicate apply must fail
	if _, _, _, err := node.ApplyReferralCode(bob.Address, code); err == nil {
		t.Fatalf("expected duplicate referral apply to fail")
	}

	// Alice now has 1 friend -> +25% mining boost (1.25x -> 12.5 QCN on Day 1)
	aliceRef, err := node.GetReferralStats(alice.Address)
	if err != nil || aliceRef.TeamCount != 1 || aliceRef.BoostPercent != 25 || aliceRef.BoostMultiplier != 1.25 {
		t.Fatalf("unexpected alice referral stats: %+v err=%v", aliceRef, err)
	}
	mineSt, err := node.GetMiningStatus(alice.Address)
	if err != nil || mineSt.ReferralBoostPct != 25 || mineSt.Multiplier != 1.25 || mineSt.NextRewardQCN != 12.5 {
		t.Fatalf("unexpected alice mining status with 1 referral: %+v err=%v", mineSt, err)
	}

	// Carol also joins -> +50% mining boost (1.5x -> 15.0 QCN on Day 1)
	if _, _, _, err := node.ApplyReferralCode(carol.Address, code); err != nil {
		t.Fatalf("Carol ApplyReferralCode failed: %v", err)
	}
	mineTx, _, _, err := node.ClaimDailyMining(alice.Address)
	if err != nil {
		t.Fatalf("Alice ClaimDailyMining failed: %v", err)
	}
	if mineTx.Amount != 15*MicroQCN {
		t.Fatalf("expected 15 QCN mined with +50%% team boost, got %.4f QCN", mineTx.AmountQCN)
	}
}

func TestStakingClaimAndUnstake(t *testing.T) {
	node := NewNode()
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	node.nowFunc = func() time.Time { return now }

	alice, _ := pq.GenerateKeyPair()
	if _, _, err := node.FaucetClaim(alice.Address); err != nil {
		t.Fatalf("faucet claim failed: %v", err)
	}

	pools := node.GetStakePools()
	if len(pools) != 3 {
		t.Fatalf("expected 3 stake pools, got %d", len(pools))
	}

	// Stake 500 QCN into 90-Day Quantum Lock (42% APY)
	pos, stakeTx, stakeBlk, err := node.CreateStake(alice.PrivHex, "quantum-90d", 500.0)
	if err != nil {
		t.Fatalf("CreateStake failed: %v", err)
	}
	if pos.Status != "active" || pos.AmountQCN != 500.0 || stakeTx.Type != "stake" || !stakeBlk.Finalized {
		t.Fatalf("unexpected stake result: pos=%+v tx=%+v", pos, stakeTx)
	}
	acctAfterStake, _ := node.GetAccount(alice.Address)
	expectedBal := FaucetAmount - 500*MicroQCN - DefaultTxFee
	if acctAfterStake.Balance != expectedBal {
		t.Fatalf("balance after stake mismatch: got %d want %d", acctAfterStake.Balance, expectedBal)
	}

	// Advance 30 days -> should accrue ~500 * 0.42 * (30/365) ≈ 17.260273 QCN
	now = now.Add(30 * 24 * time.Hour)
	summary, err := node.GetStakePositions(alice.Address)
	if err != nil || summary.TotalStakedQCN != 500.0 || summary.TotalPendingQCN < 17.0 {
		t.Fatalf("unexpected stake summary after 30d: %+v err=%v", summary, err)
	}

	// Claim rewards
	posAfterClaim, claimTx, claimBlk, err := node.ClaimStakeRewards(alice.Address, pos.ID)
	if err != nil {
		t.Fatalf("ClaimStakeRewards failed: %v", err)
	}
	if claimTx.Type != "stake_reward" || !claimBlk.Finalized || posAfterClaim.ClaimedRewardQCN < 17.0 {
		t.Fatalf("unexpected claim result: pos=%+v tx=%+v", posAfterClaim, claimTx)
	}

	// Advance 10 more days and Unstake -> returns 500 QCN principal + ~5.75 QCN remaining yield
	now = now.Add(10 * 24 * time.Hour)
	posUnstaked, unstakeTx, unstakeBlk, err := node.Unstake(alice.Address, pos.ID)
	if err != nil {
		t.Fatalf("Unstake failed: %v", err)
	}
	if posUnstaked.Status != "unstaked" || unstakeTx.Type != "unstake" || !unstakeBlk.Finalized || unstakeTx.AmountQCN < 505.0 {
		t.Fatalf("unexpected unstake result: pos=%+v tx=%+v", posUnstaked, unstakeTx)
	}

	finalAcct, _ := node.GetAccount(alice.Address)
	if finalAcct.BalanceQCN <= 1020.0 {
		t.Fatalf("expected final balance > 1020 QCN (1000 faucet + ~23 QCN yield), got %.4f", finalAcct.BalanceQCN)
	}
}

func TestAMMSwapQuoteAndExecute(t *testing.T) {
	node := NewNode()
	alice, _ := pq.GenerateKeyPair()
	if _, _, err := node.FaucetClaim(alice.Address); err != nil {
		t.Fatalf("faucet claim failed: %v", err)
	}

	pools := node.GetSwapPools()
	if len(pools) != 3 {
		t.Fatalf("expected 3 AMM pools, got %d", len(pools))
	}

	// Quote 400 QCN -> USDT (initial price 0.25 USDT/QCN, 0.25% fee -> ~99.71 USDT)
	q, err := node.GetSwapQuote("QCN", "USDT", 400.0)
	if err != nil {
		t.Fatalf("GetSwapQuote failed: %v", err)
	}
	if q.AmountOut <= 99.0 || q.AmountOut >= 100.0 || q.FeePct != 0.25 || q.PriceImpactPct <= 0 {
		t.Fatalf("unexpected swap quote: %+v", q)
	}

	// Execute swap 400 QCN -> USDT
	rec, tx, blk, bals, err := node.ExecuteSwap(alice.PrivHex, "QCN", "USDT", 400.0)
	if err != nil {
		t.Fatalf("ExecuteSwap QCN->USDT failed: %v", err)
	}
	if tx == nil || tx.Type != "swap" || !blk.Finalized || rec.AmountOut <= 99.0 {
		t.Fatalf("unexpected swap execution: rec=%+v tx=%+v", rec, tx)
	}
	if bals.Balances["USDT"] != rec.AmountOut || bals.Balances["QCN"] >= 600.0 {
		t.Fatalf("unexpected swap balances: %+v", bals.Balances)
	}

	// Swap back 50 USDT -> QCN
	rec2, tx2, blk2, bals2, err := node.ExecuteSwap(alice.PrivHex, "USDT", "QCN", 50.0)
	if err != nil {
		t.Fatalf("ExecuteSwap USDT->QCN failed: %v", err)
	}
	if tx2 == nil || tx2.Type != "swap" || !blk2.Finalized || rec2.AmountOut <= 190.0 {
		t.Fatalf("unexpected reverse swap execution: rec=%+v tx=%+v", rec2, tx2)
	}
	if len(bals2.History) != 2 || bals2.Balances["QCN"] <= 790.0 {
		t.Fatalf("unexpected balances after reverse swap: %+v", bals2)
	}
}
