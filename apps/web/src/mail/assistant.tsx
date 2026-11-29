'use client';

import {
  assistantBoardSchema,
  okSchema,
  unsubscribeResponseSchema,
} from '@quill/shared';
import type {
  AssistantAction,
  AssistantBoard,
  AssistantMessage,
  AssistantTab,
  Snooze,
} from '@quill/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ArrowDownRight,
  ArrowUpRight,
  Bell,
  Check,
  ChevronRight,
  Clock3,
  Flag,
  Layers3,
  ListTodo,
  Mail,
  PanelTop,
  Shield,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { jsonRequest, mailRequest } from './api';

export const assistantKey = ['assistant'] as const;
const postAction = (action: AssistantAction) =>
  mailRequest('/assistant/actions', okSchema, jsonRequest('POST', action));
const tabs = [
  ['brief', 'Brief', PanelTop],
  ['loops', 'Loops', ListTodo],
  ['bundles', 'Bundles', Layers3],
  ['triage', 'Triage', Sparkles],
  ['gate', 'Gate', Shield],
  ['snoozed', 'Snoozed', Clock3],
  ['people', 'People', Users],
  ['activity', 'Activity', Bell],
] as const;
const loopNames = {
  promised: 'I promised',
  waiting: 'Waiting on someone',
  question: 'Open question',
  deadline: 'Deadline',
};
const snoozeNames = {
  time: 'At a time',
  desktop: 'At my laptop',
  'after-reply': 'When they reply',
  'no-reply': 'If I get no reply',
};
type Starter = 'follow-up' | 'delegate' | 'triage-reply';
type OpenMail = (source: AssistantMessage) => void;
const dayLabel = (value: string) =>
  new Date(value).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(value.length === 10 ? { timeZone: 'UTC' } : {}),
  });

function PanelDialog({
  label,
  close,
  children,
  narrow = false,
  onKeyDown,
}: {
  label: string;
  close: () => void;
  children: ReactNode;
  narrow?: boolean;
  onKeyDown?: (event: KeyboardEvent<HTMLDialogElement>) => void;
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
      className={`mail-dialog assistant-dialog${narrow ? ' assistant-narrow' : ''}`}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onKeyDown={onKeyDown}
    >
      {children}
    </dialog>
  );
}

function MailLink({
  source,
  open,
}: {
  source: AssistantMessage;
  open: OpenMail;
}) {
  return (
    <button
      type="button"
      className="assistant-mail-link"
      onClick={() => open(source)}
    >
      <span>{source.subject || '(No subject)'}</span>
      <time dateTime={source.receivedAt}>{dayLabel(source.receivedAt)}</time>
      <ArrowUpRight size={15} />
    </button>
  );
}
function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="assistant-empty">
      <Check size={27} />
      <p>{children}</p>
    </div>
  );
}

function BundleList({
  groups,
  open,
  action,
  compact = false,
}: {
  groups: AssistantBoard['bundles'];
  open: OpenMail;
  action: (action: AssistantAction) => void;
  compact?: boolean;
}) {
  const [edit, setEdit] = useState<string>();
  const [title, setTitle] = useState('');
  if (!groups.length) return <Empty>No bundles to review.</Empty>;
  return (
    <div className="assistant-stack">
      {groups.map((group) => (
        <details className="assistant-card assistant-bundle" key={group.title}>
          <summary>
            <Layers3 size={18} />
            <strong>{group.title}</strong>
            <span>{group.members.length} conversations</span>
            <ChevronRight size={16} />
          </summary>
          {group.noise && (
            <button
              type="button"
              className="secondary-button"
              onClick={() =>
                action({
                  kind: 'clear',
                  title: group.title,
                  threads: group.members.map(({ source }) => source.threadId),
                })
              }
            >
              <Archive size={15} /> Clear from Quill inbox
            </button>
          )}
          {group.members
            .slice(0, compact ? 5 : 150)
            .map(({ source, reason }) => (
              <div className="assistant-member" key={source.id}>
                <MailLink source={source} open={open} />
                <p>{reason}</p>
                {edit === source.id ? (
                  <form
                    className="assistant-inline"
                    onSubmit={(event) => {
                      event.preventDefault();
                      action({
                        kind: 'bundle',
                        threadId: source.threadId,
                        title: title.trim() || null,
                      });
                      setEdit(undefined);
                    }}
                  >
                    <input
                      aria-label="Bundle name"
                      list="quill-bundle-names"
                      maxLength={64}
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                      placeholder="Use automatic grouping"
                    />
                    <button className="secondary-button" type="submit">
                      Save
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="assistant-minor"
                    onClick={() => {
                      setEdit(source.id);
                      setTitle(group.title);
                    }}
                  >
                    Change bundle
                  </button>
                )}
              </div>
            ))}
        </details>
      ))}
      <datalist id="quill-bundle-names">
        {groups.map((group) => (
          <option key={group.title} value={group.title} />
        ))}
      </datalist>
    </div>
  );
}

function suggestedTime(
  condition: Snooze['condition'],
  preset: 'tomorrow' | 'monday' = 'tomorrow',
) {
  const date = new Date();
  if (condition === 'no-reply') date.setDate(date.getDate() + 3);
  else if (condition === 'after-reply' || condition === 'desktop')
    date.setDate(date.getDate() + 30);
  else
    date.setDate(
      date.getDate() + (preset === 'monday' ? (8 - date.getDay()) % 7 || 7 : 1),
    );
  date.setHours(9, 0, 0, 0);
  return date;
}
const localInput = (date: Date) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);

export function SnoozeDialog({
  threadId,
  sender,
  close,
  saved,
}: {
  threadId: string;
  sender?: string | null;
  close: () => void;
  saved: () => void;
}) {
  const [condition, setCondition] = useState<Snooze['condition']>('time');
  const [when, setWhen] = useState(() => localInput(suggestedTime('time')));
  const [address, setAddress] = useState(sender ?? '');
  const action = useMutation({ mutationFn: postAction, onSuccess: saved });
  return (
    <PanelDialog label="Snooze conversation" close={close} narrow>
      <header className="assistant-heading">
        <Clock3 size={22} />
        <h2>Snooze conversation</h2>
        <button
          aria-label="Close snooze"
          className="icon-button"
          type="button"
          onClick={close}
        >
          <X size={19} />
        </button>
      </header>
      <form
        className="assistant-content ai-form"
        onSubmit={(event) => {
          event.preventDefault();
          const date = new Date(when);
          if (Number.isFinite(+date))
            action.mutate({
              kind: 'snooze',
              threadId,
              snooze: {
                condition,
                wakeAt: date.toISOString(),
                sender: address.trim() || undefined,
              },
            });
        }}
      >
        <label>
          Resurface
          <select
            value={condition}
            onChange={(event) => {
              const next = event.target.value as Snooze['condition'];
              setCondition(next);
              setWhen(localInput(suggestedTime(next)));
            }}
          >
            {Object.entries(snoozeNames).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {(condition === 'after-reply' || condition === 'no-reply') && (
          <label>
            Watch for this sender
            <input
              type="email"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              placeholder="Most recent sender"
            />
          </label>
        )}
        <label>
          {condition === 'time' ? 'Wake time' : 'Latest wake time'}
          <input
            type="datetime-local"
            required
            value={when}
            onChange={(event) => setWhen(event.target.value)}
          />
        </label>
        {condition === 'time' && (
          <div className="assistant-inline">
            <button
              type="button"
              className="secondary-button"
              onClick={() => setWhen(localInput(suggestedTime('time')))}
            >
              Tomorrow morning
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() =>
                setWhen(localInput(suggestedTime('time', 'monday')))
              }
            >
              Monday morning
            </button>
          </div>
        )}
        {condition === 'no-reply' && (
          <p className="ai-muted">A matching reply ends the wait early.</p>
        )}
        {condition === 'desktop' && (
          <p className="ai-muted">
            Quill checks when it gains focus on a device with a mouse or
            trackpad.
          </p>
        )}
        {action.error && (
          <p className="ai-error" role="alert">
            {action.error.message}
          </p>
        )}
        <button
          className="action-button"
          type="submit"
          disabled={action.isPending}
        >
          Snooze
        </button>
      </form>
    </PanelDialog>
  );
}

export function useDesktopSnoozes() {
  const client = useQueryClient();
  useEffect(() => {
    let last = 0;
    function check() {
      const now = Date.now();
      if (
        now - last < 60_000 ||
        document.visibilityState !== 'visible' ||
        !window.matchMedia('(min-width: 960px) and (pointer: fine)').matches
      )
        return;
      last = now;
      void postAction({ kind: 'desktop' })
        .then((result) => {
          if (result.ok)
            void client.invalidateQueries({ queryKey: ['threads'] });
        })
        .catch(() => undefined);
    }
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    check();
    return () => {
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [client]);
}

export function AssistantPanel({
  initial,
  close,
  open,
  compose,
  archive,
}: {
  initial: AssistantTab;
  close: () => void;
  open: OpenMail;
  compose: (source: AssistantMessage, starter: Starter) => void;
  archive: (threadId: string) => Promise<void>;
}) {
  const [tab, setTab] = useState(initial);
  const [snoozing, setSnoozing] = useState<AssistantMessage>();
  const [address, setAddress] = useState<string>();
  const [seen, setSeen] = useState<string[]>([]);
  const [subscription, setSubscription] = useState<{
    source: AssistantMessage;
    url: string | null;
  }>();
  const [localError, setLocalError] = useState('');
  const [busy, setBusy] = useState(false);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const client = useQueryClient();
  const query = useQuery({
    queryKey: assistantKey,
    queryFn: ({ signal }) =>
      mailRequest('/assistant', assistantBoardSchema, { signal }),
    refetchInterval: 15_000,
  });
  function refresh() {
    void client.invalidateQueries({ queryKey: assistantKey });
    void client.invalidateQueries({ queryKey: ['threads'] });
  }
  const mutation = useMutation({
    mutationFn: postAction,
    onMutate: (action) => {
      if (action.kind !== 'settings') return;
      void client.cancelQueries({ queryKey: assistantKey });
      const previous = client.getQueryData<AssistantBoard>(assistantKey);
      if (previous)
        client.setQueryData(assistantKey, {
          ...previous,
          settings: action.settings,
        });
      return previous;
    },
    onError: (_error, _action, previous) => {
      if (previous) client.setQueryData(assistantKey, previous);
    },
    onSuccess: refresh,
  });
  const board = query.data;
  const triage = board?.triage.find((item) => !seen.includes(item.threadId));
  const person = board?.people.find((item) => item.address === address);
  const perform = (action: AssistantAction) => {
    setLocalError('');
    mutation.mutate(action);
  };
  function next(source: AssistantMessage) {
    setSeen((current) =>
      current.includes(source.threadId)
        ? current
        : [...current, source.threadId],
    );
  }
  async function move(source: AssistantMessage) {
    setBusy(true);
    setLocalError('');
    try {
      await archive(source.threadId);
      next(source);
      refresh();
    } catch (error) {
      setLocalError(
        error instanceof Error ? error.message : 'Could not archive.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function unsubscribe(source: AssistantMessage) {
    setLocalError('');
    try {
      const result = await mailRequest(
        `/assistant/subscriptions/${source.id}`,
        unsubscribeResponseSchema,
      );
      setSubscription({ source, url: result.url });
    } catch {
      setSubscription({ source, url: null });
    }
  }
  function draftAndAdvance(
    source: AssistantMessage,
    starter: 'triage-reply' | 'delegate',
  ) {
    next(source);
    compose(source, starter);
  }
  function shortcuts(event: KeyboardEvent<HTMLDialogElement>) {
    if (
      event.target instanceof HTMLElement &&
      event.target !== event.currentTarget &&
      ['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName)
    )
      return;
    if (
      tab !== 'triage' ||
      !triage ||
      snoozing ||
      subscription ||
      busy ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    if (event.key === 'ArrowRight' || event.key.toLowerCase() === 'r') {
      event.preventDefault();
      draftAndAdvance(triage, 'triage-reply');
    }
    if (event.key === 'ArrowLeft' || event.key.toLowerCase() === 'e') {
      event.preventDefault();
      void move(triage);
    }
    if (event.key.toLowerCase() === 's') {
      event.preventDefault();
      setSnoozing(triage);
    }
  }
  return (
    <>
      <PanelDialog label="Quill assistant" close={close} onKeyDown={shortcuts}>
        <header className="assistant-heading">
          <span className="assistant-mark">
            <Sparkles size={21} />
          </span>
          <h2>{tabs.find(([key]) => key === tab)?.[1]}</h2>
          <button
            className="icon-button"
            type="button"
            aria-label="Close assistant"
            onClick={close}
          >
            <X size={19} />
          </button>
        </header>
        <nav className="assistant-tabs" aria-label="Assistant views">
          {tabs.map(([key, label, Icon]) => (
            <button
              key={key}
              className={tab === key ? 'active' : ''}
              aria-current={tab === key ? 'page' : undefined}
              type="button"
              onClick={() => setTab(key)}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </nav>
        <main className="assistant-content">
          {(mutation.error || localError || query.error) && (
            <p role="alert" className="ai-error">
              {localError || mutation.error?.message || query.error?.message}
            </p>
          )}
          {!board && query.isPending && <p role="status">Loading mailbox…</p>}
          {board &&
            tab === 'brief' &&
            (board.settings.brief ? (
              <>
                <section>
                  <h3>
                    Needs a reply <span>{board.brief.reply.length}</span>
                  </h3>
                  <div className="assistant-stack">
                    {board.brief.reply.map((source) => (
                      <div className="assistant-card" key={source.id}>
                        <MailLink source={source} open={open} />
                        <p>{source.preview}</p>
                      </div>
                    ))}
                    {!board.brief.reply.length && (
                      <Empty>No replies to review.</Empty>
                    )}
                  </div>
                </section>
                <section>
                  <h3>Waiting on others</h3>
                  {board.loops
                    .filter(
                      (item) =>
                        item.kind === 'waiting' && item.status !== 'done',
                    )
                    .slice(0, 5)
                    .map((item) => (
                      <div className="assistant-card" key={item.source.id}>
                        <MailLink source={item.source} open={open} />
                        <p>{item.text}</p>
                      </div>
                    ))}
                </section>
                <section>
                  <h3>Upcoming dates</h3>
                  {board.brief.deadlines.length ? (
                    board.brief.deadlines.map((item) => (
                      <div className="assistant-card" key={item.source.id}>
                        <MailLink source={item.source} open={open} />
                        <p>
                          {dayLabel(item.due)} · {item.text}
                        </p>
                      </div>
                    ))
                  ) : (
                    <Empty>No upcoming dates found.</Empty>
                  )}
                </section>
                <section>
                  <h3>Digest</h3>
                  <BundleList
                    groups={board.bundles.filter((group) => group.noise)}
                    open={open}
                    action={perform}
                    compact
                  />
                </section>
              </>
            ) : (
              <Empty>Brief is turned off in Activity settings.</Empty>
            ))}
          {board &&
            tab === 'loops' &&
            (board.loops.length ? (
              <div className="assistant-stack">
                {board.loops.map((item) => (
                  <article
                    className="assistant-card"
                    key={item.source.id + item.kind}
                  >
                    <div className="assistant-row">
                      <span className="assistant-tag">
                        {loopNames[item.kind]}
                      </span>
                      <span
                        className={
                          item.status === 'overdue'
                            ? 'assistant-warn'
                            : 'assistant-muted'
                        }
                      >
                        {item.status === 'done'
                          ? 'Done'
                          : item.status === 'overdue'
                            ? 'Overdue'
                            : item.nudge
                              ? 'Needs a check-in'
                              : 'Open'}
                        {item.due ? ' · ' + dayLabel(item.due) : ''}
                      </span>
                    </div>
                    <p className="assistant-primary">{item.text}</p>
                    <MailLink source={item.source} open={open} />
                    <div className="assistant-inline">
                      <button
                        className="secondary-button"
                        type="button"
                        disabled={mutation.isPending}
                        onClick={() =>
                          perform({
                            kind: 'loop',
                            messageId: item.source.id,
                            loop: item.kind,
                            done: item.status !== 'done',
                          })
                        }
                      >
                        {item.status === 'done' ? 'Reopen' : 'Mark done'}
                      </button>
                      {item.kind === 'waiting' && item.status !== 'done' && (
                        <button
                          className="secondary-button"
                          type="button"
                          onClick={() => compose(item.source, 'follow-up')}
                        >
                          Draft follow-up
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <Empty>No open loops to review.</Empty>
            ))}
          {board && tab === 'bundles' && (
            <BundleList groups={board.bundles} open={open} action={perform} />
          )}
          {board && tab === 'triage' && (
            <>
              <div className="assistant-row">
                <span>Reviewed {seen.length}</span>
                <span>
                  {
                    board.triage.filter((item) => !seen.includes(item.threadId))
                      .length
                  }{' '}
                  remaining
                </span>
              </div>
              <progress
                className="assistant-progress"
                max={Math.max(
                  1,
                  seen.length +
                    board.triage.filter((item) => !seen.includes(item.threadId))
                      .length,
                )}
                value={seen.length}
                aria-label="Triage progress"
              />
              {triage ? (
                <article
                  className="assistant-card assistant-triage"
                  tabIndex={0}
                  onTouchStart={(event) => {
                    const first = event.touches[0];
                    if (first)
                      swipe.current = { x: first.clientX, y: first.clientY };
                  }}
                  onTouchEnd={(event) => {
                    const first = event.changedTouches[0],
                      start = swipe.current;
                    swipe.current = null;
                    if (
                      !first ||
                      !start ||
                      busy ||
                      Math.abs(first.clientY - start.y) > 70
                    )
                      return;
                    const dx = first.clientX - start.x;
                    if (dx > 90) draftAndAdvance(triage, 'triage-reply');
                    if (dx < -90) void move(triage);
                  }}
                >
                  <span className="assistant-tag">
                    {triage.sender.replace(/\s*<[^>]*>\s*$/, '')}
                  </span>
                  <h3>{triage.subject || '(No subject)'}</h3>
                  <p>{triage.preview || 'This message contains no text.'}</p>
                  <MailLink source={triage} open={open} />
                  <div className="assistant-inline triage-actions">
                    <button
                      type="button"
                      className="action-button"
                      disabled={busy}
                      onClick={() => draftAndAdvance(triage, 'triage-reply')}
                    >
                      <Mail size={16} /> Reply
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={busy}
                      onClick={() => void move(triage)}
                    >
                      <Archive size={16} /> Archive
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={busy}
                      onClick={() => setSnoozing(triage)}
                    >
                      <Clock3 size={16} /> Snooze
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={busy}
                      onClick={() => draftAndAdvance(triage, 'delegate')}
                    >
                      <ArrowDownRight size={16} /> Delegate
                    </button>
                    {triage.canUnsubscribe && (
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => void unsubscribe(triage)}
                      >
                        Unsubscribe
                      </button>
                    )}
                    <button
                      type="button"
                      className="assistant-minor"
                      onClick={() => next(triage)}
                    >
                      Skip
                    </button>
                  </div>
                  <p className="assistant-muted">
                    Swipe right to reply or left to archive. On a keyboard, use
                    R, E, or S.
                  </p>
                </article>
              ) : (
                <Empty>You’re caught up on this triage session.</Empty>
              )}
            </>
          )}
          {board && tab === 'gate' && (
            <>
              <label className="assistant-toggle">
                <input
                  type="checkbox"
                  checked={board.settings.gate}
                  disabled={mutation.isPending}
                  onChange={(event) =>
                    perform({
                      kind: 'settings',
                      settings: {
                        ...board.settings,
                        gate: event.target.checked,
                      },
                    })
                  }
                />{' '}
                Screen first-time senders
              </label>
              {!board.settings.gate && (
                <p className="assistant-muted">
                  Gate previews high-risk messages. Turn screening on to hold
                  new senders here.
                </p>
              )}
              {board.gate.length ? (
                <div className="assistant-stack">
                  {board.gate.map((item) => (
                    <article className="assistant-card" key={item.source.id}>
                      <div className="assistant-row">
                        <strong>
                          {item.source.sender.replace(/\s*<[^>]*>\s*$/, '')}
                        </strong>
                        <span
                          className={
                            item.risk === 'high'
                              ? 'assistant-warn'
                              : 'assistant-muted'
                          }
                        >
                          {item.risk === 'high'
                            ? 'Higher phishing risk'
                            : 'New sender'}
                          {item.decision === 'pending'
                            ? ''
                            : ' · ' + item.decision}
                        </span>
                      </div>
                      <MailLink source={item.source} open={open} />
                      <p>{item.source.preview}</p>
                      <p className="assistant-muted">{item.reason}</p>
                      <div className="assistant-inline">
                        {(['allow', 'block', 'later'] as const).map(
                          (decision) => (
                            <button
                              key={decision}
                              type="button"
                              className="secondary-button"
                              disabled={mutation.isPending}
                              onClick={() =>
                                perform({
                                  kind: 'gate',
                                  messageId: item.source.id,
                                  decision,
                                })
                              }
                            >
                              {decision[0]!.toUpperCase() + decision.slice(1)}
                            </button>
                          ),
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <Empty>No new senders to review.</Empty>
              )}
            </>
          )}
          {board &&
            tab === 'snoozed' &&
            (board.snoozed.length ? (
              <div className="assistant-stack">
                {board.snoozed.map(({ source, snooze }) => (
                  <article className="assistant-card" key={source.id}>
                    <MailLink source={source} open={open} />
                    <p>
                      {snoozeNames[snooze.condition]} ·{' '}
                      {new Date(snooze.wakeAt).toLocaleString()}
                    </p>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() =>
                        perform({
                          kind: 'snooze',
                          threadId: source.threadId,
                          snooze: null,
                        })
                      }
                    >
                      Wake now
                    </button>
                  </article>
                ))}
              </div>
            ) : (
              <Empty>No snoozed conversations.</Empty>
            ))}
          {board &&
            tab === 'people' &&
            (person ? (
              <>
                <button
                  type="button"
                  className="assistant-minor"
                  onClick={() => setAddress(undefined)}
                >
                  ← All people
                </button>
                <header className="assistant-card">
                  <h3>{person.name}</h3>
                  <p>
                    {person.address} · {person.openLoops} open loops
                  </p>
                  {person.nudge && <p>{person.nudge}</p>}
                </header>
                {person.history.map((source) => (
                  <article className="assistant-card" key={source.id}>
                    <MailLink source={source} open={open} />
                    <p>{source.preview}</p>
                  </article>
                ))}
              </>
            ) : board.people.length ? (
              <div className="assistant-stack">
                {board.people.map((item) => (
                  <button
                    type="button"
                    key={item.address}
                    className="assistant-card assistant-person"
                    onClick={() => setAddress(item.address)}
                  >
                    <span className="assistant-initial">
                      {item.name.trim().slice(0, 1).toUpperCase()}
                    </span>
                    <span>
                      <strong>{item.name}</strong>
                      <small>{item.nudge || item.address}</small>
                    </span>
                    <span>{item.openLoops} open</span>
                    <time dateTime={item.lastAt}>{dayLabel(item.lastAt)}</time>
                    <ChevronRight size={16} />
                  </button>
                ))}
              </div>
            ) : (
              <Empty>No people found in recent correspondence.</Empty>
            ))}
          {board && tab === 'activity' && (
            <>
              <section className="assistant-card">
                <h3>Assistant settings</h3>
                <p className="assistant-muted">
                  These checks run inside Quill on your recent mail.
                </p>
                {(
                  [
                    ['brief', 'Brief'],
                    ['loops', 'Open Loops'],
                    ['bundles', 'Smart Bundles'],
                    ['gate', 'First-time sender screening'],
                    ['guard', 'Regret Guard'],
                  ] as const
                ).map(([key, label]) => (
                  <label className="assistant-toggle" key={key}>
                    <input
                      type="checkbox"
                      checked={board.settings[key]}
                      disabled={mutation.isPending}
                      onChange={(event) =>
                        perform({
                          kind: 'settings',
                          settings: {
                            ...board.settings,
                            [key]: event.target.checked,
                          },
                        })
                      }
                    />
                    {label}
                  </label>
                ))}
              </section>
              <section>
                <h3>Activity log</h3>
                {board.activity.length ? (
                  <div className="assistant-stack">
                    {board.activity.map((item) => (
                      <div
                        className="assistant-card assistant-row"
                        key={item.id}
                      >
                        <span>
                          <strong>{item.label}</strong>
                          <br />
                          <time dateTime={item.createdAt}>
                            {new Date(item.createdAt).toLocaleString()}
                          </time>
                        </span>
                        {item.undone ? (
                          <span className="assistant-muted">Undone</span>
                        ) : (
                          <button
                            className="secondary-button"
                            type="button"
                            disabled={mutation.isPending}
                            onClick={() =>
                              perform({ kind: 'undo', id: item.id })
                            }
                          >
                            Undo
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <Empty>No assistant activity yet.</Empty>
                )}
              </section>
            </>
          )}
        </main>
      </PanelDialog>
      {snoozing && (
        <SnoozeDialog
          threadId={snoozing.threadId}
          sender={snoozing.address}
          close={() => setSnoozing(undefined)}
          saved={() => {
            next(snoozing);
            setSnoozing(undefined);
            refresh();
          }}
        />
      )}
      {subscription && (
        <PanelDialog
          narrow
          label="Review unsubscribe"
          close={() => setSubscription(undefined)}
        >
          <header className="assistant-heading">
            <Flag size={20} />
            <h2>Unsubscribe</h2>
            <button
              type="button"
              className="icon-button"
              aria-label="Close unsubscribe"
              onClick={() => setSubscription(undefined)}
            >
              <X size={18} />
            </button>
          </header>
          <div className="assistant-content">
            {subscription.url ? (
              <>
                <p>
                  The sender’s unsubscribe form opens on{' '}
                  {new URL(subscription.url).hostname}.
                </p>
                <a
                  className="secondary-button"
                  href={subscription.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open unsubscribe form <ArrowUpRight size={15} />
                </a>
              </>
            ) : (
              <>
                <p>Mute this sample newsletter in the demo inbox.</p>
                <button
                  type="button"
                  className="action-button"
                  onClick={() => {
                    perform({
                      kind: 'quiet',
                      messageId: subscription.source.id,
                    });
                    setSubscription(undefined);
                  }}
                >
                  Mute demo subscription
                </button>
              </>
            )}
          </div>
        </PanelDialog>
      )}
    </>
  );
}
