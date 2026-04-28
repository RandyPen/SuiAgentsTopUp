import { fromBase64, toBase64 } from "@mysten/sui/utils";

/** Re-export for callers that don't want to depend on @mysten/sui directly. */
export { fromBase64, toBase64 };

export function bytesFromBase64(s: string): Uint8Array {
  return fromBase64(s);
}

export function bytesToBase64(b: Uint8Array): string {
  return toBase64(b);
}
