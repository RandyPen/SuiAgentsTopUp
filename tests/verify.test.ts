import { describe, expect, test } from "bun:test";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { verifyUserSignature } from "../src/sui/verify.ts";

describe("Signature verification", () => {
  test("accepts a valid signature over arbitrary bytes", async () => {
    const kp = Ed25519Keypair.generate();
    const addr = kp.toSuiAddress();
    const msg = new TextEncoder().encode("project-defined service request payload");
    const { signature } = await kp.signPersonalMessage(msg);
    await verifyUserSignature(msg, signature, addr); // throws on failure
  });

  test("rejects a flipped message byte", async () => {
    const kp = Ed25519Keypair.generate();
    const addr = kp.toSuiAddress();
    const msg = new TextEncoder().encode("hello");
    const { signature } = await kp.signPersonalMessage(msg);
    const tampered = new Uint8Array(msg);
    tampered[0]! ^= 0x01;
    await expect(verifyUserSignature(tampered, signature, addr)).rejects.toThrow();
  });

  test("rejects when address mismatches the signing key", async () => {
    const kp1 = Ed25519Keypair.generate();
    const kp2 = Ed25519Keypair.generate();
    const msg = new TextEncoder().encode("hello");
    const { signature } = await kp1.signPersonalMessage(msg);
    await expect(verifyUserSignature(msg, signature, kp2.toSuiAddress())).rejects.toThrow();
  });
});
