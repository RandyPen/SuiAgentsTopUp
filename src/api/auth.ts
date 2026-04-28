import { loadConfig } from "../config.ts";

const PREFIX = "Bearer ";

export function isAdminAuthorized(req: Request): boolean {
  const header = req.headers.get("authorization");
  if (!header || !header.startsWith(PREFIX)) return false;
  const provided = header.slice(PREFIX.length).trim();
  const expected = loadConfig().adminToken;
  return constantTimeEq(provided, expected);
}

function constantTimeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let acc = 0;
  for (let i = 0; i < a.length; i++) acc |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return acc === 0;
}
