/**
 * Scoop — canonical encoding, digests, and ed25519 signatures.
 *
 * Everything Scoop seals is digested with the same canonical JSON: object keys
 * sorted at every depth, `undefined` omitted, arrays in order. Two runs that
 * produce equal values therefore produce equal digests, which is what makes a
 * sealed manifest replayable and a settlement retry recognisable.
 *
 * Signatures use Node's own ed25519 (no dependency). A Solana keypair file is
 * `[32-byte seed || 32-byte public key]`; the DER prefixes below wrap those raw
 * bytes as PKCS#8 / SPKI, so the operator key that signs a manifest is the same
 * key that signs chain transactions.
 */

import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${entries.join(",")}}`;
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/** Digest of a JSON value under the canonical encoding above. */
export function digestOf(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

export interface KeypairBytes {
  seed: Uint8Array;
  publicKey: Uint8Array;
}

/** Parse a Solana keypair JSON payload: 64 raw bytes, seed first. */
export function parseKeypairBytes(raw: unknown): KeypairBytes {
  if (!Array.isArray(raw) || raw.length !== 64) {
    throw new Error("a Solana keypair file must be a 64-byte JSON array");
  }
  const bytes = Uint8Array.from(raw as number[]);
  if (!bytes.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
    throw new Error("keypair bytes must be integers in [0, 255]");
  }
  return { seed: bytes.slice(0, 32), publicKey: bytes.slice(32) };
}

const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/**
 * Build a deterministic ed25519 keypair from 32 seed bytes. Used by the demo
 * and the tests so every run signs with the same burner identities; the seed
 * is never printed.
 */
export function keypairFromSeed(seed: Uint8Array): KeypairBytes {
  if (seed.length !== 32) throw new Error("an ed25519 seed is exactly 32 bytes");
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" });
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  const publicKey = spki.slice(spki.length - 32);
  return { seed, publicKey };
}

/** Deterministic keypair from a label (sha256 of the label is the seed). */
export function keypairFromLabel(label: string): KeypairBytes {
  const seed = new Uint8Array(32);
  const hex = sha256Hex(label);
  for (let index = 0; index < 32; index += 1) seed[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return keypairFromSeed(seed);
}

/** Byte array to lowercase hex without relying on Buffer typings. */
export function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

/** ed25519 signature over `sha256(canonicalJson(payload))`, hex encoded. */
export function signCanonical(payload: unknown, keypair: KeypairBytes): string {
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, keypair.seed]), format: "der", type: "pkcs8" });
  const signature = sign(null, Buffer.from(digestOf(payload), "utf8"), key);
  return toHex(signature);
}

/** Verify a signature produced by `signCanonical` against a 32-byte public key. */
export function verifyCanonical(payload: unknown, signatureHex: string, publicKey: Uint8Array): boolean {
  if (!/^[0-9a-f]{128}$/i.test(signatureHex)) return false;
  const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, publicKey]), format: "der", type: "spki" });
  return verify(null, Buffer.from(digestOf(payload), "utf8"), key, Buffer.from(signatureHex, "hex"));
}

/** The base58-free public identity Scoop records for a keypair: its hex public key. */
export function publicKeyHex(keypair: KeypairBytes): string {
  return toHex(keypair.publicKey);
}
