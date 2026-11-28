import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { ImapFlow } from 'imapflow';

async function signup(request: APIRequestContext) {
  expect(
    (
      await request.post('/api/auth/signup', {
        data: {
          email: `compose-${randomUUID()}@quill.test`,
          password: 'a long testing password',
        },
      })
    ).status(),
  ).toBe(201);
}

test('compose autosaves rich drafts, supports undo, search, downloads and commands', async ({
  page,
}) => {
  test.setTimeout(75_000);
  await signup(page.request);
  const demo = await page.request.post('/api/mail/accounts/demo');
  expect(demo.ok()).toBe(true);
  await page.request.put('/api/mail/compose-preferences', {
    data: { signature: 'Alex Example', undoSeconds: 10 },
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(
    page.getByRole('button', { name: 'Compose', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Keys, inspection, and move-in day' }),
  ).toBeVisible();
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('textbox').fill('Compose message');
  await palette.getByRole('textbox').press('Enter');
  const composer = page.getByRole('dialog', { name: 'New message' });
  await expect(
    composer.getByRole('textbox', { name: 'Message body' }),
  ).toContainText('Alex Example');
  await composer
    .getByRole('textbox', { name: 'To', exact: true })
    .fill('inbox@example.test');
  await composer
    .getByRole('textbox', { name: 'Subject' })
    .fill('Phase 2 browser fixture');
  await composer
    .getByRole('textbox', { name: 'Message body' })
    .fill('A browser-saved draft.');
  await composer
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'sample.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('A safe test attachment'),
    });
  await expect(composer.getByText('sample.txt')).toBeVisible();
  await composer
    .locator('input[type=file]')
    .nth(1)
    .setInputFiles({
      name: 'inline.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+y8TEAAAAASUVORK5CYII=',
        'base64',
      ),
    });
  await expect(composer.getByRole('img', { name: 'inline.png' })).toBeVisible();
  await composer.getByRole('button', { name: 'Save and close' }).click();
  await page.reload();
  await page.getByRole('button', { name: 'Drafts', exact: true }).click();
  await page.getByRole('button', { name: 'Edit draft' }).click();
  await expect(
    composer.getByRole('textbox', { name: 'Message body' }),
  ).toContainText('A browser-saved draft.');
  await expect(composer.getByText('sample.txt')).toBeVisible();
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Undo send' }).click();
  await expect(composer.getByRole('textbox', { name: 'Subject' })).toHaveValue(
    'Phase 2 browser fixture',
  );
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Outbox', exact: true }).click();
  await expect(
    page
      .locator('.draft-list-row')
      .filter({ hasText: 'Phase 2 browser fixture' }),
  ).toContainText('sent', { timeout: 25_000 });

  await page.getByRole('button', { name: 'Demo mailbox', exact: true }).click();
  await page.getByRole('button', { name: 'Sent', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Phase 2 browser fixture' }),
  ).toBeVisible();
  await expect(
    page.frameLocator('iframe').getByRole('img', { name: 'inline.png' }),
  ).toBeVisible();
  await expect(
    page.frameLocator('iframe').getByRole('img', { name: 'inline.png' }),
  ).toHaveAttribute('src', /^data:image\/png;base64,/);
  await page.getByRole('button', { name: 'All inboxes' }).click();
  await page
    .getByRole('textbox', { name: 'Search mail' })
    .fill('from:"Maya Chen" has:attachment "walkthrough"');
  await expect(
    page.getByRole('heading', { name: 'Keys, inspection, and move-in day' }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Search results' }),
  ).toBeVisible();
  const download = page.waitForEvent('download');
  await page
    .getByRole('link', { name: 'Download Move-in checklist.pdf' })
    .click();
  expect((await download).suggestedFilename()).toBe('Move-in checklist.pdf');
  await page.getByRole('button', { name: 'Reply all', exact: true }).click();
  await expect(
    page
      .getByRole('dialog', { name: 'Reply' })
      .getByRole('textbox', { name: 'To', exact: true }),
  ).toHaveValue('maya@example.test');
  await page.getByRole('button', { name: 'Discard draft' }).click();
  await page.getByRole('button', { name: 'Forward', exact: true }).click();
  await expect(composer.getByRole('textbox', { name: 'Subject' })).toHaveValue(
    /^Fwd:/,
  );
  await expect(composer.getByText('Move-in checklist.pdf')).toBeVisible();
  await composer.getByRole('button', { name: 'Discard draft' }).click();
  await page.getByRole('button', { name: 'Clear search' }).click();
  await page.getByRole('button', { name: 'Archive conversation' }).click();
  await expect(
    page.getByRole('button', { name: /Keys, inspection, and move-in day/ }),
  ).toHaveCount(0);
});

test('scheduled API delivery waits, can be cancelled, and sends exactly once through GreenMail', async ({
  request,
}) => {
  test.skip(
    process.env.QUILL_TEST_IMAP !== '1',
    'Requires local GreenMail and ALLOW_LOCAL_MAIL=true',
  );
  test.setTimeout(90_000);
  await signup(request);
  const email = 'demo@quill.test';
  const result = await request.post('/api/mail/accounts/connect', {
    data: {
      email,
      username: 'demo',
      password: 'demo',
      imap: { host: '127.0.0.1', port: 3143, security: 'none' },
      smtp: { host: '127.0.0.1', port: 3025, security: 'none' },
    },
  });
  expect(result.status()).toBe(201);
  const mailbox = await result.json();
  const imap = new ImapFlow({
    host: '127.0.0.1',
    port: 3143,
    secure: false,
    doSTARTTLS: false,
    auth: { user: 'demo', pass: 'demo' },
    logger: false,
  });
  imap.on('error', () => undefined);
  const subject = `Quill outbound fixture ${randomUUID()}`;
  try {
    await request.put('/api/mail/compose-preferences', {
      data: { signature: '', undoSeconds: 10 },
    });
    const create = await request.post('/api/mail/drafts', {
      data: { mailboxId: mailbox.id },
    });
    expect(create.status()).toBe(201);
    const initial = await create.json();
    const path = `/api/mail/drafts/${initial.id}`;
    const save = await request.patch(path, {
      data: {
        mailboxId: mailbox.id,
        revision: initial.revision,
        subject,
        to: [email],
        cc: [],
        bcc: [],
        text: 'A delivery test for the local mailbox.',
        html: '<p>A delivery test for the local mailbox.</p>',
      },
    });
    expect(save.ok()).toBe(true);
    const saved = await save.json();
    const due = new Date(Date.now() + 60_000).toISOString();
    const scheduled = await request.post(`${path}/send`, {
      data: { revision: saved.revision, scheduledFor: due },
    });
    expect(await scheduled.json()).toMatchObject({
      status: 'queued',
      dueAt: due,
    });
    const cancelled = await request.post(`${path}/undo`);
    expect(cancelled.ok()).toBe(true);
    const revised = await cancelled.json();
    expect(revised.status).toBe('draft');
    await imap.connect();
    await imap.mailboxOpen('INBOX');
    expect(await imap.search({ subject }, { uid: true })).toHaveLength(0);

    const send = await request.post(`${path}/send`, {
      data: { revision: revised.revision },
    });
    expect(send.ok()).toBe(true);
    await expect
      .poll(
        async () => {
          const response = await request.get(path);
          return response.ok() ? (await response.json()).status : undefined;
        },
        { timeout: 30_000 },
      )
      .toBe('sent');
    await expect
      .poll(async () => (await imap.search({ subject }, { uid: true })) || [], {
        timeout: 10_000,
      })
      .toHaveLength(1);
    expect((await request.post(`${path}/undo`)).status()).toBe(409);
    expect(
      (
        await request.post(`${path}/send`, {
          data: { revision: revised.revision },
        })
      ).status(),
    ).toBe(409);
  } finally {
    imap.close();
    await request.delete(`/api/mail/accounts/${mailbox.id}`);
  }
});
