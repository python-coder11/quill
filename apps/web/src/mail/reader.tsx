'use client';

import type { ReactNode } from 'react';
import type { ThreadDetail } from '@quill/shared';
import {
  ChevronDown,
  Download,
  Forward,
  Reply,
  ReplyAll,
  ChevronRight,
  FileText,
  ImageOff,
  Paperclip,
  Sparkles,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ThreadInsights } from './ai';

export const displaySender = (sender: string) =>
  sender.replace(/\s*<[^>]*>\s*$/, '').trim() || sender.replace(/[<>]/g, '');
const fullDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});
export const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('') || '?';
const colorIndex = (name: string) =>
  [...name].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 5;

export function Avatar({
  name,
  small = false,
}: {
  name: string;
  small?: boolean;
}) {
  return (
    <span
      className={`mail-avatar tint-${colorIndex(name)}${small ? ' avatar-small' : ''}`}
      aria-hidden="true"
    >
      {initials(name)}
    </span>
  );
}

function renderDocument(
  body: string,
  allowImages: boolean,
  dark: boolean,
  hasInline: boolean,
) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${[allowImages && 'https:', hasInline && 'data:'].filter(Boolean).join(' ') || "'none'"}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>
  :root{color-scheme:${dark ? 'dark' : 'light'}} body{margin:0;color:${dark ? '#e8d9c9' : '#3f352d'};font:15px/1.65 system-ui, sans-serif;overflow-wrap:anywhere}
  p{margin:0 0 12px} a{color:${dark ? '#ffab91' : '#943d2b'}} img{max-width:100%;height:auto} table{max-width:100%;border-collapse:collapse} blockquote{margin-left:0;padding-left:14px;border-left:2px solid #7779} pre{white-space:pre-wrap}
  </style></head><body>${body}</body></html>`;
}

type ComposeAction = (
  messageId: string,
  mode: 'reply' | 'reply-all' | 'forward',
) => void;

function fileData(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export function ThreadMessages({
  thread,
  actions,
  context,
  summary,
  citedMessage,
  onSuggest,
  imagesPending,
  onImages,
  dark,
  onCompose,
}: {
  thread: ThreadDetail;
  actions?: ReactNode;
  context?: ReactNode;
  summary?: string;
  citedMessage?: string;
  onSuggest: (messageId: string) => void;
  imagesPending: boolean;
  onImages: (sender: string, trusted: boolean) => void;
  dark: boolean;
  onCompose: ComposeAction;
}) {
  const last = thread.messages.at(-1)?.id;
  return (
    <div className="reader-scroll">
      <header className="conversation-title">
        <h1>{thread.subject || '(No subject)'}</h1>
        <p>
          <span className="conversation-count">
            {thread.messages.length}{' '}
            {thread.messages.length === 1 ? 'message' : 'messages'}
          </span>
          <span className="metadata-dot" />
          {thread.mailboxEmail}
        </p>
      </header>
      {actions}
      {context}
      <ThreadInsights
        threadId={thread.id}
        summary={summary}
        long={thread.messages.length >= 4}
      />
      <div className="message-stack">
        {thread.messages.map((message) => (
          <MessageCard
            key={message.id + (message.id === citedMessage ? '-cited' : '')}
            message={message}
            expanded={message.id === (citedMessage || last)}
            cited={message.id === citedMessage}
            onSuggest={onSuggest}
            imagesPending={imagesPending}
            onImages={onImages}
            dark={dark}
            onCompose={onCompose}
          />
        ))}
      </div>
    </div>
  );
}

function MessageCard({
  message,
  expanded,
  cited,
  onSuggest,
  imagesPending,
  onImages,
  dark,
  onCompose,
}: {
  message: ThreadDetail['messages'][number];
  expanded: boolean;
  cited: boolean;
  onSuggest: (messageId: string) => void;
  imagesPending: boolean;
  onImages: (sender: string, trusted: boolean) => void;
  dark: boolean;
  onCompose: ComposeAction;
}) {
  const [open, setOpen] = useState(expanded);
  const target = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!cited) return;
    target.current?.focus({ preventScroll: true });
    target.current?.scrollIntoView({ block: 'nearest' });
  }, [cited]);
  const [plain, setPlain] = useState(false);
  const sender = displaySender(message.sender);
  const senderAddress = message.senderAddress;
  const hasHtml = Boolean(message.html);
  const [inline, setInline] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!open || plain || !message.html?.includes('src="cid:')) return;
    const controller = new AbortController();
    const parts = message.attachments
      .filter(
        (part) =>
          part.contentId && part.size !== null && part.size <= 3 * 1024 * 1024,
      )
      .slice(0, 6);
    void Promise.all(
      parts.map(async (part) => {
        try {
          const response = await fetch(
            `/api/mail/attachments/${part.id}?inline=true`,
            { signal: controller.signal, cache: 'no-store' },
          );
          if (!response.ok) return undefined;
          const blob = await response.blob();
          if (!/^image\/(png|jpeg|gif|webp)$/.test(blob.type)) return undefined;
          return [
            part.contentId?.replace(/[<>]/g, '').toLowerCase() ?? '',
            await fileData(blob),
          ] as const;
        } catch {
          return undefined;
        }
      }),
    ).then((results) => {
      if (!controller.signal.aborted)
        setInline(
          Object.fromEntries(results.filter((item) => item !== undefined)),
        );
    });
    return () => controller.abort();
  }, [message.attachments, message.html, open, plain]);
  const formatted =
    message.html?.replace(/src="cid:([\w.+@-]+)"/gi, (_, id: string) => {
      const image = inline[id.toLowerCase()];
      return image ? `src="${image}"` : '';
    }) ?? '';

  return (
    <article
      ref={target}
      tabIndex={cited ? -1 : undefined}
      data-cited={cited || undefined}
      className={open ? 'message-card expanded' : 'message-card'}
    >
      <button
        type="button"
        aria-expanded={open}
        className="message-header"
        onClick={() => setOpen(!open)}
      >
        <Avatar name={sender} />
        <span className="message-from">
          <strong>{sender}</strong>
          <span>
            {open
              ? message.recipients.length
                ? `To ${message.recipients.join(', ')}`
                : message.senderAddress
              : message.text.trim().replace(/\s+/g, ' ') || '(No preview)'}
          </span>
        </span>
        <time dateTime={message.receivedAt}>
          {fullDate.format(new Date(message.receivedAt))}
        </time>
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
      </button>
      {open && (
        <div className="message-content">
          {message.canLoadImages && senderAddress && (
            <div className="image-controls">
              <ImageOff size={15} />
              <span>
                {message.imagesTrusted
                  ? 'Remote images enabled for this sender'
                  : 'Remote images are blocked'}
              </span>
              <button
                type="button"
                disabled={imagesPending}
                onClick={() => onImages(senderAddress, !message.imagesTrusted)}
              >
                {message.imagesTrusted
                  ? 'Block images'
                  : 'Always load from this sender'}
              </button>
            </div>
          )}
          {hasHtml && !plain ? (
            <iframe
              className="email-frame"
              title={`Email from ${sender}`}
              sandbox="allow-popups allow-popups-to-escape-sandbox"
              referrerPolicy="no-referrer"
              srcDoc={renderDocument(
                formatted,
                message.imagesTrusted,
                dark,
                Object.keys(inline).length > 0,
              )}
              style={{
                height: Math.min(
                  530,
                  Math.max(212, Math.ceil(message.text.length / 68) * 26 + 97),
                ),
              }}
            />
          ) : (
            <div className="plain-email">
              {message.text || 'This message has no text body.'}
            </div>
          )}
          {hasHtml && (
            <button
              className="plain-toggle"
              type="button"
              onClick={() => setPlain(!plain)}
            >
              {plain ? 'Show formatted message' : 'View plain text'}
            </button>
          )}
          {message.attachments.length > 0 && (
            <section className="attachment-section" aria-label="Attachments">
              <p>
                <Paperclip size={14} /> {message.attachments.length}{' '}
                {message.attachments.length === 1
                  ? 'attachment'
                  : 'attachments'}
              </p>
              <ul>
                {message.attachments.map((part) => (
                  <li key={part.id}>
                    <a
                      className="attachment-download"
                      href={`/api/mail/attachments/${part.id}`}
                      aria-label={`Download ${part.filename ?? 'attachment'}`}
                    >
                      <span className="attachment-icon">
                        <FileText size={18} />
                      </span>
                      <span>
                        <strong>{part.filename || 'Attachment'}</strong>
                        <small>
                          {part.size === null
                            ? part.mediaType
                            : `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(part.size / 1024)} KB`}
                        </small>
                      </span>
                      <Download size={15} />
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="reader-actions">
            <button
              className="secondary-button"
              type="button"
              onClick={() => onSuggest(message.id)}
            >
              <Sparkles size={15} /> Smart reply
            </button>
            <button
              className="secondary-button"
              type="button"
              onClick={() => onCompose(message.id, 'reply')}
            >
              <Reply size={16} /> Reply
            </button>
            <button
              className="secondary-button"
              type="button"
              onClick={() => onCompose(message.id, 'reply-all')}
            >
              <ReplyAll size={16} /> Reply all
            </button>
            <button
              className="secondary-button"
              type="button"
              onClick={() => onCompose(message.id, 'forward')}
            >
              <Forward size={16} /> Forward
            </button>
          </div>
        </div>
      )}
    </article>
  );
}
