import { parseMessage } from '@quill/email-providers';
import type {
  MailboxReader,
  ProviderFolder,
  SyncedMessage,
} from '@quill/email-providers';
import {
  and,
  arrayOverlaps,
  asc,
  desc,
  eq,
  exists,
  isNull,
  lt,
  gte,
  inArray,
  lte,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import type { Database } from './client.ts';
import { batches, diffFlags, diffUids, seen } from './diff.ts';
import {
  attachments,
  folderMessages,
  folders,
  mailboxAccounts,
  messages,
  threads,
} from './schema.ts';
import { matchingThread, normalizeSubject } from './threading.ts';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
const thirtyDays = 30 * 24 * 60 * 60 * 1000;

function participants(
  mailboxEmail: string,
  message: { senderAddress: string | null; recipients: string[] },
) {
  return [
    ...(message.senderAddress ? [message.senderAddress] : []),
    ...message.recipients,
  ]
    .map((address) => address.toLowerCase())
    .filter((address) => address !== mailboxEmail);
}

async function threadFor(
  tx: Transaction,
  mailboxId: string,
  mailboxEmail: string,
  item: SyncedMessage,
) {
  const parentIds = [
    ...new Set(
      [item.inReplyTo, ...item.references].filter((id): id is string =>
        Boolean(id),
      ),
    ),
  ];
  const id = item.messageId;
  const matches = [
    ...(parentIds.length
      ? [
          inArray(messages.messageId, parentIds),
          inArray(messages.inReplyTo, parentIds),
          arrayOverlaps(messages.references, parentIds),
        ]
      : []),
    ...(id
      ? [
          eq(messages.messageId, id),
          eq(messages.inReplyTo, id),
          arrayOverlaps(messages.references, [id]),
        ]
      : []),
  ];
  const existing = matches.length
    ? await tx
        .select({ id: threads.id })
        .from(threads)
        .where(
          and(
            eq(threads.mailboxId, mailboxId),
            exists(
              tx
                .select({ id: messages.id })
                .from(messages)
                .where(
                  and(
                    eq(messages.threadId, threads.id),
                    eq(messages.mailboxId, mailboxId),
                    or(...matches),
                  ),
                ),
            ),
          ),
        )
        .orderBy(asc(threads.latestMessageAt), asc(threads.id))
    : [];
  const linked = existing[0]?.id;
  if (linked) {
    const duplicates = existing.slice(1).map((item) => item.id);
    if (duplicates.length) {
      await tx
        .update(messages)
        .set({ threadId: linked })
        .where(
          and(
            eq(messages.mailboxId, mailboxId),
            inArray(messages.threadId, duplicates),
          ),
        );
      await tx
        .delete(threads)
        .where(
          and(
            eq(threads.mailboxId, mailboxId),
            inArray(threads.id, duplicates),
          ),
        );
    }
    return linked;
  }

  const subject = normalizeSubject(item.subject);
  if (!parentIds.length && subject) {
    const candidates = await tx
      .select({
        id: threads.id,
        subject: messages.subject,
        senderAddress: messages.senderAddress,
        recipients: messages.recipients,
      })
      .from(threads)
      .innerJoin(messages, eq(messages.threadId, threads.id))
      .where(
        and(
          eq(threads.mailboxId, mailboxId),
          eq(threads.normalizedSubject, subject),
          gte(
            messages.receivedAt,
            new Date(item.receivedAt.getTime() - thirtyDays),
          ),
          lte(
            messages.receivedAt,
            new Date(item.receivedAt.getTime() + thirtyDays),
          ),
        ),
      )
      .orderBy(desc(messages.receivedAt))
      .limit(50);
    const fallback = matchingThread(
      {
        subject: item.subject,
        hasParent: false,
        participants: participants(mailboxEmail, item),
      },
      candidates.map((row) => ({
        ...row,
        participants: participants(mailboxEmail, row),
      })),
    );
    if (fallback) return fallback;
  }

  const [thread] = await tx
    .insert(threads)
    .values({
      mailboxId,
      subject: item.subject,
      normalizedSubject: subject,
      latestMessageAt: item.receivedAt,
    })
    .returning({ id: threads.id });
  if (!thread) throw new Error('Thread insertion did not return an ID');
  return thread.id;
}

async function saveMessage(
  tx: Transaction,
  mailboxId: string,
  mailboxEmail: string,
  item: SyncedMessage,
) {
  const [prior] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.mailboxId, mailboxId),
        eq(messages.contentKey, item.contentKey),
      ),
    )
    .limit(1);
  if (prior) {
    await tx
      .update(messages)
      .set({ orphanedAt: null })
      .where(eq(messages.id, prior.id));
    return prior.id;
  }

  const threadId = await threadFor(tx, mailboxId, mailboxEmail, item);
  const { attachments: parts, ...fields } = item;
  const [message] = await tx
    .insert(messages)
    .values({ mailboxId, threadId, ...fields })
    .returning({ id: messages.id });
  if (!message) throw new Error('Message insertion did not return an ID');
  if (parts.length)
    await tx
      .insert(attachments)
      .values(parts.map((part) => ({ messageId: message.id, ...part })));
  await tx
    .update(threads)
    .set({
      ...(!item.inReplyTo &&
        item.references.length === 0 && {
          normalizedSubject: normalizeSubject(item.subject),
        }),
      latestMessageAt: sql`greatest(${threads.latestMessageAt}, ${item.receivedAt.toISOString()}::timestamptz)`,
    })
    .where(eq(threads.id, threadId));
  return message.id;
}

async function syncFolder(
  db: Database,
  mailboxId: string,
  mailboxEmail: string,
  reader: MailboxReader,
  remote: ProviderFolder,
) {
  const checkpoint = await reader.openFolder(remote.key);
  const [folder] = await db
    .insert(folders)
    .values({
      mailboxId,
      remoteKey: remote.key,
      name: remote.name,
      role: remote.role,
    })
    .onConflictDoUpdate({
      target: [folders.mailboxId, folders.remoteKey],
      set: { name: remote.name, role: remote.role },
    })
    .returning();
  if (!folder) throw new Error('Folder insertion did not return an ID');

  const rows = await db
    .select({ key: folderMessages.remoteKey, flags: folderMessages.flags })
    .from(folderMessages)
    .where(eq(folderMessages.folderId, folder.id));
  const known = rows.map(({ key, flags }) => ({ uid: Number(key), flags }));
  const remoteUids = [...new Set(await reader.listUids())].sort(
    (a, b) => b - a,
  );
  const reset = folder.uidValidity !== checkpoint.uidValidity;
  const changes = diffUids(known, remoteUids, reset);
  const added = new Set(changes.added);
  const byUid = new Map(reset ? [] : known.map((item) => [item.uid, item]));
  const updateProgress = (syncProcessed: number) =>
    db
      .update(mailboxAccounts)
      .set({
        syncFolder: remote.name,
        syncProcessed,
        syncTotal: remoteUids.length,
      })
      .where(eq(mailboxAccounts.id, mailboxId));

  // The validity and its membership reset must be committed together. A later
  // retry can safely keep batches already written in the new validity epoch.
  await db.transaction(async (tx) => {
    if (reset)
      await tx
        .delete(folderMessages)
        .where(eq(folderMessages.folderId, folder.id));
    await tx
      .update(folders)
      .set({ uidValidity: checkpoint.uidValidity })
      .where(eq(folders.id, folder.id));
  });
  await updateProgress(0);
  let processed = 0;

  for (const batch of batches(remoteUids, 100)) {
    const states = await reader.fetchState(batch);
    const stateByUid = new Map(states.map((state) => [state.uid, state]));
    for (const newBatch of batches(
      states.filter(({ uid }) => added.has(uid)),
      4,
    )) {
      const sources = await reader.fetchSources(newBatch);
      const parsed = await Promise.all(
        sources.map(async (source) => ({
          state: stateByUid.get(source.uid),
          item: await parseMessage(
            source,
            `${remote.key}:${checkpoint.uidValidity}:${source.uid}`,
          ),
        })),
      );
      await db.transaction(async (tx) => {
        for (const { state, item } of parsed) {
          if (!state) continue;
          const messageId = await saveMessage(
            tx,
            mailboxId,
            mailboxEmail,
            item,
          );
          await tx
            .insert(folderMessages)
            .values({
              mailboxId,
              folderId: folder.id,
              messageId,
              remoteKey: String(state.uid),
              flags: state.flags,
              seen: seen(state.flags),
            })
            .onConflictDoNothing();
        }
      });
    }
    const flagged = diffFlags(byUid, states);
    if (flagged.length)
      await db.transaction(async (tx) => {
        for (const { uid, flags } of flagged) {
          await tx
            .update(folderMessages)
            .set({ flags, seen: seen(flags) })
            .where(
              and(
                eq(folderMessages.folderId, folder.id),
                eq(folderMessages.remoteKey, String(uid)),
              ),
            );
        }
      });
    processed += batch.length;
    await updateProgress(processed);
  }

  await db.transaction(async (tx) => {
    if (!reset) {
      for (const removed of batches(changes.removed, 250)) {
        await tx
          .delete(folderMessages)
          .where(
            and(
              eq(folderMessages.folderId, folder.id),
              inArray(folderMessages.remoteKey, removed.map(String)),
            ),
          );
      }
    }
    await tx
      .update(folders)
      .set({
        lastUid: remoteUids[0] === undefined ? null : BigInt(remoteUids[0]),
        highestModSeq: checkpoint.highestModSeq,
      })
      .where(eq(folders.id, folder.id));
  });
}

export async function synchronizeMailbox(
  db: Database,
  mailboxId: string,
  mailboxEmail: string,
  reader: MailboxReader,
) {
  const remote = await reader.listFolders();
  if (!remote.some(({ role }) => role === 'inbox'))
    throw new Error('IMAP server did not list INBOX');
  remote.sort(
    (a, b) => Number(b.role === 'inbox') - Number(a.role === 'inbox'),
  );

  for (const folder of remote)
    await syncFolder(db, mailboxId, mailboxEmail, reader, folder);

  // Keep logical messages through the full pass so a destination folder can
  // reuse their IDs even if the source membership was already removed.
  const names = new Set(remote.map((folder) => folder.key));
  await db.transaction(async (tx) => {
    const local = await tx
      .select({ id: folders.id, key: folders.remoteKey })
      .from(folders)
      .where(eq(folders.mailboxId, mailboxId));
    for (const missing of batches(
      local.filter(({ key }) => !names.has(key)).map(({ id }) => id),
      250,
    )) {
      await tx
        .delete(folders)
        .where(
          and(eq(folders.mailboxId, mailboxId), inArray(folders.id, missing)),
        );
    }
    const membership = tx
      .select({ id: folderMessages.messageId })
      .from(folderMessages)
      .where(
        and(
          eq(folderMessages.mailboxId, mailboxId),
          eq(folderMessages.messageId, messages.id),
        ),
      );
    // Remote folders are scanned separately. Retain the identity of removed
    // mail briefly in case its destination was not visible during this pass.
    await tx
      .update(messages)
      .set({ orphanedAt: new Date() })
      .where(
        and(
          eq(messages.mailboxId, mailboxId),
          isNull(messages.orphanedAt),
          notExists(membership),
        ),
      );
    await tx
      .delete(messages)
      .where(
        and(
          eq(messages.mailboxId, mailboxId),
          lt(messages.orphanedAt, new Date(Date.now() - 120_000)),
          notExists(membership),
        ),
      );
    await tx
      .delete(threads)
      .where(
        and(
          eq(threads.mailboxId, mailboxId),
          notExists(
            tx
              .select({ id: messages.id })
              .from(messages)
              .where(eq(messages.threadId, threads.id)),
          ),
        ),
      );
    await tx.execute(sql`
      update ${threads}
      set latest_message_at = summary.latest_at, subject = summary.subject
      from (
        select ${messages.threadId} as thread_id, max(${messages.receivedAt}) as latest_at,
          (array_agg(${messages.subject} order by
            (${messages.inReplyTo} is not null or cardinality(${messages.references}) > 0),
            ${messages.receivedAt}, ${messages.id}))[1] as subject
        from ${messages}
        where ${messages.mailboxId} = ${mailboxId}
        group by ${messages.threadId}
      ) summary
      where ${threads.id} = summary.thread_id and
        (${threads.latestMessageAt} is distinct from summary.latest_at or ${threads.subject} is distinct from summary.subject)
    `);
  });
}
