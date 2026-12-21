import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ProviderAuthError,
  type EmailProvider,
  type NormalizedMessage,
  type ProviderSession,
} from '@emailbucket/core';
import { demoProvider } from '@emailbucket/provider-demo';
import { createTestServices } from './testing.js';
import type { Services } from './index.js';

const seen: ProviderSession[] = [];
const msg = (id: string, folder: NormalizedMessage['folder'] = 'inbox'): NormalizedMessage => ({
  providerMessageId: id,
  threadId: null,
  internetMessageId: null,
  from: { address: 'x@example.org' },
  to: [],
  cc: [],
  bcc: [],
  subject: `Message ${id}`,
  snippet: '',
  bodyText: 'hi',
  bodyHtml: null,
  receivedAt: new Date(),
  isRead: false,
  folder,
  labels: [],
  hasAttachments: false,
  attachments: [],
});

/** A password provider that accepts the password "right" and moves messages to new ids. */
const passwordProvider: EmailProvider = {
  ...demoProvider,
  id: 'pw',
  displayName: 'Password mail',
  authType: 'password',
  hidden: false,
  credentialFields: [],
  accountFields: [
    { key: 'email', label: 'Email', type: 'email', required: true, secret: false },
    { key: 'password', label: 'Password', type: 'secret', required: true, secret: true },
    { key: 'host', label: 'Server', type: 'text', required: false, secret: false, group: 'server' },
  ],
  async connectAccount(_ctx, values) {
    if (values.password !== 'right') throw new ProviderAuthError('Wrong password');
    return {
      profile: { email: values.email as string },
      credentials: { ...values, host: values.host || 'imap.default' },
    };
  },
  async initialSync(session) {
    seen.push(session);
    return { messages: [msg('1'), msg('2')], deleted: [], cursor: 'c1', done: true };
  },
  async incrementalSync(session) {
    seen.push(session);
    return {
      messages: [],
      deleted: [],
      readChanges: [{ providerMessageId: '2', isRead: true }],
      cursor: 'c2',
      done: true,
    };
  },
  async archive(_session, ids) {
    return new Map(ids.map((id) => [id, `archived-${id}`]));
  },
};

let s: Services & { close(): Promise<void> };
beforeAll(async () => {
  s = await createTestServices([passwordProvider]);
});
afterAll(async () => s.close());

describe('accounts that sign in with a password', () => {
  let id = '';

  it('refuses a wrong password and stores nothing', async () => {
    await expect(
      s.accounts.connectWithPassword('pw', { email: 'me@corp.example', password: 'wrong' }),
    ).rejects.toThrow('Wrong password');
    expect(await s.accounts.list()).toHaveLength(0);
  });

  it('connects, and shows the settings but never the password', async () => {
    const row = await s.accounts.connectWithPassword('pw', {
      email: 'me@corp.example',
      password: 'right',
    });
    id = row.id;
    expect(row.credentialsEnc).not.toContain('right');
    const dto = s.accounts.toDto(row);
    expect(dto.settings).toEqual({ email: 'me@corp.example', host: 'imap.default' });
    expect(JSON.stringify(dto)).not.toContain('right');
  });

  it('gives the provider the stored settings in each session', async () => {
    expect(await s.sync.syncAccount(id)).toBe('ok');
    expect(seen.at(-1)?.accountCredentials).toMatchObject({
      password: 'right',
      host: 'imap.default',
    });
  });

  it('applies read changes reported by the sync', async () => {
    expect(await s.sync.syncAccount(id)).toBe('ok');
    const list = await s.messages.list({ accountId: id });
    expect(list.items.find((m) => m.subject === 'Message 2')?.isRead).toBe(true);
  });

  it('keeps the stored password when the form leaves it blank, and checks the address', async () => {
    const row = await s.accounts.connectWithPassword(
      'pw',
      { email: 'me@corp.example', password: '', host: 'imap.new' },
      id,
    );
    expect(s.accounts.toDto(row).settings?.host).toBe('imap.new');
    await expect(
      s.accounts.connectWithPassword('pw', { email: 'other@corp.example', password: 'right' }, id),
    ).rejects.toThrow(/sign in as other@corp.example/);
  });

  it('a second connect of the same address updates the account instead of adding one', async () => {
    await s.accounts.connectWithPassword('pw', { email: 'ME@corp.example', password: 'right' });
    expect(await s.accounts.list()).toHaveLength(1);
  });

  it('follows the new ids of moved messages', async () => {
    const list = await s.messages.list({ accountId: id });
    const target = list.items.find((m) => m.subject === 'Message 1');
    const result = await s.messages.applyAction([target?.id as string], 'archive');
    expect(result).toEqual({ updated: 1, errors: [] });
    const row = await s.messages.get(target?.id as string);
    expect(row.providerMessageId).toBe('archived-1');
    expect(row.folder).toBe('archive');
  });
});
