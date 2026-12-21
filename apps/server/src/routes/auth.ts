import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { AuthError, SESSION_MAX_MS, type AuthenticatedSession } from '@emailbucket/services';
import type { AppOptions } from '../app.js';
import { clearSessionCookie, readCookie, SESSION_COOKIE, setSessionCookie } from '../auth.js';

const password = z.string().min(1).max(1024);
const code = z.string().min(1).max(64);
// WebAuthn responses are checked by the library; here only their outer shape.
const webauthnResponse = z
  .object({ id: z.string().max(1024), response: z.object({}).passthrough() })
  .passthrough();

function meta(req: FastifyRequest) {
  return { userAgent: req.headers['user-agent'], ip: req.ip };
}

function requireSession(req: FastifyRequest): AuthenticatedSession {
  if (!req.auth) throw new AuthError('Sign in with your password first');
  return req.auth;
}

function requireVerified(req: FastifyRequest): AuthenticatedSession {
  if (!req.auth?.verified) throw new AuthError('Sign in to EmailBucket');
  return req.auth;
}

export async function authRoutes(app: FastifyInstance, { services, publicUrl }: AppOptions) {
  const secure = publicUrl.startsWith('https://');
  const maxAge = Math.floor(SESSION_MAX_MS / 1000);
  const auth = services.auth;

  app.get('/auth/status', async (req) => auth.status(req.auth));

  app.post('/auth/setup', async (req, reply) => {
    const body = z.object({ setupCode: code, password }).parse(req.body);
    const { token } = await auth.setup(body.setupCode, body.password, meta(req));
    setSessionCookie(reply, token, secure, maxAge);
    return auth.status(await auth.authenticate(token));
  });

  app.post('/auth/login', async (req, reply) => {
    const body = z.object({ password }).parse(req.body);
    // A new sign-in replaces whatever session this browser had.
    await auth.logout(readCookie(req, SESSION_COOKIE));
    const { token } = await auth.login(body.password, meta(req));
    setSessionCookie(reply, token, secure, maxAge);
    return auth.status(await auth.authenticate(token));
  });

  app.post('/auth/totp/verify', async (req) => {
    const body = z.object({ code }).parse(req.body);
    const s = requireSession(req);
    await auth.verifyTotp(s, body.code);
    return auth.status(await auth.authenticate(readCookie(req, SESSION_COOKIE)));
  });

  app.post('/auth/recovery', async (req) => {
    const body = z.object({ code }).parse(req.body);
    const s = requireSession(req);
    const { left } = await auth.useRecoveryCode(s, body.code);
    return {
      ...(await auth.status(await auth.authenticate(readCookie(req, SESSION_COOKIE)))),
      recoveryCodesLeft: left,
    };
  });

  app.post('/auth/totp/begin', async (req) => {
    const body = z.object({ password: password.optional() }).parse(req.body ?? {});
    return auth.beginTotp(requireSession(req), body.password);
  });

  app.post('/auth/totp/confirm', async (req) => {
    const body = z.object({ code }).parse(req.body);
    return auth.confirmTotp(requireSession(req), body.code);
  });

  app.post('/auth/logout', async (req, reply) => {
    await auth.logout(readCookie(req, SESSION_COOKIE));
    clearSessionCookie(reply, secure);
    return { ok: true };
  });

  app.post('/auth/passkey/login/options', async () => auth.passkeyLoginOptions());

  app.post('/auth/passkey/login', async (req, reply) => {
    const body = webauthnResponse.parse(req.body) as unknown as AuthenticationResponseJSON;
    await auth.logout(readCookie(req, SESSION_COOKIE));
    const { token } = await auth.passkeyLogin(body, meta(req));
    setSessionCookie(reply, token, secure, maxAge);
    return auth.status(await auth.authenticate(token));
  });

  // ── Signed in only ──────────────────────────────────────────────────────

  app.get('/auth/security', async (req) => auth.security(requireVerified(req)));

  app.post('/auth/password', async (req) => {
    const body = z.object({ current: password, next: password }).parse(req.body);
    await auth.changePassword(requireVerified(req), body.current, body.next);
    return { ok: true };
  });

  app.post('/auth/recovery-codes', async (req) => {
    const body = z.object({ password }).parse(req.body);
    return auth.regenerateRecoveryCodes(requireVerified(req), body.password);
  });

  app.post('/auth/passkey/register/options', async (req) =>
    auth.passkeyRegisterOptions(requireVerified(req)),
  );

  app.post('/auth/passkey/register', async (req) => {
    const body = z
      .object({ name: z.string().max(64), credential: webauthnResponse })
      .parse(req.body);
    await auth.passkeyRegister(
      requireVerified(req),
      body.credential as unknown as RegistrationResponseJSON,
      body.name,
    );
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/auth/passkeys/:id/remove', async (req) => {
    const body = z.object({ password }).parse(req.body);
    await auth.removePasskey(requireVerified(req), req.params.id, body.password);
    return { ok: true };
  });

  app.post('/auth/sessions/others/revoke', async (req) => ({
    removed: await auth.logoutOthers(requireVerified(req).session),
  }));

  app.delete<{ Params: { id: string } }>('/auth/sessions/:id', async (req) => {
    await auth.revokeSession(requireVerified(req).session, req.params.id);
    return { ok: true };
  });
}
