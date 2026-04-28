import { isValidSuiAddress } from "@mysten/sui/utils";
import { randomUUID } from "node:crypto";
import { getDb } from "../db/client.ts";
import { getSuiClient } from "../sui/client.ts";
import { buildAndSubmitTransfer, signAndSubmitBytes } from "../sui/tx.ts";
import { deriveKeypair } from "../keys/hd.ts";
import { loadConfig } from "../config.ts";
import { withLock } from "../lib/locks.ts";
import { getUserByDepositAddress } from "./registration.ts";
import { findRoutes, buildSwapTx, CetusError } from "../lib/cetus.ts";
import { adjustCredits } from "./ledger.ts";
import { bytesFromBase64 } from "../lib/canonical.ts";

export class TreasuryError extends Error {
  constructor(
    public readonly code:
      | "invalid_request"
      | "unknown_deposit_address"
      | "onchain_failure"
      | "aggregator_error"
      | "insufficient_balance"
      | "insufficient_gas",
    message: string,
  ) {
    super(message);
    this.name = "TreasuryError";
  }
}

function recordOp(
  kind: string,
  depositAddress: string | null,
  params: unknown,
): { id: string; markPending: () => void; markDone: (digest: string | null) => void; markFailed: (err: string) => void } {
  const id = randomUUID();
  const db = getDb();
  const now = Date.now();
  db.prepare(
    `INSERT INTO treasury_ops(id, kind, deposit_address, params_json, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
  ).run(id, kind, depositAddress, JSON.stringify(params), now, now);
  return {
    id,
    markPending: () => {},
    markDone: (digest) => {
      db.prepare(
        "UPDATE treasury_ops SET status='done', onchain_digest=?, updated_at=? WHERE id=?",
      ).run(digest, Date.now(), id);
    },
    markFailed: (err) => {
      db.prepare("UPDATE treasury_ops SET status='failed', error=?, updated_at=? WHERE id=?").run(
        err,
        Date.now(),
        id,
      );
    },
  };
}

export interface TransferRequest {
  deposit_address: string;
  coin_type: string;
  amount: string; // smallest-unit decimal string
  recipient: string;
}

export async function transfer(req: TransferRequest): Promise<{ op_id: string; digest: string }> {
  if (!isValidSuiAddress(req.deposit_address))
    throw new TreasuryError("invalid_request", "invalid deposit_address");
  if (!isValidSuiAddress(req.recipient))
    throw new TreasuryError("invalid_request", "invalid recipient");
  if (!req.coin_type) throw new TreasuryError("invalid_request", "coin_type required");
  let amount: bigint;
  try {
    amount = BigInt(req.amount);
  } catch {
    throw new TreasuryError("invalid_request", "amount must be decimal string");
  }
  if (amount <= 0n) throw new TreasuryError("invalid_request", "amount must be > 0");

  const user = getUserByDepositAddress(req.deposit_address);
  if (!user)
    throw new TreasuryError(
      "unknown_deposit_address",
      `not a registered deposit address: ${req.deposit_address}`,
    );

  const cfg = loadConfig();
  const keypair = deriveKeypair(cfg.masterSeed, user.derivation_index);
  if (keypair.toSuiAddress() !== req.deposit_address) {
    throw new TreasuryError("invalid_request", "derivation mismatch (seed/index inconsistency)");
  }

  const op = recordOp("transfer", req.deposit_address, req);

  return await withLock(req.deposit_address, async () => {
    try {
      const resp = await buildAndSubmitTransfer(getSuiClient(), keypair, {
        coinType: req.coin_type,
        amount,
        recipient: req.recipient,
      });
      if (!resp.success) {
        const err = resp.error ?? "unknown on-chain failure";
        op.markFailed(err);
        throw new TreasuryError("onchain_failure", err);
      }
      op.markDone(resp.digest);
      return { op_id: op.id, digest: resp.digest };
    } catch (e) {
      const msg = (e as Error).message;
      if (e instanceof TreasuryError) {
        op.markFailed(msg);
        throw e;
      }
      op.markFailed(msg);
      if (msg.includes("insufficient SUI for gas") || msg.includes("non-gas SUI"))
        throw new TreasuryError("insufficient_gas", msg);
      if (msg.includes("insufficient")) throw new TreasuryError("insufficient_balance", msg);
      throw new TreasuryError("onchain_failure", msg);
    }
  });
}

export interface SwapRequest {
  deposit_address: string;
  from_coin: string;
  to_coin: string;
  amount_in: string;
  slippage: number;
}

export async function swap(
  req: SwapRequest,
): Promise<{ op_id: string; digest: string; amount_in: string; amount_out_estimated: string }> {
  if (!isValidSuiAddress(req.deposit_address))
    throw new TreasuryError("invalid_request", "invalid deposit_address");
  if (!req.from_coin || !req.to_coin)
    throw new TreasuryError("invalid_request", "from_coin and to_coin required");
  let amountIn: bigint;
  try {
    amountIn = BigInt(req.amount_in);
  } catch {
    throw new TreasuryError("invalid_request", "amount_in must be decimal string");
  }
  if (amountIn <= 0n) throw new TreasuryError("invalid_request", "amount_in must be > 0");
  if (typeof req.slippage !== "number" || req.slippage <= 0 || req.slippage > 0.5) {
    throw new TreasuryError("invalid_request", "slippage must be in (0, 0.5]");
  }

  const user = getUserByDepositAddress(req.deposit_address);
  if (!user)
    throw new TreasuryError("unknown_deposit_address", `not a registered deposit address`);

  const cfg = loadConfig();
  const keypair = deriveKeypair(cfg.masterSeed, user.derivation_index);
  if (keypair.toSuiAddress() !== req.deposit_address) {
    throw new TreasuryError("invalid_request", "derivation mismatch");
  }

  const op = recordOp("swap", req.deposit_address, req);

  return await withLock(req.deposit_address, async () => {
    let route;
    try {
      route = await findRoutes({
        from: req.from_coin,
        target: req.to_coin,
        amount: req.amount_in,
        byAmountIn: true,
      });
    } catch (e) {
      const msg = e instanceof CetusError ? e.message : (e as Error).message;
      op.markFailed(`find_routes: ${msg}`);
      throw new TreasuryError("aggregator_error", msg);
    }

    let txB64: string;
    try {
      txB64 = await buildSwapTx({
        requestId: route.request_id,
        wallet: req.deposit_address,
        slippage: req.slippage,
        byAmountIn: true,
      });
    } catch (e) {
      const msg = e instanceof CetusError ? e.message : (e as Error).message;
      op.markFailed(`swap_v3: ${msg}`);
      throw new TreasuryError("aggregator_error", msg);
    }

    try {
      const txBytes = bytesFromBase64(txB64);
      const resp = await signAndSubmitBytes(getSuiClient(), keypair, txBytes);
      if (!resp.success) {
        const err = resp.error ?? "unknown on-chain failure";
        op.markFailed(err);
        throw new TreasuryError("onchain_failure", err);
      }
      op.markDone(resp.digest);
      return {
        op_id: op.id,
        digest: resp.digest,
        amount_in: route.amount_in,
        amount_out_estimated: route.amount_out,
      };
    } catch (e) {
      const msg = (e as Error).message;
      if (e instanceof TreasuryError) throw e;
      op.markFailed(msg);
      throw new TreasuryError("onchain_failure", msg);
    }
  });
}

export interface AdjustCreditsRequest {
  sui_address: string;
  delta: number;
  reason: string;
}

export function adjustUserCredits(req: AdjustCreditsRequest): { credits: number } {
  if (!isValidSuiAddress(req.sui_address))
    throw new TreasuryError("invalid_request", "invalid sui_address");
  if (!Number.isInteger(req.delta))
    throw new TreasuryError("invalid_request", "delta must be integer");
  if (!req.reason) throw new TreasuryError("invalid_request", "reason required");
  const op = recordOp("adjust_credits", null, req);
  try {
    const next = adjustCredits(req.sui_address, req.delta);
    op.markDone(null);
    return { credits: next };
  } catch (e) {
    op.markFailed((e as Error).message);
    throw e;
  }
}

/** Returns aggregated holdings across all registered deposit addresses. */
export async function aggregateHoldings(): Promise<{ coin_type: string; total: string }[]> {
  const client = getSuiClient();
  const totals = new Map<string, bigint>();
  const users = getDb()
    .query<{ deposit_address: string }, []>("SELECT deposit_address FROM users")
    .all();
  for (const u of users) {
    let cursor: string | null | undefined = undefined;
    while (true) {
      const page = await client.listBalances({ owner: u.deposit_address, cursor });
      for (const b of page.balances) {
        totals.set(b.coinType, (totals.get(b.coinType) ?? 0n) + BigInt(b.balance));
      }
      if (!page.hasNextPage) break;
      cursor = page.cursor;
    }
  }
  return Array.from(totals.entries())
    .map(([coin_type, total]) => ({ coin_type, total: total.toString() }))
    .sort((a, b) => (a.coin_type < b.coin_type ? -1 : 1));
}
