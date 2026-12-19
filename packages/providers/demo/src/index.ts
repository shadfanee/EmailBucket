import type { EmailProvider, NormalizedMessage, SyncPage } from '@emailbucket/core';
import { makeSnippet, htmlToPlainText } from '@emailbucket/core';
import { buildDemoMessages } from './samples.js';

export { DEMO_PERSONAS, buildDemoMessages } from './samples.js';

const ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18"/></svg>';

/** Messages "sent" through the demo provider, returned on the next incremental sync. */
const outbox = new Map<string, NormalizedMessage[]>();
let counter = 0;

/**
 * A fake provider with sample mail. Used for demo mode, screenshots and tests.
 * It needs no credentials and never touches the network.
 */
export const demoProvider: EmailProvider = {
  id: 'demo',
  displayName: 'Demo',
  icon: ICON,
  authType: 'none',
  credentialFields: [],
  hidden: true,
  description:
    'Sample accounts with fictional mail, for trying EmailBucket without connecting real accounts.',

  getAuthUrl() {
    throw new Error('The demo provider does not use OAuth');
  },
  async handleCallback() {
    throw new Error('The demo provider does not use OAuth');
  },
  async refreshAccessToken() {
    return { accessToken: 'demo', expiresAt: new Date(Date.now() + 3_600_000) };
  },

  async initialSync(session, options): Promise<SyncPage> {
    const messages = buildDemoMessages(session.accountEmail).filter(
      (m) => m.receivedAt >= options.since,
    );
    return { messages, deleted: [], cursor: 'demo:0', done: true };
  },

  async incrementalSync(session): Promise<SyncPage> {
    const pending = outbox.get(session.accountEmail) ?? [];
    outbox.delete(session.accountEmail);
    return { messages: pending, deleted: [], cursor: `demo:${Date.now()}`, done: true };
  },

  async getMessage(session, providerMessageId) {
    const found = buildDemoMessages(session.accountEmail).find(
      (m) => m.providerMessageId === providerMessageId,
    );
    if (!found) throw new Error('Message not found');
    return found;
  },

  async sendMessage(session, draft) {
    counter += 1;
    const id = `demo-sent-${Date.now().toString(36)}-${counter}`;
    const text = draft.bodyFormat === 'html' ? htmlToPlainText(draft.body) : draft.body;
    const message: NormalizedMessage = {
      providerMessageId: id,
      threadId: draft.replyTo?.threadId ?? `demo-thread-${id}`,
      internetMessageId: `<${id}@demo.emailbucket>`,
      from: { name: draft.fromName, address: session.accountEmail },
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc,
      subject: draft.subject,
      snippet: makeSnippet(text),
      bodyText: draft.bodyFormat === 'text' ? draft.body : null,
      bodyHtml: draft.bodyFormat === 'html' ? draft.body : null,
      receivedAt: new Date(),
      isRead: true,
      folder: 'sent',
      labels: [],
      hasAttachments: false,
      attachments: [],
    };
    outbox.set(session.accountEmail, [...(outbox.get(session.accountEmail) ?? []), message]);
    return { providerMessageId: id, threadId: message.threadId };
  },

  // Actions are applied to the local store by the core service; nothing to do remotely.
  async markRead() {},
  async archive() {},
  async trash() {},
};

export default demoProvider;
