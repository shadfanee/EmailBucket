import { describe, expect, it } from 'vitest';
import { ProviderRegistry } from './registry.js';
import type { EmailProvider } from './provider.js';

function fakeProvider(id: string, fields: EmailProvider['credentialFields'] = []): EmailProvider {
  const notImplemented = async () => {
    throw new Error('not implemented');
  };
  return {
    id,
    displayName: id,
    icon: '<svg/>',
    authType: 'oauth2',
    credentialFields: fields,
    getAuthUrl: () => 'https://example.com',
    handleCallback: notImplemented,
    refreshAccessToken: notImplemented,
    initialSync: notImplemented,
    incrementalSync: notImplemented,
    getMessage: notImplemented,
    sendMessage: notImplemented,
    markRead: notImplemented,
    archive: notImplemented,
    trash: notImplemented,
  };
}

describe('ProviderRegistry', () => {
  it('registers and looks up providers', () => {
    const registry = new ProviderRegistry()
      .register(fakeProvider('alpha'))
      .register(fakeProvider('beta'));
    expect(registry.get('alpha').id).toBe('alpha');
    expect(registry.has('beta')).toBe(true);
    expect(registry.list().map((p) => p.id)).toEqual(['alpha', 'beta']);
  });

  it('rejects duplicate ids', () => {
    const registry = new ProviderRegistry().register(fakeProvider('alpha'));
    expect(() => registry.register(fakeProvider('alpha'))).toThrow(/already registered/);
  });

  it('rejects invalid ids', () => {
    expect(() => new ProviderRegistry().register(fakeProvider('Bad Id'))).toThrow(
      /Invalid provider id/,
    );
  });

  it('rejects duplicate credential fields', () => {
    const field = {
      key: 'clientId',
      label: 'Client ID',
      type: 'text' as const,
      required: true,
      secret: false,
    };
    expect(() => new ProviderRegistry().register(fakeProvider('alpha', [field, field]))).toThrow(
      /twice/,
    );
  });

  it('throws for unknown providers', () => {
    expect(() => new ProviderRegistry().get('nope')).toThrow(/Unknown provider/);
  });
});
