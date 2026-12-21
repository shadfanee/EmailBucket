import type { FastifyInstance } from 'fastify';
import type { AppOptions } from '../app.js';
import { systemRoutes } from './system.js';
import { providerRoutes } from './providers.js';
import { accountRoutes } from './accounts.js';
import { oauthRoutes } from './oauth.js';
import { messageRoutes } from './messages.js';
import { mcpRoutes } from './mcp.js';
import { authRoutes } from './auth.js';

export async function registerRoutes(app: FastifyInstance, options: AppOptions): Promise<void> {
  await app.register(authRoutes, options);
  await app.register(systemRoutes, options);
  await app.register(providerRoutes, options);
  await app.register(accountRoutes, options);
  await app.register(oauthRoutes, options);
  await app.register(messageRoutes, options);
  await app.register(mcpRoutes, options);
}
