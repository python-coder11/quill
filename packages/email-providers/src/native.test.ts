import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { nativeProvider } from './native.ts';
import {
  newOAuthRequest,
  oauthConfig,
  redeemOAuth,
  refreshOAuth,
} from './oauth.ts';
import { makeMime } from './outbound.ts';
import { openSecret, sealSecret } from './secrets.ts';

const changeDate = Date.UTC(2026, 10, 29);
const outgoing = {
  from: 'owner@example.test',
  to: ['reader@example.test'],
  cc: [],
  bcc: ['private@example.test'],
  subject: 'Fixture',
  text: 'Hello.',
  html: '<p>Hello.</p>',
  messageId: '<test@example.test>',
  attachments: [],
};
function mockTransport(handler: (url: URL, options: RequestInit) => Response) {
  return vi.fn<typeof fetch>(async (path, options) =>
    handler(new URL(String(path)), options ?? {}),
  );
}

describe('OAuth exchange', () => {
  it('uses a random session challenge, a fixed callback, and preserves refresh token rotation', async () => {
    const config = oauthConfig('gmail', {
      GOOGLE_CLIENT_ID: 'fixture-id',
      GOOGLE_CLIENT_SECRET: 'fixture-secret',
    })!;
    const callback = 'https://mail.example.test/api/mail/oauth/gmail/callback';
    const auth = newOAuthRequest(config, callback);
    const url = new URL(auth.url);
    expect(url.host).toBe('accounts.google.com');
    expect(url.searchParams.get('code_challenge')).toBe(
      createHash('sha256').update(auth.verifier).digest('base64url'),
    );
    expect(url.searchParams.get('redirect_uri')).toBe(callback);
    expect(newOAuthRequest(config, callback).state).not.toBe(auth.state);
    const transport = mockTransport((url, request) => {
      expect(url.href).toBe('https://oauth2.googleapis.com/token');
      expect(request.redirect).toBe('error');
      const form = request.body as URLSearchParams;
      if (form.get('grant_type') === 'authorization_code') {
        expect(form.get('code_verifier')).toBe(auth.verifier);
        expect(form.get('redirect_uri')).toBe(callback);
      } else expect(form.get('refresh_token')).toBe('first');
      return Response.json({
        access_token: 'new-access',
        expires_in: 3600,
        refresh_token: form.has('code') ? 'first' : 'rotated',
      });
    });
    expect(
      (
        await redeemOAuth(
          config,
          'fixture-code',
          auth.verifier,
          callback,
          transport,
        )
      ).refreshToken,
    ).toBe('first');
    expect((await refreshOAuth(config, 'first', transport)).refreshToken).toBe(
      'rotated',
    );
    const mailbox = randomUUID();
    const key = Buffer.alloc(32, 17);
    const sealed = sealSecret({ refreshToken: 'rotated' }, key, mailbox);
    expect(sealed).not.toContain('rotated');
    expect(openSecret(sealed, key, mailbox)).toEqual({
      refreshToken: 'rotated',
    });
    expect(() => openSecret(sealed, key, randomUUID())).toThrow();
  });
});

describe('native mailbox transport', () => {
  it('completes Gmail backfill at its captured history ID, then applies label changes and deletions', async () => {
    const epoch = randomUUID();
    const transport = mockTransport((url) => {
      if (url.pathname.endsWith('/profile'))
        return Response.json({
          emailAddress: 'owner@example.test',
          historyId: '725',
        });
      if (url.pathname.endsWith('/labels'))
        return Response.json({
          labels: [
            { id: 'INBOX', name: 'INBOX', type: 'system' },
            { id: 'Label_7', name: 'Work', type: 'user' },
          ],
        });
      if (url.pathname.endsWith('/history')) {
        expect(url.searchParams.get('startHistoryId')).toBe('725');
        return Response.json({
          historyId: '726',
          history: [
            {
              messagesDeleted: [{ message: { id: 'gone' } }],
              labelsAdded: [{ message: { id: 'abc' } }],
            },
          ],
        });
      }
      if (url.pathname.endsWith('/gone'))
        return new Response(null, { status: 404 });
      if (url.pathname.endsWith('/abc'))
        return Response.json({
          id: 'abc',
          labelIds: ['INBOX', 'Label_7', 'UNREAD'],
          internalDate: String(changeDate),
        });
      return Response.json(
        url.searchParams.has('pageToken')
          ? { messages: [{ id: 'abc' }] }
          : { messages: [{ id: 'abc' }], nextPageToken: 'next' },
      );
    });
    const provider = nativeProvider('gmail', 'test-token', transport);
    expect((await provider.catalog()).folders).toContainEqual({
      key: 'Label_7',
      name: 'Work',
      role: null,
    });
    const first = await provider.changes('gmail', { token: null, epoch });
    expect(first.cursor).toEqual({ token: 'next', anchor: '725', epoch });
    const finish = await provider.changes('gmail', first.cursor);
    expect(finish.cursor.token).toBe('725');
    expect(finish.cursor.epoch).toBeUndefined();
    const fresh = await provider.changes('gmail', finish.cursor);
    expect(fresh.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'gone', removed: true }),
        expect.objectContaining({
          id: 'abc',
          flags: [],
          destinations: ['INBOX', 'Label_7', 'UNREAD'],
        }),
      ]),
    );
  });

  it('follows Graph delta links and uses immutable IDs for archive and delivery', async () => {
    const delta =
      'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=fixture';
    const transport = mockTransport((url, options) => {
      expect(new Headers(options.headers).get('prefer')).toBe(
        'IdType="ImmutableId"',
      );
      if (url.pathname.endsWith('/delta')) {
        return Response.json({
          '@odata.deltaLink': delta,
          value: url.searchParams.has('$deltatoken')
            ? [{ id: 'item', '@removed': { reason: 'deleted' } }]
            : [
                {
                  id: 'item',
                  isRead: false,
                  receivedDateTime: new Date(changeDate).toISOString(),
                },
              ],
        });
      }
      if (url.pathname.endsWith('/move')) {
        expect(JSON.parse(String(options.body))).toEqual({
          destinationId: 'archive',
        });
        return Response.json({ id: 'item' });
      }
      if (url.pathname.endsWith('/sendMail')) {
        expect(Buffer.from(String(options.body), 'base64').toString()).toMatch(
          /Bcc: private@example\.test/i,
        );
        return new Response(null, { status: 202 });
      }
      throw new Error('Unexpected provider request');
    });
    const provider = nativeProvider('microsoft', 'test-token', transport);
    const first = await provider.changes('inbox', {
      token: null,
      epoch: randomUUID(),
    });
    expect(first.changes[0]).toMatchObject({
      id: 'item',
      destinations: ['inbox'],
      flags: [],
    });
    expect(
      (await provider.changes('inbox', first.cursor)).changes[0],
    ).toMatchObject({ id: 'item', removed: true });
    await provider.archive('item');
    await provider.send(outgoing);
    expect((await makeMime(outgoing)).toString()).not.toMatch(/Bcc:/i);
    await expect(
      provider.changes('inbox', {
        token: 'https://untrusted.example.test/next',
      }),
    ).rejects.toThrow('Invalid provider URL');
  });
});
