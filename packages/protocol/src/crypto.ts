import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scrypt,
  timingSafeEqual
} from "node:crypto";
import { ROOM_CODE_ALPHABET, SCRYPT_PARAMS } from "./constants.js";
import type { EventType } from "./types.js";

/**
 * Generate a room code in `HSK-XXXX-XX` Crockford Base32 format using CSPRNG.
 */
export function generateRoomCode(): string {
  const bytes = randomBytes(6);
  const chars = Array.from(
    bytes,
    (b) => ROOM_CODE_ALPHABET[b % ROOM_CODE_ALPHABET.length]
  );
  return `HSK-${chars.slice(0, 4).join("")}-${chars.slice(4, 6).join("")}`;
}

/**
 * Generate a cryptographically secure base64url token.
 */
export function generateSecretToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/**
 * Generate a readable, strong CSPRNG room passphrase (`xxxx-xxxx-xxxx`, 14 chars).
 */
export function generateRoomPassword(): string {
  const alphabet = ROOM_CODE_ALPHABET.toLowerCase();
  const bytes = randomBytes(12);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

/**
 * Compute SHA-256 hex digest of UTF-8 string or raw bytes.
 */
export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * Derive E2EE keys from the shared room password and roomCode using scrypt.
 * - `authKey` (first 32 bytes): hashed via SHA-256 into `roomAuthHash` (only hash is sent to relay)
 * - `encKey` (last 32 bytes): used strictly client-side for AES-256-GCM
 */
export function deriveRoomKeys(
  password: string,
  roomCode: string
): Promise<{ authKey: Buffer; roomAuthHash: string; encKey: Buffer }> {
  const salt = Buffer.from(`aichat-handshake-v1:${roomCode}`, "utf8");
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      SCRYPT_PARAMS.keyLen,
      { N: SCRYPT_PARAMS.N, r: SCRYPT_PARAMS.r, p: SCRYPT_PARAMS.p },
      (err, derived) => {
        if (err) {
          reject(err);
          return;
        }
        const authKey = Buffer.from(derived.subarray(0, 32));
        const encKey = Buffer.from(derived.subarray(32, 64));
        resolve({
          authKey,
          roomAuthHash: sha256Hex(authKey),
          encKey
        });
      }
    );
  });
}

function buildAad(
  roomCode: string,
  messageId: string,
  type: EventType,
  senderId: string,
  targetId: string
): Buffer {
  return Buffer.from(`${roomCode}:${messageId}:${type}:${senderId}:${targetId}`, "utf8");
}

/**
 * Encrypt an envelope JSON payload with AES-256-GCM, random 96-bit IV, and
 * room/message/type/sender/target-bound AAD.
 */
export function encryptEnvelopePayload(params: {
  encKey: Buffer;
  roomCode: string;
  messageId: string;
  type: EventType;
  senderId: string;
  targetId: string;
  payload: unknown;
}): { ivB64: string; tagB64: string; ciphertextB64: string } {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", params.encKey, iv);
  cipher.setAAD(
    buildAad(params.roomCode, params.messageId, params.type, params.senderId, params.targetId)
  );
  const plaintext = Buffer.from(JSON.stringify(params.payload), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    ivB64: iv.toString("base64"),
    tagB64: tag.toString("base64"),
    ciphertextB64: ciphertext.toString("base64")
  };
}

/**
 * Decrypt and JSON-parse an AES-256-GCM envelope payload, verifying auth tag and AAD.
 */
export function decryptEnvelopePayload<T>(params: {
  encKey: Buffer;
  roomCode: string;
  messageId: string;
  type: EventType;
  senderId: string;
  targetId: string;
  ivB64: string;
  tagB64: string;
  ciphertextB64: string;
}): T {
  const iv = Buffer.from(params.ivB64, "base64");
  const tag = Buffer.from(params.tagB64, "base64");
  const ciphertext = Buffer.from(params.ciphertextB64, "base64");

  if (iv.length !== 12) {
    throw new Error("Invalid AES-GCM IV length.");
  }
  if (tag.length !== 16) {
    throw new Error("Invalid AES-GCM auth tag length.");
  }

  const decipher = createDecipheriv("aes-256-gcm", params.encKey, iv, { authTagLength: 16 });
  decipher.setAAD(
    buildAad(params.roomCode, params.messageId, params.type, params.senderId, params.targetId)
  );
  decipher.setAuthTag(tag);

  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plaintext.toString("utf8")) as T;
}

/**
 * Constant-time hex digest comparison (returns false on length mismatch or invalid hex).
 */
export function constantTimeEqualHex(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length || a.length === 0 || a.length % 2 !== 0) return false;
  if (!/^[0-9a-fA-F]+$/.test(a) || !/^[0-9a-fA-F]+$/.test(b)) return false;
  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
