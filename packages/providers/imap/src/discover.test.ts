import { describe, expect, it } from 'vitest';
import type { DiscoveryContext } from '@emailbucket/core';
import {
  baseDomain,
  discoverServers,
  ISPDB_URL,
  parseAutoconfig,
  type DiscoverDeps,
} from './discover.js';

const xml = (body: string) =>
  `<?xml version="1.0"?><clientConfig version="1.1"><emailProvider id="x">${body}</emailProvider></clientConfig>`;

const GMAIL_LIKE = xml(`
  <incomingServer type="pop3"><hostname>pop.example.com</hostname><port>995</port><socketType>SSL</socketType></incomingServer>
  <incomingServer type="imap">
    <hostname>imap.example.com</hostname><port>993</port><socketType>SSL</socketType>
    <username>%EMAILADDRESS%</username>
    <authentication>OAuth2</authentication><authentication>password-cleartext</authentication>
  </incomingServer>
  <outgoingServer type="smtp">
    <hostname>smtp.example.com</hostname><port>465</port><socketType>SSL</socketType>
    <authentication>password-cleartext</authentication>
  </outgoingServer>`);

const OAUTH_ONLY = xml(`
  <incomingServer type="imap"><hostname>outlook.office365.com</hostname><socketType>SSL</socketType><authentication>OAuth2</authentication></incomingServer>
  <outgoingServer type="smtp"><hostname>smtp-mail.outlook.com</hostname><socketType>STARTTLS</socketType><authentication>OAuth2</authentication></outgoingServer>`);

describe('parseAutoconfig', () => {
  it('reads IMAP and SMTP servers that take a password', () => {
    expect(parseAutoconfig(GMAIL_LIKE, 'me@example.com')).toEqual({
      imap: { host: 'imap.example.com', port: 993, security: 'tls' },
      smtp: { host: 'smtp.example.com', port: 465, security: 'tls' },
    });
  });

  it('reports a service that only takes OAuth', () => {
    expect(parseAutoconfig(OAUTH_ONLY, 'me@outlook.com')).toEqual({ oauthOnly: true });
  });

  it('fills placeholders, defaults ports and prefers TLS over STARTTLS', () => {
    const doc = xml(`
      <incomingServer type='imap'><hostname>mail.%EMAILDOMAIN%</hostname><socketType>STARTTLS</socketType>
        <username>%EMAILLOCALPART%</username><authentication>password-cleartext</authentication></incomingServer>
      <incomingServer type="imap"><hostname>secure.%EMAILDOMAIN%</hostname><socketType>SSL</socketType>
        <username>%EMAILLOCALPART%</username><authentication>password-encrypted</authentication></incomingServer>
      <outgoingServer type="smtp"><hostname>out.example.org</hostname><socketType>STARTTLS</socketType>
        <authentication>password-cleartext</authentication></outgoingServer>`);
    expect(parseAutoconfig(doc, 'me@example.org')).toEqual({
      imap: { host: 'secure.example.org', port: 993, security: 'tls', username: 'me' },
      smtp: { host: 'out.example.org', port: 587, security: 'starttls' },
    });
  });

  it('never uses unencrypted servers or odd host names', () => {
    const doc = xml(`
      <incomingServer type="imap"><hostname>imap.example.org</hostname><port>143</port><socketType>plain</socketType></incomingServer>
      <incomingServer type="imap"><hostname>evil host/</hostname><socketType>SSL</socketType></incomingServer>`);
    expect(parseAutoconfig(doc, 'me@example.org')).toBeNull();
    expect(parseAutoconfig('<html>not found</html>', 'me@example.org')).toBeNull();
  });
});

describe('baseDomain', () => {
  it('drops host labels', () => {
    expect(baseDomain('aspmx.l.google.com.')).toBe('google.com');
    expect(baseDomain('mx1.mail.example.co.uk')).toBe('example.co.uk');
    expect(baseDomain('example.com')).toBe('example.com');
  });
});

// ── discoverServers with fake HTTP and DNS ────────────────────────────────

function setup(
  pages: Record<string, string | { status: number; location: string }>,
  extra: Partial<DiscoverDeps> & { srv?: Record<string, { name: string; port: number }[]> } = {},
) {
  const requested: string[] = [];
  const probed: string[] = [];
  const fakeFetch = (async (input: string | URL) => {
    const url = String(input);
    requested.push(url);
    const page = pages[url.split('?')[0] ?? url];
    if (page === undefined) return new Response('nope', { status: 404 });
    if (typeof page === 'string') return new Response(page, { status: 200 });
    return new Response(null, { status: page.status, headers: { location: page.location } });
  }) as typeof fetch;
  const ctx: DiscoveryContext = {
    fetch: fakeFetch,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    signal: new AbortController().signal,
  };
  const deps: DiscoverDeps = {
    async resolveSrv(name) {
      const records = extra.srv?.[name];
      if (!records) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
      return records.map((r) => ({ ...r, priority: 0, weight: 1 }));
    },
    probe: extra.probe ?? (async (host, port) => (probed.push(`${host}:${port}`), false)),
  };
  return { ctx, deps, requested, probed };
}

describe('discoverServers', () => {
  it("prefers the domain's own autoconfig file", async () => {
    const t = setup({
      'https://autoconfig.corp.example/mail/config-v1.1.xml': GMAIL_LIKE,
      [`${ISPDB_URL}corp.example`]: OAUTH_ONLY,
    });
    const r = await discoverServers(t.ctx, 'me@corp.example', [], t.deps);
    expect(r).toMatchObject({
      source: 'autoconfig',
      summary: 'imap.example.com and smtp.example.com',
      values: {
        imapHost: 'imap.example.com',
        imapPort: '993',
        imapSecurity: 'tls',
        smtpPort: '465',
      },
    });
    expect(t.requested).toContain(
      'https://autoconfig.corp.example/mail/config-v1.1.xml?emailaddress=me%40corp.example',
    );
    // The directory is asked for the domain only, never the address.
    expect(t.requested).toContain(`${ISPDB_URL}corp.example`);
    expect(t.requested.filter((u) => u.startsWith(ISPDB_URL)).every((u) => !u.includes('me'))).toBe(
      true,
    );
  });

  it("asks the directory about the mail exchanger's domain", async () => {
    const t = setup({ [`${ISPDB_URL}google.com`]: GMAIL_LIKE });
    const r = await discoverServers(t.ctx, 'me@workspace.example', ['aspmx.l.google.com'], t.deps);
    expect(r.source).toBe('directory');
    expect(r.values.imapHost).toBe('imap.example.com');
  });

  it("points Gmail users to Google's app-password page", async () => {
    const gmail = GMAIL_LIKE.replace('imap.example.com', 'imap.gmail.com');
    const t = setup({ [`${ISPDB_URL}gmail.com`]: gmail });
    const r = await discoverServers(t.ctx, 'me@gmail.com', [], t.deps);
    expect(r.passwordHelp?.links[0]?.url).toBe('https://myaccount.google.com/apppasswords');
    const other = setup({ [`${ISPDB_URL}corp.example`]: GMAIL_LIKE });
    expect(
      (await discoverServers(other.ctx, 'me@corp.example', [], other.deps)).passwordHelp,
    ).toBeUndefined();
  });

  it('follows HTTPS redirects but not HTTP ones', async () => {
    const safe = setup({
      'https://autoconfig.a.example/mail/config-v1.1.xml': {
        status: 301,
        location: 'https://cfg.a.example/x.xml',
      },
      'https://cfg.a.example/x.xml': GMAIL_LIKE,
    });
    expect((await discoverServers(safe.ctx, 'me@a.example', [], safe.deps)).source).toBe(
      'autoconfig',
    );
    const unsafe = setup({
      'https://autoconfig.a.example/mail/config-v1.1.xml': {
        status: 302,
        location: 'http://cfg.a.example/x.xml',
      },
      'http://cfg.a.example/x.xml': GMAIL_LIKE,
    });
    expect((await discoverServers(unsafe.ctx, 'me@a.example', [], unsafe.deps)).source).toBe(
      'guess',
    );
    expect(unsafe.requested).not.toContain('http://cfg.a.example/x.xml');
  });

  it('uses DNS service records', async () => {
    const t = setup(
      {},
      {
        srv: {
          '_imaps._tcp.fast.example': [{ name: 'imap.fastmail.example.', port: 993 }],
          '_submission._tcp.fast.example': [{ name: '.', port: 0 }],
          '_submissions._tcp.fast.example': [{ name: 'smtp.fastmail.example.', port: 465 }],
        },
      },
    );
    const r = await discoverServers(t.ctx, 'me@fast.example', [], t.deps);
    expect(r).toMatchObject({
      source: 'dns',
      values: {
        imapHost: 'imap.fastmail.example',
        smtpHost: 'smtp.fastmail.example',
        smtpSecurity: 'tls',
      },
    });
  });

  it('reports OAuth-only services', async () => {
    const t = setup({ [`${ISPDB_URL}oauth.example`]: OAUTH_ONLY });
    const r = await discoverServers(t.ctx, 'me@oauth.example', [], t.deps);
    expect(r).toMatchObject({ oauthOnly: true, source: 'directory' });
  });

  it('tries the usual host names, then guesses', async () => {
    const open = new Set(['mail.small.example:993', 'mail.small.example:587']);
    const t = setup({}, { probe: async (host, port) => open.has(`${host}:${port}`) });
    const r = await discoverServers(t.ctx, 'me@small.example', [], t.deps);
    expect(r).toMatchObject({
      source: 'probe',
      summary: 'mail.small.example',
      values: {
        imapHost: 'mail.small.example',
        imapSecurity: 'tls',
        smtpPort: '587',
        smtpSecurity: 'starttls',
      },
    });

    const none = setup({});
    const g = await discoverServers(none.ctx, 'me@none.example', [], none.deps);
    expect(g).toMatchObject({
      source: 'guess',
      values: { imapHost: 'imap.none.example', smtpHost: 'smtp.none.example' },
    });
    expect(none.probed).toContain('imap.none.example:993');
  });
});
