/**
 * JSON shapes exchanged between the API server and the web UI.
 * Browser-safe: no Node imports here or in the files it imports.
 */
import type {
  AccountStatus,
  AttachmentMeta,
  EmailAddress,
  Folder,
  MessageAction,
} from './types.js';
import type { AuthType, CredentialField, SetupStep } from './provider.js';

export type {
  AccountStatus,
  AttachmentMeta,
  EmailAddress,
  Folder,
  MessageAction,
  AuthType,
  CredentialField,
};
export { FOLDERS } from './types.js';

export interface AccountDto {
  id: string;
  providerId: string;
  providerName: string;
  email: string;
  displayName: string;
  color: string;
  syncPaused: boolean;
  status: AccountStatus;
  statusMessage: string | null;
  lastSyncedAt: string | null;
  initialSyncDone: boolean;
  isDemo: boolean;
  /**
   * For accounts that sign in with a password: the stored non-secret settings
   * (server names, ports, user name), so the form can be shown filled in. Never the password.
   */
  settings: Record<string, string> | null;
}

export interface MessageSummaryDto {
  id: string;
  accountId: string;
  threadId: string | null;
  from: EmailAddress | null;
  to: EmailAddress[];
  subject: string;
  snippet: string;
  receivedAt: string;
  isRead: boolean;
  folder: Folder;
  labels: string[];
  hasAttachments: boolean;
}

export interface MessageDetailDto extends MessageSummaryDto {
  cc: EmailAddress[];
  bcc: EmailAddress[];
  bodyText: string | null;
  bodyHtml: string | null;
  attachments: AttachmentMeta[];
  internetMessageId: string | null;
}

export interface MessageListDto {
  items: MessageSummaryDto[];
  nextCursor: string | null;
}

export interface FolderCount {
  unread: number;
  total: number;
}

export type FolderCounts = Record<Folder, FolderCount>;

export interface CountsDto {
  all: FolderCounts;
  accounts: Record<string, FolderCounts>;
}

export interface ProviderDto {
  id: string;
  displayName: string;
  icon: string;
  authType: AuthType;
  description: string | null;
  setupUrl: string | null;
  hidden: boolean;
  credentialFields: CredentialField[];
  /** The per-account sign-in form, for providers that sign in with a password. */
  accountFields: CredentialField[];
  /** The one-time setup guide, with the redirect URI filled in. */
  setupSteps: SetupStep[];
  signInNote: string | null;
  configured: boolean;
  /** Current non-secret values. Secret values are never returned. */
  values: Record<string, string>;
  /** Keys of secret fields that have a stored value. */
  secretsSet: string[];
  redirectUri: string;
}

/** What "Add account" found out about an email address. */
export interface DiscoveryDto {
  email: string;
  domain: string;
  /** False when the domain has no mail servers (likely a typo); null when DNS couldn't tell. */
  receivesMail: boolean | null;
  /** A provider with its own sign-in that hosts this address, e.g. Google Workspace. */
  match: {
    providerId: string;
    /** 'domain' for e.g. gmail.com, 'mx' for a custom domain hosted there. */
    via: 'domain' | 'mx';
    /** True when signing in with an (app) password over IMAP also works. */
    passwordFallback: boolean;
  } | null;
  /** How to sign in with a password instead, when that can work. */
  password: {
    providerId: string;
    values: Record<string, string>;
    source: 'autoconfig' | 'directory' | 'dns' | 'probe' | 'guess';
    summary: string;
    oauthOnly: boolean;
    passwordHelp: { text: string; links: { label: string; url: string }[] } | null;
  } | null;
}

export interface SettingsDto {
  pollIntervalSec: number;
  initialSyncDays: number;
  timezone: string | null;
  effectiveTimezone: string;
  mcpSendEnabled: boolean;
  setupCompleted: boolean;
}

export interface SetupDto {
  firstRun: boolean;
  masterKeySource: string;
  masterKeyCreated: boolean;
}

export interface McpTokenDto {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface McpInfoDto {
  httpUrl: string;
  sendEnabled: boolean;
  repoRoot: string | null;
  runningInDocker: boolean;
}

export interface AuditEntryDto {
  id: string;
  createdAt: string;
  accountEmail: string;
  recipients: { to: string[]; cc: string[]; bcc: string[] };
  subject: string;
  source: 'mcp' | 'ui';
  status: 'sent' | 'failed';
  error: string | null;
}

export interface SendRequestDto {
  fromAccountId: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  bodyFormat?: 'text' | 'html';
  replyToMessageId?: string;
}

export interface SendResultDto {
  auditId: string;
  providerMessageId: string | null;
  account: { id: string; email: string };
}

export interface ActionRequestDto {
  ids: string[];
  action: MessageAction;
}

export interface ApiErrorDto {
  error: string;
  code?: string;
}

// ── Sign-in ─────────────────────────────────────────────────────────────

/**
 * Where the browser is in signing in:
 * - `setup`: no password yet; needs the setup code from the server log.
 * - `login`: signed out.
 * - `second-factor`: password checked; needs an authenticator or recovery code.
 * - `enroll-totp`: password checked, but no authenticator app is set up yet.
 * - `signed-in`
 */
export type AuthStage = 'setup' | 'login' | 'second-factor' | 'enroll-totp' | 'signed-in';

export interface AuthStatusDto {
  stage: AuthStage;
  /** True if a passkey can be used to sign in. */
  passkeys: boolean;
  /** Set while sign-in is locked after failed attempts. */
  lockedUntil: string | null;
}

export interface TotpEnrollmentDto {
  secret: string;
  uri: string;
  /** The `uri` as an SVG QR code. */
  qrSvg: string;
}

export interface RecoveryCodesDto {
  codes: string[];
}

export interface SecurityDto {
  totpEnabled: boolean;
  recoveryCodesLeft: number;
  passkeys: PasskeyDto[];
  sessions: SessionDto[];
}

export interface PasskeyDto {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface SessionDto {
  id: string;
  current: boolean;
  method: string;
  userAgent: string | null;
  ip: string | null;
  createdAt: string;
  lastSeenAt: string;
}
