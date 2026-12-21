import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  generateRecoveryCode,
  generateTotpSecret,
  hashPassword,
  normalizeCode,
  passwordProblem,
  totpCode,
  totpUri,
  verifyPassword,
  verifyTotp,
} from './auth.js';

// RFC 6238 appendix B: the SHA-1 secret is the ASCII string "12345678901234567890".
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('passwords', () => {
  it('hashes and verifies', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h.startsWith('scrypt$131072$8$1$')).toBe(true);
    expect(await verifyPassword('correct horse battery', h)).toBe(true);
    expect(await verifyPassword('correct horse batterY', h)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
  });

  it('uses a new salt every time', async () => {
    expect(await hashPassword('same password')).not.toBe(await hashPassword('same password'));
  });

  it('rejects weak passwords', () => {
    expect(passwordProblem('short')).toMatch(/at least/);
    expect(passwordProblem('aaaaaaaaaaaa')).toMatch(/repetitive/);
    expect(passwordProblem('a decent passphrase')).toBeNull();
  });
});

describe('TOTP', () => {
  it('matches the RFC 6238 test vectors (last 6 digits)', () => {
    const vectors: [number, string][] = [
      [59, '94287082'],
      [1111111109, '07081804'],
      [1111111111, '14050471'],
      [1234567890, '89005924'],
      [2000000000, '69279037'],
    ];
    for (const [t, code] of vectors) {
      expect(totpCode(RFC_SECRET, Math.floor(t / 30))).toBe(code.slice(-6));
    }
  });

  it('accepts one step of clock drift and refuses replays', () => {
    const now = new Date(1111111111 * 1000);
    const counter = Math.floor(1111111111 / 30);
    const code = totpCode(RFC_SECRET, counter);
    expect(verifyTotp(RFC_SECRET, code, now)).toBe(counter);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, counter - 1), now)).toBe(counter - 1);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, counter - 2), now)).toBeNull();
    expect(verifyTotp(RFC_SECRET, code, now, counter)).toBeNull(); // already used
    expect(verifyTotp(RFC_SECRET, '12345', now)).toBeNull();
    expect(verifyTotp(RFC_SECRET, `${code.slice(0, 3)} ${code.slice(3)}`, now)).toBe(counter);
  });

  it('round-trips base32 and builds an otpauth URI', () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Encode(base32Decode(secret))).toBe(secret);
    const uri = totpUri(secret, 'me@example.com');
    expect(uri).toContain('otpauth://totp/EmailBucket%3Ame%40example.com?');
    expect(uri).toContain(`secret=${secret}`);
  });
});

describe('codes', () => {
  it('makes readable recovery codes', () => {
    const code = generateRecoveryCode();
    expect(code).toMatch(/^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/);
    expect(normalizeCode(code.toLowerCase().replace(/-/g, ' '))).toBe(code.replace(/-/g, ''));
  });
});
