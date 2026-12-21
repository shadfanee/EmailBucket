import { and, count, desc, eq, isNull, lt, ne, or } from 'drizzle-orm';
import QRCode from 'qrcode';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import {
  authChallenges,
  authOwner,
  authPasskeys,
  authRecoveryCodes,
  authSessions,
  type AuthOwnerRow,
  type AuthSessionRow,
} from '@emailbucket/db';
import {
  decrypt,
  encrypt,
  generateRecoveryCode,
  generateSetupCode,
  generateTotpSecret,
  hashPassword,
  MAX_PASSWORD_LENGTH,
  normalizeCode,
  passwordProblem,
  randomToken,
  safeEqual,
  sha256Hex,
  totpUri,
  verifyPassword,
  verifyTotp,
} from '@emailbucket/core';
import type {
  AuthStatusDto,
  RecoveryCodesDto,
  SecurityDto,
  TotpEnrollmentDto,
} from '@emailbucket/core/api';
import type { ServiceDeps } from './deps.js';
import { first, UserError } from './deps.js';

const OWNER = 'owner';
/** A signed-in session ends after this long without use… */
export const SESSION_IDLE_MS = 24 * 60 * 60 * 1000;
/** …and after this long in any case. */
export const SESSION_MAX_MS = 30 * 24 * 60 * 60 * 1000;
/** A session that has passed the password but not the second step. */
const PENDING_SESSION_MS = 10 * 60 * 1000;
const CHALLENGE_MS = 10 * 60 * 1000;
/** Failed attempts allowed before sign-in locks, and the longest lock. */
const FREE_ATTEMPTS = 5;
const MAX_LOCK_MS = 60 * 60 * 1000;
const RECOVERY_CODES = 10;
/** Don't write lastSeenAt on every request. */
const TOUCH_EVERY_MS = 60 * 1000;
// A fixed WebAuthn user handle: there is one user.
const USER_HANDLE = new TextEncoder().encode('emailbucket-owner');

export interface SessionMeta {
  userAgent?: string | undefined;
  ip?: string | undefined;
}

export interface AuthenticatedSession {
  session: AuthSessionRow;
  /** True when both steps are done. */
  verified: boolean;
}

export interface AuthConfig {
  /** The URL the browser uses, e.g. http://localhost:8080. Passkeys are bound to its host. */
  publicUrl: string;
  now?: () => Date;
}

export class AuthError extends UserError {
  constructor(message: string, code = 'unauthenticated', status = 401) {
    super(message, code, status);
  }
}

/**
 * Sign-in for the one person who owns this EmailBucket: a password plus an
 * authenticator-app code (or a recovery code), or a passkey on its own.
 */
export class AuthService {
  /** Held in memory only; shown in the server log while no password exists. */
  private setupCode: string | null = null;
  private readonly rpId: string;
  private readonly origin: string;
  private readonly now: () => Date;

  constructor(
    private readonly deps: ServiceDeps,
    config: AuthConfig,
  ) {
    const url = new URL(config.publicUrl);
    this.rpId = url.hostname;
    this.origin = url.origin;
    this.now = config.now ?? (() => new Date());
  }

  // ── State ─────────────────────────────────────────────────────────────

  private async owner(): Promise<AuthOwnerRow | null> {
    const [row] = await this.deps.db.select().from(authOwner).where(eq(authOwner.id, OWNER));
    return row ?? null;
  }

  async hasOwner(): Promise<boolean> {
    return (await this.owner()) !== null;
  }

  /**
   * Returns a setup code if no password has been set yet (a new one each
   * start), or null. The caller prints it to the server log.
   */
  async ensureSetupCode(): Promise<string | null> {
    if (await this.hasOwner()) {
      this.setupCode = null;
      return null;
    }
    this.setupCode ??= generateSetupCode();
    return this.setupCode;
  }

  async status(auth: AuthenticatedSession | null): Promise<AuthStatusDto> {
    const owner = await this.owner();
    const [{ n }] = (await this.deps.db.select({ n: count() }).from(authPasskeys)) as [
      { n: number },
    ];
    const locked = owner?.lockedUntil && owner.lockedUntil > this.now() ? owner.lockedUntil : null;
    const base = { passkeys: Number(n) > 0, lockedUntil: locked ? locked.toISOString() : null };
    if (!owner) return { stage: 'setup', ...base };
    if (!auth) return { stage: 'login', ...base };
    if (auth.verified) return { stage: 'signed-in', ...base };
    return { stage: owner.totpEnabled ? 'second-factor' : 'enroll-totp', ...base };
  }

  // ── Sessions ──────────────────────────────────────────────────────────

  private async createSession(
    meta: SessionMeta,
    verified: boolean,
    method: string,
  ): Promise<{ token: string; session: AuthSessionRow }> {
    await this.cleanup();
    const token = randomToken(32);
    const now = this.now();
    const rows = await this.deps.db
      .insert(authSessions)
      .values({
        tokenHash: sha256Hex(token),
        verified,
        method,
        userAgent: meta.userAgent?.slice(0, 300) ?? null,
        ip: meta.ip?.slice(0, 64) ?? null,
        createdAt: now,
        lastSeenAt: now,
        expiresAt: new Date(now.getTime() + (verified ? SESSION_MAX_MS : PENDING_SESSION_MS)),
      })
      .returning();
    return { token, session: first(rows) };
  }

  /** Looks up a session cookie. Null if unknown, expired or idle too long. */
  async authenticate(token: string | undefined): Promise<AuthenticatedSession | null> {
    if (!token || token.length > 200) return null;
    const [session] = await this.deps.db
      .select()
      .from(authSessions)
      .where(eq(authSessions.tokenHash, sha256Hex(token)));
    if (!session) return null;
    const now = this.now();
    const idle = session.verified ? SESSION_IDLE_MS : PENDING_SESSION_MS;
    if (session.expiresAt <= now || now.getTime() - session.lastSeenAt.getTime() > idle) {
      await this.deps.db.delete(authSessions).where(eq(authSessions.id, session.id));
      return null;
    }
    if (now.getTime() - session.lastSeenAt.getTime() > TOUCH_EVERY_MS) {
      await this.deps.db
        .update(authSessions)
        .set({ lastSeenAt: now })
        .where(eq(authSessions.id, session.id));
    }
    return { session, verified: session.verified };
  }

  private async upgrade(session: AuthSessionRow, method: string): Promise<void> {
    const now = this.now();
    await this.deps.db
      .update(authSessions)
      .set({
        verified: true,
        method,
        lastSeenAt: now,
        expiresAt: new Date(now.getTime() + SESSION_MAX_MS),
      })
      .where(eq(authSessions.id, session.id));
  }

  async logout(token: string | undefined): Promise<void> {
    if (!token) return;
    await this.deps.db.delete(authSessions).where(eq(authSessions.tokenHash, sha256Hex(token)));
  }

  /** Signs out every other browser. */
  async logoutOthers(current: AuthSessionRow): Promise<number> {
    const rows = await this.deps.db
      .delete(authSessions)
      .where(ne(authSessions.id, current.id))
      .returning({ id: authSessions.id });
    return rows.length;
  }

  async revokeSession(current: AuthSessionRow, id: string): Promise<void> {
    if (id === current.id) throw new UserError('Use "Sign out" to end this session');
    await this.deps.db.delete(authSessions).where(eq(authSessions.id, id));
  }

  private async cleanup(): Promise<void> {
    const now = this.now();
    await this.deps.db.delete(authSessions).where(lt(authSessions.expiresAt, now));
    await this.deps.db
      .delete(authChallenges)
      .where(lt(authChallenges.createdAt, new Date(now.getTime() - CHALLENGE_MS)));
  }

  // ── Failed attempts ───────────────────────────────────────────────────

  private async assertNotLocked(owner: AuthOwnerRow): Promise<void> {
    if (owner.lockedUntil && owner.lockedUntil > this.now()) {
      const mins = Math.ceil((owner.lockedUntil.getTime() - this.now().getTime()) / 60_000);
      throw new AuthError(
        `Too many failed attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}${
          (await this.status(null)).passkeys ? ', or use a passkey' : ''
        }.`,
        'locked',
        429,
      );
    }
  }

  private async failed(owner: AuthOwnerRow): Promise<void> {
    const attempts = owner.failedAttempts + 1;
    const over = attempts - FREE_ATTEMPTS;
    const lockedUntil =
      over >= 0 ? new Date(this.now().getTime() + Math.min(60_000 * 2 ** over, MAX_LOCK_MS)) : null;
    await this.deps.db
      .update(authOwner)
      .set({ failedAttempts: attempts, lockedUntil })
      .where(eq(authOwner.id, OWNER));
    this.deps.logger.warn({ attempts }, 'failed sign-in attempt');
  }

  private async succeeded(): Promise<void> {
    await this.deps.db
      .update(authOwner)
      .set({ failedAttempts: 0, lockedUntil: null })
      .where(eq(authOwner.id, OWNER));
  }

  // ── First-time setup ──────────────────────────────────────────────────

  /** Sets the password. Needs the setup code from the server log. */
  async setup(
    code: string,
    password: string,
    meta: SessionMeta,
  ): Promise<{ token: string; session: AuthSessionRow }> {
    if (await this.hasOwner()) throw new UserError('A password is already set', 'conflict', 409);
    if (!this.setupCode || !safeEqual(normalizeCode(code), normalizeCode(this.setupCode))) {
      this.deps.logger.warn({}, 'wrong setup code');
      throw new AuthError(
        'That setup code is not right. Copy it from the server log.',
        'bad_setup_code',
      );
    }
    const problem = passwordProblem(password);
    if (problem) throw new UserError(problem, 'weak_password');
    const inserted = await this.deps.db
      .insert(authOwner)
      .values({ id: OWNER, passwordHash: await hashPassword(password) })
      .onConflictDoNothing()
      .returning();
    if (inserted.length === 0) throw new UserError('A password is already set', 'conflict', 409);
    this.setupCode = null;
    this.deps.logger.info({}, 'sign-in password set');
    return this.createSession(meta, false, 'setup');
  }

  // ── Password + second step ───────────────────────────────────────────

  async login(
    password: string,
    meta: SessionMeta,
  ): Promise<{ token: string; session: AuthSessionRow }> {
    const owner = await this.owner();
    if (!owner) throw new UserError('Set a password first', 'setup_required', 409);
    await this.assertNotLocked(owner);
    if (
      password.length > MAX_PASSWORD_LENGTH ||
      !(await verifyPassword(password, owner.passwordHash))
    ) {
      await this.failed(owner);
      throw new AuthError('Wrong password');
    }
    await this.succeeded();
    // The second step still has to be passed (or, without an authenticator, set up).
    return this.createSession(meta, false, 'password');
  }

  /** Checks an authenticator code for a session that has passed the password. */
  async verifyTotp(auth: AuthenticatedSession, code: string): Promise<void> {
    const owner = await this.requirePending(auth);
    await this.assertNotLocked(owner);
    if (!owner.totpEnabled || !owner.totpSecretEnc)
      throw new UserError('No authenticator app is set up');
    const secret = decrypt(owner.totpSecretEnc, this.deps.masterKey);
    const counter = verifyTotp(secret, code, this.now(), owner.totpLastCounter);
    if (counter === null) {
      await this.failed(owner);
      throw new AuthError('That code is not right, or it was already used', 'bad_code');
    }
    await this.deps.db
      .update(authOwner)
      .set({ totpLastCounter: counter, failedAttempts: 0, lockedUntil: null })
      .where(eq(authOwner.id, OWNER));
    await this.upgrade(auth.session, 'password+totp');
  }

  async useRecoveryCode(auth: AuthenticatedSession, code: string): Promise<{ left: number }> {
    const owner = await this.requirePending(auth);
    await this.assertNotLocked(owner);
    const used = await this.deps.db
      .update(authRecoveryCodes)
      .set({ usedAt: this.now() })
      .where(
        and(
          eq(authRecoveryCodes.codeHash, sha256Hex(normalizeCode(code))),
          isNull(authRecoveryCodes.usedAt),
        ),
      )
      .returning({ id: authRecoveryCodes.id });
    if (used.length === 0) {
      await this.failed(owner);
      throw new AuthError('That recovery code is not right, or it was already used', 'bad_code');
    }
    await this.succeeded();
    await this.upgrade(auth.session, 'password+recovery');
    this.deps.logger.warn({}, 'signed in with a recovery code');
    return { left: await this.recoveryCodesLeft() };
  }

  private async requirePending(auth: AuthenticatedSession | null): Promise<AuthOwnerRow> {
    const owner = await this.owner();
    if (!auth || !owner) throw new AuthError('Sign in with your password first');
    return owner;
  }

  // ── Authenticator app (TOTP) ──────────────────────────────────────────

  /**
   * Starts setting up an authenticator app. Allowed right after the password
   * (when none is set up yet) or from a fully signed-in session (to replace it).
   */
  async beginTotp(auth: AuthenticatedSession, password?: string): Promise<TotpEnrollmentDto> {
    const owner = await this.requirePending(auth);
    if (owner.totpEnabled) {
      // Replacing a working authenticator: needs a full sign-in and the password again.
      if (!auth.verified) throw new AuthError('Finish signing in first');
      await this.requireVerifiedWithPassword(auth, password ?? '');
    }
    const secret = generateTotpSecret();
    // Kept separately until confirmed, so a half-finished change doesn't lock you out.
    await this.deps.db.insert(authChallenges).values({
      challenge: `totp:${auth.session.id}:${encrypt(secret, this.deps.masterKey)}`,
      kind: 'register',
    });
    const uri = totpUri(secret, `EmailBucket (${this.rpId})`);
    const qrSvg = await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return { secret, uri, qrSvg };
  }

  /** Confirms the authenticator with a code from it. Returns new recovery codes. */
  async confirmTotp(auth: AuthenticatedSession, code: string): Promise<RecoveryCodesDto> {
    const owner = await this.requirePending(auth);
    if (owner.totpEnabled && !auth.verified) throw new AuthError('Finish signing in first');
    const prefix = `totp:${auth.session.id}:`;
    const pending = (await this.deps.db.select().from(authChallenges)).filter(
      (c) =>
        c.challenge.startsWith(prefix) &&
        this.now().getTime() - c.createdAt.getTime() < CHALLENGE_MS,
    );
    // Newest first; any secret shown to this session in the last few minutes counts,
    // so a page that asked twice (or was reloaded) still works.
    pending.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    if (pending.length === 0) throw new UserError('Start again: the setup expired');
    let secretEnc: string | null = null;
    let counter: number | null = null;
    for (const c of pending) {
      const enc = c.challenge.slice(prefix.length);
      counter = verifyTotp(decrypt(enc, this.deps.masterKey), code, this.now());
      if (counter !== null) {
        secretEnc = enc;
        break;
      }
    }
    if (secretEnc === null || counter === null)
      throw new UserError('That code is not right. Check the time on your phone.', 'bad_code');
    await this.deps.db
      .update(authOwner)
      .set({
        totpSecretEnc: secretEnc,
        totpEnabled: true,
        totpLastCounter: counter,
        updatedAt: this.now(),
      })
      .where(eq(authOwner.id, OWNER));
    for (const c of pending) {
      await this.deps.db.delete(authChallenges).where(eq(authChallenges.challenge, c.challenge));
    }
    if (!auth.verified) await this.upgrade(auth.session, 'password+totp');
    this.deps.logger.info({}, 'authenticator app set up');
    return this.newRecoveryCodes();
  }

  // ── Recovery codes ────────────────────────────────────────────────────

  private async newRecoveryCodes(): Promise<RecoveryCodesDto> {
    const codes = Array.from({ length: RECOVERY_CODES }, generateRecoveryCode);
    await this.deps.db.delete(authRecoveryCodes);
    await this.deps.db
      .insert(authRecoveryCodes)
      .values(codes.map((c) => ({ codeHash: sha256Hex(normalizeCode(c)) })));
    return { codes };
  }

  async regenerateRecoveryCodes(
    auth: AuthenticatedSession,
    password: string,
  ): Promise<RecoveryCodesDto> {
    await this.requireVerifiedWithPassword(auth, password);
    return this.newRecoveryCodes();
  }

  private async recoveryCodesLeft(): Promise<number> {
    const [{ n }] = (await this.deps.db
      .select({ n: count() })
      .from(authRecoveryCodes)
      .where(isNull(authRecoveryCodes.usedAt))) as [{ n: number }];
    return Number(n);
  }

  // ── Password change ───────────────────────────────────────────────────

  private async requireVerifiedWithPassword(
    auth: AuthenticatedSession,
    password: string,
  ): Promise<AuthOwnerRow> {
    const owner = await this.owner();
    if (!owner || !auth.verified) throw new AuthError('Sign in first');
    await this.assertNotLocked(owner);
    if (
      password.length > MAX_PASSWORD_LENGTH ||
      !(await verifyPassword(password, owner.passwordHash))
    ) {
      await this.failed(owner);
      throw new AuthError('Your current password is not right', 'bad_password', 403);
    }
    await this.succeeded();
    return owner;
  }

  /** Changes the password and signs out every other browser. */
  async changePassword(auth: AuthenticatedSession, current: string, next: string): Promise<void> {
    await this.requireVerifiedWithPassword(auth, current);
    const problem = passwordProblem(next);
    if (problem) throw new UserError(problem, 'weak_password');
    await this.deps.db
      .update(authOwner)
      .set({ passwordHash: await hashPassword(next), updatedAt: this.now() })
      .where(eq(authOwner.id, OWNER));
    await this.logoutOthers(auth.session);
    this.deps.logger.info({}, 'sign-in password changed');
  }

  // ── Passkeys ──────────────────────────────────────────────────────────

  private async takeChallenge(challenge: string, kind: 'register' | 'login'): Promise<boolean> {
    const rows = await this.deps.db
      .delete(authChallenges)
      .where(and(eq(authChallenges.challenge, challenge), eq(authChallenges.kind, kind)))
      .returning();
    const row = rows[0];
    return !!row && this.now().getTime() - row.createdAt.getTime() < CHALLENGE_MS;
  }

  async passkeyRegisterOptions(
    auth: AuthenticatedSession,
  ): Promise<PublicKeyCredentialCreationOptionsJSON> {
    if (!auth.verified) throw new AuthError('Sign in first');
    const existing = await this.deps.db.select().from(authPasskeys);
    const options = await generateRegistrationOptions({
      rpName: 'EmailBucket',
      rpID: this.rpId,
      userName: `EmailBucket (${this.rpId})`,
      userDisplayName: 'EmailBucket owner',
      userID: USER_HANDLE,
      attestationType: 'none',
      excludeCredentials: existing.map((p) => ({ id: p.id, transports: p.transports })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    await this.deps.db
      .insert(authChallenges)
      .values({ challenge: options.challenge, kind: 'register' });
    return options;
  }

  async passkeyRegister(
    auth: AuthenticatedSession,
    response: RegistrationResponseJSON,
    name: string,
  ): Promise<void> {
    if (!auth.verified) throw new AuthError('Sign in first');
    const label = name.trim().slice(0, 64) || 'Passkey';
    let result;
    try {
      result = await verifyRegistrationResponse({
        response,
        expectedChallenge: (c) => this.takeChallenge(c, 'register'),
        expectedOrigin: this.origin,
        expectedRPID: this.rpId,
        requireUserVerification: true,
      });
    } catch (err) {
      throw new UserError(
        `The passkey could not be added: ${(err as Error).message}`,
        'passkey_failed',
      );
    }
    if (!result.verified)
      throw new UserError('The passkey could not be verified', 'passkey_failed');
    const { credential } = result.registrationInfo;
    await this.deps.db.insert(authPasskeys).values({
      id: credential.id,
      name: label,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      transports: credential.transports ?? [],
    });
    this.deps.logger.info({}, 'passkey added');
  }

  async passkeyLoginOptions(): Promise<PublicKeyCredentialRequestOptionsJSON> {
    if (!(await this.hasOwner()))
      throw new UserError('Set a password first', 'setup_required', 409);
    // Discoverable credentials: the browser offers the passkeys it has for this site.
    const options = await generateAuthenticationOptions({
      rpID: this.rpId,
      userVerification: 'required',
    });
    await this.deps.db
      .insert(authChallenges)
      .values({ challenge: options.challenge, kind: 'login' });
    return options;
  }

  /** A passkey with user verification (PIN, fingerprint, face) signs in on its own. */
  async passkeyLogin(
    response: AuthenticationResponseJSON,
    meta: SessionMeta,
  ): Promise<{ token: string; session: AuthSessionRow }> {
    const [passkey] = await this.deps.db
      .select()
      .from(authPasskeys)
      .where(eq(authPasskeys.id, response.id));
    if (!passkey) throw new AuthError('This passkey is not registered here', 'unknown_passkey');
    let result;
    try {
      result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: (c) => this.takeChallenge(c, 'login'),
        expectedOrigin: this.origin,
        expectedRPID: this.rpId,
        credential: {
          id: passkey.id,
          publicKey: new Uint8Array(Buffer.from(passkey.publicKey, 'base64url')),
          counter: passkey.counter,
          transports: passkey.transports,
        },
        requireUserVerification: true,
      });
    } catch (err) {
      this.deps.logger.warn({ err: (err as Error).message }, 'passkey sign-in failed');
      throw new AuthError('The passkey could not be verified');
    }
    if (!result.verified) throw new AuthError('The passkey could not be verified');
    await this.deps.db
      .update(authPasskeys)
      .set({ counter: result.authenticationInfo.newCounter, lastUsedAt: this.now() })
      .where(eq(authPasskeys.id, passkey.id));
    await this.succeeded();
    return this.createSession(meta, true, 'passkey');
  }

  async removePasskey(auth: AuthenticatedSession, id: string, password: string): Promise<void> {
    await this.requireVerifiedWithPassword(auth, password);
    await this.deps.db.delete(authPasskeys).where(eq(authPasskeys.id, id));
  }

  // ── Settings view ─────────────────────────────────────────────────────

  async security(auth: AuthenticatedSession): Promise<SecurityDto> {
    if (!auth.verified) throw new AuthError('Sign in first');
    const owner = await this.owner();
    const passkeys = await this.deps.db
      .select()
      .from(authPasskeys)
      .orderBy(desc(authPasskeys.createdAt));
    const sessions = await this.deps.db
      .select()
      .from(authSessions)
      .where(or(eq(authSessions.verified, true), eq(authSessions.id, auth.session.id)))
      .orderBy(desc(authSessions.lastSeenAt));
    return {
      totpEnabled: owner?.totpEnabled ?? false,
      recoveryCodesLeft: await this.recoveryCodesLeft(),
      passkeys: passkeys.map((p) => ({
        id: p.id,
        name: p.name,
        createdAt: p.createdAt.toISOString(),
        lastUsedAt: p.lastUsedAt?.toISOString() ?? null,
      })),
      sessions: sessions.map((s) => ({
        id: s.id,
        current: s.id === auth.session.id,
        method: s.method,
        userAgent: s.userAgent,
        ip: s.ip,
        createdAt: s.createdAt.toISOString(),
        lastSeenAt: s.lastSeenAt.toISOString(),
      })),
    };
  }

  // ── Recovery from the command line ────────────────────────────────────

  /**
   * Removes the password, authenticator, recovery codes, passkeys and
   * sessions. Only for the `reset-login` command, run on the machine itself.
   */
  async resetAll(): Promise<void> {
    await this.deps.db.delete(authSessions);
    await this.deps.db.delete(authRecoveryCodes);
    await this.deps.db.delete(authPasskeys);
    await this.deps.db.delete(authChallenges);
    await this.deps.db.delete(authOwner);
    this.setupCode = null;
  }
}
