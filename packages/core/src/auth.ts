import { createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';

// ── Passwords ─────────────────────────────────────────────────────────────
//
// scrypt from node:crypto (no native modules, so the bundled server stays a
// single file). Parameters follow OWASP's recommendation (N=2^17, r=8, p=1),
// about 128 MiB and a few hundred milliseconds per hash.

const SCRYPT_N = 2 ** 17;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 32;
const SCRYPT_MAXMEM = 256 * 1024 * 1024;

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 1024;

function scryptAsync(
  password: string,
  salt: Buffer,
  n: number,
  r: number,
  p: number,
  keylen: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, { N: n, r, p, maxmem: SCRYPT_MAXMEM }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

/** Hashes a password. Output: `scrypt$<N>$<r>$<p>$<salt b64>$<hash b64>`. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(
    password.normalize('NFKC'),
    salt,
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    SCRYPT_KEYLEN,
  );
  return [
    'scrypt',
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    salt.toString('base64'),
    hash.toString('base64'),
  ].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(hashB64, 'base64');
  let actual: Buffer;
  try {
    actual = await scryptAsync(
      password.normalize('NFKC'),
      Buffer.from(saltB64, 'base64'),
      Number(n),
      Number(r),
      Number(p),
      expected.length,
    );
  } catch {
    return false;
  }
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Returns a reason the password is too weak, or null. */
export function passwordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH)
    return `Use at least ${MIN_PASSWORD_LENGTH} characters`;
  if (password.length > MAX_PASSWORD_LENGTH) return 'That password is too long';
  if (new Set(password).size < 4) return 'Use a less repetitive password';
  return null;
}

// ── TOTP (RFC 6238: HMAC-SHA1, 6 digits, 30-second steps) ─────────────────

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_PERIOD = 30;
const TOTP_DIGITS = 6;

export function base32Encode(data: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of data) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx === -1) throw new Error('Invalid base32 character');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new random TOTP secret (160 bits), base32-encoded. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpCode(secret: string, counter: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const offset = (mac.at(-1) ?? 0) & 0xf;
  const bin = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** TOTP_DIGITS;
  return bin.toString().padStart(TOTP_DIGITS, '0');
}

export function totpCounter(now: Date = new Date()): number {
  return Math.floor(now.getTime() / 1000 / TOTP_PERIOD);
}

/**
 * Checks a code against the current step and one step either side (clock
 * drift). Returns the matching counter so the caller can refuse a replay of
 * the same or an earlier code, or null.
 */
export function verifyTotp(
  secret: string,
  code: string,
  now: Date = new Date(),
  lastUsedCounter: number | null = null,
): number | null {
  const digits = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(digits)) return null;
  const current = totpCounter(now);
  for (const c of [current - 1, current, current + 1]) {
    if (lastUsedCounter !== null && c <= lastUsedCounter) continue;
    const expected = Buffer.from(totpCode(secret, c));
    if (timingSafeEqual(expected, Buffer.from(digits))) return c;
  }
  return null;
}

export function totpUri(secret: string, account: string, issuer = 'EmailBucket'): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

// ── Random codes and tokens ───────────────────────────────────────────────

// No 0/O, 1/I/L: easy to read back and type.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function randomCode(length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return out;
}

/** A recovery code like `K7QM-2XHP-9RTD` (about 74 bits). */
export function generateRecoveryCode(): string {
  return `${randomCode(5)}-${randomCode(5)}-${randomCode(5)}`;
}

/** The one-time code that proves the person setting the password can see the server's logs. */
export function generateSetupCode(): string {
  return `${randomCode(4)}-${randomCode(4)}-${randomCode(4)}`;
}

/** Normalizes a typed code: upper case, no spaces or dashes. */
export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[\s-]/g, '');
}
