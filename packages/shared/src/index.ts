import { z } from 'zod';

export const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().min(12).max(128),
});

export const accountSchema = z.object({
  id: z.uuid(),
  email: z.email(),
});

export const errorSchema = z.object({ message: z.string() });
export const healthSchema = z.object({ status: z.enum(['ok', 'unavailable']) });

export type Account = z.infer<typeof accountSchema>;
export type Credentials = z.infer<typeof credentialsSchema>;

export * from './mail.ts';

export * from './compose.ts';
export * from './ai.ts';
export * from './assistant.ts';
export * from './oauth.ts';
