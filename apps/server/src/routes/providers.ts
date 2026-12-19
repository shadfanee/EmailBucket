import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppOptions } from '../app.js';

export async function providerRoutes(app: FastifyInstance, { services }: AppOptions) {
  app.get('/providers', async () => services.providers.listDescribed());

  app.put<{ Params: { id: string } }>('/providers/:id/credentials', async (req) => {
    const values = z.record(z.string(), z.string().max(4096)).parse(req.body);
    return services.providers.save(req.params.id, values);
  });

  app.delete<{ Params: { id: string } }>('/providers/:id/credentials', async (req) => {
    services.deps.registry.get(req.params.id);
    await services.providers.clear(req.params.id);
    return { ok: true };
  });
}
