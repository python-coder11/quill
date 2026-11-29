import { z } from 'zod';

export const oauthProviderSchema = z.enum(['gmail', 'microsoft']);
export const mailboxProviderSchema = z.enum([
  'imap',
  'demo',
  'gmail',
  'microsoft',
]);
export const oauthOptionsSchema = z.object({
  gmail: z.boolean(),
  microsoft: z.boolean(),
});
export const oauthStartSchema = z.object({
  url: z.url({ protocol: /^https$/ }),
});
export const pushDeviceSchema = z.object({
  token: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(?:[a-f0-9]{2}){16,256}$/),
  environment: z.enum(['sandbox', 'production']),
});
export type OAuthProvider = z.infer<typeof oauthProviderSchema>;
