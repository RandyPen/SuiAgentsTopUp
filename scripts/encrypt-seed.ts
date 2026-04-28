#!/usr/bin/env bun
/**
 * Encrypt a master seed for the backend.
 *
 * Usage:
 *   bun run encrypt-seed -- --random            # generate a new 64-byte seed
 *   bun run encrypt-seed -- --hex <hex-bytes>   # use an existing seed (hex)
 *
 * Reads passphrase from SEED_PASSPHRASE env var. Writes to SEED_FILE
 * (default ./data/seed.enc) with mode 0600.
 */
import { mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { encryptSeed } from "../src/keys/seed.ts";

function parseArgs(argv: string[]): { random: boolean; hex?: string } {
  const args = argv.slice(2);
  if (args.includes("--random")) return { random: true };
  const hexIdx = args.indexOf("--hex");
  if (hexIdx >= 0 && hexIdx + 1 < args.length) {
    return { random: false, hex: args[hexIdx + 1] };
  }
  return { random: true };
}

function main() {
  const passphrase = process.env.SEED_PASSPHRASE;
  if (!passphrase || passphrase.length < 8) {
    console.error("SEED_PASSPHRASE env var must be set (>=8 chars)");
    process.exit(1);
  }
  const outPath = process.env.SEED_FILE ?? "./data/seed.enc";
  if (existsSync(outPath)) {
    console.error(`Refusing to overwrite existing seed file: ${outPath}`);
    console.error("Delete it first if you really mean to replace it.");
    process.exit(1);
  }
  mkdirSync(dirname(outPath), { recursive: true });

  const { random, hex } = parseArgs(process.argv);
  let seed: Uint8Array;
  if (random) {
    seed = new Uint8Array(randomBytes(64));
    console.error("[encrypt-seed] generated new 64-byte random seed");
  } else if (hex) {
    const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
    if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2 !== 0) {
      console.error("--hex value is not valid hex");
      process.exit(1);
    }
    seed = new Uint8Array(Buffer.from(clean, "hex"));
    if (seed.length < 32) {
      console.error("seed must be at least 32 bytes");
      process.exit(1);
    }
  } else {
    console.error("usage: --random | --hex <hex>");
    process.exit(1);
  }

  encryptSeed(seed, passphrase, outPath);
  console.error(`[encrypt-seed] wrote ${outPath}`);
}

main();
