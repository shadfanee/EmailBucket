import { describe, expect, it } from 'vitest';
import {
  CursorExpiredError,
  ProviderAuthError,
  type ProviderContext,
  type ProviderSession,
} from '@emailbucket/core';
import { gmailProvider } from './index.js';
import { normalizeGmailMessage } from './normalize.js';
import type { GmailMessage } from './api-types.js';

const b64 = (s: string, enc: BufferEncoding = 'utf8') => Buffer.from(s, enc).toString('base64url');

function sampleMessage(id: string, overrides: Partial<GmailMessage> = {}): GmailMessage {
  return {
    id,
    threadId: `t-${id}`,
    labelIds: ['INBOX', 'UNREAD', 'Label_1', 'CATEGORY_UPDATES'],
    snippet: 'Hi Alex, here&#39;s the plan',
    internalDate: '1797600000000',
    payload: {
      mimeType: 'multipart/mixed',
      headers: [
        { name: 'From', value: '=?UTF-8?B?SW7DqnM=?= Duarte <ines@example.com>' },
        { name: 'To', value: 'Alex <alex@example.com>, "Doe, Jane" <jane@example.com>' },
        { name: 'Subject', value: '=?UTF-8?Q?Caf=C3=A9_plans?=' },
        { name: 'Message-ID', value: `<${id}@mail.example.com>` },
      ],
      parts: [
        {
          partId: '0',
          mimeType: 'multipart/alternative',
          parts: [
            {
              partId: '0.0',
              mimeType: 'text/plain',
              headers: [{ name: 'Content-Type', value: 'text/plain; charset="iso-8859-1"' }],
              body: { data: b64('Caf\xe9 at 9', 'latin1') },
            },
            {
              partId: '0.1',
              mimeType: 'text/html',
              body: { data: b64('<p>Café at <b>9</b></p>') },
            },
          ],
        },
        {
          partId: '1',
          mimeType: 'application/pdf',
          filename: 'plan.pdf',
          headers: [{ name: 'Content-Disposition', value: 'attachment; filename="plan.pdf"' }],
          body: { attachmentId: 'ATT-xyz', size: 1234 },
        },
      ],
    },
    ...overrides,
  };
}

describe('Gmail normalization', () => {
  it('maps headers, bodies, labels and attachments', () => {
    const m = normalizeGmailMessage(sampleMessage('m1'), new Map([['Label_1', 'Travel']]));
    expect(m.from).toEqual({ name: 'Inês Duarte', address: 'ines@example.com' });
    expect(m.to).toEqual([
      { name: 'Alex', address: 'alex@example.com' },
      { name: 'Doe, Jane', address: 'jane@example.com' },
    ]);
    expect(m.subject).toBe('Café plans');
    expect(m.bodyText).toBe('Café at 9');
    expect(m.bodyHtml).toContain('<b>9</b>');
    expect(m.snippet).toBe("Hi Alex, here's the plan");
    expect(m.folder).toBe('inbox');
    expect(m.isRead).toBe(false);
    expect(m.labels).toEqual(['Travel']);
    expect(m.hasAttachments).toBe(true);
    expect(m.attachments).toEqual([
      { id: '1', filename: 'plan.pdf', mimeType: 'application/pdf', size: 1234 },
    ]);
    expect(m.internetMessageId).toBe('<m1@mail.example.com>');
    expect(m.receivedAt.toISOString()).toBe(new Date(1797600000000).toISOString());
  });

  it('maps folders from labels', () => {
    const f = (labelIds: string[]) =>
      normalizeGmailMessage(sampleMessage('x', { labelIds })).folder;
    expect(f(['SENT'])).toBe('sent');
    expect(f(['SENT', 'INBOX'])).toBe('inbox');
    expect(f(['TRASH', 'INBOX'])).toBe('trash');
    expect(f(['Label_9'])).toBe('archive');
  });

  it('derives text from HTML-only messages', () => {
    const m = normalizeGmailMessage({
      id: 'h',
      threadId: 'h',
      labelIds: ['INBOX'],
      payload: {
        mimeType: 'text/html',
        headers: [{ name: 'Subject', value: 'Hi' }],
        body: { data: b64('<p>Hello <a href="https://e.com">there</a></p>') },
      },
    });
    expect(m.bodyText).toContain('Hello');
    expect(m.isRead).toBe(true);
  });
});

/** A tiny fake of the Google endpoints, keyed by method + path. */
function fakeGoogle(
  handlers: Record<string, (url: URL, init: RequestInit) => Response | Promise<Response>>,
) {
  const calls: { method: string; url: URL; body: string | undefined; auth: string | null }[] = [];
  const fetchFn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    calls.push({
      method,
      url,
      body: init.body as string | undefined,
      auth: headers.get('authorization'),
    });
    const key = `${method} ${url.origin}${url.pathname}`;
    const handler = handlers[key];
    if (!handler)
      return new Response(JSON.stringify({ error: { message: `no handler for ${key}` } }), {
        status: 500,
      });
    return handler(url, init);
  }) as typeof fetch;
  return { fetchFn, calls };
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

function makeCtx(fetchFn: typeof fetch): ProviderContext {
  return {
    credentials: { clientId: 'cid.apps.googleusercontent.com', clientSecret: 'secret' },
    redirectUri: 'http://localhost:8080/api/oauth/callback/gmail',
    fetch: fetchFn,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
}

function makeSession(
  fetchFn: typeof fetch,
  tokens = ['tok-1'],
): ProviderSession & { refreshes: number } {
  let i = 0;
  const s = {
    ctx: makeCtx(fetchFn),
    accountEmail: 'alex@example.com',
    refreshes: 0,
    async getAccessToken(force?: boolean) {
      if (force) {
        s.refreshes++;
        i = Math.min(i + 1, tokens.length - 1);
      }
      return tokens[i] ?? 'tok';
    },
  };
  return s;
}

describe('Gmail OAuth', () => {
  it('builds a consent URL with PKCE and offline access', () => {
    const url = new URL(
      gmailProvider.getAuthUrl(makeCtx(fetch), {
        state: 's1',
        codeChallenge: 'ch',
        loginHint: 'a@b.com',
      }),
    );
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'cid.apps.googleusercontent.com',
      redirect_uri: 'http://localhost:8080/api/oauth/callback/gmail',
      access_type: 'offline',
      prompt: 'consent',
      state: 's1',
      code_challenge: 'ch',
      code_challenge_method: 'S256',
      login_hint: 'a@b.com',
      scope: 'https://www.googleapis.com/auth/gmail.modify',
    });
  });

  it('exchanges the code and reads the profile', async () => {
    const { fetchFn, calls } = fakeGoogle({
      'POST https://oauth2.googleapis.com/token': () =>
        json({
          access_token: 'at',
          refresh_token: 'rt',
          expires_in: 3600,
          scope: 'https://www.googleapis.com/auth/gmail.modify',
        }),
      [`GET ${API}/profile`]: () => json({ emailAddress: 'alex@gmail.com', historyId: '100' }),
    });
    const res = await gmailProvider.handleCallback(makeCtx(fetchFn), {
      code: 'c',
      codeVerifier: 'v',
    });
    expect(res.profile.email).toBe('alex@gmail.com');
    expect(res.tokens.refreshToken).toBe('rt');
    const form = new URLSearchParams(calls[0]!.body);
    expect(form.get('code_verifier')).toBe('v');
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(calls[1]!.auth).toBe('Bearer at');
  });

  it('rejects consent without Gmail scope', async () => {
    const { fetchFn } = fakeGoogle({
      'POST https://oauth2.googleapis.com/token': () =>
        json({ access_token: 'at', expires_in: 3600, scope: 'openid' }),
    });
    await expect(
      gmailProvider.handleCallback(makeCtx(fetchFn), { code: 'c', codeVerifier: 'v' }),
    ).rejects.toThrow(/not granted/);
  });

  it('turns invalid_grant into a re-auth error with the 7-day hint', async () => {
    const { fetchFn } = fakeGoogle({
      'POST https://oauth2.googleapis.com/token': () =>
        json(
          { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' },
          400,
        ),
    });
    const err = await gmailProvider
      .refreshAccessToken(makeCtx(fetchFn), 'rt')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderAuthError);
    expect((err as ProviderAuthError).hint).toMatch(/7 days/);
  });
});

describe('Gmail sync', () => {
  it('pages through the initial sync, then switches to history', async () => {
    const { fetchFn, calls } = fakeGoogle({
      [`GET ${API}/profile`]: () => json({ emailAddress: 'alex@example.com', historyId: '500' }),
      [`GET ${API}/labels`]: () =>
        json({ labels: [{ id: 'Label_1', name: 'Travel', type: 'user' }] }),
      [`GET ${API}/messages`]: (url) =>
        url.searchParams.get('pageToken')
          ? json({ messages: [{ id: 'm3', threadId: 't' }] })
          : json({
              messages: [
                { id: 'm1', threadId: 't' },
                { id: 'm2', threadId: 't' },
              ],
              nextPageToken: 'p2',
            }),
      [`GET ${API}/messages/m1`]: () => json(sampleMessage('m1')),
      [`GET ${API}/messages/m2`]: () => json(sampleMessage('m2', { labelIds: ['SPAM'] })),
      [`GET ${API}/messages/m3`]: () => json(sampleMessage('m3', { labelIds: ['SENT'] })),
    });
    const session = makeSession(fetchFn);
    const page1 = await gmailProvider.initialSync(session, {
      since: new Date('2026-09-01T00:00:00Z'),
    });
    expect(page1.done).toBe(false);
    expect(page1.messages.map((m) => m.providerMessageId)).toEqual(['m1']); // spam skipped
    const listCall = calls.find((c) => c.url.pathname.endsWith('/messages'))!;
    expect(listCall.url.searchParams.get('q')).toContain(
      `after:${Date.parse('2026-09-01T00:00:00Z') / 1000}`,
    );

    const page2 = await gmailProvider.initialSync(session, {
      since: new Date(),
      resumeCursor: page1.cursor,
    });
    expect(page2.done).toBe(true);
    expect(page2.messages[0]!.folder).toBe('sent');
    expect(JSON.parse(page2.cursor)).toEqual({ v: 1, phase: 'incremental', historyId: '500' });
  });

  it('applies history: adds, label changes and deletes', async () => {
    const { fetchFn } = fakeGoogle({
      [`GET ${API}/labels`]: () => json({ labels: [] }),
      [`GET ${API}/history`]: (url) => {
        expect(url.searchParams.get('startHistoryId')).toBe('500');
        return json({
          historyId: '520',
          history: [
            { id: '501', messagesAdded: [{ message: { id: 'new1' } }] },
            { id: '502', labelsRemoved: [{ message: { id: 'old1', labelIds: ['UNREAD'] } }] },
            { id: '503', messagesDeleted: [{ message: { id: 'gone1' } }] },
            { id: '504', labelsAdded: [{ message: { id: 'vanished' } }] },
          ],
        });
      },
      [`GET ${API}/messages/new1`]: () => json(sampleMessage('new1')),
      [`GET ${API}/messages/old1`]: () => json(sampleMessage('old1', { labelIds: ['INBOX'] })),
      [`GET ${API}/messages/vanished`]: () => json({ error: { message: 'Not Found' } }, 404),
    });
    const page = await gmailProvider.incrementalSync(
      makeSession(fetchFn),
      JSON.stringify({ v: 1, phase: 'incremental', historyId: '500' }),
    );
    expect(page.messages.map((m) => m.providerMessageId).sort()).toEqual(['new1', 'old1']);
    expect(page.messages.find((m) => m.providerMessageId === 'old1')!.isRead).toBe(true);
    expect(page.deleted.map((d) => d.providerMessageId).sort()).toEqual(['gone1', 'vanished']);
    expect(JSON.parse(page.cursor).historyId).toBe('520');
    expect(page.done).toBe(true);
  });

  it('signals an expired history id', async () => {
    const { fetchFn } = fakeGoogle({
      [`GET ${API}/history`]: () =>
        json({ error: { message: 'Requested entity was not found.' } }, 404),
    });
    await expect(
      gmailProvider.incrementalSync(
        makeSession(fetchFn),
        JSON.stringify({ v: 1, phase: 'incremental', historyId: '1' }),
      ),
    ).rejects.toBeInstanceOf(CursorExpiredError);
  });

  it('refreshes the token once on 401', async () => {
    const { fetchFn, calls } = fakeGoogle({
      [`GET ${API}/labels`]: (_u, init) =>
        new Headers(init.headers).get('authorization') === 'Bearer tok-2'
          ? json({ labels: [] })
          : json({ error: { message: 'Invalid Credentials' } }, 401),
      [`GET ${API}/messages/m1`]: () => json(sampleMessage('m1')),
    });
    const session = makeSession(fetchFn, ['tok-1', 'tok-2']);
    const m = await gmailProvider.getMessage(session, 'm1');
    expect(m.providerMessageId).toBe('m1');
    expect(session.refreshes).toBe(1);
    expect(calls.filter((c) => c.url.pathname.endsWith('/labels'))).toHaveLength(2);
  });
});

describe('Gmail send and actions', () => {
  it('sends a threaded reply as raw MIME', async () => {
    let sent: { raw: string; threadId?: string } | undefined;
    const { fetchFn } = fakeGoogle({
      [`POST ${API}/messages/send`]: (_u, init) => {
        sent = JSON.parse(String(init.body)) as typeof sent;
        return json({ id: 'sent-1', threadId: 't-1' });
      },
    });
    const res = await gmailProvider.sendMessage(makeSession(fetchFn), {
      to: [{ address: 'ines@example.com' }],
      cc: [],
      bcc: [],
      subject: 'Re: Café plans',
      body: 'Sounds good',
      bodyFormat: 'text',
      fromAddress: 'alex@example.com',
      replyTo: {
        providerMessageId: 'm1',
        threadId: 't-1',
        internetMessageId: '<m1@mail.example.com>',
      },
    });
    expect(res).toEqual({ providerMessageId: 'sent-1', threadId: 't-1' });
    expect(sent!.threadId).toBe('t-1');
    const mime = Buffer.from(sent!.raw, 'base64url').toString('utf8');
    expect(mime).toContain('In-Reply-To: <m1@mail.example.com>');
    expect(mime).toContain('Subject: =?UTF-8?B?');
    expect(mime).toContain('To: ines@example.com');
  });

  it('archives and marks read via batchModify', async () => {
    const bodies: unknown[] = [];
    const { fetchFn } = fakeGoogle({
      [`POST ${API}/messages/batchModify`]: (_u, init) => {
        bodies.push(JSON.parse(String(init.body)));
        return new Response(null, { status: 204 });
      },
    });
    const session = makeSession(fetchFn);
    await gmailProvider.archive(session, ['a', 'b']);
    await gmailProvider.markRead(session, ['a'], true);
    expect(bodies).toEqual([
      { ids: ['a', 'b'], addLabelIds: [], removeLabelIds: ['INBOX'] },
      { ids: ['a'], addLabelIds: [], removeLabelIds: ['UNREAD'] },
    ]);
  });
});

describe('Gmail setup help', () => {
  it('explains setup mistakes', () => {
    expect(gmailProvider.oauthErrorHint('redirect_uri_mismatch')).toMatch(/redirect URI/);
    expect(gmailProvider.oauthErrorHint('access_denied')).toMatch(/Publish app/);
    expect(gmailProvider.oauthErrorHint('server_error')).toBeUndefined();
  });

  it('guides through publishing and the redirect URI', () => {
    const text = gmailProvider.setupSteps.map((s) => s.text).join(' ');
    expect(text).toMatch(/Publish app/);
    expect(gmailProvider.setupSteps.flatMap((s) => s.copy ?? []).map((c) => c.value)).toEqual([
      'https://www.googleapis.com/auth/gmail.modify',
      '{redirectUri}',
    ]);
  });
});
