import { mailboxProviderSchema } from './oauth.ts';
import { z } from 'zod';

const hostname = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(253)
  .regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/);

export const endpointSchema = z.object({
  host: hostname,
  port: z.number().int().min(1).max(65535),
  security: z.enum(['tls', 'starttls', 'none']),
});

export const serverSettingsSchema = z.object({
  imap: endpointSchema,
  smtp: endpointSchema,
});
export const connectMailboxSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  username: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(512),
  smtpUsername: z.string().trim().min(1).max(320).optional(),
  smtpPassword: z.string().min(1).max(512).optional(),
  ...serverSettingsSchema.shape,
});
export const discoverySchema = z.object({
  email: connectMailboxSchema.shape.email,
});
export const discoveryResultSchema = serverSettingsSchema
  .extend({
    providerName: z.string(),
    appPasswordRecommended: z.boolean(),
  })
  .nullable();

export const mailboxSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  provider: mailboxProviderSchema,
  syncStatus: z.enum(['queued', 'syncing', 'ready', 'error']),
  syncFolder: z.string().nullable(),
  syncProcessed: z.number().int().nonnegative(),
  syncTotal: z.number().int().nonnegative(),
  lastSyncedAt: z.iso.datetime().nullable(),
});
export const folderSchema = z.object({
  id: z.uuid(),
  mailboxId: z.uuid(),
  name: z.string(),
  role: z.string().nullable(),
});
export const mailboxOverviewSchema = z.object({
  mailboxes: z.array(mailboxSchema),
  folders: z.array(folderSchema),
});

export const threadQuerySchema = z.object({
  mailboxId: z.uuid().optional(),
  folderId: z.uuid().optional(),
  search: z.string().trim().min(1).max(350).optional(),
  cursor: z
    .string()
    .refine((value) => {
      const [date, id, extra] = value.split('_');
      return (
        extra === undefined &&
        z.iso.datetime().safeParse(date).success &&
        z.uuid().safeParse(id).success
      );
    })
    .optional(),
});
export const threadRowSchema = z.object({
  id: z.uuid(),
  mailboxId: z.uuid(),
  sender: z.string(),
  subject: z.string(),
  preview: z.string(),
  summary: z.string().optional(),
  latestAt: z.iso.datetime(),
  messageCount: z.number().int().positive(),
  unread: z.boolean(),
});
export const threadPageSchema = z.object({
  items: z.array(threadRowSchema),
  nextCursor: z.string().nullable(),
});
export const threadDetailSchema = z.object({
  id: z.uuid(),
  subject: z.string(),
  mailboxEmail: z.string(),
  mailboxId: z.uuid(),
  messages: z.array(
    z.object({
      id: z.uuid(),
      sender: z.string(),
      senderAddress: z.string().nullable(),
      recipients: z.array(z.string()),
      subject: z.string(),
      text: z.string(),
      html: z.string().nullable(),
      canLoadImages: z.boolean(),
      imagesTrusted: z.boolean(),
      receivedAt: z.iso.datetime(),
      attachments: z.array(
        z.object({
          id: z.uuid(),
          filename: z.string().nullable(),
          mediaType: z.string(),
          size: z.number().nullable(),
          contentId: z.string().nullable(),
        }),
      ),
    }),
  ),
});
export const senderImagePreferenceSchema = z.object({
  sender: z.string().trim().toLowerCase().max(320).pipe(z.email()),
  trusted: z.boolean(),
});
export const okSchema = z.object({ ok: z.literal(true) });

export type Endpoint = z.infer<typeof endpointSchema>;
export type MailboxConnection = z.infer<typeof connectMailboxSchema>;
export type Mailbox = z.infer<typeof mailboxSchema>;
export type Folder = z.infer<typeof folderSchema>;
export type ThreadRow = z.infer<typeof threadRowSchema>;
export type ThreadDetail = z.infer<typeof threadDetailSchema>;

export const mailQueueName = 'quill-jobs';
export const mailboxSyncJob = 'sync-mailbox';
export const syncJobId = (mailboxId: string) => `sync-${mailboxId}`;
export const syncJobOptions = (mailboxId: string) => ({
  jobId: syncJobId(mailboxId),
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 2_000 },
  removeOnComplete: true,
  removeOnFail: true,
});
