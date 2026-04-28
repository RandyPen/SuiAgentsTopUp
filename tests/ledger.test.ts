import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { mkdirSync } from "node:fs";

// Test plumbing: prepare env BEFORE importing config-dependent modules.
mkdirSync("./data", { recursive: true });
process.env.SUI_NETWORK = "mainnet";
process.env.PORT = "0";
process.env.ADMIN_TOKEN = "x".repeat(32);
process.env.SEED_FILE = "./data/test-seed.enc";
process.env.SEED_PASSPHRASE = "unit-test-passphrase";
process.env.DB_FILE = ":memory:";
process.env.WATCHER_INTERVAL_MS = "60000";

import { encryptSeed } from "../src/keys/seed.ts";
import { existsSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";

if (existsSync(process.env.SEED_FILE!)) rmSync(process.env.SEED_FILE!);
encryptSeed(new Uint8Array(randomBytes(64)), process.env.SEED_PASSPHRASE!, process.env.SEED_FILE!);

import { openDb, resetDbForTest } from "../src/db/client.ts";
import { registerUser } from "../src/services/registration.ts";
import { adjustCredits, debitCredits, upsertRate, listRates, LedgerError } from "../src/services/ledger.ts";
import { consume, VerifyError } from "../src/services/verify.ts";
import { withLock } from "../src/lib/locks.ts";
import { bytesToBase64 } from "../src/lib/canonical.ts";

beforeAll(() => {
  resetDbForTest();
  openDb(":memory:");
});

afterEach(() => {
  // Each describe block resets fresh.
  resetDbForTest();
  openDb(":memory:");
});

describe("ledger.upsertRate / listRates", () => {
  test("upsert and list round-trip", () => {
    upsertRate("0x2::sui::SUI", "1000", "1000000000", "test");
    upsertRate("0xfoo::usdc::USDC", "100", "1000000", null);
    const rates = listRates();
    expect(rates.length).toBe(2);
    expect(rates.find((r) => r.coin_type === "0x2::sui::SUI")?.rate_num).toBe("1000");
  });

  test("rejects bad inputs", () => {
    expect(() => upsertRate("c", "-1", "1", null)).toThrow(LedgerError);
    expect(() => upsertRate("c", "1", "0", null)).toThrow(LedgerError);
  });
});

describe("ledger.debitCredits / adjustCredits", () => {
  test("debit drains credits and rejects overdraft", () => {
    const kp = Ed25519Keypair.generate();
    const u = registerUser(kp.toSuiAddress());
    adjustCredits(u.sui_address, 100);
    expect(debitCredits(u.sui_address, 30)).toBe(70);
    expect(debitCredits(u.sui_address, 70)).toBe(0);
    expect(() => debitCredits(u.sui_address, 1)).toThrow(LedgerError);
  });

  test("adjustCredits rejects negative balance", () => {
    const kp = Ed25519Keypair.generate();
    const u = registerUser(kp.toSuiAddress());
    expect(() => adjustCredits(u.sui_address, -1)).toThrow(LedgerError);
  });

  test("concurrent debits via lock serialize correctly", async () => {
    const kp = Ed25519Keypair.generate();
    const u = registerUser(kp.toSuiAddress());
    adjustCredits(u.sui_address, 5);
    let succeeded = 0;
    const tasks = Array.from({ length: 10 }, () =>
      withLock(u.sui_address, async () => {
        try {
          debitCredits(u.sui_address, 1);
          succeeded += 1;
        } catch {}
      }),
    );
    await Promise.all(tasks);
    expect(succeeded).toBe(5);
  });
});

describe("consume (verify + charge)", () => {
  async function setUp() {
    const kp = Ed25519Keypair.generate();
    const u = registerUser(kp.toSuiAddress());
    adjustCredits(u.sui_address, 10);
    return { kp, address: u.sui_address };
  }

  test("happy path debits credits and returns remaining", async () => {
    const { kp, address } = await setUp();
    const msg = new TextEncoder().encode("doSomething");
    const { signature } = await kp.signPersonalMessage(msg);
    const result = await consume({
      sui_address: address,
      message_b64: bytesToBase64(msg),
      signature,
      credits: 3,
      nonce: "n1",
    });
    expect(result.status).toBe("ok");
    expect(result.remaining_credits).toBe(7);
  });

  test("replay nonce → 409", async () => {
    const { kp, address } = await setUp();
    const msg = new TextEncoder().encode("again");
    const { signature } = await kp.signPersonalMessage(msg);
    await consume({
      sui_address: address,
      message_b64: bytesToBase64(msg),
      signature,
      credits: 1,
      nonce: "dup",
    });
    await expect(
      consume({
        sui_address: address,
        message_b64: bytesToBase64(msg),
        signature,
        credits: 1,
        nonce: "dup",
      }),
    ).rejects.toMatchObject({ code: "replay_nonce" });
  });

  test("wrong-keypair signature → invalid_signature", async () => {
    const { address } = await setUp();
    const otherKp = Ed25519Keypair.generate();
    const msg = new TextEncoder().encode("x");
    const { signature } = await otherKp.signPersonalMessage(msg);
    await expect(
      consume({
        sui_address: address,
        message_b64: bytesToBase64(msg),
        signature,
        credits: 1,
        nonce: "fakeSig",
      }),
    ).rejects.toMatchObject({ code: "invalid_signature" });
  });

  test("insufficient_credits when over balance", async () => {
    const { kp, address } = await setUp();
    const msg = new TextEncoder().encode("expensive");
    const { signature } = await kp.signPersonalMessage(msg);
    await expect(
      consume({
        sui_address: address,
        message_b64: bytesToBase64(msg),
        signature,
        credits: 1000,
        nonce: "tooMuch",
      }),
    ).rejects.toMatchObject({ code: "insufficient_credits" });
  });
});

// Suppress unused
void VerifyError;
