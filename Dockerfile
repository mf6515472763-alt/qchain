# QChain (QTM) Post-Quantum Layer-1 Testnet Node & Web Explorer
FROM golang:alpine AS builder
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ ./cmd/
COPY internal/ ./internal/
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /out/qchain-node ./cmd/qchain \
 && GOOS=js GOARCH=wasm go build -ldflags="-s -w" -o /out/qchain-signer.wasm ./cmd/qchain-wasm \
 && cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" /out/wasm_exec.js

FROM alpine:3.21
RUN apk add --no-cache ca-certificates
WORKDIR /app
COPY --from=builder /out/qchain-node /app/qchain-node
COPY web/ /app/web/
COPY --from=builder /out/qchain-signer.wasm /app/web/qchain-signer.wasm
COPY --from=builder /out/wasm_exec.js /app/web/wasm_exec.js
ENV HOST=0.0.0.0
ENV PORT=8545
ENV DATA_DIR=/app/data
RUN mkdir -p /app/data
EXPOSE 8545
ENTRYPOINT ["/app/qchain-node", "--web", "/app/web"]
