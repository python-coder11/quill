import { createHash } from 'node:crypto';
import {
  answerSchema,
  createOpenAiProvider,
  defaultChatModel,
  embeddingModel,
  learnStyle,
  overviewSchema,
  plainExcerpt,
  queryTerms,
  sentences,
  suggestionSchema,
} from '@quill/ai';
import type { AiProvider, Usage } from '@quill/ai';
import { defaultAiSettings } from '@quill/shared';
import type { AiOutput, AiRequest, AiSettings } from '@quill/shared';
import {
  and,
  asc,
  cosineDistance,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNull,
  lt,
  ne,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import type { Database } from './client.ts';
import {
  aiJobs,
  aiPreferences,
  aiStyleProfiles,
  aiThreadViews,
  aiUsage,
  folderMessages,
  folders,
  mailboxAccounts,
  messages,
  threads,
} from './schema.ts';

type Job = typeof aiJobs.$inferSelect;
const unavailableAnswer =
  'I couldn’t find enough information in this mailbox to answer that.';
const fingerprint = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const aiQueueName = 'quill-ai';
export const aiAvailable = () => Boolean(process.env.OPENAI_API_KEY?.trim());
export { defaultChatModel };

const feature = {
  summary: 'summaries',
  changes: 'summaries',
  reply: 'replies',
  ask: 'answers',
  search: 'embeddings',
} as const;

export async function aiSettings(db: Database, userId: string) {
  const [row] = await db
    .select()
    .from(aiPreferences)
    .where(eq(aiPreferences.userId, userId));
  return row?.settings ?? defaultAiSettings;
}

export async function saveAiSettings(
  db: Database,
  userId: string,
  settings: AiSettings,
) {
  await db.transaction(async (tx) => {
    await tx
      .insert(aiPreferences)
      .values({ userId, settings })
      .onConflictDoUpdate({
        target: aiPreferences.userId,
        set: { settings, changedAt: sql`clock_timestamp()` },
      });
    if (!settings.enabled) {
      await tx
        .delete(aiJobs)
        .where(and(eq(aiJobs.userId, userId), eq(aiJobs.demo, false)));
      await tx
        .delete(aiStyleProfiles)
        .where(eq(aiStyleProfiles.userId, userId));
    }
    if (!settings.enabled || !settings.embeddings) {
      await tx
        .update(messages)
        .set({ embedding: null, embeddingModel: null })
        .where(
          and(
            sql`${messages.embeddingModel} is not null`,
            inArray(
              messages.mailboxId,
              tx
                .select({ id: mailboxAccounts.id })
                .from(mailboxAccounts)
                .where(eq(mailboxAccounts.userId, userId)),
            ),
          ),
        );
    }
    if (!settings.voice)
      await tx
        .delete(aiStyleProfiles)
        .where(eq(aiStyleProfiles.userId, userId));
  });
}

export async function aiControl(db: Database, userId: string) {
  const [settings, usage] = await Promise.all([
    aiSettings(db, userId),
    db
      .select({
        kind: aiUsage.kind,
        requests: sql<number>`count(*)`.mapWith(Number),
        input: sql<number>`sum(${aiUsage.input})`.mapWith(Number),
        output: sql<number>`sum(${aiUsage.output})`.mapWith(Number),
        estimatedUsd:
          sql<number>`coalesce(sum(${aiUsage.microdollars}), 0) / 1000000.0`.mapWith(
            Number,
          ),
        unpriced:
          sql<number>`count(*) filter (where ${aiUsage.microdollars} is null)`.mapWith(
            Number,
          ),
      })
      .from(aiUsage)
      .where(
        and(
          eq(aiUsage.userId, userId),
          sql`${aiUsage.createdAt} >= now() - interval '30 days'`,
        ),
      )
      .groupBy(aiUsage.kind)
      .orderBy(aiUsage.kind),
  ]);
  return {
    settings,
    available: aiAvailable(),
    defaultModel: defaultChatModel(),
    usage,
  };
}

function activeMessage(db: Database) {
  return exists(
    db
      .select({ id: folderMessages.messageId })
      .from(folderMessages)
      .where(eq(folderMessages.messageId, messages.id)),
  );
}

function mailVersion(threadId: typeof threads.id | null, mailboxId?: string) {
  return sql<string>`(select md5(coalesce(string_agg(ai_message.id::text, ',' order by ai_message.id), ''))
    from messages as ai_message
    where ${threadId ? sql`ai_message.thread_id = ${threadId}` : sql`ai_message.mailbox_id = ${mailboxId}::uuid`}
    and exists (select 1 from folder_messages where folder_messages.message_id = ai_message.id))`;
}

export async function submitAi(
  db: Database,
  userId: string,
  request: AiRequest,
) {
  const settings = await aiSettings(db, userId);
  if (!settings[feature[request.kind]])
    return { reason: 'This feature is turned off in AI settings.' };

  let thread: { id: string; latest: Date } | undefined;
  let mailbox: { id: string; provider: string } | undefined;
  if (request.kind === 'ask' || request.kind === 'search') {
    [mailbox] = await db
      .select({ id: mailboxAccounts.id, provider: mailboxAccounts.provider })
      .from(mailboxAccounts)
      .where(
        and(
          eq(mailboxAccounts.userId, userId),
          request.mailboxId
            ? eq(mailboxAccounts.id, request.mailboxId)
            : undefined,
          !request.mailboxId && (!settings.enabled || !aiAvailable())
            ? eq(mailboxAccounts.provider, 'demo')
            : undefined,
        ),
      )
      .orderBy(
        sql`${mailboxAccounts.provider} = 'demo'`,
        asc(mailboxAccounts.id),
      )
      .limit(1);
  } else {
    const [row] = await db
      .select({
        id: threads.id,
        latest: threads.latestMessageAt,
        mailboxId: threads.mailboxId,
        provider: mailboxAccounts.provider,
      })
      .from(threads)
      .innerJoin(mailboxAccounts, eq(threads.mailboxId, mailboxAccounts.id))
      .where(
        and(
          eq(threads.id, request.threadId),
          eq(mailboxAccounts.userId, userId),
        ),
      );
    if (row) {
      thread = row;
      mailbox = { id: row.mailboxId, provider: row.provider };
    }
  }
  if (!mailbox) return { reason: 'No eligible mailbox was found.' };
  const demo = mailbox.provider === 'demo';
  if (!demo && (!settings.enabled || !aiAvailable()))
    return {
      reason:
        'Private mailbox AI is off or unavailable. You can try these features with the demo mailbox.',
    };
  const [version] = await db
    .select({ value: mailVersion(thread ? threads.id : null, mailbox.id) })
    .from(threads)
    .where(
      and(
        eq(threads.mailboxId, mailbox.id),
        thread ? eq(threads.id, thread.id) : undefined,
      ),
    )
    .limit(1);
  if (request.kind === 'reply') {
    const [message] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.id, request.messageId),
          eq(messages.threadId, request.threadId),
          activeMessage(db),
        ),
      );
    if (!message) return { reason: 'Message not found.' };
  }
  const model = demo
    ? 'demo-v1'
    : settings.model === 'default'
      ? defaultChatModel()
      : settings.model;
  let since: Date | undefined;
  if (request.kind === 'changes' && thread) {
    const [view] = await db
      .select()
      .from(aiThreadViews)
      .where(
        and(
          eq(aiThreadViews.userId, userId),
          eq(aiThreadViews.threadId, thread.id),
        ),
      );
    since = view?.viewedThrough;
    await db
      .insert(aiThreadViews)
      .values({ userId, threadId: thread.id, viewedThrough: thread.latest })
      .onConflictDoUpdate({
        target: [aiThreadViews.userId, aiThreadViews.threadId],
        set: {
          viewedThrough: sql`greatest(${aiThreadViews.viewedThrough}, excluded.viewed_through)`,
        },
      });
  }

  const window =
    request.kind === 'ask' ||
    request.kind === 'search' ||
    request.kind === 'reply'
      ? Math.floor(Date.now() / 300_000)
      : undefined;
  const sourceVersion = version?.value ?? '';
  const effectiveOptions =
    request.kind === 'reply'
      ? { voice: settings.voice && request.matchVoice !== false }
      : request.kind === 'ask'
        ? { embeddings: settings.embeddings }
        : null;
  const key = fingerprint([
    3,
    request,
    model,
    mailbox.id,
    sourceVersion,
    since,
    window,
    effectiveOptions,
  ]);
  const [created] = await db
    .insert(aiJobs)
    .values({
      userId,
      key,
      model,
      demo,
      request,
      sourceVersion,
      kind: request.kind,
      threadId: thread?.id,
      mailboxId: mailbox.id,
      since,
    })
    .onConflictDoNothing()
    .returning();
  if (created) return { job: created };
  const jobKey = and(eq(aiJobs.userId, userId), eq(aiJobs.key, key));
  const [retried] = await db
    .update(aiJobs)
    .set({ status: 'queued', updatedAt: new Date() })
    .where(
      and(
        jobKey,
        eq(aiJobs.status, 'failed'),
        lt(aiJobs.updatedAt, new Date(Date.now() - 120_000)),
      ),
    )
    .returning();
  if (retried) return { job: retried };
  const [existing] = await db.select().from(aiJobs).where(jobKey);
  return existing
    ? { job: existing }
    : { reason: 'AI is temporarily unavailable.' };
}

export async function ownedAiJob(db: Database, userId: string, id: string) {
  const [row] = await db
    .select()
    .from(aiJobs)
    .where(and(eq(aiJobs.id, id), eq(aiJobs.userId, userId)));
  if (!row) return undefined;
  const settings = await aiSettings(db, userId);
  return settings[feature[row.request.kind]] && (row.demo || settings.enabled)
    ? row
    : undefined;
}

export async function readSummaries(
  db: Database,
  userId: string,
  ids: string[],
) {
  const settings = await aiSettings(db, userId);
  if (!settings.summaries || !ids.length) return new Map<string, string>();
  const rows = await db
    .selectDistinctOn([aiJobs.threadId], {
      id: aiJobs.threadId,
      output: aiJobs.output,
    })
    .from(aiJobs)
    .innerJoin(threads, eq(threads.id, aiJobs.threadId))
    .where(
      and(
        eq(aiJobs.userId, userId),
        eq(aiJobs.kind, 'summary'),
        eq(aiJobs.status, 'ready'),
        inArray(aiJobs.threadId, ids),
        eq(aiJobs.sourceVersion, mailVersion(threads.id)),
        settings.enabled
          ? or(
              eq(aiJobs.demo, true),
              eq(
                aiJobs.model,
                settings.model === 'default'
                  ? defaultChatModel()
                  : settings.model,
              ),
            )
          : eq(aiJobs.demo, true),
      ),
    )
    .orderBy(aiJobs.threadId, desc(aiJobs.updatedAt));
  return new Map(
    rows.flatMap(({ id, output }) =>
      id && output?.kind === 'summary' ? [[id, output.text] as const] : [],
    ),
  );
}

export async function scheduleSummaries(db: Database) {
  const selectedModel = sql`coalesce(nullif(${aiPreferences.settings}->>'model', 'default'), ${defaultChatModel()})`;
  const rows = await db
    .select({ userId: mailboxAccounts.userId, threadId: threads.id })
    .from(threads)
    .innerJoin(mailboxAccounts, eq(threads.mailboxId, mailboxAccounts.id))
    .leftJoin(aiPreferences, eq(aiPreferences.userId, mailboxAccounts.userId))
    .where(
      and(
        sql`coalesce(${aiPreferences.settings}->>'summaries', 'true') = 'true'`,
        or(
          eq(mailboxAccounts.provider, 'demo'),
          aiAvailable()
            ? sql`${aiPreferences.settings}->>'enabled' = 'true'`
            : undefined,
        ),
        exists(
          db
            .select({ id: messages.id })
            .from(messages)
            .where(and(eq(messages.threadId, threads.id), activeMessage(db))),
        ),
        notExists(
          db
            .select({ id: aiJobs.id })
            .from(aiJobs)
            .where(
              and(
                eq(aiJobs.threadId, threads.id),
                eq(aiJobs.kind, 'summary'),
                or(eq(aiJobs.demo, true), eq(aiJobs.model, selectedModel)),
                eq(aiJobs.sourceVersion, mailVersion(threads.id)),
                or(
                  ne(aiJobs.status, 'failed'),
                  gt(aiJobs.updatedAt, new Date(Date.now() - 120_000)),
                ),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(threads.latestMessageAt))
    .limit(24);
  await Promise.all(
    rows.map(({ userId, threadId }) =>
      submitAi(db, userId, { kind: 'summary', threadId }),
    ),
  );
}

async function meter(db: Database, userId: string, kind: string, usage: Usage) {
  await db.insert(aiUsage).values({ userId, kind, ...usage });
}

const messageColumns = {
  id: messages.id,
  threadId: messages.threadId,
  subject: sql<string>`left(${messages.subject}, 300)`,
  text: sql<string>`left(${messages.bodyText}, 2200)`,
  receivedAt: messages.receivedAt,
};

async function styleFor(
  db: Database,
  userId: string,
  mailboxId: string,
  recipient: string | null,
) {
  const samples = await db
    .select({
      id: messages.id,
      text: sql<string>`left(${messages.bodyText}, 2200)`,
      recipient: sql<string | null>`lower(${messages.recipients}[1])`,
    })
    .from(messages)
    .innerJoin(mailboxAccounts, eq(mailboxAccounts.id, messages.mailboxId))
    .where(
      and(
        eq(mailboxAccounts.userId, userId),
        eq(messages.mailboxId, mailboxId),
        eq(messages.senderAddress, mailboxAccounts.email),
        exists(
          db
            .select({ id: folderMessages.messageId })
            .from(folderMessages)
            .innerJoin(folders, eq(folderMessages.folderId, folders.id))
            .where(
              and(
                eq(folderMessages.messageId, messages.id),
                eq(folders.role, 'sent'),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(messages.receivedAt), desc(messages.id))
    .limit(30);
  const counts = new Map<string, number>();
  for (const sample of samples)
    if (sample.recipient)
      counts.set(sample.recipient, (counts.get(sample.recipient) ?? 0) + 1);
  const familiar = (address: string | null) =>
    Boolean(address && (counts.get(address.toLowerCase()) ?? 0) >= 3);
  const version = fingerprint(samples.map(({ id }) => id));
  const condition = and(
    eq(aiStyleProfiles.userId, userId),
    eq(aiStyleProfiles.mailboxId, mailboxId),
  );
  const [cached] = await db.select().from(aiStyleProfiles).where(condition);
  const profile =
    cached?.fingerprint === version
      ? cached.profile
      : learnStyle(
          samples.map((sample) => ({
            text: sample.text,
            familiar: familiar(sample.recipient),
          })),
        );
  if (profile && cached?.fingerprint !== version) {
    await db
      .insert(aiStyleProfiles)
      .values({ userId, mailboxId, fingerprint: version, profile })
      .onConflictDoUpdate({
        target: [aiStyleProfiles.userId, aiStyleProfiles.mailboxId],
        set: { fingerprint: version, profile },
      });
  }
  return (
    profile?.variants[familiar(recipient) ? 'familiar' : 'other'] ??
    profile?.general
  );
}

async function answerInbox(
  db: Database,
  job: Job,
  request: Extract<AiRequest, { kind: 'ask' | 'search' }>,
  provider: AiProvider | undefined,
  semantic: boolean,
): Promise<AiOutput> {
  const { question, kind } = request;
  const unavailable = {
    kind,
    answer: unavailableAnswer,
    citations: [],
  } as const;
  const terms = queryTerms(question);
  const search = sql`to_tsquery('simple', ${terms
    .map((term) => term.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(Boolean)
    .join(' | ')})`;
  const owned = and(
    eq(messages.mailboxId, job.mailboxId),
    eq(mailboxAccounts.userId, job.userId),
    activeMessage(db),
  );
  const lexical = terms.length
    ? await db
        .select(messageColumns)
        .from(messages)
        .innerJoin(mailboxAccounts, eq(mailboxAccounts.id, messages.mailboxId))
        .where(and(owned, sql`${messages.search} @@ ${search}`))
        .orderBy(
          desc(sql`ts_rank_cd(${messages.search}, ${search})`),
          desc(messages.receivedAt),
        )
        .limit(8)
    : [];
  let semanticMatches: typeof lexical = [];
  if (provider && semantic) {
    try {
      const model = embeddingModel();
      const result = await provider.embed(model, plainExcerpt(question, 600));
      await meter(db, job.userId, 'semantic search', result.usage);
      const distance = cosineDistance(messages.embedding, result.value);
      semanticMatches = await db
        .select(messageColumns)
        .from(messages)
        .innerJoin(mailboxAccounts, eq(mailboxAccounts.id, messages.mailboxId))
        .where(
          and(
            owned,
            eq(messages.embeddingModel, model),
            sql`${distance} < 0.65`,
          ),
        )
        .orderBy(asc(distance))
        .limit(5);
    } catch {
      // Full-text results remain available if embeddings are unavailable.
    }
  }
  const candidates = [
    ...new Map(
      [
        ...lexical.slice(0, semanticMatches.length ? 4 : 8),
        ...semanticMatches,
      ].map((row) => [row.id, row]),
    ).values(),
  ].slice(0, 8);
  if (!candidates.length) return { ...unavailable, citations: [] };
  const cite = (row: (typeof candidates)[number]) => ({
    messageId: row.id,
    threadId: row.threadId,
    subject: row.subject,
    receivedAt: row.receivedAt.toISOString(),
  });
  if (kind === 'search') {
    const ranked = semanticMatches.length ? semanticMatches : lexical;
    return {
      kind,
      answer: semanticMatches.length
        ? 'Related messages ranked by meaning.'
        : 'Related messages ranked by matching words.',
      citations: ranked.slice(0, 8).map(cite),
    };
  }
  if (!provider) {
    const matches = candidates
      .flatMap((row) =>
        sentences(plainExcerpt(row.text, 1200)).map((sentence) => ({
          row,
          sentence,
          score: terms.filter((term) => queryTerms(sentence).includes(term))
            .length,
        })),
      )
      .sort((a, b) => b.score - a.score);
    const best = matches[0];
    if (!best?.score) return { ...unavailable, citations: [] };
    return {
      kind: 'ask',
      answer: best.sentence.slice(0, 1200),
      citations: [cite(best.row)],
    };
  }
  const result = await provider.structured(
    job.model,
    'Answer the question using only these numbered mail excerpts. Cite the numbered sources for all claims. If they do not answer the question, return an empty sources array.',
    {
      question: plainExcerpt(question, 600),
      excerpts: candidates.map((row, index) => ({
        source: index + 1,
        subject: plainExcerpt(row.subject, 160),
        text: plainExcerpt(row.text, 900),
      })),
    },
    answerSchema,
  );
  await meter(db, job.userId, 'ask', result.usage);
  const sources = [...new Set(result.value.sources)];
  if (!sources.length || sources.some((source) => source > candidates.length))
    return { ...unavailable, citations: [] };
  return {
    kind: 'ask',
    answer: result.value.answer,
    citations: sources.map((source) => cite(candidates[source - 1]!)),
  };
}

function demoIntentDraft(intent: string) {
  const day = intent.match(
    /\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/i,
  )?.[0];
  const simpleDay = day
    ? day[0]!.toUpperCase() + day.slice(1).toLowerCase()
    : undefined;
  if (
    /\b(decline|can.t make|say no|can.t attend|unavailable|reschedule|pass on)\b/i.test(
      intent,
    )
  ) {
    return simpleDay
      ? `Thanks for asking! I can’t make the proposed time. Would ${simpleDay} work instead?`
      : 'Thanks for thinking of me! I’m going to have to pass this time. I appreciate the invitation.';
  }
  if (/\b(accept|say yes|confirm|works for me|agree)\b/i.test(intent)) {
    return simpleDay
      ? `Thanks for checking. ${simpleDay} works for me!`
      : 'Thanks for checking. That works for me!';
  }
  if (/\b(details|clarify|more info|what time)\b/i.test(intent)) {
    return 'Thanks for reaching out. Could you share a bit more detail so I can get back to you?';
  }
  return `Thanks for reaching out.

[${intent}]`;
}

async function runJob(
  db: Database,
  job: Job,
  request: AiRequest,
  settings: AiSettings,
  provider: AiProvider | undefined,
): Promise<AiOutput> {
  if (request.kind === 'ask' || request.kind === 'search')
    return answerInbox(db, job, request, provider, settings.embeddings);
  const rows = await db
    .select({ ...messageColumns, senderAddress: messages.senderAddress })
    .from(messages)
    .innerJoin(mailboxAccounts, eq(mailboxAccounts.id, messages.mailboxId))
    .where(
      and(
        eq(messages.threadId, request.threadId),
        eq(mailboxAccounts.userId, job.userId),
        activeMessage(db),
        request.kind === 'changes' && job.since
          ? gt(messages.receivedAt, job.since)
          : undefined,
      ),
    )
    .orderBy(
      ...(request.kind === 'reply'
        ? [desc(eq(messages.id, request.messageId))]
        : []),
      desc(messages.receivedAt),
      desc(messages.id),
    )
    .limit(request.kind === 'reply' ? 4 : 12);
  if (request.kind === 'changes' && (!job.since || !rows.length)) {
    return {
      kind: 'changes',
      text: job.since
        ? 'No new messages since your last visit.'
        : 'Quill will track new messages after this visit.',
    };
  }
  if (request.kind === 'summary') {
    const [version] = await db
      .select({ value: mailVersion(threads.id) })
      .from(threads)
      .where(eq(threads.id, request.threadId));
    if (version?.value !== job.sourceVersion) throw new Error('Thread changed');
  }
  const [latest] = rows;
  if (!latest) throw new Error('Thread no longer available');
  const excerpts = rows.map(({ subject, text }) => ({
    subject: plainExcerpt(subject, 160),
    text: plainExcerpt(text, 950),
  }));
  if (request.kind === 'reply') {
    if (latest.id !== request.messageId)
      throw new Error('Message no longer available');
    const style =
      settings.voice && request.matchVoice !== false
        ? await styleFor(db, job.userId, job.mailboxId, latest.senderAddress)
        : undefined;
    const count = request.intent ? 1 : 3;
    if (!provider) {
      const greeting = style?.greeting ? `${style.greeting},\n\n` : '';
      const signOff = style?.signOff ? `\n\n${style.signOff}` : '';
      const subject = plainExcerpt(
        latest.subject.replace(/^(?:(?:re|fw):\s*)+/i, ''),
        110,
      );
      const suggestions = request.intent
        ? [
            {
              label: 'Draft from your instructions',
              text: demoIntentDraft(request.intent),
            },
          ]
        : [
            {
              label: 'Acknowledge',
              text: `Thanks for the update${subject ? ` on “${subject}”` : ''}. I appreciate you letting me know.`,
            },
            {
              label: 'Review and follow up',
              text: 'Thanks for sending this. I’ll take a look and get back to you.',
            },
            {
              label: 'Ask for details',
              text: 'Thanks for reaching out. Could you share a little more detail about what you need from me?',
            },
          ];
      return {
        kind: 'reply',
        personalized: Boolean(style),
        suggestions: suggestions.map(({ label, text }) => ({
          label,
          text: greeting + text + signOff,
        })),
      };
    }
    const result = await provider.structured(
      job.model,
      `Write exactly ${count} editable plain-text reply draft(s) to the first excerpt. If there are three drafts, use distinct intents that fit the email. Follow the user's intent when supplied, preserve their voice if a style is provided, and avoid unsupported promises and invented names.`,
      {
        intent: plainExcerpt(request.intent, 600),
        style,
        excerpts,
      },
      suggestionSchema,
    );
    await meter(db, job.userId, 'reply', result.usage);
    if (result.value.suggestions.length !== count)
      throw new Error('Incomplete draft suggestions');
    return {
      kind: 'reply',
      personalized: Boolean(style),
      suggestions: result.value.suggestions,
    };
  }
  if (!provider) {
    const parts = sentences(excerpts[0]!.text).slice(0, 2);
    return {
      kind: request.kind,
      text: (
        parts.join(' ') ||
        excerpts[0]!.subject ||
        'This message contains no text.'
      ).slice(0, 420),
    };
  }
  const result = await provider.structured(
    job.model,
    request.kind === 'changes'
      ? 'Summarize only these new messages in one or two sentences. Highlight updates or next steps.'
      : 'Summarize this thread in one or two sentences, focusing on its current state and any request.',
    excerpts,
    overviewSchema,
  );
  await meter(db, job.userId, request.kind, result.usage);
  return { kind: request.kind, text: result.value.text };
}

export async function processAiJob(db: Database, id: string) {
  const [job] = await db
    .update(aiJobs)
    .set({ status: 'running', updatedAt: new Date() })
    .where(and(eq(aiJobs.id, id), eq(aiJobs.status, 'queued')))
    .returning();
  if (!job) return;
  try {
    const { request } = job;
    const settings = await aiSettings(db, job.userId);
    const key = process.env.OPENAI_API_KEY?.trim();
    if (
      !settings[feature[request.kind]] ||
      (!job.demo && (!settings.enabled || !key))
    )
      throw new Error('AI is off');
    const output = await runJob(
      db,
      job,
      request,
      settings,
      !job.demo && key ? createOpenAiProvider(key) : undefined,
    );
    await db
      .update(aiJobs)
      .set({ status: 'ready', output, updatedAt: new Date() })
      .where(and(eq(aiJobs.id, id), eq(aiJobs.status, 'running')));
  } catch {
    await db
      .update(aiJobs)
      .set({ status: 'failed', updatedAt: new Date() })
      .where(and(eq(aiJobs.id, id), eq(aiJobs.status, 'running')));
  }
}

export async function embedNextMessage(db: Database) {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return;
  const model = embeddingModel();
  const [row] = await db
    .select({
      id: messages.id,
      userId: mailboxAccounts.userId,
      subject: messageColumns.subject,
      text: messageColumns.text,
    })
    .from(messages)
    .innerJoin(mailboxAccounts, eq(mailboxAccounts.id, messages.mailboxId))
    .innerJoin(aiPreferences, eq(aiPreferences.userId, mailboxAccounts.userId))
    .where(
      and(
        ne(mailboxAccounts.provider, 'demo'),
        sql`${aiPreferences.settings}->>'enabled' = 'true'`,
        sql`${aiPreferences.settings}->>'embeddings' = 'true'`,
        or(isNull(messages.embeddingModel), ne(messages.embeddingModel, model)),
        activeMessage(db),
      ),
    )
    .orderBy(desc(messages.receivedAt))
    .limit(1);
  if (!row) return;
  const text = plainExcerpt(`${row.subject}\n${row.text}`, 1300);
  const result = text
    ? await createOpenAiProvider(key).embed(model, text)
    : null;
  if (result) await meter(db, row.userId, 'mail embeddings', result.usage);
  await db.transaction(async (tx) => {
    const [preferences] = await tx
      .select()
      .from(aiPreferences)
      .where(eq(aiPreferences.userId, row.userId))
      .for('update');
    if (preferences?.settings.enabled && preferences.settings.embeddings) {
      await tx
        .update(messages)
        .set({ embedding: result?.value ?? null, embeddingModel: model })
        .where(eq(messages.id, row.id));
    }
  });
}
