import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';

const local = {
  email: 'demo@quill.test',
  username: 'demo',
  password: 'demo',
  imap: { host: '127.0.0.1', port: 3143, security: 'none' },
  smtp: { host: '127.0.0.1', port: 3025, security: 'none' },
};

async function signUp(request: APIRequestContext) {
  const response = await request.post('/api/auth/signup', {
    data: {
      email: `browser-${randomUUID()}@quill.test`,
      password: 'one local test account password',
    },
  });
  expect(response.status()).toBe(201);
}

async function list(request: APIRequestContext, query = '') {
  const response = await request.get(`/api/mail/threads?${query}`);
  expect(response.ok()).toBe(true);
  return response.json() as Promise<{
    items: {
      id: string;
      mailboxId: string;
      subject: string;
      messageCount: number;
      unread: boolean;
    }[];
    nextCursor: string | null;
  }>;
}

test('demo mailbox opens a conversation, switches folders, and stays scoped to its owner', async ({
  page,
  playwright,
  baseURL,
}) => {
  await signUp(page.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open demo mailbox' }).click();
  await expect(
    page.getByRole('heading', { name: 'Keys, inspection, and move-in day' }),
  ).toBeVisible();
  await expect(
    page.frameLocator('iframe[title="Email from Maya Chen"]').getByText('4 PM'),
  ).toBeVisible();
  await expect(page.getByText('Move-in checklist.pdf')).toBeVisible();
  const mailbox = await (await page.request.get('/api/mail/accounts')).json();
  const demo = mailbox.mailboxes[0];
  expect(demo).toMatchObject({ provider: 'demo', syncStatus: 'ready' });
  expect((await page.request.post('/api/mail/accounts/demo')).ok()).toBe(true);
  expect(
    (await (await page.request.get('/api/mail/accounts')).json()).mailboxes,
  ).toHaveLength(1);

  const archive = mailbox.folders.find(
    (folder: { name: string }) => folder.name === 'Archive',
  );
  const archivePage = await list(page.request, `folderId=${archive.id}`);
  expect(archivePage.items).toHaveLength(35);
  expect(archivePage.nextCursor).toBeTruthy();
  const next = await list(
    page.request,
    `folderId=${archive.id}&cursor=${encodeURIComponent(archivePage.nextCursor ?? '')}`,
  );
  expect(next.items).toHaveLength(35);
  expect(
    next.items.every(
      ({ id }) => !archivePage.items.some((item) => item.id === id),
    ),
  ).toBe(true);

  await page.getByRole('button', { name: 'Receipts', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Receipts', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Your order from Morrow Supply' }),
  ).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole('button', { name: /Your order from Morrow Supply/ })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Your order from Morrow Supply' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Back to inbox' }).click();
  await expect(
    page.getByRole('heading', { name: 'Receipts', exact: true }),
  ).toBeVisible();

  const isolated = await playwright.request.newContext({ baseURL });
  try {
    expect((await isolated.get('/api/mail/accounts')).status()).toBe(401);
    await signUp(isolated);
    expect(
      (
        await isolated.get(`/api/mail/threads/${archivePage.items[0]?.id}`)
      ).status(),
    ).toBe(404);
    expect(
      (await isolated.delete(`/api/mail/accounts/${demo.id}`)).status(),
    ).toBe(404);
    expect((await list(isolated, `folderId=${archive.id}`)).items).toEqual([]);
  } finally {
    await isolated.dispose();
  }
});

test('GreenMail receives SMTP, then sync reconciles threads, flags, moves, and deletes', async ({
  request,
}) => {
  test.skip(
    process.env.QUILL_TEST_IMAP !== '1',
    'Requires local GreenMail and ALLOW_LOCAL_MAIL=true',
  );
  test.setTimeout(120_000);
  await signUp(request);
  const discovery = await request.get(
    '/api/mail/discover?email=person%40gmail.com',
  );
  expect(await discovery.json()).toMatchObject({
    imap: { host: 'imap.gmail.com', security: 'tls' },
    appPasswordRecommended: true,
  });
  const manual = await request.get(
    '/api/mail/discover?email=person%40quill.test',
  );
  expect(await manual.json()).toBeNull();

  const key = randomUUID();
  const subject = `Mailbox fixture ${key}`;
  const rootId = `<root-${key}@quill.test>`;
  const replyId = `<reply-${key}@quill.test>`;
  const remoteFolder = 'Quill Integration Archive';
  const transport = nodemailer.createTransport({
    host: local.smtp.host,
    port: local.smtp.port,
    secure: false,
    ignoreTLS: true,
    auth: { user: local.username, pass: local.password },
  });
  const client = new ImapFlow({
    host: local.imap.host,
    port: local.imap.port,
    secure: false,
    doSTARTTLS: false,
    auth: { user: local.username, pass: local.password },
    logger: false,
  });
  client.on('error', () => undefined);
  let connectedMailboxId: string | undefined;
  try {
    // The reply arrives first so the parent must attach to the existing thread.
    await transport.sendMail({
      from: 'Sender <sender@example.test>',
      to: local.email,
      subject: `Re: ${subject}`,
      messageId: replyId,
      inReplyTo: rootId,
      references: [rootId],
      html: '<p>Hello <strong>Quill</strong></p><img src="https://example.invalid/pixel"><script>unsafe()</script>',
    });
    const connected = await request.post('/api/mail/accounts/connect', {
      data: local,
    });
    expect(connected.status()).toBe(201);
    const account = await connected.json();
    connectedMailboxId = account.id;
    expect(account).toMatchObject({ provider: 'imap', syncStatus: 'queued' });
    expect(account).not.toHaveProperty('encryptedCredentials');
    const scope = `mailboxId=${account.id}`;
    const requestSync = async () => {
      const response = await request.post(
        `/api/mail/accounts/${account.id}/sync`,
      );
      expect(response.ok()).toBe(true);
    };
    const find = async (query = scope) =>
      (await list(request, query)).items.find((item) =>
        item.subject.includes(key),
      );
    await expect
      .poll(async () => (await find())?.messageCount, { timeout: 25_000 })
      .toBe(1);
    const original = await find();
    expect(original?.unread).toBe(true);
    const detailUrl = `/api/mail/threads/${original?.id}`;
    const parsed = await (await request.get(detailUrl)).json();
    expect(parsed.messages[0]).toMatchObject({
      html: '<p>Hello <strong>Quill</strong></p>',
      canLoadImages: true,
      imagesTrusted: false,
    });

    const imagePreference = async (trusted: boolean) => {
      const result = await request.put('/api/mail/image-preferences', {
        data: { sender: 'sender@example.test', trusted },
      });
      expect(result.ok()).toBe(true);
      return (await (await request.get(detailUrl)).json()).messages[0];
    };
    expect((await imagePreference(true)).html).toContain('<img');
    expect((await imagePreference(false)).html).not.toContain('<img');

    await expect
      .poll(async () => {
        const overview = await (await request.get('/api/mail/accounts')).json();
        return overview.mailboxes.find(
          ({ id }: { id: string }) => id === account.id,
        )?.syncStatus;
      })
      .toBe('ready');
    await transport.sendMail({
      from: 'Sender <sender@example.test>',
      to: local.email,
      subject,
      messageId: rootId,
      text: 'Original message.',
    });
    // Expect the existing IDLE watcher to wake the worker before the next poll.
    await expect
      .poll(async () => (await find())?.messageCount, { timeout: 25_000 })
      .toBe(2);
    expect((await find())?.id).toBe(original?.id);
    expect(
      (await list(request)).items.some(({ id }) => id === original?.id),
    ).toBe(true);

    await client.connect();
    await client.mailboxOpen('INBOX');
    const uids = await client.search({ subject: key }, { uid: true });
    expect(uids).toHaveLength(2);
    if (!uids || uids.length !== 2) throw new Error('Missing mail fixtures');
    await client.messageFlagsAdd(uids, ['\\Seen'], { uid: true });
    await requestSync();
    await expect
      .poll(async () => (await find())?.unread, { timeout: 25_000 })
      .toBe(false);

    if (!(await client.list()).some(({ path }) => path === remoteFolder)) {
      await client.mailboxCreate(remoteFolder);
    }
    await client.messageMove(uids, remoteFolder, { uid: true });
    await requestSync();
    await expect.poll(find, { timeout: 25_000 }).toBeUndefined();
    await expect
      .poll(
        async () => {
          const overview = await (
            await request.get('/api/mail/accounts')
          ).json();
          const archive = overview.folders.find(
            (folder: { name: string }) => folder.name === remoteFolder,
          );
          return archive
            ? (await find(`folderId=${archive.id}`))?.id
            : undefined;
        },
        { timeout: 40_000 },
      )
      .toBe(original?.id);

    await client.mailboxOpen(remoteFolder);
    const movedUids = await client.search({ subject: key }, { uid: true });
    expect(movedUids).toHaveLength(2);
    if (!movedUids || movedUids.length !== 2)
      throw new Error('Missing moved fixtures');
    await client.messageDelete(movedUids, { uid: true });
    await requestSync();
    await expect
      .poll(async () => (await request.get(detailUrl)).status(), {
        timeout: 25_000,
      })
      .toBe(404);
    expect(
      (await request.delete(`/api/mail/accounts/${account.id}`)).ok(),
    ).toBe(true);
    connectedMailboxId = undefined;
  } finally {
    if (connectedMailboxId)
      await request
        .delete(`/api/mail/accounts/${connectedMailboxId}`)
        .catch(() => undefined);
    client.close();
    transport.close();
  }
});
