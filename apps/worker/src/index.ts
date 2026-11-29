import { wakeSnoozes } from '@quill/mail-store/assistant';
import { startAiWorker } from './ai.js';
import { createServer } from 'node:http';
import { mailboxKey, ProviderFailure } from '@quill/email-providers';
import { connectedProvider } from '@quill/mail-store/providers';
import type { ProviderAccount } from '@quill/mail-store/providers';
import type { MailboxReader } from '@quill/email-providers';
import {
  connectDatabase,
  deliverDraft,
  synchronizeMailbox,
  synchronizeNativeMailbox,
} from '@quill/mail-store';
import { drafts, mailboxAccounts } from '@quill/mail-store/schema';
import {
  deliveryQueueName,
  draftSendJob,
  draftSendOptions,
  mailboxSyncJob,
  mailQueueName,
  syncJobOptions,
} from '@quill/shared';
import { Queue, Worker } from 'bullmq';
import { and, eq, gt, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import { Redis } from 'ioredis';

const redisUrl = process.env.REDIS_URL;
const databaseUrl = process.env.DATABASE_URL;
const key = mailboxKey(process.env.ENCRYPTION_KEY);
const allowLocalMail = process.env.ALLOW_LOCAL_MAIL === 'true';
const port = Number(process.env.WORKER_PORT ?? 4001);

if (
  !redisUrl ||
  !/^rediss?:\/\//.test(redisUrl) ||
  !databaseUrl ||
  !/^postgres(?:ql)?:\/\//.test(databaseUrl) ||
  !Number.isInteger(port) ||
  port < 1 ||
  port > 65535
) {
  console.error(
    'Invalid worker configuration: check DATABASE_URL, REDIS_URL, and WORKER_PORT',
  );
  process.exit(1);
}

const { db, close: closeDatabase } = connectDatabase(databaseUrl);
const queueConnection = new Redis(redisUrl, {
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  connectTimeout: 3000,
  commandTimeout: 3000,
});
const workerConnection = new Redis(redisUrl, {
  maxRetriesPerRequest: null,
  connectTimeout: 3000,
});
const stopAi = startAiWorker(db, queueConnection, workerConnection);
const queue = new Queue(mailQueueName, { connection: queueConnection });
queue.on('error', () => console.error('Worker queue connection error'));
const deliveryQueue = new Queue(deliveryQueueName, {
  connection: queueConnection,
});
deliveryQueue.on('error', () =>
  console.error('Delivery queue connection error'),
);

async function enqueue(mailboxId: string) {
  await queue.add(mailboxSyncJob, { mailboxId }, syncJobOptions(mailboxId));
}

function providerFor(account: ProviderAccount) {
  return connectedProvider(db, account, key, allowLocalMail);
}

const worker = new Worker<{ mailboxId: string }>(
  mailQueueName,
  async (job) => {
    if (job.name !== mailboxSyncJob) throw new Error('Unsupported sync job');
    const { mailboxId } = job.data;
    const keyFilter = and(
      eq(mailboxAccounts.id, mailboxId),
      ne(mailboxAccounts.provider, 'demo'),
    );
    const [account] = await db
      .select()
      .from(mailboxAccounts)
      .where(keyFilter)
      .limit(1);
    if (!account) return;
    await db
      .update(mailboxAccounts)
      .set({
        syncStatus: 'syncing',
        syncFolder: null,
        syncProcessed: 0,
        syncTotal: 0,
        lastAttemptAt: sql`clock_timestamp()`,
      })
      .where(keyFilter);

    let reader: MailboxReader | undefined;
    try {
      const provider = await providerFor(account);
      let pending = false;
      if ('changes' in provider) {
        pending = await synchronizeNativeMailbox(
          db,
          mailboxId,
          account.email,
          provider,
        );
      } else {
        reader = await provider.openReader();
        await synchronizeMailbox(db, mailboxId, account.email, reader);
      }
      await db
        .update(mailboxAccounts)
        .set({
          syncStatus: pending ? 'queued' : 'ready',
          ...(!pending && { syncFolder: null, syncProcessed: 0, syncTotal: 0 }),
          lastSyncedAt: new Date(),
          ...(pending && { syncRequestedAt: sql`clock_timestamp()` }),
        })
        .where(keyFilter);
      if (account.provider === 'imap') ensureWatch(account);
    } catch (error) {
      await db
        .update(mailboxAccounts)
        .set({
          syncStatus: 'error',
          ...(error instanceof ProviderFailure &&
            error.retryAfter > 0 && {
              lastAttemptAt: new Date(
                Date.now() + Math.min(error.retryAfter, 900) * 1000,
              ),
            }),
          syncFolder: null,
          syncProcessed: 0,
          syncTotal: 0,
        })
        .where(keyFilter);
      throw new Error('Mailbox sync failed');
    } finally {
      reader?.close();
    }
  },
  { connection: workerConnection, concurrency: 3 },
);
worker.on('error', () => console.error('Mailbox worker connection error'));
worker.on('failed', () => console.warn('A mailbox sync attempt failed'));

const deliveryWorker = new Worker<{ draftId: string }>(
  deliveryQueueName,
  async (job) => {
    if (job.name !== draftSendJob) throw new Error('Unsupported delivery job');
    await deliverDraft(db, job.data.draftId, providerFor);
  },
  { connection: workerConnection, concurrency: 2 },
);
deliveryWorker.on('error', () => console.error('Send worker connection error'));
deliveryWorker.on('failed', () =>
  console.warn('A delivery job could not finish'),
);

type WatchAccount = ProviderAccount;

const pollInterval = 60_000;
const schedulerInterval = 15_000;
const maximumWatchers = 6;
const watchers = new Map<string, AbortController>();
const watcherCooldown = new Map<string, number>();
let stopping = false;
let schedulerTimer: NodeJS.Timeout | undefined;
let schedulerRun: Promise<void> | undefined;
let deliveryScheduler: NodeJS.Timeout | undefined;
let deliveryRun: Promise<void> | undefined;
let snoozeTimer: NodeJS.Timeout | undefined;
let snoozeRun: Promise<void> | undefined;
function scheduleDelivery() {
  deliveryRun = (async () => {
    const due = await db
      .select({ id: drafts.id })
      .from(drafts)
      .where(and(eq(drafts.status, 'queued'), lte(drafts.dueAt, sql`now()`)))
      .orderBy(drafts.dueAt)
      .limit(100);
    await Promise.all(
      due.map(({ id }) =>
        deliveryQueue.add(draftSendJob, { draftId: id }, draftSendOptions(id)),
      ),
    );
    await db
      .update(drafts)
      .set({
        status: 'unknown',
        updatedAt: new Date(),
        deliveryNote:
          'Delivery could not be confirmed. Check Sent before sending again.',
      })
      .where(
        and(
          eq(drafts.status, 'sending'),
          lt(drafts.claimedAt, new Date(Date.now() - 5 * 60_000)),
        ),
      );
  })()
    .catch(() => console.warn('Send scheduler will retry'))
    .finally(() => {
      if (!stopping) deliveryScheduler = setTimeout(scheduleDelivery, 2_000);
    });
}

async function watch(account: WatchAccount, controller: AbortController) {
  let reader: MailboxReader | undefined;
  let debounce: NodeJS.Timeout | undefined;
  const close = () => reader?.close();
  const requestSync = async () => {
    const [updated] = await db
      .update(mailboxAccounts)
      .set({ syncRequestedAt: sql`clock_timestamp()` })
      .where(eq(mailboxAccounts.id, account.id))
      .returning({ id: mailboxAccounts.id });
    if (updated) await enqueue(updated.id);
  };
  try {
    const provider = await providerFor(account);
    if ('changes' in provider) return;
    reader = await provider.openReader();
    if (controller.signal.aborted) return;
    controller.signal.addEventListener('abort', close, { once: true });
    await reader.watchInbox(() => {
      clearTimeout(debounce);
      debounce = setTimeout(
        () =>
          void requestSync().catch(() => {
            // Polling recovers any notification that could not be queued.
          }),
        1200,
      );
    });
  } catch {
    // A closed or unsupported IDLE connection falls back to scheduled polling.
  } finally {
    controller.signal.removeEventListener('abort', close);
    clearTimeout(debounce);
    close();
    watchers.delete(account.id);
    if (!controller.signal.aborted)
      watcherCooldown.set(account.id, Date.now() + 5 * pollInterval);
  }
}

function ensureWatch(account: WatchAccount) {
  if (
    stopping ||
    watchers.size >= maximumWatchers ||
    watchers.has(account.id) ||
    (watcherCooldown.get(account.id) ?? 0) > Date.now()
  )
    return;
  const controller = new AbortController();
  watchers.set(account.id, controller);
  void watch(account, controller);
}

async function schedule() {
  const now = Date.now();
  const imap = eq(mailboxAccounts.provider, 'imap');
  const due = await db
    .select({ id: mailboxAccounts.id })
    .from(mailboxAccounts)
    .where(
      and(
        ne(mailboxAccounts.provider, 'demo'),
        or(
          isNull(mailboxAccounts.lastAttemptAt),
          gt(mailboxAccounts.syncRequestedAt, mailboxAccounts.lastAttemptAt),
          lt(mailboxAccounts.lastAttemptAt, new Date(now - pollInterval)),
        ),
      ),
    )
    .orderBy(sql`${mailboxAccounts.lastAttemptAt} asc nulls first`)
    .limit(100);
  await Promise.all(due.map(({ id }) => enqueue(id)));

  const accounts = await db
    .select({
      id: mailboxAccounts.id,
      encryptedCredentials: mailboxAccounts.encryptedCredentials,
      provider: mailboxAccounts.provider,
      syncStatus: mailboxAccounts.syncStatus,
    })
    .from(mailboxAccounts)
    .where(imap);
  const accountIds = new Set(accounts.map(({ id }) => id));
  for (const [id, controller] of watchers)
    if (!accountIds.has(id)) controller.abort();
  for (const [id, until] of watcherCooldown)
    if (!accountIds.has(id) || until <= now) watcherCooldown.delete(id);
  for (const account of accounts)
    if (account.syncStatus === 'ready') ensureWatch(account);
}

function runScheduler() {
  schedulerRun = schedule()
    .catch(() => console.warn('Mailbox scheduler will retry'))
    .finally(() => {
      if (!stopping)
        schedulerTimer = setTimeout(runScheduler, schedulerInterval);
    });
}
function scheduleSnoozes() {
  snoozeRun = wakeSnoozes(db)
    .catch(() => console.warn('Snooze evaluation will retry'))
    .finally(() => {
      if (!stopping) snoozeTimer = setTimeout(scheduleSnoozes, 5000);
    });
}

runScheduler();
scheduleDelivery();
scheduleSnoozes();

const server = createServer(async (request, response) => {
  if (request.method !== 'GET' || request.url !== '/health') {
    response.writeHead(404).end();
    return;
  }
  const healthy =
    queueConnection.status === 'ready' &&
    worker.isRunning() &&
    deliveryWorker.isRunning() &&
    (await queueConnection.ping().then(
      (result) => result === 'PONG',
      () => false,
    ));
  response.writeHead(healthy ? 200 : 503, {
    'Content-Type': 'application/json',
  });
  response.end(JSON.stringify({ status: healthy ? 'ok' : 'unavailable' }));
});
server.listen(port, process.env.WORKER_HOST ?? '127.0.0.1', () => {
  console.info(`Worker health endpoint listening on port ${port}`);
});

async function shutdown() {
  server.close();
  clearTimeout(schedulerTimer);
  clearTimeout(deliveryScheduler);
  clearTimeout(snoozeTimer);
  for (const controller of watchers.values()) controller.abort();
  await Promise.all([schedulerRun, deliveryRun, snoozeRun]);
  await Promise.all([worker.close(), deliveryWorker.close(), stopAi()]);
  await Promise.all([queue.close(), deliveryQueue.close()]);
  queueConnection.disconnect();
  workerConnection.disconnect();
  await closeDatabase();
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    void shutdown().catch(() => {
      console.error('Worker shutdown failed');
      process.exitCode = 1;
      queueConnection.disconnect();
      workerConnection.disconnect();
    });
  });
}
