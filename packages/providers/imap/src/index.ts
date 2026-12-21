import { randomBytes } from 'node:crypto';
import type { ImapFlow, MailboxObject } from 'imapflow';
import {
  buildMimeMessage,
  CursorExpiredError,
  isValidEmail,
  ProviderError,
  type AttachmentData,
  type CredentialField,
  type DeletedRef,
  type EmailProvider,
  type Folder,
  type MovedMessages,
  type NormalizedMessage,
  type OutgoingDraft,
  type ProviderSession,
  type SyncPage,
} from '@emailbucket/core';
import {
  explain,
  newImapClient,
  readSettings,
  serverSavesSent,
  smtpTransport,
  storeSettings,
  withImap,
  type ServerSettings,
} from './connection.js';
import {
  allMailFolder,
  decodePart,
  groupByFolder,
  messageId,
  normalizeMessage,
  pickFolders,
  walkStructure,
} from './normalize.js';
import { chunk, formatUidSet, parseUidSet } from './uids.js';

import { discoverServers } from './discover.js';

export { readSettings, storeSettings, testOptions } from './connection.js';
export { baseDomain, discoverServers, parseAutoconfig, type DiscoverDeps } from './discover.js';
export * from './normalize.js';
export * from './uids.js';

/** Messages fetched per sync page. */
const PAGE = 50;
/** Messages up to this size are fetched whole; larger ones only their text parts. */
const SMALL_MESSAGE = 1_000_000;
const MAX_TEXT_PART = 1_000_000;
const MAX_ATTACHMENT = 50 * 1024 * 1024;

// ── Sync cursor ───────────────────────────────────────────────────────────

interface FolderState {
  path: string;
  kind: Folder;
  /** UIDVALIDITY when the folder was last read ('' before the first read). */
  v: string;
  /** Every UID below this was seen by the first sync or since. */
  n: number;
  /** HIGHESTMODSEQ when the server has CONDSTORE. */
  m?: string;
  /** UIDs that are stored locally, and the unread ones among them. */
  known: string;
  unseen: string;
  /** Present while the first sync of this folder is running: UIDs below `below` are left. */
  pending?: { below?: number };
}

interface Cursor {
  v: 1;
  /** Mail received before this is not synced. */
  since: string;
  folders: FolderState[];
}

function parseCursor(text: string): Cursor {
  let cursor: Cursor;
  try {
    cursor = JSON.parse(text) as Cursor;
  } catch {
    throw new CursorExpiredError('Unreadable IMAP sync cursor');
  }
  if (cursor?.v !== 1 || !Array.isArray(cursor.folders))
    throw new CursorExpiredError('Old IMAP sync cursor');
  return cursor;
}

function settingsOf(session: ProviderSession): ServerSettings {
  return readSettings(session.accountCredentials ?? {});
}

/** HIGHESTMODSEQ, only when CONDSTORE is really on (some servers report it regardless). */
function modseqOf(client: ImapFlow, mailbox: MailboxObject): string | undefined {
  return client.enabled.has('CONDSTORE') && mailbox.highestModseq !== undefined
    ? String(mailbox.highestModseq)
    : undefined;
}

// ── Fetching ──────────────────────────────────────────────────────────────

async function fetchMessages(
  client: ImapFlow,
  folder: { kind: Folder },
  mailbox: MailboxObject,
  uids: number[],
): Promise<NormalizedMessage[]> {
  if (!uids.length) return [];
  const v = String(mailbox.uidValidity);
  const ref = (uid: number) => ({ uidValidity: v, uid, path: mailbox.path });
  const meta = await client.fetchAll(
    formatUidSet(uids),
    { uid: true, size: true, flags: true },
    { uid: true },
  );
  const live = meta.filter((m) => !m.flags?.has('\\Deleted'));
  const small = live.filter((m) => (m.size ?? 0) <= SMALL_MESSAGE).map((m) => m.uid);
  const large = live.filter((m) => (m.size ?? 0) > SMALL_MESSAGE).map((m) => m.uid);
  const out: NormalizedMessage[] = [];

  for (const group of chunk(small, 25)) {
    const rows = await client.fetchAll(
      formatUidSet(group),
      { uid: true, flags: true, internalDate: true, bodyStructure: true, source: true },
      { uid: true },
    );
    for (const row of rows) {
      if (!row.source) continue;
      out.push(
        await normalizeMessage({
          ref: ref(row.uid),
          folder: folder.kind,
          flags: row.flags ?? new Set(),
          internalDate: row.internalDate,
          structure: row.bodyStructure,
          raw: row.source,
        }),
      );
    }
  }

  // Large messages: headers and the text parts only. Attachments are downloaded when opened.
  for (const uid of large) {
    const head = await client.fetchOne(
      String(uid),
      { uid: true, flags: true, internalDate: true, bodyStructure: true, headers: true },
      { uid: true },
    );
    if (!head || !head.headers) continue;
    const parts = walkStructure(head.bodyStructure);
    const decoded: { text?: string; html?: string } = {};
    const wanted = [parts.text, parts.html].filter((p) => p !== undefined);
    if (wanted.length) {
      const body = await client.fetchOne(
        String(uid),
        {
          uid: true,
          bodyParts: wanted.map((p) => ({ key: p.part ?? '1', maxLength: MAX_TEXT_PART })),
        },
        { uid: true },
      );
      for (const p of wanted) {
        const raw = body ? body.bodyParts?.get(p.part ?? '1') : undefined;
        if (!raw) continue;
        const value = await decodePart(p, raw);
        if (p === parts.html) decoded.html = value;
        else decoded.text = value;
      }
    }
    out.push(
      await normalizeMessage({
        ref: ref(uid),
        folder: folder.kind,
        flags: head.flags ?? new Set(),
        internalDate: head.internalDate,
        structure: head.bodyStructure,
        raw: head.headers,
        text: decoded.text,
        html: decoded.html,
      }),
    );
  }
  return out;
}

function remember(state: FolderState, messages: NormalizedMessage[], uids: number[]) {
  const known = new Set(parseUidSet(state.known));
  const unseen = new Set(parseUidSet(state.unseen));
  for (const uid of uids) known.add(uid);
  for (const m of messages) {
    const uid = Number(m.providerMessageId.split(':')[1]);
    if (m.isRead) unseen.delete(uid);
    else unseen.add(uid);
  }
  state.known = formatUidSet(known);
  state.unseen = formatUidSet(unseen);
}

/** Forgets everything stored for a folder whose UIDs were reset, and starts it again. */
function restart(state: FolderState, mailbox: MailboxObject | null, deleted: DeletedRef[]) {
  for (const uid of parseUidSet(state.known))
    deleted.push({ providerMessageId: messageId({ uidValidity: state.v, uid, path: state.path }) });
  state.known = '';
  state.unseen = '';
  state.v = mailbox ? String(mailbox.uidValidity) : '';
  state.n = mailbox?.uidNext ?? 1;
  delete state.m;
  state.pending = {};
}

/** One page of a folder's first sync: the newest messages not fetched yet. */
async function firstSyncPage(
  client: ImapFlow,
  cursor: Cursor,
  state: FolderState,
  deleted: DeletedRef[],
): Promise<NormalizedMessage[]> {
  const lock = await client.getMailboxLock(state.path);
  try {
    const mailbox = client.mailbox as MailboxObject;
    if (!state.v || state.v !== String(mailbox.uidValidity)) {
      if (state.v) restart(state, mailbox, deleted);
      state.v = String(mailbox.uidValidity);
      state.n = mailbox.uidNext;
      const modseq = modseqOf(client, mailbox);
      if (modseq !== undefined) state.m = modseq;
    }
    const below = Math.min(state.pending?.below ?? state.n, state.n);
    const found =
      below > 1
        ? (await client.search(
            { since: new Date(cursor.since), uid: `1:${below - 1}` },
            { uid: true },
          )) || []
        : [];
    const uids = found.filter((uid) => uid < below).sort((a, b) => b - a);
    const page = uids.slice(0, PAGE);
    const messages = await fetchMessages(client, state, mailbox, page);
    remember(state, messages, page);
    if (uids.length > page.length) state.pending = { below: Math.min(...page) };
    else delete state.pending;
    return messages;
  } finally {
    lock.release();
  }
}

/** Brings one synced folder up to date. Returns true when more new mail is waiting. */
async function updateFolder(
  client: ImapFlow,
  state: FolderState,
  page: {
    messages: NormalizedMessage[];
    deleted: DeletedRef[];
    readChanges: { providerMessageId: string; isRead: boolean }[];
  },
): Promise<boolean> {
  const lock = await client.getMailboxLock(state.path);
  try {
    const mailbox = client.mailbox as MailboxObject;
    if (String(mailbox.uidValidity) !== state.v) {
      restart(state, mailbox, page.deleted);
      return true;
    }
    const id = (uid: number) => messageId({ uidValidity: state.v, uid, path: state.path });
    const modseq = modseqOf(client, mailbox);
    const unchanged = modseq !== undefined && modseq === state.m;
    let more = false;

    // New mail.
    if (mailbox.uidNext > state.n && !unchanged) {
      const found = (await client.search({ uid: `${state.n}:*` }, { uid: true })) || [];
      const fresh = found.filter((uid) => uid >= state.n).sort((a, b) => a - b);
      const batch = fresh.slice(0, PAGE);
      const messages = await fetchMessages(client, state, mailbox, batch);
      page.messages.push(...messages);
      remember(state, messages, batch);
      more = fresh.length > batch.length;
      state.n = more ? (batch.at(-1) as number) + 1 : mailbox.uidNext;
    } else if (mailbox.uidNext > state.n) {
      state.n = mailbox.uidNext;
    }

    // Read/unread changes and deletions made elsewhere.
    const known = parseUidSet(state.known);
    if (known.length && !unchanged) {
      const unseen = new Set(parseUidSet(state.unseen));
      const present = new Set<number>();
      const condstore = state.m !== undefined && modseq !== undefined;
      for (const group of chunk(known, 2000)) {
        const set = formatUidSet(group);
        const rows = await client.fetchAll(
          set,
          { uid: true, flags: true },
          condstore ? { uid: true, changedSince: BigInt(state.m as string) } : { uid: true },
        );
        for (const row of rows) {
          if (!condstore) present.add(row.uid);
          const read = row.flags?.has('\\Seen') ?? false;
          if (read === !unseen.has(row.uid)) continue;
          page.readChanges.push({ providerMessageId: id(row.uid), isRead: read });
          if (read) unseen.delete(row.uid);
          else unseen.add(row.uid);
        }
        if (condstore) {
          for (const uid of (await client.search({ uid: set }, { uid: true })) || [])
            present.add(uid);
        }
      }
      const gone = known.filter((uid) => !present.has(uid));
      if (gone.length) {
        for (const uid of gone) {
          page.deleted.push({ providerMessageId: id(uid) });
          unseen.delete(uid);
        }
        const left = new Set(known);
        for (const uid of gone) left.delete(uid);
        state.known = formatUidSet(left);
      }
      state.unseen = formatUidSet(unseen);
    }
    if (modseq !== undefined && !more) state.m = modseq;
    return more;
  } finally {
    lock.release();
  }
}

/** Adds folders that appeared (e.g. an Archive folder) and drops ones that went away. */
async function refreshFolders(client: ImapFlow, cursor: Cursor, deleted: DeletedRef[]) {
  const wanted = pickFolders(await client.list());
  const next: FolderState[] = [];
  for (const { path, kind } of wanted) {
    const existing = cursor.folders.find((f) => f.path === path);
    if (existing) {
      existing.kind = kind;
      next.push(existing);
    } else {
      next.push({ path, kind, v: '', n: 1, known: '', unseen: '', pending: {} });
    }
  }
  for (const old of cursor.folders) {
    if (!next.includes(old)) restart(old, null, deleted);
  }
  cursor.folders = next;
}

async function syncStep(
  session: ProviderSession,
  cursor: Cursor,
  discover: boolean,
): Promise<SyncPage> {
  const settings = settingsOf(session);
  return withImap(settings, async (client) => {
    const page = {
      messages: [] as NormalizedMessage[],
      deleted: [] as DeletedRef[],
      readChanges: [] as { providerMessageId: string; isRead: boolean }[],
    };
    if (discover || cursor.folders.length === 0) await refreshFolders(client, cursor, page.deleted);
    if (!cursor.folders.some((f) => f.path.toUpperCase() === 'INBOX'))
      throw new ProviderError('The server has no INBOX folder');

    const pending = cursor.folders.find((f) => f.pending);
    let done: boolean;
    if (pending) {
      page.messages.push(...(await firstSyncPage(client, cursor, pending, page.deleted)));
      // Even when this was the last page, one more call brings the other folders up to date.
      done = false;
    } else {
      let more = false;
      for (const state of cursor.folders) more = (await updateFolder(client, state, page)) || more;
      done = !more && !cursor.folders.some((f) => f.pending);
    }
    return { ...page, cursor: JSON.stringify(cursor), done };
  });
}

// ── Actions ───────────────────────────────────────────────────────────────

async function folderFor(
  client: ImapFlow,
  kind: 'archive' | 'trash' | 'sent',
): Promise<string | null> {
  const list = await client.list();
  const found = pickFolders(list).find((f) => f.kind === kind);
  if (found) return found.path;
  if (kind === 'sent') return null;
  // Gmail archives by dropping the Inbox label; a new "Archive" folder would be a label.
  if (kind === 'archive' && client.capabilities.has('X-GM-EXT-1')) {
    const all = allMailFolder(list);
    if (all) return all;
  }
  const created = await client.mailboxCreate(kind === 'archive' ? 'Archive' : 'Trash');
  return created.path;
}

async function move(
  session: ProviderSession,
  ids: string[],
  kind: 'archive' | 'trash',
): Promise<MovedMessages> {
  const moved: MovedMessages = new Map();
  await withImap(settingsOf(session), async (client) => {
    const dest = await folderFor(client, kind);
    if (!dest) return;
    for (const [path, items] of groupByFolder(ids)) {
      if (path === dest) continue;
      const lock = await client.getMailboxLock(path);
      try {
        const result = await client.messageMove(formatUidSet(items.map((i) => i.uid)), dest, {
          uid: true,
        });
        if (result && result.uidMap && result.uidValidity !== undefined) {
          for (const item of items) {
            const uid = result.uidMap.get(item.uid);
            if (uid)
              moved.set(
                item.id,
                messageId({ uidValidity: String(result.uidValidity), uid, path: dest }),
              );
          }
        }
      } finally {
        lock.release();
      }
    }
  });
  return moved;
}

function messageIdHeader(address: string): string {
  const domain = /@([a-z0-9.-]+)$/i.exec(address)?.[1] ?? 'emailbucket.local';
  return `<${randomBytes(16).toString('hex')}@${domain}>`;
}

// ── Provider ──────────────────────────────────────────────────────────────

const SECURITY_OPTIONS = [
  { value: 'tls', label: 'SSL/TLS' },
  { value: 'starttls', label: 'STARTTLS' },
  { value: 'none', label: 'None (this machine only)' },
];

const ACCOUNT_FIELDS: CredentialField[] = [
  {
    key: 'email',
    label: 'Email address',
    type: 'email',
    required: true,
    secret: false,
    placeholder: 'you@example.com',
  },
  {
    key: 'password',
    label: 'Password',
    type: 'secret',
    required: true,
    secret: true,
    help: 'If the account uses 2-step verification (Gmail, iCloud, Yahoo, many work accounts), create an app password and use it here.',
  },
  {
    key: 'username',
    label: 'User name',
    type: 'text',
    required: false,
    secret: false,
    group: 'server',
    placeholder: 'Same as the email address',
  },
  {
    key: 'imapHost',
    label: 'Incoming (IMAP) server',
    type: 'text',
    required: false,
    secret: false,
    group: 'server',
    placeholder: 'imap.example.com',
  },
  {
    key: 'imapPort',
    label: 'IMAP port',
    type: 'number',
    required: false,
    secret: false,
    group: 'server',
    placeholder: '993',
  },
  {
    key: 'imapSecurity',
    label: 'IMAP security',
    type: 'select',
    required: false,
    secret: false,
    group: 'server',
    defaultValue: 'tls',
    options: SECURITY_OPTIONS,
  },
  {
    key: 'smtpHost',
    label: 'Outgoing (SMTP) server',
    type: 'text',
    required: false,
    secret: false,
    group: 'server',
    placeholder: 'smtp.example.com',
  },
  {
    key: 'smtpPort',
    label: 'SMTP port',
    type: 'number',
    required: false,
    secret: false,
    group: 'server',
    placeholder: '465',
  },
  {
    key: 'smtpSecurity',
    label: 'SMTP security',
    type: 'select',
    required: false,
    secret: false,
    group: 'server',
    defaultValue: 'tls',
    options: SECURITY_OPTIONS,
  },
  {
    key: 'saveSent',
    label: 'Copy sent mail to Sent',
    type: 'select',
    required: false,
    secret: false,
    group: 'server',
    defaultValue: 'auto',
    options: [
      { value: 'auto', label: 'Automatic' },
      { value: 'yes', label: 'Yes' },
      { value: 'no', label: 'No, the server does it' },
    ],
  },
];

export const imapProvider: EmailProvider = {
  id: 'imap',
  displayName: 'Other mail (IMAP)',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 6h17v12h-17z"/><path d="m3.5 6.5 8.5 6.5 8.5-6.5"/></svg>',
  authType: 'password',
  credentialFields: [],
  accountFields: ACCOUNT_FIELDS,
  description:
    'Any mailbox that offers IMAP and SMTP: work and school mail, your own domain, Fastmail, iCloud, Yahoo and others. Signs in with the account password or an app password.',
  reauthHint: 'Enter the password again in Settings → Accounts.',

  discoverSettings(ctx, email, { mx }) {
    return discoverServers(ctx, email, mx);
  },

  async connectAccount(_ctx, values) {
    const settings = readSettings(values);
    if (!isValidEmail(settings.email)) throw new ProviderError('Enter a valid email address');
    if (!settings.password) throw new ProviderError('Enter the password');
    const client = newImapClient(settings);
    try {
      await client.connect();
      const folders = pickFolders(await client.list());
      if (!folders.some((f) => f.kind === 'inbox'))
        throw new ProviderError('The server has no INBOX folder');
      await client.logout();
    } catch (err) {
      client.close();
      throw explain(err, 'IMAP', settings.imapHost, settings.imapPort);
    }
    const transport = smtpTransport(settings);
    try {
      await transport.verify();
    } catch (err) {
      throw explain(err, 'SMTP', settings.smtpHost, settings.smtpPort);
    } finally {
      transport.close();
    }
    return { profile: { email: settings.email }, credentials: storeSettings(settings) };
  },

  async initialSync(session, { since, resumeCursor }) {
    const cursor = resumeCursor
      ? parseCursor(resumeCursor)
      : { v: 1 as const, since: since.toISOString(), folders: [] };
    return syncStep(session, cursor, false);
  },

  async incrementalSync(session, text) {
    const cursor = parseCursor(text);
    // Look for new or removed folders when no first sync is running.
    return syncStep(session, cursor, !cursor.folders.some((f) => f.pending));
  },

  async getMessage(session, providerMessageId) {
    const [path, items] = [...groupByFolder([providerMessageId])][0] ?? [];
    if (!path || !items) throw new ProviderError('Message not found');
    return withImap(settingsOf(session), async (client) => {
      const kind = pickFolders(await client.list()).find((f) => f.path === path)?.kind ?? 'other';
      const lock = await client.getMailboxLock(path);
      try {
        const [message] = await fetchMessages(
          client,
          { kind },
          client.mailbox as MailboxObject,
          items.map((i) => i.uid),
        );
        if (!message || message.providerMessageId !== providerMessageId)
          throw new ProviderError('The message is no longer on the server');
        return message;
      } finally {
        lock.release();
      }
    });
  },

  async sendMessage(session, draft: OutgoingDraft) {
    const settings = settingsOf(session);
    const header = `Message-ID: ${messageIdHeader(draft.fromAddress)}\r\n`;
    // Bcc recipients are in the envelope only, never in the headers others receive.
    const wire = header + buildMimeMessage({ ...draft, bcc: [] });
    const recipients = [...draft.to, ...draft.cc, ...draft.bcc].map((a) => a.address);
    const transport = smtpTransport(settings);
    try {
      await transport.sendMail({
        envelope: { from: draft.fromAddress, to: recipients },
        raw: wire,
      });
    } catch (err) {
      throw explain(err, 'SMTP', settings.smtpHost, settings.smtpPort);
    } finally {
      transport.close();
    }
    if (!serverSavesSent(settings)) {
      // The copy in Sent keeps the Bcc line, like other mail apps. A failure here
      // doesn't undo the send, so it's only logged.
      try {
        await withImap(settings, async (client) => {
          const sent = await folderFor(client, 'sent');
          if (sent) await client.append(sent, header + buildMimeMessage(draft), ['\\Seen']);
        });
      } catch (err) {
        session.ctx.logger.warn(
          { err: (err as Error).message },
          'sent, but could not save a copy in Sent',
        );
      }
    }
    return { providerMessageId: null, threadId: draft.replyTo?.threadId ?? null };
  },

  async markRead(session, ids, read) {
    await withImap(settingsOf(session), async (client) => {
      for (const [path, items] of groupByFolder(ids)) {
        const lock = await client.getMailboxLock(path);
        try {
          const set = formatUidSet(items.map((i) => i.uid));
          if (read) await client.messageFlagsAdd(set, ['\\Seen'], { uid: true });
          else await client.messageFlagsRemove(set, ['\\Seen'], { uid: true });
        } finally {
          lock.release();
        }
      }
    });
  },

  archive: (session, ids) => move(session, ids, 'archive'),
  trash: (session, ids) => move(session, ids, 'trash'),

  async getAttachment(session, providerMessageId, attachmentId): Promise<AttachmentData> {
    const [path, items] = [...groupByFolder([providerMessageId])][0] ?? [];
    const uid = items?.[0]?.uid;
    if (!path || !uid) throw new ProviderError('Attachment not found');
    return withImap(settingsOf(session), async (client) => {
      const lock = await client.getMailboxLock(path);
      try {
        const file = await client.download(String(uid), attachmentId, { uid: true });
        if (!file.content) throw new ProviderError('The attachment is no longer on the server');
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const part of file.content as AsyncIterable<Buffer>) {
          size += part.length;
          if (size > MAX_ATTACHMENT) {
            file.content.destroy();
            throw new ProviderError('The attachment is larger than 50 MB');
          }
          chunks.push(part);
        }
        return {
          filename: file.meta.filename ?? '',
          mimeType: file.meta.contentType ?? 'application/octet-stream',
          data: new Uint8Array(Buffer.concat(chunks)),
        };
      } finally {
        lock.release();
      }
    });
  },
};
