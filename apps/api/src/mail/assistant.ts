import {
  applyAssistantAction,
  AssistantProblem,
  assistantBoard,
  getUnsubscribeLink,
} from '@quill/mail-store/assistant';
import type { Database } from '@quill/mail-store';
import {
  assistantActionSchema,
  assistantBoardSchema,
  errorSchema,
  okSchema,
  unsubscribeResponseSchema,
} from '@quill/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { MailProblem } from './problem.js';

export const assistantRoutes: FastifyPluginAsyncZod<{ db: Database }> = async (
  app,
  { db },
) => {
  const errors = {
    400: errorSchema,
    401: errorSchema,
    403: errorSchema,
    404: errorSchema,
    409: errorSchema,
    422: errorSchema,
    429: errorSchema,
  };
  app.get(
    '/',
    { schema: { response: { 200: assistantBoardSchema, ...errors } } },
    async ({ quillUserId }) => assistantBoard(db, quillUserId),
  );
  app.post(
    '/actions',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
          keyGenerator: (request) => request.quillUserId,
        },
      },
      schema: {
        body: assistantActionSchema,
        response: { 200: okSchema, ...errors },
      },
    },
    async ({ quillUserId, body }) => {
      try {
        return await applyAssistantAction(db, quillUserId, body);
      } catch (error) {
        if (error instanceof AssistantProblem)
          throw new MailProblem(error.statusCode, error.message);
        throw error;
      }
    },
  );
  app.get(
    '/subscriptions/:id',
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        response: { 200: unsubscribeResponseSchema, ...errors },
      },
    },
    async ({ quillUserId, params }) => {
      try {
        return await getUnsubscribeLink(db, quillUserId, params.id);
      } catch (error) {
        if (error instanceof AssistantProblem)
          throw new MailProblem(error.statusCode, error.message);
        throw error;
      }
    },
  );
};
