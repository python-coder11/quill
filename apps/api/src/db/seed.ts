import { connectDatabase, seedDemoMailbox } from '@quill/mail-store';
import { users } from '@quill/mail-store/schema';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

const email = z.email().safeParse(process.argv[2]?.trim().toLowerCase());
const url = process.env.DATABASE_URL;
if (!email.success || !url) {
  console.error('Set DATABASE_URL and pass an existing Quill account email.');
  process.exit(1);
}

const { db, close } = connectDatabase(url);
try {
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email.data));
  if (!user) {
    console.error('Create the Quill account before seeding demo mail.');
    process.exitCode = 1;
  } else {
    await seedDemoMailbox(db, user.id);
    console.info('Demo mailbox is ready.');
  }
} catch {
  console.error('Could not seed the demo mailbox.');
  process.exitCode = 1;
} finally {
  await close();
}
