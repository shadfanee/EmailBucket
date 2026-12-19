import { describe, expect, it } from 'vitest';
import { formatAddress, isValidEmail, parseAddressList, toAddresses } from './address.js';
import { buildMimeMessage, decodeEncodedWords, encodeHeaderValue, replySubject } from './mime.js';
import { htmlToPlainText, makeSnippet, truncateText } from './text.js';

describe('address parsing', () => {
  it('parses names, quotes and commas inside quotes', () => {
    expect(
      parseAddressList('"Doe, Jane" <jane@example.com>, bob@example.org; Ann <ann@x.io>'),
    ).toEqual([
      { name: 'Doe, Jane', address: 'jane@example.com' },
      { address: 'bob@example.org' },
      { name: 'Ann', address: 'ann@x.io' },
    ]);
  });

  it('handles empty input', () => {
    expect(parseAddressList(undefined)).toEqual([]);
    expect(parseAddressList('')).toEqual([]);
  });

  it('validates addresses', () => {
    expect(isValidEmail('a.b+c@example.co.uk')).toBe(true);
    expect(isValidEmail('nope')).toBe(false);
    expect(isValidEmail('a@b')).toBe(false);
    expect(toAddresses(['Jane <jane@example.com>', 'bad@'])).toEqual({
      valid: [{ name: 'Jane', address: 'jane@example.com' }],
      invalid: ['bad@'],
    });
  });

  it('quotes names with special characters', () => {
    expect(formatAddress({ name: 'Doe, Jane', address: 'j@x.io' })).toBe('"Doe, Jane" <j@x.io>');
  });
});

describe('MIME', () => {
  it('decodes RFC 2047 encoded words', () => {
    expect(decodeEncodedWords('=?UTF-8?B?SW7DqnM=?= Duarte')).toBe('Inês Duarte');
    expect(decodeEncodedWords('=?iso-8859-1?Q?Caf=E9_au_lait?=')).toBe('Café au lait');
  });

  it('encodes non-ASCII headers', () => {
    expect(encodeHeaderValue('Hello')).toBe('Hello');
    expect(decodeEncodedWords(encodeHeaderValue('Grüße'))).toBe('Grüße');
  });

  it('builds a threaded reply', () => {
    const raw = buildMimeMessage({
      to: [{ address: 'a@example.com' }],
      cc: [],
      bcc: [{ address: 'b@example.com' }],
      subject: 'Re: Hi',
      body: 'Thanks!',
      bodyFormat: 'text',
      fromAddress: 'me@example.com',
      replyTo: { providerMessageId: 'x', threadId: 't', internetMessageId: '<orig@example.com>' },
    });
    expect(raw).toContain('In-Reply-To: <orig@example.com>');
    expect(raw).toContain('Bcc: b@example.com');
    expect(raw).toContain(Buffer.from('Thanks!').toString('base64'));
  });

  it('builds multipart/alternative for HTML', () => {
    const raw = buildMimeMessage({
      to: [{ address: 'a@example.com' }],
      cc: [],
      bcc: [],
      subject: 'Hi',
      body: '<p>Hello <b>there</b></p>',
      bodyFormat: 'html',
      fromAddress: 'me@example.com',
    });
    expect(raw).toMatch(/multipart\/alternative/);
    expect(raw).toMatch(/text\/plain/);
    expect(raw).toMatch(/text\/html/);
  });

  it('prefixes reply subjects once', () => {
    expect(replySubject('Hello')).toBe('Re: Hello');
    expect(replySubject('RE: Hello')).toBe('RE: Hello');
  });
});

describe('text helpers', () => {
  it('converts HTML to text without images', () => {
    const text = htmlToPlainText(
      '<p>Hello</p><img src="x.png"><p><a href="https://e.com">link</a></p>',
    );
    expect(text).toContain('Hello');
    expect(text).toContain('link [https://e.com]');
    expect(text).not.toContain('x.png');
  });

  it('makes snippets and truncates', () => {
    expect(makeSnippet('a\n\n b   c')).toBe('a b c');
    expect(makeSnippet('x'.repeat(300)).length).toBe(200);
    expect(truncateText('hello world', 5)).toEqual({ text: 'hello…', truncated: true });
    expect(truncateText('hi', 5)).toEqual({ text: 'hi', truncated: false });
  });
});
