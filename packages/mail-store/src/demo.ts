import { randomUUID } from 'node:crypto';
import { sanitizeEmailHtml } from '@quill/email-providers';
import { and, eq } from 'drizzle-orm';
import type { Database } from './client.ts';
import {
  attachments,
  folderMessages,
  folders,
  mailboxAccounts,
  messages,
  threads,
} from './schema.ts';
import { normalizeSubject } from './threading.ts';

export const demoAddress = 'you@demo.quill.test';

const folderList = [
  { key: 'INBOX', name: 'Inbox', role: 'inbox' },
  { key: 'Sent', name: 'Sent', role: 'sent' },
  { key: 'Archive', name: 'Archive', role: 'archive' },
  { key: 'Projects', name: 'Projects', role: null },
  { key: 'Newsletters', name: 'Newsletters', role: null },
  { key: 'Receipts', name: 'Receipts', role: null },
  { key: 'Junk', name: 'Junk', role: 'junk' },
];

type DemoSender = [name: string, email: string];
type Letter = {
  sender: DemoSender;
  text: string;
  html?: string;
  file?: string;
  sent?: boolean;
};
type Conversation = {
  subject: string;
  folders: string[];
  unread?: boolean;
  letters: Letter[];
};

const maya: DemoSender = ['Maya Chen', 'maya@example.test'];
const lena: DemoSender = ['Lena Ortiz', 'lena@example.test'];
const dana: DemoSender = ['Dana Brooks', 'dana@example.test'];
const eli: DemoSender = ['Eli Park', 'eli@example.test'];
const you: DemoSender = ['You', demoAddress];

function featured(): Conversation[] {
  return [
    {
      subject: 'Keys, inspection, and move-in day',
      folders: ['INBOX', 'Projects'],
      unread: true,
      letters: [
        {
          sender: maya,
          text: 'Hi! The apartment is ready for the final walkthrough. Does Tuesday at 4 work for you? I can bring the keys and the inspection checklist.',
        },
        {
          sender: you,
          sent: true,
          text: 'Tuesday at 4 works. I’ll send the signed inventory before the walkthrough. Could you remind me where to park?',
        },
        {
          sender: maya,
          text: 'Tuesday at 4 works for the walkthrough. You can meet me by the side entrance on Alder Street. I’ve attached the checklist so you can take a look before then. Thanks, Maya',
          html: '<p>Hi there,</p><p>Tuesday at <strong>4 PM</strong> works for the walkthrough. You can meet me by the side entrance on Alder Street.</p><p>I’ve attached the checklist so you can take a look before then. Could you let me know if you’ll need a loading space for the movers?</p><p>Thanks,<br>Maya</p>',
          file: 'Move-in checklist.pdf',
        },
      ],
    },
    {
      subject: 'The product photos are ready',
      folders: ['INBOX', 'Projects'],
      unread: true,
      letters: [
        {
          sender: eli,
          text: 'The selects are ready. Can you look at the three horizontal crops before I send the final files to Nina?',
          file: 'Photo selects.pdf',
        },
      ],
    },
    {
      subject: 'Dinner on Sunday?',
      folders: ['INBOX'],
      unread: true,
      letters: [
        {
          sender: dana,
          text: 'A few of us are meeting at 6 on Sunday. I can grab a table outside if the weather holds. Are you in?',
        },
      ],
    },
    {
      subject: 'November reading list',
      folders: ['INBOX', 'Newsletters'],
      letters: [
        {
          sender: ['The Long Read', 'notes@longread.example.test'],
          text: 'This week: a short essay on memory, a long interview about libraries, and a winter reading list you can finish in one sitting.',
        },
      ],
    },
    {
      subject: 'Deposit and lease questions',
      folders: ['INBOX', 'Projects'],
      letters: [
        {
          sender: lena,
          text: 'The security deposit is $850 and due by December 4. I’ll send the countersigned lease by Monday.',
        },
        {
          sender: you,
          sent: true,
          text: 'Thanks, Lena. I’ll arrange the deposit by Friday. Will I receive a separate confirmation once it clears?',
        },
      ],
    },
    {
      subject: 'Your order from Morrow Supply',
      folders: ['INBOX', 'Receipts'],
      letters: [
        {
          sender: ['Morrow Supply', 'orders@morrow.example.test'],
          text: 'Your order for two stackable bins is confirmed. The estimated delivery window is December 1–3. Total: $42.80.',
          file: 'Morrow Supply receipt.pdf',
        },
      ],
    },
    {
      subject: 'Final comments on the launch brief',
      folders: ['INBOX', 'Projects'],
      unread: true,
      letters: [
        {
          sender: eli,
          text: 'I’ve left two comments on the rollout language. Can we agree on the final version before Thursday?',
        },
        {
          sender: dana,
          text: 'The timeline looks good to me. I’ll send the updated social graphics tomorrow morning.',
        },
      ],
    },
    {
      subject: 'Your mailbox will be suspended',
      folders: ['Junk'],
      unread: true,
      letters: [
        {
          sender: ['Mailbox Security', 'account-alert@unexpected.example.test'],
          text: 'Urgent: verify your identity immediately to avoid suspension. This is a fictional phishing example.',
          html: '<p>Urgent: verify your identity immediately to avoid suspension.</p><p><a href="https://example.invalid/quill-demo">Verify account</a></p><p>This is a fictional phishing example.</p><img src="https://example.invalid/pixel" height="1" width="1">',
        },
      ],
    },
  ];
}

function demoConversations() {
  const receipts = [
    ['Morrow Supply', 'boxes and shipping supplies'],
    ['Juniper Coffee', 'coffee subscription'],
    ['Fieldwork Books', 'paperbacks and magazines'],
    ['Metro Cycle', 'bike maintenance'],
    ['Pollen Market', 'produce and flowers'],
    ['Bluehour Studio', 'studio time'],
  ];
  const newsletters = [
    ['The Monday Edit', 'Design systems in the wild'],
    ['Side Street', 'What to do this weekend'],
    ['Field Notes', 'A guide to the winter sky'],
    ['Signals', 'The tools we kept'],
    ['Long Read', 'Notes from a small library'],
    ['The Pantry', 'Five things to cook tonight'],
  ];
  const projectSubjects = [
    ['Apartment move', 'Mover arrival window'],
    ['Studio launch', 'Website copy review'],
    ['Apartment move', 'Utilities and meter readings'],
    ['Studio launch', 'Press list updates'],
    ['Apartment move', 'Confirm elevator booking'],
    ['Studio launch', 'Proofs for approval'],
    ['Apartment move', 'Furniture delivery schedule'],
    ['Studio launch', 'Weekly rollout notes'],
  ];
  return [
    ...featured(),
    ...Array.from({ length: 216 }, (_, index): Conversation => {
      const category = index % 4;
      const edition = Math.floor(index / 4) + 1;
      const inbox = index < 37 ? ['INBOX'] : ['Archive'];
      if (category === 0) {
        const [name, item] = receipts[edition % receipts.length] ?? [];
        return {
          subject: `Receipt from ${name} · #${2815 + index}`,
          folders: [...inbox, 'Receipts'],
          letters: [
            {
              sender: [name ?? '', 'receipt@billing.example.test'],
              text: `Thanks for your order of ${item}. We’ve attached the payment record for your files. Order total: $${(18.25 + index * 0.7).toFixed(2)}.`,
              file: `Receipt ${2815 + index}.pdf`,
            },
          ],
        };
      }
      if (category === 1) {
        const [name, headline] =
          newsletters[edition % newsletters.length] ?? [];
        return {
          subject: `${headline} · Issue ${edition}`,
          folders: [...inbox, 'Newsletters'],
          unread: index < 20,
          letters: [
            {
              sender: [name ?? '', 'editor@newsletter.example.test'],
              text: `In this edition of ${name}: ${headline?.toLowerCase()}. Plus three reader recommendations and a small question to take into the week.`,
            },
          ],
        };
      }
      if (category === 2) {
        const [project, subject] =
          projectSubjects[edition % projectSubjects.length] ?? [];
        return {
          subject: `${project} / ${subject} · ${edition}`,
          folders: [...inbox, 'Projects'],
          unread: index < 20,
          letters: [
            {
              sender: edition % 2 ? maya : eli,
              text: `Here’s the latest on ${subject?.toLowerCase()}. I’ll send the final details once I hear back. Can you confirm the date in the meantime?`,
            },
            {
              sender: you,
              sent: true,
              text: 'That works for me. I’ll set aside some time to review the final details.',
            },
          ],
        };
      }
      const subject = [
        'A seat at the table',
        'Photos from the weekend',
        'A quick day trip',
        'Recipe for tonight',
      ][edition % 4];
      return {
        subject: `${subject} · ${edition}`,
        folders: inbox,
        unread: index < 12,
        letters: [
          {
            sender: edition % 2 ? dana : lena,
            text: 'I thought of you when this came up. Let me know if you want me to send a few more details.',
          },
        ],
      };
    }),
  ];
}

export async function seedDemoMailbox(db: Database, userId: string) {
  return db.transaction(async (tx) => {
    const [mailbox] = await tx
      .insert(mailboxAccounts)
      .values({
        userId,
        email: demoAddress,
        provider: 'demo',
        syncStatus: 'ready',
        lastSyncedAt: new Date(),
      })
      .onConflictDoNothing()
      .returning();
    if (!mailbox) {
      const [existing] = await tx
        .select()
        .from(mailboxAccounts)
        .where(
          and(
            eq(mailboxAccounts.userId, userId),
            eq(mailboxAccounts.provider, 'demo'),
            eq(mailboxAccounts.email, demoAddress),
          ),
        )
        .limit(1);
      if (!existing) throw new Error('Demo mailbox is unavailable');
      return existing;
    }

    const localFolders = await tx
      .insert(folders)
      .values(
        folderList.map(({ key, ...folder }) => ({
          mailboxId: mailbox.id,
          remoteKey: key,
          ...folder,
        })),
      )
      .returning();
    const foldersByKey = new Map(
      localFolders.map(({ id, remoteKey }) => [remoteKey, id]),
    );
    const threadRows: (typeof threads.$inferInsert)[] = [];
    const messageRows: (typeof messages.$inferInsert)[] = [];
    const memberships: (typeof folderMessages.$inferInsert)[] = [];
    const parts: (typeof attachments.$inferInsert)[] = [];
    const referenceDate = Date.UTC(2026, 10, 27, 19);

    for (const [index, item] of demoConversations().entries()) {
      const threadId = randomUUID();
      const latest =
        referenceDate - (index < 12 ? index * 53 : index * 96) * 60_000;
      threadRows.push({
        id: threadId,
        mailboxId: mailbox.id,
        subject: item.subject,
        normalizedSubject: normalizeSubject(item.subject),
        latestMessageAt: new Date(latest),
      });

      for (const [position, letter] of item.letters.entries()) {
        const id = randomUUID();
        const messageId = `demo-${index}-${position}@demo.quill.test`;
        const previous = position
          ? `demo-${index}-${position - 1}@demo.quill.test`
          : null;
        messageRows.push({
          id,
          mailboxId: mailbox.id,
          threadId,
          messageId,
          contentKey: messageId,
          inReplyTo: previous,
          references: previous ? [previous] : [],
          sender: `${letter.sender[0]} <${letter.sender[1]}>`,
          senderAddress: letter.sender[1],
          recipients: [letter.sent ? maya[1] : demoAddress],
          subject: position ? `Re: ${item.subject}` : item.subject,
          bodyText: letter.text,
          sanitizedHtml: letter.html
            ? sanitizeEmailHtml(letter.html, true)
            : null,
          receivedAt: new Date(
            latest - (item.letters.length - 1 - position) * 18 * 60_000,
          ),
        });
        for (const key of letter.sent
          ? [...item.folders, 'Sent']
          : item.folders) {
          const folderId = foldersByKey.get(key);
          if (folderId)
            memberships.push({
              mailboxId: mailbox.id,
              folderId,
              messageId: id,
              remoteKey: String(index * 4 + position + 1),
              seen: !item.unread || position < item.letters.length - 1,
            });
        }
        if (letter.file)
          parts.push({
            messageId: id,
            partKey: '0',
            filename: letter.file,
            mediaType: 'application/pdf',
            size: 37_920 + index * 15,
          });
      }
    }

    await tx.insert(threads).values(threadRows);
    await tx.insert(messages).values(messageRows);
    await tx.insert(folderMessages).values(memberships);
    await tx.insert(attachments).values(parts);
    return mailbox;
  });
}
