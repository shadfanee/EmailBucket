import { generateMasterKey, ProviderRegistry, type EmailProvider } from '@emailbucket/core';
import { createTestDb } from '@emailbucket/db/testing';
import { demoProvider, DEMO_PERSONAS } from '@emailbucket/provider-demo';
import { createServices, type Services } from './index.js';
import { silentLogger } from './deps.js';

/** Services backed by an in-process Postgres and the demo provider. For tests. */
export async function createTestServices(
  extraProviders: EmailProvider[] = [],
): Promise<Services & { close(): Promise<void> }> {
  const handle = await createTestDb();
  const registry = new ProviderRegistry().register(demoProvider);
  for (const p of extraProviders) registry.register(p);
  const services = createServices({
    db: handle.db,
    registry,
    masterKey: generateMasterKey(),
    logger: silentLogger,
    publicUrl: 'http://localhost:8080',
  });
  return { ...services, close: handle.close };
}

/** Seeds the two demo accounts and syncs them. */
export async function seedDemo(services: Services) {
  const rows = await services.accounts.seedDemo(DEMO_PERSONAS);
  for (const row of rows) await services.sync.syncAccount(row.id);
  return services.accounts.list();
}
