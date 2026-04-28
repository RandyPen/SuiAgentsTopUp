/**
 * credits = floor(amount * rate_num / rate_den)
 *
 * `amount` is in the coin's smallest unit (e.g. mist for SUI). All inputs are
 * decimal-string bigints to safely cover u128 chain values.
 */
export function computeCredits(amount: string, rateNum: string, rateDen: string): bigint {
  const a = BigInt(amount);
  const n = BigInt(rateNum);
  const d = BigInt(rateDen);
  if (a < 0n) throw new Error("amount must be non-negative");
  if (n < 0n) throw new Error("rate_num must be non-negative");
  if (d <= 0n) throw new Error("rate_den must be positive");
  return (a * n) / d;
}

/** Result must fit in JS safe-integer range to be stored in SQLite INTEGER. */
export function bigintToSafeNumber(v: bigint): number {
  if (v < 0n || v > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`value ${v} out of JS safe-integer range`);
  }
  return Number(v);
}
