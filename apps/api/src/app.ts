import { publicSpec } from './spec.js';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { deliveryQueueName, healthSchema, mailQueueName } from '@quill/shared';
import { sql } from 'drizzle-orm';
import Fastify, { LogController } from 'fastify';
import type { FastifyError } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import { authRoutes } from './auth/routes.js';
import { createSessionAuth } from './auth/session.js';
import { MailProblem } from './mail/problem.js';
import { mailRoutes } from './mail/routes.js';
import { connectDatabase } from '@quill/mail-store';

export function createApp(config: {
  databaseUrl: string;
  redisUrl: string;
  encryptionKey: Buffer;
  allowLocalMail: boolean;
  appOrigin: string;
  sessionSecret: string;
  specOnly?: boolean;
}) {
  const app = Fastify({
    bodyLimit: 16 * 1024,
    logController: new LogController({ disableRequestLogging: true }),
    logger: !config.specOnly,
  });
  const { db, close } = connectDatabase(config.databaseUrl);
  const connection = config.specOnly
    ? undefined
    : new Redis(config.redisUrl, {
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        connectTimeout: 3000,
        commandTimeout: 3000,
      });
  connection?.on('error', () => app.log.warn('Redis connection unavailable'));
  const queue = connection
    ? new Queue(mailQueueName, { connection })
    : undefined;
  const deliveryQueue = connection
    ? new Queue(deliveryQueueName, { connection })
    : undefined;
  queue?.on('error', () => app.log.warn('Mailbox queue connection error'));
  deliveryQueue?.on('error', () =>
    app.log.warn('Delivery queue connection error'),
  );
  const unavailable = async () => {
    throw new Error('Queue unavailable');
  };
  const inertQueue = { add: unavailable, remove: unavailable };
  const auth = createSessionAuth(db, config.appOrigin, config.sessionSecret);
  app.addHook('onClose', async () => {
    await Promise.all([queue?.close(), deliveryQueue?.close()]);
    connection?.disconnect();
    await close();
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler<FastifyError>((error, request, reply) => {
    if (error instanceof MailProblem)
      return reply.code(error.statusCode).send({ message: error.message });
    const status = error.statusCode ?? 500;
    if (status >= 500) {
      request.log.error(
        { requestId: request.id, code: error.code },
        'Request failed',
      );
      return reply
        .code(500)
        .send({ message: 'Something went wrong. Try again.' });
    }
    const message =
      status === 429
        ? 'Too many attempts. Try again in a minute.'
        : error.validation
          ? 'Some fields are missing or invalid.'
          : 'The request could not be accepted.';
    return reply.code(status).send({ message });
  });

  app.register(cookie);
  if (connection)
    app.register(rateLimit, {
      global: true,
      hook: 'preHandler',
      max: 600,
      timeWindow: '1 minute',
      redis: connection,
      skipOnError: true,
      keyGenerator: (request) => {
        const token = request.cookies?.[auth.cookieName];
        return token && /^[A-Za-z0-9_-]{43}$/.test(token)
          ? auth.digest(token)
          : request.ip;
      },
    });
  app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'Quill API', version: '1.0.0' },
      servers: [{ url: '/api' }],
      components: {
        securitySchemes: {
          quillSession: { type: 'apiKey', in: 'cookie', name: auth.cookieName },
        },
      },
      security: [{ quillSession: [] }],
    },
    transform: jsonSchemaTransform,
  });
  app.register(async (routes) => {
    routes.get(
      '/health',
      { schema: { response: { 200: healthSchema, 503: healthSchema } } },
      async (_request, reply) => {
        try {
          await db.execute(sql`select 1`);
          return reply.code(200).send({ status: 'ok' });
        } catch {
          return reply.code(503).send({ status: 'unavailable' });
        }
      },
    );
    routes.get('/openapi.json', { schema: { hide: true } }, async () =>
      publicSpec(routes.swagger()),
    );
    routes.register(authRoutes, {
      prefix: '/auth',
      db,
      auth,
    });
    routes.register(mailRoutes, {
      prefix: '/mail',
      auth,
      db,
      redis: connection,
      appOrigin: config.appOrigin,
      queue: queue ?? inertQueue,
      deliveryQueue: deliveryQueue ?? inertQueue,
      encryptionKey: config.encryptionKey,
      allowLocalMail: config.allowLocalMail,
    });
  });
  return app;
}
