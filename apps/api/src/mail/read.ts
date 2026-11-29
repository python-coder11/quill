import { mailboxProviderSchema } from '@quill/shared';
import { assistantInboxFilter } from '@quill/mail-store/assistant';
import { readSummaries } from '@quill/mail-store/ai';
import { sanitizeEmailHtml } from '@quill/email-providers';
import type { Database } from '@quill/mail-store';
import {
  attachments,
  folderMessages,
  folders,
  mailboxAccounts,
  messages,
  threads,
  trustedImageSenders,
} from '@quill/mail-store/schema';
import type { Mailbox, ThreadDetail } from '@quill/shared';
import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  isNotNull,
  or,
  sql,
} from 'drizzle-orm';

import { searchConditions } from './search.js';

export const mailboxColumns = {
  id: mailboxAccounts.id,
  email: mailboxAccounts.email,
  provider: mailboxAccounts.provider,
  syncStatus: mailboxAccounts.syncStatus,
  syncFolder: mailboxAccounts.syncFolder,
  syncProcessed: mailboxAccounts.syncProcessed,
  syncTotal: mailboxAccounts.syncTotal,
  lastSyncedAt: mailboxAccounts.lastSyncedAt,
};

export function publicMailbox(
  row: Pick<typeof mailboxAccounts.$inferSelect, keyof typeof mailboxColumns>,
): Mailbox {
  const provider = mailboxProviderSchema.parse(row.provider);
  return {
    id: row.id,
    email: row.email,
    provider,
    syncStatus: row.syncStatus,
    syncFolder: row.syncFolder,
    syncProcessed: row.syncProcessed,
    syncTotal: row.syncTotal,
    lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
  };
}

export async function mailboxOverview(db: Database, userId: string) {
  const [accounts, visibleFolders] = await Promise.all([
    db
      .select(mailboxColumns)
      .from(mailboxAccounts)
      .where(
        and(
          eq(mailboxAccounts.userId, userId),
          inArray(mailboxAccounts.provider, mailboxProviderSchema.options),
        ),
      )
      .orderBy(asc(mailboxAccounts.createdAt), asc(mailboxAccounts.id)),
    db
      .select({
        id: folders.id,
        mailboxId: folders.mailboxId,
        name: folders.name,
        role: folders.role,
      })
      .from(folders)
      .innerJoin(mailboxAccounts, eq(mailboxAccounts.id, folders.mailboxId))
      .where(eq(mailboxAccounts.userId, userId))
      .orderBy(asc(folders.name)),
  ]);
  return { mailboxes: accounts.map(publicMailbox), folders: visibleFolders };
}

export async function listThreads(
  db: Database,
  userId: string,
  query: {
    mailboxId?: string;
    folderId?: string;
    cursor?: string;
    search?: string;
  },
) {
  const size = 35;
  const scope = [
    eq(mailboxAccounts.userId, userId),
    query.folderId
      ? and(
          eq(folders.id, query.folderId),
          query.search
            ? undefined
            : or(
                sql`${folders.role} is distinct from 'inbox'`,
                assistantInboxFilter(userId),
              ),
        )
      : query.search
        ? undefined
        : and(eq(folders.role, 'inbox'), assistantInboxFilter(userId)),
    ...searchConditions(db, query.search),
    query.mailboxId ? eq(mailboxAccounts.id, query.mailboxId) : undefined,
  ];
  const latest = sql<Date>`max(${messages.receivedAt})`;
  const [cursorAt, cursorId] = query.cursor?.split('_') ?? [];

  const rows = await db
    .select({
      id: threads.id,
      mailboxId: threads.mailboxId,
      subject: threads.subject,
      latestAt: latest.mapWith(messages.receivedAt),
      messageCount: sql<number>`count(distinct ${messages.id})`.mapWith(Number),
      unread: sql<boolean>`bool_or(not ${folderMessages.seen})`,
    })
    .from(threads)
    .innerJoin(mailboxAccounts, eq(mailboxAccounts.id, threads.mailboxId))
    .innerJoin(messages, eq(messages.threadId, threads.id))
    .innerJoin(folderMessages, eq(folderMessages.messageId, messages.id))
    .innerJoin(folders, eq(folders.id, folderMessages.folderId))
    .where(and(...scope))
    .groupBy(threads.id)
    .having(
      cursorAt && cursorId
        ? sql`(${latest}, ${threads.id}) < (${cursorAt}::timestamptz, ${cursorId}::uuid)`
        : undefined,
    )
    .orderBy(desc(latest), desc(threads.id))
    .limit(size + 1);
  const page = rows.slice(0, size);
  const ids = page.map(({ id }) => id);
  if (!ids.length) return { items: [], nextCursor: null };
  // Limit body extraction and sorts to the visible page instead of the whole mailbox.
  const [snippets, summaries] = await Promise.all([
    db
      .selectDistinctOn([threads.id], {
        id: threads.id,
        sender: messages.sender,
        preview: sql<string>`left(${messages.bodyText},220)`,
      })
      .from(threads)
      .innerJoin(mailboxAccounts, eq(mailboxAccounts.id, threads.mailboxId))
      .innerJoin(messages, eq(messages.threadId, threads.id))
      .innerJoin(folderMessages, eq(folderMessages.messageId, messages.id))
      .innerJoin(folders, eq(folders.id, folderMessages.folderId))
      .where(and(...scope, inArray(threads.id, ids)))
      .orderBy(threads.id, desc(messages.receivedAt), desc(messages.id)),
    readSummaries(db, userId, ids),
  ]);
  const byThread = new Map(snippets.map((row) => [row.id, row]));
  const items = page.map((row) => ({
    ...row,
    sender: byThread.get(row.id)?.sender ?? 'Unknown sender',
    preview: byThread.get(row.id)?.preview ?? '',
    summary: summaries.get(row.id),
    latestAt: row.latestAt.toISOString(),
  }));
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      rows.length > size && last ? `${last.latestAt}_${last.id}` : null,
  };
}

export async function threadDetail(
  db: Database,
  userId: string,
  threadId: string,
): Promise<ThreadDetail | undefined> {
  const hasMembership = exists(
    db
      .select({ id: folderMessages.messageId })
      .from(folderMessages)
      .where(eq(folderMessages.messageId, messages.id)),
  );
  const [header] = await db
    .select({
      id: threads.id,
      subject: threads.subject,
      mailboxEmail: mailboxAccounts.email,
      mailboxId: mailboxAccounts.id,
    })
    .from(threads)
    .innerJoin(mailboxAccounts, eq(mailboxAccounts.id, threads.mailboxId))
    .where(and(eq(mailboxAccounts.userId, userId), eq(threads.id, threadId)))
    .limit(1);
  if (!header) return undefined;

  const items = await db
    .select({
      id: messages.id,
      sender: messages.sender,
      senderAddress: messages.senderAddress,
      recipients: messages.recipients,
      subject: messages.subject,
      text: messages.bodyText,
      html: messages.sanitizedHtml,
      receivedAt: messages.receivedAt,
      trusted: sql<boolean>`${isNotNull(trustedImageSenders.sender)}`,
    })
    .from(messages)
    .leftJoin(
      trustedImageSenders,
      and(
        eq(trustedImageSenders.userId, userId),
        eq(trustedImageSenders.sender, messages.senderAddress),
      ),
    )
    .where(and(eq(messages.threadId, threadId), hasMembership))
    .orderBy(asc(messages.receivedAt), asc(messages.id));
  if (!items.length) return undefined;
  const attachmentRows = await db
    .select({
      id: attachments.id,
      messageId: attachments.messageId,
      filename: attachments.filename,
      mediaType: attachments.mediaType,
      size: attachments.size,
      contentId: attachments.contentId,
    })
    .from(attachments)
    .where(
      inArray(
        attachments.messageId,
        items.map(({ id }) => id),
      ),
    )
    .orderBy(asc(attachments.partKey));
  const byMessage = new Map<string, typeof attachmentRows>();
  for (const part of attachmentRows) {
    const parts = byMessage.get(part.messageId) ?? [];
    parts.push(part);
    byMessage.set(part.messageId, parts);
  }
  return {
    ...header,
    messages: items.map(({ html, receivedAt, trusted, ...item }) => ({
      ...item,
      receivedAt: receivedAt.toISOString(),
      html: html && !trusted ? sanitizeEmailHtml(html, false) : html,
      canLoadImages: Boolean(
        html && /<img\b[^>]*src="https:\/\//i.test(html) && item.senderAddress,
      ),
      imagesTrusted: trusted,
      attachments: (byMessage.get(item.id) ?? []).map(
        ({ id, filename, mediaType, size, contentId }) => ({
          id,
          filename,
          mediaType,
          size,
          contentId,
        }),
      ),
    })),
  };
}
