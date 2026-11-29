import { randomUUID } from 'node:crypto';
import type { NativeProvider } from '@quill/email-providers';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { connectDatabase } from './client.ts';
import {
  folderMessages,
  folders,
  mailboxAccounts,
  messages,
  users,
} from './schema.ts';
import { synchronizeNativeMailbox } from './sync.ts';

it.skipIf(process.env.QUILL_TEST_NATIVE !== '1')(
  'reconciles native flags, moves, and deletions without downloading the same MIME twice',
  async () => {
    const { db, close } = connectDatabase(process.env.DATABASE_URL!);
    const owner = randomUUID();
    try {
      await db
        .insert(users)
        .values({
          id: owner,
          email: owner + '@quill.test',
          passwordHash: 'test-only',
        });
      const [mailbox] = await db
        .insert(mailboxAccounts)
        .values({
          id: randomUUID(),
          userId: owner,
          email: 'owner@example.test',
          provider: 'gmail',
        })
        .returning();
      const mime = vi.fn(async () =>
        Buffer.from(
          'From: sender@example.test\r\nTo: owner@example.test\r\nMessage-ID: <native-test@example.test>\r\nSubject: Native fixture\r\n\r\nHello from the fixture.',
        ),
      );
      const provider: NativeProvider = {
        identity: async () => mailbox!.email,
        catalog: async () => ({
          wholeMailbox: true,
          collections: ['gmail'],
          folders: [
            { key: 'INBOX', name: 'Inbox', role: 'inbox' },
            { key: 'archive', name: 'Archive', role: 'archive' },
          ],
        }),
        changes: async (_collection, cursor) => ({
          more: false,
          cursor: {
            token: !cursor.token ? '1' : cursor.token === '1' ? '2' : '3',
          },
          changes: [
            {
              id: 'native-remote',
              receivedAt: new Date(),
              flags: cursor.token ? ['\\Seen'] : [],
              destinations: !cursor.token
                ? ['INBOX']
                : cursor.token === '1'
                  ? ['archive']
                  : [],
              removed: cursor.token === '2',
            },
          ],
        }),
        mime,
        archive: async () => undefined,
        send: async () => ({ raw: Buffer.alloc(0), partial: false }),
        copySent: async () => undefined,
      };
      async function placements() {
        return db
          .select({
            id: folderMessages.messageId,
            seen: folderMessages.seen,
            role: folders.role,
          })
          .from(folderMessages)
          .innerJoin(folders, eq(folderMessages.folderId, folders.id))
          .where(eq(folderMessages.mailboxId, mailbox!.id));
      }
      await synchronizeNativeMailbox(db, mailbox!.id, mailbox!.email, provider);
      const [first] = await placements();
      expect(first).toMatchObject({ seen: false, role: 'inbox' });
      await synchronizeNativeMailbox(db, mailbox!.id, mailbox!.email, provider);
      expect(await placements()).toEqual([
        { id: first!.id, seen: true, role: 'archive' },
      ]);
      expect(mime).toHaveBeenCalledTimes(1);
      await synchronizeNativeMailbox(db, mailbox!.id, mailbox!.email, provider);
      expect(await placements()).toEqual([]);
      const [retained] = await db
        .select()
        .from(messages)
        .where(eq(messages.id, first!.id));
      expect(retained?.orphanedAt).toBeInstanceOf(Date);
    } finally {
      await db.delete(users).where(eq(users.id, owner));
      await close();
    }
  },
);
