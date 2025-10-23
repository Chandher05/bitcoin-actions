Simple Bitcoin Send (build, sign, broadcast)

This small CLI builds a P2WPKH transaction, signs it with a provided WIF key, prints the DER signatures before broadcasting, and then broadcasts via either Bitcoin Core RPC or an explorer API.

Usage

- Install deps (already included):
  - `npm install`
- Run:
  - Core RPC example:
    - `NETWORK=testnet WIF=... TO_ADDRESS=... AMOUNT_SATS=... FEE_RATE=5 UTXO_MODE=core CORE_RPC_URL=http://127.0.0.1:18332 CORE_RPC_USER=rpcuser CORE_RPC_PASS=rpcpass BROADCAST_MODE=core node index.js`
  - Esplora (e.g., Blockstream or custom) example:
    - `NETWORK=testnet PRIVATE_KEY=<hex> TO_ADDRESS=<addr> AMOUNT_SATS=10000 FEE_RATE=5 UTXO_MODE=explorer BROADCAST_MODE=explorer BTC_ESPLORA_URL=https://blockstream.info/testnet node index.js`

Environment variables

- `NETWORK`: `mainnet` | `testnet` | `regtest` (default: `mainnet`)
- `WIF`: Private key in WIF for a P2WPKH sender (required if no PRIVATE_KEY)
- `PRIVATE_KEY`: Hex-encoded private key (supports `0x` prefix) (required if no WIF)
- `TO_ADDRESS`: Destination address (required)
- `AMOUNT_SATS`: Amount to send in sats (required)
- `FEE_RATE`: Fee rate in sat/vB (default: `5`)
- `DRY_RUN`: `true` to skip broadcast (default: `false`)

UTXO source

- `UTXO_MODE=core` (default): use bitcoind JSON-RPC
  - `CORE_RPC_URL`: e.g., `http://127.0.0.1:8332`
  - `CORE_RPC_USER`, `CORE_RPC_PASS`
- `UTXO_MODE=explorer`: use a REST/Esplora endpoint
  - `EXPLORER_UTXO_URL_TEMPLATE`: GET URL with `{address}` placeholder, returns an array of UTXOs with `txid`, `vout`, `value` (sats).
  - Or set `BTC_ESPLORA_URL` to auto-derive endpoints (uses `<base>/api/address/{address}/utxo`).

Broadcast target

- `BROADCAST_MODE=core`: use bitcoind JSON-RPC `sendrawtransaction` (requires same CORE env as above)
- `BROADCAST_MODE=explorer`: use a REST/Esplora endpoint
  - `BROADCAST_URL`: POST URL to send the raw hex (optional if `BTC_ESPLORA_URL` set)
  - `BROADCAST_FORMAT`: `json` (default) or `raw` (Esplora defaults to `raw` at `<base>/api/tx`)
  - `BROADCAST_HEX_KEY`: JSON key for hex when `BROADCAST_FORMAT=json` (default: `hex`)

Notes

- Supports only P2WPKH (bech32) sending from the provided key.
- UTXO selection is greedy with approximate fee estimation; change below dust is added to fee.
- The script prints the DER signatures (with sighash byte) before broadcasting.

Signet quick start (Surge endpoints)

- Ensure your key has signet funds (use faucet if needed).
- Run with Esplora auto endpoints:
  - `NETWORK=signet PRIVATE_KEY=<hex> TO_ADDRESS=<dest> AMOUNT_SATS=10000 FEE_RATE=5 UTXO_MODE=explorer BROADCAST_MODE=explorer BTC_ESPLORA_URL=https://esplora.signet.surge.dev node index.js`

