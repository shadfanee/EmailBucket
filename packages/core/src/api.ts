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
import type { AuthType, CredentialField } from './provider.js';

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
  configured: boolean;
  /** Current non-secret values. Secret values are never returned. */
  values: Record<string, string>;
  /** Keys of secret fields that have a stored value. */
  secretsSet: string[];
  redirectUri: string;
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
