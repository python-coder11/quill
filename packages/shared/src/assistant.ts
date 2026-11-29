import { z } from 'zod';

export const assistantTabSchema = z.enum([
  'brief',
  'loops',
  'bundles',
  'triage',
  'gate',
  'snoozed',
  'people',
  'activity',
]);
export type AssistantTab = z.infer<typeof assistantTabSchema>;
export const assistantSettingsSchema = z.object({
  loops: z.boolean(),
  bundles: z.boolean(),
  brief: z.boolean(),
  gate: z.boolean(),
  guard: z.boolean(),
});
export const defaultAssistantSettings = {
  loops: true,
  bundles: true,
  brief: true,
  gate: false,
  guard: true,
} satisfies z.infer<typeof assistantSettingsSchema>;
export const snoozeConditionSchema = z.enum([
  'time',
  'desktop',
  'after-reply',
  'no-reply',
]);
export const snoozeSchema = z.object({
  condition: snoozeConditionSchema,
  wakeAt: z.iso.datetime(),
  sender: z.string().max(320).optional(),
});
export const bundleNameSchema = z.string().trim().min(1).max(64);
export const assistantMessageSchema = z.object({
  id: z.uuid(),
  threadId: z.uuid(),
  mailboxId: z.uuid(),
  subject: z.string(),
  sender: z.string(),
  address: z.string().nullable(),
  preview: z.string(),
  receivedAt: z.iso.datetime(),
  own: z.boolean(),
  canUnsubscribe: z.boolean(),
});
const loopKindSchema = z.enum(['promised', 'waiting', 'question', 'deadline']);
export const assistantBoardSchema = z.object({
  settings: assistantSettingsSchema,
  loops: z.array(
    z.object({
      source: assistantMessageSchema,
      kind: loopKindSchema,
      text: z.string(),
      due: z.string().nullable(),
      status: z.enum(['open', 'done', 'overdue']),
      counterparty: z.string().nullable(),
      nudge: z.boolean(),
    }),
  ),
  bundles: z.array(
    z.object({
      title: bundleNameSchema,
      noise: z.boolean(),
      members: z.array(
        z.object({ source: assistantMessageSchema, reason: z.string() }),
      ),
    }),
  ),
  brief: z.object({
    reply: z.array(assistantMessageSchema),
    deadlines: z.array(
      z.object({
        source: assistantMessageSchema,
        text: z.string(),
        due: z.string(),
      }),
    ),
  }),
  triage: z.array(assistantMessageSchema),
  gate: z.array(
    z.object({
      source: assistantMessageSchema,
      risk: z.enum(['review', 'high']),
      reason: z.string(),
      decision: z.enum(['pending', 'later', 'block']),
    }),
  ),
  snoozed: z.array(
    z.object({ source: assistantMessageSchema, snooze: snoozeSchema }),
  ),
  people: z.array(
    z.object({
      address: z.string(),
      name: z.string(),
      lastAt: z.iso.datetime(),
      history: z.array(assistantMessageSchema),
      openLoops: z.number().int(),
      nudge: z.string().nullable(),
    }),
  ),
  activity: z.array(
    z.object({
      id: z.uuid(),
      label: z.string(),
      createdAt: z.iso.datetime(),
      undone: z.boolean(),
    }),
  ),
});

export const assistantActionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('loop'),
    messageId: z.uuid(),
    loop: loopKindSchema,
    done: z.boolean(),
  }),
  z.object({
    kind: z.literal('bundle'),
    threadId: z.uuid(),
    title: bundleNameSchema.nullable(),
  }),
  z.object({
    kind: z.literal('clear'),
    title: bundleNameSchema,
    threads: z.array(z.uuid()).min(1).max(150),
  }),
  z.object({
    kind: z.literal('gate'),
    messageId: z.uuid(),
    decision: z.enum(['allow', 'block', 'later']),
  }),
  z.object({
    kind: z.literal('snooze'),
    threadId: z.uuid(),
    snooze: snoozeSchema.nullable(),
  }),
  z.object({ kind: z.literal('desktop') }),
  z.object({ kind: z.literal('quiet'), messageId: z.uuid() }),
  z.object({ kind: z.literal('settings'), settings: assistantSettingsSchema }),
  z.object({ kind: z.literal('undo'), id: z.uuid() }),
]);
export const guardIssueSchema = z.object({
  kind: z.enum(['attachment', 'recipient', 'question', 'tone', 'overnight']),
  text: z.string(),
  rewrite: z.string().optional(),
});
export type AssistantAction = z.infer<typeof assistantActionSchema>;
export type AssistantSettings = z.infer<typeof assistantSettingsSchema>;
export type Snooze = z.infer<typeof snoozeSchema>;
export type AssistantBoard = z.infer<typeof assistantBoardSchema>;
export type AssistantMessage = z.infer<typeof assistantMessageSchema>;
export type GuardIssue = z.infer<typeof guardIssueSchema>;

export const unsubscribeResponseSchema = z.object({ url: z.url() });
export const sendCheckSchema = z.object({ issues: z.array(guardIssueSchema) });
