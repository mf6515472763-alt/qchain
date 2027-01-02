package chain

import (
	"crypto/sha3"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	pq "qchain/internal/crypto"
)

const (
	numValidators    = 4
	numBenchAccounts = 256
)

type Event struct {
	Type string `json:"type"`
	Data any    `json:"data"`
}

type Node struct {
	mu           sync.RWMutex
	benchMu       sync.Mutex
	miningMu        sync.Mutex
	shopMu          sync.Mutex
	refMu           sync.Mutex
	stakeMu         sync.Mutex
	swapMu          sync.Mutex
	startedAt       time.Time
	nowFunc         func() time.Time
	faucetKey       *pq.KeyPair
	miningPoolKey   *pq.KeyPair
	stakingVaultKey *pq.KeyPair
	dexVaultKey     *pq.KeyPair
	validators   []*Validator
	benchSenders []*pq.KeyPair
	benchRecips  []string

	accounts      map[string]*Account
	accountTxs    map[string][]*Transaction
	blocks        []*Block
	blockByHeight map[uint64]*Block
	blockByHash   map[string]*Block
	txs           []*Transaction
	txByHash      map[string]*Transaction
	mempool       []*Transaction
	mempoolHashes   map[string]struct{}
	miners           map[string]*MinerRecord
	totalMinedMicro  uint64
	refCodeToAddr    map[string]string
	referredBy       map[string]string
	referrals        map[string][]ReferralEntry
	shopPurchases    map[string][]ShopPurchase
	stakePools       []*StakePool
	stakes           map[string]*StakePosition
	userStakes       map[string][]string
	stakeSeq         uint64
	totalStakedMicro uint64
	swapPools        []*SwapPool
	tokenBalances    map[string]map[string]float64
	swapHistory      map[string][]*SwapRecord
	swapSeq          uint64
	totalSwaps       uint64

	height             uint64
	totalTxs           uint64
	burnedMicro        uint64
	liveTPS            float64
	peakTPS            float64
	lastBatchVerifyTPS float64
	lastBatchExecTPS   float64
	lastFinalityMs     float64
	finalitySumMs      float64
	finalitySamples    uint64
	lastBlockAt        time.Time
	lastBenchmark      *BenchmarkResult

	subMu       sync.RWMutex
	subscribers map[chan Event]struct{}
	stopCh      chan struct{}
}

func deterministicSeed(label string) [32]byte {
	return sha3.Sum256([]byte("qchain-genesis-v1:" + label))
}

func NewNode() *Node {
	now := time.Now()
	n := &Node{
		startedAt:     now,
		accounts:      make(map[string]*Account, 1024),
		accountTxs:    make(map[string][]*Transaction, 1024),
		blocks:        make([]*Block, 0, MaxBlocksKeep),
		blockByHeight: make(map[uint64]*Block, MaxBlocksKeep),
		blockByHash:   make(map[string]*Block, MaxBlocksKeep),
		txs:           make([]*Transaction, 0, MaxTxsKeep),
		txByHash:      make(map[string]*Transaction, MaxTxsKeep),
		mempool:       make([]*Transaction, 0, 1024),
		mempoolHashes: make(map[string]struct{}, 1024),
		miners:        make(map[string]*MinerRecord, 256),
		refCodeToAddr: make(map[string]string, 256),
		referredBy:    make(map[string]string, 256),
		referrals:     make(map[string][]ReferralEntry, 256),
		shopPurchases: make(map[string][]ShopPurchase, 256),
		stakePools:    defaultStakePools(),
		stakes:        make(map[string]*StakePosition, 256),
		userStakes:    make(map[string][]string, 256),
		swapPools:     defaultSwapPools(),
		tokenBalances: make(map[string]map[string]float64, 256),
		swapHistory:   make(map[string][]*SwapRecord, 256),
		subscribers:   make(map[chan Event]struct{}),
		stopCh:        make(chan struct{}),
		lastBlockAt:   now,
	}

	// 1. Genesis Faucet / Treasury, Mobile Mining Pool, Staking Vault & DEX AMM keypairs
	n.faucetKey = pq.KeyPairFromSeed(deterministicSeed("faucet-treasury"))
	n.miningPoolKey = pq.KeyPairFromSeed(deterministicSeed("mobile-mining-pool"))
	n.stakingVaultKey = pq.KeyPairFromSeed(deterministicSeed("staking-vault"))
	n.dexVaultKey = pq.KeyPairFromSeed(deterministicSeed("quantum-dex-amm"))

	// 2. 4 Active BFT Validators with real ML-DSA-65 keys
	valNames := []string{"QChain-Val-Alpha", "QChain-Val-Beta", "QChain-Val-Gamma", "QChain-Val-Delta"}
	const validatorStake = 25_000_000 * MicroQCN // 25M QCN each = 100M QCN total
	n.validators = make([]*Validator, numValidators)
	for i := 0; i < numValidators; i++ {
		kp := pq.KeyPairFromSeed(deterministicSeed(fmt.Sprintf("validator-%d", i+1)))
		v := &Validator{
			ID:       fmt.Sprintf("qcn-val-%d", i+1),
			Name:     valNames[i],
			Address:  kp.Address,
			StakeQCN: FormatQCN(validatorStake),
			Active:   true,
			KeyPair:  kp,
		}
		n.validators[i] = v
		n.accounts[kp.Address] = &Account{
			Address:    kp.Address,
			Balance:    validatorStake,
			BalanceQCN: FormatQCN(validatorStake),
		}
	}

	// 3. 256 Pre-funded Benchmark Accounts for conflict-free parallel stress tests
	const benchAlloc = 100_000 * MicroQCN // 100k QCN each = 25.6M QCN total
	n.benchSenders = make([]*pq.KeyPair, numBenchAccounts)
	n.benchRecips = make([]string, numBenchAccounts)
	for i := 0; i < numBenchAccounts; i++ {
		skp := pq.KeyPairFromSeed(deterministicSeed(fmt.Sprintf("bench-sender-%d", i)))
		rkp := pq.KeyPairFromSeed(deterministicSeed(fmt.Sprintf("bench-recip-%d", i)))
		n.benchSenders[i] = skp
		n.benchRecips[i] = rkp.Address
		n.accounts[skp.Address] = &Account{
			Address:    skp.Address,
			Balance:    benchAlloc,
			BalanceQCN: FormatQCN(benchAlloc),
		}
		n.accounts[rkp.Address] = &Account{
			Address:    rkp.Address,
			Balance:    0,
			BalanceQCN: 0,
		}
	}

	// 4. Mobile Mining Pool (400M QCN), Staking Vault (50M QCN), DEX AMM (50M QCN) + Remaining Genesis Supply to Faucet Treasury (exact 1B QCN)
	n.accounts[n.miningPoolKey.Address] = &Account{
		Address:    n.miningPoolKey.Address,
		Balance:    MiningPoolSupply,
		BalanceQCN: FormatQCN(MiningPoolSupply),
	}
	n.accounts[n.stakingVaultKey.Address] = &Account{
		Address:    n.stakingVaultKey.Address,
		Balance:    StakingVaultSupply,
		BalanceQCN: FormatQCN(StakingVaultSupply),
	}
	n.accounts[n.dexVaultKey.Address] = &Account{
		Address:    n.dexVaultKey.Address,
		Balance:    DexVaultSupply,
		BalanceQCN: FormatQCN(DexVaultSupply),
	}
	treasuryBalance := GenesisSupply - MiningPoolSupply - StakingVaultSupply - DexVaultSupply - uint64(numValidators)*validatorStake - uint64(numBenchAccounts)*benchAlloc
	n.accounts[n.faucetKey.Address] = &Account{
		Address:    n.faucetKey.Address,
		Balance:    treasuryBalance,
		BalanceQCN: FormatQCN(treasuryBalance),
	}

	// 5. Commit Genesis Block #0 with 4-validator ML-DSA-65 quorum attestation
	genesisHash := pq.Hash256([]byte("qchain-genesis-block-0"), []byte(n.faucetKey.Address))
	atts, quorum := n.attestBlockParallel(genesisHash[:])
	genesis := &Block{
		Height:          0,
		Hash:            hex.EncodeToString(genesisHash[:]),
		PrevHash:        strings.Repeat("0", 64),
		MerkleRoot:      strings.Repeat("0", 64),
		Timestamp:       now.UnixMilli(),
		Proposer:        n.validators[0].Name,
		ProposerAddr:    n.validators[0].Address,
		TxCount:         0,
		TxHashes:        []string{},
		FinalityMs:      0.8,
		QuorumCount:     quorum,
		TotalValidators: len(n.validators),
		Attestations:    atts,
		Finalized:       quorum >= 3,
	}
	n.storeBlockLocked(genesis)
	n.lastFinalityMs = genesis.FinalityMs
	n.finalitySumMs = genesis.FinalityMs
	n.finalitySamples = 1
	return n
}

func (n *Node) Start() {
	go n.blockLoop()
}

func (n *Node) Stop() {
	close(n.stopCh)
}

func (n *Node) blockLoop() {
	ticker := time.NewTicker(300 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-n.stopCh:
			return
		case <-ticker.C:
			n.mu.RLock()
			pending := len(n.mempool)
			idleFor := time.Since(n.lastBlockAt)
			n.mu.RUnlock()

			if pending > 0 || idleFor >= 2500*time.Millisecond {
				_, _ = n.ProduceBlockFromMempool()
			}
		}
	}
}

func (n *Node) Subscribe() chan Event {
	ch := make(chan Event, 32)
	n.subMu.Lock()
	n.subscribers[ch] = struct{}{}
	n.subMu.Unlock()
	return ch
}

func (n *Node) Unsubscribe(ch chan Event) {
	n.subMu.Lock()
	delete(n.subscribers, ch)
	n.subMu.Unlock()
	close(ch)
}

func (n *Node) broadcast(ev Event) {
	n.subMu.RLock()
	defer n.subMu.RUnlock()
	for ch := range n.subscribers {
		select {
		case ch <- ev:
		default:
		}
	}
}

func (n *Node) FaucetAddress() string {
	return n.faucetKey.Address
}

func (n *Node) StakingVaultAddress() string {
	return n.stakingVaultKey.Address
}

func (n *Node) DexVaultAddress() string {
	return n.dexVaultKey.Address
}

func (n *Node) SendSignedTx(tx *Transaction) (*Transaction, *Block, error) {
	if tx == nil {
		return nil, nil, errors.New("signed transaction is required")
	}
	if tx.Amount == 0 {
		return nil, nil, errors.New("amount must be greater than 0")
	}
	if !pq.IsValidAddress(tx.To) {
		return nil, nil, errors.New("invalid recipient qcn1 address")
	}
	if tx.Fee < DefaultTxFee {
		return nil, nil, fmt.Errorf("fee too low: minimum %d microQTM", DefaultTxFee)
	}
	tx.Type = "transfer"
	if err := n.SubmitTx(tx); err != nil {
		return nil, nil, err
	}
	blk, err := n.ProduceBlockFromMempool()
	return tx.Summary(), blk, err
}

func (n *Node) GetAccount(addr string) (*Account, []*Transaction) {
	n.mu.RLock()
	defer n.mu.RUnlock()
	acct, ok := n.accounts[addr]
	if !ok {
		return &Account{Address: addr}, []*Transaction{}
	}
	cp := *acct
	cp.BalanceQCN = FormatQCN(cp.Balance)
	hist := n.accountTxs[addr]
	out := make([]*Transaction, 0, len(hist))
	for i := len(hist) - 1; i >= 0 && len(out) < 25; i-- {
		out = append(out, hist[i].Summary())
	}
	return &cp, out
}

func (n *Node) GetStats() NetworkStats {
	n.mu.RLock()
	defer n.mu.RUnlock()

	vals := make([]Validator, len(n.validators))
	for i, v := range n.validators {
		vals[i] = *v
	}
	avgFin := 0.0
	if n.finalitySamples > 0 {
		avgFin = n.finalitySumMs / float64(n.finalitySamples)
	}
	circ := GenesisSupply - n.burnedMicro
	return NetworkStats{
		ChainName:          "QChain Testnet",
		Symbol:             CoinSymbol,
		Version:            "1.1.0",
		CryptoSpec:         pq.CryptoStandard,
		HashSpec:           pq.HashStandard,
		PubKeyBytes:        pq.PublicKeySize,
		SignatureBytes:     pq.SignatureSize,
		BlockHeight:        n.height,
		TotalTxs:           n.totalTxs,
		LiveTPS:            math.Round(n.liveTPS*10) / 10,
		PeakTPS:            math.Round(n.peakTPS*10) / 10,
		LastBatchVerifyTPS: math.Round(n.lastBatchVerifyTPS*10) / 10,
		LastBatchExecTPS:   math.Round(n.lastBatchExecTPS*10) / 10,
		AvgFinalityMs:      math.Round(avgFin*100) / 100,
		LastFinalityMs:     math.Round(n.lastFinalityMs*100) / 100,
		ActiveValidators:   len(n.validators),
		Validators:         vals,
		TotalSupplyQCN:     FormatQCN(GenesisSupply),
		CirculatingQCN:     FormatQCN(circ),
		BurnedQCN:          FormatQCN(n.burnedMicro),
		MempoolSize:        len(n.mempool),
		CPUCores:           runtime.NumCPU(),
		FaucetAddress:      n.faucetKey.Address,
		MiningPoolAddress:  n.miningPoolKey.Address,
		TotalMiners:        len(n.miners),
		ActiveMinersToday:  n.countActiveMinersUnlocked(),
		TotalMinedQCN:      FormatQCN(n.totalMinedMicro),
		TotalStakedQCN:     FormatQCN(n.totalStakedMicro),
		TotalSwaps:         n.totalSwaps,
		UptimeSec:          int64(time.Since(n.startedAt).Seconds()),
		LastBenchmark:      n.lastBenchmark,
	}
}

func (n *Node) GetRecentBlocks(limit int) []*Block {
	n.mu.RLock()
	defer n.mu.RUnlock()
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	count := len(n.blocks)
	if count > limit {
		count = limit
	}
	out := make([]*Block, 0, count)
	for i := len(n.blocks) - 1; i >= len(n.blocks)-count; i-- {
		out = append(out, n.blocks[i])
	}
	return out
}

func (n *Node) GetBlock(id string) (*Block, []*Transaction, bool) {
	n.mu.RLock()
	defer n.mu.RUnlock()
	var b *Block
	if h, err := strconv.ParseUint(id, 10, 64); err == nil {
		b = n.blockByHeight[h]
	} else {
		b = n.blockByHash[strings.ToLower(strings.TrimPrefix(id, "0x"))]
	}
	if b == nil {
		return nil, nil, false
	}
	txs := make([]*Transaction, 0, len(b.TxHashes))
	for _, th := range b.TxHashes {
		if tx, ok := n.txByHash[th]; ok {
			txs = append(txs, tx.Summary())
		}
	}
	return b, txs, true
}

func (n *Node) GetRecentTxs(limit int) []*Transaction {
	n.mu.RLock()
	defer n.mu.RUnlock()
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	count := len(n.txs)
	if count > limit {
		count = limit
	}
	out := make([]*Transaction, 0, count)
	for i := len(n.txs) - 1; i >= len(n.txs)-count; i-- {
		out = append(out, n.txs[i].Summary())
	}
	return out
}

func (n *Node) GetTx(hash string) (*Transaction, bool) {
	n.mu.RLock()
	defer n.mu.RUnlock()
	tx, ok := n.txByHash[strings.ToLower(strings.TrimPrefix(hash, "0x"))]
	if !ok {
		return nil, false
	}
	cp := *tx
	cp.PopulateDisplayFields()
	return &cp, true
}

func hydrateTxBytes(tx *Transaction) error {
	if len(tx.pubBytes) == 0 {
		b, err := hex.DecodeString(strings.TrimPrefix(tx.PubKeyHex, "0x"))
		if err != nil {
			return errors.New("invalid public key hex")
		}
		tx.pubBytes = b
	}
	if len(tx.sigBytes) == 0 {
		b, err := hex.DecodeString(strings.TrimPrefix(tx.SignatureHex, "0x"))
		if err != nil {
			return errors.New("invalid signature hex")
		}
		tx.sigBytes = b
	}
	h := tx.ComputeHash()
	tx.hashRaw = h
	tx.Hash = hex.EncodeToString(h[:])
	tx.PopulateDisplayFields()
	return nil
}

func verifySingleTx(tx *Transaction) bool {
	if !pq.IsValidAddress(tx.From) || !pq.IsValidAddress(tx.To) {
		return false
	}
	if tx.Amount == 0 {
		return false
	}
	if err := hydrateTxBytes(tx); err != nil {
		return false
	}
	if pq.DeriveAddress(tx.pubBytes) != tx.From {
		return false
	}
	return pq.VerifyTx(tx.pubBytes, tx.SigningBytes(), tx.sigBytes)
}

func (n *Node) SubmitTx(tx *Transaction) error {
	if !verifySingleTx(tx) {
		return errors.New("ML-DSA-65 signature or address verification failed")
	}
	tx.Verified = true

	n.mu.Lock()
	defer n.mu.Unlock()

	if _, exists := n.mempoolHashes[tx.Hash]; exists {
		return errors.New("duplicate transaction in mempool")
	}
	if _, exists := n.txByHash[tx.Hash]; exists {
		return errors.New("transaction already committed")
	}
	acct, ok := n.accounts[tx.From]
	if !ok {
		return errors.New("sender account has 0 QTM balance")
	}
	// Check pending nonce in mempool for this sender
	expectedNonce := acct.Nonce
	pendingSpend := uint64(0)
	for _, ptx := range n.mempool {
		if ptx.From == tx.From {
			expectedNonce++
			pendingSpend += ptx.Amount + ptx.Fee
		}
	}
	if tx.Nonce != expectedNonce {
		return fmt.Errorf("invalid nonce: got %d, expected %d", tx.Nonce, expectedNonce)
	}
	if acct.Balance < pendingSpend+tx.Amount+tx.Fee {
		return fmt.Errorf("insufficient balance: need %.6f QTM", FormatQCN(pendingSpend+tx.Amount+tx.Fee))
	}

	tx.Status = "pending"
	n.mempool = append(n.mempool, tx)
	n.mempoolHashes[tx.Hash] = struct{}{}
	return nil
}

func (n *Node) FaucetClaim(toAddr string) (*Transaction, *Block, error) {
	if !pq.IsValidAddress(toAddr) {
		return nil, nil, errors.New("invalid qcn1 address")
	}
	n.mu.RLock()
	faucetAcct := n.accounts[n.faucetKey.Address]
	nonce := faucetAcct.Nonce
	for _, ptx := range n.mempool {
		if ptx.From == n.faucetKey.Address {
			nonce++
		}
	}
	n.mu.RUnlock()

	tx, err := CreateAndSignTx(n.faucetKey, toAddr, FaucetAmount, DefaultTxFee, nonce, "QChain Testnet Faucet")
	if err != nil {
		return nil, nil, err
	}
	tx.Type = "faucet"
	if err := n.SubmitTx(tx); err != nil {
		return nil, nil, err
	}
	blk, err := n.ProduceBlockFromMempool()
	return tx.Summary(), blk, err
}

func (n *Node) SendFromPrivKey(privHex, toAddr string, amountQCN float64, memo string) (*Transaction, *Block, error) {
	if amountQCN <= 0 {
		return nil, nil, errors.New("amount must be greater than 0")
	}
	if !pq.IsValidAddress(toAddr) {
		return nil, nil, errors.New("invalid recipient qcn1 address")
	}
	kp, err := pq.KeyPairFromPrivHex(privHex)
	if err != nil {
		return nil, nil, err
	}
	amountMicro := uint64(math.Round(amountQCN * float64(MicroQCN)))
	if amountMicro == 0 {
		return nil, nil, errors.New("amount too small")
	}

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

	tx, err := CreateAndSignTx(kp, toAddr, amountMicro, DefaultTxFee, nonce, memo)
	if err != nil {
		return nil, nil, err
	}
	tx.Type = "transfer"
	if err := n.SubmitTx(tx); err != nil {
		return nil, nil, err
	}
	blk, err := n.ProduceBlockFromMempool()
	return tx.Summary(), blk, err
}

// ProduceBlockFromMempool drains up to MaxTxPerBlock transactions from mempool and finalizes a block.
func (n *Node) ProduceBlockFromMempool() (*Block, error) {
	n.mu.Lock()
	take := len(n.mempool)
	if take > MaxTxPerBlock {
		take = MaxTxPerBlock
	}
	batch := make([]*Transaction, take)
	copy(batch, n.mempool[:take])
	n.mempool = n.mempool[take:]
	for _, tx := range batch {
		delete(n.mempoolHashes, tx.Hash)
	}
	n.mu.Unlock()

	return n.commitBatchAsBlock(batch, false)
}

func verifyTransactionsParallel(txs []*Transaction) ([]bool, float64) {
	start := time.Now()
	valid := make([]bool, len(txs))
	if len(txs) == 0 {
		return valid, 0
	}
	workers := runtime.NumCPU()
	if workers > len(txs) {
		workers = len(txs)
	}
	var wg sync.WaitGroup
	chunk := (len(txs) + workers - 1) / workers
	for w := 0; w < workers; w++ {
		lo := w * chunk
		if lo >= len(txs) {
			break
		}
		hi := lo + chunk
		if hi > len(txs) {
			hi = len(txs)
		}
		wg.Add(1)
		go func(startIdx, endIdx int) {
			defer wg.Done()
			for i := startIdx; i < endIdx; i++ {
				if verifySingleTx(txs[i]) {
					txs[i].Verified = true
					valid[i] = true
				}
			}
		}(lo, hi)
	}
	wg.Wait()
	return valid, float64(time.Since(start).Microseconds()) / 1000.0
}

// partitionConflictFreeWaves groups transactions into waves where no two txs in a wave share a sender or recipient.
func partitionConflictFreeWaves(txs []*Transaction) [][]*Transaction {
	if len(txs) == 0 {
		return nil
	}
	var waves [][]*Transaction
	remaining := txs
	for len(remaining) > 0 {
		wave := make([]*Transaction, 0, len(remaining))
		next := make([]*Transaction, 0)
		touched := make(map[string]struct{}, len(remaining)*2)
		for _, tx := range remaining {
			_, fromBusy := touched[tx.From]
			_, toBusy := touched[tx.To]
			if fromBusy || toBusy {
				next = append(next, tx)
				continue
			}
			touched[tx.From] = struct{}{}
			touched[tx.To] = struct{}{}
			wave = append(wave, tx)
		}
		waves = append(waves, wave)
		remaining = next
	}
	return waves
}

func (n *Node) attestBlockParallel(blockHash []byte) ([]Attestation, int) {
	atts := make([]Attestation, len(n.validators))
	var quorum atomic.Int32
	var wg sync.WaitGroup
	for i, val := range n.validators {
		wg.Add(1)
		go func(idx int, v *Validator) {
			defer wg.Done()
			sig, err := pq.SignAttestation(v.KeyPair.PrivateKey, blockHash)
			if err != nil {
				return
			}
			if !pq.VerifyAttestation(v.KeyPair.PublicKey, blockHash, sig) {
				return
			}
			sigHex := hex.EncodeToString(sig)
			atts[idx] = Attestation{
				ValidatorID:   v.ID,
				ValidatorName: v.Name,
				ValidatorAddr: v.Address,
				SigSnippet:    sigHex[:16] + "..." + sigHex[len(sigHex)-8:],
				Timestamp:     time.Now().UnixMilli(),
			}
			quorum.Add(1)
		}(i, val)
	}
	wg.Wait()
	return atts, int(quorum.Load())
}

func (n *Node) commitBatchAsBlock(batch []*Transaction, alreadyVerified bool) (*Block, error) {
	blockStart := time.Now()

	// Phase 1: Parallel ML-DSA-65 signature verification across all CPU cores
	var verifyMs float64
	verifiedTxs := make([]*Transaction, 0, len(batch))
	if len(batch) > 0 {
		if alreadyVerified {
			verifiedTxs = batch
		} else {
			flags, vms := verifyTransactionsParallel(batch)
			verifyMs = vms
			for i, ok := range flags {
				if ok {
					verifiedTxs = append(verifiedTxs, batch[i])
				}
			}
		}
	}

	// Phase 2: Conflict-free parallel execution under state lock
	n.mu.Lock()
	execStart := time.Now()
	nextHeight := n.height + 1
	proposer := n.validators[int(nextHeight)%len(n.validators)]

	waves := partitionConflictFreeWaves(verifiedTxs)
	committed := make([]*Transaction, 0, len(verifiedTxs))
	var totalFeesMicro uint64

	workers := runtime.NumCPU()
	for _, wave := range waves {
		// Pre-resolve account pointers so parallel workers never mutate the map
		type pair struct {
			tx   *Transaction
			from *Account
			to   *Account
			ok   bool
		}
		pairs := make([]pair, len(wave))
		for i, tx := range wave {
			fromAcct := n.accounts[tx.From]
			toAcct := n.accounts[tx.To]
			if toAcct == nil {
				toAcct = &Account{Address: tx.To}
				n.accounts[tx.To] = toAcct
			}
			pairs[i] = pair{tx: tx, from: fromAcct, to: toAcct}
		}

		// Execute wave concurrently across CPU cores
		if len(pairs) >= 16 && workers > 1 {
			var wg sync.WaitGroup
			chunk := (len(pairs) + workers - 1) / workers
			for w := 0; w < workers; w++ {
				lo := w * chunk
				if lo >= len(pairs) {
					break
				}
				hi := lo + chunk
				if hi > len(pairs) {
					hi = len(pairs)
				}
				wg.Add(1)
				go func(s, e int) {
					defer wg.Done()
					for i := s; i < e; i++ {
						p := &pairs[i]
						if p.from == nil || p.from.Nonce != p.tx.Nonce {
							continue
						}
						totalCost := p.tx.Amount + p.tx.Fee
						if p.from.Balance < totalCost {
							continue
						}
						p.from.Balance -= totalCost
						p.from.BalanceQCN = FormatQCN(p.from.Balance)
						p.from.Nonce++
						p.from.TxCount++
						p.to.Balance += p.tx.Amount
						p.to.BalanceQCN = FormatQCN(p.to.Balance)
						p.to.TxCount++
						p.tx.BlockHeight = nextHeight
						p.tx.Status = "finalized"
						p.ok = true
					}
				}(lo, hi)
			}
			wg.Wait()
		} else {
			for i := range pairs {
				p := &pairs[i]
				if p.from == nil || p.from.Nonce != p.tx.Nonce {
					continue
				}
				totalCost := p.tx.Amount + p.tx.Fee
				if p.from.Balance < totalCost {
					continue
				}
				p.from.Balance -= totalCost
				p.from.BalanceQCN = FormatQCN(p.from.Balance)
				p.from.Nonce++
				p.from.TxCount++
				p.to.Balance += p.tx.Amount
				p.to.BalanceQCN = FormatQCN(p.to.Balance)
				p.to.TxCount++
				p.tx.BlockHeight = nextHeight
				p.tx.Status = "finalized"
				p.ok = true
			}
		}

		for i := range pairs {
			if pairs[i].ok {
				committed = append(committed, pairs[i].tx)
				totalFeesMicro += pairs[i].tx.Fee
			}
		}
	}

	// Fee burning (50%) & validator reward (50%)
	burnedMicro := totalFeesMicro / 2
	rewardMicro := totalFeesMicro - burnedMicro
	n.burnedMicro += burnedMicro
	if rewardMicro > 0 {
		propAcct := n.accounts[proposer.Address]
		propAcct.Balance += rewardMicro
		propAcct.BalanceQCN = FormatQCN(propAcct.Balance)
	}
	proposer.BlocksProposed++

	// Phase 3: SHA3-256 Merkle root & block hash
	txRawHashes := make([][32]byte, len(committed))
	txHashStrs := make([]string, len(committed))
	for i, tx := range committed {
		txRawHashes[i] = tx.hashRaw
		txHashStrs[i] = tx.Hash
	}
	merkleRoot := pq.ComputeMerkleRoot(txRawHashes)
	prevHash := n.blocks[len(n.blocks)-1].Hash
	nowMs := time.Now().UnixMilli()

	var heightBuf [8]byte
	binary.BigEndian.PutUint64(heightBuf[:], nextHeight)
	var tsBuf [8]byte
	binary.BigEndian.PutUint64(tsBuf[:], uint64(nowMs))
	blockHashRaw := pq.Hash256(heightBuf[:], []byte(prevHash), merkleRoot[:], tsBuf[:], []byte(proposer.Address))
	execMs := float64(time.Since(execStart).Microseconds()) / 1000.0

	// Phase 4: Multi-validator ML-DSA-65 BFT quorum attestation (parallel)
	atts, quorum := n.attestBlockParallel(blockHashRaw[:])
	finalityMs := float64(time.Since(blockStart).Microseconds()) / 1000.0

	blockTPS := 0.0
	if len(committed) > 0 && finalityMs > 0 {
		blockTPS = float64(len(committed)) / (finalityMs / 1000.0)
	}

	blk := &Block{
		Height:          nextHeight,
		Hash:            hex.EncodeToString(blockHashRaw[:]),
		PrevHash:        prevHash,
		MerkleRoot:      hex.EncodeToString(merkleRoot[:]),
		Timestamp:       nowMs,
		Proposer:        proposer.Name,
		ProposerAddr:    proposer.Address,
		TxCount:         len(committed),
		TxHashes:        txHashStrs,
		TotalFeesQCN:    FormatQCN(totalFeesMicro),
		BurnedFeesQCN:   FormatQCN(burnedMicro),
		RewardQCN:       FormatQCN(rewardMicro),
		VerifyMs:        math.Round(verifyMs*100) / 100,
		ExecMs:          math.Round(execMs*100) / 100,
		FinalityMs:      math.Round(finalityMs*100) / 100,
		TPS:             math.Round(blockTPS*10) / 10,
		QuorumCount:     quorum,
		TotalValidators: len(n.validators),
		Attestations:    atts,
		Finalized:       quorum >= 3,
	}

	n.height = nextHeight
	n.totalTxs += uint64(len(committed))
	n.lastBlockAt = time.Now()
	n.lastFinalityMs = finalityMs
	n.finalitySumMs += finalityMs
	n.finalitySamples++

	if len(committed) > 0 {
		n.liveTPS = blockTPS
		if blockTPS > n.peakTPS {
			n.peakTPS = blockTPS
		}
		if verifyMs > 0 {
			n.lastBatchVerifyTPS = float64(len(committed)) / (verifyMs / 1000.0)
		}
		if execMs > 0 {
			n.lastBatchExecTPS = float64(len(committed)) / (execMs / 1000.0)
		}
	} else {
		// Gentle decay on idle heartbeat blocks
		n.liveTPS = n.liveTPS * 0.7
		if n.liveTPS < 0.5 {
			n.liveTPS = 0
		}
	}

	n.storeBlockLocked(blk)
	// Store committed txs (keep bounded ring for memory safety)
	for _, tx := range committed {
		n.storeTxLocked(tx)
	}
	stats := n.getStatsUnlocked()
	n.mu.Unlock()

	n.broadcast(Event{
		Type: "block",
		Data: map[string]any{
			"block": blk,
			"stats": stats,
		},
	})
	return blk, nil
}

func (n *Node) getStatsUnlocked() NetworkStats {
	vals := make([]Validator, len(n.validators))
	for i, v := range n.validators {
		vals[i] = *v
	}
	avgFin := 0.0
	if n.finalitySamples > 0 {
		avgFin = n.finalitySumMs / float64(n.finalitySamples)
	}
	return NetworkStats{
		ChainName:          "QChain Testnet",
		Symbol:             CoinSymbol,
		CryptoSpec:         pq.CryptoStandard,
		HashSpec:           pq.HashStandard,
		PubKeyBytes:        pq.PublicKeySize,
		SignatureBytes:     pq.SignatureSize,
		BlockHeight:        n.height,
		TotalTxs:           n.totalTxs,
		LiveTPS:            math.Round(n.liveTPS*10) / 10,
		PeakTPS:            math.Round(n.peakTPS*10) / 10,
		LastBatchVerifyTPS: math.Round(n.lastBatchVerifyTPS*10) / 10,
		LastBatchExecTPS:   math.Round(n.lastBatchExecTPS*10) / 10,
		AvgFinalityMs:      math.Round(avgFin*100) / 100,
		LastFinalityMs:     math.Round(n.lastFinalityMs*100) / 100,
		ActiveValidators:   len(n.validators),
		Validators:         vals,
		TotalSupplyQCN:     FormatQCN(GenesisSupply),
		CirculatingQCN:     FormatQCN(GenesisSupply - n.burnedMicro),
		BurnedQCN:          FormatQCN(n.burnedMicro),
		MempoolSize:        len(n.mempool),
		CPUCores:           runtime.NumCPU(),
		FaucetAddress:      n.faucetKey.Address,
		UptimeSec:          int64(time.Since(n.startedAt).Seconds()),
		LastBenchmark:      n.lastBenchmark,
	}
}

func (n *Node) storeBlockLocked(b *Block) {
	n.blocks = append(n.blocks, b)
	n.blockByHeight[b.Height] = b
	n.blockByHash[b.Hash] = b
	if len(n.blocks) > MaxBlocksKeep {
		evict := n.blocks[0]
		n.blocks = n.blocks[1:]
		delete(n.blockByHeight, evict.Height)
		delete(n.blockByHash, evict.Hash)
	}
}

func (n *Node) storeTxLocked(tx *Transaction) {
	n.txs = append(n.txs, tx)
	n.txByHash[tx.Hash] = tx

	// Keep per-account history bounded (last 30 txs)
	appendHist := func(addr string) {
		h := append(n.accountTxs[addr], tx)
		if len(h) > 30 {
			h = h[len(h)-30:]
		}
		n.accountTxs[addr] = h
	}
	appendHist(tx.From)
	if tx.To != tx.From {
		appendHist(tx.To)
	}

	if len(n.txs) > MaxTxsKeep {
		evict := n.txs[0]
		n.txs = n.txs[1:]
		delete(n.txByHash, evict.Hash)
	}
}

// RunBenchmark generates, signs, verifies, executes, and finalizes count real ML-DSA-65 transactions in parallel.
func (n *Node) RunBenchmark(count int) (*BenchmarkResult, error) {
	if count < 100 {
		count = 100
	}
	if count > 20000 {
		count = 20000
	}

	n.benchMu.Lock()
	defer n.benchMu.Unlock()

	// Snapshot current nonces of all 256 benchmark sender accounts
	n.mu.RLock()
	baseNonces := make([]uint64, numBenchAccounts)
	for i, kp := range n.benchSenders {
		if acct := n.accounts[kp.Address]; acct != nil {
			baseNonces[i] = acct.Nonce
		}
	}
	n.mu.RUnlock()

	// Step 1: Pre-sign count real ML-DSA-65 transactions in parallel across all CPU cores
	signStart := time.Now()
	allTxs := make([]*Transaction, count)
	workers := runtime.NumCPU()
	var wg sync.WaitGroup
	// Assign transactions round-robin across 256 senders so each wave of 256 is 100% conflict-free
	perSender := make([][]int, numBenchAccounts)
	for idx := 0; idx < count; idx++ {
		s := idx % numBenchAccounts
		perSender[s] = append(perSender[s], idx)
	}

	senderChunk := (numBenchAccounts + workers - 1) / workers
	for w := 0; w < workers; w++ {
		lo := w * senderChunk
		if lo >= numBenchAccounts {
			break
		}
		hi := lo + senderChunk
		if hi > numBenchAccounts {
			hi = numBenchAccounts
		}
		wg.Add(1)
		go func(sLo, sHi int) {
			defer wg.Done()
			for s := sLo; s < sHi; s++ {
				kp := n.benchSenders[s]
				recip := n.benchRecips[s]
				nonce := baseNonces[s]
				for _, txIdx := range perSender[s] {
					tx, err := CreateAndSignTx(kp, recip, 10_000, DefaultTxFee, nonce, "QChain PQ Stress Test")
					if err == nil {
						allTxs[txIdx] = tx
					}
					nonce++
				}
			}
		}(lo, hi)
	}
	wg.Wait()
	signMs := float64(time.Since(signStart).Microseconds()) / 1000.0

	// Filter non-nil just in case
	cleanTxs := make([]*Transaction, 0, count)
	for _, tx := range allTxs {
		if tx != nil {
			cleanTxs = append(cleanTxs, tx)
		}
	}

	// Step 2: Commit in sub-second parallel blocks (up to 2,500 txs per block)
	const benchBlockSize = 2500
	e2eStart := time.Now()
	var totalVerifyMs, totalExecMs, totalFinalityMs float64
	committedTotal := 0
	blocksProduced := 0

	for offset := 0; offset < len(cleanTxs); offset += benchBlockSize {
		end := offset + benchBlockSize
		if end > len(cleanTxs) {
			end = len(cleanTxs)
		}
		chunk := cleanTxs[offset:end]
		blk, err := n.commitBatchAsBlock(chunk, false)
		if err != nil {
			return nil, err
		}
		blocksProduced++
		committedTotal += blk.TxCount
		totalVerifyMs += blk.VerifyMs
		totalExecMs += blk.ExecMs
		totalFinalityMs += blk.FinalityMs
	}
	e2eMs := float64(time.Since(e2eStart).Microseconds()) / 1000.0

	calcTPS := func(nTx int, ms float64) float64 {
		if ms <= 0 {
			return 0
		}
		return math.Round((float64(nTx)/(ms/1000.0))*10) / 10
	}

	avgFin := 0.0
	if blocksProduced > 0 {
		avgFin = math.Round((totalFinalityMs/float64(blocksProduced))*100) / 100
	}

	res := &BenchmarkResult{
		TxCount:        len(cleanTxs),
		CommittedTxs:   committedTotal,
		RejectedTxs:    len(cleanTxs) - committedTotal,
		BlocksProduced: blocksProduced,
		CPUCores:       runtime.NumCPU(),
		SignMs:         math.Round(signMs*100) / 100,
		SignTPS:        calcTPS(len(cleanTxs), signMs),
		VerifyMs:       math.Round(totalVerifyMs*100) / 100,
		SigVerifyTPS:   calcTPS(committedTotal, totalVerifyMs),
		ExecMs:         math.Round(totalExecMs*100) / 100,
		ExecTPS:        calcTPS(committedTotal, totalExecMs),
		FinalityMs:     math.Round(totalFinalityMs*100) / 100,
		AvgFinalityMs:  avgFin,
		EndToEndMs:     math.Round(e2eMs*100) / 100,
		EndToEndTPS:    calcTPS(committedTotal, e2eMs),
		CryptoSpec:     pq.CryptoStandard,
		Timestamp:      time.Now().UnixMilli(),
	}

	n.mu.Lock()
	n.lastBenchmark = res
	n.mu.Unlock()
	n.broadcast(Event{Type: "benchmark", Data: res})
	return res, nil
}

// VerifyBlockMerkleIntegrity independently recomputes a block's Merkle root from its transactions.
func (n *Node) VerifyBlockMerkleIntegrity(height uint64) bool {
	n.mu.RLock()
	defer n.mu.RUnlock()
	blk := n.blockByHeight[height]
	if blk == nil {
		return false
	}
	if len(blk.TxHashes) == 0 {
		return blk.MerkleRoot == strings.Repeat("0", 64)
	}
	hashes := make([][32]byte, len(blk.TxHashes))
	for i, hs := range blk.TxHashes {
		raw, err := hex.DecodeString(hs)
		if err != nil || len(raw) != 32 {
			return false
		}
		copy(hashes[i][:], raw)
	}
	recomputed := pq.ComputeMerkleRoot(hashes)
	return hex.EncodeToString(recomputed[:]) == blk.MerkleRoot
}

// Suppress unused sort import if needed
var _ = sort.Slice

func (n *Node) countActiveMinersUnlocked() int {
	cutoff := n.now().Add(-24 * time.Hour).UnixMilli()
	active := 0
	for _, r := range n.miners {
		if r.LastClaimAt >= cutoff {
			active++
		}
	}
	return active
}
