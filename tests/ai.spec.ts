import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const credentials = () => ({
  email: `phase3-${randomUUID()}@quill.test`,
  password: 'one local test account password',
});

test('demo AI summarizes, cites the exact message, and opens an editable reply', async ({
  page,
  playwright,
  baseURL,
}) => {
  test.setTimeout(65_000);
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

  await expect
    .poll(
      async () => {
        const response = await page.request.get('/api/mail/threads');
        return (await response.json()).items[0]?.summary ?? '';
      },
      { timeout: 30_000 },
    )
    .toContain('walkthrough');
  await page.getByRole('button', { name: 'Ask Inbox', exact: true }).click();
  const ask = page.getByRole('dialog', { name: 'Ask Inbox' });
  await ask.getByLabel('Question').fill('How much is the security deposit?');
  await ask.getByRole('button', { name: 'Ask Inbox' }).click();
  await expect(ask.getByText(/\$850/)).toBeVisible({ timeout: 22_000 });
  const source = ask.getByRole('link', { name: /Deposit and lease questions/ });
  await expect(source).toHaveAttribute(
    'href',
    /\?thread=[\w-]+&message=[\w-]+/,
  );
  await source.click();
  await expect(page.locator('article[data-cited]')).toContainText('Lena Ortiz');
  await expect(page.locator('article[data-cited]')).toBeFocused();

  await page
    .locator('article[data-cited]')
    .getByRole('button', { name: 'Smart reply' })
    .click();
  const reply = page.getByRole('dialog', { name: 'Draft a reply' });
  const jobResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/mail/ai/jobs') &&
      response.request().method() === 'POST',
  );
  await reply.getByRole('button', { name: 'Suggest three replies' }).click();
  const { id } = await (await jobResponse).json();
  await expect(
    reply.getByRole('button', { name: /Ask for details/ }),
  ).toBeVisible({ timeout: 22_000 });
  await reply.getByRole('button', { name: /Ask for details/ }).click();
  await expect(page.locator('.tiptap')).toContainText(
    'Could you share a little more detail',
  );
  expect(
    (await (await page.request.get('/api/mail/drafts')).json())[0].status,
  ).toBe('draft');

  const stranger = await playwright.request.newContext({ baseURL });
  try {
    expect(
      (
        await stranger.post('/api/auth/signup', { data: credentials() })
      ).status(),
    ).toBe(201);
    expect((await stranger.get(`/api/mail/ai/jobs/${id}`)).status()).toBe(404);
  } finally {
    await stranger.dispose();
  }

  const settingsResponse = await page.request.get('/api/mail/ai/settings');
  const { settings, usage } = await settingsResponse.json();
  expect(settings.enabled).toBe(false);
  expect(usage).toEqual([]);
  expect(
    (
      await page.request.put('/api/mail/ai/settings', {
        data: { ...settings, replies: false },
      })
    ).ok(),
  ).toBe(true);
  expect((await page.request.get(`/api/mail/ai/jobs/${id}`)).status()).toBe(
    404,
  );
});
