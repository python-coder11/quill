import { createApp } from './app.js';

// Route registration only. No request touches the database or queues.
const app = createApp({
  databaseUrl: 'postgres://quill@127.0.0.1:5432/quill',
  redisUrl: 'redis://127.0.0.1:6379',
  encryptionKey: Buffer.alloc(32),
  allowLocalMail: false,
  appOrigin: 'https://quill.example',
  sessionSecret: '0'.repeat(64),
  specOnly: true,
});
try {
  await app.ready();
  const response = await app.inject({ method: 'GET', url: '/openapi.json' });
  if (response.statusCode !== 200) throw new Error('OpenAPI generation failed');
  process.stdout.write(JSON.stringify(response.json(), null, 2) + '\n');
} finally {
  await app.close();
}
