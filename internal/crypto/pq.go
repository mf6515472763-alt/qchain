package crypto

import (
	"crypto/rand"
	"crypto/sha3"
	"encoding/hex"
	"errors"
	"strings"

	"github.com/cloudflare/circl/sign/mldsa/mldsa65"
)

const (
	CryptoStandard = "NIST FIPS 204 · ML-DSA-65"
	HashStandard   = "SHA3-256"
	AddressPrefix  = "qcn1"
	PublicKeySize  = mldsa65.PublicKeySize
	PrivateKeySize = mldsa65.PrivateKeySize
	SignatureSize  = mldsa65.SignatureSize
)

var (
	TxContext  = []byte("qchain-tx-v1")
	BFTContext    = []byte("qchain-bft-v1")
	ActionContext = []byte("qchain-action-v1")
)

type KeyPair struct {
	Address    string
	PublicKey  *mldsa65.PublicKey
	PrivateKey *mldsa65.PrivateKey
	PubBytes   []byte
	PubHex     string
	PrivHex    string
}

func GenerateKeyPair() (*KeyPair, error) {
	pk, sk, err := mldsa65.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	return buildKeyPair(pk, sk), nil
}

func KeyPairFromSeed(seed [mldsa65.SeedSize]byte) *KeyPair {
	pk, sk := mldsa65.NewKeyFromSeed(&seed)
	return buildKeyPair(pk, sk)
}

func KeyPairFromPrivHex(privHex string) (*KeyPair, error) {
	raw, err := hex.DecodeString(strings.TrimPrefix(strings.TrimSpace(privHex), "0x"))
	if err != nil {
		return nil, err
	}
	if len(raw) != mldsa65.PrivateKeySize {
		return nil, errors.New("invalid ML-DSA-65 private key length")
	}
	var sk mldsa65.PrivateKey
	if err := sk.UnmarshalBinary(raw); err != nil {
		return nil, err
	}
	pk, ok := sk.Public().(*mldsa65.PublicKey)
	if !ok {
		return nil, errors.New("failed to derive ML-DSA-65 public key")
	}
	return buildKeyPair(pk, &sk), nil
}

func buildKeyPair(pk *mldsa65.PublicKey, sk *mldsa65.PrivateKey) *KeyPair {
	pubBytes := pk.Bytes()
	privBytes := sk.Bytes()
	return &KeyPair{
		Address:    DeriveAddress(pubBytes),
		PublicKey:  pk,
		PrivateKey: sk,
		PubBytes:   pubBytes,
		PubHex:     hex.EncodeToString(pubBytes),
		PrivHex:    hex.EncodeToString(privBytes),
	}
}

func DeriveAddress(pubBytes []byte) string {
	sum := sha3.Sum256(pubBytes)
	return AddressPrefix + hex.EncodeToString(sum[:20])
}

func IsValidAddress(addr string) bool {
	if !strings.HasPrefix(addr, AddressPrefix) || len(addr) != len(AddressPrefix)+40 {
		return false
	}
	_, err := hex.DecodeString(addr[len(AddressPrefix):])
	return err == nil
}

func SignTx(sk *mldsa65.PrivateKey, msg []byte) ([]byte, error) {
	sig := make([]byte, mldsa65.SignatureSize)
	if err := mldsa65.SignTo(sk, msg, TxContext, false, sig); err != nil {
		return nil, err
	}
	return sig, nil
}

func VerifyTx(pubBytes, msg, sig []byte) bool {
	if len(pubBytes) != mldsa65.PublicKeySize || len(sig) != mldsa65.SignatureSize {
		return false
	}
	var pk mldsa65.PublicKey
	if err := pk.UnmarshalBinary(pubBytes); err != nil {
		return false
	}
	return mldsa65.Verify(&pk, msg, TxContext, sig)
}

func DeriveAddressFromPubHex(pubHex string) (string, []byte, error) {
	raw, err := hex.DecodeString(strings.TrimPrefix(strings.TrimSpace(pubHex), "0x"))
	if err != nil {
		return "", nil, errors.New("invalid public key hex")
	}
	if len(raw) != mldsa65.PublicKeySize {
		return "", nil, errors.New("invalid ML-DSA-65 public key length")
	}
	var pk mldsa65.PublicKey
	if err := pk.UnmarshalBinary(raw); err != nil {
		return "", nil, errors.New("malformed ML-DSA-65 public key")
	}
	return DeriveAddress(raw), raw, nil
}

func SignAction(sk *mldsa65.PrivateKey, msg []byte) ([]byte, error) {
	sig := make([]byte, mldsa65.SignatureSize)
	if err := mldsa65.SignTo(sk, msg, ActionContext, false, sig); err != nil {
		return nil, err
	}
	return sig, nil
}

func VerifyAction(pubBytes, msg, sig []byte) bool {
	if len(pubBytes) != mldsa65.PublicKeySize || len(sig) != mldsa65.SignatureSize {
		return false
	}
	var pk mldsa65.PublicKey
	if err := pk.UnmarshalBinary(pubBytes); err != nil {
		return false
	}
	return mldsa65.Verify(&pk, msg, ActionContext, sig)
}

func VerifyTxParsed(pk *mldsa65.PublicKey, msg, sig []byte) bool {
	if pk == nil || len(sig) != mldsa65.SignatureSize {
		return false
	}
	return mldsa65.Verify(pk, msg, TxContext, sig)
}

func SignAttestation(sk *mldsa65.PrivateKey, msg []byte) ([]byte, error) {
	sig := make([]byte, mldsa65.SignatureSize)
	if err := mldsa65.SignTo(sk, msg, BFTContext, false, sig); err != nil {
		return nil, err
	}
	return sig, nil
}

func VerifyAttestation(pk *mldsa65.PublicKey, msg, sig []byte) bool {
	if pk == nil || len(sig) != mldsa65.SignatureSize {
		return false
	}
	return mldsa65.Verify(pk, msg, BFTContext, sig)
}

func Hash256(parts ...[]byte) [32]byte {
	h := sha3.New256()
	for _, p := range parts {
		h.Write(p)
	}
	var out [32]byte
	h.Sum(out[:0])
	return out
}

func ComputeMerkleRoot(hashes [][32]byte) [32]byte {
	if len(hashes) == 0 {
		return [32]byte{}
	}
	level := make([][32]byte, len(hashes))
	copy(level, hashes)
	for len(level) > 1 {
		nextLen := (len(level) + 1) / 2
		next := make([][32]byte, nextLen)
		for i := 0; i < nextLen; i++ {
			left := level[2*i]
			right := left
			if 2*i+1 < len(level) {
				right = level[2*i+1]
			}
			next[i] = Hash256(left[:], right[:])
		}
		level = next
	}
	return level[0]
}
