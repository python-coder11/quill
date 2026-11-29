import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('publishes native client routes and scopes device registration to its owner', async ({
  request,
  playwright,
  baseURL,
}) => {
  const credentials = () => ({
    email: randomUUID() + '@quill.test',
    password: 'phase five fixture password',
  });
  expect(
    (await request.post('/api/auth/signup', { data: credentials() })).status(),
  ).toBe(201);
  const openapi = await (await request.get('/api/openapi.json')).json();
  expect(openapi.paths['/mail/devices'].put.operationId).toBe(
    'put_mail_devices',
  );
  expect(
    openapi.paths['/mail/events'].get.responses['200'].content[
      'text/event-stream'
    ],
  ).toBeDefined();
  const options = await (await request.get('/api/mail/oauth/options')).json();
  expect(typeof options.gmail).toBe('boolean');
  expect(typeof options.microsoft).toBe('boolean');
  if (!options.gmail)
    expect((await request.post('/api/mail/oauth/gmail/start')).status()).toBe(
      422,
    );
  const device = {
    token: randomBytes(32).toString('hex'),
    environment: 'sandbox',
  };
  const registered = await request.put('/api/mail/devices', { data: device });
  expect(registered.status()).toBe(200);
  const result = await registered.json();
  expect(Object.keys(result)).toEqual(['id']);
  expect(
    await (await request.put('/api/mail/devices', { data: device })).json(),
  ).toEqual(result);
  const stranger = await playwright.request.newContext({ baseURL });
  try {
    expect(
      (
        await stranger.post('/api/auth/signup', { data: credentials() })
      ).status(),
    ).toBe(201);
    expect(
      (await stranger.delete('/api/mail/devices/' + result.id)).status(),
    ).toBe(404);
  } finally {
    await stranger.dispose();
  }
  expect(
    (await request.delete('/api/mail/devices/' + result.id)).status(),
  ).toBe(200);
});
