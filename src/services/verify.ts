import { getDb } from "../db/client.ts";
import { verifyUserSignature } from "../sui/verify.ts";
import { bytesFromBase64 } from "../lib/canonical.ts";
import { withLock } from "../lib/locks.ts";
import { debitCredits, LedgerError } from "./ledger.ts";
import { getUser } from "./registration.ts";

export interface ConsumeRequest {
  sui_address: string;
  message_b64: string;
  signature: string;
  credits: number;
  nonce: string;
  memo?: string;
}

export interface ConsumeResult {
  status: "ok";
  remaining_credits: number;
}

export class VerifyError extends Error {
  constructor(
    public readonly code:
      | "invalid_signature"
      | "replay_nonce"
      | "insufficient_credits"
      | "not_registered"
      | "invalid_request",
    message: string,
  ) {
    super(message);
    this.name = "VerifyError";
  }
}

function validate(req: ConsumeRequest): void {
  if (!req.sui_address || typeof req.sui_address !== "string") {
    throw new VerifyError("invalid_request", "sui_address required");
  }
  if (!req.message_b64) throw new VerifyError("invalid_request", "message_b64 required");
  if (!req.signature) throw new VerifyError("invalid_request", "signature required");
  if (!req.nonce) throw new VerifyError("invalid_request", "nonce required");
  if (!Number.isInteger(req.credits) || req.credits < 0) {
    throw new VerifyError("invalid_request", "credits must be non-negative integer");
  }
}

/** Verify a user signature without changing state. Returns true if valid; throws otherwise. */
export async function verifyOnly(req: {
  sui_address: string;
  message_b64: string;
  signature: string;
}): Promise<true> {
  if (!req.sui_address || !req.message_b64 || !req.signature) {
    throw new VerifyError("invalid_request", "sui_address, message_b64, signature required");
  }
  const bytes = bytesFromBase64(req.message_b64);
  try {
    await verifyUserSignature(bytes, req.signature, req.sui_address);
  } catch (e) {
    throw new VerifyError("invalid_signature", (e as Error).message);
  }
  return true;
}

/**
 * Verify the user's signature over `message_b64` and atomically debit `credits`.
 * Idempotency: same `nonce` → second call returns 409 replay_nonce.
 */
export async function consume(req: ConsumeRequest): Promise<ConsumeResult> {
  validate(req);

  const db = getDb();

  // Step 1: claim the nonce up-front. UNIQUE PRIMARY KEY on `nonce` makes this idempotent.
  // Insert with status 'pending'; if signature fails or balance insufficient we mark 'rejected'.
  try {
    db.prepare(
      `INSERT INTO service_charges(nonce, sui_address, credits, message_b64, signature, memo, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
    ).run(
      req.nonce,
      req.sui_address,
      req.credits,
      req.message_b64,
      req.signature,
      req.memo ?? null,
      Date.now(),
    );
  } catch (e) {
    const msg = (e as Error).message;
    if (msg.includes("UNIQUE") || msg.includes("constraint")) {
      throw new VerifyError("replay_nonce", `nonce already used: ${req.nonce}`);
    }
    throw e;
  }

  // Step 2: verify signature.
  const bytes = bytesFromBase64(req.message_b64);
  try {
    await verifyUserSignature(bytes, req.signature, req.sui_address);
  } catch (e) {
    db.prepare("UPDATE service_charges SET status = 'rejected', error = ? WHERE nonce = ?").run(
      `invalid_signature: ${(e as Error).message}`,
      req.nonce,
    );
    throw new VerifyError("invalid_signature", (e as Error).message);
  }

  // Step 3: debit credits inside the per-user lock.
  return await withLock(req.sui_address, async () => {
    const user = getUser(req.sui_address);
    if (!user) {
      db.prepare("UPDATE service_charges SET status = 'rejected', error = 'not_registered' WHERE nonce = ?").run(
        req.nonce,
      );
      throw new VerifyError("not_registered", `user not registered: ${req.sui_address}`);
    }
    let remaining: number;
    try {
      remaining = debitCredits(req.sui_address, req.credits);
    } catch (e) {
      const code = e instanceof LedgerError ? e.code : "ledger_error";
      db.prepare("UPDATE service_charges SET status = 'rejected', error = ? WHERE nonce = ?").run(
        code,
        req.nonce,
      );
      if (e instanceof LedgerError && e.code === "insufficient_credits") {
        throw new VerifyError("insufficient_credits", e.message);
      }
      throw e;
    }
    db.prepare("UPDATE service_charges SET status = 'ok' WHERE nonce = ?").run(req.nonce);
    return { status: "ok", remaining_credits: remaining };
  });
}
