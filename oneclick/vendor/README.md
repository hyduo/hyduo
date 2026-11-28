# vendor — third-party files, not edited

- `curves/`, `hashes/` — @noble/curves **1.8.0** and @noble/hashes **1.4.0** ESM files (only the import closure of `curves/secp256k1.js`,
  `hashes/sha3.js`, `hashes/utils.js`; 15 files), byte-identical to the npm packages except the import lines rewritten to relative paths
  (see VERSION). Used for secp256k1 signing (RFC 6979, low-s) and keccak-256 of the Hyperliquid agent.
- `lighter/lighter-signer-web.wasm` — official release asset of github.com/elliottech/lighter-go **v1.0.12** (built from `web-wasm/`),
  7 584 174 bytes, sha256 `95c9dd38373405691498c52c0feb72338e6bb00e90362227efe59fb12523c5ae`. Mainnet use = chain id 304 passed to `_createClient`.
- `lighter/wasm_exec.js` — Go's glue from golang/go **go1.23.1** `misc/wasm/wasm_exec.js`.

Check the wasm yourself: `shasum -a 256 lighter/lighter-signer-web.wasm`.
