package chain

import (
	"errors"
	"fmt"
	"math"
	"sort"
	"time"

	pq "qchain/internal/crypto"
)

func defaultStakePools() []*StakePool {
	return []*StakePool{
		{
			ID:          "flexible-7d",
			Name:        "Flexible / 7-Day",
			LockDays:    7,
			APY:         12.0,
			MinStakeQCN: 1.0,
			Description: "Entry yield pool with flexible testnet liquidity and 12% APY.",
		},
		{
			ID:          "quantum-30d",
			Name:        "30-Day Yield",
			LockDays:    30,
			APY:         24.0,
			MinStakeQCN: 5.0,
			Description: "Balanced 30-day quantum validator staking with 24% APY.",
		},
		{
			ID:          "quantum-90d",
			Name:        "90-Day Quantum Lock",
			LockDays:    90,
			APY:         42.0,
			MinStakeQCN: 10.0,
			Description: "High-yield 90-day post-quantum lock vault earning 42% APY.",
		},
		{
			ID:          "quantum-180d",
			Name:        "180-Day Quantum Vault",
			LockDays:    180,
			APY:         55.0,
			MinStakeQCN: 25.0,
			Description: "Long-term 180-day post-quantum conviction vault earning 55% APY.",
		},
	}
}

func (n *Node) computePendingRewardMicro(pos *StakePosition, now time.Time) (uint64, float64) {
	if pos == nil || pos.Status != "active" {
		return 0, 0
	}
	elapsedSec := now.Sub(time.UnixMilli(pos.LastClaimAt)).Seconds()
	if elapsedSec <= 0 {
		return 0, 0
	}
	yearSec := 365.0 * 86400.0
	exactMicro := float64(pos.AmountMicro) * (pos.APY / 100.0) * (elapsedSec / yearSec)
	micro := uint64(math.Floor(exactMicro))
	qcn := exactMicro / float64(MicroQCN)
	return micro, qcn
}

func (n *Node) GetStakePools() []*StakePool {
	n.mu.RLock()
	defer n.mu.RUnlock()

	totals := make(map[string]uint64, len(n.stakePools))
	stakers := make(map[string]map[string]struct{}, len(n.stakePools))
	for _, pos := range n.stakes {
		if pos.Status != "active" {
			continue
		}
		totals[pos.PoolID] += pos.AmountMicro
		if stakers[pos.PoolID] == nil {
			stakers[pos.PoolID] = make(map[string]struct{})
		}
		stakers[pos.PoolID][pos.Address] = struct{}{}
	}

	out := make([]*StakePool, 0, len(n.stakePools))
	for _, p := range n.stakePools {
		cp := *p
		cp.TotalStakedQCN = FormatQCN(totals[p.ID])
		cp.ActiveStakers = len(stakers[p.ID])
		out = append(out, &cp)
	}
	return out
}

func (n *Node) findStakePool(poolID string) *StakePool {
	for _, p := range n.stakePools {
		if p.ID == poolID {
			return p
		}
	}
	return nil
}

func (n *Node) CreateStake(privHex, poolID string, amountQCN float64) (*StakePosition, *Transaction, *Block, error) {
	pool := n.findStakePool(poolID)
	if pool == nil {
		return nil, nil, nil, fmt.Errorf("unknown stake pool: %s", poolID)
	}
	if amountQCN < pool.MinStakeQCN {
		return nil, nil, nil, fmt.Errorf("minimum stake for %s is %.2f QTM", pool.Name, pool.MinStakeQCN)
	}
	kp, err := pq.KeyPairFromPrivHex(privHex)
	if err != nil {
		return nil, nil, nil, err
	}
	amountMicro := uint64(math.Round(amountQCN * float64(MicroQCN)))
	if amountMicro == 0 {
		return nil, nil, nil, errors.New("stake amount too small")
	}

	n.stakeMu.Lock()
	defer n.stakeMu.Unlock()

	n.mu.RLock()
	acct := n.accounts[kp.Address]
	var nonce uint64
	if acct != nil {
		nonce = acct.Nonce
	}
	for _, ptx := range n.mempool {
		if ptx.From == kp.Address {
			nonce++
		}
	}
	n.mu.RUnlock()

	memo := fmt.Sprintf("Stake %s (%.0f%% APY)", pool.Name, pool.APY)
	tx, err := CreateAndSignTx(kp, n.stakingVaultKey.Address, amountMicro, DefaultTxFee, nonce, memo)
	if err != nil {
		return nil, nil, nil, err
	}
	tx.Type = "stake"

	if err := n.SubmitTx(tx); err != nil {
		return nil, nil, nil, err
	}
	blk, err := n.ProduceBlockFromMempool()
	if err != nil {
		return nil, nil, nil, err
	}

	now := n.now()
	n.mu.Lock()
	n.stakeSeq++
	posID := fmt.Sprintf("stk-%d-%d", now.Unix(), n.stakeSeq)
	pos := &StakePosition{
		ID:          posID,
		Address:     kp.Address,
		PoolID:      pool.ID,
		PoolName:    pool.Name,
		APY:         pool.APY,
		LockDays:    pool.LockDays,
		AmountMicro: amountMicro,
		AmountQCN:   FormatQCN(amountMicro),
		StartedAt:   now.UnixMilli(),
		UnlocksAt:   now.Add(time.Duration(pool.LockDays) * 24 * time.Hour).UnixMilli(),
		LastClaimAt: now.UnixMilli(),
		Status:      "active",
		StakeTxHash: tx.Hash,
	}
	n.stakes[posID] = pos
	n.userStakes[kp.Address] = append(n.userStakes[kp.Address], posID)
	n.totalStakedMicro += amountMicro
	cp := *pos
	n.mu.Unlock()

	n.broadcast(Event{Type: "stake", Data: &cp})
	return &cp, tx.Summary(), blk, nil
}

func (n *Node) GetStakePositions(addr string) (*StakeSummary, error) {
	if !pq.IsValidAddress(addr) {
		return nil, errors.New("invalid qcn1 address")
	}
	now := n.now()
	n.mu.RLock()
	defer n.mu.RUnlock()

	ids := n.userStakes[addr]
	positions := make([]*StakePosition, 0, len(ids))
	var totalStakedMicro uint64
	var totalClaimedMicro uint64
	var totalPendingQCN float64

	for _, id := range ids {
		pos := n.stakes[id]
		if pos == nil {
			continue
		}
		cp := *pos
		_, pendingQCN := n.computePendingRewardMicro(pos, now)
		cp.PendingRewardQCN = pendingQCN
		cp.ClaimedRewardQCN = FormatQCN(cp.ClaimedRewardMicro)
		if cp.Status == "active" {
			totalStakedMicro += cp.AmountMicro
			totalPendingQCN += pendingQCN
		}
		totalClaimedMicro += cp.ClaimedRewardMicro
		positions = append(positions, &cp)
	}

	sort.Slice(positions, func(i, j int) bool {
		if positions[i].Status != positions[j].Status {
			return positions[i].Status == "active"
		}
		return positions[i].StartedAt > positions[j].StartedAt
	})

	return &StakeSummary{
		Address:         addr,
		TotalStakedQCN:  FormatQCN(totalStakedMicro),
		TotalPendingQCN: totalPendingQCN,
		TotalClaimedQCN: FormatQCN(totalClaimedMicro),
		Positions:       positions,
	}, nil
}

func (n *Node) ClaimStakeRewards(addr, positionID string) (*StakePosition, *Transaction, *Block, error) {
	if !pq.IsValidAddress(addr) {
		return nil, nil, nil, errors.New("invalid qcn1 address")
	}

	n.stakeMu.Lock()
	defer n.stakeMu.Unlock()

	now := n.now()
	n.mu.RLock()
	pos := n.stakes[positionID]
	if pos == nil || pos.Address != addr {
		n.mu.RUnlock()
		return nil, nil, nil, errors.New("stake position not found")
	}
	if pos.Status != "active" {
		n.mu.RUnlock()
		return nil, nil, nil, errors.New("stake position is already unstaked")
	}
	pendingMicro, _ := n.computePendingRewardMicro(pos, now)
	if pendingMicro == 0 {
		n.mu.RUnlock()
		return nil, nil, nil, errors.New("no claimable rewards accrued yet; wait a few seconds")
	}
	poolName := pos.PoolName
	vaultAcct := n.accounts[n.stakingVaultKey.Address]
	nonce := vaultAcct.Nonce
	for _, ptx := range n.mempool {
		if ptx.From == n.stakingVaultKey.Address {
			nonce++
		}
	}
	n.mu.RUnlock()

	memo := fmt.Sprintf("Staking Reward Claim (%s)", poolName)
	tx, err := CreateAndSignTx(n.stakingVaultKey, addr, pendingMicro, DefaultTxFee, nonce, memo)
	if err != nil {
		return nil, nil, nil, err
	}
	tx.Type = "stake_reward"

	if err := n.SubmitTx(tx); err != nil {
		return nil, nil, nil, err
	}
	blk, err := n.ProduceBlockFromMempool()
	if err != nil {
		return nil, nil, nil, err
	}

	n.mu.Lock()
	pos.ClaimedRewardMicro += pendingMicro
	pos.ClaimedRewardQCN = FormatQCN(pos.ClaimedRewardMicro)
	pos.LastClaimAt = now.UnixMilli()
	pos.PendingRewardQCN = 0
	cp := *pos
	n.mu.Unlock()

	return &cp, tx.Summary(), blk, nil
}

func (n *Node) Unstake(addr, positionID string) (*StakePosition, *Transaction, *Block, error) {
	if !pq.IsValidAddress(addr) {
		return nil, nil, nil, errors.New("invalid qcn1 address")
	}

	n.stakeMu.Lock()
	defer n.stakeMu.Unlock()

	now := n.now()
	n.mu.RLock()
	pos := n.stakes[positionID]
	if pos == nil || pos.Address != addr {
		n.mu.RUnlock()
		return nil, nil, nil, errors.New("stake position not found")
	}
	if pos.Status != "active" {
		n.mu.RUnlock()
		return nil, nil, nil, errors.New("stake position is already unstaked")
	}
	pendingMicro, _ := n.computePendingRewardMicro(pos, now)
	payoutMicro := pos.AmountMicro + pendingMicro
	poolName := pos.PoolName
	vaultAcct := n.accounts[n.stakingVaultKey.Address]
	nonce := vaultAcct.Nonce
	for _, ptx := range n.mempool {
		if ptx.From == n.stakingVaultKey.Address {
			nonce++
		}
	}
	n.mu.RUnlock()

	memo := fmt.Sprintf("Unstake %s (Principal + %.6f QTM Yield)", poolName, FormatQCN(pendingMicro))
	tx, err := CreateAndSignTx(n.stakingVaultKey, addr, payoutMicro, DefaultTxFee, nonce, memo)
	if err != nil {
		return nil, nil, nil, err
	}
	tx.Type = "unstake"

	if err := n.SubmitTx(tx); err != nil {
		return nil, nil, nil, err
	}
	blk, err := n.ProduceBlockFromMempool()
	if err != nil {
		return nil, nil, nil, err
	}

	n.mu.Lock()
	pos.Status = "unstaked"
	pos.ClaimedRewardMicro += pendingMicro
	pos.ClaimedRewardQCN = FormatQCN(pos.ClaimedRewardMicro)
	pos.LastClaimAt = now.UnixMilli()
	pos.PendingRewardQCN = 0
	pos.UnstakeTxHash = tx.Hash
	if n.totalStakedMicro >= pos.AmountMicro {
		n.totalStakedMicro -= pos.AmountMicro
	}
	cp := *pos
	n.mu.Unlock()

	return &cp, tx.Summary(), blk, nil
}

func (n *Node) CreateStakeSigned(tx *Transaction, poolID string, amountQCN float64) (*StakePosition, *Transaction, *Block, error) {
	pool := n.findStakePool(poolID)
	if pool == nil {
		return nil, nil, nil, fmt.Errorf("unknown stake pool: %s", poolID)
	}
	if amountQCN < pool.MinStakeQCN {
		return nil, nil, nil, fmt.Errorf("minimum stake for %s is %.2f QTM", pool.Name, pool.MinStakeQCN)
	}
	if tx == nil {
		return nil, nil, nil, errors.New("device-signed stake transaction is required")
	}
	amountMicro := uint64(math.Round(amountQCN * float64(MicroQCN)))
	if amountMicro == 0 {
		return nil, nil, nil, errors.New("stake amount too small")
	}
	if tx.To != n.stakingVaultKey.Address {
		return nil, nil, nil, errors.New("signed stake transaction must send to the staking vault address")
	}
	if tx.Amount != amountMicro {
		return nil, nil, nil, errors.New("signed stake transaction amount does not match requested stake amount")
	}
	if tx.Fee < DefaultTxFee {
		return nil, nil, nil, fmt.Errorf("fee too low: minimum %d microQTM", DefaultTxFee)
	}

	n.stakeMu.Lock()
	defer n.stakeMu.Unlock()

	tx.Type = "stake"
	if err := n.SubmitTx(tx); err != nil {
		return nil, nil, nil, err
	}
	blk, err := n.ProduceBlockFromMempool()
	if err != nil {
		return nil, nil, nil, err
	}

	now := n.now()
	n.mu.Lock()
	n.stakeSeq++
	posID := fmt.Sprintf("stk-%d-%d", now.Unix(), n.stakeSeq)
	pos := &StakePosition{
		ID:          posID,
		Address:     tx.From,
		PoolID:      pool.ID,
		PoolName:    pool.Name,
		APY:         pool.APY,
		LockDays:    pool.LockDays,
		AmountMicro: amountMicro,
		AmountQCN:   FormatQCN(amountMicro),
		StartedAt:   now.UnixMilli(),
		UnlocksAt:   now.Add(time.Duration(pool.LockDays) * 24 * time.Hour).UnixMilli(),
		LastClaimAt: now.UnixMilli(),
		Status:      "active",
		StakeTxHash: tx.Hash,
	}
	n.stakes[posID] = pos
	n.userStakes[tx.From] = append(n.userStakes[tx.From], posID)
	n.totalStakedMicro += amountMicro
	cp := *pos
	n.mu.Unlock()

	n.broadcast(Event{Type: "stake", Data: &cp})
	return &cp, tx.Summary(), blk, nil
}
