import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';

const ALGORITHM = 'aes-256-gcm';
const VERSION = 'v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;

/** Encrypts a string with AES-256-GCM. Output: `v1:<iv>:<tag>:<ciphertext>` (base64). */
export function encrypt(plaintext: string, key: Buffer): string {
  assertKey(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString('base64'),
    tag.toString('base64'),
    ciphertext.toString('base64'),
  ].join(':');
}

export function decrypt(payload: string, key: Buffer): string {
  assertKey(key);
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error('Unrecognized encrypted payload format');
  }
  const [, ivB64, tagB64, dataB64] = parts as [string, string, string, string];
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  try {
    return Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new Error('Decryption failed: wrong master key or corrupted data');
  }
}

export function encryptJson(value: unknown, key: Buffer): string {
  return encrypt(JSON.stringify(value), key);
}

export function decryptJson<T>(payload: string, key: Buffer): T {
  return JSON.parse(decrypt(payload, key)) as T;
}

function assertKey(key: Buffer): void {
  if (key.length !== KEY_BYTES) throw new Error(`Master key must be ${KEY_BYTES} bytes`);
}

export function generateMasterKey(): Buffer {
  return randomBytes(KEY_BYTES);
}

export function parseMasterKey(text: string): Buffer {
  const trimmed = text.trim();
  const key = /^[0-9a-f]{64}$/i.test(trimmed)
    ? Buffer.from(trimmed, 'hex')
    : Buffer.from(trimmed, 'base64');
  assertKey(key);
  return key;
}

export interface MasterKeyInfo {
  key: Buffer;
  /** True if the key was generated during this call (first run). */
  created: boolean;
  /** Where the key lives, for display in the setup screen. */
  source: string;
}

/**
 * Loads the master key from EMAILBUCKET_MASTER_KEY or `<dataDir>/master.key`,
 * generating it on first run. The file is created with mode 0600 and the `wx`
 * flag, so two processes starting at once can't overwrite each other's key.
 */
export function loadOrCreateMasterKey(
  dataDir: string,
  env = process.env,
  options: { create?: boolean } = {},
): MasterKeyInfo {
  const fromEnv = env.EMAILBUCKET_MASTER_KEY;
  if (fromEnv)
    return { key: parseMasterKey(fromEnv), created: false, source: 'EMAILBUCKET_MASTER_KEY' };

  const path = join(dataDir, 'master.key');
  try {
    return { key: parseMasterKey(readFileSync(path, 'utf8')), created: false, source: path };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (options.create === false) {
    throw new Error(
      `No master key found at ${path}. Start the EmailBucket server once so it can create one.`,
    );
  }

  mkdirSync(dirname(path), { recursive: true });
  const key = generateMasterKey();
  try {
    writeFileSync(path, key.toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
    chmodSync(path, 0o600);
    return { key, created: true, source: path };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    // Another process won the race; use its key.
    return { key: parseMasterKey(readFileSync(path, 'utf8')), created: false, source: path };
  }
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** PKCE (RFC 7636) verifier + S256 challenge. */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomToken(48);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}
