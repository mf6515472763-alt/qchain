package api

func apiDisplayNativeCoin(symbol string) string {
	if symbol == "QCN" {
		return "QTM"
	}
	return symbol
}
