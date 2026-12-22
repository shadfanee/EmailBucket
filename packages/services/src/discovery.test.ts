import { describe, expect, it } from 'vitest';
import { ProviderRegistry, type DiscoveryContext, type EmailProvider } from '@emailbucket/core';
import { demoProvider } from '@emailbucket/provider-demo';
import { DiscoveryService } from './discovery.js';
import { silentLogger, UserError, type ServiceDeps } from './deps.js';

const google: EmailProvider = {
  ...demoProvider,
  id: 'google',
  hidden: false,
  authType: 'oauth2',
  detect: { domains: [/^gmail\.com$/], mx: [/(^|\.)google\.com$/], imapPasswords: true },
};
const microsoft: EmailProvider = {
  ...demoProvider,
  id: 'microsoft',
  hidden: false,
  authType: 'oauth2',
  detect: {
    domains: [/^outlook\.com$/],
    mx: [/\.protection\.outlook\.com$/],
    imapPasswords: false,
  },
};
const lookups: { email: string; mx: string[]; signal: AbortSignal }[] = [];
const imap: EmailProvider = {
  ...demoProvider,
  id: 'imap',
  hidden: false,
  authType: 'password',
  accountFields: [{ key: 'email', label: 'Email', type: 'email', required: true, secret: false }],
  async discoverSettings(ctx: DiscoveryContext, email, { mx }) {
    lookups.push({ email, mx, signal: ctx.signal });
    if (email.endsWith('@broken.example')) throw new Error('network down');
    return {
      values: { imapHost: `imap.${email.split('@')[1]}` },
      source: 'directory',
      summary: 'imap.x',
      ...(email.endsWith('@gmail.com')
        ? {
            passwordHelp: {
              text: 'Use an app password.',
              links: [{ label: 'Go', url: 'https://x' }],
            },
          }
        : {}),
    };
  },
};

const MX: Record<string, string[] | string> = {
  'gmail.com': ['gmail-smtp-in.l.google.com.'],
  'workspace.example': ['alt1.aspmx.l.google.com.', 'aspmx.l.google.com.'],
  'm365.example': ['m365-example.mail.protection.outlook.com.'],
  // Listed backup first: the fake resolver reverses priorities.
  'filtered.example': ['backup.google.com.', 'mx.filter.example.net.'],
  'own.example': ['mail.own.example.'],
  'gone.example': 'ENOTFOUND',
  'nomx.example': 'ENODATA',
  'slow.example': 'ESERVFAIL',
};

function service() {
  const registry = new ProviderRegistry()
    .register(demoProvider)
    .register(google)
    .register(microsoft)
    .register(imap);
  const deps = {
    registry,
    logger: silentLogger,
    async resolveMx(domain: string) {
      const v = MX[domain];
      if (typeof v === 'string') throw Object.assign(new Error(v), { code: v });
      // Reverse the priorities so the sort is exercised.
      return (v ?? []).map((exchange, i) => ({ exchange, priority: 10 * ((v?.length ?? 0) - i) }));
    },
  } as unknown as ServiceDeps;
  return new DiscoveryService(deps);
}

describe('DiscoveryService', () => {
  it('recognises a provider by the domain and still offers an app password', async () => {
    const r = await service().discover('  Someone@GMAIL.com ');
    expect(r.email).toBe('Someone@gmail.com');
    expect(r.match).toEqual({ providerId: 'google', via: 'domain', passwordFallback: true });
    expect(r.password?.values.imapHost).toBe('imap.gmail.com');
    expect(r.password?.passwordHelp?.text).toBe('Use an app password.');
    expect(r.receivesMail).toBe(true);
  });

  it('recognises a custom domain by its primary mail exchanger', async () => {
    const r = await service().discover('a@workspace.example');
    expect(r.match).toMatchObject({ providerId: 'google', via: 'mx' });
    expect(lookups.at(-1)?.mx).toEqual(['aspmx.l.google.com', 'alt1.aspmx.l.google.com']);
  });

  it('offers no password sign-in where the provider refuses IMAP passwords', async () => {
    const before = lookups.length;
    const r = await service().discover('a@m365.example');
    expect(r.match).toEqual({ providerId: 'microsoft', via: 'mx', passwordFallback: false });
    expect(r.password).toBeNull();
    expect(lookups.length).toBe(before);
  });

  it('ignores backup exchangers when matching', async () => {
    const r = await service().discover('a@filtered.example');
    expect(r.match).toBeNull();
  });

  it('uses the password provider for everything else', async () => {
    const r = await service().discover('me@own.example');
    expect(r.match).toBeNull();
    expect(r.password).toEqual({
      providerId: 'imap',
      values: { imapHost: 'imap.own.example' },
      source: 'directory',
      summary: 'imap.x',
      oauthOnly: false,
      passwordHelp: null,
    });
    expect(lookups.at(-1)?.signal).toBeInstanceOf(AbortSignal);
  });

  it('says when a domain takes no mail, and when DNS could not tell', async () => {
    expect((await service().discover('a@gone.example')).receivesMail).toBe(false);
    expect((await service().discover('a@nomx.example')).receivesMail).toBe(false);
    expect((await service().discover('a@slow.example')).receivesMail).toBeNull();
  });

  it('still answers when the settings lookup fails', async () => {
    const r = await service().discover('a@broken.example');
    expect(r.password).toBeNull();
    expect(r.match).toBeNull();
  });

  it('rejects things that are not addresses', async () => {
    for (const bad of ['', 'nobody', 'a@', '@x.com', 'a@localhost', 'a@[127.0.0.1]', 'a@b..com']) {
      await expect(service().discover(bad)).rejects.toBeInstanceOf(UserError);
    }
  });
});
