import { createHash, randomUUID } from 'node:crypto';
import {
  nativeCursorSchema,
  parseMessage,
  ProviderFailure,
} from '@quill/email-providers';
import type {
  MailboxReader,
  NativeCursor,
  NativeProvider,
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
  nativeId?: string,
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
    .values({ mailboxId, threadId, nativeId, ...fields })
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

  await finishMailboxSync(
    db,
    mailboxId,
    remote.map((folder) => folder.key),
  );
}

async function finishMailboxSync(
  db: Database,
  mailboxId: string,
  keys: string[],
) {
  // Keep logical messages through the full pass so a destination folder can
  // reuse their IDs even if the source membership was already removed.
  const names = new Set(keys);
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

export async function synchronizeNativeMailbox(
  db: Database,
  mailboxId: string,
  mailboxEmail: string,
  reader: NativeProvider,
) {
  const catalog = await reader.catalog();
  if (!catalog.folders.some((folder) => folder.role === 'inbox'))
    throw new Error('Provider did not list Inbox');
  const [account] = await db
    .select({ cursors: mailboxAccounts.providerCursors })
    .from(mailboxAccounts)
    .where(eq(mailboxAccounts.id, mailboxId));
  if (!account) return false;
  const raw = account.cursors;
  const cursors = new Map<string, NativeCursor>();
  if (raw && typeof raw === 'object') {
    for (const [collection, cursor] of Object.entries(raw)) {
      if (!catalog.collections.includes(collection)) continue;
      const parsed = nativeCursorSchema.safeParse(cursor);
      if (parsed.success) cursors.set(collection, parsed.data);
    }
  }
  const local = await db
    .insert(folders)
    .values(
      catalog.folders.map((folder) => ({
        mailboxId,
        remoteKey: folder.key,
        name: folder.name,
        role: folder.role,
      })),
    )
    .onConflictDoUpdate({
      target: [folders.mailboxId, folders.remoteKey],
      set: { name: sql`excluded.name`, role: sql`excluded.role` },
    })
    .returning();
  const byKey = new Map(local.map((folder) => [folder.remoteKey, folder]));
  const order = [...catalog.collections].sort(
    (a, b) =>
      Number(byKey.get(b)?.role === 'inbox') -
      Number(byKey.get(a)?.role === 'inbox'),
  );
  let unfinished = false;
  let processed = 0;
  for (const collection of order) {
    let cursor = cursors.get(collection) ?? {
      token: null,
      epoch: randomUUID(),
    };
    for (let round = 0; round < (catalog.wholeMailbox ? 3 : 1); round++) {
      let page;
      try {
        page = await reader.changes(collection, cursor);
      } catch (error) {
        if (
          !(error instanceof ProviderFailure) ||
          !cursor.token ||
          (error.status !== 404 && error.status !== 410)
        )
          throw error;
        cursor = { token: null, epoch: randomUUID() };
        page = await reader.changes(collection, cursor);
      }
      // Resolve media outside the transaction and fetch MIME only for newly discovered IDs.
      const ids = [...new Set(page.changes.map((change) => change.id))];
      const prior = ids.length
        ? await db
            .select({ id: messages.id, nativeId: messages.nativeId })
            .from(messages)
            .where(
              and(
                eq(messages.mailboxId, mailboxId),
                inArray(messages.nativeId, ids),
              ),
            )
        : [];
      const known = new Map(prior.map((row) => [row.nativeId, row.id]));
      const missing = [
        ...new Map(
          page.changes
            .filter(
              (change) =>
                !change.removed &&
                !known.has(change.id) &&
                change.destinations.some((destination) =>
                  byKey.has(destination),
                ),
            )
            .map((change) => [change.id, change]),
        ).values(),
      ];
      const acquired = new Map<string, SyncedMessage>();
      for (const batch of batches(missing, 4))
        await Promise.all(
          batch.map(async (change) => {
            let mime: Buffer | null;
            try {
              mime =
                (change.size ?? 0) > 24 * 1024 * 1024
                  ? null
                  : await reader.mime(change.id);
            } catch (error) {
              if (error instanceof ProviderFailure && error.status === 404)
                return;
              throw error;
            }
            const date = Number.isFinite(+change.receivedAt)
              ? change.receivedAt
              : new Date();
            const parsed = await parseMessage(
              { uid: 1, source: mime, receivedAt: date },
              change.id,
            );
            parsed.contentKey = createHash('sha256')
              .update('native:' + change.id)
              .digest('hex');
            acquired.set(change.id, parsed);
          }),
        );
      const nativeScope = catalog.wholeMailbox
        ? local.map((folder) => folder.id)
        : [byKey.get(collection)!.id];
      cursors.set(collection, page.cursor);
      processed += page.changes.length;
      await db.transaction(async (tx) => {
        for (const change of page.changes) {
          const parsed = acquired.get(change.id);
          let localId = known.get(change.id);
          if (!change.removed && !localId && parsed) {
            localId = await saveMessage(
              tx,
              mailboxId,
              mailboxEmail,
              parsed,
              change.id,
            );
            known.set(change.id, localId);
          }
          const destinations = change.removed
            ? []
            : change.destinations.flatMap((key) => {
                const folder = byKey.get(key);
                return folder ? [folder.id] : [];
              });
          // Gmail changes describe the entire message label set. Graph reports
          // removals only for the collection currently being reconciled.
          const removed = nativeScope.filter(
            (folderId) => !destinations.includes(folderId),
          );
          if (removed.length)
            await tx
              .delete(folderMessages)
              .where(
                and(
                  eq(folderMessages.mailboxId, mailboxId),
                  eq(folderMessages.remoteKey, change.id),
                  inArray(folderMessages.folderId, removed),
                ),
              );
          if (localId && destinations.length) {
            await tx
              .update(messages)
              .set({ orphanedAt: null })
              .where(eq(messages.id, localId));
            for (const folderId of destinations)
              await tx
                .insert(folderMessages)
                .values({
                  mailboxId,
                  folderId,
                  messageId: localId,
                  remoteKey: change.id,
                  flags: change.flags,
                  seen: seen(change.flags),
                  nativeSyncEpoch: cursor.epoch,
                })
                .onConflictDoUpdate({
                  target: [folderMessages.folderId, folderMessages.remoteKey],
                  set: {
                    flags: change.flags,
                    seen: seen(change.flags),
                    nativeSyncEpoch: cursor.epoch ?? null,
                  },
                });
          }
        }
        if (cursor.epoch && !page.more) {
          await tx
            .delete(folderMessages)
            .where(
              and(
                eq(folderMessages.mailboxId, mailboxId),
                inArray(folderMessages.folderId, nativeScope),
                sql`${folderMessages.nativeSyncEpoch} is distinct from ${cursor.epoch}::uuid`,
              ),
            );
        }
        await tx
          .update(mailboxAccounts)
          .set({
            providerCursors: Object.fromEntries(cursors),
            syncFolder: byKey.get(collection)?.name ?? 'Gmail',
            syncProcessed: processed,
            syncTotal: page.more ? processed + 1 : processed,
          })
          .where(eq(mailboxAccounts.id, mailboxId));
      });
      cursor = page.cursor;
      if (!page.more) break;
      if (round === (catalog.wholeMailbox ? 2 : 0)) unfinished = true;
    }
  }
  await finishMailboxSync(
    db,
    mailboxId,
    catalog.folders.map((folder) => folder.key),
  );
  return unfinished;
}
