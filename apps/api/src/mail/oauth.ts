import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import {
  nativeProvider,
  newOAuthRequest,
  oauthConfig,
  redeemOAuth,
  sealSecret,
} from '@quill/email-providers';
import type { Database } from '@quill/mail-store';
import { mailboxAccounts } from '@quill/mail-store/schema';
import {
  errorSchema,
  oauthOptionsSchema,
  oauthProviderSchema,
  oauthStartSchema,
} from '@quill/shared';
import type { OAuthProvider } from '@quill/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { SessionAuth } from '../auth/session.js';

const attemptSchema = z.object({
  userId: z.uuid(),
  session: z.string(),
  provider: oauthProviderSchema,
  verifier: z.string(),
});
const params = z.object({ provider: oauthProviderSchema });
const codeQuery = z.object({
  state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code: z.string().min(1).max(4096).optional(),
  error: z.string().max(150).optional(),
});
interface Options {
  auth: SessionAuth;
  redis?: Redis;
  db: Database;
  appOrigin: string;
  encryptionKey: Buffer;
  enqueue: (id: string, userId: string) => Promise<void>;
}

export const oauthRoutes: FastifyPluginAsyncZod<Options> = async (
  app,
  { auth, redis, db, appOrigin, encryptionKey, enqueue },
) => {
  const errors = {
    400: errorSchema,
    401: errorSchema,
    403: errorSchema,
    422: errorSchema,
    429: errorSchema,
    503: errorSchema,
  };
  const redirectUri = (provider: OAuthProvider) =>
    new URL(`/api/mail/oauth/${provider}/callback`, appOrigin).href;
  const result = (status: 'connected' | 'retry') =>
    new URL(`/?mailbox-oauth=${status}`, appOrigin).href;
  app.get(
    '/options',
    { schema: { response: { 200: oauthOptionsSchema, ...errors } } },
    async () => ({
      gmail: Boolean(oauthConfig('gmail')),
      microsoft: Boolean(oauthConfig('microsoft')),
    }),
  );
  app.post(
    '/:provider/start',
    {
      config: {
        rateLimit: {
          max: 6,
          timeWindow: '1 minute',
          keyGenerator: (request) => request.quillUserId,
        },
      },
      schema: { params, response: { 200: oauthStartSchema, ...errors } },
    },
    async (request, reply) => {
      const provider = request.params.provider;
      const config = oauthConfig(provider);
      const session = request.cookies[auth.cookieName];
      if (!config)
        return reply
          .code(422)
          .send({ message: 'This provider has not been configured.' });
      if (!session)
        return reply
          .code(401)
          .send({ message: 'Sign in before connecting a mailbox.' });
      const attempt = newOAuthRequest(config, redirectUri(provider));
      if (!redis)
        return reply
          .code(503)
          .send({
            message: 'Mailbox authorization is temporarily unavailable.',
          });
      try {
        await redis.set(
          `quill:oauth:${attempt.state}`,
          JSON.stringify({
            userId: request.quillUserId,
            session: auth.digest(session),
            provider,
            verifier: attempt.verifier,
          }),
          'EX',
          600,
        );
      } catch {
        return reply.code(503).send({
          message: 'Mailbox authorization is temporarily unavailable.',
        });
      }
      return { url: attempt.url };
    },
  );
  app.get(
    '/:provider/callback',
    {
      schema: {
        params,
        querystring: codeQuery,
        response: { 302: z.null(), ...errors },
      },
      config: {
        rateLimit: {
          max: 15,
          timeWindow: '1 minute',
          keyGenerator: (request) => request.quillUserId,
        },
      },
    },
    async (request, reply) => {
      reply.header('Referrer-Policy', 'no-referrer');
      const provider = request.params.provider;
      const { state, code, error } = request.query;
      const session = request.cookies[auth.cookieName];
      const config = oauthConfig(provider);
      if (!redis) return reply.redirect(result('retry'));
      try {
        const key = `quill:oauth:${state}`;
        const pending = await redis.get(key);
        const attempt = pending
          ? attemptSchema.safeParse(JSON.parse(pending)).data
          : undefined;
        if (
          !attempt ||
          !session ||
          attempt.session !== auth.digest(session) ||
          attempt.userId !== request.quillUserId ||
          attempt.provider !== provider
        )
          return reply.redirect(result('retry'));
        if (!(await redis.getdel(key)) || !config || error || !code)
          return reply.redirect(result('retry'));
        const tokens = await redeemOAuth(
          config,
          code,
          attempt.verifier,
          redirectUri(provider),
        );
        const email = await nativeProvider(
          provider,
          tokens.accessToken,
        ).identity();
        const proposed = randomUUID();
        const [account] = await db.transaction(async (tx) => {
          const result = await tx
            .insert(mailboxAccounts)
            .values({
              id: proposed,
              provider,
              email,
              userId: request.quillUserId,
              syncRequestedAt: new Date(),
              encryptedCredentials: sealSecret(
                tokens,
                encryptionKey,
                `oauth:${provider}:${proposed}`,
              ),
            })
            .onConflictDoNothing()
            .returning({ id: mailboxAccounts.id });
          if (result.length) return result;
          const [existing] = await tx
            .select({ id: mailboxAccounts.id })
            .from(mailboxAccounts)
            .where(
              and(
                eq(mailboxAccounts.userId, request.quillUserId),
                eq(mailboxAccounts.email, email),
                eq(mailboxAccounts.provider, provider),
              ),
            )
            .for('update');
          if (!existing)
            throw new Error('Mailbox changed during authorization');
          return tx
            .update(mailboxAccounts)
            .set({
              encryptedCredentials: sealSecret(
                tokens,
                encryptionKey,
                `oauth:${provider}:${existing.id}`,
              ),
              syncStatus: 'queued',
              syncRequestedAt: new Date(),
            })
            .where(eq(mailboxAccounts.id, existing.id))
            .returning({ id: mailboxAccounts.id });
        });
        if (!account) return reply.redirect(result('retry'));
        await enqueue(account.id, request.quillUserId).catch(() => undefined);
        return reply.redirect(result('connected'));
      } catch {
        request.log.warn(
          { provider },
          'Mailbox authorization could not be completed',
        );
        return reply.redirect(result('retry'));
      }
    },
  );
};
