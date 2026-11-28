import { mailboxKey } from '@quill/email-providers';
import { z } from 'zod';
import { createApp } from './app.js';

const config = z
  .object({
    DATABASE_URL: z.url({ protocol: /^postgres(?:ql)?$/ }),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    ENCRYPTION_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/),
    ALLOW_LOCAL_MAIL: z.enum(['true', 'false']).default('false'),
    APP_URL: z.url({ protocol: /^https?$/ }),
    SESSION_SECRET: z.string().regex(/^[a-fA-F0-9]{64}$/),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    API_HOST: z.string().default('127.0.0.1'),
  })
  .safeParse(process.env);

if (!config.success) {
  console.error(
    'Invalid API configuration:',
    config.error.issues.map((issue) => issue.path.join('.')).join(', '),
  );
  process.exit(1);
}

const env = config.data;
const app = createApp({
  databaseUrl: env.DATABASE_URL,
  redisUrl: env.REDIS_URL,
  encryptionKey: mailboxKey(env.ENCRYPTION_KEY),
  allowLocalMail: env.ALLOW_LOCAL_MAIL === 'true',
  appOrigin: new URL(env.APP_URL).origin,
  sessionSecret: env.SESSION_SECRET,
});

try {
  await app.listen({ port: env.API_PORT, host: env.API_HOST });
} catch {
  console.error('API could not start');
  await app.close();
  process.exit(1);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => void app.close());
}
