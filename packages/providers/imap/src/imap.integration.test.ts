/**
 * End-to-end tests against a real IMAP server. They run only when IMAP_TEST_PORT
 * is set; see "Testing the IMAP provider" in the README for a one-line Dovecot setup.
 * SMTP is a local smtp-server started by the test.
 */
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { ImapFlow } from 'imapflow';
import { SMTPServer } from 'smtp-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ProviderAuthError,
  type NormalizedMessage,
  type ProviderSession,
  type SyncPage,
} from '@emailbucket/core';
import { imapProvider, testOptions } from './index.js';

const PORT = process.env.IMAP_TEST_PORT;
const HOST = process.env.IMAP_TEST_HOST ?? 'localhost';
const PASSWORD = process.env.IMAP_TEST_PASSWORD ?? 'testpass';

const logger = { debug() {}, info() {}, warn() {}, error() {} };
const ctx = { credentials: {}, redirectUri: '', fetch, logger };

interface Received {
  from: string;
  to: string[];
  raw: string;
}

describe.skipIf(!PORT).each([
  { condstore: true, name: 'with CONDSTORE' },
  { condstore: false, name: 'without CONDSTORE' },
])('IMAP provider against a real server, $name', ({ condstore }) => {
  const email = `t${randomBytes(4).toString('hex')}@example.test`;
  const received: Received[] = [];
  let smtp: SMTPServer;
  let smtpPort = 0;
  let session: ProviderSession;
  let admin: ImapFlow;

  const values = () => ({
    email,
    password: PASSWORD,
    imapHost: HOST,
    imapPort: PORT as string,
    imapSecurity: 'none',
    smtpHost: 'localhost',
    smtpPort: String(smtpPort),
    smtpSecurity: 'none',
  });

  const message = (subject: string, extra = '', body = `Body of ${subject}`) =>
    [
      'From: "Sam Sender" <sam@example.org>',
      `To: ${email}`,
      `Subject: ${subject}`,
      `Message-ID: <${subject.replace(/\W/g, '')}@example.org>`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      ...(extra ? [extra.trimEnd()] : []),
      '',
      body,
    ].join('\r\n');

  const withAttachment = (subject: string, attachment: Buffer) =>
    [
      'From: sam@example.org',
      `To: ${email}`,
      `Subject: ${subject}`,
      `Message-ID: <${subject.replace(/\W/g, '')}@example.org>`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="b1"',
      '',
      '--b1',
      'Content-Type: multipart/alternative; boundary="b2"',
      '',
      '--b2',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Caf=C3=A9 plans',
      '--b2',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>Café <b>plans</b></p>',
      '--b2--',
      '--b1',
      'Content-Type: application/pdf; name="plan.pdf"',
      'Content-Disposition: attachment; filename="plan.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      attachment.toString('base64').replace(/.{76}/g, '$&\r\n'),
      '--b1--',
      '',
    ].join('\r\n');

  async function syncAll(first: (cursor?: string) => Promise<SyncPage>): Promise<{
    messages: NormalizedMessage[];
    deleted: string[];
    readChanges: { providerMessageId: string; isRead: boolean }[];
    cursor: string;
  }> {
    const messages: NormalizedMessage[] = [];
    const deleted: string[] = [];
    const readChanges: { providerMessageId: string; isRead: boolean }[] = [];
    let page = await first();
    for (let i = 0; ; i++) {
      messages.push(...page.messages);
      deleted.push(...page.deleted.map((d) => d.providerMessageId));
      readChanges.push(...(page.readChanges ?? []));
      if (page.done || i > 50) break;
      page = await first(page.cursor);
    }
    return { messages, deleted, readChanges, cursor: page.cursor };
  }

  const initial = () =>
    syncAll((cursor) =>
      imapProvider.initialSync(session, {
        since: new Date(Date.now() - 7 * 86_400_000),
        ...(cursor ? { resumeCursor: cursor } : {}),
      }),
    );
  const incremental = (start: string) =>
    syncAll((cursor) => imapProvider.incrementalSync(session, cursor ?? start));

  beforeAll(async () => {
    testOptions.disableCondstore = !condstore;
    smtp = new SMTPServer({
      authOptional: false,
      allowInsecureAuth: true,
      disabledCommands: ['STARTTLS'],
      onAuth(auth, _s, cb) {
        if (auth.username === email && auth.password === PASSWORD) cb(null, { user: email });
        else cb(new Error('Invalid username or password'));
      },
      onData(stream, s, cb) {
        const chunks: Buffer[] = [];
        stream.on('data', (c: Buffer) => chunks.push(c));
        stream.on('end', () => {
          received.push({
            from: s.envelope.mailFrom ? s.envelope.mailFrom.address : '',
            to: s.envelope.rcptTo.map((r) => r.address),
            raw: Buffer.concat(chunks).toString(),
          });
          cb();
        });
      },
    });
    await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve));
    smtpPort = (smtp.server.address() as AddressInfo).port;

    admin = new ImapFlow({
      host: HOST,
      port: Number(PORT),
      secure: false,
      doSTARTTLS: false,
      auth: { user: email, pass: PASSWORD },
      logger: false,
    });
    await admin.connect();
  });

  afterAll(async () => {
    testOptions.disableCondstore = false;
    await admin?.logout().catch(() => {});
    await new Promise<void>((resolve) => (smtp ? smtp.close(() => resolve()) : resolve()));
  });

  it('refuses a wrong password with a clear error', async () => {
    await expect(
      imapProvider.connectAccount?.(ctx, { ...values(), password: 'wrong' }),
    ).rejects.toBeInstanceOf(ProviderAuthError);
  });

  it('connects and returns the settings to store', async () => {
    const result = await imapProvider.connectAccount?.(ctx, values());
    expect(result?.profile.email).toBe(email);
    expect(result?.credentials).toMatchObject({
      imapHost: HOST,
      imapPort: PORT,
      smtpSecurity: 'none',
    });
    session = {
      ctx,
      accountEmail: email,
      getAccessToken: async () => 'none',
      accountCredentials: result?.credentials ?? {},
    };
  });

  const pdf = randomBytes(3000);
  const big = randomBytes(1_200_000);
  let cursor = '';
  let byId = new Map<string, NormalizedMessage>();

  it('first sync: inbox and sent, bodies, attachments, flags', async () => {
    await admin.append('INBOX', message('Hello one'), [], new Date());
    await admin.append('INBOX', message('Read already'), ['\\Seen'], new Date());
    await admin.append('INBOX', withAttachment('With file', pdf), [], new Date());
    await admin.append('INBOX', withAttachment('Big one', big), [], new Date());
    await admin.append(
      'INBOX',
      message(
        'Re: Hello one',
        'In-Reply-To: <Helloone@example.org>\r\nReferences: <Helloone@example.org>\r\n',
      ),
      [],
      new Date(),
    );
    await admin.append('Sent', message('Sent by me'), ['\\Seen'], new Date());
    await admin.append('INBOX', message('Too old'), [], new Date(Date.now() - 30 * 86_400_000));

    const result = await initial();
    cursor = result.cursor;
    byId = new Map(result.messages.map((m) => [m.subject, m]));
    // The change counter is used exactly when the server's CONDSTORE is on.
    const inbox = (JSON.parse(cursor) as { folders: { path: string; m?: string }[] }).folders[0];
    expect(inbox?.path).toBe('INBOX');
    expect(inbox?.m !== undefined).toBe(condstore);
    expect([...byId.keys()].sort()).toEqual(
      ['Big one', 'Hello one', 'Re: Hello one', 'Read already', 'Sent by me', 'With file'].sort(),
    );
    expect(byId.get('Sent by me')?.folder).toBe('sent');
    expect(byId.get('Hello one')).toMatchObject({
      folder: 'inbox',
      isRead: false,
      from: { name: 'Sam Sender', address: 'sam@example.org' },
      bodyText: 'Body of Hello one',
    });
    expect(byId.get('Read already')?.isRead).toBe(true);
    expect(byId.get('Re: Hello one')?.threadId).toBe(byId.get('Hello one')?.threadId);

    const withFile = byId.get('With file');
    expect(withFile?.bodyText).toContain('Café plans');
    expect(withFile?.bodyHtml).toContain('<b>plans</b>');
    expect(withFile?.hasAttachments).toBe(true);
    expect(withFile?.attachments).toEqual([
      expect.objectContaining({ id: '2', filename: 'plan.pdf', mimeType: 'application/pdf' }),
    ]);

    // Over 1 MB: fetched as headers plus text parts, not whole.
    const bigOne = byId.get('Big one');
    expect(bigOne?.bodyText).toContain('Café plans');
    expect(bigOne?.attachments[0]?.size).toBeGreaterThan(1_100_000);
  });

  it('downloads an attachment', async () => {
    const withFile = byId.get('With file') as NormalizedMessage;
    const file = await imapProvider.getAttachment?.(session, withFile.providerMessageId, '2');
    expect(file?.filename).toBe('plan.pdf');
    expect(Buffer.from(file?.data ?? []).equals(pdf)).toBe(true);
  });

  it('incremental sync with nothing new changes nothing', async () => {
    const result = await incremental(cursor);
    expect(result.messages).toEqual([]);
    expect(result.deleted).toEqual([]);
    expect(result.readChanges).toEqual([]);
    cursor = result.cursor;
  });

  it('picks up new mail, read changes and deletions made elsewhere', async () => {
    await admin.append('INBOX', message('Brand new'), [], new Date());
    const lock = await admin.getMailboxLock('INBOX');
    try {
      const readAlready = await admin.search({ subject: 'Read already' }, { uid: true });
      const hello = await admin.search(
        { subject: 'Hello one', not: { subject: 'Re:' } },
        { uid: true },
      );
      await admin.messageFlagsRemove((readAlready || []).join(','), ['\\Seen'], { uid: true });
      await admin.messageDelete((hello || []).join(','), { uid: true });
    } finally {
      lock.release();
    }
    const result = await incremental(cursor);
    cursor = result.cursor;
    expect(result.messages.map((m) => m.subject)).toEqual(['Brand new']);
    expect(result.readChanges).toEqual([
      { providerMessageId: byId.get('Read already')?.providerMessageId, isRead: false },
    ]);
    expect(result.deleted).toEqual([byId.get('Hello one')?.providerMessageId]);
  });

  it('marks read on the server', async () => {
    const id = byId.get('With file')?.providerMessageId as string;
    await imapProvider.markRead(session, [id], true);
    const result = await incremental(cursor);
    cursor = result.cursor;
    // The sync hears about our own change once; that's harmless.
    expect(result.readChanges).toEqual([{ providerMessageId: id, isRead: true }]);
    const lock = await admin.getMailboxLock('INBOX');
    try {
      await admin.noop();
      const unread = await admin.search({ seen: false, subject: 'With file' }, { uid: true });
      expect(unread).toEqual([]);
    } finally {
      lock.release();
    }
  });

  it('archives into a new Archive folder and reports the new ids', async () => {
    const id = byId.get('Big one')?.providerMessageId as string;
    const moved = await imapProvider.archive(session, [id]);
    const newId = moved instanceof Map ? moved.get(id) : undefined;
    expect(newId).toMatch(/:Archive$/);

    const result = await incremental(cursor);
    cursor = result.cursor;
    expect(result.deleted).toContain(id);
    const archived = result.messages.find((m) => m.subject === 'Big one');
    expect(archived?.folder).toBe('archive');
    expect(archived?.providerMessageId).toBe(newId);
  });

  it('trashes', async () => {
    const id = byId.get('Re: Hello one')?.providerMessageId as string;
    const moved = await imapProvider.trash(session, [id]);
    expect(moved instanceof Map ? moved.get(id) : undefined).toMatch(/:Trash$/);
  });

  it('sends over SMTP, keeps Bcc out of the headers, and saves a copy in Sent', async () => {
    received.length = 0;
    await imapProvider.sendMessage(session, {
      to: [{ address: 'to@example.org' }],
      cc: [],
      bcc: [{ address: 'hidden@example.org' }],
      subject: 'From EmailBucket',
      body: '<p>Hi there</p>',
      bodyFormat: 'html',
      fromAddress: email,
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.from).toBe(email);
    expect(received[0]?.to.sort()).toEqual(['hidden@example.org', 'to@example.org']);
    expect(received[0]?.raw).not.toMatch(/^Bcc:/im);
    expect(received[0]?.raw).toMatch(/^Message-ID: <[0-9a-f]+@example\.test>/im);

    const result = await incremental(cursor);
    cursor = result.cursor;
    const copy = result.messages.find((m) => m.subject === 'From EmailBucket');
    expect(copy).toMatchObject({ folder: 'sent', isRead: true });
    expect(copy?.bcc).toEqual([{ address: 'hidden@example.org' }]);
  });
});
