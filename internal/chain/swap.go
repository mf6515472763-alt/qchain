package chain

import (
	"errors"
	"fmt"
	"math"
	"strings"

	pq "qchain/internal/crypto"
)

var supportedSwapTokens = map[string]bool{
	"QCN":  true,
	"USDT": true,
	"BTC":  true,
	"SOL":  true,
}

func defaultSwapPools() []*SwapPool {
	return []*SwapPool{
		{
			ID:       "QCN-USDT",
			Pair:     "QTM / USDT",
			TokenA:   "QCN",
			TokenB:   "USDT",
			ReserveA: 1_000_000.0,
			ReserveB: 250_000.0, // 1 QCN = 0.25 USDT
			FeePct:   SwapFeeRate * 100.0,
		},
		{
			ID:       "QCN-BTC",
			Pair:     "QTM / BTC",
			TokenA:   "QCN",
			TokenB:   "BTC",
			ReserveA: 1_000_000.0,
			ReserveB: 2.5, // 1 QCN = 0.0000025 BTC (~$0.25 at $100k BTC)
			FeePct:   SwapFeeRate * 100.0,
		},
		{
			ID:       "QCN-SOL",
			Pair:     "QTM / SOL",
			TokenA:   "QCN",
			TokenB:   "SOL",
			ReserveA: 1_000_000.0,
			ReserveB: 1_250.0, // 1 QCN = 0.00125 SOL (~$0.25 at $200 SOL)
			FeePct:   SwapFeeRate * 100.0,
		},
	}
}

func calcAMMOut(reserveIn, reserveOut, amountIn float64) (amountOut, feeAmount, priceImpactPct float64) {
	feeAmount = amountIn * SwapFeeRate
	amountInAfterFee := amountIn - feeAmount
	if amountInAfterFee <= 0 || reserveIn <= 0 || reserveOut <= 0 {
		return 0, feeAmount, 0
	}
	amountOut = (reserveOut * amountInAfterFee) / (reserveIn + amountInAfterFee)
	spotRate := reserveOut / reserveIn
	idealOut := amountInAfterFee * spotRate
	if idealOut > 0 {
		priceImpactPct = (1.0 - (amountOut / idealOut)) * 100.0
		if priceImpactPct < 0 {
			priceImpactPct = 0
		}
	}
	return amountOut, feeAmount, priceImpactPct
}

func (n *Node) GetSwapPools() []*SwapPool {
	n.mu.RLock()
	defer n.mu.RUnlock()
	out := make([]*SwapPool, 0, len(n.swapPools))
	for _, p := range n.swapPools {
		cp := *p
		if cp.ReserveA > 0 {
			cp.PriceAinB = cp.ReserveB / cp.ReserveA
		}
		if cp.ReserveB > 0 {
			cp.PriceBinA = cp.ReserveA / cp.ReserveB
		}
		out = append(out, &cp)
	}
	return out
}

func (n *Node) findQCNPoolUnlocked(otherToken string) *SwapPool {
	for _, p := range n.swapPools {
		if p.TokenA == "QCN" && p.TokenB == otherToken {
			return p
		}
	}
	return nil
}

func (n *Node) quoteUnlocked(fromToken, toToken string, amountIn float64) (*SwapQuote, error) {
	fromToken = strings.ToUpper(strings.TrimSpace(fromToken))
	toToken = strings.ToUpper(strings.TrimSpace(toToken))
	if !supportedSwapTokens[fromToken] || !supportedSwapTokens[toToken] {
		return nil, fmt.Errorf("unsupported token pair: %s -> %s", displayNativeCoin(fromToken), displayNativeCoin(toToken))
	}
	if fromToken == toToken {
		return nil, errors.New("fromToken and toToken must be different")
	}
	if amountIn <= 0 || math.IsNaN(amountIn) || math.IsInf(amountIn, 0) {
		return nil, errors.New("amount must be greater than 0")
	}

	if fromToken == "QCN" {
		p := n.findQCNPoolUnlocked(toToken)
		out, fee, impact := calcAMMOut(p.ReserveA, p.ReserveB, amountIn)
		return &SwapQuote{
			FromToken:      fromToken,
			ToToken:        toToken,
			AmountIn:       amountIn,
			AmountOut:      out,
			ExchangeRate:   out / amountIn,
			FeePct:         SwapFeeRate * 100.0,
			FeeAmount:      fee,
			PriceImpactPct: math.Round(impact*1000) / 1000,
			Route:          []string{fromToken, toToken},
		}, nil
	}
	if toToken == "QCN" {
		p := n.findQCNPoolUnlocked(fromToken)
		out, fee, impact := calcAMMOut(p.ReserveB, p.ReserveA, amountIn)
		return &SwapQuote{
			FromToken:      fromToken,
			ToToken:        toToken,
			AmountIn:       amountIn,
			AmountOut:      out,
			ExchangeRate:   out / amountIn,
			FeePct:         SwapFeeRate * 100.0,
			FeeAmount:      fee,
			PriceImpactPct: math.Round(impact*1000) / 1000,
			Route:          []string{fromToken, toToken},
		}, nil
	}

	// 2-hop via QCN
	p1 := n.findQCNPoolUnlocked(fromToken)
	p2 := n.findQCNPoolUnlocked(toToken)
	midQCN, fee1, impact1 := calcAMMOut(p1.ReserveB, p1.ReserveA, amountIn)
	out, _, impact2 := calcAMMOut(p2.ReserveA, p2.ReserveB, midQCN)
	totalImpact := impact1 + impact2
	return &SwapQuote{
		FromToken:      fromToken,
		ToToken:        toToken,
		AmountIn:       amountIn,
		AmountOut:      out,
		ExchangeRate:   out / amountIn,
		FeePct:         SwapFeeRate * 100.0,
		FeeAmount:      fee1,
		PriceImpactPct: math.Round(totalImpact*1000) / 1000,
		Route:          []string{fromToken, "QCN", toToken},
	}, nil
}

func (n *Node) GetSwapQuote(fromToken, toToken string, amountIn float64) (*SwapQuote, error) {
	n.mu.RLock()
	defer n.mu.RUnlock()
	return n.quoteUnlocked(fromToken, toToken, amountIn)
}

func (n *Node) GetSwapBalances(addr string) (*SwapBalances, error) {
	if !pq.IsValidAddress(addr) {
		return nil, errors.New("invalid qcn1 address")
	}
	n.mu.RLock()
	defer n.mu.RUnlock()

	qcnBal := 0.0
	if acct := n.accounts[addr]; acct != nil {
		qcnBal = FormatQCN(acct.Balance)
	}
	tb := n.tokenBalances[addr]
	bals := map[string]float64{
		"QCN":  qcnBal,
		"USDT": 0,
		"BTC":  0,
		"SOL":  0,
	}
	if tb != nil {
		for _, sym := range []string{"USDT", "BTC", "SOL"} {
			bals[sym] = tb[sym]
		}
	}
	hist := n.swapHistory[addr]
	outHist := make([]*SwapRecord, 0, len(hist))
	for i := len(hist) - 1; i >= 0 && len(outHist) < 25; i-- {
		cp := *hist[i]
		outHist = append(outHist, &cp)
	}
	return &SwapBalances{
		Address:  addr,
		Balances: bals,
		History:  outHist,
	}, nil
}

func (n *Node) ExecuteSwap(privHex, fromToken, toToken string, amountIn float64) (*SwapRecord, *Transaction, *Block, *SwapBalances, error) {
	fromToken = strings.ToUpper(strings.TrimSpace(fromToken))
	toToken = strings.ToUpper(strings.TrimSpace(toToken))

	kp, err := pq.KeyPairFromPrivHex(privHex)
	if err != nil {
		return nil, nil, nil, nil, err
	}

	n.swapMu.Lock()
	defer n.swapMu.Unlock()

	n.mu.RLock()
	quote, err := n.quoteUnlocked(fromToken, toToken, amountIn)
	if err != nil {
		n.mu.RUnlock()
		return nil, nil, nil, nil, err
	}
	if fromToken != "QCN" {
		tb := n.tokenBalances[kp.Address]
		if tb == nil || tb[fromToken]+1e-12 < amountIn {
			avail := 0.0
			if tb != nil {
				avail = tb[fromToken]
			}
			n.mu.RUnlock()
			return nil, nil, nil, nil, fmt.Errorf("insufficient %s balance: have %.6f, need %.6f", displayNativeCoin(fromToken), avail, amountIn)
		}
	}
	n.mu.RUnlock()

	var onChainTx *Transaction
	var blk *Block

	if fromToken == "QCN" {
		amountMicro := uint64(math.Round(amountIn * float64(MicroQCN)))
		if amountMicro == 0 {
			return nil, nil, nil, nil, errors.New("swap amount too small")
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

		memo := fmt.Sprintf("Quantum Swap %.4f QTM -> %.6f %s", amountIn, quote.AmountOut, toToken)
		tx, err := CreateAndSignTx(kp, n.dexVaultKey.Address, amountMicro, DefaultTxFee, nonce, memo)
		if err != nil {
			return nil, nil, nil, nil, err
		}
		tx.Type = "swap"
		if err := n.SubmitTx(tx); err != nil {
			return nil, nil, nil, nil, err
		}
		blk, err = n.ProduceBlockFromMempool()
		if err != nil {
			return nil, nil, nil, nil, err
		}
		onChainTx = tx.Summary()

		n.mu.Lock()
		p := n.findQCNPoolUnlocked(toToken)
		p.ReserveA += amountIn - quote.FeeAmount
		p.ReserveB -= quote.AmountOut
		p.TotalVolumeQCN += amountIn
		p.SwapCount++
		if n.tokenBalances[kp.Address] == nil {
			n.tokenBalances[kp.Address] = make(map[string]float64)
		}
		n.tokenBalances[kp.Address][toToken] += quote.AmountOut
		n.mu.Unlock()
	} else if toToken == "QCN" {
		outMicro := uint64(math.Round(quote.AmountOut * float64(MicroQCN)))
		if outMicro == 0 {
			return nil, nil, nil, nil, errors.New("output QTM amount too small")
		}
		n.mu.RLock()
		dexAcct := n.accounts[n.dexVaultKey.Address]
		nonce := dexAcct.Nonce
		for _, ptx := range n.mempool {
			if ptx.From == n.dexVaultKey.Address {
				nonce++
			}
		}
		n.mu.RUnlock()

		memo := fmt.Sprintf("Quantum Swap %.6f %s -> %.4f QTM", amountIn, fromToken, quote.AmountOut)
		tx, err := CreateAndSignTx(n.dexVaultKey, kp.Address, outMicro, DefaultTxFee, nonce, memo)
		if err != nil {
			return nil, nil, nil, nil, err
		}
		tx.Type = "swap"
		if err := n.SubmitTx(tx); err != nil {
			return nil, nil, nil, nil, err
		}
		blk, err = n.ProduceBlockFromMempool()
		if err != nil {
			return nil, nil, nil, nil, err
		}
		onChainTx = tx.Summary()

		n.mu.Lock()
		p := n.findQCNPoolUnlocked(fromToken)
		p.ReserveB += amountIn - quote.FeeAmount
		p.ReserveA -= quote.AmountOut
		p.TotalVolumeQCN += quote.AmountOut
		p.SwapCount++
		n.tokenBalances[kp.Address][fromToken] -= amountIn
		if n.tokenBalances[kp.Address][fromToken] < 1e-12 {
			n.tokenBalances[kp.Address][fromToken] = 0
		}
		n.mu.Unlock()
	} else {
		// 2-hop token -> QCN -> token
		n.mu.Lock()
		p1 := n.findQCNPoolUnlocked(fromToken)
		p2 := n.findQCNPoolUnlocked(toToken)
		midQCN, fee1, _ := calcAMMOut(p1.ReserveB, p1.ReserveA, amountIn)
		out, fee2, _ := calcAMMOut(p2.ReserveA, p2.ReserveB, midQCN)
		p1.ReserveB += amountIn - fee1
		p1.ReserveA -= midQCN
		p1.TotalVolumeQCN += midQCN
		p1.SwapCount++
		p2.ReserveA += midQCN - fee2
		p2.ReserveB -= out
		p2.TotalVolumeQCN += midQCN
		p2.SwapCount++
		n.tokenBalances[kp.Address][fromToken] -= amountIn
		if n.tokenBalances[kp.Address][fromToken] < 1e-12 {
			n.tokenBalances[kp.Address][fromToken] = 0
		}
		n.tokenBalances[kp.Address][toToken] += out
		quote.AmountOut = out
		n.mu.Unlock()
	}

	now := n.now().UnixMilli()
	n.mu.Lock()
	n.swapSeq++
	rec := &SwapRecord{
		ID:             fmt.Sprintf("swp-%d-%d", now, n.swapSeq),
		Address:        kp.Address,
		FromToken:      fromToken,
		ToToken:        toToken,
		AmountIn:       amountIn,
		AmountOut:      quote.AmountOut,
		ExchangeRate:   quote.ExchangeRate,
		FeeAmount:      quote.FeeAmount,
		PriceImpactPct: quote.PriceImpactPct,
		Timestamp:      now,
	}
	if onChainTx != nil {
		rec.TxHash = onChainTx.Hash
	}
	n.swapHistory[kp.Address] = append(n.swapHistory[kp.Address], rec)
	n.totalSwaps++
	n.mu.Unlock()

	bals, _ := n.GetSwapBalances(kp.Address)
	n.broadcast(Event{Type: "swap", Data: rec})
	return rec, onChainTx, blk, bals, nil
}

func (n *Node) ExecuteSwapSigned(tx *Transaction, addr, fromToken, toToken string, amountIn float64) (*SwapRecord, *Transaction, *Block, *SwapBalances, error) {
	fromToken = strings.ToUpper(strings.TrimSpace(fromToken))
	toToken = strings.ToUpper(strings.TrimSpace(toToken))
	if fromToken == "QTM" {
		fromToken = "QCN"
	}
	if toToken == "QTM" {
		toToken = "QCN"
	}
	if !pq.IsValidAddress(addr) {
		return nil, nil, nil, nil, errors.New("invalid qcn1 address")
	}

	n.swapMu.Lock()
	defer n.swapMu.Unlock()

	n.mu.RLock()
	quote, err := n.quoteUnlocked(fromToken, toToken, amountIn)
	if err != nil {
		n.mu.RUnlock()
		return nil, nil, nil, nil, err
	}
	if fromToken != "QCN" {
		tb := n.tokenBalances[addr]
		if tb == nil || tb[fromToken]+1e-12 < amountIn {
			avail := 0.0
			if tb != nil {
				avail = tb[fromToken]
			}
			n.mu.RUnlock()
			return nil, nil, nil, nil, fmt.Errorf("insufficient %s balance: have %.6f, need %.6f", displayNativeCoin(fromToken), avail, amountIn)
		}
	}
	n.mu.RUnlock()

	var onChainTx *Transaction
	var blk *Block

	if fromToken == "QCN" {
		if tx == nil {
			return nil, nil, nil, nil, errors.New("device-signed swap transaction is required")
		}
		amountMicro := uint64(math.Round(amountIn * float64(MicroQCN)))
		if amountMicro == 0 {
			return nil, nil, nil, nil, errors.New("swap amount too small")
		}
		if tx.From != addr {
			return nil, nil, nil, nil, errors.New("signed swap transaction sender mismatch")
		}
		if tx.To != n.dexVaultKey.Address {
			return nil, nil, nil, nil, errors.New("signed swap transaction must send to the DEX vault address")
		}
		if tx.Amount != amountMicro {
			return nil, nil, nil, nil, errors.New("signed swap transaction amount does not match requested amountIn")
		}
		if tx.Fee < DefaultTxFee {
			return nil, nil, nil, nil, fmt.Errorf("fee too low: minimum %d microQTM", DefaultTxFee)
		}
		tx.Type = "swap"
		if err := n.SubmitTx(tx); err != nil {
			return nil, nil, nil, nil, err
		}
		blk, err = n.ProduceBlockFromMempool()
		if err != nil {
			return nil, nil, nil, nil, err
		}
		onChainTx = tx.Summary()

		n.mu.Lock()
		p := n.findQCNPoolUnlocked(toToken)
		p.ReserveA += amountIn - quote.FeeAmount
		p.ReserveB -= quote.AmountOut
		p.TotalVolumeQCN += amountIn
		p.SwapCount++
		if n.tokenBalances[addr] == nil {
			n.tokenBalances[addr] = make(map[string]float64)
		}
		n.tokenBalances[addr][toToken] += quote.AmountOut
		n.mu.Unlock()
	} else if toToken == "QCN" {
		outMicro := uint64(math.Round(quote.AmountOut * float64(MicroQCN)))
		if outMicro == 0 {
			return nil, nil, nil, nil, errors.New("output QTM amount too small")
		}
		n.mu.RLock()
		dexAcct := n.accounts[n.dexVaultKey.Address]
		nonce := dexAcct.Nonce
		for _, ptx := range n.mempool {
			if ptx.From == n.dexVaultKey.Address {
				nonce++
			}
		}
		n.mu.RUnlock()

		memo := fmt.Sprintf("Quantum Swap %.6f %s -> %.4f QTM", amountIn, fromToken, quote.AmountOut)
		dexTx, err := CreateAndSignTx(n.dexVaultKey, addr, outMicro, DefaultTxFee, nonce, memo)
		if err != nil {
			return nil, nil, nil, nil, err
		}
		dexTx.Type = "swap"
		if err := n.SubmitTx(dexTx); err != nil {
			return nil, nil, nil, nil, err
		}
		blk, err = n.ProduceBlockFromMempool()
		if err != nil {
			return nil, nil, nil, nil, err
		}
		onChainTx = dexTx.Summary()

		n.mu.Lock()
		p := n.findQCNPoolUnlocked(fromToken)
		p.ReserveB += amountIn - quote.FeeAmount
		p.ReserveA -= quote.AmountOut
		p.TotalVolumeQCN += quote.AmountOut
		p.SwapCount++
		n.tokenBalances[addr][fromToken] -= amountIn
		if n.tokenBalances[addr][fromToken] < 1e-12 {
			n.tokenBalances[addr][fromToken] = 0
		}
		n.mu.Unlock()
	} else {
		// 2-hop token -> QCN -> token
		n.mu.Lock()
		p1 := n.findQCNPoolUnlocked(fromToken)
		p2 := n.findQCNPoolUnlocked(toToken)
		midQCN, fee1, _ := calcAMMOut(p1.ReserveB, p1.ReserveA, amountIn)
		out, fee2, _ := calcAMMOut(p2.ReserveA, p2.ReserveB, midQCN)
		p1.ReserveB += amountIn - fee1
		p1.ReserveA -= midQCN
		p1.TotalVolumeQCN += midQCN
		p1.SwapCount++
		p2.ReserveA += midQCN - fee2
		p2.ReserveB -= out
		p2.TotalVolumeQCN += midQCN
		p2.SwapCount++
		n.tokenBalances[addr][fromToken] -= amountIn
		if n.tokenBalances[addr][fromToken] < 1e-12 {
			n.tokenBalances[addr][fromToken] = 0
		}
		n.tokenBalances[addr][toToken] += out
		quote.AmountOut = out
		n.mu.Unlock()
	}

	now := n.now()
	n.mu.Lock()
	n.swapSeq++
	rec := &SwapRecord{
		ID:             fmt.Sprintf("swp-%d-%d", now.UnixMilli(), n.swapSeq),
		Address:        addr,
		FromToken:      fromToken,
		ToToken:        toToken,
		AmountIn:       amountIn,
		AmountOut:      quote.AmountOut,
		ExchangeRate:   quote.ExchangeRate,
		FeeAmount:      quote.FeeAmount,
		PriceImpactPct: quote.PriceImpactPct,
		Timestamp:      now.UnixMilli(),
	}
	if onChainTx != nil {
		rec.TxHash = onChainTx.Hash
	}
	n.swapHistory[addr] = append([]*SwapRecord{rec}, n.swapHistory[addr]...)
	if len(n.swapHistory[addr]) > 100 {
		n.swapHistory[addr] = n.swapHistory[addr][:100]
	}
	n.mu.Unlock()

	bal, _ := n.GetSwapBalances(addr)
	n.broadcast(Event{Type: "swap", Data: rec})
	return rec, onChainTx, blk, bal, nil
}
