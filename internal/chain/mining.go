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

func computeNextStreak(rec *MinerRecord, now time.Time, hasShield bool) int {
	if rec == nil || rec.LastClaimAt == 0 {
		return 1
	}
	grace := MiningStreakGrace
	if hasShield {
		grace = 72 * time.Hour
	}
	elapsed := now.Sub(time.UnixMilli(rec.LastClaimAt))
	if elapsed <= grace {
		return rec.Streak + 1
	}
	return 1
}

type halvingInfo struct {
	era             int
	baseRewardMicro uint64
	nextHalvingAt   int64
	nextHalvingSec  int64
	nextRateQTM     float64
}

func computeHalvingInfo(now time.Time, poolRemainingMicro uint64) halvingInfo {
	genesis := time.Unix(MiningGenesisUnix, 0).UTC()
	timeEra := 1
	if now.After(genesis) {
		elapsed := now.Sub(genesis)
		timeEra = 1 + int(elapsed/HalvingInterval)
	}

	supplyEra := 1
	if poolRemainingMicro < MiningPoolSupply {
		usedFrac := float64(MiningPoolSupply-poolRemainingMicro) / float64(MiningPoolSupply)
		if usedFrac >= 0.9375 {
			supplyEra = 5
		} else if usedFrac >= 0.875 {
			supplyEra = 4
		} else if usedFrac >= 0.75 {
			supplyEra = 3
		} else if usedFrac >= 0.50 {
			supplyEra = 2
		}
	}

	era := timeEra
	if supplyEra > era {
		era = supplyEra
	}
	if era > 10 {
		era = 10
	}

	var base uint64
	if poolRemainingMicro == 0 {
		base = 0
	} else {
		shift := uint(era - 1)
		base = MiningBaseReward >> shift
		if base < MinHalvingReward {
			base = MinHalvingReward
		}
		if base > poolRemainingMicro {
			base = poolRemainingMicro
		}
	}

	nextTime := genesis.Add(time.Duration(timeEra) * HalvingInterval)
	nextSec := int64(math.Ceil(nextTime.Sub(now).Seconds()))
	if nextSec < 0 {
		nextSec = 0
	}

	nextBase := MiningBaseReward >> uint(era)
	if nextBase < MinHalvingReward {
		nextBase = MinHalvingReward
	}
	if poolRemainingMicro == 0 {
		nextBase = 0
	}

	return halvingInfo{
		era:             era,
		baseRewardMicro: base,
		nextHalvingAt:   nextTime.UnixMilli(),
		nextHalvingSec:  nextSec,
		nextRateQTM:     FormatQCN(nextBase),
	}
}

func (n *Node) miningPoolRemainingMicroUnlocked() uint64 {
	if acct, ok := n.accounts[n.miningPoolKey.Address]; ok {
		return acct.Balance
	}
	return 0
}

func (n *Node) miningPoolRemainingUnlocked() float64 {
	return FormatQCN(n.miningPoolRemainingMicroUnlocked())
}

func (n *Node) GetMiningStatus(addr string) (*MiningStatus, error) {
	if !pq.IsValidAddress(addr) {
		return nil, errors.New("invalid qcn1 address")
	}
	now := n.now()
	n.mu.RLock()
	defer n.mu.RUnlock()

	rec := n.miners[addr]
	poolRemMicro := n.miningPoolRemainingMicroUnlocked()
	poolRem := FormatQCN(poolRemMicro)
	hi := computeHalvingInfo(now, poolRemMicro)
	teamCount, refBoostPct, refMult := n.referralBoostUnlocked(addr)
	shopBoostPct, shopMult, hasShield, _, activeBoosts := n.shopEffectsUnlocked(addr, now)

	computeNextReward := func(streak int) (float64, float64, uint64) {
		streakMult := computeStreakMultiplier(streak)
		totalMult := math.Round(streakMult*refMult*shopMult*100) / 100
		rew := uint64(math.Round(float64(hi.baseRewardMicro) * totalMult))
		if rew > poolRemMicro {
			rew = poolRemMicro
		}
		return streakMult, totalMult, rew
	}

	if rec == nil {
		nextStreak := 1
		streakMult, totalMult, nextRewardMicro := computeNextReward(nextStreak)
		return &MiningStatus{
			Address:                addr,
			CoinSymbol:             CoinSymbol,
			CanClaim:               poolRemMicro > 0,
			SecondsRemaining:       0,
			Streak:                 0,
			NextStreak:             nextStreak,
			BaseRewardQCN:          FormatQCN(hi.baseRewardMicro),
			StreakMultiplier:       streakMult,
			ReferralTeamCount:      teamCount,
			ReferralBoostPct:       refBoostPct,
			ReferralMultiplier:     refMult,
			ShopBoostPct:           shopBoostPct,
			ShopMultiplier:         shopMult,
			HasStreakShield:        hasShield,
			ActiveBoosts:           activeBoosts,
			Multiplier:             totalMult,
			NextRewardQCN:          FormatQCN(nextRewardMicro),
			TotalMinedQCN:          0,
			ClaimsCount:            0,
			LastClaimAt:            0,
			NextClaimAt:            0,
			MiningPoolRemainingQCN: poolRem,
			HalvingEra:             hi.era,
			NextHalvingAt:          hi.nextHalvingAt,
			NextHalvingInSec:       hi.nextHalvingSec,
			NextHalvingRateQTM:     hi.nextRateQTM,
		}, nil
	}

	nextAt := time.UnixMilli(rec.NextClaimAt)
	canClaim := !now.Before(nextAt) && poolRemMicro > 0
	var secsRem int64
	if now.Before(nextAt) {
		secsRem = int64(math.Ceil(nextAt.Sub(now).Seconds()))
		if secsRem < 0 {
			secsRem = 0
		}
	}

	nextStreak := computeNextStreak(rec, now, hasShield)
	streakMult, totalMult, nextRewardMicro := computeNextReward(nextStreak)

	return &MiningStatus{
		Address:                addr,
		CoinSymbol:             CoinSymbol,
		CanClaim:               canClaim,
		SecondsRemaining:       secsRem,
		Streak:                 rec.Streak,
		NextStreak:             nextStreak,
		BaseRewardQCN:          FormatQCN(hi.baseRewardMicro),
		StreakMultiplier:       streakMult,
		ReferralTeamCount:      teamCount,
		ReferralBoostPct:       refBoostPct,
		ReferralMultiplier:     refMult,
		ShopBoostPct:           shopBoostPct,
		ShopMultiplier:         shopMult,
		HasStreakShield:        hasShield,
		ActiveBoosts:           activeBoosts,
		Multiplier:             totalMult,
		NextRewardQCN:          FormatQCN(nextRewardMicro),
		TotalMinedQCN:          rec.TotalMinedQCN,
		ClaimsCount:            rec.ClaimsCount,
		LastClaimAt:            rec.LastClaimAt,
		NextClaimAt:            rec.NextClaimAt,
		MiningPoolRemainingQCN: poolRem,
		HalvingEra:             hi.era,
		NextHalvingAt:          hi.nextHalvingAt,
		NextHalvingInSec:       hi.nextHalvingSec,
		NextHalvingRateQTM:     hi.nextRateQTM,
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
	_, shopMult, hasShield, _, _ := n.shopEffectsUnlocked(addr, now)
	rec := n.miners[addr]
	var nextStreak int
	if rec != nil {
		nextAt := time.UnixMilli(rec.NextClaimAt)
		if now.Before(nextAt) {
			rem := nextAt.Sub(now).Round(time.Second)
			n.mu.Unlock()
			return nil, nil, nil, fmt.Errorf("daily mining already claimed; next claim available in %s", rem)
		}
		nextStreak = computeNextStreak(rec, now, hasShield)
	} else {
		nextStreak = 1
	}

	poolAcct := n.accounts[n.miningPoolKey.Address]
	if poolAcct == nil || poolAcct.Balance <= DefaultTxFee {
		n.mu.Unlock()
		return nil, nil, nil, errors.New("QTM 10B supply mining pool exhausted")
	}
	available := poolAcct.Balance - DefaultTxFee
	hi := computeHalvingInfo(now, available)

	streakMult := computeStreakMultiplier(nextStreak)
	_, _, refMult := n.referralBoostUnlocked(addr)
	totalMult := math.Round(streakMult*refMult*shopMult*100) / 100
	rewardMicro := uint64(math.Round(float64(hi.baseRewardMicro) * totalMult))
	if rewardMicro > available {
		rewardMicro = available
	}
	if rewardMicro == 0 {
		n.mu.Unlock()
		return nil, nil, nil, errors.New("QTM 10B supply mining pool exhausted")
	}

	nonce := poolAcct.Nonce
	for _, ptx := range n.mempool {
		if ptx.From == n.miningPoolKey.Address {
			nonce++
		}
	}
	n.mu.Unlock()

	memo := fmt.Sprintf("Daily QTM Mining · Era %d · Day %d (%.2fx)", hi.era, nextStreak, totalMult)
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

	nowMs := now.UnixMilli()
	nextMs := now.Add(MiningCooldown).UnixMilli()

	n.mu.Lock()
	if rec == nil {
		rec = &MinerRecord{Address: addr}
		n.miners[addr] = rec
	}
	rec.Streak = nextStreak
	rec.TotalMinedMicro += rewardMicro
	rec.TotalMinedQCN = FormatQCN(rec.TotalMinedMicro)
	rec.ClaimsCount++
	rec.LastClaimAt = nowMs
	rec.NextClaimAt = nextMs
	n.mu.Unlock()

	st, err := n.GetMiningStatus(addr)
	if err != nil {
		return tx.Summary(), blk, nil, err
	}
	n.broadcast(Event{Type: "mining", Data: st})
	return tx.Summary(), blk, st, nil
}

func (n *Node) GetMiningLeaderboard(limit int, viewerAddr ...string) *MiningLeaderboard {
	if limit <= 0 {
		limit = 20
	}
	if limit > 100 {
		limit = 100
	}
	var viewer string
	if len(viewerAddr) > 0 {
		viewer = viewerAddr[0]
	}

	now := n.now()
	cutoff := now.Add(-24 * time.Hour).UnixMilli()

	n.mu.RLock()
	defer n.mu.RUnlock()

	list := make([]*MinerRecord, 0, len(n.miners))
	var totalMinedMicro uint64
	activeToday := 0
	for _, rec := range n.miners {
		cp := *rec
		_, _, _, pioneer, _ := n.shopEffectsUnlocked(rec.Address, now)
		cp.PioneerBadge = pioneer
		list = append(list, &cp)
		totalMinedMicro += rec.TotalMinedMicro
		if rec.LastClaimAt >= cutoff {
			activeToday++
		}
	}

	sort.Slice(list, func(i, j int) bool {
		if list[i].TotalMinedMicro != list[j].TotalMinedMicro {
			return list[i].TotalMinedMicro > list[j].TotalMinedMicro
		}
		return list[i].ClaimsCount > list[j].ClaimsCount
	})

	yourRank := 0
	var yourMined float64
	if viewer != "" {
		for idx, m := range list {
			if m.Address == viewer {
				yourRank = idx + 1
				yourMined = m.TotalMinedQCN
				break
			}
		}
	}

	if len(list) > limit {
		list = list[:limit]
	}

	return &MiningLeaderboard{
		CoinSymbol:             CoinSymbol,
		TotalMiners:            len(n.miners),
		ActiveToday:            activeToday,
		TotalMinedQCN:          FormatQCN(totalMinedMicro),
		MiningPoolTotalQCN:     FormatQCN(MiningPoolSupply),
		MiningPoolRemainingQCN: n.miningPoolRemainingUnlocked(),
		YourRank:               yourRank,
		YourMinedQTM:           yourMined,
		Miners:                 list,
	}
}
