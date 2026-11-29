import { createHash } from 'node:crypto';
import { simpleParser } from 'mailparser';
import type { AddressObject } from 'mailparser';
import { sanitizeEmailHtml } from './html.ts';
import type { OutgoingMessage } from './outbound.ts';

export interface ProviderFolder {
  key: string;
  name: string;
  role: string | null;
}

export interface RemoteMessageState {
  uid: number;
  flags: string[];
  size: number;
}

export interface MessageSource {
  uid: number;
  source: Buffer | null;
  receivedAt: Date;
  fallback?: {
    sender: string;
    subject: string;
    messageId?: string;
    recipients: string[];
  };
}

export interface MailboxReader {
  listFolders(): Promise<ProviderFolder[]>;
  openFolder(
    key: string,
  ): Promise<{ uidValidity: bigint; highestModSeq: bigint | null }>;
  listUids(): Promise<number[]>;
  fetchState(uids: number[]): Promise<RemoteMessageState[]>;
  fetchSources(batch: RemoteMessageState[]): Promise<MessageSource[]>;
  moveToArchive(key: string, validity: bigint, uids: number[]): Promise<void>;
  watchInbox(onChange: () => void): Promise<void>;
  close(): void;
}

export interface EmailProvider {
  verify(): Promise<void>;
  send(message: OutgoingMessage): Promise<{ raw: Buffer; partial: boolean }>;
  copySent(raw: Buffer, messageId: string): Promise<void>;
  openReader(): Promise<MailboxReader>;
}

export interface SyncedAttachment {
  partKey: string;
  filename: string | null;
  mediaType: string;
  size: number;
  contentId: string | null;
}

export interface SyncedMessage {
  contentKey: string;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  sender: string;
  senderAddress: string | null;
  replyTo?: string[];
  recipients: string[];
  subject: string;
  bodyText: string;
  unsubscribeUrl?: string | null;
  sanitizedHtml: string | null;
  receivedAt: Date;
  attachments: SyncedAttachment[];
}

function addresses(value?: AddressObject | AddressObject[]) {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list
    .flatMap((group) =>
      group.value.flatMap((address) => address.group ?? address),
    )
    .flatMap((address) =>
      address.address ? [address.address.toLowerCase()] : [],
    );
}

export function normalizeMessageId(value?: string | null) {
  return (
    value?.trim().replace(/^<|>$/g, '').toLowerCase().slice(0, 1024) || null
  );
}

export function messageContentKey(keyParts: {
  messageId: string | null;
  senderAddress: string | null;
  subject: string;
  bodyText: string;
  sanitizedHtml: string | null;
  canonicalDate: Date;
  stableSource: string;
  attachments: SyncedAttachment[];
}) {
  const {
    messageId,
    senderAddress,
    subject,
    bodyText,
    sanitizedHtml,
    canonicalDate,
    attachments,
    stableSource,
  } = keyParts;
  return createHash('sha256')
    .update(
      JSON.stringify([
        messageId,
        senderAddress,
        subject,
        bodyText,
        sanitizedHtml,
        messageId ? null : canonicalDate.toISOString(),
        messageId ? null : stableSource,
        attachments.map(({ filename, size, mediaType }) => [
          filename,
          size,
          mediaType,
        ]),
      ]),
    )
    .digest('hex');
}

export function unsubscribeLink(header: unknown) {
  const value =
    typeof header === 'string'
      ? header
      : header &&
          typeof header === 'object' &&
          'value' in header &&
          typeof header.value === 'string'
        ? header.value
        : '';
  const candidate = value.match(/<([^<>]+)>/g) ?? [value];
  for (const raw of candidate) {
    try {
      const url = new URL(raw.replace(/^<|>$/g, '').trim());
      if (
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        url.href.length <= 2048
      )
        return url.href;
    } catch {
      // Ignore malformed metadata.
    }
  }
  return null;
}

export async function parseMessage(
  input: MessageSource,
  stableSource: string,
): Promise<SyncedMessage> {
  const parsed = input.source
    ? await simpleParser(input.source, {
        skipHtmlToText: false,
        skipTextToHtml: true,
        skipImageLinks: true,
        maxHtmlLengthToParse: 1_000_000,
      }).catch(() => null)
    : null;
  const sender = (
    parsed?.from?.text ||
    input.fallback?.sender ||
    'Unknown sender'
  ).slice(0, 1024);
  const senderAddress =
    addresses(parsed?.from)[0] ??
    input.fallback?.sender.match(/[\w.+-]+@[\w.-]+/)?.[0]?.toLowerCase() ??
    null;
  const subject = (parsed?.subject || input.fallback?.subject || '').slice(
    0,
    1024,
  );
  const messageId = normalizeMessageId(
    parsed?.messageId ?? input.fallback?.messageId,
  );
  const references = Array.isArray(parsed?.references)
    ? parsed.references
    : (parsed?.references?.split(/\s+/) ?? []);
  const bodyText = (
    parsed?.text ??
    (parsed
      ? ''
      : input.source
        ? 'Quill could not decode this message.'
        : 'This message was too large to download.')
  )
    .replaceAll('\u0000', '')
    .slice(0, 1_000_000);
  const rawHtml = parsed?.html;
  const sanitizedHtml =
    typeof rawHtml === 'string' && rawHtml.length <= 1_000_000
      ? sanitizeEmailHtml(rawHtml, true)
      : null;
  const attachments = (parsed?.attachments ?? []).map((attachment, index) => ({
    partKey: String(index),
    filename:
      attachment.filename?.replaceAll('\u0000', '').slice(0, 1024) ?? null,
    mediaType: attachment.contentType.slice(0, 255),
    size: attachment.size,
    contentId: attachment.cid?.slice(0, 1024) ?? null,
  }));
  return {
    contentKey: messageContentKey({
      messageId,
      senderAddress,
      subject,
      bodyText,
      sanitizedHtml,
      canonicalDate: parsed?.date ?? input.receivedAt,
      stableSource: input.source
        ? createHash('sha256').update(input.source).digest('hex')
        : stableSource,
      attachments,
    }),
    messageId,
    inReplyTo: normalizeMessageId(parsed?.inReplyTo),
    references: references
      .map(normalizeMessageId)
      .filter((id): id is string => Boolean(id))
      .slice(-100),
    sender: sender.replaceAll('\u0000', ''),
    senderAddress:
      senderAddress?.replaceAll('\u0000', '').slice(0, 320) ?? null,
    replyTo: addresses(parsed?.replyTo).slice(0, 50),
    recipients: parsed
      ? [...new Set([...addresses(parsed.to), ...addresses(parsed.cc)])].slice(
          0,
          300,
        )
      : (input.fallback?.recipients ?? []),
    subject: subject.replaceAll('\u0000', ''),
    bodyText,
    unsubscribeUrl: unsubscribeLink(
      parsed?.headerLines
        .find(({ key }) => key === 'list-unsubscribe')
        ?.line.replace(/^[^:]+:\s*/, ''),
    ),
    sanitizedHtml: sanitizedHtml?.replaceAll('\u0000', '') ?? null,
    receivedAt: input.receivedAt,
    attachments,
  };
}

export async function attachmentContents(source: Buffer) {
  const parsed = await simpleParser(source, {
    skipHtmlToText: true,
    skipTextToHtml: true,
    skipImageLinks: true,
  });
  return parsed.attachments.map(({ content }) => content);
}

export async function extractAttachment(source: Buffer, partKey: string) {
  if (!/^\d{1,5}$/.test(partKey)) return undefined;
  return (await attachmentContents(source))[Number(partKey)];
}

export function safeImageType(content: Buffer) {
  if (
    content
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return 'image/png';
  if (content.subarray(0, 3).equals(Buffer.from([255, 216, 255])))
    return 'image/jpeg';
  if (/^GIF8[79]a$/.test(content.subarray(0, 6).toString('ascii')))
    return 'image/gif';
  if (
    content.toString('ascii', 0, 4) === 'RIFF' &&
    content.toString('ascii', 8, 12) === 'WEBP'
  )
    return 'image/webp';
  return undefined;
}
