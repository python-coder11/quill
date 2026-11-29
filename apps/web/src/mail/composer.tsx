'use client';

import {
  composePreferencesSchema,
  draftEditSchema,
  draftFileSchema,
  draftSchema,
  maxAttachmentBytes,
  okSchema,
  sendCheckSchema,
} from '@quill/shared';
import type {
  Draft,
  DraftEdit,
  DraftFile,
  GuardIssue,
  Mailbox,
} from '@quill/shared';
import Image from '@tiptap/extension-image';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  Bold,
  Clock3,
  ImagePlus,
  Italic,
  List,
  Paperclip,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { jsonRequest, mailRequest } from './api';

const recipientList = (value: string) => [
  ...new Set(
    value
      .split(/[,;]/)
      .map((entry) => entry.trim())
      .filter(Boolean),
  ),
];
const fieldText = (values: string[]) => values.join(', ');
const messageFor = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong. Try again.';

function encodeFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('The file could not be read.'));
    reader.onload = () => {
      const data =
        typeof reader.result === 'string'
          ? reader.result.split(',')[1]
          : undefined;
      if (data) resolve(data);
      else reject(new Error('The file is empty.'));
    };
    reader.readAsDataURL(file);
  });
}

export function Composer({
  initial,
  mailboxes,
  undoSeconds,
  close,
  changed,
  queued,
}: {
  initial: Draft;
  mailboxes: Mailbox[];
  undoSeconds: number;
  close: () => void;
  changed: () => void;
  queued: (draft: Draft) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const toInput = useRef<HTMLInputElement>(null);
  const initialFocus = useRef(false);
  const upload = useRef<HTMLInputElement>(null);
  const inlineUpload = useRef<HTMLInputElement>(null);
  const current = useRef(initial);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const [to, setTo] = useState(fieldText(initial.to));
  const [cc, setCc] = useState(fieldText(initial.cc));
  const [bcc, setBcc] = useState(fieldText(initial.bcc));
  const [showCopies, setShowCopies] = useState(Boolean(cc || bcc));
  const [subject, setSubject] = useState(initial.subject);
  const [mailbox, setMailbox] = useState(initial.mailboxId);
  const [files, setFiles] = useState(initial.files);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Saved');
  const [busy, setBusy] = useState(false);
  const [changedBody, setChangedBody] = useState(0);
  const [guard, setGuard] = useState<{
    revision: number;
    issues: GuardIssue[];
  }>();
  const [schedule, setSchedule] = useState(false);
  const [when, setWhen] = useState('');
  const formSnapshot = useRef({ mailbox, to, cc, bcc, subject });
  formSnapshot.current = { mailbox, to, cc, bcc, subject };

  const inlineImage = useMemo(
    () =>
      Image.extend({
        addNodeView() {
          return ({ node }) => {
            const dom = document.createElement('img');
            const raw =
              typeof node.attrs.src === 'string' ? node.attrs.src : '';
            const id = /^cid:([\da-f-]{36})@quill\.local$/i.exec(raw)?.[1];
            if (id)
              dom.src = `/api/mail/drafts/${initial.id}/files/${id}?inline=true`;
            dom.alt =
              typeof node.attrs.alt === 'string'
                ? node.attrs.alt
                : 'Inline attachment';
            return { dom };
          };
        },
      }),
    [initial.id],
  );

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [StarterKit, inlineImage],
    content: initial.html || '<p></p>',
    editorProps: {
      attributes: {
        'aria-label': 'Message body',
        role: 'textbox',
        'aria-multiline': 'true',
      },
    },
    onUpdate: () => setChangedBody((value) => value + 1),
  });

  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  useEffect(() => {
    if (!editor || initialFocus.current) return;
    initialFocus.current = true;
    if (initial.to.length) editor.commands.focus('start');
    else toInput.current?.focus();
  }, [editor, initial.to.length]);

  const latestSave = useRef<() => Promise<Draft>>(async () => current.current);
  latestSave.current = () => {
    const state = formSnapshot.current;
    const data = {
      mailboxId: state.mailbox,
      to: recipientList(state.to),
      cc: recipientList(state.cc),
      bcc: recipientList(state.bcc),
      subject: state.subject,
      text: editor?.getText() ?? current.current.text,
      html: editor?.getHTML() ?? current.current.html,
    };
    const task = chain.current
      .catch(() => undefined)
      .then(async () => {
        const prior = current.current;
        if (
          Object.keys(data).every(
            (key) =>
              JSON.stringify(prior[key as keyof typeof data]) ===
              JSON.stringify(data[key as keyof typeof data]),
          )
        )
          return prior;
        const result = draftEditSchema.safeParse({
          ...data,
          revision: prior.revision,
        });
        if (!result.success)
          throw new Error('Check the email addresses and message length.');
        setStatus('Saving…');
        const saved = await mailRequest(
          `/drafts/${prior.id}`,
          draftSchema,
          jsonRequest('PATCH', result.data satisfies DraftEdit),
        );
        current.current = saved;
        setStatus('Saved');
        changed();
        return saved;
      });
    chain.current = task;
    return task;
  };

  useEffect(() => {
    if (!editor || busy) return;
    const wait = setTimeout(() => {
      void latestSave.current().catch((error) => {
        setStatus('Unsaved');
        setError(messageFor(error));
      });
    }, 550);
    return () => clearTimeout(wait);
  }, [to, cc, bcc, subject, mailbox, changedBody, editor, busy]);

  async function finish(
    action: 'send' | 'close' | 'discard',
    reviewed = false,
  ) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'discard') {
        // Wait for any in-flight autosave before deleting the draft.
        await chain.current.catch(() => undefined);
        await mailRequest(`/drafts/${initial.id}`, okSchema, {
          method: 'DELETE',
        });
        changed();
        close();
        return;
      }
      const slot = schedule ? new Date(when) : null;
      if (action === 'send' && slot && !Number.isFinite(slot.getTime()))
        throw new Error('Choose a date and time to send.');
      if (
        action === 'send' &&
        ![to, cc, bcc].some((value) => recipientList(value).length)
      )
        throw new Error('Add a recipient before sending.');
      const saved = await latestSave.current();
      if (action === 'close') return close();
      const override = Boolean(reviewed && guard?.revision === saved.revision);
      if (!override) {
        const { issues } = await mailRequest(
          `/drafts/${saved.id}/send-check`,
          sendCheckSchema,
          jsonRequest('POST', {
            revision: saved.revision,
            hour: new Date().getHours(),
          }),
        );
        if (issues.length) {
          setGuard({ revision: saved.revision, issues });
          setBusy(false);
          return;
        }
      }
      const next = await mailRequest(
        `/drafts/${saved.id}/send`,
        draftSchema,
        jsonRequest('POST', {
          revision: saved.revision,
          scheduledFor: slot?.toISOString(),
          guardOverride: override,
        }),
      );
      queued(next);
    } catch (problem) {
      setError(messageFor(problem));
      setBusy(false);
    }
  }

  async function attach(file: File, inline: boolean) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (file.size > maxAttachmentBytes)
        throw new Error('Each attachment must be 3 MiB or smaller.');
      const item = await mailRequest(
        `/drafts/${initial.id}/files`,
        draftFileSchema,
        jsonRequest('POST', {
          filename: file.name,
          mediaType: file.type || 'application/octet-stream',
          content: await encodeFile(file),
          inline,
        }),
      );
      setFiles((list) => [...list, item]);
      if (inline)
        editor
          ?.chain()
          .focus()
          .setImage({ src: `cid:${item.id}@quill.local`, alt: item.filename })
          .run();
    } catch (problem) {
      setError(messageFor(problem));
    } finally {
      setBusy(false);
    }
  }

  async function removeFile(file: DraftFile) {
    setBusy(true);
    setError('');
    try {
      await mailRequest(`/drafts/${initial.id}/files/${file.id}`, okSchema, {
        method: 'DELETE',
      });
      setFiles((list) => list.filter(({ id }) => id !== file.id));
      if (file.inline && editor) {
        const ranges: { from: number; to: number }[] = [];
        editor.state.doc.descendants((node, position) => {
          if (
            node.type.name === 'image' &&
            node.attrs.src === `cid:${file.id}@quill.local`
          ) {
            ranges.push({ from: position, to: position + node.nodeSize });
          }
        });
        for (const range of ranges.reverse())
          editor.commands.deleteRange(range);
      }
    } catch (problem) {
      setError(messageFor(problem));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="mail-dialog composer-dialog"
      aria-labelledby="compose-title"
      onCancel={(event) => {
        event.preventDefault();
        void finish('close');
      }}
    >
      <header className="compose-heading">
        <span className="dialog-icon">
          <Send size={19} />
        </span>
        <h2 id="compose-title">{initial.threadId ? 'Reply' : 'New message'}</h2>
        <span role="status" className="compose-status">
          {status}
        </span>
        <button
          className="icon-button"
          type="button"
          aria-label="Save and close"
          disabled={busy}
          onClick={() => void finish('close')}
        >
          <X size={19} />
        </button>
      </header>
      <div className="compose-fields">
        <label>
          <span>From</span>
          <select
            value={mailbox}
            disabled={busy || Boolean(initial.sourceMessageId)}
            onChange={(event) => setMailbox(event.target.value)}
          >
            {mailboxes.map((item) => (
              <option value={item.id} key={item.id}>
                {item.provider === 'demo' ? 'Demo · ' : ''}
                {item.email}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>To</span>
          <input
            ref={toInput}
            aria-label="To"
            placeholder="name@example.com"
            value={to}
            onChange={(event) => setTo(event.target.value)}
            disabled={busy}
            autoComplete="off"
          />
          {!showCopies && (
            <button
              className="compose-copy"
              type="button"
              onClick={() => setShowCopies(true)}
            >
              Cc/Bcc
            </button>
          )}
        </label>
        {showCopies && (
          <>
            <label>
              <span>Cc</span>
              <input
                aria-label="Cc"
                value={cc}
                onChange={(event) => setCc(event.target.value)}
                disabled={busy}
              />
            </label>
            <label>
              <span>Bcc</span>
              <input
                aria-label="Bcc"
                value={bcc}
                onChange={(event) => setBcc(event.target.value)}
                disabled={busy}
              />
            </label>
          </>
        )}
        <label>
          <span>Subject</span>
          <input
            aria-label="Subject"
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            disabled={busy}
          />
        </label>
      </div>
      <div className="compose-format" aria-label="Text formatting">
        <button
          className="icon-button"
          type="button"
          aria-label="Bold"
          disabled={busy || !editor}
          onClick={() => editor?.chain().focus().toggleBold().run()}
        >
          <Bold size={16} />
        </button>
        <button
          className="icon-button"
          type="button"
          aria-label="Italic"
          disabled={busy || !editor}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
        >
          <Italic size={16} />
        </button>
        <button
          className="icon-button"
          type="button"
          aria-label="Bulleted list"
          disabled={busy || !editor}
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
        >
          <List size={17} />
        </button>
      </div>
      <EditorContent className="compose-editor" editor={editor} inert={busy} />
      {files.length > 0 && (
        <ul className="compose-files">
          {files.map((file) => (
            <li key={file.id}>
              <Paperclip size={14} />
              <a href={`/api/mail/drafts/${initial.id}/files/${file.id}`}>
                {file.filename}
              </a>
              {file.inline && <small>Inline</small>}
              <button
                className="icon-button"
                type="button"
                aria-label={`Remove ${file.filename}`}
                disabled={busy}
                onClick={() => void removeFile(file)}
              >
                <X size={15} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {schedule && (
        <label className="compose-time">
          Send on{' '}
          <input
            type="datetime-local"
            value={when}
            disabled={busy}
            onChange={(event) => setWhen(event.target.value)}
          />
        </label>
      )}
      {guard && (
        <section className="regret-guard" aria-label="Regret Guard">
          <div className="assistant-row">
            <strong>Regret Guard</strong>
            <button
              type="button"
              className="icon-button"
              aria-label="Dismiss review"
              onClick={() => setGuard(undefined)}
            >
              <X size={15} />
            </button>
          </div>
          <ul>
            {guard.issues.map((issue) => (
              <li key={issue.kind}>
                {issue.text}
                {issue.rewrite && (
                  <button
                    type="button"
                    className="assistant-minor"
                    onClick={() => {
                      const content = issue
                        .rewrite!.split(/\n/)
                        .map(
                          (line) =>
                            '<p>' +
                            line.replace(
                              /[&<>]/g,
                              (char) =>
                                ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[
                                  char
                                ]!,
                            ) +
                            '</p>',
                        )
                        .join('');
                      editor?.commands.setContent(content);
                      setGuard(undefined);
                    }}
                  >
                    Apply suggested wording
                  </button>
                )}
                {issue.kind === 'overnight' && (
                  <button
                    type="button"
                    className="assistant-minor"
                    onClick={() => {
                      const morning = new Date();
                      morning.setHours(9, 0, 0, 0);
                      if (+morning <= Date.now())
                        morning.setDate(morning.getDate() + 1);
                      setWhen(
                        new Date(
                          +morning - morning.getTimezoneOffset() * 60_000,
                        )
                          .toISOString()
                          .slice(0, 16),
                      );
                      setSchedule(true);
                    }}
                  >
                    Set send time to 9 AM
                  </button>
                )}
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="secondary-button"
            disabled={busy}
            onClick={() => void finish('send', true)}
          >
            {schedule ? 'Schedule anyway' : 'Send anyway'}
          </button>
        </section>
      )}
      {initial.deliveryNote && (
        <p className="compose-error" role="status">
          {initial.deliveryNote}
        </p>
      )}
      {error && (
        <p className="compose-error" role="alert">
          {error}
        </p>
      )}
      <footer className="compose-footer">
        <button
          className="action-button"
          type="button"
          disabled={busy || !editor}
          onClick={() => void finish('send')}
        >
          <Send size={15} />
          {schedule ? 'Schedule send' : 'Send'}
        </button>
        <button
          className="icon-button"
          type="button"
          aria-label="Choose send time"
          title="Choose send time"
          aria-pressed={schedule}
          disabled={busy}
          onClick={() => setSchedule(!schedule)}
        >
          <Clock3 size={19} />
        </button>
        <button
          className="icon-button"
          type="button"
          aria-label="Attach file"
          title="Attach file"
          disabled={busy}
          onClick={() => upload.current?.click()}
        >
          <Paperclip size={18} />
        </button>
        <button
          className="icon-button"
          type="button"
          aria-label="Insert inline image"
          title="Insert inline image"
          disabled={busy}
          onClick={() => inlineUpload.current?.click()}
        >
          <ImagePlus size={18} />
        </button>
        <input
          ref={upload}
          hidden
          type="file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void attach(file, false);
            event.target.value = '';
          }}
        />
        <input
          ref={inlineUpload}
          hidden
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void attach(file, true);
            event.target.value = '';
          }}
        />
        <span className="compose-undo-note">
          {mailboxes.find(({ id }) => id === mailbox)?.provider === 'demo'
            ? 'Demo delivery'
            : `${undoSeconds}s undo`}
        </span>
        <button
          className="icon-button"
          type="button"
          aria-label="Discard draft"
          title="Discard draft"
          disabled={busy}
          onClick={() => void finish('discard')}
        >
          <Trash2 size={18} />
        </button>
      </footer>
    </dialog>
  );
}

export function ComposeSettings({
  close,
  saved,
}: {
  close: () => void;
  saved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [signature, setSignature] = useState('');
  const [undoSeconds, setUndoSeconds] = useState(15);
  const [busy, setBusy] = useState(true);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const node = dialog.current;
    const controller = new AbortController();
    node?.showModal();
    void mailRequest('/compose-preferences', composePreferencesSchema, {
      signal: controller.signal,
    })
      .then((prefs) => {
        setSignature(prefs.signature);
        setUndoSeconds(prefs.undoSeconds);
        setReady(true);
      })
      .catch((problem) => {
        if (!controller.signal.aborted) setError(messageFor(problem));
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => {
      controller.abort();
      node?.close();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className="mail-dialog confirm-dialog"
      aria-labelledby="compose-settings-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <h2 id="compose-settings-title">Compose preferences</h2>
      <form
        className="compose-settings-form"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          setError('');
          void mailRequest(
            '/compose-preferences',
            composePreferencesSchema,
            jsonRequest('PUT', { signature, undoSeconds }),
          )
            .then(saved)
            .catch((problem) => {
              setError(messageFor(problem));
              setBusy(false);
            });
        }}
      >
        <label>
          Signature
          <textarea
            value={signature}
            rows={4}
            maxLength={4000}
            disabled={busy}
            onChange={(event) => setSignature(event.target.value)}
          />
        </label>
        <label>
          Undo send window
          <select
            value={undoSeconds}
            disabled={busy}
            onChange={(event) => setUndoSeconds(Number(event.target.value))}
          >
            {[10, 15, 20, 25, 30].map((seconds) => (
              <option key={seconds} value={seconds}>
                {seconds} seconds
              </option>
            ))}
          </select>
        </label>
        {error && (
          <p className="compose-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button className="secondary-button" type="button" onClick={close}>
            Close
          </button>
          <button
            className="action-button"
            type="submit"
            disabled={busy || !ready}
          >
            Save preferences
          </button>
        </div>
      </form>
    </dialog>
  );
}
