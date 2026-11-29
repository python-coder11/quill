import { ProviderFailure } from '@quill/email-providers';
import {
  attachmentContents,
  makeMime,
  parseMessage,
} from '@quill/email-providers';
import type { EmailProvider, OutgoingMessage } from '@quill/email-providers';
import {
  draftAttachments,
  drafts,
  folderMessages,
  folders,
  mailboxAccounts,
  messages,
  threads,
  attachments,
  userSettings,
} from './schema.ts';
import { and, asc, eq, lte, or, sql } from 'drizzle-orm';
import { normalizeSubject } from './threading.ts';
import type { Database } from './client.ts';
import { composePreferencesSchema } from '@quill/shared';

export const draftFileColumns = {
  id: draftAttachments.id,
  filename: draftAttachments.filename,
  mediaType: draftAttachments.mediaType,
  size: draftAttachments.size,
  inline: draftAttachments.inline,
};

export const editableDraft = or(
  eq(drafts.status, 'draft'),
  eq(drafts.status, 'failed'),
);
export const draftCid = (id: string) => `${id}@quill.local`;

export function draftSummary(
  row: Omit<typeof drafts.$inferSelect, 'html' | 'text'>,
) {
  return {
    id: row.id,
    mailboxId: row.mailboxId,
    threadId: row.threadId,
    sourceMessageId: row.sourceMessageId,
    revision: row.revision,
    status: row.status,
    to: row.to,
    cc: row.cc,
    bcc: row.bcc,
    subject: row.subject,
    updatedAt: row.updatedAt.toISOString(),
    dueAt: row.dueAt?.toISOString() ?? null,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
    deliveryNote: row.deliveryNote,
  };
}

export async function draftDetail(
  db: Database,
  row: typeof drafts.$inferSelect,
) {
  return {
    ...draftSummary(row),
    html: row.html,
    text: row.text,
    files: await db
      .select(draftFileColumns)
      .from(draftAttachments)
      .where(eq(draftAttachments.draftId, row.id))
      .orderBy(asc(draftAttachments.id)),
  };
}

export async function composePreferences(db: Database, userId: string) {
  const [row] = await db
    .select({ settings: userSettings.settings })
    .from(userSettings)
    .where(eq(userSettings.userId, userId));
  const parsed = composePreferencesSchema.safeParse(row?.settings.compose);
  return parsed.success ? parsed.data : { signature: '', undoSeconds: 15 };
}

function knownRejection(error: unknown) {
  if (error instanceof ProviderFailure)
    return error.status >= 400 && error.status < 500;
  if (!error || typeof error !== 'object' || !('code' in error)) return false;
  return (
    ['EAUTH', 'EENVELOPE', 'EDNS', 'ECONNECTION', 'ETLS'].includes(
      String(error.code),
    ) ||
    ('responseCode' in error && Number(error.responseCode) >= 400)
  );
}

async function saveDemoMessage(
  db: Database,
  draft: typeof drafts.$inferSelect,
  raw: Buffer,
) {
  const now = new Date();
  const parsed = await parseMessage(
    { uid: 0, source: raw, receivedAt: now },
    draft.id,
  );
  const buffers = parsed.attachments.length
    ? await attachmentContents(raw)
    : [];
  await db.transaction(async (tx) => {
    const [folder] = await tx
      .insert(folders)
      .values({
        mailboxId: draft.mailboxId,
        remoteKey: 'Sent',
        name: 'Sent',
        role: 'sent',
      })
      .onConflictDoUpdate({
        target: [folders.mailboxId, folders.remoteKey],
        set: { role: 'sent' },
      })
      .returning();
    if (!folder) throw new Error('Demo Sent folder unavailable');
    const [existing] = draft.threadId
      ? await tx
          .select({ id: threads.id })
          .from(threads)
          .where(
            and(
              eq(threads.id, draft.threadId),
              eq(threads.mailboxId, draft.mailboxId),
            ),
          )
      : [];
    const thread =
      existing ??
      (
        await tx
          .insert(threads)
          .values({
            mailboxId: draft.mailboxId,
            subject: draft.subject,
            normalizedSubject: normalizeSubject(draft.subject),
            latestMessageAt: now,
          })
          .returning({ id: threads.id })
      )[0];
    if (!thread) throw new Error('Demo conversation unavailable');
    const { attachments: parts, ...body } = parsed;
    const [saved] = await tx
      .insert(messages)
      .values({
        ...body,
        mailboxId: draft.mailboxId,
        threadId: thread.id,
      })
      .returning({ id: messages.id });
    if (!saved) throw new Error('Demo message unavailable');
    await tx.insert(folderMessages).values({
      mailboxId: draft.mailboxId,
      folderId: folder.id,
      messageId: saved.id,
      remoteKey: draft.id,
      seen: true,
      flags: ['\\Seen'],
    });
    if (parts.length)
      await tx.insert(attachments).values(
        parts.map((part, index) => ({
          ...part,
          messageId: saved.id,
          content: buffers[index] ?? null,
        })),
      );
    await tx
      .update(threads)
      .set({ latestMessageAt: now })
      .where(eq(threads.id, thread.id));
    await tx
      .update(drafts)
      .set({
        status: 'sent',
        deliveredAt: now,
        updatedAt: now,
        html: '',
        text: '',
      })
      .where(eq(drafts.id, draft.id));
    await tx
      .delete(draftAttachments)
      .where(eq(draftAttachments.draftId, draft.id));
    await tx
      .update(mailboxAccounts)
      .set({ lastSyncedAt: now })
      .where(eq(mailboxAccounts.id, draft.mailboxId));
  });
}

export async function deliverDraft(
  db: Database,
  draftId: string,
  providerFor: (
    account: typeof mailboxAccounts.$inferSelect,
  ) =>
    | Pick<EmailProvider, 'send' | 'copySent'>
    | Promise<Pick<EmailProvider, 'send' | 'copySent'>>,
) {
  // The claim and the undo operation compete on the same durable row. A job
  // replay can never issue SMTP for a draft it did not claim.
  const [draft] = await db
    .update(drafts)
    .set({
      status: 'sending',
      claimedAt: new Date(),
      updatedAt: new Date(),
      dueAt: null,
    })
    .where(
      and(
        eq(drafts.id, draftId),
        eq(drafts.status, 'queued'),
        lte(drafts.dueAt, sql`now()`),
      ),
    )
    .returning();
  if (!draft) return;

  let transportStarted = false;
  try {
    const [account] = await db
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.id, draft.mailboxId));
    if (!account) return;
    const [source] = draft.sourceMessageId
      ? await db
          .select({
            messageId: messages.messageId,
            references: messages.references,
          })
          .from(messages)
          .where(
            and(
              eq(messages.id, draft.sourceMessageId),
              eq(messages.mailboxId, draft.mailboxId),
            ),
          )
      : [];
    const files = await db
      .select()
      .from(draftAttachments)
      .where(eq(draftAttachments.draftId, draft.id));
    const parent = draft.mode === 'forward' ? null : source?.messageId;
    const outgoing: OutgoingMessage = {
      from: account.email,
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc,
      subject: draft.subject,
      text: draft.text,
      html: draft.html,
      messageId: `<${draft.id}@quill.local>`,
      ...(parent
        ? {
            inReplyTo: parent,
            references: [
              ...new Set([...(source?.references ?? []), parent]),
            ].slice(-100),
          }
        : {}),
      attachments: files.map((file) => ({
        filename: file.filename,
        mediaType: file.mediaType,
        content: file.content,
        contentId: file.inline ? draftCid(file.id) : undefined,
      })),
    };

    if (account.provider === 'demo') {
      await saveDemoMessage(db, draft, await makeMime(outgoing));
      return;
    }

    const provider = await providerFor(account);
    transportStarted = true;
    const result = await provider.send(outgoing);
    const now = new Date();
    const partial = result.partial
      ? 'Some recipients were rejected by the mail server.'
      : null;
    // Persist acceptance before copying to Sent. Failure to copy must never
    // put a message back in the sending queue.
    await db.transaction(async (tx) => {
      await tx
        .update(drafts)
        .set({
          status: 'sent',
          deliveredAt: now,
          updatedAt: now,
          deliveryNote: partial,
          html: '',
          text: '',
        })
        .where(eq(drafts.id, draft.id));
      await tx
        .delete(draftAttachments)
        .where(eq(draftAttachments.draftId, draft.id));
    });
    const copied = await provider.copySent(result.raw, outgoing.messageId).then(
      () => true,
      () => false,
    );
    if (!copied)
      await db
        .update(drafts)
        .set({
          deliveryNote: [
            partial,
            'Delivered, but the Sent copy could not be saved.',
          ]
            .filter(Boolean)
            .join(' '),
        })
        .where(eq(drafts.id, draft.id));
    await db
      .update(mailboxAccounts)
      .set({ syncRequestedAt: sql`clock_timestamp()` })
      .where(eq(mailboxAccounts.id, draft.mailboxId));
  } catch (error) {
    const rejected = !transportStarted || knownRejection(error);
    await db
      .update(drafts)
      .set({
        status: rejected ? 'failed' : 'unknown',
        updatedAt: new Date(),
        deliveryNote: rejected
          ? 'The message could not be accepted for delivery.'
          : 'Delivery could not be confirmed. Check Sent before sending again.',
      })
      .where(and(eq(drafts.id, draft.id), eq(drafts.status, 'sending')));
  }
}
