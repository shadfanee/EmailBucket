import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthenticatedSession, Services } from '@emailbucket/services';

export const SESSION_COOKIE = 'eb_session';

declare module 'fastify' {
  interface FastifyRequest {
    /** The browser's session, if its cookie is valid (signed in or halfway). */
    auth: AuthenticatedSession | null;
  }
}

/** API routes that work without being signed in. Everything else needs a full sign-in. */
const PUBLIC_API = new Set([
  'GET /api/health',
  'GET /api/auth/status',
  'POST /api/auth/setup',
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'POST /api/auth/totp/verify',
  'POST /api/auth/recovery',
  'POST /api/auth/totp/begin',
  'POST /api/auth/totp/confirm',
  'POST /api/auth/passkey/login/options',
  'POST /api/auth/passkey/login',
  // Shows its own "sign in first" page; see routes/oauth.ts.
  'GET /api/oauth/callback/:provider',
]);

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function readCookie(req: FastifyRequest, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export function setSessionCookie(
  reply: FastifyReply,
  token: string,
  secure: boolean,
  maxAgeSec: number,
) {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    // Lax, not Strict: the OAuth popup comes back from Google or Microsoft as a
    // top-level navigation and must still be signed in. Unsafe requests from
    // other sites are refused by the Origin check below.
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (secure) parts.push('Secure');
  void reply.header('set-cookie', parts.join('; '));
}

export function clearSessionCookie(reply: FastifyReply, secure: boolean) {
  setSessionCookie(reply, '', secure, 0);
}

/**
 * True if a state-changing request comes from this app's own pages. Browsers
 * always send Origin on cross-site POST/PUT/PATCH/DELETE, and Sec-Fetch-Site
 * on all requests; clients without either (curl) aren't a browser being
 * tricked, and still need the session cookie.
 */
export function sameOrigin(req: FastifyRequest): boolean {
  const origin = req.headers.origin;
  if (origin) {
    if (origin === 'null') return false;
    try {
      return new URL(origin).host.toLowerCase() === (req.headers.host ?? '').toLowerCase();
    } catch {
      return false;
    }
  }
  const site = req.headers['sec-fetch-site'];
  return site === undefined || site === 'same-origin' || site === 'none';
}

export function registerAuthGuard(app: FastifyInstance, services: Services): void {
  app.decorateRequest('auth', null);

  app.addHook('onRequest', async (req, reply) => {
    // Pages: keep them out of other sites' frames.
    void reply.header('x-frame-options', 'DENY');
    void reply.header('content-security-policy', "frame-ancestors 'none'");
    void reply.header('referrer-policy', 'no-referrer');
    void reply.header('x-content-type-options', 'nosniff');

    if (!req.url.startsWith('/api/')) return;
    void reply.header('cache-control', 'no-store');

    if (!SAFE_METHODS.has(req.method) && !sameOrigin(req)) {
      req.log.warn({ origin: req.headers.origin }, 'refused a cross-site request');
      return reply.code(403).send({ error: 'Cross-site request refused', code: 'forbidden' });
    }

    req.auth = await services.auth.authenticate(readCookie(req, SESSION_COOKIE));
    const route = `${req.method} ${req.routeOptions.url ?? req.url.split('?')[0]}`;
    if (PUBLIC_API.has(route)) return;
    if (!req.auth?.verified) {
      return reply.code(401).send({ error: 'Sign in to EmailBucket', code: 'unauthenticated' });
    }
  });
}
