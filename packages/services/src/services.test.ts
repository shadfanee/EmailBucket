import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { accounts } from '@emailbucket/db';
import { decrypt, ProviderAuthError, type EmailProvider } from '@emailbucket/core';
import { demoProvider } from '@emailbucket/provider-demo';
import { createTestServices, seedDemo } from './testing.js';
import type { Services } from './index.js';

/** A provider whose sync always fails, to check one account can't break the others. */
const brokenProvider: EmailProvider = {
  ...demoProvider,
  id: 'broken',
  displayName: 'Broken',
  authType: 'none',
  async initialSync() {
    throw new Error('upstream exploded');
  },
};

const revokedProvider: EmailProvider = {
  ...demoProvider,
  id: 'revoked',
  displayName: 'Revoked',
  authType: 'none',
  reauthHint: 'Test hint.',
  async initialSync() {
    throw new ProviderAuthError('invalid_grant');
  },
};

const oauthProvider: EmailProvider = {
  ...demoProvider,
  id: 'oauthy',
  displayName: 'OAuthy',
  authType: 'oauth2',
  hidden: false,
  credentialFields: [
    { key: 'clientId', label: 'Client ID', type: 'text', required: true, secret: false },
    { key: 'clientSecret', label: 'Client secret', type: 'secret', required: true, secret: true },
  ],
  setupSteps: [
    {
      title: 'Register',
      text: 'Paste the **redirect URI**.',
      copy: [{ label: 'Redirect URI', value: '{redirectUri}' }],
    },
  ],
  signInNote: 'Expect a warning.',
  oauthErrorHint: (message) => (/mismatch/.test(message) ? 'Fix the redirect URI.' : undefined),
  getAuthUrl: (ctx, p) =>
    `https://auth.example/?client_id=${ctx.credentials.clientId}&state=${p.state}` +
    (p.loginHint ? `&login_hint=${encodeURIComponent(p.loginHint)}` : ''),
  async handleCallback() {
    return {
      tokens: {
        accessToken: 'at-1',
        refreshToken: 'rt-1',
        expiresAt: new Date(Date.now() + 3_600_000),
      },
      profile: { email: 'Someone@Example.com' },
    };
  },
};

let s: Services & { close(): Promise<void> };

beforeAll(async () => {
  s = await createTestServices([brokenProvider, revokedProvider, oauthProvider]);
  await seedDemo(s);
});
afterAll(async () => s.close());

describe('demo seed + sync', () => {
  it('creates two demo accounts with mail', async () => {
    const list = await s.accounts.list();
    expect(list).toHaveLength(2);
    expect(list.every((a) => a.status === 'idle' && a.initialSyncDone)).toBe(true);
    const counts = await s.messages.counts();
    expect(counts.all.inbox.total).toBeGreaterThan(10);
    expect(counts.all.sent.total).toBe(2);
  });

  it('lists All mail newest first across accounts', async () => {
    const { items } = await s.messages.list({ folder: 'inbox', limit: 100 });
    const accountIds = new Set(items.map((m) => m.accountId));
    expect(accountIds.size).toBe(2);
    const dates = items.map((m) => Date.parse(m.receivedAt));
    expect([...dates].sort((a, b) => b - a)).toEqual(dates);
  });

  it('paginates with a cursor', async () => {
    const first = await s.messages.list({ limit: 5 });
    expect(first.nextCursor).not.toBeNull();
    const second = await s.messages.list({ limit: 5, cursor: first.nextCursor });
    const overlap = second.items.filter((m) => first.items.some((f) => f.id === m.id));
    expect(overlap).toHaveLength(0);
    expect(Date.parse(second.items[0]!.receivedAt)).toBeLessThanOrEqual(
      Date.parse(first.items[4]!.receivedAt),
    );
  });

  it('filters per account', async () => {
    const [personal] = await s.accounts.list();
    const { items } = await s.messages.list({ accountId: personal!.id, limit: 100 });
    expect(items.every((m) => m.accountId === personal!.id)).toBe(true);
  });

  it('full-text searches with prefixes', async () => {
    const { items } = await s.messages.list({ search: 'lisb' });
    expect(items.length).toBeGreaterThanOrEqual(2);
    expect(items.every((m) => /lisbon/i.test(m.subject + m.snippet))).toBe(true);
    const none = await s.messages.list({ search: "'); drop table messages; --" });
    expect(none.items).toHaveLength(0);
  });

  it('applies actions locally', async () => {
    const { items } = await s.messages.list({ folder: 'inbox', unreadOnly: true, limit: 1 });
    const target = items[0]!;
    await s.messages.applyAction([target.id], 'read');
    expect((await s.messages.get(target.id)).isRead).toBe(true);
    await s.messages.applyAction([target.id], 'archive');
    expect((await s.messages.get(target.id)).folder).toBe('archive');
  });

  it('resyncs idempotently', async () => {
    const before = (await s.messages.counts()).all;
    const [a] = await s.accounts.list();
    expect(await s.sync.syncAccount(a!.id)).toBe('ok');
    const after = (await s.messages.counts()).all;
    expect(after.inbox.total + after.archive.total).toBe(before.inbox.total + before.archive.total);
  });
});

describe('account isolation', () => {
  it('records errors per account without affecting others', async () => {
    const [broken] = await s.deps.db
      .insert(accounts)
      .values({
        providerId: 'broken',
        email: 'broken@example.com',
        displayName: 'Broken',
        color: '#000000',
      })
      .returning();
    await s.sync.tick();
    const after = await s.accounts.get(broken!.id);
    expect(after.status).toBe('error');
    expect(after.statusMessage).toContain('upstream exploded');
    expect(after.nextSyncAt!.getTime()).toBeGreaterThan(Date.now());
    const healthy = (await s.accounts.list()).filter((a) => a.isDemo);
    expect(healthy.every((a) => a.status === 'idle')).toBe(true);
    await s.accounts.remove(broken!.id);
  });

  it('marks revoked accounts as needing re-auth with the provider hint', async () => {
    const [row] = await s.deps.db
      .insert(accounts)
      .values({ providerId: 'revoked', email: 'r@example.com', displayName: 'R', color: '#000000' })
      .returning();
    expect(await s.sync.syncAccount(row!.id)).toBe('needs_reauth');
    const after = await s.accounts.get(row!.id);
    expect(after.status).toBe('needs_reauth');
    expect(after.statusMessage).toContain('Test hint.');
    expect(await s.sync.syncAccount(row!.id)).toBe('skipped');
    await s.accounts.remove(row!.id);
  });
});

describe('provider credentials + OAuth', () => {
  it('stores secrets encrypted and never returns them', async () => {
    await expect(s.providers.save('oauthy', { clientId: 'cid' })).rejects.toThrow(
      /Client secret is required/,
    );
    const dto = await s.providers.save('oauthy', { clientId: 'cid', clientSecret: 'super-secret' });
    expect(dto.configured).toBe(true);
    expect(dto.secretsSet).toEqual(['clientSecret']);
    expect(JSON.stringify(dto)).not.toContain('super-secret');
    // Saving again with an empty secret keeps the stored one.
    const again = await s.providers.save('oauthy', { clientId: 'cid2', clientSecret: '' });
    expect(again.values.clientId).toBe('cid2');
    const ctx = await s.providers.getContext(oauthProvider);
    expect(ctx.credentials.clientSecret).toBe('super-secret');
    expect(ctx.redirectUri).toBe('http://localhost:8080/api/oauth/callback/oauthy');
  });

  it('runs the OAuth flow and encrypts tokens', async () => {
    const url = new URL(await s.accounts.startOAuth('oauthy'));
    const state = url.searchParams.get('state')!;
    const account = await s.accounts.completeOAuth('oauthy', state, 'code-123');
    expect(account.email).toBe('Someone@Example.com');
    expect(account.refreshTokenEnc).not.toContain('rt-1');
    expect(decrypt(account.refreshTokenEnc!, s.deps.masterKey)).toBe('rt-1');
    await expect(s.accounts.completeOAuth('oauthy', state, 'code-123')).rejects.toThrow(
      /invalid or was already used/,
    );
    expect((await s.accounts.resolve('someone@example.com')).id).toBe(account.id);
    await s.accounts.remove(account.id);
  });

  it("describes the setup guide with this server's redirect URI", async () => {
    const dto = await s.providers.describe(oauthProvider);
    expect(dto.setupSteps[0]?.copy?.[0]?.value).toBe(
      'http://localhost:8080/api/oauth/callback/oauthy',
    );
    expect(dto.signInNote).toBe('Expect a warning.');
    expect(s.accounts.explainOAuthError('oauthy', 'redirect_uri_mismatch')).toBe(
      'Fix the redirect URI. (redirect_uri_mismatch)',
    );
    expect(s.accounts.explainOAuthError('oauthy', 'other')).toBe('other');
    expect(s.accounts.explainOAuthError('nope', 'other')).toBe('other');
  });

  it('passes the address from "Add account" on as a sign-in hint', async () => {
    const url = new URL(await s.accounts.startOAuth('oauthy', undefined, ' me@corp.example '));
    expect(url.searchParams.get('login_hint')).toBe('me@corp.example');
    const plain = new URL(await s.accounts.startOAuth('oauthy', undefined, 'not an address'));
    expect(plain.searchParams.has('login_hint')).toBe(false);
  });
});

describe('sending', () => {
  it('sends from a chosen account, stores the sent copy and audits it', async () => {
    const [personal] = await s.accounts.list();
    const result = await s.send.send({
      fromAccount: personal!.email,
      to: ['Friend <friend@example.net>'],
      subject: 'Hello there',
      body: 'Testing',
      source: 'ui',
    });
    expect(result.account.id).toBe(personal!.id);
    const { items } = await s.messages.list({ accountId: personal!.id, folder: 'sent' });
    expect(items.some((m) => m.subject === 'Hello there')).toBe(true);
    const audit = await s.audit.list();
    expect(audit[0]).toMatchObject({ subject: 'Hello there', status: 'sent', source: 'ui' });
  });

  it('validates addresses and accounts', async () => {
    const [personal] = await s.accounts.list();
    await expect(
      s.send.send({
        fromAccount: personal!.id,
        to: ['not-an-email'],
        subject: 'x',
        body: 'y',
        source: 'mcp',
      }),
    ).rejects.toThrow(/Invalid to address/);
    await expect(
      s.send.send({
        fromAccount: 'nobody@example.com',
        to: ['a@b.co'],
        subject: 'x',
        body: 'y',
        source: 'mcp',
      }),
    ).rejects.toThrow(/No connected account/);
  });

  it('refuses to send from an account that needs re-auth', async () => {
    const [personal] = await s.accounts.list();
    await s.deps.db
      .update(accounts)
      .set({ status: 'needs_reauth' })
      .where(eq(accounts.id, personal!.id));
    await expect(
      s.send.send({
        fromAccount: personal!.id,
        to: ['a@b.co'],
        subject: 'x',
        body: 'y',
        source: 'mcp',
      }),
    ).rejects.toThrow(/re-authenticated/);
    await s.deps.db.update(accounts).set({ status: 'idle' }).where(eq(accounts.id, personal!.id));
  });
});

describe('MCP tokens', () => {
  it('creates, verifies and revokes tokens', async () => {
    const { token, info } = await s.mcpTokens.create('Claude Desktop');
    expect(token.startsWith('ebk_')).toBe(true);
    expect(await s.mcpTokens.verify(token)).toBe(true);
    expect(await s.mcpTokens.verify(token + 'x')).toBe(false);
    await s.mcpTokens.revoke(info.id);
    expect(await s.mcpTokens.verify(token)).toBe(false);
  });
});

describe('settings', () => {
  it('validates and persists settings', async () => {
    expect((await s.settings.get()).pollIntervalSec).toBe(120);
    await s.settings.update({ pollIntervalSec: 300, timezone: 'Europe/Berlin' });
    expect(await s.settings.get()).toMatchObject({
      pollIntervalSec: 300,
      timezone: 'Europe/Berlin',
    });
    await expect(s.settings.update({ pollIntervalSec: 5 })).rejects.toThrow();
    await expect(s.settings.update({ timezone: 'Nowhere/Land' })).rejects.toThrow();
  });
});
