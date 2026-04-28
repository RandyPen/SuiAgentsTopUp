import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { toHex } from "@mysten/sui/utils";

/**
 * Derive a per-user keypair from the master seed using a hardened SLIP-0010 path.
 *
 * Path: m/44'/784'/0'/0'/{index}'
 *  - 44' BIP-44
 *  - 784' Sui coin type
 *  - 0'   account
 *  - 0'   change
 *  - i'   per-user index (allocated monotonically by registration)
 *
 * Same seed + same index ⇒ same keypair, deterministic across restarts.
 */
export function deriveKeypair(masterSeed: Uint8Array, index: number): Ed25519Keypair {
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`derivation index must be a non-negative integer, got ${index}`);
  }
  const path = `m/44'/784'/0'/0'/${index}'`;
  return Ed25519Keypair.deriveKeypairFromSeed(toHex(masterSeed), path);
}

export function deriveAddress(masterSeed: Uint8Array, index: number): string {
  return deriveKeypair(masterSeed, index).toSuiAddress();
}
