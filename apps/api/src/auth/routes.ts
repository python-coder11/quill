import { accountSchema, credentialsSchema, errorSchema } from '@quill/shared';
import { and, eq, lt } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { accountColumns } from './session.js';
import type { SessionAuth } from './session.js';
import type { Database } from '@quill/mail-store';
import { sessions, users } from '@quill/mail-store/schema';
import { createSessionToken, hashPassword, verifyPassword } from './crypto.js';

const sessionAge = 60 * 60 * 24 * 30;

interface Options {
  db: Database;
  auth: SessionAuth;
}

export const authRoutes: FastifyPluginAsyncZod<Options> = async (
  app,
  options,
) => {
  const { db, auth } = options;
  const { allowedOrigin, accountFor, cookieName, cookieOptions, digest } = auth;
  const newSession = () => {
    const token = createSessionToken();
    return {
      token,
      tokenHash: digest(token),
      expiresAt: new Date(Date.now() + sessionAge * 1000),
    };
  };

  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!allowedOrigin(request)) {
      return reply
        .code(403)
        .send({ message: 'Request origin is not allowed.' });
    }
  });

  app.post(
    '/signup',
    {
      config: {
        rateLimit: {
          max: 8,
          timeWindow: '1 minute',
          keyGenerator: (request) => request.ip,
        },
      },
      schema: {
        body: credentialsSchema,
        response: {
          201: accountSchema,
          400: errorSchema,
          403: errorSchema,
          409: errorSchema,
          429: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const { email, password } = request.body;
      const passwordHash = await hashPassword(password);
      const { token, tokenHash, expiresAt } = newSession();
      const account = await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(users)
          .values({ email, passwordHash })
          .onConflictDoNothing({ target: users.email })
          .returning(accountColumns);
        if (!created) return undefined;
        await tx
          .insert(sessions)
          .values({ userId: created.id, tokenHash, expiresAt });
        return created;
      });
      if (!account)
        return reply
          .code(409)
          .send({ message: 'An account already exists with this email.' });
      reply.setCookie(cookieName, token, {
        ...cookieOptions,
        maxAge: sessionAge,
      });
      return reply.code(201).send(account);
    },
  );

  app.post(
    '/login',
    {
      config: {
        rateLimit: {
          max: 12,
          timeWindow: '1 minute',
          keyGenerator: (request) => request.ip,
        },
      },
      schema: {
        body: credentialsSchema,
        response: {
          200: accountSchema,
          400: errorSchema,
          401: errorSchema,
          403: errorSchema,
          429: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const { email, password } = request.body;
      const [user] = await db
        .select({ ...accountColumns, passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      const valid = await verifyPassword(password, user?.passwordHash);
      if (!user || !valid)
        return reply
          .code(401)
          .send({ message: 'Email or password is incorrect.' });

      const previousToken = request.cookies[cookieName];
      const { token, tokenHash, expiresAt } = newSession();
      await db.transaction(async (tx) => {
        await tx
          .delete(sessions)
          .where(
            and(
              eq(sessions.userId, user.id),
              lt(sessions.expiresAt, new Date()),
            ),
          );
        if (previousToken)
          await tx
            .delete(sessions)
            .where(eq(sessions.tokenHash, digest(previousToken)));
        await tx
          .insert(sessions)
          .values({ userId: user.id, tokenHash, expiresAt });
      });
      reply.setCookie(cookieName, token, {
        ...cookieOptions,
        maxAge: sessionAge,
      });
      return reply.code(200).send({ id: user.id, email: user.email });
    },
  );

  app.get(
    '/session',
    {
      schema: { response: { 200: accountSchema, 401: errorSchema } },
    },
    async (request, reply) => {
      const account = await accountFor(request);
      if (account) return reply.code(200).send(account);
      return reply.code(401).send({ message: 'Sign in to continue.' });
    },
  );

  app.post(
    '/logout',
    {
      schema: { response: { 204: z.null(), 403: errorSchema } },
    },
    async (request, reply) => {
      const token = request.cookies[cookieName];
      if (token)
        await db.delete(sessions).where(eq(sessions.tokenHash, digest(token)));
      reply.clearCookie(cookieName, cookieOptions);
      return reply.code(204).send(null);
    },
  );
};
