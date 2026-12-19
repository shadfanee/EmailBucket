import { randomBytes } from 'node:crypto';
import type { OutgoingDraft } from '../types.js';
import { formatAddress } from './address.js';
import { htmlToPlainText } from './text.js';

/** Decodes RFC 2047 encoded-words (`=?utf-8?B?...?=` / `=?utf-8?Q?...?=`). */
export function decodeEncodedWords(input: string): string {
  return input
    .replace(/(=\?[^?]+\?[BbQq]\?[^?]*\?=)\s+(?==\?)/g, '$1')
    .replace(
      /=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g,
      (_m, charset: string, enc: string, text: string) => {
        try {
          const bytes =
            enc.toUpperCase() === 'B'
              ? Buffer.from(text, 'base64')
              : Buffer.from(
                  text
                    .replace(/_/g, ' ')
                    .replace(/=([0-9A-Fa-f]{2})/g, (_x, hex: string) =>
                      String.fromCharCode(parseInt(hex, 16)),
                    ),
                  'binary',
                );
          return new TextDecoder(charset.toLowerCase()).decode(bytes);
        } catch {
          return text;
        }
      },
    );
}

/** Encodes a header value with RFC 2047 if it contains non-ASCII characters. */
export function encodeHeaderValue(value: string): string {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7F]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

function encodeAddressHeader(list: OutgoingDraft['to']): string {
  return list
    .map((a) => formatAddress(a.name ? { name: encodeHeaderValue(a.name), address: a.address } : a))
    .join(', ');
}

function wrapBase64(data: string): string {
  return (data.match(/.{1,76}/g) ?? []).join('\r\n');
}

export function replySubject(subject: string): string {
  return /^\s*re:/i.test(subject) ? subject : `Re: ${subject}`;
}

/** Builds an RFC 5322 message (used by Gmail's raw send and future SMTP providers). */
export function buildMimeMessage(draft: OutgoingDraft, date = new Date()): string {
  const headers: string[] = [];
  const from = formatAddress(
    draft.fromName
      ? { name: encodeHeaderValue(draft.fromName), address: draft.fromAddress }
      : { address: draft.fromAddress },
  );
  headers.push(`From: ${from}`);
  if (draft.to.length) headers.push(`To: ${encodeAddressHeader(draft.to)}`);
  if (draft.cc.length) headers.push(`Cc: ${encodeAddressHeader(draft.cc)}`);
  if (draft.bcc.length) headers.push(`Bcc: ${encodeAddressHeader(draft.bcc)}`);
  headers.push(`Subject: ${encodeHeaderValue(draft.subject)}`);
  headers.push(`Date: ${date.toUTCString().replace('GMT', '+0000')}`);
  headers.push('MIME-Version: 1.0');
  if (draft.replyTo?.internetMessageId) {
    const refs = [draft.replyTo.references, draft.replyTo.internetMessageId]
      .filter(Boolean)
      .join(' ');
    headers.push(`In-Reply-To: ${draft.replyTo.internetMessageId}`);
    headers.push(`References: ${refs}`);
  }

  const textPart = (contentType: string, body: string) =>
    [
      `Content-Type: ${contentType}; charset="UTF-8"`,
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(Buffer.from(body, 'utf8').toString('base64')),
    ].join('\r\n');

  if (draft.bodyFormat === 'text') {
    return [...headers, textPart('text/plain', draft.body)].join('\r\n');
  }

  const boundary = `eb_${randomBytes(12).toString('hex')}`;
  return [
    ...headers,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    textPart('text/plain', htmlToPlainText(draft.body)),
    `--${boundary}`,
    textPart('text/html', draft.body),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}
