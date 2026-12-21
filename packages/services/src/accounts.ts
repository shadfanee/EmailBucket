import { and, asc, eq, lt, sql } from 'drizzle-orm';
import { accounts, oauthStates, type AccountRow } from '@emailbucket/db';
import {
  createPkcePair,
  decrypt,
  decryptJson,
  encrypt,
  encryptJson,
  errorMessage,
  isValidEmail,
  ProviderAuthError,
  ProviderError,
  randomToken,
  type EmailProvider,
  type OAuthTokens,
  type ProviderSession,
} from '@emailbucket/core';
import type { AccountDto } from '@emailbucket/core/api';
import type { ServiceDeps } from './deps.js';
import { first, UserError } from './deps.js';
import type { ProviderConfigService } from './providers.js';

export const ACCOUNT_COLORS = [
  '#3b82f6',
  '#2f9e6e',
  '#d9822b',
  '#c2417a',
  '#7c6cd6',
  '#0e9aa7',
  '#b8892f',
  '#6b7280',
];
const OAUTH_STATE_TTL_MS = 15 * 60_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class AccountService {
  /** In-flight refreshes, so concurrent callers share one token request. */
  private readonly refreshing = new Map<string, Promise<string>>();

  constructor(
    private readonly deps: ServiceDeps,
    private readonly providers: ProviderConfigService,
  ) {}

  toDto(row: AccountRow): AccountDto {
    const provider = this.deps.registry.has(row.providerId)
      ? this.deps.registry.get(row.providerId)
      : null;
    return {
      id: row.id,
      providerId: row.providerId,
      providerName: provider?.displayName ?? row.providerId,
      email: row.email,
      displayName: row.displayName,
      color: row.color,
      syncPaused: row.syncPaused,
      status: row.status,
      statusMessage: row.statusMessage,
      lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
      initialSyncDone: row.initialSyncDone,
      isDemo: row.isDemo,
      settings: this.publicSettings(row, provider),
    };
  }

  /** The non-secret part of a password account's settings, for showing the form filled in. */
  private publicSettings(
    row: AccountRow,
    provider: EmailProvider | null,
  ): Record<string, string> | null {
    if (!provider?.accountFields?.length || !row.credentialsEnc) return null;
    const stored = this.storedCredentials(row);
    const out: Record<string, string> = {};
    for (const f of provider.accountFields) if (!f.secret) out[f.key] = stored[f.key] ?? '';
    return out;
  }

  private storedCredentials(row: AccountRow): Record<string, string> {
    return row.credentialsEnc
      ? decryptJson<Record<string, string>>(row.credentialsEnc, this.deps.masterKey)
      : {};
  }

  async list(): Promise<AccountRow[]> {
    return this.deps.db
      .select()
      .from(accounts)
      .orderBy(asc(accounts.position), asc(accounts.createdAt));
  }

  async get(id: string): Promise<AccountRow> {
    const [row] = UUID_RE.test(id)
      ? await this.deps.db.select().from(accounts).where(eq(accounts.id, id))
      : [];
    if (!row) throw new UserError('Account not found', 'not_found', 404);
    return row;
  }

  /** Resolves an account by id or email address (case-insensitive). */
  async resolve(ref: string): Promise<AccountRow> {
    const value = ref.trim();
    const all = await this.list();
    const match =
      all.find((a) => a.id === value) ??
      all.find((a) => a.email.toLowerCase() === value.toLowerCase());
    if (!match) {
      const known = all.map((a) => a.email).join(', ') || 'none connected';
      throw new UserError(
        `No connected account matches "${value}". Connected accounts: ${known}`,
        'unknown_account',
        404,
      );
    }
    return match;
  }

  async update(
    id: string,
    patch: { displayName?: string; color?: string; syncPaused?: boolean; position?: number },
  ): Promise<AccountRow> {
    await this.get(id);
    const set: Partial<AccountRow> = {};
    if (patch.displayName !== undefined) {
      const name = patch.displayName.trim();
      if (!name || name.length > 64) throw new UserError('Display name must be 1–64 characters');
      set.displayName = name;
    }
    if (patch.color !== undefined) {
      if (!/^#[0-9a-f]{6}$/i.test(patch.color))
        throw new UserError('Color must be a hex value like #3b82f6');
      set.color = patch.color;
    }
    if (patch.syncPaused !== undefined) {
      set.syncPaused = patch.syncPaused;
      if (!patch.syncPaused) set.nextSyncAt = new Date();
    }
    if (patch.position !== undefined) set.position = patch.position;
    return first(
      await this.deps.db.update(accounts).set(set).where(eq(accounts.id, id)).returning(),
    );
  }

  /** Removes an account and (via cascade) all of its local messages. */
  async remove(id: string): Promise<void> {
    await this.get(id);
    await this.deps.db.delete(accounts).where(eq(accounts.id, id));
  }

  async setStatus(
    id: string,
    status: AccountRow['status'],
    statusMessage: string | null = null,
  ): Promise<void> {
    await this.deps.db.update(accounts).set({ status, statusMessage }).where(eq(accounts.id, id));
  }

  // ── OAuth ────────────────────────────────────────────────────────────────

  /** Starts an OAuth flow and returns the provider's consent URL. */
  async startOAuth(providerId: string, accountId?: string, loginHint?: string): Promise<string> {
    const provider = this.deps.registry.get(providerId);
    if (provider.authType !== 'oauth2' || !provider.getAuthUrl)
      throw new UserError(`${provider.displayName} does not use OAuth`);
    const account = accountId ? await this.get(accountId) : null;
    if (account && account.providerId !== providerId) throw new UserError('Provider mismatch');
    const ctx = await this.providers.getContext(provider);
    const state = randomToken(24);
    const pkce = createPkcePair();
    await this.deps.db
      .delete(oauthStates)
      .where(lt(oauthStates.createdAt, new Date(Date.now() - OAUTH_STATE_TTL_MS)));
    await this.deps.db.insert(oauthStates).values({
      state,
      providerId,
      accountId: account?.id ?? null,
      codeVerifier: pkce.verifier,
    });
    return provider.getAuthUrl(ctx, {
      state,
      codeChallenge: pkce.challenge,
      ...(account
        ? { loginHint: account.email }
        : loginHint && isValidEmail(loginHint.trim())
          ? { loginHint: loginHint.trim() }
          : {}),
    });
  }

  /** A sign-in error from the provider, with advice when the provider recognises it. */
  explainOAuthError(providerId: string, message: string): string {
    const provider = this.deps.registry.list().find((p) => p.id === providerId);
    const hint = provider?.oauthErrorHint?.(message);
    return hint ? `${hint} (${message})` : message;
  }

  /** Completes an OAuth flow: exchanges the code, creates or re-authenticates the account. */
  async completeOAuth(providerId: string, state: string, code: string): Promise<AccountRow> {
    const [pending] = await this.deps.db
      .delete(oauthStates)
      .where(eq(oauthStates.state, state))
      .returning();
    if (!pending || pending.providerId !== providerId) {
      throw new UserError('This sign-in link is invalid or was already used. Please try again.');
    }
    if (Date.now() - pending.createdAt.getTime() > OAUTH_STATE_TTL_MS) {
      throw new UserError('The sign-in took too long and expired. Please try again.');
    }
    const provider = this.deps.registry.get(providerId);
    if (!provider.handleCallback) throw new UserError(`${provider.displayName} does not use OAuth`);
    const ctx = await this.providers.getContext(provider);
    const { tokens, profile } = await provider.handleCallback(ctx, {
      code,
      codeVerifier: pending.codeVerifier,
    });
    const email = profile.email.trim();

    if (pending.accountId) {
      const account = await this.get(pending.accountId);
      if (account.email.toLowerCase() !== email.toLowerCase()) {
        throw new UserError(
          `You signed in as ${email}, but this account is ${account.email}. Sign in with ${account.email}.`,
        );
      }
      return this.storeTokens(account.id, tokens, account.refreshTokenEnc);
    }

    const [existing] = await this.deps.db
      .select()
      .from(accounts)
      .where(
        and(
          eq(accounts.providerId, providerId),
          sql`lower(${accounts.email}) = ${email.toLowerCase()}`,
        ),
      );
    if (existing) return this.storeTokens(existing.id, tokens, existing.refreshTokenEnc);

    if (!tokens.refreshToken) {
      throw new UserError(
        `${provider.displayName} did not return a refresh token. Remove EmailBucket from your account's connected apps and try again.`,
      );
    }
    const count = (await this.list()).length;
    const row = first(
      await this.deps.db
        .insert(accounts)
        .values({
          providerId,
          email,
          displayName: email,
          color: ACCOUNT_COLORS[count % ACCOUNT_COLORS.length] ?? '#3b82f6',
          position: count,
          status: 'idle',
          refreshTokenEnc: encrypt(tokens.refreshToken, this.deps.masterKey),
          accessTokenEnc: encrypt(tokens.accessToken, this.deps.masterKey),
          accessTokenExpiresAt: tokens.expiresAt,
          nextSyncAt: new Date(),
        })
        .returning(),
    );
    this.deps.logger.info({ accountId: row.id, providerId }, 'account connected');
    return row;
  }

  // ── Password sign-in (IMAP/SMTP) ─────────────────────────────────────────

  /**
   * Connects an account that signs in with a password, or updates the settings of
   * one (`accountId`: a changed password, or a re-auth). The provider checks the
   * sign-in first, so nothing is stored for settings that don't work. A blank
   * secret field keeps the stored one.
   */
  async connectWithPassword(
    providerId: string,
    values: Record<string, string>,
    accountId?: string,
  ): Promise<AccountRow> {
    const provider = this.deps.registry.get(providerId);
    if (!provider.connectAccount || !provider.accountFields)
      throw new UserError(`${provider.displayName} does not sign in with a password`);
    const account = accountId ? await this.get(accountId) : null;
    if (account && account.providerId !== providerId) throw new UserError('Provider mismatch');

    const input: Record<string, string> = {};
    const stored = account ? this.storedCredentials(account) : {};
    for (const f of provider.accountFields) {
      const raw = values[f.key];
      const value = typeof raw === 'string' ? (f.secret ? raw : raw.trim()) : '';
      input[f.key] = value || (f.secret ? (stored[f.key] ?? '') : '') || f.defaultValue || '';
      if (value.length > 1024) throw new UserError(`${f.label} is too long`);
      if (f.required && !input[f.key]) throw new UserError(`${f.label} is required`);
    }
    const ctx = await this.providers.getContext(provider);
    let result: Awaited<ReturnType<NonNullable<EmailProvider['connectAccount']>>>;
    try {
      result = await provider.connectAccount(ctx, input);
    } catch (err) {
      // A form error the user fixes, not a sign-out or a server fault.
      if (err instanceof ProviderAuthError)
        throw new UserError(`${err.message}${err.hint ? ` ${err.hint}` : ''}`, 'sign_in_failed');
      if (err instanceof ProviderError) throw new UserError(err.message, 'connection_failed');
      throw err;
    }
    const { profile, credentials } = result;
    const email = profile.email.trim();
    const credentialsEnc = encryptJson(credentials, this.deps.masterKey);
    const fresh = {
      credentialsEnc,
      status: 'idle' as const,
      statusMessage: null,
      consecutiveFailures: 0,
      nextSyncAt: new Date(),
    };

    if (account) {
      if (account.email.toLowerCase() !== email.toLowerCase())
        throw new UserError(
          `These settings sign in as ${email}, but this account is ${account.email}.`,
        );
      return first(
        await this.deps.db
          .update(accounts)
          .set(fresh)
          .where(eq(accounts.id, account.id))
          .returning(),
      );
    }
    const [existing] = await this.deps.db
      .select()
      .from(accounts)
      .where(
        and(
          eq(accounts.providerId, providerId),
          sql`lower(${accounts.email}) = ${email.toLowerCase()}`,
        ),
      );
    if (existing)
      return first(
        await this.deps.db
          .update(accounts)
          .set(fresh)
          .where(eq(accounts.id, existing.id))
          .returning(),
      );
    const count = (await this.list()).length;
    const row = first(
      await this.deps.db
        .insert(accounts)
        .values({
          providerId,
          email,
          displayName: profile.displayName?.trim() || email,
          color: ACCOUNT_COLORS[count % ACCOUNT_COLORS.length] ?? '#3b82f6',
          position: count,
          ...fresh,
        })
        .returning(),
    );
    this.deps.logger.info({ accountId: row.id, providerId }, 'account connected');
    return row;
  }

  private async storeTokens(
    id: string,
    tokens: OAuthTokens,
    previousRefreshEnc: string | null,
  ): Promise<AccountRow> {
    const refreshTokenEnc = tokens.refreshToken
      ? encrypt(tokens.refreshToken, this.deps.masterKey)
      : previousRefreshEnc;
    if (!refreshTokenEnc)
      throw new UserError('The provider did not return a refresh token. Please try again.');
    return first(
      await this.deps.db
        .update(accounts)
        .set({
          refreshTokenEnc,
          accessTokenEnc: encrypt(tokens.accessToken, this.deps.masterKey),
          accessTokenExpiresAt: tokens.expiresAt,
          status: 'idle',
          statusMessage: null,
          consecutiveFailures: 0,
          nextSyncAt: new Date(),
        })
        .where(eq(accounts.id, id))
        .returning(),
    );
  }

  // ── Sessions ─────────────────────────────────────────────────────────────

  /** Creates an authenticated provider session. Access tokens are refreshed on demand. */
  async createSession(
    account: AccountRow,
  ): Promise<{ provider: EmailProvider; session: ProviderSession }> {
    const provider = this.deps.registry.get(account.providerId);
    const ctx =
      provider.authType === 'none'
        ? {
            credentials: {},
            redirectUri: '',
            fetch: this.deps.fetch ?? fetch,
            logger: this.deps.logger,
          }
        : await this.providers.getContext(provider);
    let accessToken = account.accessTokenEnc
      ? decrypt(account.accessTokenEnc, this.deps.masterKey)
      : null;
    let expiresAt = account.accessTokenExpiresAt?.getTime() ?? 0;

    const getAccessToken = async (forceRefresh = false): Promise<string> => {
      if (provider.authType !== 'oauth2') return 'none';
      if (!forceRefresh && accessToken && expiresAt - Date.now() > 60_000) return accessToken;
      const inflight = this.refreshing.get(account.id);
      if (inflight) return inflight;
      const promise = this.refresh(account, provider, ctx).then((t) => {
        accessToken = t.accessToken;
        expiresAt = t.expiresAt.getTime();
        return t.accessToken;
      });
      this.refreshing.set(account.id, promise);
      try {
        return await promise;
      } finally {
        this.refreshing.delete(account.id);
      }
    };

    const session: ProviderSession = { ctx, accountEmail: account.email, getAccessToken };
    if (provider.accountFields) {
      if (!account.credentialsEnc)
        throw new ProviderAuthError('No sign-in settings are stored for this account');
      session.accountCredentials = this.storedCredentials(account);
    }
    return { provider, session };
  }

  private async refresh(
    account: AccountRow,
    provider: EmailProvider,
    ctx: ProviderSession['ctx'],
  ): Promise<OAuthTokens> {
    // Re-read: another process may have rotated the refresh token.
    const fresh = await this.get(account.id);
    if (!fresh.refreshTokenEnc || !provider.refreshAccessToken) {
      throw new ProviderAuthError('No refresh token stored for this account', provider.reauthHint);
    }
    let tokens: OAuthTokens;
    try {
      tokens = await provider.refreshAccessToken.call(
        provider,
        ctx,
        decrypt(fresh.refreshTokenEnc, this.deps.masterKey),
      );
    } catch (err) {
      if (err instanceof ProviderAuthError) {
        await this.markNeedsReauth(account.id, err, provider);
      }
      throw err;
    }
    await this.deps.db
      .update(accounts)
      .set({
        accessTokenEnc: encrypt(tokens.accessToken, this.deps.masterKey),
        accessTokenExpiresAt: tokens.expiresAt,
        ...(tokens.refreshToken
          ? { refreshTokenEnc: encrypt(tokens.refreshToken, this.deps.masterKey) }
          : {}),
      })
      .where(eq(accounts.id, account.id));
    return tokens;
  }

  async markNeedsReauth(id: string, err: unknown, provider?: EmailProvider): Promise<void> {
    const hint =
      err instanceof ProviderAuthError ? (err.hint ?? provider?.reauthHint) : provider?.reauthHint;
    const message = `Sign-in expired or was revoked. Re-authenticate this account.${hint ? ` ${hint}` : ''} (${errorMessage(err)})`;
    await this.deps.db
      .update(accounts)
      .set({
        status: 'needs_reauth',
        statusMessage: message,
        accessTokenEnc: null,
        accessTokenExpiresAt: null,
      })
      .where(eq(accounts.id, id));
    this.deps.logger.warn({ accountId: id }, 'account needs re-authentication');
  }

  // ── Demo ─────────────────────────────────────────────────────────────────

  async seedDemo(
    personas: { email: string; displayName: string; color: string }[],
  ): Promise<AccountRow[]> {
    if (!this.deps.registry.has('demo')) throw new UserError('The demo provider is not registered');
    const count = (await this.list()).length;
    const rows: AccountRow[] = [];
    for (const [i, p] of personas.entries()) {
      const [row] = await this.deps.db
        .insert(accounts)
        .values({
          providerId: 'demo',
          email: p.email,
          displayName: p.displayName,
          color: p.color,
          position: count + i,
          isDemo: true,
          nextSyncAt: new Date(),
        })
        .onConflictDoNothing()
        .returning();
      if (row) rows.push(row);
    }
    return rows;
  }

  async removeDemo(): Promise<number> {
    const removed = await this.deps.db
      .delete(accounts)
      .where(eq(accounts.isDemo, true))
      .returning({ id: accounts.id });
    return removed.length;
  }
}
