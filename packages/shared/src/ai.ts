import { z } from 'zod';

export const aiSettingsSchema = z.object({
  enabled: z.boolean(),
  summaries: z.boolean(),
  replies: z.boolean(),
  voice: z.boolean(),
  answers: z.boolean(),
  embeddings: z.boolean(),
  model: z.enum(['default', 'gpt-4.1-mini', 'gpt-4.1-nano', 'gpt-4.1']),
});

export const defaultAiSettings = {
  enabled: false,
  summaries: true,
  replies: true,
  voice: true,
  answers: true,
  embeddings: true,
  model: 'default',
} satisfies AiSettings;

export const aiRequestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('summary'), threadId: z.uuid() }),
  z.object({ kind: z.literal('changes'), threadId: z.uuid() }),
  z.object({
    kind: z.literal('reply'),
    threadId: z.uuid(),
    messageId: z.uuid(),
    intent: z.string().trim().max(600).default(''),
    matchVoice: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('ask'),
    question: z.string().trim().min(2).max(600),
    mailboxId: z.uuid().optional(),
  }),
  z.object({
    kind: z.literal('search'),
    question: z.string().trim().min(2).max(600),
    mailboxId: z.uuid().optional(),
  }),
]);

export const aiCitationSchema = z.object({
  messageId: z.uuid(),
  threadId: z.uuid(),
  subject: z.string(),
  receivedAt: z.iso.datetime(),
});

export const aiOutputSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.enum(['summary', 'changes']),
    text: z.string().min(1).max(420),
  }),
  z.object({
    kind: z.literal('reply'),
    suggestions: z
      .array(
        z.object({
          label: z.string().min(1).max(90),
          text: z.string().min(1).max(3000),
        }),
      )
      .min(1)
      .max(3),
    personalized: z.boolean(),
  }),
  z.object({
    kind: z.enum(['ask', 'search']),
    answer: z.string().min(1).max(2200),
    citations: z.array(aiCitationSchema).max(8),
  }),
]);

export const aiJobSchema = z.object({
  id: z.uuid(),
  status: z.enum(['queued', 'running', 'ready', 'failed']),
  demo: z.boolean(),
  output: aiOutputSchema.nullable(),
});

export const aiControlSchema = z.object({
  settings: aiSettingsSchema,
  available: z.boolean(),
  defaultModel: z.string(),
  usage: z.array(
    z.object({
      kind: z.string(),
      requests: z.number(),
      input: z.number(),
      output: z.number(),
      estimatedUsd: z.number(),
      unpriced: z.number(),
    }),
  ),
});

export type AiSettings = z.infer<typeof aiSettingsSchema>;
export type AiRequest = z.infer<typeof aiRequestSchema>;
export type AiOutput = z.infer<typeof aiOutputSchema>;
