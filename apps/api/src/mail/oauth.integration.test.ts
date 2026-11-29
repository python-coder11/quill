import { randomUUID } from 'node:crypto';
import { openSecret } from '@quill/email-providers';
import { connectDatabase } from '@quill/mail-store';
import { mailboxAccounts, users } from '@quill/mail-store/schema';
import { eq, inArray } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { createApp } from '../app.js';

it.skipIf(process.env.QUILL_TEST_NATIVE !== '1')(
  'binds OAuth to one session and stores a completed connection without plaintext tokens',
  async () => {
    const origin = 'http://localhost:3000';
    const key = Buffer.alloc(32, 41);
    vi.stubEnv('GOOGLE_CLIENT_ID', 'quill-fixture');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', 'quill-fixture-secret');
    const { db, close } = connectDatabase(process.env.DATABASE_URL!);
    const app = createApp({
      appOrigin: origin,
      databaseUrl: process.env.DATABASE_URL!,
      redisUrl: process.env.REDIS_URL!,
      allowLocalMail: false,
      sessionSecret: 'a'.repeat(64),
      encryptionKey: key,
    });
    const emails: string[] = [];
    async function signup() {
      const email = randomUUID() + '@quill.test';
      emails.push(email);
      const response = await app.inject({
        method: 'POST',
        url: '/auth/signup',
        payload: { email, password: 'phase five fixture password' },
      });
      expect(response.statusCode).toBe(201);
      return {
        cookie: String(response.headers['set-cookie']).split(';')[0]!,
        id: response.json().id as string,
      };
    }
    try {
      const owner = await signup();
      const stranger = await signup();
      const response = await app.inject({
        method: 'POST',
        url: '/mail/oauth/gmail/start',
        headers: { cookie: owner.cookie },
      });
      expect(response.statusCode).toBe(200);
      const state = new URL(response.json().url).searchParams.get('state');
      expect(state).toMatch(/^[a-z0-9_-]{43}$/i);
      const url =
        '/mail/oauth/gmail/callback?' +
        new URLSearchParams({ state: state!, code: 'fixture-code' });
      const network = vi.fn<typeof fetch>(async (path) => {
        const target = new URL(String(path));
        if (target.host === 'oauth2.googleapis.com')
          return Response.json({
            access_token: 'fixture-access',
            refresh_token: 'fixture-refresh',
            expires_in: 3600,
          });
        if (
          target.host === 'gmail.googleapis.com' &&
          target.pathname.endsWith('/profile')
        )
          return Response.json({
            emailAddress: 'owner@example.test',
            historyId: '100',
          });
        throw new Error('Unmapped fixture request');
      });
      vi.stubGlobal('fetch', network);
      const rejected = await app.inject({
        url,
        headers: { cookie: stranger.cookie },
      });
      expect(rejected.headers.location).toBe(origin + '/?mailbox-oauth=retry');
      expect(network).not.toHaveBeenCalled();
      const accepted = await app.inject({
        url,
        headers: { cookie: owner.cookie },
      });
      expect(accepted.headers.location).toBe(
        origin + '/?mailbox-oauth=connected',
      );
      const [mailbox] = await db
        .select()
        .from(mailboxAccounts)
        .where(eq(mailboxAccounts.userId, owner.id));
      expect(mailbox?.provider).toBe('gmail');
      expect(mailbox?.encryptedCredentials).not.toContain('fixture-refresh');
      expect(
        openSecret(
          mailbox!.encryptedCredentials!,
          key,
          `oauth:gmail:${mailbox!.id}`,
        ),
      ).toMatchObject({ refreshToken: 'fixture-refresh' });
      const repeated = await app.inject({
        url,
        headers: { cookie: owner.cookie },
      });
      expect(repeated.headers.location).toBe(origin + '/?mailbox-oauth=retry');
      expect(network).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      if (emails.length)
        await db.delete(users).where(inArray(users.email, emails));
      await app.close();
      await close();
    }
  },
);
