package chain

import (
	"errors"
	"fmt"
	"time"

	pq "qchain/internal/crypto"
)

type ShopItem struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Description string  `json:"description"`
	Category    string  `json:"category"`
	CostQTM     float64 `json:"costQtm"`
	CostMicro   uint64  `json:"costMicro"`
	BoostPct    float64 `json:"boostPct"`
	DurationSec int64   `json:"durationSec"`
	Permanent   bool    `json:"permanent"`
	Badge       string  `json:"badge,omitempty"`
}

type ShopPurchase struct {
	ID          string  `json:"id"`
	ItemID      string  `json:"itemId"`
	ItemName    string  `json:"itemName"`
	CostQTM     float64 `json:"costQtm"`
	BoostPct    float64 `json:"boostPct"`
	PurchasedAt int64   `json:"purchasedAt"`
	ExpiresAt   int64   `json:"expiresAt"`
	Permanent   bool    `json:"permanent"`
	Active      bool    `json:"active"`
	TxHash      string  `json:"txHash,omitempty"`
}

type ShopInventory struct {
	Address            string         `json:"address"`
	ActiveBoostPct     float64        `json:"activeBoostPct"`
	ActiveMultiplier   float64        `json:"activeMultiplier"`
	HasStreakShield    bool           `json:"hasStreakShield"`
	HasPioneerBadge    bool           `json:"hasPioneerBadge"`
	ActivePurchases    []ShopPurchase `json:"activePurchases"`
	History            []ShopPurchase `json:"history"`
}

func DefaultShopCatalog() []ShopItem {
	return []ShopItem{
		{
			ID:          "turbo-24h",
			Name:        "Quantum Turbo +50%",
			Description: "+50% QTM mining rate for 24 hours",
			Category:    "mining_boost",
			CostQTM:     15,
			CostMicro:   15 * MicroQCN,
			BoostPct:    50,
			DurationSec: 24 * 3600,
		},
		{
			ID:          "overclock-72h",
			Name:        "Overclock Rig +100%",
			Description: "+100% QTM mining rate for 72 hours",
			Category:    "mining_boost",
			CostQTM:     40,
			CostMicro:   40 * MicroQCN,
			BoostPct:    100,
			DurationSec: 72 * 3600,
		},
		{
			ID:          "quantum-core-7d",
			Name:        "Quantum Core +150%",
			Description: "+150% QTM mining rate for 7 days",
			Category:    "mining_boost",
			CostQTM:     90,
			CostMicro:   90 * MicroQCN,
			BoostPct:    150,
			DurationSec: 7 * 24 * 3600,
		},
		{
			ID:          "streak-shield-7d",
			Name:        "Streak Shield (7d)",
			Description: "Extends daily mining streak grace window from 48h to 72h for 7 days",
			Category:    "utility",
			CostQTM:     25,
			CostMicro:   25 * MicroQCN,
			BoostPct:    0,
			DurationSec: 7 * 24 * 3600,
		},
		{
			ID:          "pioneer-badge",
			Name:        "Quantum Pioneer Badge",
			Description: "Permanent Quantum Pioneer badge displayed on the QTM Leaderboard",
			Category:    "badge",
			CostQTM:     50,
			CostMicro:   50 * MicroQCN,
			BoostPct:    0,
			DurationSec: 0,
			Permanent:   true,
			Badge:       "Quantum Pioneer",
		},
	}
}

func findShopItem(itemID string) (ShopItem, bool) {
	for _, it := range DefaultShopCatalog() {
		if it.ID == itemID {
			return it, true
		}
	}
	return ShopItem{}, false
}

// shopEffectsUnlocked computes active shop mining boost and perks with n.mu held.
func (n *Node) shopEffectsUnlocked(addr string, now time.Time) (boostPct float64, mult float64, streakShield bool, pioneer bool, active []ShopPurchase) {
	nowMs := now.UnixMilli()
	list := n.shopPurchases[addr]
	active = make([]ShopPurchase, 0)
	for _, p := range list {
		isAct := p.Permanent || p.ExpiresAt > nowMs
		if !isAct {
			continue
		}
		cp := p
		cp.Active = true
		active = append(active, cp)
		if p.BoostPct > 0 {
			boostPct += p.BoostPct
		}
		if p.ItemID == "streak-shield-7d" {
			streakShield = true
		}
		if p.ItemID == "pioneer-badge" {
			pioneer = true
		}
	}
	if boostPct > 300 {
		boostPct = 300 // cap shop boost at +300%
	}
	mult = 1.0 + boostPct/100.0
	return boostPct, mult, streakShield, pioneer, active
}

func (n *Node) GetShopCatalog() []ShopItem {
	return DefaultShopCatalog()
}

func (n *Node) GetShopInventory(addr string) (*ShopInventory, error) {
	if !pq.IsValidAddress(addr) {
		return nil, errors.New("invalid qcn1 address")
	}
	now := n.now()
	nowMs := now.UnixMilli()
	n.mu.RLock()
	defer n.mu.RUnlock()

	boostPct, mult, shield, pioneer, active := n.shopEffectsUnlocked(addr, now)
	hist := make([]ShopPurchase, 0, len(n.shopPurchases[addr]))
	for _, p := range n.shopPurchases[addr] {
		cp := p
		cp.Active = p.Permanent || p.ExpiresAt > nowMs
		hist = append(hist, cp)
	}
	return &ShopInventory{
		Address:          addr,
		ActiveBoostPct:   boostPct,
		ActiveMultiplier: mult,
		HasStreakShield:  shield,
		HasPioneerBadge:  pioneer,
		ActivePurchases:  active,
		History:          hist,
	}, nil
}

// PurchaseShopItem deducts QTM once from the user's balance back into the Mining Pool (preserving the 1B cap)
// and activates the purchased boost or digital upgrade.
func (n *Node) PurchaseShopItem(privHex, itemID string) (*ShopPurchase, *Transaction, *Block, *ShopInventory, error) {
	item, ok := findShopItem(itemID)
	if !ok {
		return nil, nil, nil, nil, fmt.Errorf("unknown shop item: %s", itemID)
	}
	kp, err := pq.KeyPairFromPrivHex(privHex)
	if err != nil {
		return nil, nil, nil, nil, errors.New("invalid private key")
	}

	n.shopMu.Lock()
	defer n.shopMu.Unlock()

	now := n.now()
	nowMs := now.UnixMilli()

	n.mu.RLock()
	acct := n.accounts[kp.Address]
	var bal uint64
	if acct != nil {
		bal = acct.Balance
	}
	if item.Permanent {
		for _, p := range n.shopPurchases[kp.Address] {
			if p.ItemID == item.ID {
				n.mu.RUnlock()
				return nil, nil, nil, nil, errors.New("item already owned")
			}
		}
	}
	n.mu.RUnlock()

	if bal < item.CostMicro+DefaultTxFee {
		return nil, nil, nil, nil, fmt.Errorf("insufficient QTM balance: need %.3f QTM", FormatQCN(item.CostMicro+DefaultTxFee))
	}

	memo := fmt.Sprintf("QTM Shop Purchase: %s", item.Name)
	tx, blk, err := n.SendFromPrivKey(privHex, n.miningPoolKey.Address, item.CostQTM, memo)
	if err != nil {
		return nil, nil, nil, nil, err
	}

	var expiresAt int64
	if !item.Permanent && item.DurationSec > 0 {
		expiresAt = now.Add(time.Duration(item.DurationSec) * time.Second).UnixMilli()
	}

	purchase := ShopPurchase{
		ID:          fmt.Sprintf("shop_%d_%s", nowMs, item.ID),
		ItemID:      item.ID,
		ItemName:    item.Name,
		CostQTM:     item.CostQTM,
		BoostPct:    item.BoostPct,
		PurchasedAt: nowMs,
		ExpiresAt:   expiresAt,
		Permanent:   item.Permanent,
		Active:      true,
		TxHash:      tx.Hash,
	}

	n.mu.Lock()
	n.shopPurchases[kp.Address] = append(n.shopPurchases[kp.Address], purchase)
	n.mu.Unlock()

	inv, err := n.GetShopInventory(kp.Address)
	if err != nil {
		return &purchase, tx, blk, nil, err
	}
	return &purchase, tx, blk, inv, nil
}


// PurchaseShopItemAuthorized debits QTM once from an authenticated user's bound address
// back into the Mining Pool without requiring the user to transmit their privateKeyHex.
func (n *Node) PurchaseShopItemAuthorized(addr, itemID string) (*ShopPurchase, *ShopInventory, error) {
	if !pq.IsValidAddress(addr) {
		return nil, nil, errors.New("invalid qcn1 address")
	}
	item, ok := findShopItem(itemID)
	if !ok {
		return nil, nil, fmt.Errorf("unknown shop item: %s", itemID)
	}

	n.shopMu.Lock()
	defer n.shopMu.Unlock()

	now := n.now()
	nowMs := now.UnixMilli()

	n.mu.Lock()
	acct := n.accounts[addr]
	if acct == nil || acct.Balance < item.CostMicro {
		n.mu.Unlock()
		return nil, nil, fmt.Errorf("insufficient QTM balance: need %.2f QTM", item.CostQTM)
	}
	if item.Permanent {
		for _, p := range n.shopPurchases[addr] {
			if p.ItemID == item.ID {
				n.mu.Unlock()
				return nil, nil, errors.New("item already owned")
			}
		}
	}

	// Atomic single deduction back to Mining Pool (strictly preserves 10B supply cap)
	acct.Balance -= item.CostMicro
	acct.BalanceQCN = FormatQCN(acct.Balance)
	poolAcct := n.accounts[n.miningPoolKey.Address]
	if poolAcct != nil {
		poolAcct.Balance += item.CostMicro
		poolAcct.BalanceQCN = FormatQCN(poolAcct.Balance)
	}

	var expiresAt int64
	if !item.Permanent && item.DurationSec > 0 {
		expiresAt = now.Add(time.Duration(item.DurationSec) * time.Second).UnixMilli()
	}

	purchase := ShopPurchase{
		ID:          fmt.Sprintf("shop_%d_%s", nowMs, item.ID),
		ItemID:      item.ID,
		ItemName:    item.Name,
		CostQTM:     item.CostQTM,
		BoostPct:    item.BoostPct,
		PurchasedAt: nowMs,
		ExpiresAt:   expiresAt,
		Permanent:   item.Permanent,
		Active:      true,
	}
	n.shopPurchases[addr] = append(n.shopPurchases[addr], purchase)
	n.mu.Unlock()

	inv, err := n.GetShopInventory(addr)
	if err != nil {
		return &purchase, nil, err
	}
	return &purchase, inv, nil
}
