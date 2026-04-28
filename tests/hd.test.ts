import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { deriveAddress, deriveKeypair } from "../src/keys/hd.ts";

describe("HD derivation", () => {
  const fixedSeed = new Uint8Array(64).fill(0x42);

  test("is deterministic for the same (seed, index)", () => {
    const a = deriveAddress(fixedSeed, 0);
    const b = deriveAddress(fixedSeed, 0);
    expect(a).toBe(b);
  });

  test("yields different addresses for different indices", () => {
    const addrs = new Set([0, 1, 2, 100, 9999].map((i) => deriveAddress(fixedSeed, i)));
    expect(addrs.size).toBe(5);
  });

  test("yields different addresses for different seeds", () => {
    const otherSeed = new Uint8Array(64).fill(0x00);
    expect(deriveAddress(fixedSeed, 0)).not.toBe(deriveAddress(otherSeed, 0));
  });

  test("returns a working keypair (signs personal messages)", async () => {
    const kp = deriveKeypair(fixedSeed, 7);
    const msg = new TextEncoder().encode("hello");
    const { signature } = await kp.signPersonalMessage(msg);
    expect(typeof signature).toBe("string");
    expect(signature.length).toBeGreaterThan(0);
  });

  test("rejects negative or non-integer indices", () => {
    expect(() => deriveKeypair(fixedSeed, -1)).toThrow();
    expect(() => deriveKeypair(fixedSeed, 1.5)).toThrow();
  });

  test("random seed produces unpredictable addresses", () => {
    const s1 = new Uint8Array(randomBytes(64));
    const s2 = new Uint8Array(randomBytes(64));
    expect(deriveAddress(s1, 0)).not.toBe(deriveAddress(s2, 0));
  });
});
