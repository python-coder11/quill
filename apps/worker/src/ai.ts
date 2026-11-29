import type { Database } from '@quill/mail-store';
import {
  aiQueueName,
  embedNextMessage,
  processAiJob,
  scheduleSummaries,
} from '@quill/mail-store/ai';
import { aiJobs } from '@quill/mail-store/schema';
import { Queue, Worker } from 'bullmq';
import { and, asc, eq, lt } from 'drizzle-orm';
import type { Redis } from 'ioredis';

export function startAiWorker(db: Database, publisher: Redis, consumer: Redis) {
  const queue = new Queue(aiQueueName, { connection: publisher });
  const worker = new Worker<{ id?: string }>(
    aiQueueName,
    async ({ data }) => {
      if (data.id) await processAiJob(db, data.id);
      else await embedNextMessage(db);
    },
    { connection: consumer, concurrency: 4 },
  );
  queue.on('error', () => console.warn('AI queue connection error'));
  worker.on('error', () => console.warn('AI worker connection error'));
  worker.on('failed', () => console.warn('An AI job could not finish'));

  let closing = false;
  let timer: NodeJS.Timeout;
  let tick = 0;
  let active: Promise<void>;
  function sync() {
    active = (async () => {
      if (++tick % 4 === 1) {
        await scheduleSummaries(db);
        await db
          .update(aiJobs)
          .set({ status: 'failed', updatedAt: new Date() })
          .where(
            and(
              eq(aiJobs.status, 'running'),
              lt(aiJobs.updatedAt, new Date(Date.now() - 120_000)),
            ),
          );
      }
      const queued = await db
        .select({ id: aiJobs.id })
        .from(aiJobs)
        .where(eq(aiJobs.status, 'queued'))
        .orderBy(asc(aiJobs.updatedAt))
        .limit(40);
      const options = { removeOnComplete: true, removeOnFail: true };
      await queue.addBulk([
        ...queued.map(({ id }) => ({
          name: 'mail-ai',
          data: { id },
          opts: { ...options, jobId: id },
        })),
        ...(tick % 8 === 1
          ? [
              {
                name: 'embed',
                data: {},
                opts: { ...options, jobId: 'embed-next' },
              },
            ]
          : []),
      ]);
    })()
      .catch(() => console.warn('AI scheduler will retry'))
      .finally(() => {
        if (!closing) timer = setTimeout(sync, 2000);
      });
  }
  sync();

  return async () => {
    closing = true;
    clearTimeout(timer);
    await active;
    await Promise.all([worker.close(), queue.close()]);
  };
}
