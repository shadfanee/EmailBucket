import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { AttachmentMeta, EmailAddress } from '@emailbucket/core';

const tsvector = customType<{ data: string }>({
  dataType: () => 'tsvector',
});

export const folderEnum = pgEnum('folder', ['inbox', 'sent', 'archive', 'trash', 'other']);
export const accountStatusEnum = pgEnum('account_status', [
  'syncing',
  'idle',
  'needs_reauth',
  'error',
]);

/** Key/value app settings (sync interval, timezone, MCP toggle, …). */
export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** OAuth app credentials per provider. Secret fields are encrypted (AES-256-GCM). */
export const providerConfigs = pgTable('provider_configs', {
  providerId: text('provider_id').primaryKey(),
  /** Non-secret fields (client id, tenant, …). */
  config: jsonb('config').$type<Record<string, string>>().notNull().default({}),
  /** Encrypted JSON object of secret fields. */
  secretsEnc: text('secrets_enc'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const accounts = pgTable(
  'accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    providerId: text('provider_id').notNull(),
    email: text('email').notNull(),
    displayName: text('display_name').notNull(),
    color: text('color').notNull(),
    position: integer('position').notNull().default(0),
    syncPaused: boolean('sync_paused').notNull().default(false),
    status: accountStatusEnum('status').notNull().default('idle'),
    statusMessage: text('status_message'),
    refreshTokenEnc: text('refresh_token_enc'),
    /** Encrypted JSON: server settings and password, for accounts that sign in with a password. */
    credentialsEnc: text('credentials_enc'),
    accessTokenEnc: text('access_token_enc'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    syncCursor: text('sync_cursor'),
    initialSyncDone: boolean('initial_sync_done').notNull().default(false),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    nextSyncAt: timestamp('next_sync_at', { withTimezone: true }),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('accounts_provider_email_idx').on(t.providerId, t.email)],
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    providerMessageId: text('provider_message_id').notNull(),
    threadId: text('thread_id'),
    internetMessageId: text('internet_message_id'),
    fromName: text('from_name'),
    fromAddress: text('from_address'),
    to: jsonb('to').$type<EmailAddress[]>().notNull().default([]),
    cc: jsonb('cc').$type<EmailAddress[]>().notNull().default([]),
    bcc: jsonb('bcc').$type<EmailAddress[]>().notNull().default([]),
    subject: text('subject').notNull().default(''),
    snippet: text('snippet').notNull().default(''),
    bodyText: text('body_text'),
    bodyHtml: text('body_html'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    isRead: boolean('is_read').notNull().default(false),
    folder: folderEnum('folder').notNull().default('inbox'),
    labels: text('labels')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    hasAttachments: boolean('has_attachments').notNull().default(false),
    attachments: jsonb('attachments').$type<AttachmentMeta[]>().notNull().default([]),
    search: tsvector('search').generatedAlwaysAs(
      sql`setweight(to_tsvector('simple'::regconfig, coalesce(subject, '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce(from_name, '') || ' ' || coalesce(from_address, '')), 'B') || setweight(to_tsvector('simple'::regconfig, left(coalesce(body_text, ''), 200000)), 'C')`,
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('messages_account_provider_idx').on(t.accountId, t.providerMessageId),
    index('messages_received_idx').on(t.receivedAt.desc(), t.id.desc()),
    index('messages_folder_received_idx').on(t.folder, t.receivedAt.desc()),
    index('messages_account_folder_received_idx').on(t.accountId, t.folder, t.receivedAt.desc()),
    index('messages_search_idx').using('gin', t.search),
  ],
);

/** Pending OAuth flows (state → PKCE verifier). Short-lived. */
export const oauthStates = pgTable('oauth_states', {
  state: text('state').primaryKey(),
  providerId: text('provider_id').notNull(),
  /** Set when re-authenticating an existing account. */
  accountId: uuid('account_id'),
  codeVerifier: text('code_verifier').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Bearer tokens for the HTTP MCP endpoint. Only a SHA-256 hash is stored. */
export const mcpTokens = pgTable('mcp_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  prefix: text('prefix').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
});

/** Every outgoing message, whether sent from the UI or via MCP. */
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    accountId: uuid('account_id'),
    accountEmail: text('account_email').notNull(),
    recipients: jsonb('recipients')
      .$type<{ to: string[]; cc: string[]; bcc: string[] }>()
      .notNull(),
    subject: text('subject').notNull(),
    source: text('source').$type<'mcp' | 'ui'>().notNull(),
    status: text('status').$type<'sent' | 'failed'>().notNull(),
    providerMessageId: text('provider_message_id'),
    error: text('error'),
  },
  (t) => [index('audit_log_created_idx').on(t.createdAt.desc())],
);

// ── Sign-in (one owner) ──────────────────────────────────────────────────

/** The owner's credentials. A single row with id 'owner'. */
export const authOwner = pgTable('auth_owner', {
  id: text('id').primaryKey(),
  passwordHash: text('password_hash').notNull(),
  /** TOTP secret, encrypted with the master key. Null until set up. */
  totpSecretEnc: text('totp_secret_enc'),
  totpEnabled: boolean('totp_enabled').notNull().default(false),
  /** The last TOTP step accepted, so a code can't be used twice. */
  totpLastCounter: integer('totp_last_counter'),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Browser sessions. Only a SHA-256 of the cookie value is stored. */
export const authSessions = pgTable(
  'auth_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tokenHash: text('token_hash').notNull().unique(),
    /** False until the second factor (or a passkey) has been checked. */
    verified: boolean('verified').notNull().default(false),
    /** How the session was signed in: password+totp, password+recovery, passkey, setup. */
    method: text('method').notNull(),
    userAgent: text('user_agent'),
    ip: text('ip'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('auth_sessions_expires_idx').on(t.expiresAt)],
);

/** One-time recovery codes. Only a SHA-256 is stored. */
export const authRecoveryCodes = pgTable('auth_recovery_codes', {
  id: uuid('id').primaryKey().defaultRandom(),
  codeHash: text('code_hash').notNull().unique(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** WebAuthn credentials (passkeys). */
export const authPasskeys = pgTable('auth_passkeys', {
  /** The credential ID, base64url. */
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** COSE public key, base64url. */
  publicKey: text('public_key').notNull(),
  counter: integer('counter').notNull().default(0),
  transports: text('transports')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
});

/** Pending WebAuthn challenges. Short-lived and single use. */
export const authChallenges = pgTable('auth_challenges', {
  challenge: text('challenge').primaryKey(),
  kind: text('kind').$type<'register' | 'login'>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type AccountRow = typeof accounts.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
export type ProviderConfigRow = typeof providerConfigs.$inferSelect;
export type McpTokenRow = typeof mcpTokens.$inferSelect;
export type AuditLogRow = typeof auditLog.$inferSelect;
export type AuthOwnerRow = typeof authOwner.$inferSelect;
export type AuthSessionRow = typeof authSessions.$inferSelect;
export type AuthPasskeyRow = typeof authPasskeys.$inferSelect;
