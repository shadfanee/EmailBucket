import {
  htmlToPlainText,
  makeSnippet,
  type EmailAddress,
  type Folder,
  type NormalizedMessage,
} from '@emailbucket/core';
import type { GraphMessage, GraphRecipient } from './api-types.js';

export function toAddress(r: GraphRecipient | null | undefined): EmailAddress | null {
  const address = r?.emailAddress?.address?.trim();
  if (!address) return null;
  const name = r?.emailAddress?.name?.trim();
  return name && name !== address ? { name, address } : { address };
}

function toAddresses(list: GraphRecipient[] | undefined): EmailAddress[] {
  return (list ?? []).map(toAddress).filter((a): a is EmailAddress => a !== null);
}

export function toRecipients(list: EmailAddress[]): GraphRecipient[] {
  return list.map((a) => ({
    emailAddress: { address: a.address, ...(a.name ? { name: a.name } : {}) },
  }));
}

export function normalizeGraphMessage(m: GraphMessage, folder: Folder): NormalizedMessage {
  const isHtml = m.body?.contentType === 'html';
  const content = m.body?.content ?? '';
  const bodyHtml = isHtml && content ? content : null;
  const bodyText = isHtml ? (content ? htmlToPlainText(content) : null) : content || null;
  return {
    providerMessageId: m.id,
    threadId: m.conversationId ?? null,
    internetMessageId: m.internetMessageId ?? null,
    from: toAddress(m.from ?? m.sender),
    to: toAddresses(m.toRecipients),
    cc: toAddresses(m.ccRecipients),
    bcc: toAddresses(m.bccRecipients),
    subject: m.subject ?? '',
    snippet: makeSnippet(m.bodyPreview ?? bodyText ?? ''),
    bodyText,
    bodyHtml,
    receivedAt: new Date(m.receivedDateTime ?? m.sentDateTime ?? Date.now()),
    isRead: m.isRead ?? true,
    folder,
    labels: m.categories ?? [],
    hasAttachments: m.hasAttachments ?? false,
    attachments: [],
  };
}
