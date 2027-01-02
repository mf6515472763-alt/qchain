package chain

import (
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"time"

	pq "qchain/internal/crypto"
)

const (
	MicroQCN             uint64        = 1_000_000 // 1 QCN = 1,000,000 uQCN
	GenesisSupply        uint64        = 10_000_000_000 * MicroQCN // 10,000,000,000 QTM (10B fixed cap)
	DefaultTxFee         uint64        = 1_000 // 0.001 QCN
	FaucetAmount         uint64        = 1_000 * MicroQCN
	MiningPoolSupply     uint64        = 4_000_000_000 * MicroQCN // 40% of 10B QTM fixed supply
	StakingVaultSupply   uint64        = 500_000_000 * MicroQCN // 5% Staking Yield Reserve (part of 25% Ecosystem)
	DexVaultSupply       uint64        = 500_000_000 * MicroQCN // 5% Quantum AMM Liquidity Reserve (part of 20% Liquidity)
	MiningBaseReward     uint64        = 10 * MicroQCN          // 10 QCN/day base reward
	MiningCooldown       time.Duration = 24 * time.Hour
	MiningStreakGrace    time.Duration = 48 * time.Hour
	MiningMaxBonusSteps  int           = 10 // +10% per consecutive day up to +100% (2.0x = 20 QCN/day)
	CoinName             string        = "Quantum Coin"
	CoinSymbol           string        = "QTM"
	HalvingIntervalDays  int           = 90
	HalvingInterval      time.Duration = 90 * 24 * time.Hour
	MiningGenesisUnix    int64         = 1798761600 // 2027-01-01T00:00:00Z
	MinHalvingReward     uint64        = 156_250    // 0.15625 QTM/day floor
	ReferralWelcomeBonus uint64        = 5 * MicroQCN  // +5 QTM instant welcome bonus for invitee
	ReferralInviterBonus uint64        = 10 * MicroQCN // +10 QTM instant invite bonus for referrer
	ReferralBoostPerUser float64       = 0.25         // +25% mining boost per invited friend
	ReferralMaxBoost     float64       = 2.00         // +200% max boost (8 friends)
	SwapFeeRate          float64       = 0.0025       // 0.25% AMM swap fee
	MaxTxPerBlock        int           = 5_000
	MaxBlocksKeep        int           = 200
	MaxTxsKeep           int           = 2_000
)

func FormatQCN(micro uint64) float64 {
	return float64(micro) / float64(MicroQCN)
}

type Transaction struct {
	Hash         string  `json:"hash"`
	From         string  `json:"from"`
	To           string  `json:"to"`
	Amount       uint64  `json:"amountMicro"`
	AmountQCN    float64 `json:"amountQcn"`
	Fee          uint64  `json:"feeMicro"`
	FeeQCN       float64 `json:"feeQcn"`
	Nonce        uint64  `json:"nonce"`
	Timestamp    int64   `json:"timestamp"`
	Memo         string  `json:"memo,omitempty"`
	Type         string  `json:"type,omitempty"`
	PubKeyHex    string  `json:"pubKeyHex,omitempty"`
	SignatureHex string  `json:"signatureHex,omitempty"`
	SigSnippet   string  `json:"sigSnippet"`
	PubSnippet   string  `json:"pubSnippet"`
	BlockHeight  uint64  `json:"blockHeight"`
	Status       string  `json:"status"`
	Verified     bool    `json:"verified"`

	// Cached raw bytes for high-speed parallel verification
	pubBytes []byte
	sigBytes []byte
	hashRaw  [32]byte
}

func (tx *Transaction) SigningBytes() []byte {
	buf := make([]byte, 0, len(tx.From)+len(tx.To)+len(tx.Memo)+40)
	buf = append(buf, []byte(tx.From)...)
	buf = append(buf, '|')
	buf = append(buf, []byte(tx.To)...)
	buf = append(buf, '|')
	var tmp [8]byte
	binary.BigEndian.PutUint64(tmp[:], tx.Amount)
	buf = append(buf, tmp[:]...)
	binary.BigEndian.PutUint64(tmp[:], tx.Fee)
	buf = append(buf, tmp[:]...)
	binary.BigEndian.PutUint64(tmp[:], tx.Nonce)
	buf = append(buf, tmp[:]...)
	binary.BigEndian.PutUint64(tmp[:], uint64(tx.Timestamp))
	buf = append(buf, tmp[:]...)
	buf = append(buf, '|')
	buf = append(buf, []byte(tx.Memo)...)
	return buf
}

func (tx *Transaction) ComputeHash() [32]byte {
	sigBytes := tx.sigBytes
	if len(sigBytes) == 0 && tx.SignatureHex != "" {
		sigBytes, _ = hex.DecodeString(tx.SignatureHex)
	}
	return pq.Hash256(tx.SigningBytes(), sigBytes)
}

func (tx *Transaction) PopulateDisplayFields() {
	tx.AmountQCN = FormatQCN(tx.Amount)
	tx.FeeQCN = FormatQCN(tx.Fee)
	if tx.SigSnippet == "" && len(tx.SignatureHex) >= 24 {
		tx.SigSnippet = tx.SignatureHex[:16] + "..." + tx.SignatureHex[len(tx.SignatureHex)-8:]
	}
	if tx.PubSnippet == "" && len(tx.PubKeyHex) >= 24 {
		tx.PubSnippet = tx.PubKeyHex[:16] + "..." + tx.PubKeyHex[len(tx.PubKeyHex)-8:]
	}
}

func (tx *Transaction) Summary() *Transaction {
	cp := *tx
	cp.PubKeyHex = ""
	cp.SignatureHex = ""
	cp.pubBytes = nil
	cp.sigBytes = nil
	cp.PopulateDisplayFields()
	return &cp
}

type Attestation struct {
	ValidatorID   string `json:"validatorId"`
	ValidatorName string `json:"validatorName"`
	ValidatorAddr string `json:"validatorAddr"`
	SigSnippet    string `json:"sigSnippet"`
	Timestamp     int64  `json:"timestamp"`
}

type Block struct {
	Height          uint64        `json:"height"`
	Hash            string        `json:"hash"`
	PrevHash        string        `json:"prevHash"`
	MerkleRoot      string        `json:"merkleRoot"`
	Timestamp       int64         `json:"timestamp"`
	Proposer        string        `json:"proposer"`
	ProposerAddr    string        `json:"proposerAddr"`
	TxCount         int           `json:"txCount"`
	TxHashes        []string      `json:"txHashes"`
	TotalFeesQCN    float64       `json:"totalFeesQcn"`
	BurnedFeesQCN   float64       `json:"burnedFeesQcn"`
	RewardQCN       float64       `json:"rewardQcn"`
	VerifyMs        float64       `json:"verifyMs"`
	ExecMs          float64       `json:"execMs"`
	FinalityMs      float64       `json:"finalityMs"`
	TPS             float64       `json:"tps"`
	QuorumCount     int           `json:"quorumCount"`
	TotalValidators int           `json:"totalValidators"`
	Attestations    []Attestation `json:"attestations"`
	Finalized       bool          `json:"finalized"`
}

type Account struct {
	Address    string  `json:"address"`
	Balance    uint64  `json:"balanceMicro"`
	BalanceQCN float64 `json:"balanceQcn"`
	Nonce      uint64  `json:"nonce"`
	TxCount    uint64  `json:"txCount"`
}

type Validator struct {
	ID             string      `json:"id"`
	Name           string      `json:"name"`
	Address        string      `json:"address"`
	StakeQCN       float64     `json:"stakeQcn"`
	BlocksProposed uint64      `json:"blocksProposed"`
	Active         bool        `json:"active"`
	KeyPair        *pq.KeyPair `json:"-"`
}

type NetworkStats struct {
	ChainName          string           `json:"chainName"`
	Symbol             string           `json:"symbol"`
	Version            string           `json:"version"`
	CryptoSpec         string           `json:"cryptoSpec"`
	HashSpec           string           `json:"hashSpec"`
	PubKeyBytes        int              `json:"pubKeyBytes"`
	SignatureBytes     int              `json:"signatureBytes"`
	BlockHeight        uint64           `json:"blockHeight"`
	TotalTxs           uint64           `json:"totalTxs"`
	LiveTPS            float64          `json:"liveTps"`
	PeakTPS            float64          `json:"peakTps"`
	LastBatchVerifyTPS float64          `json:"lastBatchVerifyTps"`
	LastBatchExecTPS   float64          `json:"lastBatchExecTps"`
	AvgFinalityMs      float64          `json:"avgFinalityMs"`
	LastFinalityMs     float64          `json:"lastFinalityMs"`
	ActiveValidators   int              `json:"activeValidators"`
	Validators         []Validator      `json:"validators"`
	TotalSupplyQCN     float64          `json:"totalSupplyQcn"`
	CirculatingQCN     float64          `json:"circulatingQcn"`
	BurnedQCN          float64          `json:"burnedQcn"`
	MempoolSize        int              `json:"mempoolSize"`
	CPUCores           int              `json:"cpuCores"`
	FaucetAddress      string           `json:"faucetAddress"`
	MiningPoolAddress  string           `json:"miningPoolAddress"`
	TotalMiners        int              `json:"totalMiners"`
	ActiveMinersToday  int              `json:"activeMinersToday"`
	TotalMinedQCN      float64          `json:"totalMinedQcn"`
	TotalStakedQCN     float64          `json:"totalStakedQcn"`
	TotalSwaps         uint64           `json:"totalSwaps"`
	UptimeSec          int64            `json:"uptimeSec"`
	LastBenchmark      *BenchmarkResult `json:"lastBenchmark,omitempty"`
}

type BenchmarkResult struct {
	TxCount        int     `json:"txCount"`
	CommittedTxs   int     `json:"committedTxs"`
	RejectedTxs    int     `json:"rejectedTxs"`
	BlocksProduced int     `json:"blocksProduced"`
	CPUCores       int     `json:"cpuCores"`
	SignMs         float64 `json:"signMs"`
	SignTPS        float64 `json:"signTps"`
	VerifyMs       float64 `json:"verifyMs"`
	SigVerifyTPS   float64 `json:"sigVerifyTps"`
	ExecMs         float64 `json:"execMs"`
	ExecTPS        float64 `json:"execTps"`
	FinalityMs     float64 `json:"finalityMs"`
	AvgFinalityMs  float64 `json:"avgFinalityMs"`
	EndToEndMs     float64 `json:"endToEndMs"`
	EndToEndTPS    float64 `json:"endToEndTps"`
	CryptoSpec     string  `json:"cryptoSpec"`
	Timestamp      int64   `json:"timestamp"`
}

func CreateAndSignTx(kp *pq.KeyPair, to string, amountMicro, feeMicro, nonce uint64, memo string) (*Transaction, error) {
	if !pq.IsValidAddress(to) {
		return nil, fmt.Errorf("invalid recipient address: %s", to)
	}
	tx := &Transaction{
		From:      kp.Address,
		To:        to,
		Amount:    amountMicro,
		Fee:       feeMicro,
		Nonce:     nonce,
		Timestamp: time.Now().UnixMilli(),
		Memo:      memo,
		PubKeyHex: kp.PubHex,
		pubBytes:  kp.PubBytes,
		Status:    "pending",
	}
	sig, err := pq.SignTx(kp.PrivateKey, tx.SigningBytes())
	if err != nil {
		return nil, err
	}
	tx.sigBytes = sig
	tx.SignatureHex = hex.EncodeToString(sig)
	h := tx.ComputeHash()
	tx.hashRaw = h
	tx.Hash = hex.EncodeToString(h[:])
	tx.PopulateDisplayFields()
	return tx, nil
}

type MinerRecord struct {
	Address         string  `json:"address"`
	Streak          int     `json:"streak"`
	TotalMinedMicro uint64  `json:"totalMinedMicro"`
	TotalMinedQCN   float64 `json:"totalMinedQcn"`
	ClaimsCount     int     `json:"claimsCount"`
	LastClaimAt     int64   `json:"lastClaimAt"`
	NextClaimAt     int64   `json:"nextClaimAt"`
	PioneerBadge    bool    `json:"pioneerBadge,omitempty"`
}

type MiningStatus struct {
	Address                string  `json:"address"`
	CanClaim               bool    `json:"canClaim"`
	SecondsRemaining       int64   `json:"secondsRemaining"`
	Streak                 int     `json:"streak"`
	NextStreak             int     `json:"nextStreak"`
	BaseRewardQCN          float64 `json:"baseRewardQcn"`
	StreakMultiplier       float64 `json:"streakMultiplier"`
	ReferralTeamCount      int     `json:"referralTeamCount"`
	ReferralBoostPct       float64 `json:"referralBoostPct"`
	ReferralMultiplier     float64 `json:"referralMultiplier"`
	Multiplier             float64 `json:"multiplier"`
	NextRewardQCN          float64 `json:"nextRewardQcn"`
	TotalMinedQCN          float64 `json:"totalMinedQcn"`
	ClaimsCount            int     `json:"claimsCount"`
	LastClaimAt            int64   `json:"lastClaimAt"`
	NextClaimAt            int64   `json:"nextClaimAt"`
	MiningPoolRemainingQCN float64        `json:"miningPoolRemainingQcn"`
	CoinSymbol             string         `json:"coinSymbol"`
	HalvingEra             int            `json:"halvingEra"`
	NextHalvingAt          int64          `json:"nextHalvingAt"`
	NextHalvingInSec       int64          `json:"nextHalvingInSec"`
	NextHalvingRateQTM     float64        `json:"nextHalvingRateQtm"`
	ShopBoostPct           float64        `json:"shopBoostPct"`
	ShopMultiplier         float64        `json:"shopMultiplier"`
	HasStreakShield        bool           `json:"hasStreakShield"`
	ActiveBoosts           []ShopPurchase `json:"activeBoosts,omitempty"`
}

type MiningLeaderboard struct {
	CoinSymbol             string         `json:"coinSymbol"`
	TotalMiners            int            `json:"totalMiners"`
	ActiveToday            int            `json:"activeToday"`
	TotalMinedQCN          float64        `json:"totalMinedQcn"`
	MiningPoolTotalQCN     float64        `json:"miningPoolTotalQcn"`
	MiningPoolRemainingQCN float64        `json:"miningPoolRemainingQcn"`
	YourRank               int            `json:"yourRank"`
	YourMinedQTM           float64        `json:"yourMinedQtm"`
	Miners                 []*MinerRecord `json:"miners"`
}

// ==================== REFERRAL & TEAM MINING BOOST ====================

type ReferralEntry struct {
	Address  string  `json:"address"`
	Code     string  `json:"code"`
	JoinedAt int64   `json:"joinedAt"`
	BonusQCN float64 `json:"bonusQcn"`
}

type ReferralStats struct {
	Address          string          `json:"address"`
	Code             string          `json:"code"`
	ReferredBy       string          `json:"referredBy,omitempty"`
	ReferredByCode   string          `json:"referredByCode,omitempty"`
	TeamCount        int             `json:"teamCount"`
	BoostPercent     float64         `json:"boostPercent"`
	BoostMultiplier  float64         `json:"boostMultiplier"`
	MaxBoostPercent  float64         `json:"maxBoostPercent"`
	WelcomeBonusQCN  float64         `json:"welcomeBonusQcn"`
	InviterBonusQTM  float64         `json:"inviterBonusQtm"`
	Friends          []ReferralEntry `json:"friends"`
}

// ==================== STAKING & YIELD VAULT ====================

type StakePool struct {
	ID             string  `json:"id"`
	Name           string  `json:"name"`
	LockDays       int     `json:"lockDays"`
	APY            float64 `json:"apy"`
	MinStakeQCN    float64 `json:"minStakeQcn"`
	TotalStakedQCN float64 `json:"totalStakedQcn"`
	ActiveStakers  int     `json:"activeStakers"`
	Description    string  `json:"description"`
}

type StakePosition struct {
	ID                 string  `json:"id"`
	Address            string  `json:"address"`
	PoolID             string  `json:"poolId"`
	PoolName           string  `json:"poolName"`
	APY                float64 `json:"apy"`
	LockDays           int     `json:"lockDays"`
	AmountMicro        uint64  `json:"amountMicro"`
	AmountQCN          float64 `json:"amountQcn"`
	StartedAt          int64   `json:"startedAt"`
	UnlocksAt          int64   `json:"unlocksAt"`
	LastClaimAt        int64   `json:"lastClaimAt"`
	ClaimedRewardMicro uint64  `json:"claimedRewardMicro"`
	ClaimedRewardQCN   float64 `json:"claimedRewardQcn"`
	PendingRewardQCN   float64 `json:"pendingRewardQcn"`
	Status             string  `json:"status"`
	StakeTxHash        string  `json:"stakeTxHash"`
	UnstakeTxHash      string  `json:"unstakeTxHash,omitempty"`
}

type StakeSummary struct {
	Address         string           `json:"address"`
	TotalStakedQCN  float64          `json:"totalStakedQcn"`
	TotalPendingQCN float64          `json:"totalPendingQcn"`
	TotalClaimedQCN float64          `json:"totalClaimedQcn"`
	Positions       []*StakePosition `json:"positions"`
}

// ==================== QUANTUM SWAP / DEX (TESTNET AMM) ====================

type SwapPool struct {
	ID             string  `json:"id"`
	Pair           string  `json:"pair"`
	TokenA         string  `json:"tokenA"`
	TokenB         string  `json:"tokenB"`
	ReserveA       float64 `json:"reserveA"`
	ReserveB       float64 `json:"reserveB"`
	PriceAinB      float64 `json:"priceAinB"`
	PriceBinA      float64 `json:"priceBinA"`
	FeePct         float64 `json:"feePct"`
	TotalVolumeQCN float64 `json:"totalVolumeQcn"`
	SwapCount      uint64  `json:"swapCount"`
}

type SwapQuote struct {
	FromToken      string   `json:"fromToken"`
	ToToken        string   `json:"toToken"`
	AmountIn       float64  `json:"amountIn"`
	AmountOut      float64  `json:"amountOut"`
	ExchangeRate   float64  `json:"exchangeRate"`
	FeePct         float64  `json:"feePct"`
	FeeAmount      float64  `json:"feeAmount"`
	PriceImpactPct float64  `json:"priceImpactPct"`
	Route          []string `json:"route"`
}

type SwapRecord struct {
	ID             string  `json:"id"`
	Address        string  `json:"address"`
	FromToken      string  `json:"fromToken"`
	ToToken        string  `json:"toToken"`
	AmountIn       float64 `json:"amountIn"`
	AmountOut      float64 `json:"amountOut"`
	ExchangeRate   float64 `json:"exchangeRate"`
	FeeAmount      float64 `json:"feeAmount"`
	PriceImpactPct float64 `json:"priceImpactPct"`
	TxHash         string  `json:"txHash,omitempty"`
	Timestamp      int64   `json:"timestamp"`
}

type SwapBalances struct {
	Address  string             `json:"address"`
	Balances map[string]float64 `json:"balances"`
	History  []*SwapRecord      `json:"history"`
}
