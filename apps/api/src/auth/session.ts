import { and, eq, gt } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { Database } from '@quill/mail-store';
import { sessions, users } from '@quill/mail-store/schema';
import { hashSessionToken } from './crypto.js';

export const accountColumns = { id: users.id, email: users.email };

export function createSessionAuth(
  db: Database,
  appOrigin: string,
  sessionSecret: string,
) {
  const secure = appOrigin.startsWith('https:');
  const cookieName = secure ? '__Host-quill_session' : 'quill_session';
  const cookieOptions = {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
  } as const;
  const digest = (token: string) => hashSessionToken(token, sessionSecret);

  function allowedOrigin(request: FastifyRequest) {
    const { origin } = request.headers;
    if (request.method === 'GET' || request.method === 'HEAD') return true;
    return origin
      ? origin === appOrigin
      : request.headers['sec-fetch-site'] !== 'cross-site';
  }

  async function accountFor(request: FastifyRequest) {
    const token = request.cookies[cookieName];
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
    const [account] = await db
      .select(accountColumns)
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(
        and(
          eq(sessions.tokenHash, digest(token)),
          gt(sessions.expiresAt, new Date()),
        ),
      )
      .limit(1);
    return account;
  }

  return { accountFor, allowedOrigin, cookieName, cookieOptions, digest };
}

export type SessionAuth = ReturnType<typeof createSessionAuth>;
