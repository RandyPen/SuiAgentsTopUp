import type { SuiGrpcClient } from "@mysten/sui/grpc";
import type { SuiClientTypes } from "@mysten/sui/client";
import { randomUUID } from "node:crypto";
import { getDb } from "../db/client.ts";
import { listAllUsers, type UserRow } from "./registration.ts";
import { getRate } from "./ledger.ts";
import { computeCredits, bigintToSafeNumber } from "../lib/credits.ts";
import { loadConfig } from "../config.ts";
import { getSuiClient } from "../sui/client.ts";

export interface WatcherStats {
  scans: number;
  newDeposits: number;
  errors: number;
  lastError?: string;
}

/**
 * Polls every registered deposit address with `listBalances`. On positive deltas
 * versus the cached `address_balances.last_seen_balance`, credit the user and
 * advance the cache. Negative deltas (admin transfers/swaps) only advance the
 * cache.
 *
 * Idempotency guarantee: the cache is persisted in SQLite so restarts never
 * double-credit. On first scan after registration the cache is implicitly 0,
 * so the user is correctly credited for any pre-registration balance the
 * deposit address already held (impossible in practice: the address is derived
 * fresh per user).
 */
export class DepositWatcher {
  private running = false;
  private stopped = true;
  private stats: WatcherStats = { scans: 0, newDeposits: 0, errors: 0 };
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly client: SuiGrpcClient,
    private readonly intervalMs: number,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.scheduleNext(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    while (this.running) {
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  getStats(): WatcherStats {
    return { ...this.stats };
  }

  private scheduleNext(delay: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.tick(), delay);
  }

  /** One scan pass over every registered deposit address. Exposed for tests. */
  async tick(): Promise<void> {
    if (this.running) return this.scheduleNext(this.intervalMs);
    this.running = true;
    try {
      const users = listAllUsers();
      for (const user of users) {
        try {
          const credited = await this.scanAddress(user);
          this.stats.newDeposits += credited;
        } catch (e) {
          this.stats.errors += 1;
          this.stats.lastError = (e as Error).message;
          console.error(
            `[watcher] error scanning ${user.deposit_address}: ${(e as Error).message}`,
          );
        }
      }
      this.stats.scans += 1;
    } finally {
      this.running = false;
      this.scheduleNext(this.intervalMs);
    }
  }

  private async scanAddress(user: UserRow): Promise<number> {
    const balances = await this.fetchAllBalances(user.deposit_address);
    let credited = 0;
    for (const b of balances) {
      if (this.processBalance(user, b.coinType, BigInt(b.balance))) credited += 1;
    }
    return credited;
  }

  private async fetchAllBalances(owner: string): Promise<SuiClientTypes.Balance[]> {
    const out: SuiClientTypes.Balance[] = [];
    let cursor: string | null | undefined = undefined;
    while (true) {
      const page = await this.client.listBalances({ owner, cursor });
      out.push(...page.balances);
      if (!page.hasNextPage) break;
      cursor = page.cursor;
    }
    return out;
  }

  private processBalance(user: UserRow, coinType: string, currentBalance: bigint): boolean {
    const db = getDb();
    return db.transaction(() => {
      const row = db
        .query<{ last_seen_balance: string }, [string, string]>(
          "SELECT last_seen_balance FROM address_balances WHERE deposit_address = ? AND coin_type = ?",
        )
        .get(user.deposit_address, coinType);
      const prev = row ? BigInt(row.last_seen_balance) : 0n;
      const delta = currentBalance - prev;

      if (delta > 0n) {
        const rate = getRate(coinType);
        let creditsGranted = 0n;
        let rateNum: string | null = null;
        let rateDen: string | null = null;
        if (rate) {
          creditsGranted = computeCredits(delta.toString(), rate.rate_num, rate.rate_den);
          rateNum = rate.rate_num;
          rateDen = rate.rate_den;
        }
        const creditsInt = bigintToSafeNumber(creditsGranted);

        db.prepare(
          `INSERT INTO deposits(id, sui_address, deposit_address, coin_type,
              amount_delta, prev_balance, new_balance, credits_granted, rate_num, rate_den, observed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          randomUUID(),
          user.sui_address,
          user.deposit_address,
          coinType,
          delta.toString(),
          prev.toString(),
          currentBalance.toString(),
          creditsInt,
          rateNum,
          rateDen,
          Date.now(),
        );

        if (creditsInt > 0) {
          db.prepare("UPDATE users SET credits = credits + ? WHERE sui_address = ?").run(
            creditsInt,
            user.sui_address,
          );
        }
        console.log(
          `[watcher] credited ${user.sui_address}: +${delta} ${coinType} → +${creditsInt} credits (cum balance ${currentBalance})`,
        );
      }

      // Always advance the cache (positive, zero, or negative delta).
      db.prepare(
        `INSERT INTO address_balances(deposit_address, coin_type, last_seen_balance, last_seen_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(deposit_address, coin_type) DO UPDATE SET
           last_seen_balance = excluded.last_seen_balance,
           last_seen_at = excluded.last_seen_at`,
      ).run(user.deposit_address, coinType, currentBalance.toString(), Date.now());

      return delta > 0n;
    })();
  }
}

export function createWatcher(): DepositWatcher {
  const cfg = loadConfig();
  return new DepositWatcher(getSuiClient(), cfg.watcherIntervalMs);
}
