import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser';
import type { ListResponse, MessageStructureObject } from 'imapflow';
import {
  htmlToPlainText,
  makeSnippet,
  type AttachmentMeta,
  type EmailAddress,
  type Folder,
  type NormalizedMessage,
} from '@emailbucket/core';

// ── Message ids ───────────────────────────────────────────────────────────

/**
 * A provider message id names one message in one folder: "uidValidity:uid:path".
 * The path goes last because it may itself contain ':'.
 */
export interface MessageRef {
  uidValidity: string;
  uid: number;
  path: string;
}

export function messageId(ref: MessageRef): string {
  return `${ref.uidValidity}:${ref.uid}:${ref.path}`;
}

export function parseMessageId(id: string): MessageRef {
  const m = /^(\d+):(\d+):(.+)$/s.exec(id);
  if (!m) throw new Error(`Not an IMAP message id: ${id}`);
  return { uidValidity: m[1] as string, uid: Number(m[2]), path: m[3] as string };
}

/** Groups ids by folder, keeping the original id for each UID. */
export function groupByFolder(ids: string[]): Map<string, { uid: number; id: string }[]> {
  const out = new Map<string, { uid: number; id: string }[]>();
  for (const id of ids) {
    const ref = parseMessageId(id);
    out.set(ref.path, [...(out.get(ref.path) ?? []), { uid: ref.uid, id }]);
  }
  return out;
}

// ── Folders ───────────────────────────────────────────────────────────────

const SPECIAL_USE: Record<string, Folder> = {
  '\\Sent': 'sent',
  '\\Archive': 'archive',
  '\\Trash': 'trash',
  '\\Junk': 'other',
};

/**
 * Picks the folders to sync: the inbox, and the sent, archive, trash and junk
 * folders by their special-use flag (or a well-known name). Drafts and "All Mail"
 * are left out: one is unfinished mail, the other repeats everything.
 */
export function pickFolders(list: ListResponse[]): { path: string; kind: Folder }[] {
  const chosen = new Map<Folder, string>();
  for (const box of list) {
    if (box.flags.has('\\Noselect') || box.flags.has('\\NonExistent')) continue;
    const kind =
      box.path.toUpperCase() === 'INBOX'
        ? 'inbox'
        : box.specialUse
          ? SPECIAL_USE[box.specialUse]
          : undefined;
    if (!kind || chosen.has(kind)) continue;
    // A flag set by the server beats one guessed from the name.
    chosen.set(kind, box.path);
  }
  for (const box of list) {
    if (!box.specialUse || box.specialUseSource === 'name') continue;
    const kind = SPECIAL_USE[box.specialUse];
    if (kind && kind !== 'other') chosen.set(kind, box.path);
  }
  const order: Folder[] = ['inbox', 'sent', 'archive', 'trash', 'other'];
  return order.flatMap((kind) => {
    const path = chosen.get(kind);
    return path ? [{ path, kind }] : [];
  });
}

/**
 * Where archiving moves mail on Gmail, which has no Archive folder: "All Mail".
 * Moving a message there only takes the Inbox label off, like Gmail's own Archive.
 */
export function allMailFolder(list: ListResponse[]): string | null {
  const box = list.find((b) => b.specialUse === '\\All' && !b.flags.has('\\Noselect'));
  return box?.path ?? null;
}

// ── Body structure ────────────────────────────────────────────────────────

function filenameOf(node: MessageStructureObject): string | undefined {
  return node.dispositionParameters?.filename ?? node.parameters?.name ?? undefined;
}

function partId(node: MessageStructureObject): string {
  // A message that isn't multipart has its body as part "1".
  return node.part ?? '1';
}

/** The size after decoding: base64 grows content by a third. */
function decodedSize(node: MessageStructureObject): number {
  const size = node.size ?? 0;
  return node.encoding?.toLowerCase() === 'base64' ? Math.floor((size * 3) / 4) : size;
}

export interface StructureInfo {
  text?: MessageStructureObject;
  html?: MessageStructureObject;
  attachments: AttachmentMeta[];
}

/** Finds the readable text parts and the attachments in a BODYSTRUCTURE tree. */
export function walkStructure(root: MessageStructureObject | undefined): StructureInfo {
  const info: StructureInfo = { attachments: [] };
  if (!root) return info;
  const visit = (node: MessageStructureObject) => {
    const type = node.type.toLowerCase();
    if (type.startsWith('multipart/')) {
      for (const child of node.childNodes ?? []) visit(child);
      return;
    }
    const disposition = node.disposition?.toLowerCase();
    const filename = filenameOf(node);
    const isAttachment =
      disposition === 'attachment' || (filename !== undefined && !type.startsWith('text/'));
    if (!isAttachment && type === 'text/plain' && !info.text) {
      info.text = node;
      return;
    }
    if (!isAttachment && type === 'text/html' && !info.html) {
      info.html = node;
      return;
    }
    if (type === 'message/rfc822' || isAttachment || node.id || filename) {
      // A forwarded message is one attachment: its own parts are not walked.
      const contentId = node.id?.replace(/^<|>$/g, '');
      info.attachments.push({
        id: partId(node),
        filename:
          filename ??
          (type === 'message/rfc822'
            ? `${node.envelope?.subject || 'message'}.eml`
            : `attachment-${partId(node)}`),
        mimeType: type,
        size: decodedSize(node),
        ...(disposition === 'inline' || (contentId && disposition !== 'attachment')
          ? { inline: true }
          : {}),
        ...(contentId ? { contentId } : {}),
      });
    }
  };
  visit(root);
  return info;
}

// ── Messages ──────────────────────────────────────────────────────────────

function addresses(value: AddressObject | AddressObject[] | undefined): EmailAddress[] {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  const out: EmailAddress[] = [];
  const add = (entries: AddressObject['value']) => {
    for (const a of entries) {
      if (a.group) add(a.group);
      else if (a.address)
        out.push(a.name ? { name: a.name, address: a.address } : { address: a.address });
    }
  };
  for (const item of list) add(item.value);
  return out;
}

function ids(value: string | string[] | undefined): string[] {
  const list = Array.isArray(value) ? value : value ? value.split(/\s+/) : [];
  return list.map((v) => v.trim()).filter((v) => /^<[^<>\s]+>$/.test(v));
}

/**
 * IMAP has no threads, so a thread is named after the first message in the
 * References chain (or the message replied to, or the message itself).
 */
export function threadIdOf(
  mail: Pick<ParsedMail, 'references' | 'inReplyTo' | 'messageId'>,
): string | null {
  const root = ids(mail.references)[0] ?? ids(mail.inReplyTo)[0] ?? ids(mail.messageId)[0];
  return root ? root.slice(1, -1).toLowerCase() : null;
}

export interface FetchedMessage {
  ref: MessageRef;
  folder: Folder;
  flags: Set<string>;
  internalDate?: Date | string | undefined;
  structure?: MessageStructureObject | undefined;
  /** The full message, or only its header block for large messages. */
  raw: Buffer;
  /** For large messages: the decoded text and html parts, fetched separately. */
  text?: string | undefined;
  html?: string | undefined;
}

const MAX_BODY = 2_000_000;

export async function normalizeMessage(m: FetchedMessage): Promise<NormalizedMessage> {
  const mail = await simpleParser(m.raw, {
    skipImageLinks: true,
    skipTextLinks: true,
    skipTextToHtml: true,
    // Attachment contents aren't kept: they're downloaded when opened.
    keepCidLinks: true,
  });
  const html = (m.html ?? (mail.html || undefined))?.slice(0, MAX_BODY) ?? null;
  const text =
    (m.text ?? mail.text ?? (html ? htmlToPlainText(html) : undefined))?.slice(0, MAX_BODY) ?? null;
  const { attachments } = walkStructure(m.structure);
  const from = addresses(mail.from)[0] ?? null;
  const received = m.internalDate ? new Date(m.internalDate) : (mail.date ?? new Date());
  return {
    providerMessageId: messageId(m.ref),
    threadId: threadIdOf(mail),
    internetMessageId: mail.messageId ?? null,
    from,
    to: addresses(mail.to),
    cc: addresses(mail.cc),
    bcc: addresses(mail.bcc),
    subject: mail.subject ?? '',
    snippet: makeSnippet(text ?? ''),
    bodyText: text,
    bodyHtml: html,
    receivedAt: Number.isNaN(received.getTime()) ? new Date() : received,
    isRead: m.flags.has('\\Seen'),
    folder: m.folder,
    labels: [...m.flags].filter((f) => !f.startsWith('\\') && !f.startsWith('$')),
    hasAttachments: attachments.some((a) => !a.inline),
    attachments,
  };
}

/** Decodes one body part fetched raw, using the encoding and charset from BODYSTRUCTURE. */
export async function decodePart(node: MessageStructureObject, raw: Buffer): Promise<string> {
  const charset = node.parameters?.charset ?? 'utf-8';
  const head = [
    `Content-Type: ${node.type}; charset="${charset.replace(/["\r\n]/g, '')}"`,
    `Content-Transfer-Encoding: ${(node.encoding ?? '7bit').replace(/[\r\n]/g, '')}`,
    '',
    '',
  ].join('\r\n');
  const parsed = await simpleParser(Buffer.concat([Buffer.from(head), raw]), {
    skipImageLinks: true,
    skipTextLinks: true,
    skipTextToHtml: true,
    keepCidLinks: true,
  });
  return node.type.toLowerCase() === 'text/html' ? parsed.html || '' : (parsed.text ?? '');
}
