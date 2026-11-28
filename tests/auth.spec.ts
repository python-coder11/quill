import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('signup, reload, sign out, and sign back in on a narrow screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const email = `playwright-${randomUUID()}@quill.test`;
  const password = 'a local e2e passphrase';

  await page.goto('/');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(
    page.getByRole('heading', { name: 'Inbox', exact: true }),
  ).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('button', { name: 'Mailboxes' })
    .click();
  await expect(page.getByText(email)).toBeVisible();
  const cookie = (await page.context().cookies()).find(
    ({ name }) => name === 'quill_session' || name === '__Host-quill_session',
  );
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax' });

  await page.reload();
  await page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('button', { name: 'Mailboxes' })
    .click();
  await expect(page.getByText(email)).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(
    page.getByRole('heading', { name: 'Welcome back' }),
  ).toBeVisible();
  const revokedSession = await page.request.get('/api/auth/session', {
    headers: { Cookie: `${cookie?.name}=${cookie?.value}` },
  });
  expect(revokedSession.status()).toBe(401);

  await page.getByLabel('Email address').fill(email);
  await page
    .getByLabel('Password', { exact: true })
    .fill('an incorrect password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(
    page
      .getByRole('alert')
      .filter({ hasText: 'Email or password is incorrect.' }),
  ).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('button', { name: 'Mailboxes' })
    .click();
  await expect(page.getByText(email)).toBeVisible();
});

test('auth API rejects cross-origin mutations and serves OpenAPI', async ({
  request,
}) => {
  const attempt = await request.post('/api/auth/signup', {
    headers: { Origin: 'https://other.example' },
    data: { email: 'blocked@quill.test', password: 'a local e2e passphrase' },
  });
  expect(attempt.status()).toBe(403);
  const spec = await request.get('/api/openapi.json');
  expect(spec.ok()).toBe(true);
  expect(await spec.json()).toMatchObject({
    openapi: '3.1.0',
    paths: { '/auth/signup': { post: {} } },
  });
});
