import { readFileSync, writeFileSync } from "node:fs";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

/**
 * Encrypted seed file format (binary):
 *   magic (4 bytes)  = "SEED"
 *   version (1 byte) = 0x01
 *   salt (16 bytes)
 *   iv  (12 bytes)
 *   ciphertext (var)
 *   tag (16 bytes)
 *
 * Key = scrypt(passphrase, salt, N=2^15, r=8, p=1, keylen=32).
 * Cipher = aes-256-gcm.
 */
const MAGIC = Buffer.from("SEED", "utf8");
const VERSION = 0x01;
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const KEY_LEN = 32;
const SCRYPT_N = 1 << 15;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return scryptSync(passphrase, salt, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
}

export function encryptSeed(seed: Uint8Array, passphrase: string, outPath: string): void {
  if (seed.length === 0) throw new Error("seed is empty");
  const salt = randomBytes(SALT_LEN);
  const iv = randomBytes(IV_LEN);
  const key = deriveKey(passphrase, salt);

  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(seed), cipher.final()]);
  const tag = cipher.getAuthTag();

  const out = Buffer.concat([MAGIC, Buffer.from([VERSION]), salt, iv, ciphertext, tag]);
  writeFileSync(outPath, out, { mode: 0o600 });
}

export function decryptSeed(path: string, passphrase: string): Uint8Array {
  const buf = readFileSync(path);
  if (buf.length < MAGIC.length + 1 + SALT_LEN + IV_LEN + TAG_LEN) {
    throw new Error("seed file too short");
  }
  if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error("seed file: bad magic");
  }
  const version = buf[MAGIC.length];
  if (version !== VERSION) throw new Error(`seed file: unsupported version ${version}`);

  let off = MAGIC.length + 1;
  const salt = buf.subarray(off, off + SALT_LEN);
  off += SALT_LEN;
  const iv = buf.subarray(off, off + IV_LEN);
  off += IV_LEN;
  const tag = buf.subarray(buf.length - TAG_LEN);
  const ciphertext = buf.subarray(off, buf.length - TAG_LEN);

  const key = deriveKey(passphrase, Buffer.from(salt));
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  try {
    return new Uint8Array(Buffer.concat([decipher.update(ciphertext), decipher.final()]));
  } catch (e) {
    throw new Error("seed decryption failed (wrong passphrase or corrupted file)");
  }
}
