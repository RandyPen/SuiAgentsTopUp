import type { Database } from "bun:sqlite";
import { isValidSuiAddress } from "@mysten/sui/utils";
import { getDb } from "../db/client.ts";
import { deriveAddress } from "../keys/hd.ts";
import { loadConfig } from "../config.ts";

export interface UserRow {
  sui_address: string;
  derivation_index: number;
  deposit_address: string;
  credits: number;
  created_at: number;
}

export function getUser(suiAddress: string): UserRow | null {
  const db = getDb();
  return (
    db
      .query<UserRow, [string]>(
        "SELECT sui_address, derivation_index, deposit_address, credits, created_at FROM users WHERE sui_address = ?",
      )
      .get(suiAddress) ?? null
  );
}

export function getUserByDepositAddress(depositAddress: string): UserRow | null {
  const db = getDb();
  return (
    db
      .query<UserRow, [string]>(
        "SELECT sui_address, derivation_index, deposit_address, credits, created_at FROM users WHERE deposit_address = ?",
      )
      .get(depositAddress) ?? null
  );
}

export function listAllUsers(): UserRow[] {
  return getDb()
    .query<UserRow, []>(
      "SELECT sui_address, derivation_index, deposit_address, credits, created_at FROM users ORDER BY derivation_index ASC",
    )
    .all();
}

export function registerUser(suiAddress: string): UserRow {
  if (!isValidSuiAddress(suiAddress)) {
    throw new RegistrationError("invalid_sui_address", `not a valid Sui address: ${suiAddress}`);
  }
  const db = getDb();
  const existing = getUser(suiAddress);
  if (existing) return existing;

  const cfg = loadConfig();

  // Allocate the next derivation index. Race-safe inside this process via the SQLite tx;
  // single-process MVP, so no cross-process coordination needed.
  const result = db.transaction(() => {
    const max = db
      .query<{ next: number | null }, []>(
        "SELECT COALESCE(MAX(derivation_index), -1) + 1 AS next FROM users",
      )
      .get();
    const index = max?.next ?? 0;
    const depositAddress = deriveAddress(cfg.masterSeed, index);
    db.prepare(
      "INSERT INTO users(sui_address, derivation_index, deposit_address, credits, created_at) VALUES (?, ?, ?, 0, ?)",
    ).run(suiAddress, index, depositAddress, Date.now());
    return getUser(suiAddress)!;
  })();
  return result;
}

export class RegistrationError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "RegistrationError";
  }
}
