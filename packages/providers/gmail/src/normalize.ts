import {
  decodeEncodedWords,
  htmlToPlainText,
  makeSnippet,
  parseAddress,
  parseAddressList,
  type AttachmentMeta,
  type Folder,
  type NormalizedMessage,
} from '@emailbucket/core';
import type { GmailMessage, GmailPart } from './api-types.js';

/** System labels that are not shown as user labels. */
const HIDDEN_LABELS = new Set([
  'INBOX',
  'UNREAD',
  'SENT',
  'TRASH',
  'SPAM',
  'DRAFT',
  'CHAT',
  'IMPORTANT',
]);

/** Messages with these labels are not synced (spam, drafts, chats). */
export const EXCLUDED_LABELS = ['SPAM', 'DRAFT', 'CHAT'];

export function folderFromLabels(labels: string[]): Folder {
  if (labels.includes('TRASH')) return 'trash';
  if (labels.includes('INBOX')) return 'inbox';
  if (labels.includes('SENT')) return 'sent';
  return 'archive';
}

export function decodeBase64Url(data: string): Buffer {
  return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function header(part: GmailPart | undefined, name: string): string | undefined {
  const lower = name.toLowerCase();
  return part?.headers?.find((h) => h.name.toLowerCase() === lower)?.value;
}

function charsetOf(part: GmailPart): string {
  const ct = header(part, 'Content-Type') ?? '';
  return /charset="?([^";\s]+)"?/i.exec(ct)?.[1]?.toLowerCase() ?? 'utf-8';
}

function decodePart(part: GmailPart): string {
  const data = part.body?.data;
  if (!data) return '';
  const bytes = decodeBase64Url(data);
  try {
    return new TextDecoder(charsetOf(part)).decode(bytes);
  } catch {
    return bytes.toString('utf8');
  }
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Gmail snippets are HTML-escaped. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, code: string) => {
    if (code.startsWith('#x') || code.startsWith('#X'))
      return String.fromCodePoint(parseInt(code.slice(2), 16));
    if (code.startsWith('#')) return String.fromCodePoint(parseInt(code.slice(1), 10));
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}

interface Walked {
  text: string | null;
  html: string | null;
  attachments: AttachmentMeta[];
}

/** Walks the MIME tree, taking the first text/plain and text/html bodies and collecting attachments. */
export function walkParts(root: GmailPart | undefined): Walked {
  const out: Walked = { text: null, html: null, attachments: [] };
  const visit = (part: GmailPart) => {
    const mime = (part.mimeType ?? '').toLowerCase();
    const disposition = (header(part, 'Content-Disposition') ?? '').toLowerCase();
    const isAttachment = Boolean(part.filename) || disposition.startsWith('attachment');
    if (isAttachment && (part.body?.attachmentId || part.body?.data)) {
      const contentId = header(part, 'Content-ID')?.replace(/[<>]/g, '');
      out.attachments.push({
        // Gmail attachment ids are not stable across fetches, so we store the part id.
        id: part.partId ?? '',
        filename: decodeEncodedWords(part.filename || 'attachment'),
        mimeType: mime || 'application/octet-stream',
        size: part.body?.size ?? 0,
        ...(disposition.startsWith('inline') ? { inline: true } : {}),
        ...(contentId ? { contentId } : {}),
      });
      return;
    }
    if (part.parts?.length) {
      part.parts.forEach(visit);
      return;
    }
    if (mime === 'text/plain' && out.text === null) out.text = decodePart(part);
    else if (mime === 'text/html' && out.html === null) out.html = decodePart(part);
  };
  if (root) visit(root);
  return out;
}

export function normalizeGmailMessage(
  msg: GmailMessage,
  labelNames: Map<string, string> = new Map(),
): NormalizedMessage {
  const labels = msg.labelIds ?? [];
  const payload = msg.payload;
  const { text, html, attachments } = walkParts(payload);
  const fromHeader = header(payload, 'From');
  const subject = decodeEncodedWords(header(payload, 'Subject') ?? '');
  const bodyText = text ?? (html ? htmlToPlainText(html) : null);
  const snippetSource = msg.snippet ? decodeEntities(msg.snippet) : (bodyText ?? '');
  const internal = Number(msg.internalDate);
  const dateHeader = header(payload, 'Date');
  const receivedAt =
    Number.isFinite(internal) && internal > 0
      ? new Date(internal)
      : new Date(dateHeader ?? Date.now());

  const userLabels = labels
    .filter((l) => !HIDDEN_LABELS.has(l) && !l.startsWith('CATEGORY_'))
    .map((l) => (l === 'STARRED' ? 'Starred' : (labelNames.get(l) ?? l)));

  return {
    providerMessageId: msg.id,
    threadId: msg.threadId ?? null,
    internetMessageId: header(payload, 'Message-ID') ?? header(payload, 'Message-Id') ?? null,
    from: fromHeader ? (parseAddress(decodeEncodedWords(fromHeader)) ?? null) : null,
    to: parseAddressList(decodeEncodedWords(header(payload, 'To') ?? '')),
    cc: parseAddressList(decodeEncodedWords(header(payload, 'Cc') ?? '')),
    bcc: parseAddressList(decodeEncodedWords(header(payload, 'Bcc') ?? '')),
    subject,
    snippet: makeSnippet(snippetSource),
    bodyText,
    bodyHtml: html,
    receivedAt,
    isRead: !labels.includes('UNREAD'),
    folder: folderFromLabels(labels),
    labels: userLabels,
    hasAttachments: attachments.some((a) => !a.inline),
    attachments,
  };
}

/** Finds a MIME part by its part id. */
export function findPart(root: GmailPart | undefined, partId: string): GmailPart | undefined {
  if (!root) return undefined;
  if (root.partId === partId) return root;
  for (const child of root.parts ?? []) {
    const found = findPart(child, partId);
    if (found) return found;
  }
  return undefined;
}
