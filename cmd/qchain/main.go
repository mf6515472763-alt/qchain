package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"

	"qchain/internal/api"
	"qchain/internal/auth"
	"qchain/internal/chain"
)

func main() {
	host := flag.String("host", "127.0.0.1", "HTTP bind host (overridden by HOST env)")
	port := flag.Int("port", 8545, "HTTP port for QChain node & explorer (overridden by PORT env)")
	webDir := flag.String("web", "/workspace/qchain/web", "Path to web explorer assets")
	dataDir := flag.String("data", "", "Path to persistent auth/KYC data directory (overridden by DATA_DIR env)")
	benchCount := flag.Int("bench", 0, "Run CLI TPS benchmark with N transactions and exit")
	flag.Parse()

	bindHost := *host
	if envHost := os.Getenv("HOST"); envHost != "" {
		bindHost = envHost
	}
	bindPort := *port
	if envPort := os.Getenv("PORT"); envPort != "" {
		if p, err := strconv.Atoi(envPort); err == nil && p > 0 {
			bindPort = p
		}
	}

	node := chain.NewNode()

	if *benchCount > 0 {
		res, err := node.RunBenchmark(*benchCount)
		if err != nil {
			log.Fatalf("benchmark failed: %v", err)
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(res)
		return
	}

	authStore, err := auth.NewStore(*dataDir)
	if err != nil {
		log.Fatalf("init auth store failed: %v", err)
	}
	node.Start()
	srv := api.NewServer(node, authStore, *webDir)
	addr := fmt.Sprintf("%s:%d", bindHost, bindPort)
	log.Printf("QChain (QTM) Post-Quantum L1 Testnet listening on http://%s", addr)
	log.Printf("Faucet Treasury: %s", node.FaucetAddress())
	log.Printf("Mobile Mining Pool (40%%): %s", node.MiningPoolAddress())
	log.Printf("Security & KYC Store initialized (v1.2.1 · 1-Account-1-Wallet enabled)")

	httpSrv := &http.Server{
		Addr:    addr,
		Handler: srv,
	}

	go func() {
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
		<-sigCh
		node.Stop()
		_ = httpSrv.Close()
		os.Exit(0)
	}()

	if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("server error: %v", err)
	}
}
