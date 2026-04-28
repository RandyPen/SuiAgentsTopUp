/**
 * Thin client for the Cetus Aggregator V3 HTTP API.
 *
 *   GET  https://api-sui.cetus.zone/router_v3/find_routes
 *   POST https://api-sui-mcp.cetus.zone/aggregator/swap_v3
 *
 * The endpoints return unsigned transaction bytes (base64) which we sign
 * locally with the appropriate per-user derived keypair.
 *
 * Reference: /Users/panzhaoming/Code/cetus-skills/skills/cetus-aggregator/SKILL.md
 */

const FIND_ROUTES_URL = "https://api-sui.cetus.zone/router_v3/find_routes";
const SWAP_V3_URL = "https://api-sui-mcp.cetus.zone/aggregator/swap_v3";

export class CetusError extends Error {
  constructor(
    message: string,
    public readonly code?: number,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "CetusError";
  }
}

export interface FindRoutesParams {
  from: string;
  target: string;
  amount: string; // smallest-unit decimal string
  byAmountIn?: boolean;
  splitCount?: number;
  providers?: string;
  depth?: number;
}

export interface FindRoutesResponse {
  request_id: string;
  amount_in: string;
  amount_out: string;
  // Other fields from the aggregator are passed through as `raw`.
  raw: unknown;
}

export async function findRoutes(params: FindRoutesParams): Promise<FindRoutesResponse> {
  const url = new URL(FIND_ROUTES_URL);
  url.searchParams.set("from", params.from);
  url.searchParams.set("target", params.target);
  url.searchParams.set("amount", params.amount);
  url.searchParams.set("by_amount_in", String(params.byAmountIn ?? true));
  url.searchParams.set("v", "1999999");
  if (params.splitCount != null) url.searchParams.set("split_count", String(params.splitCount));
  if (params.providers) url.searchParams.set("providers", params.providers);
  if (params.depth != null) url.searchParams.set("depth", String(params.depth));

  const res = await fetch(url, { method: "GET" });
  if (!res.ok) {
    throw new CetusError(`find_routes HTTP ${res.status}`, undefined, res.status);
  }
  const json = (await res.json()) as { code?: number; msg?: string; data?: any };
  if (json.code != null && json.code !== 200) {
    throw new CetusError(`find_routes error: ${json.msg ?? "unknown"}`, json.code);
  }
  const data = json.data;
  if (!data || typeof data.request_id !== "string") {
    throw new CetusError("find_routes: malformed response (no request_id)");
  }
  return {
    request_id: data.request_id,
    amount_in: String(data.amount_in ?? params.amount),
    amount_out: String(data.amount_out ?? "0"),
    raw: data,
  };
}

export interface SwapV3Params {
  requestId: string;
  wallet: string;
  slippage: number; // decimal ratio, must be ≤ 0.5
  byAmountIn?: boolean;
  partner?: string;
}

/** Returns base64-encoded unsigned transaction bytes. */
export async function buildSwapTx(params: SwapV3Params): Promise<string> {
  if (params.slippage <= 0 || params.slippage > 0.5) {
    throw new CetusError("slippage must be in (0, 0.5]");
  }
  const body: Record<string, unknown> = {
    request_id: params.requestId,
    wallet: params.wallet,
    slippage: params.slippage,
    by_amount_in: String(params.byAmountIn ?? true),
  };
  if (params.partner) body.partner = params.partner;

  const res = await fetch(SWAP_V3_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new CetusError(`swap_v3 HTTP ${res.status}`, undefined, res.status);
  }
  const json = (await res.json()) as { code?: number; msg?: string; data?: any };
  if (json.code != null && json.code !== 200) {
    throw new CetusError(`swap_v3 error: ${json.msg ?? "unknown"}`, json.code);
  }
  const txBytes = json.data?.data;
  if (typeof txBytes !== "string" || txBytes.length === 0) {
    throw new CetusError("swap_v3: no tx bytes in response");
  }
  return txBytes;
}
