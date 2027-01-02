package chain

func displayNativeCoin(symbol string) string {
	if symbol == "QCN" {
		return CoinSymbol
	}
	return symbol
}
