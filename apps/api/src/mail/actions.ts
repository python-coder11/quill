import { connectedProvider } from '@quill/mail-store/providers';
import type { Database } from '@quill/mail-store';
import {
  folderMessages,
  folders,
  mailboxAccounts,
  messages,
  threads,
} from '@quill/mail-store/schema';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { MailProblem } from './problem.js';

export async function archiveThread(
  db: Database,
  userId: string,
  threadId: string,
  key: Buffer,
  allowLocal: boolean,
) {
  const [account] = await db
    .select({ mailbox: mailboxAccounts })
    .from(threads)
    .innerJoin(mailboxAccounts, eq(mailboxAccounts.id, threads.mailboxId))
    .where(and(eq(threads.id, threadId), eq(mailboxAccounts.userId, userId)));
  if (!account) throw new MailProblem(404, 'Conversation not found.');
  const mailbox = account.mailbox;
  const placements = await db
    .select({ item: folderMessages, folder: folders })
    .from(folderMessages)
    .innerJoin(folders, eq(folders.id, folderMessages.folderId))
    .innerJoin(messages, eq(messages.id, folderMessages.messageId))
    .where(and(eq(messages.threadId, threadId), eq(folders.role, 'inbox')));
  if (!placements.length) return mailbox;

  if (mailbox.provider === 'demo') {
    await db.transaction(async (tx) => {
      const [archive] = await tx
        .insert(folders)
        .values({
          mailboxId: mailbox.id,
          remoteKey: 'Archive',
          role: 'archive',
          name: 'Archive',
        })
        .onConflictDoUpdate({
          target: [folders.mailboxId, folders.remoteKey],
          set: { role: 'archive' },
        })
        .returning();
      if (!archive) throw new Error('Archive folder unavailable');
      for (const { item } of placements) {
        const [alreadyInArchive] = await tx
          .select({ messageId: folderMessages.messageId })
          .from(folderMessages)
          .where(
            and(
              eq(folderMessages.folderId, archive.id),
              eq(folderMessages.messageId, item.messageId),
            ),
          );
        if (!alreadyInArchive)
          await tx
            .insert(folderMessages)
            .values({
              ...item,
              folderId: archive.id,
              remoteKey: item.messageId,
            })
            .onConflictDoNothing();
      }
      await tx.delete(folderMessages).where(
        and(
          eq(folderMessages.mailboxId, mailbox.id),
          inArray(
            folderMessages.folderId,
            placements.map(({ folder }) => folder.id),
          ),
          inArray(
            folderMessages.messageId,
            placements.map(({ item }) => item.messageId),
          ),
        ),
      );
      await tx
        .update(mailboxAccounts)
        .set({ lastSyncedAt: new Date() })
        .where(eq(mailboxAccounts.id, mailbox.id));
    });
    return mailbox;
  }
  if (!mailbox.encryptedCredentials)
    throw new MailProblem(409, 'Reconnect this mailbox before archiving.');
  const provider = await connectedProvider(db, mailbox, key, allowLocal).catch(
    () => {
      throw new MailProblem(
        503,
        'Reconnect this mailbox or try again shortly.',
      );
    },
  );
  if ('changes' in provider) {
    for (const remoteKey of new Set(
      placements.map(({ item }) => item.remoteKey),
    )) {
      try {
        await provider.archive(remoteKey);
      } catch {
        throw new MailProblem(
          503,
          'The provider could not confirm archive. Refresh to check.',
        );
      }
      await db.delete(folderMessages).where(
        and(
          eq(folderMessages.mailboxId, mailbox.id),
          eq(folderMessages.remoteKey, remoteKey),
          inArray(
            folderMessages.folderId,
            placements.map(({ folder }) => folder.id),
          ),
        ),
      );
    }
    return mailbox;
  }
  const reader = await provider.openReader().catch(() => {
    throw new MailProblem(503, 'The mail provider could not be reached.');
  });
  try {
    for (const [folderId, group] of Map.groupBy(
      placements,
      ({ folder }) => folder.id,
    )) {
      const folder = group[0]?.folder;
      const uids = group.map(({ item }) => Number(item.remoteKey));
      if (
        !folder ||
        !folder.uidValidity ||
        uids.some((uid) => !Number.isSafeInteger(uid) || uid < 1)
      ) {
        throw new MailProblem(409, 'Refresh the mailbox before archiving.');
      }
      await reader.moveToArchive(folder.remoteKey, folder.uidValidity, uids);
      await db
        .delete(folderMessages)
        .where(
          and(
            eq(folderMessages.folderId, folderId),
            inArray(folderMessages.remoteKey, uids.map(String)),
            sql`exists (select 1 from ${folders} where ${folders.id} = ${folderId}::uuid and ${folders.uidValidity} = ${folder.uidValidity.toString()}::bigint)`,
          ),
        );
    }
  } catch (error) {
    if (error instanceof MailProblem) throw error;
    throw new MailProblem(
      503,
      'The mail provider could not confirm the archive. Refresh to check.',
    );
  } finally {
    reader.close();
  }
  return mailbox;
}
