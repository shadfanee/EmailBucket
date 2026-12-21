import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { totpCode, totpCounter } from '@emailbucket/core';
import { createTestServices } from '@emailbucket/services/testing';
import type { Services } from '@emailbucket/services';
import { buildApp } from './app.js';

const HOST = 'localhost:8080';
const ORIGIN = 'http://localhost:8080';
const PASSWORD = 'a long enough passphrase';

let services: Services & { close(): Promise<void> };
let app: FastifyInstance;

beforeAll(async () => {
  services = await createTestServices();
  app = await buildApp({
    services,
    publicUrl: ORIGIN,
    masterKeyInfo: { source: 'test', created: false },
    mcp: { httpUrl: 'http://localhost:3100/mcp', runningInDocker: false, repoRoot: null },
  });
});
afterAll(async () => {
  await app.close();
  await services.close();
});

function cookieFrom(res: LightMyRequestResponse): string {
  const set = res.headers['set-cookie'];
  const line = Array.isArray(set) ? set[0] : set;
  expect(line).toBeDefined();
  return line!.split(';')[0]!;
}

function call(
  method: 'GET' | 'POST' | 'PUT',
  url: string,
  opts: { cookie?: string; body?: unknown; origin?: string | null } = {},
) {
  const headers: Record<string, string> = { host: HOST };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.origin !== null && method !== 'GET') headers.origin = opts.origin ?? ORIGIN;
  return app.inject({
    method,
    url,
    headers,
    ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
  });
}

describe('sign-in over HTTP', () => {
  let cookie = '';
  let secret = '';

  it('starts locked: only the sign-in routes answer', async () => {
    expect((await call('GET', '/api/health')).statusCode).toBe(200);
    expect((await call('GET', '/api/accounts')).statusCode).toBe(401);
    expect((await call('GET', '/api/settings')).statusCode).toBe(401);
    expect((await call('GET', '/api/mcp/tokens')).statusCode).toBe(401);
    expect((await call('POST', '/api/send', { body: {} })).statusCode).toBe(401);
    expect((await call('GET', '/api/auth/status')).json()).toMatchObject({ stage: 'setup' });
  });

  it('sets the password with the setup code, then an authenticator', async () => {
    const setupCode = (await services.auth.ensureSetupCode())!;
    const res = await call('POST', '/api/auth/setup', { body: { setupCode, password: PASSWORD } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ stage: 'enroll-totp' });
    const set = String(res.headers['set-cookie']);
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Lax/);
    cookie = cookieFrom(res);
    // Halfway signed in is not signed in.
    expect((await call('GET', '/api/accounts', { cookie })).statusCode).toBe(401);
    const begin = await call('POST', '/api/auth/totp/begin', { cookie });
    secret = begin.json<{ secret: string }>().secret;
    const confirm = await call('POST', '/api/auth/totp/confirm', {
      cookie,
      body: { code: totpCode(secret, totpCounter()) },
    });
    expect(confirm.statusCode).toBe(200);
    expect(confirm.json<{ codes: string[] }>().codes).toHaveLength(10);
    expect((await call('GET', '/api/accounts', { cookie })).statusCode).toBe(200);
    expect((await call('GET', '/api/auth/security', { cookie })).json()).toMatchObject({
      totpEnabled: true,
    });
  });

  it('refuses state changes from other sites, even with the cookie', async () => {
    const res = await call('PUT', '/api/settings', {
      cookie,
      body: { mcpSendEnabled: true },
      origin: 'http://evil.example',
    });
    expect(res.statusCode).toBe(403);
    const sneaky = await app.inject({
      method: 'POST',
      url: '/api/demo',
      headers: { host: HOST, cookie, 'sec-fetch-site': 'cross-site' },
    });
    expect(sneaky.statusCode).toBe(403);
    expect((await services.settings.get()).mcpSendEnabled).toBe(false);
  });

  it('signs out, then needs the password and a code again', async () => {
    expect((await call('POST', '/api/auth/logout', { cookie })).statusCode).toBe(200);
    expect((await call('GET', '/api/accounts', { cookie })).statusCode).toBe(401);
    expect(
      (await call('POST', '/api/auth/login', { body: { password: 'nope nope nope' } })).statusCode,
    ).toBe(401);
    const login = await call('POST', '/api/auth/login', { body: { password: PASSWORD } });
    expect(login.json()).toMatchObject({ stage: 'second-factor' });
    cookie = cookieFrom(login);
    expect((await call('GET', '/api/accounts', { cookie })).statusCode).toBe(401);
    // Next 30-second step: the setup code's step was already used.
    const next = totpCode(secret, totpCounter(new Date(Date.now() + 30_000)));
    const verify = await call('POST', '/api/auth/totp/verify', { cookie, body: { code: next } });
    expect(verify.json()).toMatchObject({ stage: 'signed-in' });
    expect((await call('GET', '/api/accounts', { cookie })).statusCode).toBe(200);
  });

  it('shows a sign-in page in the OAuth popup when signed out', async () => {
    const res = await call('GET', '/api/oauth/callback/gmail?code=x&state=y');
    expect(res.statusCode).toBe(401);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.body).toContain('Sign in to EmailBucket first');
  });

  it('sends headers that keep the app out of other sites’ frames', async () => {
    const res = await call('GET', '/api/health');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['cache-control']).toBe('no-store');
  });
});
