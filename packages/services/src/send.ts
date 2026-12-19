import { eq } from 'drizzle-orm';
import { accounts } from '@emailbucket/db';
import {
  errorMessage,
  formatAddress,
  makeSnippet,
  htmlToPlainText,
  ProviderAuthError,
  replySubject,
  toAddresses,
  type EmailAddress,
  type OutgoingDraft,
} from '@emailbucket/core';
import type { ServiceDeps } from './deps.js';
import { UserError } from './deps.js';
import type { AccountService } from './accounts.js';
import type { MessageService } from './messages.js';
import type { AuditService } from './audit.js';

export interface SendInput {
  /** Account id or email address. */
  fromAccount: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  bodyFormat?: 'text' | 'html';
  replyToMessageId?: string;
  source: 'mcp' | 'ui';
}

export interface SendOutput {
  auditId: string;
  providerMessageId: string | null;
  threadId: string | null;
  account: { id: string; email: string; displayName: string };
}

const MAX_RECIPIENTS = 100;

export class SendService {
  constructor(
    private readonly deps: ServiceDeps,
    private readonly accounts: AccountService,
    private readonly messages: MessageService,
    private readonly audit: AuditService,
  ) {}

  private parse(label: string, values: string[] | undefined): EmailAddress[] {
    const { valid, invalid } = toAddresses(values ?? []);
    if (invalid.length)
      throw new UserError(`Invalid ${label} address: ${invalid.join(', ')}`, 'invalid_address');
    return valid;
  }

  async send(input: SendInput): Promise<SendOutput> {
    const account = await this.accounts.resolve(input.fromAccount);
    if (account.status === 'needs_reauth') {
      throw new UserError(
        `${account.email} needs to be re-authenticated in Settings → Accounts before it can send.`,
        'needs_reauth',
      );
    }
    const to = this.parse('to', input.to);
    const cc = this.parse('cc', input.cc);
    const bcc = this.parse('bcc', input.bcc);
    if (!to.length)
      throw new UserError('At least one "to" recipient is required', 'invalid_address');
    if (to.length + cc.length + bcc.length > MAX_RECIPIENTS) {
      throw new UserError(`Too many recipients (max ${MAX_RECIPIENTS})`);
    }
    let subject = input.subject.replace(/[\r\n]+/g, ' ').trim();
    const bodyFormat = input.bodyFormat ?? 'text';

    let replyTo: OutgoingDraft['replyTo'];
    if (input.replyToMessageId) {
      const original = await this.messages.get(input.replyToMessageId);
      if (original.accountId !== account.id) {
        throw new UserError(
          'A reply must be sent from the account that received the original message',
          'account_mismatch',
        );
      }
      // Providers thread replies by subject too, so default to "Re: <original>".
      if (!subject) subject = replySubject(original.subject);
      replyTo = {
        providerMessageId: original.providerMessageId,
        threadId: original.threadId,
        internetMessageId: original.internetMessageId,
      };
    }

    const draft: OutgoingDraft = {
      to,
      cc,
      bcc,
      subject,
      body: input.body,
      bodyFormat,
      fromAddress: account.email,
      ...(replyTo ? { replyTo } : {}),
    };
    const recipients = {
      to: to.map(formatAddress),
      cc: cc.map(formatAddress),
      bcc: bcc.map(formatAddress),
    };

    try {
      const { provider, session } = await this.accounts.createSession(account);
      const result = await provider.sendMessage(session, draft);
      const audit = await this.audit.record({
        accountId: account.id,
        accountEmail: account.email,
        recipients,
        subject,
        source: input.source,
        status: 'sent',
        providerMessageId: result.providerMessageId,
        error: null,
      });
      if (result.providerMessageId) {
        // Show the sent message right away; the next sync reconciles it by provider id.
        const text = bodyFormat === 'html' ? htmlToPlainText(input.body) : input.body;
        await this.messages.upsertMany(account.id, [
          {
            providerMessageId: result.providerMessageId,
            threadId: result.threadId ?? replyTo?.threadId ?? null,
            internetMessageId: null,
            from: { address: account.email },
            to,
            cc,
            bcc,
            subject,
            snippet: makeSnippet(text),
            bodyText: bodyFormat === 'text' ? input.body : null,
            bodyHtml: bodyFormat === 'html' ? input.body : null,
            receivedAt: new Date(),
            isRead: true,
            folder: 'sent',
            labels: [],
            hasAttachments: false,
            attachments: [],
          },
        ]);
      }
      // Ask the sync worker (possibly another process) to pick up provider-side changes soon.
      await this.deps.db
        .update(accounts)
        .set({ nextSyncAt: new Date(Date.now() + 5_000) })
        .where(eq(accounts.id, account.id));
      this.deps.logger.info({ accountId: account.id, source: input.source }, 'message sent');
      return {
        auditId: audit.id,
        providerMessageId: result.providerMessageId,
        threadId: result.threadId,
        account: { id: account.id, email: account.email, displayName: account.displayName },
      };
    } catch (err) {
      await this.audit.record({
        accountId: account.id,
        accountEmail: account.email,
        recipients,
        subject,
        source: input.source,
        status: 'failed',
        providerMessageId: null,
        error: errorMessage(err).slice(0, 500),
      });
      if (err instanceof ProviderAuthError) {
        throw new UserError(
          `${account.email} needs to be re-authenticated in Settings → Accounts.`,
          'needs_reauth',
        );
      }
      throw err;
    }
  }
}
