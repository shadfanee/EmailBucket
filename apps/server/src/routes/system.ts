import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SetupDto } from '@emailbucket/core/api';
import { DEMO_PERSONAS } from '@emailbucket/provider-demo';
import type { AppOptions } from '../app.js';

const settingsPatch = z
  .object({
    pollIntervalSec: z.number().int(),
    initialSyncDays: z.number().int(),
    timezone: z.string().max(64).nullable(),
    mcpSendEnabled: z.boolean(),
  })
  .partial()
  .strict();

export async function systemRoutes(app: FastifyInstance, { services, masterKeyInfo }: AppOptions) {
  app.get('/health', async () => ({ ok: true }));

  app.get('/setup', async (): Promise<SetupDto> => {
    const settings = await services.settings.get();
    return {
      firstRun: !settings.setupCompleted,
      masterKeySource: masterKeyInfo.source,
      masterKeyCreated: masterKeyInfo.created,
    };
  });

  app.post('/setup/complete', async (req) => {
    const body = z
      .object({
        timezone: z.string().max(64).nullable().optional(),
        loadDemo: z.boolean().optional(),
      })
      .parse(req.body ?? {});
    await services.settings.update({
      setupCompleted: true,
      ...(body.timezone !== undefined ? { timezone: body.timezone } : {}),
    });
    if (body.loadDemo) await seedDemo();
    return { ok: true };
  });

  app.get('/settings', async () => services.settings.toDto());
  app.put('/settings', async (req) => {
    await services.settings.update(settingsPatch.parse(req.body));
    return services.settings.toDto();
  });

  async function seedDemo() {
    const rows = await services.accounts.seedDemo(DEMO_PERSONAS);
    await Promise.all(rows.map((r) => services.sync.syncAccount(r.id)));
    return rows.length;
  }

  app.post('/demo', async () => ({ added: await seedDemo() }));
  app.delete('/demo', async () => ({ removed: await services.accounts.removeDemo() }));

  app.get('/audit', async () => services.audit.list(200));
}
