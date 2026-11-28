import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: '../../packages/mail-store/src/schema.ts',
  out: './drizzle',
});
