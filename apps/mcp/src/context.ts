import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pino } from 'pino';
import { loadConfig, loadOrCreateMasterKey, type AppConfig } from '@emailbucket/core';
import { createDb, runMigrations, waitForDatabase } from '@emailbucket/db';
import { createProviderRegistry } from '@emailbucket/providers';
import { createServices, type Services } from '@emailbucket/services';

export interface McpContext {
  config: AppConfig;
  services: Services;
  logger: pino.Logger;
  close(): Promise<void>;
}

/**
 * Connects to the same database and master key as the server. Logs go to
 * stderr: in stdio mode, stdout carries the MCP protocol.
 */
export async function createContext(): Promise<McpContext> {
  const config = loadConfig(process.env, dirname(fileURLToPath(import.meta.url)));
  const logger = pino({ level: config.logLevel, base: { app: 'mcp' } }, pino.destination(2));
  await waitForDatabase(config.databaseUrl, 30_000);
  await runMigrations(config.databaseUrl);
  // Never create a key here: a new key couldn't decrypt the server's tokens.
  const key = loadOrCreateMasterKey(config.dataDir, process.env, { create: false });
  const { db, close } = createDb(config.databaseUrl);
  const services = createServices({
    db,
    registry: createProviderRegistry(),
    masterKey: key.key,
    logger,
    publicUrl: config.publicUrl,
  });
  return { config, services, logger, close };
}
