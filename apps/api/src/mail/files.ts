import { connectedProvider } from '@quill/mail-store/providers';
import {
  attachmentContents,
  parseMessage,
  safeImageType,
} from '@quill/email-providers';
import { maxAttachmentBytes, maxDraftBytes } from '@quill/shared';
import type { Database } from '@quill/mail-store';
import {
  attachments,
  folderMessages,
  folders,
  mailboxAccounts,
  messages,
} from '@quill/mail-store/schema';
import { and, eq } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import { MailProblem } from './problem.js';

function demoPdf() {
  const content =
    'BT /F 14 Tf 55 760 Td (Quill demo attachment) Tj 0 -26 Td (This sample contains no real account data.) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = ['0000000000 65535 f \n'];
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(body.length).padStart(10, '0')} 00000 n \n`);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  return Buffer.from(
    body +
      `xref\n0 ${offsets.length}\n${offsets.join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`,
  );
}

type PartQuery = { id: string; by: 'attachment' | 'message' };

async function getParts(db: Database, userId: string, query: PartQuery) {
  return db
    .select({
      file: attachments,
      mailbox: mailboxAccounts,
      contentKey: messages.contentKey,
      messageId: messages.messageId,
      nativeId: messages.nativeId,
    })
    .from(attachments)
    .innerJoin(messages, eq(messages.id, attachments.messageId))
    .innerJoin(mailboxAccounts, eq(mailboxAccounts.id, messages.mailboxId))
    .where(
      and(
        eq(
          query.by === 'attachment' ? attachments.id : attachments.messageId,
          query.id,
        ),
        eq(mailboxAccounts.userId, userId),
      ),
    )
    .orderBy(attachments.partKey)
    .limit(query.by === 'attachment' ? 1 : 13);
}

type Part = Awaited<ReturnType<typeof getParts>>[number];

async function loadIncoming(
  db: Database,
  parts: Part[],
  key: Buffer,
  allowLocal: boolean,
) {
  const row = parts[0];
  if (!row) return [];
  const placements = await db
    .select({ folder: folders, remoteKey: folderMessages.remoteKey })
    .from(folderMessages)
    .innerJoin(folders, eq(folders.id, folderMessages.folderId))
    .where(eq(folderMessages.messageId, row.file.messageId));
  if (!placements.length) return [];
  let buffers: Buffer[] = [];
  if (
    row.mailbox.encryptedCredentials &&
    parts.some(({ file }) => !file.content)
  ) {
    const provider = await connectedProvider(
      db,
      row.mailbox,
      key,
      allowLocal,
    ).catch(() => {
      throw new MailProblem(503, 'The attachment is temporarily unavailable.');
    });
    if ('changes' in provider) {
      if (row.nativeId) {
        const mime = await provider.mime(row.nativeId).catch(() => null);
        if (mime) buffers = await attachmentContents(mime);
      }
    } else {
      const reader = await provider.openReader().catch(() => {
        throw new MailProblem(
          503,
          'The attachment is temporarily unavailable.',
        );
      });
      try {
        for (const { folder, remoteKey } of placements) {
          try {
            const uid = Number(remoteKey);
            if (
              !Number.isSafeInteger(uid) ||
              uid <= 0 ||
              folder.uidValidity === null
            )
              continue;
            if (
              (await reader.openFolder(folder.remoteKey)).uidValidity !==
              folder.uidValidity
            )
              continue;
            const [state] = await reader.fetchState([uid]);
            if (!state) continue;
            const [source] = await reader.fetchSources([state]);
            if (!source?.source) continue;
            const parsed = await parseMessage(
              source,
              `${folder.remoteKey}:${folder.uidValidity}:${uid}`,
            );
            if (
              parsed.contentKey !== row.contentKey ||
              parsed.messageId !== row.messageId
            )
              continue;
            buffers = await attachmentContents(source.source);
            break;
          } catch {
            // The message may have moved while the folder was being selected.
          }
        }
      } finally {
        reader.close();
      }
    }
  }
  return parts.flatMap(({ file }) => {
    const content =
      file.content ??
      (row.mailbox.provider === 'demo'
        ? demoPdf()
        : buffers[Number(file.partKey)]);
    return content?.length
      ? [
          {
            filename: (file.filename ?? 'attachment')
              .replace(/[/\\\r\n]/g, '_')
              .slice(0, 240),
            mediaType: /^[\w.+-]+\/[\w.+-]+$/.test(file.mediaType)
              ? file.mediaType
              : 'application/octet-stream',
            content,
            size: content.length,
          },
        ]
      : [];
  });
}

export async function incomingFile(
  db: Database,
  userId: string,
  id: string,
  key: Buffer,
  allowLocal: boolean,
) {
  const parts = await getParts(db, userId, { by: 'attachment', id });
  const [file] = await loadIncoming(db, parts, key, allowLocal);
  if (!file)
    throw new MailProblem(
      404,
      'Attachment unavailable. Refresh the mailbox and try again.',
    );
  return file;
}

export async function forwardFiles(
  db: Database,
  userId: string,
  id: string,
  key: Buffer,
  allowLocal: boolean,
) {
  const parts = await getParts(db, userId, { by: 'message', id });
  const withinLimit = parts
    .filter(({ file }) => file.size !== null && file.size <= maxAttachmentBytes)
    .slice(0, 12);
  const contents = await loadIncoming(db, withinLimit, key, allowLocal).catch(
    () => [],
  );
  let used = 0;
  const files = contents.filter((file) => {
    if (file.size > maxAttachmentBytes || used + file.size > maxDraftBytes)
      return false;
    used += file.size;
    return true;
  });
  return { files, missing: parts.length > files.length };
}

export function sendFile(
  reply: FastifyReply,
  filename: string,
  content: Buffer,
  inline: boolean,
) {
  const mediaType = inline ? safeImageType(content) : undefined;
  if (inline && !mediaType)
    throw new MailProblem(415, 'This file cannot be displayed inline.');
  // Encode a UTF-8 filename without allowing control characters into headers.
  const encoded = encodeURIComponent(filename.toWellFormed()).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16)}`,
  );
  return reply
    .header('Cache-Control', 'no-store')
    .header('X-Content-Type-Options', 'nosniff')
    .header(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encoded}`,
    )
    .type(mediaType ?? 'application/octet-stream')
    .send(content);
}
