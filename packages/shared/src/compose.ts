import { z } from 'zod';

export const draftStatus = z.enum([
  'draft',
  'queued',
  'sending',
  'sent',
  'failed',
  'unknown',
]);
const address = z.string().trim().max(254).pipe(z.email());
const recipients = z.array(address).max(50);
const noNul = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !value.includes('\0'));
const fields = {
  mailboxId: z.uuid(),
  to: recipients,
  cc: recipients,
  bcc: recipients,
  subject: noNul(998).refine((value) => !/[\r\n]/.test(value)),
  text: noNul(110_000),
  html: noNul(160_000),
};
export const maxAttachmentBytes = 3 * 1024 * 1024;
export const maxDraftBytes = 5 * 1024 * 1024;
export const inlineMediaTypes = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
] as const;
export const draftFileSchema = z.object({
  id: z.uuid(),
  filename: z.string(),
  mediaType: z.string(),
  size: z.number(),
  inline: z.boolean(),
});
export const draftSchema = z.object({
  ...fields,
  id: z.uuid(),
  revision: z.number().int().positive(),
  status: draftStatus,
  dueAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime(),
  deliveredAt: z.iso.datetime().nullable(),
  deliveryNote: z.string().nullable(),
  threadId: z.uuid().nullable(),
  sourceMessageId: z.uuid().nullable(),
  files: z.array(draftFileSchema),
});
export const draftListSchema = z.array(
  draftSchema.omit({ html: true, text: true, files: true }),
);
export const draftCreateSchema = z
  .object({
    mailboxId: fields.mailboxId,
    sourceMessageId: z.uuid().optional(),
    mode: z.enum(['reply', 'reply-all', 'forward']).optional(),
    starter: z.enum(['follow-up', 'delegate', 'triage-reply']).optional(),
    suggestion: z
      .object({ jobId: z.uuid(), index: z.number().int().min(0).max(2) })
      .optional(),
  })
  .refine(
    ({ sourceMessageId, mode, suggestion, starter }) =>
      Boolean(sourceMessageId) === Boolean(mode) &&
      (!suggestion || mode === 'reply') &&
      (!starter ||
        (starter === 'delegate' ? mode === 'forward' : mode === 'reply')),
  );
export const draftEditSchema = z.object({
  ...fields,
  revision: z.number().int().positive(),
});
export const sendDraftSchema = z.object({
  revision: z.number().int().positive(),
  scheduledFor: z.iso.datetime().optional(),
  guardOverride: z.boolean().optional(),
});
export const draftFileUploadSchema = z.object({
  filename: noNul(240)
    .min(1)
    .refine((value) => !/[/\\\r\n]/.test(value)),
  mediaType: z
    .string()
    .max(120)
    .regex(/^[\w.+-]+\/[\w.+-]+$/),
  inline: z.boolean().default(false),
  content: z
    .string()
    .max(Math.ceil(maxAttachmentBytes / 3) * 4)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
export const composePreferencesSchema = z.object({
  signature: noNul(4_000),
  undoSeconds: z.number().int().min(10).max(30),
});
export type ComposePreferences = z.infer<typeof composePreferencesSchema>;
export type Draft = z.infer<typeof draftSchema>;
export type DraftFile = z.infer<typeof draftFileSchema>;
export type DraftEdit = z.infer<typeof draftEditSchema>;

export const deliveryQueueName = 'quill-delivery';
export const draftSendJob = 'send-draft';
export const draftSendOptions = (id: string, delay = 0) => ({
  jobId: `send-${id}`,
  delay,
  removeOnComplete: true,
  removeOnFail: true,
});
