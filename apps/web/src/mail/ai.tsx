'use client';

import { aiControlSchema, aiJobSchema } from '@quill/shared';
import type { AiRequest, AiSettings, Mailbox } from '@quill/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { jsonRequest, mailRequest } from './api';

function useAiJob() {
  const submit = useMutation({
    mutationFn: (request: AiRequest) =>
      mailRequest('/ai/jobs', aiJobSchema, jsonRequest('POST', request)),
  });
  const id = submit.data?.id;
  const job = useQuery({
    queryKey: ['ai-job', id],
    queryFn: ({ signal }) =>
      mailRequest(`/ai/jobs/${id}`, aiJobSchema, { signal }),
    initialData: submit.data,
    enabled:
      Boolean(id) &&
      (submit.data?.status === 'queued' || submit.data?.status === 'running'),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return !query.state.error && (status === 'queued' || status === 'running')
        ? 1400
        : false;
    },
    refetchOnWindowFocus: false,
  });
  return {
    submit: submit.mutate,
    result: job.data,
    output: job.data?.output,
    pending:
      submit.isPending ||
      (!job.error &&
        (job.data?.status === 'queued' || job.data?.status === 'running')),
    error:
      submit.error?.message ||
      job.error?.message ||
      (job.data?.status === 'failed'
        ? 'Quill couldn’t finish this request. Try again shortly.'
        : ''),
  };
}

function AiDialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="mail-dialog ai-dialog"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header className="dialog-header">
        <div className="dialog-icon">
          <Sparkles size={19} />
        </div>
        <div>
          <h2>{title}</h2>
        </div>
        <button
          className="icon-button"
          type="button"
          aria-label="Close"
          onClick={close}
        >
          <X size={18} />
        </button>
      </header>
      <div className="ai-dialog-body">{children}</div>
    </dialog>
  );
}

export function AskInbox({
  mailboxes,
  mailboxId,
  close,
  onCitation,
}: {
  mailboxes: Mailbox[];
  mailboxId?: string;
  close: () => void;
  onCitation: (threadId: string, messageId: string) => void;
}) {
  const [question, setQuestion] = useState('');
  const [mode, setMode] = useState<'ask' | 'search'>('ask');
  const [mailbox, setMailbox] = useState(
    mailboxId ||
      mailboxes.find((item) => item.provider === 'demo')?.id ||
      mailboxes[0]?.id ||
      '',
  );
  const { submit, result, output, pending, error } = useAiJob();
  return (
    <AiDialog title="Ask Inbox" close={close}>
      <form
        className="ai-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (question.trim().length >= 2 && mailbox)
            submit({ kind: mode, question, mailboxId: mailbox });
        }}
      >
        <label>
          Mailbox
          <select
            value={mailbox}
            onChange={(event) => setMailbox(event.target.value)}
            required
          >
            {!mailboxes.length && (
              <option value="">No mailboxes connected</option>
            )}
            {mailboxes.map(({ id, provider, email }) => (
              <option key={id} value={id}>
                {provider === 'demo' ? 'Demo mailbox' : email}
              </option>
            ))}
          </select>
        </label>
        <label>
          Mode
          <select
            value={mode}
            onChange={(event) =>
              setMode(event.target.value === 'search' ? 'search' : 'ask')
            }
          >
            <option value="ask">Answer with citations</option>
            <option value="search">Find related messages</option>
          </select>
        </label>
        <label>
          {mode === 'search' ? 'Search query' : 'Question'}
          <textarea
            required
            maxLength={600}
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="What did the landlord say about the deposit?"
          />
        </label>
        <button
          className="action-button"
          type="submit"
          disabled={pending || !mailbox || question.trim().length < 2}
        >
          {mode === 'search' ? 'Find messages' : 'Ask Inbox'}
        </button>
      </form>
      {pending && (
        <p role="status" className="ai-muted">
          Searching messages…
        </p>
      )}
      {error && (
        <p role="alert" className="ai-error">
          {error}
        </p>
      )}
      {!pending && (output?.kind === 'ask' || output?.kind === 'search') && (
        <section className="ai-answer" aria-label="Inbox answer">
          {result?.demo && <small>Demo · matching excerpts</small>}
          <p>{output.answer}</p>
          {output.citations.length > 0 && (
            <ul aria-label="Source messages">
              {output.citations.map((citation) => (
                <li key={citation.messageId}>
                  <a
                    href={`/?thread=${citation.threadId}&message=${citation.messageId}`}
                    onClick={(event) => {
                      if (
                        event.metaKey ||
                        event.ctrlKey ||
                        event.shiftKey ||
                        event.altKey
                      )
                        return;
                      event.preventDefault();
                      onCitation(citation.threadId, citation.messageId);
                    }}
                  >
                    <span>{citation.subject || '(No subject)'}</span>
                    <time dateTime={citation.receivedAt}>
                      {new Date(citation.receivedAt).toLocaleDateString()}
                    </time>
                    <ArrowUpRight size={15} />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </AiDialog>
  );
}

export function ReplySuggestions({
  threadId,
  messageId,
  useDraft,
  close,
}: {
  threadId: string;
  messageId: string;
  useDraft: (jobId: string, index: number) => void;
  close: () => void;
}) {
  const [intent, setIntent] = useState('');
  const [matchVoice, setMatchVoice] = useState(true);
  const { submit, result, output, pending, error } = useAiJob();
  return (
    <AiDialog title="Draft a reply" close={close}>
      <form
        className="ai-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit({ kind: 'reply', threadId, messageId, intent, matchVoice });
        }}
      >
        <label>
          What would you like to say?
          <textarea
            value={intent}
            maxLength={600}
            onChange={(event) => setIntent(event.target.value)}
            placeholder="Decline politely and offer Thursday"
          />
        </label>
        <label className="ai-toggle">
          <input
            type="checkbox"
            checked={matchVoice}
            onChange={(event) => setMatchVoice(event.target.checked)}
          />{' '}
          Match my Sent style when available
        </label>
        <button type="submit" className="action-button" disabled={pending}>
          {intent.trim() ? 'Draft from instructions' : 'Suggest three replies'}
        </button>
      </form>
      {pending && (
        <p role="status" className="ai-muted">
          Preparing drafts…
        </p>
      )}
      {error && (
        <p role="alert" className="ai-error">
          {error}
        </p>
      )}
      {!pending && output?.kind === 'reply' && result && (
        <div className="ai-suggestions">
          <small>
            {result.demo ? 'Demo templates' : 'Editable suggestions'}
            {output.personalized ? ' · Matched to your Sent style' : ''}
          </small>
          {output.suggestions.map((draft, index) => (
            <button
              type="button"
              key={index}
              onClick={() => useDraft(result.id, index)}
            >
              <strong>{draft.label}</strong>
              <span>{draft.text}</span>
            </button>
          ))}
        </div>
      )}
    </AiDialog>
  );
}

export function ThreadInsights({
  threadId,
  summary,
  long,
}: {
  threadId: string;
  summary?: string;
  long: boolean;
}) {
  const [previous, setPrevious] = useState(false);
  const { submit, output, pending, error } = useAiJob();
  const started = useRef(false);
  useEffect(() => {
    if (long && !started.current) {
      started.current = true;
      submit({ kind: 'changes', threadId });
    }
  }, [long, submit, threadId]);
  if (!summary && !long) return null;
  return (
    <section className="thread-insights" aria-label="Thread insights">
      {summary && (
        <p>
          <Sparkles size={14} aria-hidden="true" />
          <span>{summary}</span>
        </p>
      )}
      {long && (!error || Boolean(output)) && (
        <button
          type="button"
          className="ai-text-button"
          aria-expanded={previous}
          onClick={() => setPrevious(!previous)}
        >
          What changed since my last visit?
        </button>
      )}
      {previous && (
        <p role="status">
          {pending
            ? 'Checking for new messages…'
            : output?.kind === 'changes'
              ? output.text
              : error}
        </p>
      )}
    </section>
  );
}

const featureLabels = [
  ['summaries', 'Thread summaries and updates'],
  ['replies', 'Reply suggestions and drafting'],
  ['voice', 'Voice matching from Sent'],
  ['answers', 'Ask Inbox'],
  ['embeddings', 'Semantic retrieval'],
] as const;

export function AiSettingsDialog({
  close,
  saved,
}: {
  close: () => void;
  saved: () => void;
}) {
  const query = useQuery({
    queryKey: ['ai-settings'],
    queryFn: ({ signal }) =>
      mailRequest('/ai/settings', aiControlSchema, { signal }),
  });
  const [edit, setEdit] = useState<AiSettings>();
  const settings = edit || query.data?.settings;
  const save = useMutation({
    mutationFn: (value: AiSettings) =>
      mailRequest('/ai/settings', aiControlSchema, jsonRequest('PUT', value)),
    onSuccess: () => {
      void query.refetch();
      saved();
    },
  });
  return (
    <AiDialog title="AI settings" close={close}>
      <p className="ai-muted">
        Private mailbox AI is off by default. If you enable it, Quill sends
        short text excerpts and your prompt to OpenAI for the features you
        select. Voice matching learns locally from Sent and shares only a
        compact style profile when drafting. Demo features run locally.
      </p>
      {query.isPending && <p role="status">Loading settings…</p>}
      {query.error && (
        <p role="alert" className="ai-error">
          {query.error.message}
        </p>
      )}
      {query.data && !query.data.available && (
        <p className="ai-notice">
          OpenAI is unconfigured on this deployment. The demo mailbox is
          available.
        </p>
      )}
      {settings && (
        <form
          className="ai-form"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate(settings);
          }}
        >
          <label className="ai-toggle">
            <input
              type="checkbox"
              checked={settings.enabled}
              disabled={!query.data?.available && !settings.enabled}
              onChange={(event) =>
                setEdit({ ...settings, enabled: event.target.checked })
              }
            />
            Enable AI for private mailboxes
          </label>
          {featureLabels.map(([field, title]) => (
            <label className="ai-toggle" key={field}>
              <input
                type="checkbox"
                checked={settings[field]}
                onChange={(event) =>
                  setEdit({ ...settings, [field]: event.target.checked })
                }
              />
              {title}
            </label>
          ))}
          <label>
            Chat model
            <select
              value={settings.model}
              onChange={(event) =>
                setEdit({
                  ...settings,
                  model: event.target.value as AiSettings['model'],
                })
              }
            >
              <option value="default">
                Server default · {query.data?.defaultModel}
              </option>
              <option value="gpt-4.1-mini">GPT-4.1 mini</option>
              <option value="gpt-4.1-nano">GPT-4.1 nano</option>
              <option value="gpt-4.1">GPT-4.1</option>
            </select>
          </label>
          <button
            type="submit"
            className="action-button"
            disabled={save.isPending}
          >
            Save AI settings
          </button>
          {save.isSuccess && <p role="status">Settings saved</p>}
          {save.error && (
            <p role="alert" className="ai-error">
              {save.error.message}
            </p>
          )}
        </form>
      )}
      <section className="ai-usage" aria-label="Usage over the last 30 days">
        <h3>Usage · last 30 days</h3>
        {query.data?.usage.length ? (
          <ul>
            {query.data.usage.map((entry) => (
              <li key={entry.kind}>
                <strong>{entry.kind}</strong>
                <span>
                  {entry.requests} calls · {entry.input + entry.output} tokens ·
                  ${entry.estimatedUsd.toFixed(4)} estimated
                  {entry.unpriced ? ` · ${entry.unpriced} unpriced` : ''}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="ai-muted">No provider usage recorded.</p>
        )}
      </section>
    </AiDialog>
  );
}
