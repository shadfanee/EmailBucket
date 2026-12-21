import type { NormalizedMessage, OutgoingDraft, SentResult } from './types.js';

export type AuthType = 'oauth2' | 'password' | 'app-password' | 'none';

/**
 * A field the Settings UI collects for a provider. The setup form is generated
 * from this list, so a new provider gets a form without any UI changes.
 */
export interface CredentialField {
  key: string;
  label: string;
  type: 'text' | 'secret' | 'url' | 'select' | 'email' | 'number';
  required: boolean;
  /** Secret values are encrypted at rest and never sent back to the browser. */
  secret: boolean;
  placeholder?: string;
  help?: string;
  defaultValue?: string;
  options?: { value: string; label: string }[];
  /** Fields in the 'server' group are shown under a "Server settings" disclosure. */
  group?: 'server';
}

export interface Logger {
  debug(obj: object | string, msg?: string): void;
  info(obj: object | string, msg?: string): void;
  warn(obj: object | string, msg?: string): void;
  error(obj: object | string, msg?: string): void;
}

/** Static, per-provider context: the credentials entered in Settings. */
export interface ProviderContext {
  credentials: Record<string, string>;
  /** The redirect URI the user registered with the provider. */
  redirectUri: string;
  fetch: typeof fetch;
  logger: Logger;
}

export interface OAuthTokens {
  accessToken: string;
  /** Some providers rotate refresh tokens; return the new one when given. */
  refreshToken?: string;
  expiresAt: Date;
}

export interface AccountProfile {
  email: string;
  displayName?: string;
}

/** An authenticated session for one account. Token refresh is handled by the caller. */
export interface ProviderSession {
  ctx: ProviderContext;
  accountEmail: string;
  /** Returns a valid access token. Pass `true` after a 401 to force a refresh. */
  getAccessToken(forceRefresh?: boolean): Promise<string>;
  /**
   * This account's own sign-in settings, for providers that sign in with a password
   * (`accountFields`). Decrypted only for the session; empty for OAuth providers.
   */
  accountCredentials?: Record<string, string>;
}

/**
 * Old provider id -> new provider id, for providers whose ids change when a
 * message moves (IMAP UIDs are per folder). The local copy keeps up without a resync.
 */
export type MovedMessages = Map<string, string>;

export interface DeletedRef {
  providerMessageId: string;
  /** If set, only delete the local copy when it is still in this folder (handles moves). */
  folder?: NormalizedMessage['folder'];
}

/** One page of sync results. The cursor is opaque to the core. */
export interface SyncPage {
  messages: NormalizedMessage[];
  deleted: DeletedRef[];
  /** Read/unread changes made elsewhere, for providers that can report them without the full message. */
  readChanges?: { providerMessageId: string; isRead: boolean }[];
  /** Persisted after every page so an interrupted sync resumes where it left off. */
  cursor: string;
  /** False when more pages remain; the engine calls again with `cursor`. */
  done: boolean;
}

export interface InitialSyncOptions {
  since: Date;
  /** Present when resuming an initial sync that returned `done: false`. */
  resumeCursor?: string;
}

export interface AttachmentData {
  filename: string;
  mimeType: string;
  data: Uint8Array;
}

/**
 * The single contract every email provider implements. Providers are
 * self-contained packages registered in the provider registry; the API, UI and
 * MCP server only ever talk to this interface.
 */
export interface EmailProvider {
  readonly id: string;
  readonly displayName: string;
  /** An SVG string (24x24 viewBox), rendered as a small monochrome icon. */
  readonly icon: string;
  readonly authType: AuthType;
  readonly credentialFields: CredentialField[];
  /** Short help text shown above the setup form. */
  readonly description?: string;
  /** Link to the provider's developer console. */
  readonly setupUrl?: string;
  /** Hidden providers (e.g. demo) don't appear in "Add account". */
  readonly hidden?: boolean;
  /** Hint shown to the user when re-authentication is required. */
  readonly reauthHint?: string;

  // OAuth providers (authType 'oauth2') implement these three.
  getAuthUrl?(
    ctx: ProviderContext,
    params: { state: string; codeChallenge: string; loginHint?: string },
  ): string;
  handleCallback?(
    ctx: ProviderContext,
    params: { code: string; codeVerifier: string },
  ): Promise<{ tokens: OAuthTokens; profile: AccountProfile }>;
  refreshAccessToken?(ctx: ProviderContext, refreshToken: string): Promise<OAuthTokens>;

  /**
   * Password providers (authType 'password' or 'app-password') describe the form for
   * one account here, e.g. address, password and server settings.
   */
  readonly accountFields?: CredentialField[];
  /**
   * Checks that the values sign in (and can send), and returns the profile plus the
   * settings to store for the account, encrypted. Throws ProviderAuthError for a
   * wrong password and ProviderError for anything else the user should see.
   */
  connectAccount?(
    ctx: ProviderContext,
    values: Record<string, string>,
  ): Promise<{ profile: AccountProfile; credentials: Record<string, string> }>;

  initialSync(session: ProviderSession, options: InitialSyncOptions): Promise<SyncPage>;
  incrementalSync(session: ProviderSession, cursor: string): Promise<SyncPage>;

  getMessage(session: ProviderSession, providerMessageId: string): Promise<NormalizedMessage>;
  sendMessage(session: ProviderSession, draft: OutgoingDraft): Promise<SentResult>;

  markRead(session: ProviderSession, providerMessageIds: string[], read: boolean): Promise<void>;
  // Providers whose ids don't change on a move return nothing.
  // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
  archive(session: ProviderSession, providerMessageIds: string[]): Promise<void | MovedMessages>;
  // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
  trash(session: ProviderSession, providerMessageIds: string[]): Promise<void | MovedMessages>;

  getAttachment?(
    session: ProviderSession,
    providerMessageId: string,
    attachmentId: string,
  ): Promise<AttachmentData>;
}
