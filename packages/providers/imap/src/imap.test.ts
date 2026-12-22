import type { ListResponse, MessageStructureObject } from 'imapflow';
import { describe, expect, it } from 'vitest';
import { ProviderAuthError, ProviderError } from '@emailbucket/core';
import { explain, readSettings, serverSavesSent } from './connection.js';
import {
  decodePart,
  groupByFolder,
  messageId,
  normalizeMessage,
  parseMessageId,
  pickFolders,
  allMailFolder,
  threadIdOf,
  walkStructure,
} from './normalize.js';
import { chunk, formatUidSet, parseUidSet } from './uids.js';

describe('UID sets', () => {
  it('round-trips compact ranges', () => {
    expect(formatUidSet([5, 1, 2, 3, 9, 10, 3])).toBe('1:3,5,9:10');
    expect(parseUidSet('1:3,5,9:10')).toEqual([1, 2, 3, 5, 9, 10]);
    expect(parseUidSet('')).toEqual([]);
    expect(formatUidSet([])).toBe('');
    expect(() => parseUidSet('4:2')).toThrow();
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe('message ids', () => {
  it('keep folder paths with colons and group by folder', () => {
    const id = messageId({ uidValidity: '77', uid: 12, path: 'Work: 2026/Q1' });
    expect(parseMessageId(id)).toEqual({ uidValidity: '77', uid: 12, path: 'Work: 2026/Q1' });
    const groups = groupByFolder([id, '77:3:INBOX', '77:4:INBOX']);
    expect(groups.get('INBOX')?.map((i) => i.uid)).toEqual([3, 4]);
    expect(() => parseMessageId('nope')).toThrow();
  });
});

describe('pickFolders', () => {
  const box = (path: string, specialUse?: string, source: 'extension' | 'name' = 'extension') =>
    ({
      path,
      flags: new Set<string>(),
      ...(specialUse ? { specialUse, specialUseSource: source } : {}),
    }) as unknown as ListResponse;

  it('maps special-use folders and skips drafts and All Mail', () => {
    expect(
      pickFolders([
        box('INBOX'),
        box('[Gmail]/All Mail', '\\All'),
        box('[Gmail]/Drafts', '\\Drafts'),
        box('[Gmail]/Sent Mail', '\\Sent'),
        box('[Gmail]/Spam', '\\Junk'),
        box('[Gmail]/Trash', '\\Trash'),
      ]),
    ).toEqual([
      { path: 'INBOX', kind: 'inbox' },
      { path: '[Gmail]/Sent Mail', kind: 'sent' },
      { path: '[Gmail]/Trash', kind: 'trash' },
      { path: '[Gmail]/Spam', kind: 'other' },
    ]);
  });

  it("prefers the server's flag over a folder guessed from its name", () => {
    expect(
      pickFolders([box('INBOX'), box('Sent', '\\Sent', 'name'), box('Sent Items', '\\Sent')]),
    ).toEqual([
      { path: 'INBOX', kind: 'inbox' },
      { path: 'Sent Items', kind: 'sent' },
    ]);
  });

  it("finds Gmail's All Mail folder for archiving", () => {
    expect(allMailFolder([box('INBOX'), box('[Gmail]/All Mail', '\\All')])).toBe(
      '[Gmail]/All Mail',
    );
    expect(allMailFolder([box('INBOX'), box('Archive', '\\Archive')])).toBeNull();
  });
});

describe('walkStructure', () => {
  const tree: MessageStructureObject = {
    type: 'multipart/mixed',
    childNodes: [
      {
        type: 'multipart/alternative',
        part: '1',
        childNodes: [
          { type: 'text/plain', part: '1.1', parameters: { charset: 'utf-8' } },
          { type: 'text/html', part: '1.2' },
        ],
      },
      {
        type: 'image/png',
        part: '2',
        id: '<logo@x>',
        disposition: 'inline',
        size: 400,
        encoding: 'base64',
      },
      {
        type: 'application/pdf',
        part: '3',
        disposition: 'attachment',
        dispositionParameters: { filename: 'a.pdf' },
        size: 4000,
        encoding: 'base64',
      },
      { type: 'message/rfc822', part: '4', size: 100, envelope: { subject: 'Fwd' } as never },
      {
        type: 'text/plain',
        part: '5',
        disposition: 'attachment',
        parameters: { name: 'notes.txt' },
      },
    ],
  };

  it('finds the text parts and lists attachments with decoded sizes', () => {
    const info = walkStructure(tree);
    expect(info.text?.part).toBe('1.1');
    expect(info.html?.part).toBe('1.2');
    expect(info.attachments).toEqual([
      {
        id: '2',
        filename: 'attachment-2',
        mimeType: 'image/png',
        size: 300,
        inline: true,
        contentId: 'logo@x',
      },
      { id: '3', filename: 'a.pdf', mimeType: 'application/pdf', size: 3000 },
      { id: '4', filename: 'Fwd.eml', mimeType: 'message/rfc822', size: 100 },
      { id: '5', filename: 'notes.txt', mimeType: 'text/plain', size: 0 },
    ]);
  });

  it('treats a single-part message body as part 1', () => {
    expect(walkStructure({ type: 'text/plain' }).text?.type).toBe('text/plain');
  });
});

describe('normalizeMessage', () => {
  it('parses headers, threads and encoded bodies', async () => {
    const raw = Buffer.from(
      [
        'From: =?utf-8?q?Jos=C3=A9?= <jose@example.org>',
        'To: a@example.org, Team: b@example.org, c@example.org;',
        'Subject: =?utf-8?b?SGVsbG8g8J+Riw==?=',
        'Message-ID: <Reply@Example.org>',
        'In-Reply-To: <Root@Example.org>',
        'References: <Root@Example.org> <Mid@example.org>',
        'Content-Type: text/plain; charset=iso-8859-1',
        'Content-Transfer-Encoding: quoted-printable',
        '',
        'Gr=FC=DFe',
      ].join('\r\n'),
    );
    const m = await normalizeMessage({
      ref: { uidValidity: '9', uid: 4, path: 'INBOX' },
      folder: 'inbox',
      flags: new Set(['\\Seen', 'Work', '$Junk']),
      internalDate: new Date('2026-12-01T10:00:00Z'),
      raw,
    });
    expect(m).toMatchObject({
      providerMessageId: '9:4:INBOX',
      threadId: 'root@example.org',
      internetMessageId: '<Reply@Example.org>',
      from: { name: 'José', address: 'jose@example.org' },
      to: [
        { address: 'a@example.org' },
        { address: 'b@example.org' },
        { address: 'c@example.org' },
      ],
      subject: 'Hello 👋',
      bodyText: 'Grüße',
      isRead: true,
      labels: ['Work'],
      receivedAt: new Date('2026-12-01T10:00:00Z'),
    });
  });

  it('names a thread after the message itself when it starts one', () => {
    expect(threadIdOf({ messageId: '<A@b>', references: undefined, inReplyTo: undefined })).toBe(
      'a@b',
    );
    expect(
      threadIdOf({ messageId: undefined, references: undefined, inReplyTo: undefined }),
    ).toBeNull();
  });

  it('decodes a part fetched on its own', async () => {
    const node = { type: 'text/html', encoding: 'base64', parameters: { charset: 'utf-8' } };
    const html = await decodePart(node, Buffer.from(Buffer.from('<p>Café</p>').toString('base64')));
    expect(html).toContain('<p>Café</p>');
  });
});

describe('settings', () => {
  it('takes the spaces out of a Gmail app password as Google shows it', () => {
    const gmail = { email: 'me@gmail.com', imapHost: 'imap.gmail.com', smtpHost: 'smtp.gmail.com' };
    expect(readSettings({ ...gmail, password: 'abcd efgh ijkl mnop' }).password).toBe(
      'abcdefghijklmnop',
    );
    expect(readSettings({ ...gmail, password: 'my pass word' }).password).toBe('my pass word');
    expect(
      readSettings({ email: 'me@x.org', imapHost: 'imap.x.org', password: 'abcd efgh ijkl mnop' })
        .password,
    ).toBe('abcd efgh ijkl mnop');
  });

  it('fills the usual defaults', () => {
    expect(readSettings({ email: 'Me@Corp.example', password: 'x' })).toMatchObject({
      username: 'Me@Corp.example',
      imapHost: 'imap.corp.example',
      imapPort: 993,
      smtpHost: 'smtp.corp.example',
      smtpPort: 465,
      saveSent: 'auto',
    });
    expect(readSettings({ email: 'a@b.c', smtpSecurity: 'starttls' }).smtpPort).toBe(587);
  });

  it('never sends a password unencrypted to another machine', () => {
    expect(() =>
      readSettings({ email: 'a@b.c', imapHost: 'mail.b.c', imapSecurity: 'none' }),
    ).toThrow(/only allowed to this machine/);
    expect(
      readSettings({
        email: 'a@b.c',
        imapHost: 'localhost',
        imapSecurity: 'none',
        smtpHost: '127.0.0.1',
        smtpSecurity: 'none',
      }).imapHost,
    ).toBe('localhost');
    expect(() => readSettings({ email: 'a@b.c', imapHost: 'evil host;' })).toThrow(
      /not a server name/,
    );
  });

  it('knows which servers save sent mail themselves', () => {
    expect(
      serverSavesSent(readSettings({ email: 'a@gmail.com', smtpHost: 'smtp.gmail.com' })),
    ).toBe(true);
    expect(serverSavesSent(readSettings({ email: 'a@b.c' }))).toBe(false);
    expect(serverSavesSent(readSettings({ email: 'a@b.c', saveSent: 'no' }))).toBe(true);
  });

  it('explains connection problems', () => {
    expect(explain({ authenticationFailed: true }, 'IMAP', 'h', 993)).toBeInstanceOf(
      ProviderAuthError,
    );
    expect(explain({ code: 'EAUTH', responseCode: 535 }, 'SMTP', 'h', 465)).toBeInstanceOf(
      ProviderAuthError,
    );
    expect(explain({ code: 'ENOTFOUND' }, 'IMAP', 'imap.x', 993).message).toMatch(
      /Can't find the IMAP server imap.x/,
    );
    const cert = explain({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }, 'IMAP', 'h', 993);
    expect(cert).toBeInstanceOf(ProviderError);
    expect(cert.message).toMatch(/certificate/);
  });
});
