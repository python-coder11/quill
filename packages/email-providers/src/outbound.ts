import nodemailer from 'nodemailer';
import type { MailboxConnection } from '@quill/shared';
import { resolveEndpoint } from './endpoints.ts';

export interface OutgoingMessage {
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  html: string;
  messageId: string;
  inReplyTo?: string;
  references?: string[];
  attachments: {
    filename: string;
    mediaType: string;
    content: Buffer;
    contentId?: string;
  }[];
}

export async function makeMime(message: OutgoingMessage, includeBcc = false) {
  const renderer = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
  });
  // Bcc is restricted to SMTP envelope recipients. The stream transport
  // retains the header when it is passed to the MIME compiler.
  const { attachments, bcc, ...headers } = message;
  const result = await renderer.sendMail({
    ...headers,
    bcc: includeBcc ? bcc : undefined,
    disableFileAccess: true,
    disableUrlAccess: true,
    attachments: attachments.map(
      ({ filename, mediaType, content, contentId }) => ({
        filename,
        contentType: mediaType,
        content,
        cid: contentId,
      }),
    ),
  });
  const raw: unknown = result.message;
  if (!Buffer.isBuffer(raw)) throw new Error('Could not encode the message');
  return raw;
}

export async function smtpTransport(
  connection: MailboxConnection,
  allowLocal: boolean,
) {
  const smtp = await resolveEndpoint(connection.smtp, 'smtp', allowLocal);
  const options = {
    host: smtp.address,
    port: smtp.port,
    secure: smtp.security === 'tls',
    requireTLS: smtp.security === 'starttls',
    forceAuth: true,
    ignoreTLS: smtp.security === 'none',
    tls: { servername: smtp.servername, rejectUnauthorized: true },
    auth: {
      user: connection.smtpUsername ?? connection.username,
      pass: connection.smtpPassword ?? connection.password,
    },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 15_000,
    logger: false,
    debug: false as const,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
  return nodemailer.createTransport(options);
}
