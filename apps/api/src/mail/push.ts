import { createHmac, randomUUID } from 'node:crypto';
import { sealSecret } from '@quill/email-providers';
import type { Database } from '@quill/mail-store';
import { pushDevices } from '@quill/mail-store/schema';
import { errorSchema, okSchema, pushDeviceSchema } from '@quill/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

export const pushRoutes: FastifyPluginAsyncZod<{
  db: Database;
  key: Buffer;
}> = async (app, { db, key }) => {
  const errors = {
    400: errorSchema,
    401: errorSchema,
    403: errorSchema,
    404: errorSchema,
    422: errorSchema,
    429: errorSchema,
  };
  const options = {
    rateLimit: {
      max: 20,
      timeWindow: '1 minute',
      keyGenerator: (request: { quillUserId: string }) => request.quillUserId,
    },
  };
  app.put(
    '/',
    {
      config: options,
      schema: {
        body: pushDeviceSchema,
        response: { 200: z.object({ id: z.uuid() }), ...errors },
      },
    },
    async ({ quillUserId, body }, reply) => {
      const fingerprint = createHmac('sha256', key)
        .update('quill-apns:' + body.token)
        .digest('hex');
      const device = await db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${quillUserId}, 488))`,
        );
        const identity = and(
          eq(pushDevices.userId, quillUserId),
          eq(pushDevices.fingerprint, fingerprint),
          eq(pushDevices.environment, body.environment),
        );
        const [prior] = await tx
          .select({ id: pushDevices.id })
          .from(pushDevices)
          .where(identity);
        if (prior) {
          await tx
            .update(pushDevices)
            .set({ updatedAt: new Date() })
            .where(identity);
          return prior;
        }
        const existing = await tx
          .select({ id: pushDevices.id })
          .from(pushDevices)
          .where(eq(pushDevices.userId, quillUserId))
          .limit(12);
        if (existing.length >= 12) return undefined;
        const id = randomUUID();
        await tx.insert(pushDevices).values({
          id,
          userId: quillUserId,
          environment: body.environment,
          fingerprint,
          sealedToken: sealSecret(body.token, key, `apns:${quillUserId}:${id}`),
        });
        return { id };
      });
      return (
        device ??
        reply.code(422).send({ message: 'Device registration limit reached.' })
      );
    },
  );
  app.delete(
    '/:id',
    {
      config: options,
      schema: {
        params: z.object({ id: z.uuid() }),
        response: { 200: okSchema, ...errors },
      },
    },
    async ({ quillUserId, params }, reply) => {
      const [removed] = await db
        .delete(pushDevices)
        .where(
          and(
            eq(pushDevices.userId, quillUserId),
            eq(pushDevices.id, params.id),
          ),
        )
        .returning({ id: pushDevices.id });
      return removed
        ? { ok: true as const }
        : reply.code(404).send({ message: 'Device not found.' });
    },
  );
};
