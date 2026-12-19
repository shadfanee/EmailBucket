import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createPkcePair,
  decrypt,
  decryptJson,
  encrypt,
  encryptJson,
  generateMasterKey,
  loadOrCreateMasterKey,
  parseMasterKey,
} from './crypto.js';

describe('token encryption', () => {
  const key = generateMasterKey();

  it('round-trips strings', () => {
    const secret = 'ya29.a0Af-refresh-token-💌';
    const payload = encrypt(secret, key);
    expect(payload).not.toContain(secret);
    expect(payload.startsWith('v1:')).toBe(true);
    expect(decrypt(payload, key)).toBe(secret);
  });

  it('uses a fresh IV every time', () => {
    expect(encrypt('same', key)).not.toBe(encrypt('same', key));
  });

  it('round-trips JSON', () => {
    const value = { clientSecret: 'abc', nested: { n: 1 } };
    expect(decryptJson(encryptJson(value, key), key)).toEqual(value);
  });

  it('rejects the wrong key', () => {
    const payload = encrypt('secret', key);
    expect(() => decrypt(payload, generateMasterKey())).toThrow(/wrong master key/);
  });

  it('detects tampering', () => {
    const [v, iv, tag, data] = encrypt('secret value', key).split(':');
    const flipped = Buffer.from(data!, 'base64');
    flipped[0] = flipped[0]! ^ 0xff;
    expect(() => decrypt([v, iv, tag, flipped.toString('base64')].join(':'), key)).toThrow();
  });

  it('rejects keys of the wrong length', () => {
    expect(() => encrypt('x', Buffer.alloc(16))).toThrow(/32 bytes/);
    expect(() => parseMasterKey('abcd')).toThrow();
  });
});

describe('master key file', () => {
  it('creates the key once with 0600 permissions and reuses it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eb-key-'));
    const first = loadOrCreateMasterKey(dir, {});
    expect(first.created).toBe(true);
    expect(statSync(join(dir, 'master.key')).mode & 0o777).toBe(0o600);
    const second = loadOrCreateMasterKey(dir, {});
    expect(second.created).toBe(false);
    expect(second.key.equals(first.key)).toBe(true);
    expect(readFileSync(join(dir, 'master.key'), 'utf8').trim()).toHaveLength(64);
  });

  it('prefers EMAILBUCKET_MASTER_KEY', () => {
    const hex = generateMasterKey().toString('hex');
    const info = loadOrCreateMasterKey('/nonexistent', { EMAILBUCKET_MASTER_KEY: hex });
    expect(info.key.toString('hex')).toBe(hex);
  });
});

describe('PKCE', () => {
  it('creates an S256 pair', () => {
    const { verifier, challenge } = createPkcePair();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});
