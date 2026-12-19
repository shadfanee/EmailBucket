import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { McpInfoDto } from '@emailbucket/core/api';
import type { AppOptions } from '../app.js';

export async function mcpRoutes(app: FastifyInstance, { services, mcp }: AppOptions) {
  app.get('/mcp/info', async (): Promise<McpInfoDto> => {
    const settings = await services.settings.get();
    return {
      httpUrl: mcp.httpUrl,
      sendEnabled: settings.mcpSendEnabled,
      repoRoot: mcp.repoRoot,
      runningInDocker: mcp.runningInDocker,
    };
  });

  app.get('/mcp/tokens', async () => services.mcpTokens.list());

  app.post('/mcp/tokens', async (req) => {
    const { name } = z.object({ name: z.string().max(64) }).parse(req.body);
    return services.mcpTokens.create(name);
  });

  app.delete<{ Params: { id: string } }>('/mcp/tokens/:id', async (req) => {
    await services.mcpTokens.revoke(req.params.id);
    return { ok: true };
  });
}
