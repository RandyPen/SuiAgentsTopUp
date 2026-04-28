import { errorResponse, jsonResponse } from "../server.ts";
import { isAdminAuthorized } from "../auth.ts";
import { getUser } from "../../services/registration.ts";
import { listRates, upsertRate, LedgerError } from "../../services/ledger.ts";
import {
  transfer,
  swap,
  adjustUserCredits,
  aggregateHoldings,
  TreasuryError,
} from "../../services/treasury.ts";

async function readJson(req: Request): Promise<any> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

export async function handleAdmin(req: Request, path: string): Promise<Response> {
  if (!isAdminAuthorized(req)) {
    return errorResponse(401, "unauthorized", "admin bearer token required");
  }

  // GET /v1/admin/credit-rates
  if (path === "/v1/admin/credit-rates" && req.method === "GET") {
    return jsonResponse(200, { rates: listRates() });
  }

  // POST /v1/admin/credit-rates
  if (path === "/v1/admin/credit-rates" && req.method === "POST") {
    const body = await readJson(req);
    if (!body || !body.coin_type || !body.rate_num || !body.rate_den) {
      return errorResponse(400, "invalid_request", "coin_type, rate_num, rate_den required");
    }
    try {
      upsertRate(body.coin_type, String(body.rate_num), String(body.rate_den), body.updated_by ?? null);
      return jsonResponse(200, { ok: true });
    } catch (e) {
      if (e instanceof LedgerError) return errorResponse(400, e.code, e.message);
      throw e;
    }
  }

  // POST /v1/admin/treasury/transfer
  if (path === "/v1/admin/treasury/transfer" && req.method === "POST") {
    const body = await readJson(req);
    if (!body) return errorResponse(400, "invalid_request", "JSON body required");
    try {
      const result = await transfer({
        deposit_address: body.deposit_address,
        coin_type: body.coin_type,
        amount: String(body.amount),
        recipient: body.recipient,
      });
      return jsonResponse(200, result);
    } catch (e) {
      if (e instanceof TreasuryError) return errorResponse(treasuryHttpStatus(e.code), e.code, e.message);
      throw e;
    }
  }

  // POST /v1/admin/treasury/swap
  if (path === "/v1/admin/treasury/swap" && req.method === "POST") {
    const body = await readJson(req);
    if (!body) return errorResponse(400, "invalid_request", "JSON body required");
    try {
      const result = await swap({
        deposit_address: body.deposit_address,
        from_coin: body.from_coin,
        to_coin: body.to_coin,
        amount_in: String(body.amount_in),
        slippage: Number(body.slippage),
      });
      return jsonResponse(200, result);
    } catch (e) {
      if (e instanceof TreasuryError) return errorResponse(treasuryHttpStatus(e.code), e.code, e.message);
      throw e;
    }
  }

  // GET /v1/admin/treasury/holdings
  if (path === "/v1/admin/treasury/holdings" && req.method === "GET") {
    const holdings = await aggregateHoldings();
    return jsonResponse(200, { holdings });
  }

  // POST /v1/admin/users/:sui_address/credits
  const creditsMatch = path.match(/^\/v1\/admin\/users\/([^\/]+)\/credits\/?$/);
  if (creditsMatch && req.method === "POST") {
    const addr = decodeURIComponent(creditsMatch[1]!);
    const body = await readJson(req);
    if (!body || typeof body.delta !== "number") {
      return errorResponse(400, "invalid_request", "body.delta required (integer)");
    }
    try {
      const result = adjustUserCredits({
        sui_address: addr,
        delta: body.delta,
        reason: String(body.reason ?? ""),
      });
      return jsonResponse(200, result);
    } catch (e) {
      if (e instanceof TreasuryError) return errorResponse(treasuryHttpStatus(e.code), e.code, e.message);
      if (e instanceof LedgerError) return errorResponse(400, e.code, e.message);
      throw e;
    }
  }

  // GET /v1/admin/users/:sui_address
  const userMatch = path.match(/^\/v1\/admin\/users\/([^\/]+)\/?$/);
  if (userMatch && req.method === "GET") {
    const addr = decodeURIComponent(userMatch[1]!);
    const user = getUser(addr);
    if (!user) return errorResponse(404, "not_registered", `user not registered: ${addr}`);
    return jsonResponse(200, user);
  }

  return errorResponse(404, "not_found", `no admin route for ${req.method} ${path}`);
}

function treasuryHttpStatus(code: TreasuryError["code"]): number {
  switch (code) {
    case "invalid_request":
      return 400;
    case "unknown_deposit_address":
      return 404;
    case "insufficient_balance":
    case "insufficient_gas":
      return 402;
    case "aggregator_error":
      return 502;
    case "onchain_failure":
      return 500;
  }
}
