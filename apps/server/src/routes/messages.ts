import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { FOLDERS } from '@emailbucket/core';
import { toDetail } from '@emailbucket/services';
import type { SendResultDto } from '@emailbucket/core/api';
import type { AppOptions } from '../app.js';

const listQuery = z.object({
  account: z.string().optional(),
  folder: z.enum([...FOLDERS, 'all']).optional(),
  q: z.string().max(200).optional(),
  unread: z.enum(['1', 'true']).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const sendBody = z.object({
  fromAccountId: z.string(),
  to: z.array(z.string()).min(1).max(100),
  cc: z.array(z.string()).max(100).optional(),
  bcc: z.array(z.string()).max(100).optional(),
  subject: z.string().max(998),
  body: z.string().max(2_000_000),
  bodyFormat: z.enum(['text', 'html']).optional(),
  replyToMessageId: z.string().optional(),
});

export async function messageRoutes(app: FastifyInstance, { services }: AppOptions) {
  app.get('/messages', async (req) => {
    const q = listQuery.parse(req.query);
    return services.messages.list({
      ...(q.account && q.account !== 'all'
        ? { accountId: (await services.accounts.get(q.account)).id }
        : {}),
      folder: q.folder ?? 'inbox',
      ...(q.q ? { search: q.q } : {}),
      unreadOnly: Boolean(q.unread),
      cursor: q.cursor ?? null,
      limit: q.limit ?? 50,
    });
  });

  app.get('/counts', async () => services.messages.counts());

  app.get<{ Params: { id: string } }>('/messages/:id', async (req) =>
    toDetail(await services.messages.get(req.params.id)),
  );

  app.post('/messages/actions', async (req) => {
    const body = z
      .object({
        ids: z.array(z.string()).min(1).max(500),
        action: z.enum(['read', 'unread', 'archive', 'trash']),
      })
      .parse(req.body);
    return services.messages.applyAction(body.ids, body.action);
  });

  app.get<{ Params: { id: string; attachmentId: string } }>(
    '/messages/:id/attachments/:attachmentId',
    async (req, reply) => {
      const message = await services.messages.get(req.params.id);
      const meta = message.attachments.find((a) => a.id === req.params.attachmentId);
      if (!meta) return reply.code(404).send({ error: 'Attachment not found' });
      const account = await services.accounts.get(message.accountId);
      const { provider, session } = await services.accounts.createSession(account);
      if (!provider.getAttachment)
        return reply
          .code(501)
          .send({ error: `${provider.displayName} does not support attachment downloads` });
      const file = await provider.getAttachment(session, message.providerMessageId, meta.id);
      const filename = (file.filename || meta.filename || 'attachment').replace(/["\r\n]/g, '');
      return reply
        .header('content-type', 'application/octet-stream')
        .header(
          'content-disposition',
          `attachment; filename="${filename.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        )
        .header('x-content-type-options', 'nosniff')
        .send(Buffer.from(file.data));
    },
  );

  app.post('/send', async (req): Promise<SendResultDto> => {
    const body = sendBody.parse(req.body);
    const result = await services.send.send({
      fromAccount: body.fromAccountId,
      to: body.to,
      cc: body.cc ?? [],
      bcc: body.bcc ?? [],
      subject: body.subject,
      body: body.body,
      bodyFormat: body.bodyFormat ?? 'text',
      ...(body.replyToMessageId ? { replyToMessageId: body.replyToMessageId } : {}),
      source: 'ui',
    });
    return {
      auditId: result.auditId,
      providerMessageId: result.providerMessageId,
      account: { id: result.account.id, email: result.account.email },
    };
  });
}
