import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ZodError } from 'zod';
import {
  ProviderAuthError,
  ProviderError,
  ProviderNotConfiguredError,
  errorMessage,
} from '@emailbucket/core';
import { UserError, type Services } from '@emailbucket/services';
import { registerRoutes } from './routes/index.js';
import { registerAuthGuard } from './auth.js';

export interface AppOptions {
  services: Services;
  publicUrl: string;
  /** Extra accepted Host header values. localhost/127.0.0.1 are always allowed. */
  allowedHosts?: string[];
  webDistDir?: string | null;
  masterKeyInfo: { source: string; created: boolean };
  mcp: { httpUrl: string; runningInDocker: boolean; repoRoot: string | null };
  logger?: FastifyBaseLogger;
}

/** Strips query strings from logged URLs (OAuth callbacks carry codes). */
function safeUrl(url: string): string {
  const q = url.indexOf('?');
  return q === -1 ? url : url.slice(0, q) + '?…';
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    ...(options.logger ? { loggerInstance: options.logger } : { logger: false }),
    // Built-in request logs include query strings (OAuth codes); we log our own sanitized line instead.
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 10 * 1024 * 1024,
    trustProxy: false,
  });

  // DNS-rebinding protection: only answer to hosts we expect.
  const allowed = new Set(['localhost', '127.0.0.1', '[::1]', ...(options.allowedHosts ?? [])]);
  try {
    allowed.add(new URL(options.publicUrl).hostname.toLowerCase());
  } catch {
    // ignore malformed PUBLIC_URL
  }
  app.addHook('onRequest', async (req, reply) => {
    const host = (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
    if (!allowed.has(host)) {
      req.log.warn({ host }, 'rejected request with unexpected Host header');
      return reply.code(421).send({ error: 'Unexpected Host header' });
    }
  });

  // Sign-in: every API route except the sign-in ones needs a signed-in session.
  registerAuthGuard(app, options.services);

  app.addHook('onResponse', async (req, reply) => {
    if (req.url.startsWith('/api/')) {
      // Never log query strings (OAuth codes) or headers (tokens).
      req.log.debug(
        { method: req.method, url: safeUrl(req.url), status: reply.statusCode },
        'request',
      );
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return reply.code(400).send({
        error: first ? `${first.path.join('.') || 'input'}: ${first.message}` : 'Invalid input',
        code: 'validation',
      });
    }
    if (err instanceof UserError)
      return reply.code(err.status).send({ error: err.message, code: err.code });
    if (err instanceof ProviderNotConfiguredError)
      return reply.code(400).send({ error: err.message, code: 'not_configured' });
    if (err instanceof ProviderAuthError)
      return reply.code(401).send({ error: err.message, code: 'needs_reauth' });
    if (err instanceof ProviderError)
      return reply.code(502).send({ error: err.message, code: 'provider_error' });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: errorMessage(err), code: 'bad_request' });
    }
    req.log.error({ err: errorMessage(err), url: safeUrl(req.url) }, 'unhandled error');
    return reply
      .code(500)
      .send({ error: 'Something went wrong. Check the server logs.', code: 'internal' });
  });

  await app.register(async (api) => registerRoutes(api, options), { prefix: '/api' });

  const webDir = options.webDistDir;
  if (webDir && existsSync(join(webDir, 'index.html'))) {
    await app.register(fastifyStatic, { root: webDir, wildcard: false, index: ['index.html'] });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/')) {
        return reply.header('cache-control', 'no-cache').sendFile('index.html');
      }
      return reply.code(404).send({ error: 'Not found' });
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'Not found' }));
  }

  return app;
}
