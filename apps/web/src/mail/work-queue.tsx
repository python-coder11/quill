'use client';

import type {
  AssistantBoard,
  AssistantMessage,
  AssistantTab,
} from '@quill/shared';
import {
  ArrowUpRight,
  Bell,
  Check,
  ChevronDown,
  Clock3,
  Layers3,
  ListTodo,
  Reply,
  Shield,
} from 'lucide-react';
import { displaySender } from './reader';

export type WriteStarter = 'triage-reply' | 'follow-up';
type Loop = AssistantBoard['loops'][number];
type QueueItem = {
  source: AssistantMessage;
  label: string;
  description: string;
  due?: string | null;
  urgent?: boolean;
  loop?: Loop;
  starter?: WriteStarter;
};

const dateLabel = (value: string) =>
  new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    ...(value.length === 10 ? { timeZone: 'UTC' } : {}),
  }).format(new Date(value));
const loopLabel = {
  promised: 'You promised',
  waiting: 'Waiting on a reply',
  question: 'Open question',
  deadline: 'Deadline',
};

export function Queue({
  board,
  failed,
  expanded,
  onExpand,
  open,
  draft,
  complete,
  busy,
  navigate,
  bundles,
}: {
  board: AssistantBoard | undefined;
  failed: boolean;
  expanded: boolean;
  onExpand: (expanded: boolean) => void;
  open: (source: AssistantMessage) => void;
  draft: (source: AssistantMessage, starter: WriteStarter) => void;
  complete: (loop: Loop) => void;
  busy: boolean;
  navigate: (tab: AssistantTab) => void;
  bundles: (threads: string[], title: string) => void;
}) {
  const loops = (board?.loops ?? []).filter((item) => item.status !== 'done');
  const urgent = loops.filter(
    (item) =>
      item.nudge && item.kind !== 'question' && item.kind !== 'deadline',
  );
  const replies: QueueItem[] = (board?.brief.reply ?? []).map((source) => ({
    source,
    label: 'Needs a reply',
    description: displaySender(source.sender),
    starter: 'triage-reply',
  }));
  function fromLoop(loop: Loop): QueueItem {
    return {
      source: loop.source,
      label: loopLabel[loop.kind],
      description: loop.text,
      due: loop.due,
      urgent: loop.status === 'overdue',
      loop,
      starter: loop.kind === 'waiting' ? 'follow-up' : undefined,
    };
  }
  const priority =
    urgent.find((item) => item.status === 'overdue') ?? urgent[0];
  const preview = [
    priority ? fromLoop(priority) : undefined,
    replies.find((item) => item.source.threadId !== priority?.source.threadId),
  ].filter((item): item is QueueItem => Boolean(item));
  const waiting = loops.filter(
    (item) => item.kind !== 'question' || item.source.own,
  );
  const gate = (board?.gate ?? []).filter(
    (item) => item.decision === 'pending' || item.decision === 'later',
  );
  const groups = board?.bundles ?? [];
  function line(item: QueueItem, compact = false) {
    return (
      <div
        className="queue-line"
        key={item.source.id + item.label}
        data-urgent={item.urgent || undefined}
      >
        <button
          type="button"
          className="queue-source"
          onClick={() => open(item.source)}
        >
          {(compact || item.loop) && (
            <span className="queue-label">
              {item.urgent ? 'Overdue · ' : ''}
              {item.label}
              {item.due ? ' · ' + dateLabel(item.due) : ''}
            </span>
          )}
          <strong>{item.source.subject || '(No subject)'}</strong>
          {!compact && <small>{item.description}</small>}
        </button>
        <div className="queue-actions">
          {item.starter && (
            <button
              type="button"
              className="queue-action"
              onClick={() => draft(item.source, item.starter!)}
            >
              <Reply size={15} />
              {item.starter === 'follow-up' ? 'Follow up' : 'Draft reply'}
            </button>
          )}
          {item.loop && !compact && (
            <button
              type="button"
              className="queue-action"
              disabled={busy}
              onClick={() => complete(item.loop!)}
            >
              <Check size={15} /> Done
            </button>
          )}
          {!item.starter && (compact || !item.loop) && (
            <button
              type="button"
              className="queue-action"
              onClick={() => open(item.source)}
            >
              <ArrowUpRight size={15} /> Open
            </button>
          )}
        </div>
      </div>
    );
  }
  return (
    <section
      className={expanded ? 'work-queue expanded' : 'work-queue'}
      aria-label="Up next"
    >
      <div className="queue-heading">
        <div>
          <h2>
            <ListTodo size={17} /> Up next
          </h2>
          {board && (
            <p>
              {replies.length} {replies.length === 1 ? 'reply' : 'replies'} ·{' '}
              {waiting.length} follow-ups and dates
            </p>
          )}
        </div>
        <button
          type="button"
          className="queue-toggle"
          aria-expanded={expanded}
          onClick={() => onExpand(!expanded)}
        >
          {expanded ? 'Back to inbox' : 'View queue'}
          <ChevronDown size={14} />
        </button>
      </div>
      {!board ? (
        <p className="queue-state" role="status">
          {failed
            ? 'Couldn’t load the queue. Your inbox is still available.'
            : 'Checking for replies and follow-ups…'}
        </p>
      ) : expanded ? (
        <div className="queue-body">
          <section className="queue-tools" aria-label="More mailbox actions">
            <button type="button" onClick={() => navigate('triage')}>
              <ListTodo size={16} /> Triage one at a time
            </button>
            <button type="button" onClick={() => navigate('gate')}>
              <Shield size={16} /> Gate{gate.length ? ` (${gate.length})` : ''}
            </button>
            <button type="button" onClick={() => navigate('snoozed')}>
              <Clock3 size={16} /> Snoozed
              {board.snoozed.length ? ` (${board.snoozed.length})` : ''}
            </button>
            <button type="button" onClick={() => navigate('people')}>
              People
            </button>
            <button type="button" onClick={() => navigate('activity')}>
              <Bell size={16} /> Activity and undo
            </button>
          </section>

          <section aria-label="Replies">
            <h3>Needs a reply</h3>
            {replies.length ? (
              <>
                {replies.slice(0, 3).map((item) => line(item))}
                {replies.length > 3 && (
                  <details className="queue-group">
                    <summary>
                      More replies <span>{replies.length - 3} remaining</span>
                      <ChevronDown size={14} />
                    </summary>
                    {replies.slice(3).map((item) => line(item))}
                  </details>
                )}
              </>
            ) : (
              <p>No replies to review.</p>
            )}
          </section>
          <section aria-label="Follow-ups and dates">
            <h3>Follow-ups and dates</h3>
            {waiting.length ? (
              <>
                {waiting
                  .slice(0, 6)
                  .map(fromLoop)
                  .map((item) => line(item))}
                {waiting.length > 6 && (
                  <details className="queue-group">
                    <summary>
                      More follow-ups{' '}
                      <span>{waiting.length - 6} remaining</span>
                      <ChevronDown size={14} />
                    </summary>
                    {waiting
                      .slice(6)
                      .map(fromLoop)
                      .map((item) => line(item))}
                  </details>
                )}
              </>
            ) : (
              <p>No open follow-ups or dates.</p>
            )}
          </section>
          {groups.length > 0 && (
            <section aria-label="Bundles">
              <h3>Bundles</h3>
              {groups.map((group) => (
                <details key={group.title} className="queue-group">
                  <summary>
                    <Layers3 size={16} />
                    <strong>{group.title}</strong>
                    <span>{group.members.length} conversations</span>
                    <ChevronDown size={14} />
                  </summary>
                  {group.members.slice(0, 4).map(({ source }) => (
                    <button
                      key={source.id}
                      type="button"
                      className="queue-link"
                      onClick={() => open(source)}
                    >
                      {source.subject || '(No subject)'}
                    </button>
                  ))}
                  <div className="queue-actions">
                    {group.noise && (
                      <button
                        className="queue-action"
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          bundles(
                            group.members.map(({ source }) => source.threadId),
                            group.title,
                          )
                        }
                      >
                        Clear from inbox
                      </button>
                    )}
                    <button
                      className="queue-action"
                      type="button"
                      onClick={() => navigate('bundles')}
                    >
                      Manage bundles
                    </button>
                  </div>
                </details>
              ))}
            </section>
          )}
        </div>
      ) : preview.length ? (
        <div className="queue-preview">
          {preview.map((item) => line(item, true))}
        </div>
      ) : (
        <p className="queue-state">
          You’re caught up on replies and follow-ups.
        </p>
      )}
    </section>
  );
}
