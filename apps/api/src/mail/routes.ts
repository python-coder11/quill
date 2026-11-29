import { oauthRoutes } from './oauth.js';
import { pushRoutes } from './push.js';
import type { Redis } from 'ioredis';
import { assistantRoutes } from './assistant.js';
import { aiRoutes } from './ai.js';
import { archiveThread } from './actions.js';
import { composeRoutes } from './compose.js';
import { randomUUID } from 'node:crypto';
import {
  discoverSettings,
  imapProvider,
  sealCredentials,
} from '@quill/email-providers';
import { seedDemoMailbox } from '@quill/mail-store';
import type { Database } from '@quill/mail-store';
import { mailboxAccounts, trustedImageSenders } from '@quill/mail-store/schema';
import {
  connectMailboxSchema,
  discoveryResultSchema,
  discoverySchema,
  errorSchema,
  mailboxOverviewSchema,
  mailboxSchema,
  mailboxSyncJob,
  okSchema,
  senderImagePreferenceSchema,
  syncJobOptions,
  threadDetailSchema,
  threadPageSchema,
  threadQuerySchema,
} from '@quill/shared';
import type { Queue } from 'bullmq';
import { and, eq, ne, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { SessionAuth } from '../auth/session.js';
import {
  listThreads,
  mailboxColumns,
  mailboxOverview,
  publicMailbox,
  threadDetail,
} from './read.js';

declare module 'fastify' {
  interface FastifyRequest {
    quillUserId: string;
  }
}

interface Options {
  auth: SessionAuth;
  redis?: Redis;
  appOrigin: string;
  db: Database;
  queue: Pick<Queue, 'add' | 'remove'>;
  deliveryQueue: Pick<Queue, 'add' | 'remove'>;
  encryptionKey: Buffer;
  allowLocalMail: boolean;
}

const commonErrors = { 400: errorSchema, 401: errorSchema, 403: errorSchema };
const mailboxIdSchema = z.object({ mailboxId: z.uuid() });
const threadIdSchema = z.object({ threadId: z.uuid() });

export const mailRoutes: FastifyPluginAsyncZod<Options> = async (
  app,
  {
    auth,
    db,
    queue,
    deliveryQueue,
    encryptionKey,
    allowLocalMail,
    redis,
    appOrigin,
  },
) => {
  app.decorateRequest('quillUserId', '');
  const streams = new Set<() => void>();
  const streamOwners = new Map<string, number>();
  const snapshots = new Map<
    string,
    Promise<Awaited<ReturnType<typeof mailboxOverview>>>
  >();
  function overview(userId: string) {
    const pending = snapshots.get(userId);
    if (pending) return pending;
    const loading = mailboxOverview(db, userId).finally(() =>
      snapshots.delete(userId),
    );
    snapshots.set(userId, loading);
    return loading;
  }
  app.addHook('preClose', async () => {
    for (const disconnect of streams) disconnect();
  });
  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!auth.allowedOrigin(request))
      return reply
        .code(403)
        .send({ message: 'Request origin is not allowed.' });
    const user = await auth.accountFor(request);
    if (!user) return reply.code(401).send({ message: 'Sign in to continue.' });
    request.quillUserId = user.id;
  });

  app.register(aiRoutes, { prefix: '/ai', db });
  app.register(assistantRoutes, { prefix: '/assistant', db });

  app.register(composeRoutes, {
    db,
    queue: deliveryQueue,
    encryptionKey,
    allowLocalMail,
  });

  async function enqueue(mailboxId: string, userId: string) {
    await db
      .update(mailboxAccounts)
      .set({ syncRequestedAt: sql`clock_timestamp()` })
      .where(
        and(
          eq(mailboxAccounts.id, mailboxId),
          eq(mailboxAccounts.userId, userId),
        ),
      );
    await queue.add(mailboxSyncJob, { mailboxId }, syncJobOptions(mailboxId));
  }

  app.register(oauthRoutes, {
    prefix: '/oauth',
    auth,
    db,
    redis,
    appOrigin,
    encryptionKey,
    enqueue,
  });
  app.register(pushRoutes, { prefix: '/devices', db, key: encryptionKey });

  app.get(
    '/accounts',
    { schema: { response: { 200: mailboxOverviewSchema, ...commonErrors } } },
    async (request) => overview(request.quillUserId),
  );

  app.get(
    '/discover',
    {
      schema: {
        querystring: discoverySchema,
        response: { 200: discoveryResultSchema, ...commonErrors },
      },
    },
    async (request, reply) =>
      reply.code(200).send(discoverSettings(request.query.email)),
  );

  app.post(
    '/accounts/connect',
    {
      config: {
        rateLimit: {
          max: 6,
          timeWindow: '1 minute',
          keyGenerator: (request) => request.quillUserId || request.ip,
        },
      },
      schema: {
        body: connectMailboxSchema,
        response: {
          201: mailboxSchema,
          ...commonErrors,
          409: errorSchema,
          422: errorSchema,
          429: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const credentials = request.body;
      const ownedMailbox = and(
        eq(mailboxAccounts.userId, request.quillUserId),
        eq(mailboxAccounts.email, credentials.email),
        eq(mailboxAccounts.provider, 'imap'),
      );
      const [duplicate] = await db
        .select({ id: mailboxAccounts.id })
        .from(mailboxAccounts)
        .where(ownedMailbox)
        .limit(1);
      const duplicateError = { message: 'That mailbox is already connected.' };
      if (duplicate) return reply.code(409).send(duplicateError);

      try {
        await imapProvider(credentials, allowLocalMail).verify();
      } catch {
        return reply.code(422).send({
          message:
            'Could not verify the IMAP and SMTP connection. Check the servers, TLS settings, and mailbox password.',
        });
      }
      const id = randomUUID();
      const [account] = await db
        .insert(mailboxAccounts)
        .values({
          id,
          userId: request.quillUserId,
          email: credentials.email,
          provider: 'imap',
          encryptedCredentials: sealCredentials(credentials, encryptionKey, id),
        })
        .onConflictDoNothing()
        .returning(mailboxColumns);
      if (!account) return reply.code(409).send(duplicateError);

      // A persisted mailbox remains discoverable by the worker if Redis is temporarily unavailable.
      await enqueue(account.id, request.quillUserId).catch(() =>
        request.log.warn('Mailbox sync will be queued by the worker'),
      );
      return reply.code(201).send(publicMailbox(account));
    },
  );

  app.post(
    '/accounts/demo',
    { schema: { response: { 200: mailboxSchema, ...commonErrors } } },
    async (request) =>
      publicMailbox(await seedDemoMailbox(db, request.quillUserId)),
  );

  app.post(
    '/accounts/:mailboxId/sync',
    {
      config: {
        rateLimit: {
          max: 12,
          timeWindow: '1 minute',
          keyGenerator: (request) => request.quillUserId || request.ip,
        },
      },
      schema: {
        params: mailboxIdSchema,
        response: {
          200: okSchema,
          ...commonErrors,
          404: errorSchema,
          429: errorSchema,
          503: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const { mailboxId } = request.params;
      const [account] = await db
        .select({ id: mailboxAccounts.id })
        .from(mailboxAccounts)
        .where(
          and(
            eq(mailboxAccounts.id, mailboxId),
            eq(mailboxAccounts.userId, request.quillUserId),
            ne(mailboxAccounts.provider, 'demo'),
          ),
        )
        .limit(1);
      if (!account)
        return reply.code(404).send({ message: 'Mailbox not found.' });
      try {
        await enqueue(mailboxId, request.quillUserId);
        return reply.code(200).send({ ok: true });
      } catch {
        return reply.code(503).send({
          message: 'Sync is temporarily unavailable. Try again shortly.',
        });
      }
    },
  );

  app.delete(
    '/accounts/:mailboxId',
    {
      schema: {
        params: mailboxIdSchema,
        response: { 200: okSchema, ...commonErrors, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const [removed] = await db
        .delete(mailboxAccounts)
        .where(
          and(
            eq(mailboxAccounts.id, request.params.mailboxId),
            eq(mailboxAccounts.userId, request.quillUserId),
          ),
        )
        .returning({ id: mailboxAccounts.id });
      if (!removed)
        return reply.code(404).send({ message: 'Mailbox not found.' });
      return reply.code(200).send({ ok: true });
    },
  );

  app.get(
    '/threads',
    {
      schema: {
        querystring: threadQuerySchema,
        response: { 200: threadPageSchema, ...commonErrors },
      },
    },
    async (request) => listThreads(db, request.quillUserId, request.query),
  );

  app.get(
    '/threads/:threadId',
    {
      schema: {
        params: threadIdSchema,
        response: {
          200: threadDetailSchema,
          ...commonErrors,
          404: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const detail = await threadDetail(
        db,
        request.quillUserId,
        request.params.threadId,
      );
      if (!detail)
        return reply.code(404).send({ message: 'Thread not found.' });
      return reply.code(200).send(detail);
    },
  );

  app.post(
    '/threads/:threadId/archive',
    {
      schema: {
        params: threadIdSchema,
        response: {
          200: okSchema,
          ...commonErrors,
          404: errorSchema,
          409: errorSchema,
          503: errorSchema,
        },
      },
    },
    async (request) => {
      const account = await archiveThread(
        db,
        request.quillUserId,
        request.params.threadId,
        encryptionKey,
        allowLocalMail,
      );
      if (account.provider !== 'demo')
        await enqueue(account.id, request.quillUserId).catch(() => undefined);
      return { ok: true as const };
    },
  );

  app.put(
    '/image-preferences',
    {
      schema: {
        body: senderImagePreferenceSchema,
        response: { 200: okSchema, ...commonErrors },
      },
    },
    async (request) => {
      const { sender, trusted } = request.body;
      const userId = request.quillUserId;
      if (trusted)
        await db
          .insert(trustedImageSenders)
          .values({ userId, sender })
          .onConflictDoNothing();
      else
        await db
          .delete(trustedImageSenders)
          .where(
            and(
              eq(trustedImageSenders.userId, userId),
              eq(trustedImageSenders.sender, sender),
            ),
          );
      return { ok: true as const };
    },
  );

  function releaseStream(userId: string) {
    const count = streamOwners.get(userId) ?? 0;
    if (count <= 1) streamOwners.delete(userId);
    else streamOwners.set(userId, count - 1);
  }

  app.get(
    '/events',
    {
      schema: {
        description: 'Server-sent overview events for the signed-in user',
        response: { ...commonErrors, 429: errorSchema },
      },
    },
    async (request, reply) => {
      const userId = request.quillUserId;
      if ((streamOwners.get(userId) ?? 0) >= 6)
        return reply.code(429).send({ message: 'Too many open mail streams.' });
      streamOwners.set(userId, (streamOwners.get(userId) ?? 0) + 1);
      let initial: string;
      try {
        initial = JSON.stringify(await overview(userId));
      } catch (error) {
        releaseStream(userId);
        throw error;
      }
      reply.hijack();
      const stream = reply.raw;
      stream.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        'X-Accel-Buffering': 'no',
      });
      let last = initial;
      let ticks = 0;
      let timer: NodeJS.Timeout | undefined;
      let closed = false;
      const disconnect = () => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        streams.delete(disconnect);
        releaseStream(userId);
        stream.end();
      };
      const write = (event: string) => {
        if (!closed && !stream.write(event)) disconnect();
      };
      const push = async () => {
        try {
          if (++ticks % 5 === 0 && !(await auth.accountFor(request))) {
            disconnect();
            return;
          }
          const current = JSON.stringify(await overview(request.quillUserId));
          if (current !== last) {
            last = current;
            write(`event: mailboxes\ndata: ${current}\n\n`);
          } else if (ticks % 5 === 0) write(': keepalive\n\n');
        } catch {
          disconnect();
        }
        if (!closed) timer = setTimeout(() => void push(), 3000);
      };
      streams.add(disconnect);
      stream.once('close', disconnect);
      write(`retry: 5000\nevent: mailboxes\ndata: ${initial}\n\n`);
      if (!closed) timer = setTimeout(() => void push(), 3000);
    },
  );
};
