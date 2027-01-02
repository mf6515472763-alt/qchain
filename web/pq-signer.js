/* QChain On-Device Post-Quantum ML-DSA-65 Signer (NIST FIPS 204 via Go WASM)
 * Private keys are generated, imported, and used for signing strictly on the user's device.
 * Private keys are NEVER transmitted to any server.
 */
(() => {
  let readyPromise = null;

  function randomHex(bytes = 12) {
    const arr = new Uint8Array(bytes);
    crypto.getRandomValues(arr);
    return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function isRealMLDSA65PrivateKey(hex) {
    if (typeof hex !== "string") return false;
    const clean = hex.trim().replace(/^0x/i, "");
    return /^[0-9a-fA-F]{8064}$/.test(clean);
  }

  function ready() {
    if (window.QChainWasmSigner) return Promise.resolve(window.QChainWasmSigner);
    if (readyPromise) return readyPromise;
    readyPromise = (async () => {
      if (typeof window.Go !== "function") {
        throw new Error("wasm_exec.js not loaded");
      }
      const go = new window.Go();
      const wasmUrl = "qchain-signer.wasm";
      let inst;
      try {
        if (typeof WebAssembly.instantiateStreaming === "function") {
          const resp = await fetch(wasmUrl);
          if (!resp.ok) throw new Error("Failed to fetch " + wasmUrl + " (" + resp.status + ")");
          try {
            const out = await WebAssembly.instantiateStreaming(resp.clone(), go.importObject);
            inst = out.instance;
          } catch {
            const buf = await resp.arrayBuffer();
            const out = await WebAssembly.instantiate(buf, go.importObject);
            inst = out.instance;
          }
        } else {
          const resp = await fetch(wasmUrl);
          if (!resp.ok) throw new Error("Failed to fetch " + wasmUrl + " (" + resp.status + ")");
          const buf = await resp.arrayBuffer();
          const out = await WebAssembly.instantiate(buf, go.importObject);
          inst = out.instance;
        }
      } catch (err) {
        readyPromise = null;
        throw err;
      }
      // Run Go WASM main (never exits due to select{})
      go.run(inst);
      // Wait briefly until global QChainWasmSigner is registered
      for (let i = 0; i < 100; i++) {
        if (window.QChainWasmSigner) return window.QChainWasmSigner;
        await new Promise((r) => setTimeout(r, 10));
      }
      readyPromise = null;
      throw new Error("QChainWasmSigner failed to initialize");
    })();
    return readyPromise;
  }

  function parseWasmResult(raw) {
    const obj = JSON.parse(String(raw || "{}"));
    if (obj.error) throw new Error(obj.error);
    return obj;
  }

  async function generateKeyPair() {
    const wasm = await ready();
    return parseWasmResult(wasm.generateKeyPair());
  }

  async function importPrivateKey(privHex) {
    const wasm = await ready();
    return parseWasmResult(wasm.importPrivateKey(String(privHex || "").trim()));
  }

  async function deriveAddress(pubHex) {
    const wasm = await ready();
    return parseWasmResult(wasm.deriveAddress(String(pubHex || "").trim())).address;
  }

  async function signTransaction({ privateKeyHex, to, amountMicro, feeMicro = 1000, nonce = 0, timestamp = Date.now(), memo = "" }) {
    const wasm = await ready();
    return parseWasmResult(
      wasm.signTransaction(
        String(privateKeyHex || "").trim(),
        String(to || "").trim(),
        String(Math.round(Number(amountMicro))),
        String(Math.round(Number(feeMicro))),
        String(Math.round(Number(nonce))),
        String(Math.round(Number(timestamp))),
        String(memo || "")
      )
    );
  }

  async function signAction(privateKeyHex, buildMessage) {
    const wasm = await ready();
    const timestamp = Date.now();
    const actionNonce = randomHex(12);
    const message = typeof buildMessage === "function" ? buildMessage(timestamp, actionNonce) : String(buildMessage);
    const res = parseWasmResult(wasm.signAction(String(privateKeyHex || "").trim(), message));
    return {
      address: res.address,
      publicKeyHex: res.publicKeyHex,
      signatureHex: res.signatureHex,
      timestamp,
      actionNonce,
    };
  }

  // Kick off background WASM load early
  if (typeof window !== "undefined") {
    window.QChainSigner = {
      ready,
      generateKeyPair,
      importPrivateKey,
      deriveAddress,
      isRealMLDSA65PrivateKey,
      signTransaction,
      signAction,
    };
    window.addEventListener("DOMContentLoaded", () => {
      ready().catch(() => {});
    });
  }
})();
