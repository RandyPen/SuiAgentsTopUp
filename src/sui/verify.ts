import { verifyPersonalMessageSignature } from "@mysten/sui/verify";

/**
 * Verify that `signature` is a valid personal-message signature over `messageBytes`
 * by the holder of `address`. Throws on any mismatch.
 *
 * The message bytes are opaque to this backend — whatever the user signed is what
 * we verify. The AI agent integrating this service decides what those bytes mean.
 */
export async function verifyUserSignature(
  messageBytes: Uint8Array,
  signature: string,
  address: string,
): Promise<void> {
  await verifyPersonalMessageSignature(messageBytes, signature, { address });
}
