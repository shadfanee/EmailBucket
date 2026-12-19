import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createContext } from './context.js';
import { createMcpServer } from './tools.js';

try {
  const ctx = await createContext();
  const server = createMcpServer(ctx.services, { logger: ctx.logger });
  await server.connect(new StdioServerTransport());
  ctx.logger.info('EmailBucket MCP server running on stdio');
  const shutdown = async () => {
    await server.close();
    await ctx.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  process.stdin.on('close', () => void shutdown());
} catch (err) {
  console.error('EmailBucket MCP failed to start:', err instanceof Error ? err.message : err);
  process.exit(1);
}
