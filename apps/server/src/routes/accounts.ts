import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppOptions } from '../app.js';

const patchSchema = z
  .object({
    displayName: z.string().max(64),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    syncPaused: z.boolean(),
  })
  .partial()
  .strict();

export async function accountRoutes(app: FastifyInstance, { services }: AppOptions) {
  app.get('/accounts', async () =>
    (await services.accounts.list()).map((a) => services.accounts.toDto(a)),
  );

  app.post('/accounts/connect', async (req) => {
    const { providerId } = z.object({ providerId: z.string() }).parse(req.body);
    return { authUrl: await services.accounts.startOAuth(providerId) };
  });

  app.post<{ Params: { id: string } }>('/accounts/:id/reauth', async (req) => {
    const account = await services.accounts.get(req.params.id);
    return { authUrl: await services.accounts.startOAuth(account.providerId, account.id) };
  });

  app.patch<{ Params: { id: string } }>('/accounts/:id', async (req) => {
    const row = await services.accounts.update(req.params.id, patchSchema.parse(req.body));
    return services.accounts.toDto(row);
  });

  app.put('/accounts/order', async (req) => {
    const { ids } = z.object({ ids: z.array(z.string()).max(100) }).parse(req.body);
    for (const [position, id] of ids.entries()) await services.accounts.update(id, { position });
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/accounts/:id', async (req) => {
    await services.accounts.remove(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/accounts/:id/sync', async (req) => {
    const account = await services.accounts.get(req.params.id);
    // Fire and forget; the UI polls account status.
    void services.sync.syncAccount(account.id);
    return { ok: true };
  });
}
