import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Services } from '@emailbucket/services';
import type { Logger } from '@emailbucket/core';
import { createContext } from './context.js';
import { createMcpServer } from './tools.js';

const MAX_BODY = 1024 * 1024;

function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error('Request body too large');
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? (JSON.parse(text) as unknown) : undefined;
}

export interface HttpOptions {
  services: Services;
  logger: Logger;
  allowedHosts: string[];
}

/**
 * Streamable HTTP endpoint at /mcp. Stateless: each request gets a fresh
 * server + transport. Every request needs a bearer token from Settings → MCP.
 */
export function createHttpHandler({ services, logger, allowedHosts }: HttpOptions) {
  const hosts = new Set(['localhost', '127.0.0.1', '[::1]', ...allowedHosts]);
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const host = (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
    if (!hosts.has(host)) return send(res, 421, { error: 'Unexpected Host header' });

    if (url.pathname === '/health') return send(res, 200, { ok: true });
    if (url.pathname !== '/mcp') return send(res, 404, { error: 'Not found' });

    const auth = req.headers.authorization ?? '';
    const token = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim();
    if (!token || !(await services.mcpTokens.verify(token))) {
      return send(
        res,
        401,
        {
          jsonrpc: '2.0',
          error: {
            code: -32001,
            message: 'Missing or invalid bearer token. Create one in EmailBucket → Settings → MCP.',
          },
          id: null,
        },
        { 'www-authenticate': 'Bearer realm="emailbucket"' },
      );
    }

    if (req.method !== 'POST') {
      // Stateless mode: no server-initiated streams or sessions.
      return send(
        res,
        405,
        { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null },
        { allow: 'POST' },
      );
    }

    let body: unknown;
    try {
      body = await readBody(req);
    } catch (err) {
      return send(res, 400, {
        jsonrpc: '2.0',
        error: { code: -32700, message: err instanceof Error ? err.message : 'Parse error' },
        id: null,
      });
    }

    const server = createMcpServer(services, { logger });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      logger.error({ err: err instanceof Error ? err.message : String(err) }, 'MCP request failed');
      if (!res.headersSent)
        send(res, 500, {
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal error' },
          id: null,
        });
    }
  };
}

async function main() {
  const ctx = await createContext();
  const handler = createHttpHandler({
    services: ctx.services,
    logger: ctx.logger,
    allowedHosts: ctx.config.allowedHosts,
  });
  const server = createServer((req, res) => void handler(req, res));
  server.listen(ctx.config.mcpPort, ctx.config.host, () => {
    ctx.logger.info(
      `EmailBucket MCP (Streamable HTTP) listening on http://${ctx.config.host}:${ctx.config.mcpPort}/mcp`,
    );
  });
  const shutdown = () => {
    server.close();
    void ctx.close().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && /http\.(ts|js)$/.test(process.argv[1])) {
  main().catch((err: unknown) => {
    console.error('EmailBucket MCP failed to start:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
