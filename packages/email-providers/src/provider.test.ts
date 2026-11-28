import { describe, expect, it } from 'vitest';
import { isPublicAddress, resolveEndpoint } from './endpoints.ts';
import { sanitizeEmailHtml } from './html.ts';
import { parseMessage } from './provider.ts';
import { mailboxKey, openCredentials, sealCredentials } from './secrets.ts';

describe('provider safety', () => {
  it('permits the dedicated local fixture only when explicitly enabled', async () => {
    const fixture = {
      host: '127.0.0.1',
      port: 3143,
      security: 'none' as const,
    };
    await expect(resolveEndpoint(fixture, 'imap', false)).rejects.toThrow();
    await expect(resolveEndpoint(fixture, 'imap', true)).resolves.toMatchObject(
      { address: '127.0.0.1' },
    );
    await expect(
      resolveEndpoint({ ...fixture, port: 5432 }, 'imap', true),
    ).rejects.toThrow();
    expect(
      [
        '127.0.0.1',
        '169.254.169.254',
        '10.1.0.1',
        '::ffff:127.0.0.1',
        'fd00::1',
      ].every((address) => !isPublicAddress(address)),
    ).toBe(true);
  });

  it('requires the correct key and mailbox ID to decrypt credentials', () => {
    const key = mailboxKey('12'.repeat(32));
    const credentials = {
      email: 'test@example.test',
      username: 'test',
      password: 'test app password',
      imap: { host: 'imap.example.test', port: 993, security: 'tls' as const },
      smtp: { host: 'smtp.example.test', port: 465, security: 'tls' as const },
    };
    const first = sealCredentials(credentials, key, 'first-mailbox');
    expect(first).not.toContain(credentials.password);
    expect(first).not.toBe(sealCredentials(credentials, key, 'first-mailbox'));
    expect(openCredentials(first, key, 'first-mailbox')).toEqual(credentials);
    expect(() => openCredentials(first, key, 'second-mailbox')).toThrow();
    expect(() =>
      openCredentials(first, mailboxKey('34'.repeat(32)), 'first-mailbox'),
    ).toThrow();
  });

  it('allows safe formatting and removes active content and remote resources by default', () => {
    const email =
      '<style>body{background:url(https://example.test)}</style><script>blocked()</script><iframe src="https://example.test"></iframe><p onclick="blocked()">Hello <b>there</b></p><a href="javascript:blocked()">bad</a><img src="https://images.example.test/photo" onerror="blocked()"><img src="https://example.test/pixel" width="1">';
    const blocked = sanitizeEmailHtml(email, false);
    expect(blocked).toContain('<p>Hello <b>there</b></p>');
    expect(blocked).not.toMatch(
      /blocked\(|<iframe|<script|<style|<img|javascript:/,
    );
    const trusted = sanitizeEmailHtml(email, true);
    expect(trusted).toContain('https://images.example.test/photo');
    expect(trusted).toContain('referrerpolicy="no-referrer"');
    expect(trusted).not.toMatch(/\/pixel|onerror/);
  });
});

describe('MIME normalization', () => {
  it('keeps a stable identity across folders and normalizes thread headers', async () => {
    const source = Buffer.from(
      [
        'From: Maya <maya@example.test>',
        'To: You <you@example.test>',
        'Subject: Re: Apartment inspection',
        'Message-ID: <Reply@example.test>',
        'In-Reply-To: <Parent@example.test>',
        'References: <Root@example.test> <Parent@example.test>',
        'Date: Tue, 24 Nov 2026 17:00:00 +0000',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Tuesday at four works.',
      ].join('\r\n'),
    );
    const first = await parseMessage(
      { source, uid: 15, receivedAt: new Date('2026-11-24T17:05:00Z') },
      'Inbox:1:15',
    );
    const moved = await parseMessage(
      { source, uid: 41, receivedAt: new Date('2026-11-25T17:05:00Z') },
      'Archive:5:41',
    );
    expect(first).toMatchObject({
      messageId: 'reply@example.test',
      inReplyTo: 'parent@example.test',
      references: ['root@example.test', 'parent@example.test'],
      senderAddress: 'maya@example.test',
    });
    expect(first.contentKey).toBe(moved.contentKey);
  });
});
