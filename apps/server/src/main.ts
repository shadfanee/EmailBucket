import { pino } from 'pino';
import { loadConfig, loadOrCreateMasterKey, findRepoRoot } from '@emailbucket/core';
import { createDb, runMigrations, waitForDatabase } from '@emailbucket/db';
import { createProviderRegistry } from '@emailbucket/providers';
import { createServices } from '@emailbucket/services';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const config = loadConfig(process.env, scriptDir);
const repoRoot = findRepoRoot() ?? findRepoRoot(scriptDir);
const logger = pino({
  level: config.logLevel,
  // Defense in depth: tokens and secrets should never reach the logger, but strip them if they do.
  redact: {
    paths: [
      '*.authorization',
      '*.token',
      '*.refreshToken',
      '*.accessToken',
      '*.clientSecret',
      '*.bodyHtml',
      '*.bodyText',
    ],
    remove: true,
  },
});

async function main() {
  await waitForDatabase(config.databaseUrl);
  await runMigrations(config.databaseUrl);
  const keyInfo = loadOrCreateMasterKey(config.dataDir);
  if (keyInfo.created)
    logger.info({ path: keyInfo.source }, 'generated a new master encryption key');
  const { db, close } = createDb(config.databaseUrl);

  const services = createServices({
    db,
    registry: createProviderRegistry(),
    masterKey: keyInfo.key,
    logger,
    publicUrl: config.publicUrl,
  });

  const webDistDir =
    config.webDistDir ??
    (repoRoot && existsSync(join(repoRoot, 'apps/web/dist'))
      ? join(repoRoot, 'apps/web/dist')
      : null);

  const app = await buildApp({
    services,
    publicUrl: config.publicUrl,
    allowedHosts: config.allowedHosts,
    webDistDir,
    masterKeyInfo: { source: keyInfo.source, created: keyInfo.created },
    mcp: {
      httpUrl: process.env.MCP_PUBLIC_URL ?? `http://localhost:${config.mcpPort}/mcp`,
      runningInDocker: process.env.RUNNING_IN_DOCKER === '1',
      repoRoot,
    },
    logger,
  });

  const setupCode = await services.auth.ensureSetupCode();
  if (setupCode) {
    // Shown only here, so only someone who can read this machine's logs can set the password.
    // Plain text on stderr as well as the JSON log line, so it's readable in `docker compose logs`.
    logger.warn('no sign-in password is set yet: the setup code is printed below');
    const row = (text: string) => `  │  ${text.padEnd(56)}│`;
    process.stderr.write(
      [
        '',
        `  ┌${'─'.repeat(58)}┐`,
        row('EmailBucket has no sign-in password yet.'),
        row(`Open ${config.publicUrl}`),
        row(`and enter this setup code:  ${setupCode}`),
        row('(A new code is made each time the server starts.)'),
        `  └${'─'.repeat(58)}┘`,
        '',
        '',
      ].join('\n'),
    );
  }

  await services.sync.start();
  await app.listen({ host: config.host, port: config.port });
  logger.info(`EmailBucket is running at ${config.publicUrl}`);

  const shutdown = async () => {
    services.sync.stop();
    await app.close();
    await close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err: unknown) => {
  logger.fatal(
    { err: err instanceof Error ? err.message : String(err) },
    'failed to start EmailBucket',
  );
  process.exit(1);
});
