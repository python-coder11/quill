import { assistantSettings, regretIssues } from '@quill/mail-store/assistant';
import { ownedAiJob } from '@quill/mail-store/ai';
import { safeImageType, sanitizeEmailHtml } from '@quill/email-providers';
import {
  composePreferences,
  draftDetail,
  draftFileColumns,
  draftSummary,
  editableDraft,
} from '@quill/mail-store';
import type { Database } from '@quill/mail-store';
import {
  draftAttachments,
  drafts,
  mailboxAccounts,
  messages,
  userSettings,
} from '@quill/mail-store/schema';
import {
  composePreferencesSchema,
  draftCreateSchema,
  draftEditSchema,
  draftFileSchema,
  draftFileUploadSchema,
  draftListSchema,
  draftSchema,
  draftSendJob,
  draftSendOptions,
  errorSchema,
  sendCheckSchema,
  maxAttachmentBytes,
  maxDraftBytes,
  okSchema,
  sendDraftSchema,
} from '@quill/shared';
import type { Queue } from 'bullmq';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { forwardFiles, incomingFile, sendFile } from './files.js';
import { MailProblem } from './problem.js';

const errors = {
  400: errorSchema,
  401: errorSchema,
  403: errorSchema,
  404: errorSchema,
  409: errorSchema,
  413: errorSchema,
  415: errorSchema,
  422: errorSchema,
  429: errorSchema,
  503: errorSchema,
};
const ids = z.object({ draftId: z.uuid() });
const fileIds = ids.extend({ fileId: z.uuid() });
const inlineQuery = z.object({ inline: z.literal('true').optional() });
const maxRequest = 1536 * 1024;

function escapeHtml(text: string) {
  return text.replace(
    /[&<>]/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character] ?? character,
  );
}

function ownedMailbox(db: Database, userId: string) {
  return db
    .select({ id: mailboxAccounts.id })
    .from(mailboxAccounts)
    .where(eq(mailboxAccounts.userId, userId));
}

function createQuotedBody(signature: string, quote: string) {
  const value = [signature ? `-- \n${signature}` : '', quote].filter(Boolean);
  return [
    value.length ? `\n\n${value.join('\n\n')}` : '',
    `<p></p>${signature ? `<p>-- <br>${escapeHtml(signature).replaceAll('\n', '<br>')}</p>` : ''}${quote ? `<blockquote>${escapeHtml(quote).replaceAll('\n', '<br>')}</blockquote>` : ''}`,
  ];
}

export const composeRoutes: FastifyPluginAsyncZod<{
  db: Database;
  queue: Pick<Queue, 'add' | 'remove'>;
  encryptionKey: Buffer;
  allowLocalMail: boolean;
}> = async (app, { db, queue, encryptionKey, allowLocalMail }) => {
  const scope = (userId: string, draftId: string) =>
    and(
      eq(drafts.id, draftId),
      inArray(drafts.mailboxId, ownedMailbox(db, userId)),
    );
  const notFound = () => new MailProblem(404, 'Draft not found.');
  const conflict = () =>
    new MailProblem(
      409,
      'The draft changed or is no longer editable. Reopen it to continue.',
    );

  app.get(
    '/compose-preferences',
    { schema: { response: { 200: composePreferencesSchema, ...errors } } },
    (request) => composePreferences(db, request.quillUserId),
  );
  app.put(
    '/compose-preferences',
    {
      schema: {
        body: composePreferencesSchema,
        response: { 200: composePreferencesSchema, ...errors },
      },
    },
    async (request) => {
      const settings = { compose: request.body };
      await db
        .insert(userSettings)
        .values({ userId: request.quillUserId, settings })
        .onConflictDoUpdate({
          target: userSettings.userId,
          set: { settings: sql`${userSettings.settings} || excluded.settings` },
        });
      return request.body;
    },
  );

  app.get(
    '/drafts',
    { schema: { response: { 200: draftListSchema, ...errors } } },
    async (request) => {
      const { html: _html, text: _text, ...columns } = drafts;
      void _html;
      void _text;
      const rows = await db
        .select({
          id: columns.id,
          mailboxId: columns.mailboxId,
          threadId: columns.threadId,
          mode: columns.mode,
          sourceMessageId: columns.sourceMessageId,
          status: columns.status,
          claimedAt: columns.claimedAt,
          subject: columns.subject,
          revision: columns.revision,
          to: columns.to,
          cc: columns.cc,
          bcc: columns.bcc,
          updatedAt: columns.updatedAt,
          dueAt: columns.dueAt,
          deliveredAt: columns.deliveredAt,
          deliveryNote: columns.deliveryNote,
        })
        .from(drafts)
        .where(inArray(drafts.mailboxId, ownedMailbox(db, request.quillUserId)))
        .orderBy(desc(drafts.updatedAt))
        .limit(150);
      return rows.map(draftSummary);
    },
  );

  app.post(
    '/drafts',
    {
      schema: {
        body: draftCreateSchema,
        response: { 201: draftSchema, ...errors },
      },
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
          keyGenerator: (request) => request.quillUserId,
        },
      },
    },
    async (request, reply) => {
      const { mailboxId, sourceMessageId, mode, suggestion, starter } =
        request.body;
      const userId = request.quillUserId;
      const [mailbox] = await db
        .select({ email: mailboxAccounts.email })
        .from(mailboxAccounts)
        .where(
          and(
            eq(mailboxAccounts.id, mailboxId),
            eq(mailboxAccounts.userId, userId),
          ),
        );
      if (!mailbox) throw new MailProblem(404, 'Mailbox not found.');
      const [source] = sourceMessageId
        ? await db
            .select()
            .from(messages)
            .where(
              and(
                eq(messages.id, sourceMessageId),
                eq(messages.mailboxId, mailboxId),
              ),
            )
        : [];
      if (sourceMessageId && !source)
        throw new MailProblem(404, 'The source message was not found.');
      const safeAddresses = (values: string[]) =>
        [...new Set(values.map((value) => value.trim().toLowerCase()))]
          .filter(
            (value) =>
              value !== mailbox.email.toLowerCase() &&
              z.email().safeParse(value).success,
          )
          .slice(0, 50);
      const own =
        source?.senderAddress?.toLowerCase() === mailbox.email.toLowerCase();
      const to =
        source && mode !== 'forward'
          ? safeAddresses(
              own
                ? source.recipients
                : source.replyTo.length
                  ? source.replyTo
                  : source.senderAddress
                    ? [source.senderAddress]
                    : [],
            )
          : [];
      const cc =
        source && mode === 'reply-all'
          ? safeAddresses(source.recipients).filter(
              (value) => !to.includes(value),
            )
          : [];
      const subject = source
        ? (mode === 'forward'
            ? `Fwd: ${source.subject.replace(/^fwd?:\s*/i, '')}`
            : /^re:\s*/i.test(source.subject)
              ? source.subject
              : `Re: ${source.subject}`
          )
            .replace(/[\r\n]/g, ' ')
            .slice(0, 998)
        : '';
      const quote =
        source && mode === 'forward'
          ? `Forwarded message\nFrom: ${source.sender}\nSubject: ${source.subject}\n\n${source.bodyText.slice(0, 20_000)}`
          : '';
      const preferences = await composePreferences(db, userId);
      const [body, html] = createQuotedBody(preferences.signature, quote);
      let suggestedText =
        starter === 'follow-up'
          ? 'Hi,\n\nI’m following up on this conversation. Could you share an update when you have a chance?\n\nThanks!'
          : starter === 'delegate'
            ? 'Hi,\n\nCould you take a look at the note below and let me know what you think?\n\nThanks!'
            : starter === 'triage-reply'
              ? /\?/.test(source?.bodyText.slice(0, 1500) ?? '')
                ? 'Thanks for checking in. Let me take a look at your question and get back to you.'
                : 'Thanks for the update. I appreciate you keeping me in the loop.'
              : '';
      if (suggestion) {
        const job = await ownedAiJob(db, userId, suggestion.jobId);
        if (
          job?.mailboxId !== mailboxId ||
          job.request?.kind !== 'reply' ||
          job.request.messageId !== sourceMessageId ||
          job.output?.kind !== 'reply'
        )
          throw new MailProblem(404, 'This reply suggestion is unavailable.');
        suggestedText = job.output.suggestions[suggestion.index]?.text ?? '';
        if (!suggestedText)
          throw new MailProblem(404, 'This reply suggestion is unavailable.');
      }
      const suggestedHtml = suggestedText
        ? '<p>' +
          suggestedText
            .replace(
              /[&<>]/g,
              (character) =>
                ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]!,
            )
            .replace(/\n/g, '<br>') +
          '</p>'
        : '';
      const originals =
        mode === 'forward' && source
          ? await forwardFiles(
              db,
              userId,
              source.id,
              encryptionKey,
              allowLocalMail,
            )
          : { files: [], missing: false };
      const draft = await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(drafts)
          .values({
            mailboxId,
            mode,
            sourceMessageId,
            threadId: mode === 'forward' ? null : source?.threadId,
            to,
            cc,
            subject,
            text: suggestedText
              ? [suggestedText, (body ?? '').trim()]
                  .filter(Boolean)
                  .join('\n\n')
              : body,
            html: suggestedHtml ? suggestedHtml + html : html,
            deliveryNote: originals.missing
              ? 'Some original attachments were too large or unavailable.'
              : null,
          })
          .returning();
        if (created && originals.files.length) {
          await tx
            .insert(draftAttachments)
            .values(
              originals.files.map((file) => ({ ...file, draftId: created.id })),
            );
        }
        return created;
      });
      if (!draft) throw new Error('Draft insert failed');
      return reply.code(201).send(await draftDetail(db, draft));
    },
  );

  app.get(
    '/drafts/:draftId',
    { schema: { params: ids, response: { 200: draftSchema, ...errors } } },
    async (request) => {
      const [row] = await db
        .select()
        .from(drafts)
        .where(scope(request.quillUserId, request.params.draftId));
      if (!row) throw notFound();
      return draftDetail(db, row);
    },
  );

  app.patch(
    '/drafts/:draftId',
    {
      bodyLimit: maxRequest,
      schema: {
        params: ids,
        body: draftEditSchema,
        response: { 200: draftSchema, ...errors },
      },
    },
    async (request) => {
      const { revision, html, mailboxId, ...fields } = request.body;
      const id = request.params.draftId;
      const userId = request.quillUserId;
      const [next] = await db
        .update(drafts)
        .set({
          ...fields,
          mailboxId,
          html: sanitizeEmailHtml(html, false),
          revision: sql`${drafts.revision} + 1`,
          status: 'draft',
          deliveryNote: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            scope(userId, id),
            editableDraft,
            eq(drafts.revision, revision),
            inArray(sql`${mailboxId}::uuid`, ownedMailbox(db, userId)),
            sql`(${drafts.sourceMessageId} is null or ${drafts.mailboxId} = ${mailboxId}::uuid)`,
          ),
        )
        .returning();
      if (!next) throw conflict();
      return draftDetail(db, next);
    },
  );

  app.delete(
    '/drafts/:draftId',
    { schema: { params: ids, response: { 200: okSchema, ...errors } } },
    async (request) => {
      const [row] = await db
        .delete(drafts)
        .where(
          and(
            scope(request.quillUserId, request.params.draftId),
            editableDraft,
          ),
        )
        .returning({ id: drafts.id });
      if (!row) throw conflict();
      return { ok: true as const };
    },
  );

  async function checkDraft(
    userId: string,
    draftId: string,
    revision: number,
    hour?: number,
  ) {
    const [draft] = await db
      .select()
      .from(drafts)
      .where(
        and(
          scope(userId, draftId),
          editableDraft,
          eq(drafts.revision, revision),
        ),
      );
    if (!draft) throw conflict();
    if (!(await assistantSettings(db, userId)).guard) return [];
    const [file] = await db
      .select({ id: draftAttachments.id })
      .from(draftAttachments)
      .where(
        and(
          eq(draftAttachments.draftId, draftId),
          eq(draftAttachments.inline, false),
        ),
      )
      .limit(1);
    const [source] = draft.sourceMessageId
      ? await db
          .select({
            text: sql<string>`left(${messages.bodyText}, 3000)`,
            address: messages.senderAddress,
            replyTo: messages.replyTo,
          })
          .from(messages)
          .where(
            and(
              eq(messages.id, draft.sourceMessageId),
              eq(messages.mailboxId, draft.mailboxId),
            ),
          )
      : [];
    return regretIssues({
      text: draft.text,
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc,
      mode: draft.mode ?? 'new',
      files: file ? 1 : 0,
      sourceText: source?.text,
      expected: source?.replyTo.length
        ? source.replyTo
        : source?.address
          ? [source.address]
          : [],
      hour,
    });
  }

  app.post(
    '/drafts/:draftId/send-check',
    {
      schema: {
        params: ids,
        body: z.object({
          revision: z.number().int().positive(),
          hour: z.number().int().min(0).max(23).optional(),
        }),
        response: { 200: sendCheckSchema, ...errors },
      },
    },
    async ({ quillUserId, params, body }) => ({
      issues: await checkDraft(
        quillUserId,
        params.draftId,
        body.revision,
        body.hour,
      ),
    }),
  );

  app.post(
    '/drafts/:draftId/send',
    {
      schema: {
        params: ids,
        body: sendDraftSchema,
        response: { 200: draftSchema, ...errors },
      },
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
          keyGenerator: (request) => request.quillUserId,
        },
      },
    },
    async (request) => {
      const id = request.params.draftId;
      const userId = request.quillUserId;
      const { revision, scheduledFor, guardOverride } = request.body;
      if (!guardOverride && (await checkDraft(userId, id, revision)).length) {
        throw new MailProblem(
          422,
          'Review Regret Guard before sending this draft.',
        );
      }
      const preferences = await composePreferences(db, userId);
      const due = Date.now() + preferences.undoSeconds * 1000;
      const scheduled = scheduledFor ? new Date(scheduledFor).getTime() : due;
      if (scheduled < due || scheduled > Date.now() + 366 * 86_400_000) {
        throw new MailProblem(
          422,
          'Choose a time after the undo window and within the next year.',
        );
      }
      const dueAt = new Date(scheduled);
      const [row] = await db
        .update(drafts)
        .set({
          status: 'queued',
          dueAt,
          claimedAt: null,
          deliveryNote: null,
          updatedAt: new Date(),
          revision: sql`${drafts.revision} + 1`,
        })
        .where(
          and(
            scope(userId, id),
            editableDraft,
            eq(drafts.revision, revision),
            sql`cardinality(${drafts.to}) + cardinality(${drafts.cc}) + cardinality(${drafts.bcc}) > 0`,
          ),
        )
        .returning();
      if (!row)
        throw new MailProblem(
          409,
          'Add a recipient and save the latest draft before sending.',
        );
      // The worker discovers persisted due rows if Redis cannot accept a job.
      await queue
        .add(
          draftSendJob,
          { draftId: id },
          draftSendOptions(id, Math.max(0, scheduled - Date.now())),
        )
        .catch(() =>
          request.log.warn('A scheduled draft is waiting for the queue'),
        );
      return draftDetail(db, row);
    },
  );

  app.post(
    '/drafts/:draftId/undo',
    { schema: { params: ids, response: { 200: draftSchema, ...errors } } },
    async (request) => {
      const [row] = await db
        .update(drafts)
        .set({
          status: 'draft',
          dueAt: null,
          revision: sql`${drafts.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            scope(request.quillUserId, request.params.draftId),
            eq(drafts.status, 'queued'),
          ),
        )
        .returning();
      if (!row)
        throw new MailProblem(
          409,
          'Delivery has already started or the draft is unavailable.',
        );
      // An old delayed job can only claim a row whose current due time has arrived.
      await queue.remove(draftSendOptions(row.id).jobId).catch(() => undefined);
      return draftDetail(db, row);
    },
  );

  app.post(
    '/drafts/:draftId/files',
    {
      bodyLimit: Math.ceil(maxAttachmentBytes / 3) * 4 + 8192,
      schema: {
        params: ids,
        body: draftFileUploadSchema,
        response: { 201: draftFileSchema, ...errors },
      },
    },
    async (request, reply) => {
      const { filename, mediaType, content: encoded, inline } = request.body;
      const content = Buffer.from(encoded, 'base64');
      if (
        !content.length ||
        content.length > maxAttachmentBytes ||
        content.toString('base64') !== encoded
      ) {
        throw new MailProblem(422, 'Upload a file between 1 byte and 3 MiB.');
      }
      const safeType = inline ? safeImageType(content) : undefined;
      if (inline && !safeType)
        throw new MailProblem(
          415,
          'Use a PNG, JPG, GIF, or WebP image inline.',
        );
      const id = request.params.draftId;
      const file = await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ id: drafts.id })
          .from(drafts)
          .where(and(scope(request.quillUserId, id), editableDraft))
          .for('update');
        if (!row) throw conflict();
        const [usage] = await tx
          .select({
            bytes:
              sql<number>`coalesce(sum(${draftAttachments.size}), 0)`.mapWith(
                Number,
              ),
            count: sql<number>`count(*)`.mapWith(Number),
          })
          .from(draftAttachments)
          .where(eq(draftAttachments.draftId, id));
        if (
          (usage?.bytes ?? 0) + content.length > maxDraftBytes ||
          (usage?.count ?? 0) >= 12
        ) {
          throw new MailProblem(
            413,
            'A draft may contain up to 12 files and 5 MiB of attachments.',
          );
        }
        const [file] = await tx
          .insert(draftAttachments)
          .values({
            draftId: id,
            filename,
            mediaType: safeType ?? mediaType,
            content,
            size: content.length,
            inline,
          })
          .returning(draftFileColumns);
        if (!file) throw new Error('Attachment insert failed');
        return file;
      });
      return reply.code(201).send(file);
    },
  );

  app.delete(
    '/drafts/:draftId/files/:fileId',
    { schema: { params: fileIds, response: { 200: okSchema, ...errors } } },
    async (request) => {
      const { draftId, fileId } = request.params;
      await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ id: drafts.id })
          .from(drafts)
          .where(and(scope(request.quillUserId, draftId), editableDraft))
          .for('update');
        if (!row) throw conflict();
        const [file] = await tx
          .delete(draftAttachments)
          .where(
            and(
              eq(draftAttachments.draftId, draftId),
              eq(draftAttachments.id, fileId),
            ),
          )
          .returning({ id: draftAttachments.id });
        if (!file) throw new MailProblem(404, 'Attachment not found.');
      });
      return { ok: true as const };
    },
  );

  app.get(
    '/drafts/:draftId/files/:fileId',
    { schema: { params: fileIds, querystring: inlineQuery } },
    async (request, reply) => {
      const { draftId, fileId } = request.params;
      const [file] = await db
        .select()
        .from(draftAttachments)
        .innerJoin(drafts, eq(drafts.id, draftAttachments.draftId))
        .where(
          and(
            scope(request.quillUserId, draftId),
            eq(draftAttachments.id, fileId),
          ),
        );
      if (!file) throw new MailProblem(404, 'Attachment not found.');
      return sendFile(
        reply,
        file.draft_attachments.filename,
        file.draft_attachments.content,
        request.query.inline === 'true',
      );
    },
  );

  app.get(
    '/attachments/:fileId',
    {
      schema: {
        params: z.object({ fileId: z.uuid() }),
        querystring: inlineQuery,
      },
    },
    async (request, reply) => {
      const file = await incomingFile(
        db,
        request.quillUserId,
        request.params.fileId,
        encryptionKey,
        allowLocalMail,
      );
      return sendFile(
        reply,
        file.filename,
        file.content,
        request.query.inline === 'true',
      );
    },
  );
};
