package chain

import (
	"errors"
	"fmt"
	"math"
	"sort"
	"time"

	pq "qchain/internal/crypto"
)

func (n *Node) now() time.Time {
	if n.nowFunc != nil {
		return n.nowFunc()
	}
	return time.Now()
}

func (n *Node) MiningPoolAddress() string {
	return n.miningPoolKey.Address
}

func computeStreakMultiplier(streak int) float64 {
	if streak <= 1 {
		return 1.0
	}
	steps := streak - 1
	if steps > MiningMaxBonusSteps {
		steps = MiningMaxBonusSteps
	}
	return math.Round((1.0+0.1*float64(steps))*10) / 10
}

func computeNextStreak(rec *MinerRecord, now time.Time) int {
	if rec == nil || rec.LastClaimAt == 0 {
		return 1
	}
	elapsed := now.Sub(time.UnixMilli(rec.LastClaimAt))
	if elapsed <= MiningStreakGrace {
		return rec.Streak + 1
	}
	return 1
}

func (n *Node) miningPoolRemainingUnlocked() float64 {
	if acct, ok := n.accounts[n.miningPoolKey.Address]; ok {
		return FormatQCN(acct.Balance)
	}
	return 0
}

func (n *Node) GetMiningStatus(addr string) (*MiningStatus, error) {
	if !pq.IsValidAddress(addr) {
		return nil, errors.New("invalid qcn1 address")
	}
	now := n.now()
	n.mu.RLock()
	defer n.mu.RUnlock()

	rec := n.miners[addr]
	poolRem := n.miningPoolRemainingUnlocked()
	teamCount, refBoostPct, refMult := n.referralBoostUnlocked(addr)

	if rec == nil {
		nextStreak := 1
		streakMult := computeStreakMultiplier(nextStreak)
		totalMult := math.Round(streakMult*refMult*100) / 100
		nextRewardMicro := uint64(math.Round(float64(MiningBaseReward) * totalMult))
		return &MiningStatus{
			Address:                addr,
			CanClaim:               true,
			SecondsRemaining:       0,
			Streak:                 0,
			NextStreak:             nextStreak,
			BaseRewardQCN:          FormatQCN(MiningBaseReward),
			StreakMultiplier:       streakMult,
			ReferralTeamCount:      teamCount,
			ReferralBoostPct:       refBoostPct,
			ReferralMultiplier:     refMult,
			Multiplier:             totalMult,
			NextRewardQCN:          FormatQCN(nextRewardMicro),
			TotalMinedQCN:          0,
			ClaimsCount:            0,
			LastClaimAt:            0,
			NextClaimAt:            0,
			MiningPoolRemainingQCN: poolRem,
		}, nil
	}

	nextAt := time.UnixMilli(rec.NextClaimAt)
	canClaim := !now.Before(nextAt)
	var secsRem int64
	if !canClaim {
		secsRem = int64(math.Ceil(nextAt.Sub(now).Seconds()))
		if secsRem < 0 {
			secsRem = 0
		}
	}

	nextStreak := computeNextStreak(rec, now)
	streakMult := computeStreakMultiplier(nextStreak)
	totalMult := math.Round(streakMult*refMult*100) / 100
	nextRewardMicro := uint64(math.Round(float64(MiningBaseReward) * totalMult))

	return &MiningStatus{
		Address:                addr,
		CanClaim:               canClaim,
		SecondsRemaining:       secsRem,
		Streak:                 rec.Streak,
		NextStreak:             nextStreak,
		BaseRewardQCN:          FormatQCN(MiningBaseReward),
		StreakMultiplier:       streakMult,
		ReferralTeamCount:      teamCount,
		ReferralBoostPct:       refBoostPct,
		ReferralMultiplier:     refMult,
		Multiplier:             totalMult,
		NextRewardQCN:          FormatQCN(nextRewardMicro),
		TotalMinedQCN:          rec.TotalMinedQCN,
		ClaimsCount:            rec.ClaimsCount,
		LastClaimAt:            rec.LastClaimAt,
		NextClaimAt:            rec.NextClaimAt,
		MiningPoolRemainingQCN: poolRem,
	}, nil
}

func (n *Node) ClaimDailyMining(addr string) (*Transaction, *Block, *MiningStatus, error) {
	if !pq.IsValidAddress(addr) {
		return nil, nil, nil, errors.New("invalid qcn1 address")
	}

	n.miningMu.Lock()
	defer n.miningMu.Unlock()

	now := n.now()

	n.mu.Lock()
	n.ensureReferralCodeLocked(addr)
	rec := n.miners[addr]
	var nextStreak int
	if rec != nil {
		nextAt := time.UnixMilli(rec.NextClaimAt)
		if now.Before(nextAt) {
			rem := nextAt.Sub(now).Round(time.Second)
			n.mu.Unlock()
			return nil, nil, nil, fmt.Errorf("daily mining already claimed; next claim available in %s", rem)
		}
		nextStreak = computeNextStreak(rec, now)
	} else {
		nextStreak = 1
	}

	_, refBoostPct, refMult := n.referralBoostUnlocked(addr)
	poolAcct := n.accounts[n.miningPoolKey.Address]
	nonce := poolAcct.Nonce
	for _, ptx := range n.mempool {
		if ptx.From == n.miningPoolKey.Address {
			nonce++
		}
	}
	n.mu.Unlock()

	streakMult := computeStreakMultiplier(nextStreak)
	totalMult := math.Round(streakMult*refMult*100) / 100
	rewardMicro := uint64(math.Round(float64(MiningBaseReward) * totalMult))
	memo := fmt.Sprintf("Daily Mobile Mining Reward (Day %d · %.2fx)", nextStreak, totalMult)
	if refBoostPct > 0 {
		memo = fmt.Sprintf("Daily Mobile Mining Reward (Day %d · %.2fx · +%.0f%% Team Boost)", nextStreak, totalMult, refBoostPct)
	}

	tx, err := CreateAndSignTx(n.miningPoolKey, addr, rewardMicro, DefaultTxFee, nonce, memo)
	if err != nil {
		return nil, nil, nil, err
	}
	tx.Type = "mining_reward"

	if err := n.SubmitTx(tx); err != nil {
		return nil, nil, nil, err
	}
	blk, err := n.ProduceBlockFromMempool()
	if err != nil {
		return nil, nil, nil, err
	}

	n.mu.Lock()
	updated := n.miners[addr]
	if updated == nil {
		updated = &MinerRecord{Address: addr}
		n.miners[addr] = updated
	}
	updated.Streak = nextStreak
	updated.TotalMinedMicro += rewardMicro
	updated.TotalMinedQCN = FormatQCN(updated.TotalMinedMicro)
	updated.ClaimsCount++
	updated.LastClaimAt = now.UnixMilli()
	updated.NextClaimAt = now.Add(MiningCooldown).UnixMilli()
	n.totalMinedMicro += rewardMicro
	n.mu.Unlock()

	status, err := n.GetMiningStatus(addr)
	if err != nil {
		return tx.Summary(), blk, nil, err
	}
	n.broadcast(Event{Type: "mining", Data: status})
	return tx.Summary(), blk, status, nil
}

func (n *Node) GetMiningLeaderboard(limit int) *MiningLeaderboard {
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	now := n.now()
	cutoff := now.Add(-24 * time.Hour).UnixMilli()

	n.mu.RLock()
	defer n.mu.RUnlock()

	list := make([]*MinerRecord, 0, len(n.miners))
	activeToday := 0
	for _, r := range n.miners {
		cp := *r
		list = append(list, &cp)
		if r.LastClaimAt >= cutoff {
			activeToday++
		}
	}

	sort.Slice(list, func(i, j int) bool {
		if list[i].TotalMinedMicro != list[j].TotalMinedMicro {
			return list[i].TotalMinedMicro > list[j].TotalMinedMicro
		}
		if list[i].Streak != list[j].Streak {
			return list[i].Streak > list[j].Streak
		}
		return list[i].LastClaimAt > list[j].LastClaimAt
	})

	if len(list) > limit {
		list = list[:limit]
	}

	return &MiningLeaderboard{
		TotalMiners:            len(n.miners),
		ActiveToday:            activeToday,
		TotalMinedQCN:          FormatQCN(n.totalMinedMicro),
		MiningPoolTotalQCN:     FormatQCN(MiningPoolSupply),
		MiningPoolRemainingQCN: n.miningPoolRemainingUnlocked(),
		Miners:                 list,
	}
}
