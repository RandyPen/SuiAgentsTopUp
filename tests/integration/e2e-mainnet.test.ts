/**
 * End-to-end test against Sui mainnet.
 *
 * Why mainnet: Cetus Aggregator V3 endpoints route through real on-chain
 * liquidity. There is no testnet variant. Tests use very small amounts
 * (single-cent magnitudes) and are gated behind MAINNET_E2E so CI doesn't
 * accidentally trigger them.
 *
 * Required env vars (when MAINNET_E2E=1):
 *   E2E_FUNDER_SECRET_KEY  — bech32 secret key (suiprivkey1...) of a wallet that
 *                            already holds a small amount of SUI on mainnet (used
 *                            to fund the per-user deposit address).
 *   E2E_USER_SECRET_KEY    — bech32 secret key of the simulated end-user.
 *
 * Optional:
 *   E2E_DEPOSIT_AMOUNT_MIST  default 10_000_000 (0.01 SUI)
 *   E2E_SWAP_AMOUNT_MIST     default 5_000_000  (0.005 SUI for the swap leg)
 *
 * Run:
 *   MAINNET_E2E=1 \
 *   E2E_FUNDER_SECRET_KEY=suiprivkey1... \
 *   E2E_USER_SECRET_KEY=suiprivkey1... \
 *   bun test tests/integration/e2e-mainnet.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, existsSync, rmSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";

const E2E = process.env.MAINNET_E2E === "1";
const describeIf = E2E ? describe : describe.skip;

describeIf("e2e against Sui mainnet", () => {
  // Bootstrap env BEFORE any module that calls loadConfig().
  const TMP_DIR = "./data/e2e";
  const SEED_FILE = `${TMP_DIR}/seed-${Date.now()}.enc`;
  const DB_FILE = `${TMP_DIR}/test-${Date.now()}.db`;
  const ADMIN_TOKEN = "e2e-" + "x".repeat(28);
  const PASSPHRASE = "e2e-test-passphrase-" + Date.now();

  const FUNDER_SK = process.env.E2E_FUNDER_SECRET_KEY!;
  const USER_SK = process.env.E2E_USER_SECRET_KEY!;
  const DEPOSIT_MIST = BigInt(process.env.E2E_DEPOSIT_AMOUNT_MIST ?? "10000000");
  const SWAP_MIST = BigInt(process.env.E2E_SWAP_AMOUNT_MIST ?? "5000000");

  const USDC_TYPE =
    "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC";

  let server: any;
  let port: number;
  let baseUrl: string;
  let userKp: any;
  let funderKp: any;

  beforeAll(async () => {
    if (!FUNDER_SK || !USER_SK) {
      throw new Error("E2E_FUNDER_SECRET_KEY and E2E_USER_SECRET_KEY required");
    }
    mkdirSync(TMP_DIR, { recursive: true });

    process.env.SUI_NETWORK = "mainnet";
    process.env.PORT = "0";
    process.env.ADMIN_TOKEN = ADMIN_TOKEN;
    process.env.SEED_FILE = SEED_FILE;
    process.env.SEED_PASSPHRASE = PASSPHRASE;
    process.env.DB_FILE = DB_FILE;
    process.env.WATCHER_INTERVAL_MS = "2000";

    const { encryptSeed } = await import("../../src/keys/seed.ts");
    encryptSeed(new Uint8Array(randomBytes(64)), PASSPHRASE, SEED_FILE);

    const { openDb } = await import("../../src/db/client.ts");
    openDb(DB_FILE);

    const { upsertRate } = await import("../../src/services/ledger.ts");
    upsertRate("0x2::sui::SUI", "1000", "1000000000", "e2e-bootstrap");

    const { startServer } = await import("../../src/api/server.ts");
    server = startServer(0);
    port = server.port;
    baseUrl = `http://localhost:${port}`;

    const { Ed25519Keypair } = await import("@mysten/sui/keypairs/ed25519");
    userKp = Ed25519Keypair.fromSecretKey(USER_SK);
    funderKp = Ed25519Keypair.fromSecretKey(FUNDER_SK);
  });

  afterAll(async () => {
    server?.stop?.();
    if (existsSync(SEED_FILE)) rmSync(SEED_FILE);
    if (existsSync(DB_FILE)) rmSync(DB_FILE);
  });

  test("register user → deposit address derived deterministically", async () => {
    const userAddr = userKp.toSuiAddress();
    const r = await fetch(`${baseUrl}/v1/users`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sui_address: userAddr }),
    });
    expect(r.status).toBe(200);
    const body = (await r.json()) as any;
    expect(body.deposit_address).toMatch(/^0x[0-9a-fA-F]+$/);
    expect(body.sui_address).toBe(userAddr);

    // Idempotent.
    const r2 = await fetch(`${baseUrl}/v1/users`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sui_address: userAddr }),
    });
    expect(((await r2.json()) as any).deposit_address).toBe(body.deposit_address);
  });

  test("on-chain deposit → watcher credits user", async () => {
    const userAddr = userKp.toSuiAddress();
    const userResp = await fetch(`${baseUrl}/v1/users/${userAddr}`);
    const { deposit_address } = (await userResp.json()) as any;

    // Funder sends DEPOSIT_MIST SUI to the deposit address on mainnet.
    const { Transaction } = await import("@mysten/sui/transactions");
    const { getSuiClient } = await import("../../src/sui/client.ts");
    const client = getSuiClient();
    const tx = new Transaction();
    tx.setSender(funderKp.toSuiAddress());
    const [coin] = tx.splitCoins(tx.gas, [DEPOSIT_MIST]);
    tx.transferObjects([coin!], deposit_address);

    const result = await client.signAndExecuteTransaction({
      transaction: tx,
      signer: funderKp,
      include: { effects: true },
    });
    expect(result.$kind).toBe("Transaction");

    // Trigger watcher tick.
    const { createWatcher } = await import("../../src/services/watcher.ts");
    const w = createWatcher();
    // Poll up to 30s for the deposit to appear.
    let credits = 0;
    for (let i = 0; i < 15 && credits === 0; i++) {
      await w.tick();
      const resp = await fetch(`${baseUrl}/v1/users/${userAddr}`);
      credits = ((await resp.json()) as any).credits;
      if (credits === 0) await new Promise((r) => setTimeout(r, 2000));
    }
    expect(credits).toBeGreaterThan(0);
  }, 60_000);

  test("consume: valid signature debits credits; replay rejected", async () => {
    const userAddr = userKp.toSuiAddress();
    const beforeResp = await fetch(`${baseUrl}/v1/users/${userAddr}`);
    const beforeCredits = ((await beforeResp.json()) as any).credits;
    expect(beforeCredits).toBeGreaterThan(0);

    const msg = new TextEncoder().encode("e2e-service-call-" + randomUUID());
    const { signature } = await userKp.signPersonalMessage(msg);
    const { bytesToBase64 } = await import("../../src/lib/canonical.ts");
    const message_b64 = bytesToBase64(msg);

    const charge = Math.min(beforeCredits, 3);
    const nonce = randomUUID();
    const r = await fetch(`${baseUrl}/v1/services/consume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sui_address: userAddr,
        message_b64,
        signature,
        credits: charge,
        nonce,
      }),
    });
    expect(r.status).toBe(200);
    const body = (await r.json()) as any;
    expect(body.remaining_credits).toBe(beforeCredits - charge);

    // Replay
    const r2 = await fetch(`${baseUrl}/v1/services/consume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sui_address: userAddr,
        message_b64,
        signature,
        credits: charge,
        nonce,
      }),
    });
    expect(r2.status).toBe(409);
  });

  test("admin transfer requires bearer; treasury transfer succeeds", async () => {
    const userAddr = userKp.toSuiAddress();
    const userResp = await fetch(`${baseUrl}/v1/users/${userAddr}`);
    const { deposit_address } = (await userResp.json()) as any;

    // Without bearer
    const noAuth = await fetch(`${baseUrl}/v1/admin/treasury/transfer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        deposit_address,
        coin_type: "0x2::sui::SUI",
        amount: "1000000",
        recipient: funderKp.toSuiAddress(),
      }),
    });
    expect(noAuth.status).toBe(401);

    // With bearer
    const ok = await fetch(`${baseUrl}/v1/admin/treasury/transfer`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ADMIN_TOKEN}`,
      },
      body: JSON.stringify({
        deposit_address,
        coin_type: "0x2::sui::SUI",
        amount: "1000000",
        recipient: funderKp.toSuiAddress(),
      }),
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as any;
    expect(body.digest).toMatch(/^[1-9A-HJ-NP-Za-km-z]+$/);
  }, 60_000);

  test("treasury swap via Cetus aggregator (SUI → USDC)", async () => {
    const userAddr = userKp.toSuiAddress();
    const userResp = await fetch(`${baseUrl}/v1/users/${userAddr}`);
    const { deposit_address } = (await userResp.json()) as any;

    const r = await fetch(`${baseUrl}/v1/admin/treasury/swap`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ADMIN_TOKEN}`,
      },
      body: JSON.stringify({
        deposit_address,
        from_coin: "0x2::sui::SUI",
        to_coin: USDC_TYPE,
        amount_in: SWAP_MIST.toString(),
        slippage: 0.01,
      }),
    });
    expect(r.status).toBe(200);
    const body = (await r.json()) as any;
    expect(body.digest).toMatch(/^[1-9A-HJ-NP-Za-km-z]+$/);
  }, 90_000);
});
