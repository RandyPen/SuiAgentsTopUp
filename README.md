# Sui Agents Top-Up

Custodial top-up + credit-ledger backend for AI agents on Sui.

End users deposit Sui-chain coins to per-user addresses derived from a single master seed; the backend converts deposited amounts into off-chain "credits" at a per-coin rate set by the operator. AI agents authenticate user service requests by relaying a Sui personal-message signature; on a valid signature the backend debits credits. Once deposited, on-chain funds belong to the operator's treasury — admin endpoints transfer/swap them out via Cetus Aggregator.

## Quick start

```sh
bun install

# 1. Pick an admin token and passphrase, copy the env template
cp .env.example .env
$EDITOR .env  # set ADMIN_TOKEN and SEED_PASSPHRASE

# 2. Generate and encrypt a master seed (passphrase from .env)
SEED_PASSPHRASE=$(grep '^SEED_PASSPHRASE=' .env | cut -d= -f2-) \
  bun run encrypt-seed -- --random

# 3. Run
bun run start
```

The service prints the listening port on startup and begins polling Sui via gRPC.

## Configuration (env vars)

| Var | Default | Notes |
|---|---|---|
| `SUI_NETWORK` | `mainnet` | `mainnet` / `testnet` / `devnet`. Cetus aggregator only has real liquidity on mainnet. |
| `SUI_GRPC_URL` | per-network public Mysten endpoint | Override the gRPC-web base URL. |
| `PORT` | `3000` | HTTP port. |
| `ADMIN_TOKEN` | — | Bearer token required on `/v1/admin/*`. ≥16 chars. |
| `SEED_FILE` | `./data/seed.enc` | AES-GCM-encrypted master seed. |
| `SEED_PASSPHRASE` | — | Passphrase for `SEED_FILE`. |
| `DB_FILE` | `./data/app.db` | SQLite path. |
| `WATCHER_INTERVAL_MS` | `5000` | Deposit-watcher polling interval. |

## API

### Public (no auth)

| Method | Path | Body | Returns |
|---|---|---|---|
| `POST` | `/v1/users` | `{ sui_address }` | `{ sui_address, deposit_address }` (idempotent) |
| `GET` | `/v1/users/:sui_address` | — | `{ sui_address, deposit_address, credits }` |
| `POST` | `/v1/services/verify` | `{ sui_address, message_b64, signature }` | `{ valid: true }` or 401 |
| `POST` | `/v1/services/consume` | `{ sui_address, message_b64, signature, credits, nonce, memo? }` | `{ status: "ok", remaining_credits }` |

### Admin (`Authorization: Bearer $ADMIN_TOKEN`)

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/v1/admin/credit-rates` | List configured rates |
| `POST` | `/v1/admin/credit-rates` | Upsert `{ coin_type, rate_num, rate_den, updated_by? }` |
| `POST` | `/v1/admin/treasury/transfer` | `{ deposit_address, coin_type, amount, recipient }` |
| `POST` | `/v1/admin/treasury/swap` | `{ deposit_address, from_coin, to_coin, amount_in, slippage }` (Cetus) |
| `GET` | `/v1/admin/treasury/holdings` | Aggregate on-chain balances across all deposit addresses |
| `GET` | `/v1/admin/users/:sui_address` | Full user record |
| `POST` | `/v1/admin/users/:sui_address/credits` | `{ delta, reason }` manual adjust |

### Error codes

`invalid_signature` (401) · `replay_nonce` (409) · `insufficient_credits` (402) · `not_registered` (404) · `aggregator_error` (502) · `onchain_failure` (500) · `insufficient_gas` (402) · `unauthorized` (401) · `invalid_request` (400)

## Service-request signing (client side)

The user signs **arbitrary project-defined bytes** with their Sui keypair (`signPersonalMessage`). The AI agent forwards the bytes (base64) and signature to `/v1/services/consume`; the backend never inspects the contents. Example client code:

```ts
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";

const kp = Ed25519Keypair.fromSecretKey(/* user's sk */);
const message = new TextEncoder().encode(JSON.stringify({
  action: "translate", input: "hello", at: Date.now(),
}));
const { signature } = await kp.signPersonalMessage(message);

await fetch("https://service/v1/services/consume", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    sui_address: kp.toSuiAddress(),
    message_b64: btoa(String.fromCharCode(...message)),
    signature,
    credits: 5,
    nonce: crypto.randomUUID(),
  }),
});
```

## Architecture

- **HD custody.** Each user gets a fresh deposit address derived from the encrypted master seed via `m/44'/784'/0'/0'/{index}'`. The backend signs all on-chain operations.
- **Watcher.** Polls `listBalances` per registered deposit address via gRPC. Persists each (deposit_address, coin_type) → last-seen balance in `address_balances`. On a positive delta, computes `credits = floor(delta * rate_num / rate_den)`, appends a row to `deposits`, and increments `users.credits`. The cache survives restarts so we never double-credit.
- **Verify-and-charge.** Nonce inserted up-front in `service_charges` (PK gives replay protection). Then `verifyPersonalMessageSignature` checks the signature against the claimed Sui address. Credit debit runs inside a per-`sui_address` mutex.
- **Treasury.** Admin endpoints look up the user's `derivation_index`, derive the keypair, and sign transfer/swap txs with that key. Swaps go via Cetus Aggregator's HTTP API (`find_routes` → `swap_v3` returns unsigned bytes → we sign locally).

## Tests

```sh
bun test              # unit tests, no network
MAINNET_E2E=1 bun test:e2e   # mainnet integration (small amounts, real funds)
```

The E2E test requires a funded mainnet test wallet — see `tests/integration/e2e-mainnet.test.ts` for env vars (`E2E_FUNDER_SECRET_KEY`, `E2E_USER_SECRET_KEY`) and details.

## Out of scope (current MVP)

- User-facing withdrawals (no `/v1/users/:addr/withdraw` — funds are operator-owned post-deposit).
- Multi-process scaling of the watcher (single-process locks).
- KMS-backed seed (encrypted-file with passphrase only).
- Per-tx-digest deposit idempotency: the watcher uses balance-delta polling, so multiple deposits between polls aggregate into one credit event. Acceptable for MVP.
