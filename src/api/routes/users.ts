import { errorResponse, jsonResponse } from "../server.ts";
import { getUser, registerUser, RegistrationError } from "../../services/registration.ts";
import { consume, verifyOnly, VerifyError } from "../../services/verify.ts";

async function readJson(req: Request): Promise<any> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

export async function handleUsers(req: Request, path: string): Promise<Response> {
  // POST /v1/users
  if (path === "/v1/users" && req.method === "POST") {
    const body = await readJson(req);
    if (!body || typeof body.sui_address !== "string") {
      return errorResponse(400, "invalid_request", "body.sui_address required");
    }
    try {
      const user = registerUser(body.sui_address);
      return jsonResponse(200, {
        sui_address: user.sui_address,
        deposit_address: user.deposit_address,
      });
    } catch (e) {
      if (e instanceof RegistrationError) {
        return errorResponse(400, e.code, e.message);
      }
      throw e;
    }
  }

  // GET /v1/users/:sui_address
  const userMatch = path.match(/^\/v1\/users\/([^\/]+)\/?$/);
  if (userMatch && req.method === "GET") {
    const addr = decodeURIComponent(userMatch[1]!);
    const user = getUser(addr);
    if (!user) return errorResponse(404, "not_registered", `user not registered: ${addr}`);
    return jsonResponse(200, {
      sui_address: user.sui_address,
      deposit_address: user.deposit_address,
      credits: user.credits,
    });
  }

  // POST /v1/services/verify
  if (path === "/v1/services/verify" && req.method === "POST") {
    const body = await readJson(req);
    if (!body) return errorResponse(400, "invalid_request", "JSON body required");
    try {
      await verifyOnly({
        sui_address: body.sui_address,
        message_b64: body.message_b64,
        signature: body.signature,
      });
      return jsonResponse(200, { valid: true });
    } catch (e) {
      if (e instanceof VerifyError) {
        const status = httpStatusForVerifyError(e.code);
        return jsonResponse(status, { valid: false, error: e.code, message: e.message });
      }
      throw e;
    }
  }

  // POST /v1/services/consume
  if (path === "/v1/services/consume" && req.method === "POST") {
    const body = await readJson(req);
    if (!body) return errorResponse(400, "invalid_request", "JSON body required");
    try {
      const result = await consume({
        sui_address: body.sui_address,
        message_b64: body.message_b64,
        signature: body.signature,
        credits: body.credits,
        nonce: body.nonce,
        memo: body.memo,
      });
      return jsonResponse(200, result);
    } catch (e) {
      if (e instanceof VerifyError) {
        return errorResponse(httpStatusForVerifyError(e.code), e.code, e.message);
      }
      throw e;
    }
  }

  return errorResponse(404, "not_found", `no route for ${req.method} ${path}`);
}

function httpStatusForVerifyError(code: VerifyError["code"]): number {
  switch (code) {
    case "invalid_signature":
      return 401;
    case "replay_nonce":
      return 409;
    case "insufficient_credits":
      return 402;
    case "not_registered":
      return 404;
    case "invalid_request":
      return 400;
  }
}
