import { and, eq, isNull, lte, ne, or } from 'drizzle-orm';
import { accounts, type AccountRow } from '@emailbucket/db';
import {
  CursorExpiredError,
  errorMessage,
  mapLimit,
  ProviderAuthError,
  ProviderNotConfiguredError,
  RateLimitError,
  type SyncPage,
} from '@emailbucket/core';
import type { ServiceDeps } from './deps.js';
import type { AccountService } from './accounts.js';
import type { MessageService } from './messages.js';
import type { SettingsService } from './settings.js';

const TICK_MS = 10_000;
const MAX_PAGES_PER_RUN = 500;
const MAX_BACKOFF_MS = 60 * 60_000;
const CONCURRENCY = 3;

export type SyncOutcome = 'ok' | 'skipped' | 'needs_reauth' | 'error' | 'rate_limited';

/**
 * Polls every account on its own schedule. Each account runs in isolation: an
 * error marks only that account and schedules a backed-off retry.
 */
export class SyncEngine {
  private timer: NodeJS.Timeout | null = null;
  private readonly running = new Set<string>();
  private ticking = false;

  constructor(
    private readonly deps: ServiceDeps,
    private readonly accounts: AccountService,
    private readonly messages: MessageService,
    private readonly settings: SettingsService,
  ) {}

  async start(): Promise<void> {
    // A crash mid-sync can leave accounts stuck in "syncing".
    await this.deps.db
      .update(accounts)
      .set({ status: 'idle' })
      .where(eq(accounts.status, 'syncing'));
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  isRunning(accountId: string): boolean {
    return this.running.has(accountId);
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = new Date();
      const due = await this.deps.db
        .select()
        .from(accounts)
        .where(
          and(
            eq(accounts.syncPaused, false),
            ne(accounts.status, 'needs_reauth'),
            or(isNull(accounts.nextSyncAt), lte(accounts.nextSyncAt, now)),
          ),
        );
      await mapLimit(
        due.filter((a) => !this.running.has(a.id)),
        CONCURRENCY,
        (a) => this.syncAccount(a.id),
      );
    } catch (err) {
      this.deps.logger.error({ err: errorMessage(err) }, 'sync tick failed');
    } finally {
      this.ticking = false;
    }
  }

  /** Syncs one account now. Never throws; the result is recorded on the account. */
  async syncAccount(accountId: string): Promise<SyncOutcome> {
    if (this.running.has(accountId)) return 'skipped';
    this.running.add(accountId);
    const log = this.deps.logger;
    let account: AccountRow | undefined;
    try {
      account = await this.accounts.get(accountId);
      const id = account.id;
      if (account.syncPaused || account.status === 'needs_reauth') return 'skipped';
      await this.accounts.setStatus(account.id, 'syncing', account.statusMessage);
      const settings = await this.settings.get();
      const { provider, session } = await this.accounts.createSession(account);

      let cursor = account.syncCursor;
      let initialDone = account.initialSyncDone;
      let pages = 0;
      let count = 0;

      const apply = async (page: SyncPage) => {
        if (page.messages.length) await this.messages.upsertMany(id, page.messages);
        if (page.deleted.length) await this.messages.deleteRefs(id, page.deleted);
        if (page.readChanges?.length) await this.messages.setReadState(id, page.readChanges);
        count += page.messages.length;
        cursor = page.cursor;
        await this.deps.db.update(accounts).set({ syncCursor: cursor }).where(eq(accounts.id, id));
      };

      const runInitial = async () => {
        const since = new Date(Date.now() - settings.initialSyncDays * 86_400_000);
        let resume: string | undefined = !initialDone && cursor ? cursor : undefined;
        for (;;) {
          const page = await provider.initialSync(session, {
            since,
            ...(resume ? { resumeCursor: resume } : {}),
          });
          await apply(page);
          if (page.done) break;
          resume = page.cursor;
          if (++pages >= MAX_PAGES_PER_RUN) return false;
        }
        initialDone = true;
        await this.deps.db
          .update(accounts)
          .set({ initialSyncDone: true })
          .where(eq(accounts.id, id));
        return true;
      };

      let finished = true;
      if (!initialDone || !cursor) {
        finished = await runInitial();
      } else {
        try {
          for (;;) {
            const page = await provider.incrementalSync(session, cursor);
            await apply(page);
            if (page.done) break;
            if (++pages >= MAX_PAGES_PER_RUN) {
              finished = false;
              break;
            }
          }
        } catch (err) {
          if (!(err instanceof CursorExpiredError)) throw err;
          log.info({ accountId }, 'sync cursor expired; running full resync');
          initialDone = false;
          cursor = null;
          await this.deps.db
            .update(accounts)
            .set({ initialSyncDone: false, syncCursor: null })
            .where(eq(accounts.id, account.id));
          finished = await runInitial();
        }
      }

      await this.deps.db
        .update(accounts)
        .set({
          status: 'idle',
          statusMessage: null,
          lastSyncedAt: new Date(),
          consecutiveFailures: 0,
          // Unfinished runs continue on the next tick.
          nextSyncAt: new Date(Date.now() + (finished ? settings.pollIntervalSec * 1000 : 0)),
        })
        .where(eq(accounts.id, account.id));
      log.info({ accountId, messages: count }, 'sync finished');
      return 'ok';
    } catch (err) {
      if (!account) {
        log.warn({ accountId, err: errorMessage(err) }, 'sync failed before start');
        return 'error';
      }
      return this.recordFailure(account, err);
    } finally {
      this.running.delete(accountId);
    }
  }

  private async recordFailure(account: AccountRow, err: unknown): Promise<SyncOutcome> {
    const log = this.deps.logger;
    if (err instanceof ProviderAuthError) {
      const provider = this.deps.registry.has(account.providerId)
        ? this.deps.registry.get(account.providerId)
        : undefined;
      await this.accounts.markNeedsReauth(account.id, err, provider);
      return 'needs_reauth';
    }
    const settings = await this.settings.get();
    const failures = account.consecutiveFailures + 1;
    let delay = Math.min(
      settings.pollIntervalSec * 1000 * 2 ** Math.min(failures, 10),
      MAX_BACKOFF_MS,
    );
    let outcome: SyncOutcome = 'error';
    let message = errorMessage(err);
    if (err instanceof RateLimitError) {
      delay = Math.max(err.retryAfterMs, 30_000);
      outcome = 'rate_limited';
      message = `Rate limited by the provider; retrying in ${Math.ceil(delay / 60_000)} min.`;
    } else if (err instanceof ProviderNotConfiguredError) {
      delay = 5 * 60_000;
    }
    await this.deps.db
      .update(accounts)
      .set({
        status: 'error',
        statusMessage: message,
        consecutiveFailures: failures,
        nextSyncAt: new Date(Date.now() + delay),
      })
      .where(eq(accounts.id, account.id));
    log.warn({ accountId: account.id, failures, err: message }, 'sync failed');
    return outcome;
  }
}
