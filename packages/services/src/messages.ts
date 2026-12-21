import { and, desc, eq, gte, inArray, sql, type SQL } from 'drizzle-orm';
import { accounts, messages, type MessageRow } from '@emailbucket/db';
import {
  errorMessage,
  FOLDERS,
  type DeletedRef,
  type Folder,
  type MessageAction,
  type MovedMessages,
  type NormalizedMessage,
} from '@emailbucket/core';
import type {
  CountsDto,
  FolderCounts,
  MessageDetailDto,
  MessageListDto,
  MessageSummaryDto,
} from '@emailbucket/core/api';
import type { ServiceDeps } from './deps.js';
import { UserError } from './deps.js';
import type { AccountService } from './accounts.js';

export interface MessageQuery {
  /** Omit for the combined "All mail" bucket. */
  accountId?: string;
  /** Omit or 'all' for every folder. */
  folder?: Folder | 'all';
  /** Restrict to several folders (ignored when `folder` is a single folder). */
  folders?: Folder[];
  search?: string;
  unreadOnly?: boolean;
  since?: Date;
  limit?: number;
  cursor?: string | null;
}

const UPSERT_CHUNK = 200;

function encodeCursor(row: { receivedAt: Date; id: string }): string {
  return Buffer.from(`${row.receivedAt.toISOString()}|${row.id}`).toString('base64url');
}

function decodeCursor(cursor: string): { receivedAt: Date; id: string } | null {
  const [iso, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime()) || !id || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  return { receivedAt: date, id };
}

/** Turns free text into a safe prefix-matching tsquery, e.g. "maya hike" → "maya:* & hike:*". */
export function buildTsQuery(input: string): string | null {
  const terms = input
    .toLowerCase()
    .split(/[^\p{L}\p{N}@._+-]+/u)
    .map((t) => t.replace(/^[@._+-]+|[@._+-]+$/g, ''))
    .filter((t) => t.length > 0)
    .slice(0, 8);
  if (!terms.length) return null;
  return terms.map((t) => `'${t.replace(/'/g, "''")}':*`).join(' & ');
}

export function toSummary(row: MessageRow): MessageSummaryDto {
  return {
    id: row.id,
    accountId: row.accountId,
    threadId: row.threadId,
    from: row.fromAddress
      ? { address: row.fromAddress, ...(row.fromName ? { name: row.fromName } : {}) }
      : null,
    to: row.to,
    subject: row.subject,
    snippet: row.snippet,
    receivedAt: row.receivedAt.toISOString(),
    isRead: row.isRead,
    folder: row.folder,
    labels: row.labels,
    hasAttachments: row.hasAttachments,
  };
}

export function toDetail(row: MessageRow): MessageDetailDto {
  return {
    ...toSummary(row),
    cc: row.cc,
    bcc: row.bcc,
    bodyText: row.bodyText,
    bodyHtml: row.bodyHtml,
    attachments: row.attachments,
    internetMessageId: row.internetMessageId,
  };
}

function emptyCounts(): FolderCounts {
  return Object.fromEntries(FOLDERS.map((f) => [f, { unread: 0, total: 0 }])) as FolderCounts;
}

export class MessageService {
  constructor(
    private readonly deps: ServiceDeps,
    private readonly accounts: AccountService,
  ) {}

  private where(query: MessageQuery): SQL | undefined {
    const conditions: SQL[] = [];
    if (query.accountId) conditions.push(eq(messages.accountId, query.accountId));
    if (query.folder && query.folder !== 'all') conditions.push(eq(messages.folder, query.folder));
    else if (query.folders?.length) conditions.push(inArray(messages.folder, query.folders));
    if (query.unreadOnly) conditions.push(eq(messages.isRead, false));
    if (query.since) conditions.push(gte(messages.receivedAt, query.since));
    if (query.search) {
      const tsq = buildTsQuery(query.search);
      if (tsq) conditions.push(sql`${messages.search} @@ to_tsquery('simple', ${tsq})`);
    }
    if (query.cursor) {
      const c = decodeCursor(query.cursor);
      if (!c) throw new UserError('Invalid cursor');
      conditions.push(sql`(${messages.receivedAt}, ${messages.id}) < (${c.receivedAt}, ${c.id})`);
    }
    return conditions.length ? and(...conditions) : undefined;
  }

  /** Lists full message rows, newest first (used by the MCP read tools). */
  async listRows(query: MessageQuery): Promise<{ rows: MessageRow[]; nextCursor: string | null }> {
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const rows = await this.deps.db
      .select()
      .from(messages)
      .where(this.where(query))
      .orderBy(desc(messages.receivedAt), desc(messages.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { rows: page, nextCursor: rows.length > limit && last ? encodeCursor(last) : null };
  }

  /** Lists summaries (no bodies), for the message list in the UI. */
  async list(query: MessageQuery): Promise<MessageListDto> {
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const rows = await this.deps.db
      .select({
        id: messages.id,
        accountId: messages.accountId,
        threadId: messages.threadId,
        fromName: messages.fromName,
        fromAddress: messages.fromAddress,
        to: messages.to,
        subject: messages.subject,
        snippet: messages.snippet,
        receivedAt: messages.receivedAt,
        isRead: messages.isRead,
        folder: messages.folder,
        labels: messages.labels,
        hasAttachments: messages.hasAttachments,
      })
      .from(messages)
      .where(this.where(query))
      .orderBy(desc(messages.receivedAt), desc(messages.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => toSummary(r as MessageRow)),
      nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
    };
  }

  async get(id: string): Promise<MessageRow> {
    const [row] = /^[0-9a-f-]{36}$/i.test(id)
      ? await this.deps.db.select().from(messages).where(eq(messages.id, id))
      : [];
    if (!row) throw new UserError('Message not found', 'not_found', 404);
    return row;
  }

  async counts(): Promise<CountsDto> {
    const rows = await this.deps.db
      .select({
        accountId: messages.accountId,
        folder: messages.folder,
        total: sql<number>`count(*)::int`,
        unread: sql<number>`(count(*) filter (where not ${messages.isRead}))::int`,
      })
      .from(messages)
      .groupBy(messages.accountId, messages.folder);
    const result: CountsDto = { all: emptyCounts(), accounts: {} };
    for (const accountRow of await this.deps.db.select({ id: accounts.id }).from(accounts)) {
      result.accounts[accountRow.id] = emptyCounts();
    }
    for (const r of rows) {
      const perAccount = (result.accounts[r.accountId] ??= emptyCounts());
      perAccount[r.folder].total += Number(r.total);
      perAccount[r.folder].unread += Number(r.unread);
      result.all[r.folder].total += Number(r.total);
      result.all[r.folder].unread += Number(r.unread);
    }
    return result;
  }

  /** Inserts or updates synced messages for one account. */
  async upsertMany(accountId: string, items: NormalizedMessage[]): Promise<void> {
    for (let i = 0; i < items.length; i += UPSERT_CHUNK) {
      const chunk = items.slice(i, i + UPSERT_CHUNK);
      // Deduplicate within a chunk (Postgres rejects two updates of one row in one statement).
      const unique = [...new Map(chunk.map((m) => [m.providerMessageId, m])).values()];
      await this.deps.db
        .insert(messages)
        .values(
          unique.map((m) => ({
            accountId,
            providerMessageId: m.providerMessageId,
            threadId: m.threadId,
            internetMessageId: m.internetMessageId,
            fromName: m.from?.name ?? null,
            fromAddress: m.from?.address ?? null,
            to: m.to,
            cc: m.cc,
            bcc: m.bcc,
            subject: m.subject,
            snippet: m.snippet,
            bodyText: m.bodyText,
            bodyHtml: m.bodyHtml,
            receivedAt: m.receivedAt,
            isRead: m.isRead,
            folder: m.folder,
            labels: m.labels,
            hasAttachments: m.hasAttachments,
            attachments: m.attachments,
          })),
        )
        .onConflictDoUpdate({
          target: [messages.accountId, messages.providerMessageId],
          set: {
            threadId: sql`excluded.thread_id`,
            internetMessageId: sql`excluded.internet_message_id`,
            fromName: sql`excluded.from_name`,
            fromAddress: sql`excluded.from_address`,
            to: sql`excluded.to`,
            cc: sql`excluded.cc`,
            bcc: sql`excluded.bcc`,
            subject: sql`excluded.subject`,
            snippet: sql`excluded.snippet`,
            bodyText: sql`excluded.body_text`,
            bodyHtml: sql`excluded.body_html`,
            receivedAt: sql`excluded.received_at`,
            isRead: sql`excluded.is_read`,
            folder: sql`excluded.folder`,
            labels: sql`excluded.labels`,
            hasAttachments: sql`excluded.has_attachments`,
            attachments: sql`excluded.attachments`,
            updatedAt: new Date(),
          },
        });
    }
  }

  async deleteRefs(accountId: string, refs: DeletedRef[]): Promise<void> {
    for (const ref of refs) {
      const conditions = [
        eq(messages.accountId, accountId),
        eq(messages.providerMessageId, ref.providerMessageId),
      ];
      if (ref.folder) conditions.push(eq(messages.folder, ref.folder));
      await this.deps.db.delete(messages).where(and(...conditions));
    }
  }

  async setReadState(
    accountId: string,
    changes: { providerMessageId: string; isRead: boolean }[],
  ): Promise<void> {
    for (const isRead of [true, false]) {
      const ids = changes.filter((c) => c.isRead === isRead).map((c) => c.providerMessageId);
      if (!ids.length) continue;
      await this.deps.db
        .update(messages)
        .set({ isRead, updatedAt: new Date() })
        .where(and(eq(messages.accountId, accountId), inArray(messages.providerMessageId, ids)));
    }
  }

  async deleteAllForAccount(accountId: string): Promise<void> {
    await this.deps.db.delete(messages).where(eq(messages.accountId, accountId));
  }

  /**
   * Applies an action at the provider, then mirrors it locally. Messages are
   * grouped by account; one account failing doesn't stop the others.
   */
  async applyAction(
    ids: string[],
    action: MessageAction,
  ): Promise<{ updated: number; errors: string[] }> {
    if (!ids.length) return { updated: 0, errors: [] };
    const rows = await this.deps.db.select().from(messages).where(inArray(messages.id, ids));
    const byAccount = new Map<string, MessageRow[]>();
    for (const row of rows)
      byAccount.set(row.accountId, [...(byAccount.get(row.accountId) ?? []), row]);

    let updated = 0;
    const errors: string[] = [];
    for (const [accountId, group] of byAccount) {
      try {
        const account = await this.accounts.get(accountId);
        const { provider, session } = await this.accounts.createSession(account);
        const providerIds = group.map((m) => m.providerMessageId);
        let set: Partial<MessageRow>;
        // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
        let moved: MovedMessages | void = undefined;
        switch (action) {
          case 'read':
          case 'unread':
            await provider.markRead(session, providerIds, action === 'read');
            set = { isRead: action === 'read' };
            break;
          case 'archive':
            moved = await provider.archive(session, providerIds);
            set = { folder: 'archive' };
            break;
          case 'trash':
            moved = await provider.trash(session, providerIds);
            set = { folder: 'trash' };
            break;
        }
        if (moved) await this.renameProviderIds(accountId, moved);
        await this.deps.db
          .update(messages)
          .set({ ...set, updatedAt: new Date() })
          .where(
            inArray(
              messages.id,
              group.map((m) => m.id),
            ),
          );
        updated += group.length;
      } catch (err) {
        this.deps.logger.warn(
          { accountId, action, err: errorMessage(err) },
          'message action failed',
        );
        errors.push(errorMessage(err));
      }
    }
    return { updated, errors };
  }

  /** Follows messages whose provider id changed in a move (IMAP UIDs are per folder). */
  private async renameProviderIds(accountId: string, moved: MovedMessages): Promise<void> {
    for (const [from, to] of moved) {
      // A sync that already saw the moved copy would collide with the rename.
      await this.deps.db
        .delete(messages)
        .where(and(eq(messages.accountId, accountId), eq(messages.providerMessageId, to)));
      await this.deps.db
        .update(messages)
        .set({ providerMessageId: to })
        .where(and(eq(messages.accountId, accountId), eq(messages.providerMessageId, from)));
    }
  }
}
