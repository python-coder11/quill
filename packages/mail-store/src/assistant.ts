export { regretIssues } from '@quill/ai/assistant';
import { randomUUID } from 'node:crypto';
import {
  bundleFor,
  dayMs,
  loopCandidates,
  senderRisk,
  snoozeReady,
} from '@quill/ai/assistant';
import {
  defaultAssistantSettings,
  assistantSettingsSchema,
  snoozeSchema,
} from '@quill/shared';
import type { AssistantAction, AssistantBoard, Snooze } from '@quill/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from './client.ts';
import {
  assistantState,
  assistantActivity,
  messages,
  threads,
  mailboxAccounts,
} from './schema.ts';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Connection = Database | Tx;

const stateKey = (kind: string, key: string) => kind + '\0' + key;
const rowKey = (userId: string, kind: string, key: string) =>
  and(
    eq(assistantState.userId, userId),
    eq(assistantState.kind, kind),
    eq(assistantState.key, key),
  );

function inboxPlacement(messageId: typeof messages.id, inboxOnly: boolean) {
  return sql<boolean>`exists (select 1 from folder_messages fp join folders ff on ff.id = fp.folder_id
    where fp.message_id = ${messageId} ${inboxOnly ? sql`and ff.role = 'inbox'` : sql`and ff.role is distinct from 'trash'`})`;
}

function screenedSender(userId: string) {
  return sql<boolean>`coalesce((select case
    when decision.value = '"block"'::jsonb or muted.value = 'true'::jsonb then true
    when decision.value = '"allow"'::jsonb then false
    when decision.value = '"later"'::jsonb then true
    when preferred.value->>'gate' is distinct from 'true' then false
    else not exists (select 1 from messages sent join mailbox_accounts owned on owned.id = sent.mailbox_id
      where owned.user_id = ${userId}::uuid and sent.sender_address = owned.email
      and sent.recipients @> array[incoming.sender_address]::text[]
      and exists (select 1 from folder_messages sf join folders f on f.id = sf.folder_id
        where sf.message_id = sent.id and f.role = 'sent'))
    end
    from messages incoming
    left join assistant_state decision on decision.user_id = ${userId}::uuid and decision.kind = 'gate' and decision.key = incoming.sender_address
    left join assistant_state muted on muted.user_id = ${userId}::uuid and muted.kind = 'quiet' and muted.key = incoming.sender_address
    left join assistant_state preferred on preferred.user_id = ${userId}::uuid and preferred.kind = 'settings' and preferred.key = 'global'
    where incoming.thread_id = ${threads.id} and incoming.sender_address is not null
      and incoming.sender_address <> ${mailboxAccounts.email}
      and exists (select 1 from folder_messages inf join folders f on f.id = inf.folder_id
        where inf.message_id = incoming.id and f.role = 'inbox')
    order by incoming.received_at desc, incoming.id desc limit 1), false)`;
}

export function assistantInboxFilter(userId: string) {
  return sql`not ${screenedSender(userId)} and not exists (
    select 1 from assistant_state st where st.user_id = ${userId}::uuid
    and st.key = ${threads.id}::text and ((st.kind = 'snooze' and st.value is not null) or (st.kind = 'cleared' and (st.value #>> '{}')::timestamptz >= ${threads.latestMessageAt}))
  )`;
}

const mailColumns = {
  id: messages.id,
  threadId: messages.threadId,
  mailboxId: messages.mailboxId,
  subject: threads.subject,
  sender: messages.sender,
  address: messages.senderAddress,
  recipients: messages.recipients,
  preview: sql<string>`left(${messages.bodyText}, 2200)`,
  receivedAt: messages.receivedAt,
  own: sql<boolean>`coalesce(${messages.senderAddress} = ${mailboxAccounts.email}, false)`,
  inbox: inboxPlacement(messages.id, true),
  screened: sql<boolean>`false`,
  demo: sql<boolean>`${mailboxAccounts.provider} = 'demo'`,
  unsubscribeUrl: messages.unsubscribeUrl,
  folders: sql<
    string[]
  >`array(select lower(n.name) from folders n join folder_messages places on n.id=places.folder_id where places.message_id=${messages.id})`,
};

function publicMessage(row: MailRow) {
  const {
    id,
    threadId,
    mailboxId,
    subject,
    sender,
    address,
    preview,
    receivedAt,
    own,
    unsubscribeUrl,
    demo,
    folders: locations,
  } = row;
  return {
    id,
    threadId,
    mailboxId,
    subject,
    sender,
    address,
    preview: preview.trim().replace(/\s+/g, ' ').slice(0, 250),
    receivedAt: receivedAt.toISOString(),
    own,
    canUnsubscribe: Boolean(
      unsubscribeUrl || (demo && locations.includes('newsletters')),
    ),
  };
}

type MailRow = {
  id: string;
  threadId: string;
  mailboxId: string;
  subject: string;
  sender: string;
  address: string | null;
  recipients: string[];
  preview: string;
  receivedAt: Date;
  own: boolean;
  inbox: boolean;
  screened: boolean;
  demo: boolean;
  unsubscribeUrl: string | null;
  folders: string[];
};

export async function assistantSettings(db: Connection, userId: string) {
  const [row] = await db
    .select({ value: assistantState.value })
    .from(assistantState)
    .where(rowKey(userId, 'settings', 'global'));
  return (
    assistantSettingsSchema.safeParse(row?.value).data ??
    defaultAssistantSettings
  );
}

export async function assistantBoard(
  db: Database,
  userId: string,
): Promise<AssistantBoard> {
  const selection = db
    .select({ ...mailColumns, screened: screenedSender(userId) })
    .from(messages)
    .innerJoin(threads, eq(threads.id, messages.threadId))
    .innerJoin(mailboxAccounts, eq(mailboxAccounts.id, messages.mailboxId))
    .where(
      and(
        eq(mailboxAccounts.userId, userId),
        inboxPlacement(messages.id, false),
      ),
    )
    .orderBy(desc(messages.receivedAt), desc(messages.id))
    .limit(750);
  const [mail, saved, activity] = await Promise.all([
    selection,
    db.select().from(assistantState).where(eq(assistantState.userId, userId)),
    db
      .select({
        id: assistantActivity.id,
        label: assistantActivity.label,
        createdAt: assistantActivity.createdAt,
        undone: assistantActivity.undone,
      })
      .from(assistantActivity)
      .where(eq(assistantActivity.userId, userId))
      .orderBy(desc(assistantActivity.createdAt))
      .limit(60),
  ]);
  const state = new Map(
    saved.map(({ kind, key, value }) => [stateKey(kind, key), value]),
  );
  const settings =
    assistantSettingsSchema.safeParse(state.get(stateKey('settings', 'global')))
      .data ?? defaultAssistantSettings;
  const newest = new Map<string, MailRow>();
  const inbox = new Map<string, MailRow>();
  const contactHistory = new Map<string, MailRow[]>();
  for (const row of mail) {
    if (!newest.has(row.threadId)) newest.set(row.threadId, row);
    if (row.inbox && !row.own && !inbox.has(row.threadId))
      inbox.set(row.threadId, row);
    if (row.screened || row.folders.includes('junk')) continue;
    const addresses = row.own
      ? row.recipients
      : row.address
        ? [row.address]
        : [];
    for (const address of addresses) {
      const history = contactHistory.get(address) ?? [];
      if (history.length < 10) history.push(row);
      contactHistory.set(address, history);
    }
  }
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const loops: AssistantBoard['loops'] = [];
  const deadlines: AssistantBoard['brief']['deadlines'] = [];
  if (settings.loops || settings.brief)
    for (const row of mail) {
      if (row.screened || row.folders.includes('junk')) continue;
      const newestRow = newest.get(row.threadId);
      const counterparty = row.own ? (row.recipients[0] ?? null) : row.address;
      for (const candidate of loopCandidates(
        row.preview,
        row.own,
        row.receivedAt,
      )) {
        const source = publicMessage(row);
        const done =
          state.get(stateKey('loop', row.id + ':' + candidate.kind)) === true;
        const staleQuestion =
          candidate.kind === 'question' &&
          newestRow &&
          newestRow.receivedAt > row.receivedAt &&
          newestRow.own !== row.own;
        if (staleQuestion && !done) continue;
        if (settings.loops)
          loops.push({
            ...candidate,
            source,
            counterparty,
            status: done
              ? 'done'
              : candidate.due && candidate.due < today
                ? 'overdue'
                : 'open',
            nudge:
              !done &&
              (candidate.kind === 'waiting'
                ? +row.receivedAt < now - dayMs * 3
                : Boolean(
                    candidate.due &&
                    candidate.due <=
                      new Date(now + dayMs * 2).toISOString().slice(0, 10),
                  )),
          });
        if (
          settings.brief &&
          candidate.kind === 'deadline' &&
          !done &&
          candidate.due &&
          candidate.due >= today
        )
          deadlines.push({ source, text: candidate.text, due: candidate.due });
      }
    }
  const review = [...inbox.values()].filter(
    (row) =>
      !row.screened &&
      !state.get(stateKey('snooze', row.threadId)) &&
      !(
        String(state.get(stateKey('cleared', row.threadId)) ?? '') >=
        newest.get(row.threadId)!.receivedAt.toISOString()
      ) &&
      !state.get(stateKey('quiet', row.address ?? '')),
  );
  const corrections = new Map<string, string>();
  for (const row of newest.values()) {
    const title = state.get(stateKey('bundle', row.threadId));
    const topic = bundleFor(
      row.subject,
      row.preview,
      row.folders,
      Boolean(row.unsubscribeUrl),
    );
    if (
      typeof title === 'string' &&
      topic &&
      !topic.noise &&
      topic.title !== title &&
      !corrections.has(topic.title)
    ) {
      corrections.set(topic.title, title);
    }
  }
  const bundles = new Map<string, AssistantBoard['bundles'][number]>();
  if (settings.bundles)
    for (const row of review) {
      const title = state.get(stateKey('bundle', row.threadId));
      const auto = bundleFor(
        row.subject,
        row.preview,
        row.folders,
        Boolean(row.unsubscribeUrl),
      );
      const match =
        typeof title === 'string'
          ? {
              title,
              noise: false,
              reason: 'You assigned this conversation to the bundle.',
            }
          : auto && corrections.has(auto.title)
            ? {
                title: corrections.get(auto.title)!,
                noise: false,
                reason: `This conversation matches the “${auto.title}” topic you renamed.`,
              }
            : auto;
      if (!match) continue;
      const bundle = bundles.get(match.title) ?? {
        title: match.title,
        noise: match.noise,
        members: [],
      };
      if (bundle.members.length < 150)
        bundle.members.push({
          source: publicMessage(row),
          reason: match.reason,
        });
      bundles.set(match.title, bundle);
    }
  const gateSources = new Map<string, MailRow>();
  for (const row of mail) {
    if (
      !row.own &&
      row.address &&
      (row.inbox || row.folders.includes('junk')) &&
      !gateSources.has(row.threadId)
    ) {
      gateSources.set(row.threadId, row);
    }
  }
  const gate = [...gateSources.values()]
    .flatMap<AssistantBoard['gate'][number]>((row) => {
      const decision = state.get(stateKey('gate', row.address!));
      if (decision === 'allow' || state.get(stateKey('quiet', row.address!)))
        return [];
      const assessment = senderRisk(row.subject, row.preview);
      if (
        !row.screened &&
        decision !== 'block' &&
        decision !== 'later' &&
        assessment.risk !== 'high'
      )
        return [];
      return [
        {
          source: publicMessage(row),
          ...assessment,
          decision:
            decision === 'block' || decision === 'later'
              ? decision
              : ('pending' as const),
        },
      ];
    })
    .sort((a, b) => (b.risk === 'high' ? 1 : 0) - (a.risk === 'high' ? 1 : 0));
  const snoozed = saved
    .filter(({ kind, value }) => kind === 'snooze' && value)
    .flatMap(({ key, value }) => {
      const source = newest.get(key);
      const snooze = snoozeSchema.safeParse(value).data;
      return source && snooze
        ? [{ source: publicMessage(source), snooze }]
        : [];
    });
  const noiseThreads = new Set(
    [...bundles.values()]
      .filter((group) => group.noise)
      .flatMap((group) => group.members.map((item) => item.source.threadId)),
  );
  const actionable = review.filter(
    (row) => !newest.get(row.threadId)?.own && !noiseThreads.has(row.threadId),
  );
  const reply = actionable
    .map((row) => ({
      row,
      score:
        (contactHistory.get(row.address ?? '')?.filter((item) => item.own)
          .length ?? 0) *
          2 +
        (/\?/.test(row.preview) ? 10 : 0),
    }))
    .sort((a, b) => b.score - a.score || +b.row.receivedAt - +a.row.receivedAt)
    .slice(0, 8)
    .map(({ row }) => publicMessage(row));
  const people = [...contactHistory]
    .flatMap(([address, history]) => {
      const first = history[0]!;
      if (
        first.folders.includes('junk') ||
        senderRisk(first.subject, first.preview).risk === 'high'
      )
        return [];
      const incoming = history.find((row) => !row.own);
      const age = Math.floor((now - +first.receivedAt) / dayMs);
      const nudge =
        age >= 90
          ? `Last in touch ${age} days ago`
          : age >= 5 && !first.own && /\?/.test(first.preview)
            ? `Possible reply pending for ${age} days`
            : null;
      return [
        {
          address,
          name: incoming?.sender.replace(/\s*<[^>]*>\s*$/, '') || address,
          lastAt: first.receivedAt.toISOString(),
          history: history.map(publicMessage),
          openLoops: loops.filter(
            (item) => item.counterparty === address && item.status !== 'done',
          ).length,
          nudge,
        },
      ];
    })
    .slice(0, 60);
  return {
    settings,
    loops: loops
      .sort(
        (a, b) =>
          Number(a.status === 'done') - Number(b.status === 'done') ||
          Number(b.nudge) - Number(a.nudge),
      )
      .slice(0, 150),
    bundles: [...bundles.values()].sort(
      (a, b) =>
        Number(a.noise) - Number(b.noise) ||
        b.members.length - a.members.length,
    ),
    brief: {
      reply: settings.brief ? reply : [],
      deadlines: deadlines
        .sort((a, b) => a.due.localeCompare(b.due))
        .slice(0, 12),
    },
    triage: review.slice(0, 100).map(publicMessage),
    gate: gate.slice(0, 100),
    snoozed,
    people,
    activity: activity.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

export class AssistantProblem extends Error {
  readonly statusCode: 404 | 409 | 422;

  constructor(statusCode: 404 | 409 | 422, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

function ownedMail(db: Connection, userId: string, messageId: string) {
  return db
    .select({ ...mailColumns, email: mailboxAccounts.email })
    .from(messages)
    .innerJoin(threads, eq(threads.id, messages.threadId))
    .innerJoin(mailboxAccounts, eq(mailboxAccounts.id, messages.mailboxId))
    .where(
      and(
        eq(mailboxAccounts.userId, userId),
        eq(messages.id, messageId),
        inboxPlacement(messages.id, false),
      ),
    );
}

export async function getUnsubscribeLink(
  db: Database,
  userId: string,
  id: string,
) {
  const [row] = await ownedMail(db, userId, id);
  if (!row?.unsubscribeUrl)
    throw new AssistantProblem(404, 'No unsubscribe link is available.');
  return { url: row.unsubscribeUrl };
}

type Change = {
  kind: string;
  key: string;
  before: unknown;
  revision: string | null;
  beforeRevision?: string;
};
async function writeState(
  db: Tx,
  userId: string,
  kind: string,
  key: string,
  value: unknown,
): Promise<Change | undefined> {
  const [before] = await db
    .select()
    .from(assistantState)
    .where(rowKey(userId, kind, key));
  if (JSON.stringify(before?.value ?? null) === JSON.stringify(value ?? null))
    return;
  const revision = randomUUID();
  await db
    .insert(assistantState)
    .values({ userId, kind, key, value, revision })
    .onConflictDoUpdate({
      target: [assistantState.userId, assistantState.kind, assistantState.key],
      set: { value, revision },
    });
  return {
    kind,
    key,
    before: before?.value ?? null,
    revision,
    beforeRevision: before?.revision,
  };
}
async function activity(
  db: Tx,
  userId: string,
  label: string,
  changes: (Change | undefined)[],
) {
  const actual = changes.filter((change): change is Change => Boolean(change));
  if (actual.length)
    await db
      .insert(assistantActivity)
      .values({ userId, label, changes: actual });
}
async function lockUser(db: Tx, userId: string) {
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${userId}::text, 119))`,
  );
}
async function undo(db: Tx, userId: string, id: string) {
  const [record] = await db
    .select()
    .from(assistantActivity)
    .where(
      and(eq(assistantActivity.userId, userId), eq(assistantActivity.id, id)),
    );
  if (!record || record.undone)
    throw new AssistantProblem(404, 'Activity unavailable.');
  for (const item of record.changes) {
    const [current] = await db
      .select()
      .from(assistantState)
      .where(rowKey(userId, item.kind, item.key));
    if (current?.revision !== item.revision)
      throw new AssistantProblem(
        409,
        'A newer change already updated this item.',
      );
  }
  for (const item of record.changes) {
    const identity = rowKey(userId, item.kind, item.key);
    const previousSnooze =
      item.kind === 'snooze' && record.label.startsWith('Resurfaced')
        ? snoozeSchema.safeParse(item.before).data
        : undefined;
    if (previousSnooze) {
      const wakeAt = Math.max(
        Date.parse(previousSnooze.wakeAt),
        Date.now() + dayMs,
      );
      await db
        .update(assistantState)
        .set({
          value: {
            ...previousSnooze,
            wakeAt: new Date(wakeAt).toISOString(),
            startedAt: new Date().toISOString(),
          },
          revision: item.beforeRevision ?? randomUUID(),
        })
        .where(identity);
    } else if (item.beforeRevision) {
      await db
        .update(assistantState)
        .set({ value: item.before, revision: item.beforeRevision })
        .where(identity);
    } else {
      await db.delete(assistantState).where(identity);
    }
  }
  await db
    .update(assistantActivity)
    .set({ undone: true })
    .where(eq(assistantActivity.id, id));
}

export async function applyAssistantAction(
  db: Database,
  userId: string,
  action: AssistantAction,
) {
  await db.transaction(async (tx) => {
    await lockUser(tx, userId);
    if (action.kind === 'undo') return undo(tx, userId, action.id);
    if (action.kind === 'desktop') {
      const rows = await tx
        .select()
        .from(assistantState)
        .where(
          and(
            eq(assistantState.userId, userId),
            eq(assistantState.kind, 'snooze'),
            sql`${assistantState.value}->>'condition' = 'desktop'`,
          ),
        );
      return activity(
        tx,
        userId,
        'Woke laptop snoozes',
        await Promise.all(
          rows.map(({ key }) => writeState(tx, userId, 'snooze', key, null)),
        ),
      );
    }
    let target: Awaited<ReturnType<typeof ownedMail>>[number] | undefined;
    if ('messageId' in action) {
      [target] = await ownedMail(tx, userId, action.messageId);
      if (!target) throw new AssistantProblem(404, 'Message not found.');
    }
    const threadIds =
      action.kind === 'clear'
        ? [...new Set(action.threads)]
        : 'threadId' in action
          ? [action.threadId]
          : [];
    let owned: { id: string; latest: Date }[] = [];
    if (threadIds.length) {
      owned = await tx
        .select({ id: threads.id, latest: threads.latestMessageAt })
        .from(threads)
        .innerJoin(mailboxAccounts, eq(mailboxAccounts.id, threads.mailboxId))
        .where(
          and(
            eq(mailboxAccounts.userId, userId),
            inArray(threads.id, threadIds),
          ),
        );
      if (owned.length !== threadIds.length)
        throw new AssistantProblem(404, 'Conversation not found.');
    }
    switch (action.kind) {
      case 'settings':
        return activity(tx, userId, 'Updated assistance settings', [
          await writeState(tx, userId, 'settings', 'global', action.settings),
        ]);
      case 'loop':
        if (
          !target ||
          !loopCandidates(target.preview, target.own, target.receivedAt).some(
            (item) => item.kind === action.loop,
          )
        )
          throw new AssistantProblem(
            422,
            'This commitment is no longer available.',
          );
        return activity(
          tx,
          userId,
          action.done ? 'Completed an open loop' : 'Reopened a commitment',
          [
            await writeState(
              tx,
              userId,
              'loop',
              action.messageId + ':' + action.loop,
              action.done || null,
            ),
          ],
        );
      case 'bundle':
        return activity(tx, userId, 'Corrected a bundle', [
          await writeState(tx, userId, 'bundle', action.threadId, action.title),
        ]);
      case 'clear':
        return activity(
          tx,
          userId,
          `Cleared ${action.title} from Quill’s inbox`,
          await Promise.all(
            owned.map(({ id, latest }) =>
              writeState(tx, userId, 'cleared', id, latest.toISOString()),
            ),
          ),
        );
      case 'gate':
      case 'quiet':
        if (
          action.kind === 'quiet' &&
          (!target?.demo || !target.folders.includes('newsletters'))
        )
          throw new AssistantProblem(
            422,
            'Use the subscription link for this sender.',
          );
        if (!target?.address || target.own)
          throw new AssistantProblem(422, 'This sender cannot be screened.');
        return activity(
          tx,
          userId,
          action.kind === 'quiet'
            ? 'Muted a demo subscription'
            : {
                allow: 'Allowed a sender',
                block: 'Blocked a sender',
                later: 'Held a sender for later',
              }[action.decision],
          [
            await writeState(
              tx,
              userId,
              action.kind,
              target.address,
              action.kind === 'quiet' ? true : action.decision,
            ),
          ],
        );
      case 'snooze': {
        const { snooze } = action;
        if (!snooze)
          return activity(tx, userId, 'Returned a snoozed conversation', [
            await writeState(tx, userId, 'snooze', action.threadId, null),
          ]);
        const now = Date.now();
        const time = Date.parse(snooze.wakeAt);
        if (time <= now || time > now + dayMs * 366)
          throw new AssistantProblem(
            422,
            'Choose a future wake time within the next year.',
          );
        let sender =
          snooze.condition === 'after-reply' || snooze.condition === 'no-reply'
            ? snooze.sender?.trim().toLowerCase()
            : undefined;
        if (
          (snooze.condition === 'after-reply' ||
            snooze.condition === 'no-reply') &&
          !sender
        ) {
          const [recent] = await tx
            .select({ address: messages.senderAddress })
            .from(messages)
            .innerJoin(
              mailboxAccounts,
              eq(mailboxAccounts.id, messages.mailboxId),
            )
            .where(
              and(
                eq(messages.threadId, action.threadId),
                sql`${messages.senderAddress} <> ${mailboxAccounts.email}`,
              ),
            )
            .orderBy(desc(messages.receivedAt))
            .limit(1);
          sender = recent?.address ?? undefined;
          if (!sender)
            throw new AssistantProblem(
              422,
              'Choose a sender to watch for a reply.',
            );
        }
        return activity(tx, userId, 'Snoozed a conversation', [
          await writeState(tx, userId, 'snooze', action.threadId, {
            ...snooze,
            sender,
            startedAt: new Date(now).toISOString(),
          }),
        ]);
      }
    }
  });
  return { ok: true as const };
}

export async function wakeSnoozes(db: Database) {
  const rows = await db
    .select()
    .from(assistantState)
    .where(
      and(
        eq(assistantState.kind, 'snooze'),
        sql`${assistantState.value} is not null`,
      ),
    )
    .orderBy(sql`${assistantState.value}->>'wakeAt'`)
    .limit(200);
  const now = Date.now();
  for (const row of rows) {
    const snooze = snoozeSchema.safeParse(row.value).data;
    if (!snooze) continue;
    const startedAt = (row.value as Snooze & { startedAt: string }).startedAt;
    const watchesReply =
      snooze.condition === 'after-reply' || snooze.condition === 'no-reply';
    const [reply] =
      watchesReply && snooze.sender
        ? await db
            .select({ id: messages.id })
            .from(messages)
            .innerJoin(
              mailboxAccounts,
              eq(mailboxAccounts.id, messages.mailboxId),
            )
            .where(
              and(
                eq(mailboxAccounts.userId, row.userId),
                eq(messages.threadId, row.key),
                eq(messages.senderAddress, snooze.sender),
                sql`${messages.receivedAt} > ${startedAt}::timestamptz`,
                inboxPlacement(messages.id, false),
              ),
            )
            .limit(1)
        : [];
    if (
      !snoozeReady(
        snooze.condition,
        Date.parse(snooze.wakeAt),
        now,
        Boolean(reply),
      )
    )
      continue;
    await db.transaction(async (tx) => {
      await lockUser(tx, row.userId);
      const [current] = await tx
        .select()
        .from(assistantState)
        .where(rowKey(row.userId, row.kind, row.key));
      if (row.revision !== current?.revision) return;
      return activity(
        tx,
        row.userId,
        reply
          ? 'Resurfaced a conversation after a reply'
          : 'Resurfaced a snoozed conversation',
        [await writeState(tx, row.userId, 'snooze', row.key, null)],
      );
    });
  }
}
