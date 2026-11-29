import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const credentials = () => ({
  email: `assistant-${randomUUID()}@quill.test`,
  password: 'a local assistant test password',
});

test('assistant shows demo workflows and reverses a completed loop', async ({
  page,
  playwright,
  baseURL,
}) => {
  test.setTimeout(90_000);
  expect(
    (
      await page.request.post('/api/auth/signup', { data: credentials() })
    ).status(),
  ).toBe(201);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open demo mailbox' }).click();
  await expect(
    page.getByRole('heading', { name: 'Keys, inspection, and move-in day' }),
  ).toBeVisible();
  const queue = page.getByRole('region', { name: 'Up next' });
  await expect(queue.getByRole('heading', { name: 'Up next' })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Reply to conversation' }),
  ).toBeVisible();
  await queue.getByRole('button', { name: 'View queue' }).click();
  await expect(
    queue.getByRole('heading', { name: 'Needs a reply' }),
  ).toBeVisible();
  const loop = queue
    .locator('.queue-line')
    .filter({ hasText: 'I’ll send the signed inventory' })
    .filter({ hasText: 'You promised' });
  if (!(await loop.isVisible()))
    await queue
      .locator('summary')
      .filter({ hasText: 'More follow-ups' })
      .click();
  await expect(loop).toBeVisible();
  await loop.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(loop).toHaveCount(0);
  await queue.getByRole('button', { name: 'Activity and undo' }).click();
  const panel = page.getByRole('dialog', { name: 'Quill assistant' });
  await panel
    .getByRole('button', { name: 'Undo', exact: true })
    .first()
    .click();
  await expect(panel.getByText('Undone', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Bundles', exact: true }).click();
  await expect(
    panel.getByText('Apartment move', { exact: true }),
  ).toBeVisible();
  await panel.getByRole('button', { name: 'Gate', exact: true }).click();
  await expect(
    panel.getByText('Higher phishing risk', { exact: true }),
  ).toBeVisible();
  const screening = panel.getByRole('checkbox', {
    name: 'Screen first-time senders',
  });
  await screening.click();
  await expect(screening).toBeChecked();
  const gateCard = panel
    .locator('article')
    .filter({ hasText: 'The product photos are ready' });
  await expect(gateCard).toBeVisible();
  const initial = await (await page.request.get('/api/mail/threads')).json();
  expect(
    initial.items.some(
      (item: { subject: string }) =>
        item.subject === 'The product photos are ready',
    ),
  ).toBe(false);
  await gateCard.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(gateCard).toHaveCount(0);
  const restored = await (await page.request.get('/api/mail/threads')).json();
  expect(
    restored.items.some(
      (item: { subject: string }) =>
        item.subject === 'The product photos are ready',
    ),
  ).toBe(true);
  await screening.click();
  await expect(screening).not.toBeChecked();
  await panel.getByRole('button', { name: 'People', exact: true }).click();
  await expect(panel.getByRole('button', { name: /Maya Chen/ })).toBeVisible();
  await panel.getByRole('button', { name: 'Triage', exact: true }).click();
  await expect(
    panel.getByRole('progressbar', { name: 'Triage progress' }),
  ).toBeVisible();
  await panel.getByRole('button', { name: 'Snooze', exact: true }).click();
  const snooze = page.getByRole('dialog', { name: 'Snooze conversation' });
  await snooze.getByRole('button', { name: 'Snooze', exact: true }).click();
  await expect(snooze).toHaveCount(0);
  await panel.getByRole('button', { name: 'Snoozed', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Wake now' })).toBeVisible();

  const board = await (await page.request.get('/api/mail/assistant')).json();
  const stranger = await playwright.request.newContext({ baseURL });
  try {
    expect(
      (
        await stranger.post('/api/auth/signup', { data: credentials() })
      ).status(),
    ).toBe(201);
    expect(
      (
        await stranger.post('/api/mail/assistant/actions', {
          data: {
            kind: 'snooze',
            threadId: board.snoozed[0].source.threadId,
            snooze: null,
          },
        })
      ).status(),
    ).toBe(404);
  } finally {
    await stranger.dispose();
  }
});

test('Regret Guard pauses a send until the draft is reviewed', async ({
  page,
}) => {
  expect(
    (
      await page.request.post('/api/auth/signup', { data: credentials() })
    ).status(),
  ).toBe(201);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open demo mailbox' }).click();
  await expect(
    page.getByRole('heading', { name: 'Keys, inspection, and move-in day' }),
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Compose', exact: true })
    .first()
    .click();
  const dialog = page.getByRole('dialog', { name: /new message/i });
  await dialog
    .getByRole('textbox', { name: 'To', exact: true })
    .fill('friend@example.test');
  await dialog.locator('.tiptap').fill('Please find attached the document.');
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  const guard = dialog.getByRole('region', { name: 'Regret Guard' });
  await expect(guard.getByText(/no attached files/)).toBeVisible();
  expect(
    (await (await page.request.get('/api/mail/drafts')).json())[0].status,
  ).toBe('draft');
  await guard.getByRole('button', { name: 'Send anyway' }).click();
  await expect(dialog).toHaveCount(0);
});

test('phone opens an inbox queue source and returns to the same queue', async ({
  page,
}) => {
  expect(
    (
      await page.request.post('/api/auth/signup', { data: credentials() })
    ).status(),
  ).toBe(201);
  expect((await page.request.post('/api/mail/accounts/demo')).ok()).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const queue = page.getByRole('region', { name: 'Up next' });
  await queue.getByRole('button', { name: 'View queue' }).click();
  const reply = queue.getByRole('region', { name: 'Replies' });
  await expect(
    reply.getByRole('button', { name: 'Draft reply' }).first(),
  ).toBeVisible();
  const source = reply.locator('.queue-source').first();
  await source.focus();
  await page.keyboard.press('Enter');
  await expect(
    page.getByRole('button', { name: 'Reply to conversation' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Back to inbox' }).click();
  await expect(
    queue.getByRole('button', { name: 'Back to inbox' }),
  ).toBeVisible();
  await expect(source).toBeFocused();
});
