import {
  aiControl,
  ownedAiJob,
  saveAiSettings,
  submitAi,
} from '@quill/mail-store/ai';
import type { Database } from '@quill/mail-store';
import {
  aiControlSchema,
  aiJobSchema,
  aiRequestSchema,
  aiSettingsSchema,
  errorSchema,
} from '@quill/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

export const aiRoutes: FastifyPluginAsyncZod<{ db: Database }> = async (
  app,
  { db },
) => {
  const errors = { 400: errorSchema, 401: errorSchema, 403: errorSchema };
  app.get(
    '/settings',
    { schema: { response: { 200: aiControlSchema, ...errors } } },
    async ({ quillUserId }) => aiControl(db, quillUserId),
  );
  app.put(
    '/settings',
    {
      schema: {
        body: aiSettingsSchema,
        response: { 200: aiControlSchema, ...errors },
      },
    },
    async ({ quillUserId, body }) => {
      await saveAiSettings(db, quillUserId, body);
      return aiControl(db, quillUserId);
    },
  );
  app.post(
    '/jobs',
    {
      config: {
        rateLimit: {
          max: 12,
          timeWindow: '1 minute',
          keyGenerator: (request) => request.quillUserId || request.ip,
        },
      },
      schema: {
        body: aiRequestSchema,
        response: {
          200: aiJobSchema,
          ...errors,
          422: errorSchema,
          429: errorSchema,
        },
      },
    },
    async ({ quillUserId, body }, reply) => {
      const result = await submitAi(db, quillUserId, body);
      if (!result.job) return reply.code(422).send({ message: result.reason });
      return reply.code(200).send(result.job);
    },
  );
  app.get(
    '/jobs/:id',
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        response: { 200: aiJobSchema, ...errors, 404: errorSchema },
      },
    },
    async ({ quillUserId, params }, reply) => {
      const job = await ownedAiJob(db, quillUserId, params.id);
      if (!job)
        return reply.code(404).send({ message: 'AI result not found.' });
      return reply.code(200).send(job);
    },
  );
};
