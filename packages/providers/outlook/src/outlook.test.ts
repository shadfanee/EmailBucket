import { describe, expect, it } from 'vitest';
import {
  CursorExpiredError,
  ProviderAuthError,
  type ProviderContext,
  type ProviderSession,
} from '@emailbucket/core';
import { outlookProvider } from './index.js';
import { normalizeGraphMessage } from './normalize.js';
import type { GraphMessage } from './api-types.js';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const LOGIN = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>;
function fakeGraph(handlers: Record<string, Handler>) {
  const calls: { method: string; url: URL; body?: string; headers: Headers }[] = [];
  const fetchFn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    calls.push({
      method,
      url,
      body: init.body as string | undefined,
      headers: new Headers(init.headers),
    });
    const handler = handlers[`${method} ${url.origin}${url.pathname}`];
    if (!handler)
      return json({ error: { code: 'NotHandled', message: `${method} ${url.pathname}` } }, 500);
    return handler(url, init);
  }) as typeof fetch;
  return { fetchFn, calls };
}

function ctx(fetchFn: typeof fetch, tenant = 'common'): ProviderContext {
  return {
    credentials: { clientId: 'app-id', clientSecret: 'secret', tenant },
    redirectUri: 'http://localhost:8080/api/oauth/callback/outlook',
    fetch: fetchFn,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
}

function session(fetchFn: typeof fetch): ProviderSession {
  return { ctx: ctx(fetchFn), accountEmail: 'alex@outlook.com', getAccessToken: async () => 'tok' };
}

function msg(id: string, extra: Partial<GraphMessage> = {}): GraphMessage {
  return {
    id,
    conversationId: `conv-${id}`,
    internetMessageId: `<${id}@outlook.com>`,
    subject: `Subject ${id}`,
    bodyPreview: 'Preview text',
    body: { contentType: 'html', content: '<p>Hello <b>world</b></p>' },
    from: { emailAddress: { name: 'Sam', address: 'sam@example.com' } },
    toRecipients: [{ emailAddress: { name: 'Alex', address: 'alex@outlook.com' } }],
    ccRecipients: [],
    receivedDateTime: '2026-12-18T10:00:00Z',
    isRead: false,
    hasAttachments: false,
    categories: ['Blue category'],
    ...extra,
  };
}

describe('Graph normalization', () => {
  it('maps a message', () => {
    const m = normalizeGraphMessage(msg('a'), 'inbox');
    expect(m).toMatchObject({
      providerMessageId: 'a',
      threadId: 'conv-a',
      from: { name: 'Sam', address: 'sam@example.com' },
      to: [{ name: 'Alex', address: 'alex@outlook.com' }],
      subject: 'Subject a',
      snippet: 'Preview text',
      bodyHtml: '<p>Hello <b>world</b></p>',
      isRead: false,
      folder: 'inbox',
      labels: ['Blue category'],
    });
    expect(m.bodyText).toBe('Hello world');
    expect(m.receivedAt.toISOString()).toBe('2026-12-18T10:00:00.000Z');
  });

  it('handles text bodies and missing senders', () => {
    const m = normalizeGraphMessage(
      msg('b', { body: { contentType: 'text', content: 'plain' }, from: null }),
      'sent',
    );
    expect(m.bodyText).toBe('plain');
    expect(m.bodyHtml).toBeNull();
    expect(m.from).toBeNull();
  });
});

describe('Outlook OAuth', () => {
  it('uses the configured authority with PKCE and the required scopes', () => {
    const url = new URL(outlookProvider.getAuthUrl(ctx(fetch), { state: 's', codeChallenge: 'c' }));
    expect(url.origin + url.pathname).toBe(`${LOGIN}/authorize`);
    const scopes = url.searchParams.get('scope')!.split(' ');
    expect(scopes).toEqual(
      expect.arrayContaining(['offline_access', 'Mail.ReadWrite', 'Mail.Send', 'User.Read']),
    );
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const tenantUrl = new URL(
      outlookProvider.getAuthUrl(ctx(fetch, 'contoso.onmicrosoft.com'), {
        state: 's',
        codeChallenge: 'c',
      }),
    );
    expect(tenantUrl.pathname).toContain('/contoso.onmicrosoft.com/');
  });

  it('goes straight to the given account instead of looping through the picker', () => {
    const url = (loginHint?: string) =>
      new URL(
        outlookProvider.getAuthUrl(ctx(fetch), {
          state: 's',
          codeChallenge: 'c',
          ...(loginHint ? { loginHint } : {}),
        }),
      ).searchParams;
    const work = url('me@university.example');
    expect(work.get('login_hint')).toBe('me@university.example');
    expect(work.has('prompt')).toBe(false);
    expect(work.has('domain_hint')).toBe(false);
    const personal = url('me@hotmail.co.uk');
    expect(personal.get('domain_hint')).toBe('consumers');
    expect(personal.has('prompt')).toBe(false);
    expect(url().get('prompt')).toBe('select_account');
  });

  it('exchanges the code and reads the profile (personal account without mail)', async () => {
    const { fetchFn } = fakeGraph({
      [`POST ${LOGIN}/token`]: () =>
        json({ access_token: 'at', refresh_token: 'rt', expires_in: 3600 }),
      [`GET ${GRAPH}/me`]: () =>
        json({ mail: null, userPrincipalName: 'alex@outlook.com', displayName: 'Alex' }),
    });
    const res = await outlookProvider.handleCallback(ctx(fetchFn), {
      code: 'c',
      codeVerifier: 'v',
    });
    expect(res.profile).toEqual({ email: 'alex@outlook.com', displayName: 'Alex' });
    expect(res.tokens.refreshToken).toBe('rt');
  });

  it('maps expired refresh tokens to re-auth', async () => {
    const { fetchFn } = fakeGraph({
      [`POST ${LOGIN}/token`]: () =>
        json(
          {
            error: 'invalid_grant',
            error_description: 'AADSTS70008: The refresh token has expired due to inactivity.',
          },
          400,
        ),
    });
    await expect(outlookProvider.refreshAccessToken(ctx(fetchFn), 'rt')).rejects.toBeInstanceOf(
      ProviderAuthError,
    );
  });
  it('signs in as a public client without a secret', async () => {
    const { fetchFn, calls } = fakeGraph({
      [`POST ${LOGIN}/token`]: () =>
        json({ access_token: 'at', refresh_token: 'rt', expires_in: 3600 }),
      [`GET ${GRAPH}/me`]: () => json({ mail: 'alex@outlook.com', displayName: 'Alex' }),
    });
    const publicCtx = { ...ctx(fetchFn), credentials: { clientId: 'app-id', tenant: 'common' } };
    await outlookProvider.handleCallback(publicCtx, { code: 'c', codeVerifier: 'v' });
    const body = new URLSearchParams(calls[0]!.body);
    expect(body.get('client_id')).toBe('app-id');
    expect(body.has('client_secret')).toBe(false);
    expect(body.get('code_verifier')).toBe('v');
    // With a secret (a "Web" registration) it is still sent.
    const withSecret = fakeGraph({
      [`POST ${LOGIN}/token`]: () => json({ access_token: 'at', expires_in: 3600 }),
    });
    await outlookProvider.refreshAccessToken(ctx(withSecret.fetchFn), 'rt');
    expect(new URLSearchParams(withSecret.calls[0]!.body).get('client_secret')).toBe('secret');
  });

  it('explains setup mistakes', async () => {
    const { fetchFn } = fakeGraph({
      [`POST ${LOGIN}/token`]: () =>
        json(
          {
            error: 'invalid_client',
            error_description:
              "AADSTS7000218: The request body must contain the following parameter: 'client_assertion' or 'client_secret'.",
          },
          401,
        ),
    });
    await expect(
      outlookProvider.handleCallback(ctx(fetchFn), { code: 'c', codeVerifier: 'v' }),
    ).rejects.toThrow(/Mobile and desktop applications/);
    expect(
      outlookProvider.oauthErrorHint(
        "AADSTS70002: The provided request must include a 'client_secret' input parameter.",
      ),
    ).toMatch(/Allow public client flows/);
    expect(
      outlookProvider.oauthErrorHint('invalid_request: AADSTS50011: The redirect URI'),
    ).toMatch(/redirect URI/);
    expect(outlookProvider.oauthErrorHint('access_denied: AADSTS65004: User declined')).toMatch(
      /cancelled/,
    );
    expect(outlookProvider.oauthErrorHint('AADSTS90094: admin consent')).toMatch(/IT admins/);
    expect(
      outlookProvider.oauthErrorHint(
        'unauthorized_client: The client does not exist or is not enabled for consumers.',
      ),
    ).toMatch(/AzureADandPersonalMicrosoftAccount/);
    expect(outlookProvider.oauthErrorHint('something else')).toBeUndefined();
  });

  it('only needs the client ID', () => {
    const required = outlookProvider.credentialFields.filter((f) => f.required).map((f) => f.key);
    expect(required).toEqual(['clientId']);
    expect(outlookProvider.setupSteps.some((s) => s.copy?.[0]?.value === '{redirectUri}')).toBe(
      true,
    );
  });
});

describe('Outlook delta sync', () => {
  it('walks every folder with delta queries, skipping missing ones', async () => {
    const { fetchFn, calls } = fakeGraph({
      [`GET ${GRAPH}/me/mailFolders/inbox/messages/delta`]: (url) =>
        url.searchParams.get('$skiptoken')
          ? json({
              value: [msg('i2')],
              '@odata.deltaLink': `${GRAPH}/me/mailFolders/inbox/messages/delta?$deltatoken=D1`,
            })
          : json({
              value: [msg('i1', { hasAttachments: true })],
              '@odata.nextLink': `${GRAPH}/me/mailFolders/inbox/messages/delta?$skiptoken=S1`,
            }),
      [`GET ${GRAPH}/me/messages/i1/attachments`]: () =>
        json({
          value: [
            {
              id: 'att1',
              name: 'a.pdf',
              contentType: 'application/pdf',
              size: 10,
              isInline: false,
            },
          ],
        }),
      [`GET ${GRAPH}/me/mailFolders/sentitems/messages/delta`]: () =>
        json({
          value: [msg('s1'), msg('draft', { isDraft: true })],
          '@odata.deltaLink': `${GRAPH}/me/mailFolders/sentitems/messages/delta?$deltatoken=D2`,
        }),
      [`GET ${GRAPH}/me/mailFolders/archive/messages/delta`]: () =>
        json({ error: { code: 'ErrorFolderNotFound' } }, 404),
      [`GET ${GRAPH}/me/mailFolders/deleteditems/messages/delta`]: () =>
        json({
          value: [],
          '@odata.deltaLink': `${GRAPH}/me/mailFolders/deleteditems/messages/delta?$deltatoken=D4`,
        }),
    });
    const s = session(fetchFn);
    const pages = [
      await outlookProvider.initialSync(s, { since: new Date('2026-09-01T00:00:00Z') }),
    ];
    while (!pages[pages.length - 1]!.done) {
      pages.push(
        await outlookProvider.initialSync(s, {
          since: new Date(),
          resumeCursor: pages[pages.length - 1]!.cursor,
        }),
      );
      if (pages.length > 10) throw new Error('did not finish');
    }
    const all = pages.flatMap((p) => p.messages);
    expect(all.map((m) => `${m.providerMessageId}:${m.folder}`)).toEqual([
      'i1:inbox',
      'i2:inbox',
      's1:sent',
    ]);
    expect(all[0]!.attachments).toEqual([
      { id: 'att1', filename: 'a.pdf', mimeType: 'application/pdf', size: 10 },
    ]);

    const first = calls[0]!;
    expect(first.url.searchParams.get('$filter')).toBe(
      'receivedDateTime ge 2026-09-01T00:00:00.000Z',
    );
    expect(first.headers.get('prefer')).toContain('IdType="ImmutableId"');
    const cursor = JSON.parse(pages[pages.length - 1]!.cursor);
    expect(cursor.folders.archive).toEqual({ skipped: true });
    expect(cursor.folders.inbox.delta).toContain('D1');
  });

  it('runs a new round from delta links and reports removals per folder', async () => {
    const cursor = JSON.stringify({
      v: 1,
      since: '2026-09-01T00:00:00.000Z',
      folders: {
        inbox: { delta: `${GRAPH}/me/mailFolders/inbox/messages/delta?$deltatoken=D1` },
        sentitems: { delta: `${GRAPH}/me/mailFolders/sentitems/messages/delta?$deltatoken=D2` },
        archive: { skipped: true },
        deleteditems: {
          delta: `${GRAPH}/me/mailFolders/deleteditems/messages/delta?$deltatoken=D4`,
        },
      },
    });
    const { fetchFn } = fakeGraph({
      [`GET ${GRAPH}/me/mailFolders/inbox/messages/delta`]: () =>
        json({
          value: [msg('i1', { isRead: true }), { id: 'moved', '@removed': { reason: 'deleted' } }],
          '@odata.deltaLink': `${GRAPH}/me/mailFolders/inbox/messages/delta?$deltatoken=D1b`,
        }),
      [`GET ${GRAPH}/me/mailFolders/sentitems/messages/delta`]: () =>
        json({ value: [], '@odata.deltaLink': `${GRAPH}/x?$deltatoken=D2` }),
      [`GET ${GRAPH}/me/mailFolders/deleteditems/messages/delta`]: () =>
        json({ value: [msg('moved')], '@odata.deltaLink': `${GRAPH}/x?$deltatoken=D4b` }),
    });
    const s = session(fetchFn);
    let page = await outlookProvider.incrementalSync(s, cursor);
    expect(page.messages[0]).toMatchObject({ providerMessageId: 'i1', isRead: true });
    expect(page.deleted).toEqual([{ providerMessageId: 'moved', folder: 'inbox' }]);
    const seen = [...page.messages];
    while (!page.done) {
      page = await outlookProvider.incrementalSync(s, page.cursor);
      seen.push(...page.messages);
    }
    expect(seen.find((m) => m.providerMessageId === 'moved')?.folder).toBe('trash');
    expect(JSON.parse(page.cursor).folders.inbox.delta).toContain('D1b');
  });

  it('signals an expired delta token', async () => {
    const { fetchFn } = fakeGraph({
      [`GET ${GRAPH}/me/mailFolders/inbox/messages/delta`]: () =>
        json({ error: { code: 'SyncStateNotFound' } }, 410),
    });
    const cursor = JSON.stringify({
      v: 1,
      since: 'x',
      folders: { inbox: { delta: `${GRAPH}/me/mailFolders/inbox/messages/delta?$deltatoken=old` } },
    });
    await expect(outlookProvider.incrementalSync(session(fetchFn), cursor)).rejects.toBeInstanceOf(
      CursorExpiredError,
    );
  });
});

describe('Outlook send and actions', () => {
  it('sends new mail with sendMail', async () => {
    let payload:
      | {
          message: { subject: string; toRecipients: unknown[]; body: unknown };
          saveToSentItems: boolean;
        }
      | undefined;
    const { fetchFn } = fakeGraph({
      [`POST ${GRAPH}/me/sendMail`]: (_u, init) => {
        payload = JSON.parse(String(init.body)) as typeof payload;
        return new Response(null, { status: 202 });
      },
    });
    const res = await outlookProvider.sendMessage(session(fetchFn), {
      to: [{ name: 'Sam', address: 'sam@example.com' }],
      cc: [],
      bcc: [{ address: 'b@example.com' }],
      subject: 'Hi',
      body: 'Hello',
      bodyFormat: 'text',
      fromAddress: 'alex@outlook.com',
    });
    expect(res.providerMessageId).toBeNull();
    expect(payload).toMatchObject({
      message: {
        subject: 'Hi',
        body: { contentType: 'Text', content: 'Hello' },
        toRecipients: [{ emailAddress: { address: 'sam@example.com', name: 'Sam' } }],
      },
      saveToSentItems: true,
    });
  });

  it('replies in-thread via createReply → PATCH → send', async () => {
    const { fetchFn, calls } = fakeGraph({
      [`POST ${GRAPH}/me/messages/orig/createReply`]: () =>
        json({ id: 'draft1', conversationId: 'conv-orig' }, 201),
      [`PATCH ${GRAPH}/me/messages/draft1`]: () => json({ id: 'draft1' }),
      [`POST ${GRAPH}/me/messages/draft1/send`]: () => new Response(null, { status: 202 }),
    });
    const res = await outlookProvider.sendMessage(session(fetchFn), {
      to: [{ address: 'sam@example.com' }],
      cc: [],
      bcc: [],
      subject: 'Re: Plans',
      body: '<p>Yes</p>',
      bodyFormat: 'html',
      fromAddress: 'alex@outlook.com',
      replyTo: { providerMessageId: 'orig', threadId: 'conv-orig', internetMessageId: null },
    });
    expect(res.threadId).toBe('conv-orig');
    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([
      'POST /v1.0/me/messages/orig/createReply',
      'PATCH /v1.0/me/messages/draft1',
      'POST /v1.0/me/messages/draft1/send',
    ]);
    expect(JSON.parse(calls[1]!.body!).body).toEqual({
      contentType: 'HTML',
      content: '<p>Yes</p>',
    });
  });

  it('archives and trashes by moving, marks read by PATCH', async () => {
    const { fetchFn, calls } = fakeGraph({
      [`POST ${GRAPH}/me/messages/m1/move`]: () => json({ id: 'm1' }, 201),
      [`PATCH ${GRAPH}/me/messages/m1`]: () => json({ id: 'm1' }),
    });
    const s = session(fetchFn);
    await outlookProvider.archive(s, ['m1']);
    await outlookProvider.trash(s, ['m1']);
    await outlookProvider.markRead(s, ['m1'], false);
    expect(calls.map((c) => c.body && JSON.parse(c.body))).toEqual([
      { destinationId: 'archive' },
      { destinationId: 'deleteditems' },
      { isRead: false },
    ]);
  });
});
