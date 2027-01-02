//go:build js && wasm

package main

import (
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"strconv"
	"strings"
	"syscall/js"

	pq "qchain/internal/crypto"
)

func jsonOut(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func errOut(msg string) string {
	return jsonOut(map[string]any{"error": msg})
}

func txSigningBytes(from, to string, amount, fee, nonce uint64, timestamp int64, memo string) []byte {
	buf := make([]byte, 0, len(from)+len(to)+len(memo)+40)
	buf = append(buf, []byte(from)...)
	buf = append(buf, '|')
	buf = append(buf, []byte(to)...)
	buf = append(buf, '|')
	var tmp [8]byte
	binary.BigEndian.PutUint64(tmp[:], amount)
	buf = append(buf, tmp[:]...)
	binary.BigEndian.PutUint64(tmp[:], fee)
	buf = append(buf, tmp[:]...)
	binary.BigEndian.PutUint64(tmp[:], nonce)
	buf = append(buf, tmp[:]...)
	binary.BigEndian.PutUint64(tmp[:], uint64(timestamp))
	buf = append(buf, tmp[:]...)
	buf = append(buf, '|')
	buf = append(buf, []byte(memo)...)
	return buf
}

func main() {
	api := js.Global().Get("Object").New()

	api.Set("generateKeyPair", js.FuncOf(func(this js.Value, args []js.Value) any {
		kp, err := pq.GenerateKeyPair()
		if err != nil {
			return errOut(err.Error())
		}
		return jsonOut(map[string]any{
			"address":       kp.Address,
			"publicKeyHex":  kp.PubHex,
			"privateKeyHex": kp.PrivHex,
			"cryptoSpec":    pq.CryptoStandard,
			"pubKeyBytes":   pq.PublicKeySize,
			"privKeyBytes":  pq.PrivateKeySize,
			"sigBytes":      pq.SignatureSize,
		})
	}))

	api.Set("importPrivateKey", js.FuncOf(func(this js.Value, args []js.Value) any {
		if len(args) < 1 {
			return errOut("privateKeyHex required")
		}
		kp, err := pq.KeyPairFromPrivHex(args[0].String())
		if err != nil {
			return errOut(err.Error())
		}
		return jsonOut(map[string]any{
			"address":       kp.Address,
			"publicKeyHex":  kp.PubHex,
			"privateKeyHex": kp.PrivHex,
			"cryptoSpec":    pq.CryptoStandard,
		})
	}))

	api.Set("deriveAddress", js.FuncOf(func(this js.Value, args []js.Value) any {
		if len(args) < 1 {
			return errOut("publicKeyHex required")
		}
		addr, _, err := pq.DeriveAddressFromPubHex(args[0].String())
		if err != nil {
			return errOut(err.Error())
		}
		return jsonOut(map[string]any{"address": addr})
	}))

	// signTransaction(privHex, to, amountMicroStr, feeMicroStr, nonceStr, timestampMsStr, memo)
	api.Set("signTransaction", js.FuncOf(func(this js.Value, args []js.Value) any {
		if len(args) < 7 {
			return errOut("expected 7 arguments")
		}
		kp, err := pq.KeyPairFromPrivHex(args[0].String())
		if err != nil {
			return errOut(err.Error())
		}
		to := strings.TrimSpace(args[1].String())
		if !pq.IsValidAddress(to) {
			return errOut("invalid recipient qcn1 address")
		}
		amount, err := strconv.ParseUint(strings.TrimSpace(args[2].String()), 10, 64)
		if err != nil || amount == 0 {
			return errOut("invalid amountMicro")
		}
		fee, err := strconv.ParseUint(strings.TrimSpace(args[3].String()), 10, 64)
		if err != nil {
			return errOut("invalid feeMicro")
		}
		nonce, err := strconv.ParseUint(strings.TrimSpace(args[4].String()), 10, 64)
		if err != nil {
			return errOut("invalid nonce")
		}
		ts, err := strconv.ParseInt(strings.TrimSpace(args[5].String()), 10, 64)
		if err != nil || ts <= 0 {
			return errOut("invalid timestamp")
		}
		memo := args[6].String()

		signingBytes := txSigningBytes(kp.Address, to, amount, fee, nonce, ts, memo)
		sig, err := pq.SignTx(kp.PrivateKey, signingBytes)
		if err != nil {
			return errOut(err.Error())
		}
		h := pq.Hash256(signingBytes, sig)
		return jsonOut(map[string]any{
			"hash":         hex.EncodeToString(h[:]),
			"from":         kp.Address,
			"to":           to,
			"amountMicro":  amount,
			"feeMicro":     fee,
			"nonce":        nonce,
			"timestamp":    ts,
			"memo":         memo,
			"pubKeyHex":    kp.PubHex,
			"signatureHex": hex.EncodeToString(sig),
		})
	}))

	// signAction(privHex, message)
	api.Set("signAction", js.FuncOf(func(this js.Value, args []js.Value) any {
		if len(args) < 2 {
			return errOut("expected privHex and message")
		}
		kp, err := pq.KeyPairFromPrivHex(args[0].String())
		if err != nil {
			return errOut(err.Error())
		}
		msg := []byte(args[1].String())
		sig, err := pq.SignAction(kp.PrivateKey, msg)
		if err != nil {
			return errOut(err.Error())
		}
		return jsonOut(map[string]any{
			"address":      kp.Address,
			"publicKeyHex": kp.PubHex,
			"signatureHex": hex.EncodeToString(sig),
		})
	}))

	// verifyAction(pubHex, message, sigHex)
	api.Set("verifyAction", js.FuncOf(func(this js.Value, args []js.Value) any {
		if len(args) < 3 {
			return false
		}
		_, pubBytes, err := pq.DeriveAddressFromPubHex(args[0].String())
		if err != nil {
			return false
		}
		sigBytes, err := hex.DecodeString(strings.TrimPrefix(strings.TrimSpace(args[2].String()), "0x"))
		if err != nil {
			return false
		}
		return pq.VerifyAction(pubBytes, []byte(args[1].String()), sigBytes)
	}))

	js.Global().Set("QChainWasmSigner", api)
	select {}
}
