import { handleAdmin } from "./routes/admin.ts";
import { handleUsers } from "./routes/users.ts";

export interface ApiError {
  error: string;
  message: string;
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function errorResponse(status: number, error: string, message: string): Response {
  return jsonResponse(status, { error, message });
}

export async function handleRequest(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;

  try {
    if (path === "/" || path === "/healthz") {
      return jsonResponse(200, { ok: true });
    }
    if (path.startsWith("/v1/admin/")) {
      return await handleAdmin(req, path);
    }
    if (path.startsWith("/v1/users") || path.startsWith("/v1/services/")) {
      return await handleUsers(req, path);
    }
    return errorResponse(404, "not_found", `no route for ${path}`);
  } catch (e) {
    console.error("[api] unhandled error", e);
    return errorResponse(500, "internal_error", (e as Error).message);
  }
}

export function startServer(port: number) {
  // Bun.serve type uses any for return; cast for ergonomics.
  return (Bun as any).serve({
    port,
    fetch: handleRequest,
  });
}
