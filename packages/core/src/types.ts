/** Normalized folders. Every provider maps its own folders/labels onto these. */
export const FOLDERS = ['inbox', 'sent', 'archive', 'trash', 'other'] as const;
export type Folder = (typeof FOLDERS)[number];

export interface EmailAddress {
  name?: string;
  address: string;
}

export interface AttachmentMeta {
  /** Provider-specific attachment id, used to download on demand. */
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  inline?: boolean;
  contentId?: string;
}

/**
 * A message as returned by a provider, before it is stored locally.
 * Provider ids are always kept so actions can be routed back to the right account.
 */
export interface NormalizedMessage {
  providerMessageId: string;
  threadId: string | null;
  /** RFC 5322 Message-ID header, used to build proper replies. */
  internetMessageId: string | null;
  from: EmailAddress | null;
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  subject: string;
  snippet: string;
  bodyText: string | null;
  bodyHtml: string | null;
  receivedAt: Date;
  isRead: boolean;
  folder: Folder;
  labels: string[];
  hasAttachments: boolean;
  attachments: AttachmentMeta[];
}

/** A message as stored in the local database. */
export interface Message extends NormalizedMessage {
  id: string;
  accountId: string;
}

export interface OutgoingDraft {
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  subject: string;
  body: string;
  bodyFormat: 'text' | 'html';
  /** The account's own address, used for the From header where a provider needs it. */
  fromAddress: string;
  fromName?: string;
  /** Set when sending a reply; the provider threads it properly. */
  replyTo?: {
    providerMessageId: string;
    threadId: string | null;
    internetMessageId: string | null;
    references?: string | null;
  };
}

export interface SentResult {
  /** Provider id of the sent message, when the provider returns one. */
  providerMessageId: string | null;
  threadId: string | null;
}

export type AccountStatus = 'syncing' | 'idle' | 'needs_reauth' | 'error';

export type MessageAction = 'read' | 'unread' | 'archive' | 'trash';
