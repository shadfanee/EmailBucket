import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { totpCode, totpCounter } from '@emailbucket/core';
import { authOwner } from '@emailbucket/db';
import { AuthService, SESSION_IDLE_MS, type AuthenticatedSession } from './auth.js';
import { createTestServices } from './testing.js';
import type { Services } from './index.js';

const ORIGIN = 'http://localhost:8080';
const PASSWORD = 'a long enough passphrase';
const META = { userAgent: 'vitest', ip: '127.0.0.1' };

let services: Services & { close(): Promise<void> };
let clock: Date;
let auth: AuthService;

beforeEach(async () => {
  await services?.close();
  services = await createTestServices();
  clock = new Date('2026-06-01T12:00:00Z');
  auth = new AuthService(services.deps, { publicUrl: ORIGIN, now: () => clock });
});
afterAll(async () => services?.close());

function advance(ms: number) {
  clock = new Date(clock.getTime() + ms);
}

async function session(token: string): Promise<AuthenticatedSession> {
  const s = await auth.authenticate(token);
  expect(s).not.toBeNull();
  return s!;
}

/** Sets the password and an authenticator; returns a signed-in token, the TOTP secret and recovery codes. */
async function setUp() {
  const code = (await auth.ensureSetupCode())!;
  const { token } = await auth.setup(code, PASSWORD, META);
  const s = await session(token);
  const enrollment = await auth.beginTotp(s);
  const { codes } = await auth.confirmTotp(s, totpCode(enrollment.secret, totpCounter(clock)));
  return { token, secret: enrollment.secret, codes };
}

describe('first-time setup', () => {
  it('needs the setup code from the log and a decent password', async () => {
    expect((await auth.status(null)).stage).toBe('setup');
    const code = await auth.ensureSetupCode();
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(await auth.ensureSetupCode()).toBe(code); // stable until used
    await expect(auth.setup('AAAA-BBBB-CCCC', PASSWORD, META)).rejects.toThrow(/setup code/);
    await expect(auth.setup(code!, 'short', META)).rejects.toThrow(/at least/);
    const { token } = await auth.setup(code!.toLowerCase(), PASSWORD, META);
    // Password set: next comes the authenticator, and setup can't run twice.
    expect((await auth.status(await session(token))).stage).toBe('enroll-totp');
    expect(await auth.ensureSetupCode()).toBeNull();
    await expect(auth.setup(code!, PASSWORD, META)).rejects.toThrow(/already set/);
  });

  it('only finishes once the authenticator code checks out', async () => {
    const code = (await auth.ensureSetupCode())!;
    const { token } = await auth.setup(code, PASSWORD, META);
    const s = await session(token);
    const enrollment = await auth.beginTotp(s);
    expect(enrollment.qrSvg).toContain('<svg');
    expect(enrollment.uri).toContain(enrollment.secret);
    await expect(auth.confirmTotp(s, '000000')).rejects.toThrow(/not right/);
    const { codes } = await auth.confirmTotp(s, totpCode(enrollment.secret, totpCounter(clock)));
    expect(codes).toHaveLength(10);
    expect((await auth.status(await session(token))).stage).toBe('signed-in');
    // The secret is stored encrypted.
    const [row] = await services.deps.db.select().from(authOwner);
    expect(row!.totpSecretEnc).not.toContain(enrollment.secret);
  });
});

describe('signing in', () => {
  it('needs the password and then an authenticator code', async () => {
    const { secret } = await setUp();
    await expect(auth.login('wrong password!!', META)).rejects.toThrow(/Wrong password/);
    const { token } = await auth.login(PASSWORD, META);
    const s = await session(token);
    expect((await auth.status(s)).stage).toBe('second-factor');
    expect(s.verified).toBe(false);
    await expect(auth.security(s)).rejects.toThrow(/Sign in first/);
    advance(31_000); // the setup code's step is used up; take the next one
    await auth.verifyTotp(s, totpCode(secret, totpCounter(clock)));
    expect((await session(token)).verified).toBe(true);
  });

  it('refuses a code that was already used', async () => {
    const { secret } = await setUp();
    advance(60_000);
    const code = totpCode(secret, totpCounter(clock));
    const a = await auth.login(PASSWORD, META);
    await auth.verifyTotp(await session(a.token), code);
    const b = await auth.login(PASSWORD, META);
    await expect(auth.verifyTotp(await session(b.token), code)).rejects.toThrow(/already used/);
  });

  it('accepts each recovery code once', async () => {
    const { codes } = await setUp();
    const a = await auth.login(PASSWORD, META);
    const { left } = await auth.useRecoveryCode(await session(a.token), codes[0]!.toLowerCase());
    expect(left).toBe(9);
    const b = await auth.login(PASSWORD, META);
    await expect(auth.useRecoveryCode(await session(b.token), codes[0]!)).rejects.toThrow(
      /already used/,
    );
  });

  it('locks after repeated failures, for longer each time', async () => {
    await setUp();
    for (let i = 0; i < 4; i++)
      await expect(auth.login(`wrong-${i}-password`, META)).rejects.toThrow(/Wrong/);
    await expect(auth.login('wrong-5-password', META)).rejects.toThrow(/Wrong/);
    // Now locked, even for the right password.
    await expect(auth.login(PASSWORD, META)).rejects.toThrow(/Too many failed attempts/);
    expect((await auth.status(null)).lockedUntil).not.toBeNull();
    advance(61_000);
    await expect(auth.login('wrong-6-password', META)).rejects.toThrow(/Wrong/);
    advance(61_000);
    await expect(auth.login(PASSWORD, META)).rejects.toThrow(/Too many/); // 2 minutes this time
    advance(120_000);
    await expect(auth.login(PASSWORD, META)).resolves.toBeTruthy();
  });

  it('ends sessions after a day without use, and on sign-out', async () => {
    const { token } = await setUp();
    advance(SESSION_IDLE_MS - 1000);
    expect(await auth.authenticate(token)).not.toBeNull();
    advance(SESSION_IDLE_MS + 1000);
    expect(await auth.authenticate(token)).toBeNull();
    const a = await auth.login(PASSWORD, META);
    await auth.logout(a.token);
    expect(await auth.authenticate(a.token)).toBeNull();
    expect(await auth.authenticate('not-a-token')).toBeNull();
  });

  it('a half-finished sign-in expires in minutes', async () => {
    await setUp();
    const { token } = await auth.login(PASSWORD, META);
    advance(11 * 60_000);
    expect(await auth.authenticate(token)).toBeNull();
  });

  it('changing the password signs out other browsers', async () => {
    const { token, secret } = await setUp();
    advance(31_000);
    const other = await auth.login(PASSWORD, META);
    await auth.verifyTotp(await session(other.token), totpCode(secret, totpCounter(clock)));
    await expect(
      auth.changePassword(await session(token), 'not my password', 'new passphrase 2'),
    ).rejects.toThrow(/current password/);
    await auth.changePassword(await session(token), PASSWORD, 'new passphrase 2');
    expect(await auth.authenticate(other.token)).toBeNull();
    expect(await auth.authenticate(token)).not.toBeNull();
    await expect(auth.login('new passphrase 2', META)).resolves.toBeTruthy();
  });

  it('reset clears everything and asks for setup again', async () => {
    const { token } = await setUp();
    await auth.resetAll();
    expect(await auth.authenticate(token)).toBeNull();
    expect((await auth.status(null)).stage).toBe('setup');
    expect(await auth.ensureSetupCode()).not.toBeNull();
  });
});

// ── A minimal software authenticator (ES256, "none" attestation) ────────

class SoftAuthenticator {
  private readonly key: { privateKey: KeyObject; publicKey: KeyObject };
  readonly credentialId = randomBytes(16);
  private counter = 0;

  constructor(private readonly rpId = 'localhost') {
    this.key = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  }

  private rpIdHash() {
    return createHash('sha256').update(this.rpId).digest();
  }

  register(
    options: PublicKeyCredentialCreationOptionsJSON,
    origin = ORIGIN,
  ): RegistrationResponseJSON {
    const jwk = this.key.publicKey.export({ format: 'jwk' });
    const cose = new Map<number, number | Uint8Array>([
      [1, 2], // kty: EC2
      [3, -7], // alg: ES256
      [-1, 1], // crv: P-256
      [-2, Buffer.from(jwk.x!, 'base64url')],
      [-3, Buffer.from(jwk.y!, 'base64url')],
    ]);
    const idLen = Buffer.alloc(2);
    idLen.writeUInt16BE(this.credentialId.length);
    const authData = Buffer.concat([
      this.rpIdHash(),
      Buffer.from([0x45]), // UP | UV | AT
      Buffer.alloc(4),
      Buffer.alloc(16), // aaguid
      idLen,
      this.credentialId,
      Buffer.from(isoCBOR.encode(cose)),
    ]);
    const attestationObject = isoCBOR.encode(
      new Map<string, unknown>([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', new Uint8Array(authData)],
      ]) as never,
    );
    const clientData = { type: 'webauthn.create', challenge: options.challenge, origin };
    const id = this.credentialId.toString('base64url');
    return {
      id,
      rawId: id,
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: Buffer.from(JSON.stringify(clientData)).toString('base64url'),
        attestationObject: Buffer.from(attestationObject).toString('base64url'),
        transports: ['internal'],
      },
    };
  }

  login(
    options: PublicKeyCredentialRequestOptionsJSON,
    origin = ORIGIN,
  ): AuthenticationResponseJSON {
    this.counter++;
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const authData = Buffer.concat([this.rpIdHash(), Buffer.from([0x05]), counter]); // UP | UV
    const clientDataJSON = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin }),
    );
    const signature = sign(
      'sha256',
      Buffer.concat([authData, createHash('sha256').update(clientDataJSON).digest()]),
      this.key.privateKey,
    );
    const id = this.credentialId.toString('base64url');
    return {
      id,
      rawId: id,
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: clientDataJSON.toString('base64url'),
        authenticatorData: authData.toString('base64url'),
        signature: signature.toString('base64url'),
        userHandle: Buffer.from('emailbucket-owner').toString('base64url'),
      },
    };
  }
}

describe('passkeys', () => {
  it('are added from a signed-in session and then sign in on their own', async () => {
    const { token } = await setUp();
    const device = new SoftAuthenticator();
    const s = await session(token);
    const reg = await auth.passkeyRegisterOptions(s);
    expect(reg.authenticatorSelection?.userVerification).toBe('required');
    await auth.passkeyRegister(s, device.register(reg), 'Laptop');
    expect((await auth.status(null)).passkeys).toBe(true);
    expect((await auth.security(s)).passkeys.map((p) => p.name)).toEqual(['Laptop']);

    const opts = await auth.passkeyLoginOptions();
    const { token: t2 } = await auth.passkeyLogin(device.login(opts), META);
    expect((await session(t2)).verified).toBe(true);
    // A challenge works once.
    await expect(auth.passkeyLogin(device.login(opts), META)).rejects.toThrow(
      /could not be verified/,
    );
  });

  it('refuse a response made for another site, or an unknown key', async () => {
    const { token } = await setUp();
    const device = new SoftAuthenticator();
    const s = await session(token);
    await auth.passkeyRegister(s, device.register(await auth.passkeyRegisterOptions(s)), 'Key');
    await expect(
      auth.passkeyLogin(
        device.login(await auth.passkeyLoginOptions(), 'http://evil.example'),
        META,
      ),
    ).rejects.toThrow(/could not be verified/);
    const stranger = new SoftAuthenticator();
    await expect(
      auth.passkeyLogin(stranger.login(await auth.passkeyLoginOptions()), META),
    ).rejects.toThrow(/not registered/);
  });

  it('still work while password sign-in is locked', async () => {
    const { token } = await setUp();
    const device = new SoftAuthenticator();
    const s = await session(token);
    await auth.passkeyRegister(s, device.register(await auth.passkeyRegisterOptions(s)), 'Key');
    for (let i = 0; i < 6; i++) await auth.login(`wrong-${i}-password`, META).catch(() => {});
    await expect(auth.login(PASSWORD, META)).rejects.toThrow(/or use a passkey/);
    await expect(
      auth.passkeyLogin(device.login(await auth.passkeyLoginOptions()), META),
    ).resolves.toBeTruthy();
  });

  it("can't be added before the second step", async () => {
    await setUp();
    const { token } = await auth.login(PASSWORD, META);
    await expect(auth.passkeyRegisterOptions(await session(token))).rejects.toThrow(
      /Sign in first/,
    );
  });
});

describe('replacing the authenticator', () => {
  it('needs the password again, and the old one keeps working until the new one is confirmed', async () => {
    const { token, secret } = await setUp();
    const s = await session(token);
    await expect(auth.beginTotp(s)).rejects.toThrow(/current password/);
    const next = await auth.beginTotp(s, PASSWORD);
    // Not confirmed yet: sign-in still uses the old secret.
    advance(31_000);
    const a = await auth.login(PASSWORD, META);
    await auth.verifyTotp(await session(a.token), totpCode(secret, totpCounter(clock)));
    advance(31_000);
    await auth.confirmTotp(s, totpCode(next.secret, totpCounter(clock)));
    advance(31_000);
    const b = await auth.login(PASSWORD, META);
    await expect(
      auth.verifyTotp(await session(b.token), totpCode(secret, totpCounter(clock))),
    ).rejects.toThrow();
  });
});
