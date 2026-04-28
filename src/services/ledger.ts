import { getDb } from "../db/client.ts";

export interface CreditRate {
  coin_type: string;
  rate_num: string;
  rate_den: string;
  updated_at: number;
  updated_by: string | null;
}

export function getRate(coinType: string): CreditRate | null {
  return (
    getDb()
      .query<CreditRate, [string]>(
        "SELECT coin_type, rate_num, rate_den, updated_at, updated_by FROM credit_rates WHERE coin_type = ?",
      )
      .get(coinType) ?? null
  );
}

export function listRates(): CreditRate[] {
  return getDb()
    .query<CreditRate, []>(
      "SELECT coin_type, rate_num, rate_den, updated_at, updated_by FROM credit_rates ORDER BY coin_type",
    )
    .all();
}

export function upsertRate(
  coinType: string,
  rateNum: string,
  rateDen: string,
  updatedBy: string | null,
): void {
  // Validate inputs
  const n = BigInt(rateNum);
  const d = BigInt(rateDen);
  if (n < 0n) throw new LedgerError("invalid_rate", "rate_num must be non-negative");
  if (d <= 0n) throw new LedgerError("invalid_rate", "rate_den must be positive");
  getDb()
    .prepare(
      `INSERT INTO credit_rates(coin_type, rate_num, rate_den, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(coin_type) DO UPDATE SET
         rate_num = excluded.rate_num,
         rate_den = excluded.rate_den,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by`,
    )
    .run(coinType, rateNum, rateDen, Date.now(), updatedBy);
}

/**
 * Atomically debit `credits` from `suiAddress`. Throws if insufficient.
 * Caller is expected to hold the per-user lock.
 */
export function debitCredits(suiAddress: string, credits: number): number {
  if (!Number.isInteger(credits) || credits < 0) {
    throw new LedgerError("invalid_amount", "credits must be a non-negative integer");
  }
  const db = getDb();
  return db.transaction(() => {
    const row = db
      .query<{ credits: number }, [string]>(
        "SELECT credits FROM users WHERE sui_address = ?",
      )
      .get(suiAddress);
    if (!row) throw new LedgerError("not_registered", `user not registered: ${suiAddress}`);
    if (row.credits < credits) {
      throw new LedgerError(
        "insufficient_credits",
        `have ${row.credits}, need ${credits}`,
      );
    }
    const remaining = row.credits - credits;
    db.prepare("UPDATE users SET credits = ? WHERE sui_address = ?").run(
      remaining,
      suiAddress,
    );
    return remaining;
  })();
}

/** Adjust credits by a signed delta. Used by manual admin adjustments. */
export function adjustCredits(suiAddress: string, delta: number): number {
  if (!Number.isInteger(delta)) throw new LedgerError("invalid_amount", "delta must be integer");
  const db = getDb();
  return db.transaction(() => {
    const row = db
      .query<{ credits: number }, [string]>(
        "SELECT credits FROM users WHERE sui_address = ?",
      )
      .get(suiAddress);
    if (!row) throw new LedgerError("not_registered", `user not registered: ${suiAddress}`);
    const next = row.credits + delta;
    if (next < 0) {
      throw new LedgerError("insufficient_credits", `would result in negative credits`);
    }
    db.prepare("UPDATE users SET credits = ? WHERE sui_address = ?").run(next, suiAddress);
    return next;
  })();
}

export class LedgerError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "LedgerError";
  }
}
