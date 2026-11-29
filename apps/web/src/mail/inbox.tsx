'use client';

import {
  assistantBoardSchema,
  composePreferencesSchema,
  draftListSchema,
  draftSchema,
  mailboxOverviewSchema,
  mailboxSchema,
  okSchema,
  threadDetailSchema,
  threadPageSchema,
} from '@quill/shared';
import type {
  Account,
  AssistantAction,
  AssistantMessage,
  AssistantTab,
  Draft,
  Folder,
  Mailbox,
  ThreadRow,
} from '@quill/shared';
import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
  useMutation,
  useQuery,
} from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock3,
  ListTodo,
  Reply,
  Check,
  Command,
  FileText,
  Search,
  Settings2,
  SquarePen,
  Sparkles,
  Timer,
  FlaskConical,
  Folder as FolderIcon,
  Inbox,
  LogOut,
  Mail,
  Moon,
  Plus,
  RefreshCw,
  Send,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createStore, useStore } from 'zustand';
import { jsonRequest, mailRequest } from './api';
import {
  AssistantPanel,
  SnoozeDialog,
  assistantKey,
  useDesktopSnoozes,
} from './assistant';
import { AiSettingsDialog, AskInbox, ReplySuggestions } from './ai';
import { Composer, ComposeSettings } from './composer';
import { CommandPalette } from './commands';
import type { MailCommand } from './commands';
import { ConnectDialog } from './connect';
import { Avatar, displaySender, ThreadMessages } from './reader';
import { Queue } from './work-queue';

type Pane = 'inbox' | 'accounts' | 'reader';
type Scope = { mailboxId?: string; folderId?: string };
type Navigation = { pane: Pane; scope: Scope; selected?: string };

const folderIcons = {
  inbox: Inbox,
  sent: Send,
  archive: Archive,
  trash: Trash2,
  junk: CircleAlert,
};
const overviewKey = ['mailboxes'] as const;
const shortDate = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
});
const threadQuery = (id: string) => ({
  queryKey: ['thread', id] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    mailRequest(`/threads/${id}`, threadDetailSchema, { signal }),
  staleTime: 20_000,
});

function QuillMark() {
  return <span className="quill-mark" aria-hidden="true" />;
}

export function MailboxApp({
  account,
  signOut,
  signingOut,
}: {
  account: Account;
  signOut: () => void;
  signingOut: boolean;
}) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <Workspace
        client={client}
        account={account}
        signOut={signOut}
        signingOut={signingOut}
      />
    </QueryClientProvider>
  );
}

function Workspace({
  client,
  account,
  signOut,
  signingOut,
}: {
  client: QueryClient;
  account: Account;
  signOut: () => void;
  signingOut: boolean;
}) {
  const [nav] = useState(() =>
    createStore<Navigation>(() => ({ pane: 'inbox', scope: {} })),
  );
  const { pane, scope, selected } = useStore(nav);
  const [queueExpanded, setQueueExpanded] = useState(false);
  const [connect, setConnect] = useState(false);
  const [oauthNotice, setOAuthNotice] = useState<string>();
  const [view, setView] = useState<'inbox' | 'drafts' | 'outbox'>('inbox');
  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const readerBack = useRef<HTMLButtonElement>(null);
  const inboxHeading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [composer, setComposer] = useState<Draft | null>(null);
  const [palette, setPalette] = useState(false);
  const [settings, setSettings] = useState(false);
  useDesktopSnoozes();
  const [assistant, setAssistant] = useState<AssistantTab>();
  const [snooze, setSnooze] = useState<{
    id: string;
    sender?: string | null;
  }>();
  const [aiDialog, setAiDialog] = useState<'ask' | 'settings' | null>(null);
  const [suggestions, setSuggestions] = useState<{
    threadId: string;
    messageId: string;
  }>();
  const [citedMessage, setCitedMessage] = useState<string>();
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get('mailbox-oauth');
    if (result === 'connected' || result === 'retry') {
      setOAuthNotice(
        result === 'connected'
          ? 'Mailbox connected. Sync will start automatically.'
          : 'Mailbox authorization could not be completed. Open Connect to try again.',
      );
      params.delete('mailbox-oauth');
      const search = params.toString();
      window.history.replaceState(
        null,
        '',
        window.location.pathname +
          (search ? '?' + search : '') +
          window.location.hash,
      );
    }
    const id = params.get('thread');
    const message = params.get('message');
    const valid = (value: string | null): value is string =>
      Boolean(
        value && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value),
      );
    if (valid(id)) {
      nav.setState({ selected: id, pane: 'reader' });
      if (valid(message)) setCitedMessage(message);
    }
  }, [nav]);
  const [sendToast, setSendToast] = useState<Draft | null>(null);
  const [toastWait, setToastWait] = useState(0);
  const opening = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (search !== searchText.trim()) {
        setSearch(searchText.trim());
        nav.setState({ selected: undefined });
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [nav, search, searchText]);
  useEffect(() => {
    if (!sendToast?.dueAt) return;
    const due = new Date(sendToast.dueAt).getTime();
    const update = () => {
      const left = Math.ceil((due - Date.now()) / 1000);
      setToastWait(left);
      if (left < 0) setSendToast(null);
    };
    update();
    const id = setInterval(update, 500);
    return () => clearInterval(id);
  }, [sendToast]);

  const [appearance, setAppearance] = useState<'light' | 'dark' | null>(() => {
    const stored =
      typeof window === 'undefined'
        ? null
        : localStorage.getItem('quill-theme');
    return stored === 'light' || stored === 'dark' ? stored : null;
  });
  const [systemDark, setSystemDark] = useState(true);
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setSystemDark(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const dark = appearance === null ? systemDark : appearance === 'dark';

  function changeAppearance() {
    const next = dark ? 'light' : 'dark';
    const override = (next === 'dark') === systemDark ? null : next;
    if (override) localStorage.setItem('quill-theme', override);
    else localStorage.removeItem('quill-theme');
    setAppearance(override);
  }
  const [actionError, setActionError] = useState('');
  const [disconnect, setDisconnect] = useState<Mailbox | null>(null);
  const disconnectDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (disconnect) disconnectDialog.current?.showModal();
  }, [disconnect]);

  const overview = useQuery({
    queryKey: overviewKey,
    queryFn: ({ signal }) =>
      mailRequest('/accounts', mailboxOverviewSchema, { signal }),
    refetchInterval: 10_000,
  });
  const scopedMailbox = overview.data?.mailboxes.find(
    ({ id }) => id === scope.mailboxId,
  );
  const scopedFolder = overview.data?.folders.find(
    ({ id }) => id === scope.folderId,
  );
  const title =
    view === 'drafts'
      ? 'Drafts'
      : view === 'outbox'
        ? 'Outbox'
        : search
          ? 'Search results'
          : scopedFolder?.name || 'Inbox';
  const drafts = useQuery({
    queryKey: ['drafts'],
    queryFn: ({ signal }) =>
      mailRequest('/drafts', draftListSchema, { signal }),
    enabled: view !== 'inbox' || Boolean(sendToast),
    refetchInterval: (query) =>
      query.state.data?.some(
        (draft) => draft.status === 'queued' || draft.status === 'sending',
      )
        ? 2000
        : 10000,
  });
  const preferences = useQuery({
    queryKey: ['compose-preferences'],
    queryFn: ({ signal }) =>
      mailRequest('/compose-preferences', composePreferencesSchema, { signal }),
  });

  const accountCount = overview.data?.mailboxes.length ?? 0;
  const isDemo =
    scopedMailbox?.provider === 'demo' ||
    (!scope.mailboxId &&
      accountCount === 1 &&
      overview.data?.mailboxes[0]?.provider === 'demo');
  const subtitle =
    scopedMailbox?.provider === 'demo'
      ? 'Demo mailbox'
      : scopedMailbox?.email || (isDemo ? 'Demo mailbox' : 'All mailboxes');

  const list = useInfiniteQuery({
    queryKey: ['threads', scope, search],
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) => {
      const params = new URLSearchParams();
      if (scope.mailboxId) params.set('mailboxId', scope.mailboxId);
      if (scope.folderId) params.set('folderId', scope.folderId);
      if (search) params.set('search', search);
      if (pageParam) params.set('cursor', pageParam);
      return mailRequest(`/threads?${params}`, threadPageSchema, { signal });
    },
    getNextPageParam: (last) => last.nextCursor,
    enabled: overview.isSuccess && accountCount > 0 && view === 'inbox',
    staleTime: 20_000,
    refetchInterval: 15_000,
  });
  const rows = useMemo(() => {
    const deduplicated = new Map<string, ThreadRow>();
    for (const page of list.data?.pages ?? [])
      for (const row of page.items) deduplicated.set(row.id, row);
    return [...deduplicated.values()];
  }, [list.data]);
  const board = useQuery({
    queryKey: assistantKey,
    queryFn: ({ signal }) =>
      mailRequest('/assistant', assistantBoardSchema, { signal }),
    enabled: accountCount > 0,
    staleTime: 20_000,
    refetchInterval: 30_000,
  });
  const queueAction = useMutation({
    mutationFn: (action: AssistantAction) =>
      mailRequest('/assistant/actions', okSchema, jsonRequest('POST', action)),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: assistantKey }),
        client.invalidateQueries({ queryKey: ['threads'] }),
      ]);
    },
    onError: fail,
  });
  const showQueue =
    view === 'inbox' && !search && !scope.folderId && accountCount > 0;
  const activeBoard = useMemo(() => {
    if (!board.data || !scope.mailboxId) return board.data;
    const matches = (source: AssistantMessage) =>
      source.mailboxId === scope.mailboxId;
    return {
      ...board.data,
      loops: board.data.loops.filter(({ source }) => matches(source)),
      gate: board.data.gate.filter(({ source }) => matches(source)),
      snoozed: board.data.snoozed.filter(({ source }) => matches(source)),
      brief: {
        reply: board.data.brief.reply.filter(matches),
        deadlines: board.data.brief.deadlines.filter(({ source }) =>
          matches(source),
        ),
      },
      bundles: board.data.bundles
        .map((bundle) => ({
          ...bundle,
          members: bundle.members.filter(({ source }) => matches(source)),
        }))
        .filter((bundle) => bundle.members.length),
    };
  }, [board.data, scope.mailboxId]);
  function openSource(item: AssistantMessage) {
    openThread(item.threadId);
    setCitedMessage(item.id);
  }
  const openId = view === 'inbox' ? (selected ?? rows[0]?.id) : undefined;
  const currentIndex = rows.findIndex(({ id }) => id === openId);
  const detail = useQuery({
    ...threadQuery(openId ?? ''),
    enabled: Boolean(openId),
  });

  useEffect(() => {
    const events = new EventSource('/api/mail/events');
    const receive = (event: MessageEvent<string>) => {
      try {
        const parsed = mailboxOverviewSchema.parse(JSON.parse(event.data));
        client.setQueryData(overviewKey, parsed);
      } catch {
        // The overview query continues polling if the realtime feed is unavailable.
      }
    };
    events.addEventListener('mailboxes', receive);
    return () => events.close();
  }, [client]);

  const syncSignature = overview.data?.mailboxes
    .map(({ id, lastSyncedAt }) => `${id}:${lastSyncedAt ?? ''}`)
    .join();
  useEffect(() => {
    if (!syncSignature) return;
    void client.invalidateQueries({ queryKey: ['threads'] });
    void client.invalidateQueries({ queryKey: ['thread'] });
  }, [client, syncSignature]);

  function chooseScope(next: Scope) {
    setQueueExpanded(false);
    setView('inbox');
    setSearch('');
    setSearchText('');
    nav.setState({ scope: next, selected: undefined, pane: 'inbox' });
  }

  function openThread(id: string) {
    setCitedMessage(undefined);
    if (pane !== 'reader' && document.activeElement instanceof HTMLElement) {
      returnFocus.current = document.activeElement;
    }
    nav.setState({ selected: id, pane: 'reader' });
    if (pane !== 'reader' && window.matchMedia('(max-width: 759px)').matches) {
      requestAnimationFrame(() =>
        readerBack.current?.focus({ preventScroll: true }),
      );
    }
  }

  function returnToInbox() {
    nav.setState({ pane: 'inbox' });
    requestAnimationFrame(() => {
      const origin = returnFocus.current;
      if (origin?.isConnected && origin.getClientRects().length)
        origin.focus({ preventScroll: true });
      else inboxHeading.current?.focus({ preventScroll: true });
    });
  }

  function fail(problem: unknown) {
    setActionError(
      problem instanceof Error
        ? problem.message
        : 'Quill could not complete the request.',
    );
  }

  async function mailboxChanged(mailbox?: Mailbox) {
    setConnect(false);
    setActionError('');
    if (mailbox) chooseScope({ mailboxId: mailbox.id });
    await Promise.all([
      client.invalidateQueries({ queryKey: overviewKey }),
      client.invalidateQueries({ queryKey: ['threads'] }),
    ]);
  }

  const addDemo = useMutation({
    mutationFn: () =>
      mailRequest('/accounts/demo', mailboxSchema, { method: 'POST' }),
    onSuccess: mailboxChanged,
    onError: fail,
  });

  const refresh = useMutation({
    mutationFn: async () => {
      const mailboxes = scopedMailbox
        ? [scopedMailbox]
        : (overview.data?.mailboxes ?? []);
      await Promise.all(
        mailboxes
          .filter(({ provider }) => provider !== 'demo')
          .map(({ id }) =>
            mailRequest(`/accounts/${id}/sync`, okSchema, { method: 'POST' }),
          ),
      );
      await mailboxChanged();
    },
    onError: fail,
  });

  const remove = useMutation({
    mutationFn: (id: string) =>
      mailRequest(`/accounts/${id}`, okSchema, { method: 'DELETE' }),
    onSuccess: async (_, id) => {
      setDisconnect(null);
      if (
        scope.mailboxId === id ||
        rows.some((row) => row.id === selected && row.mailboxId === id)
      )
        chooseScope({});
      await mailboxChanged();
    },
    onError: (problem) => {
      setDisconnect(null);
      fail(problem);
    },
  });

  const images = useMutation({
    mutationFn: (preference: { sender: string; trusted: boolean }) =>
      mailRequest(
        '/image-preferences',
        okSchema,
        jsonRequest('PUT', preference),
      ),
    onSuccess: async () => client.invalidateQueries({ queryKey: ['thread'] }),
    onError: fail,
  });

  function draftsChanged() {
    void client.invalidateQueries({ queryKey: ['drafts'] });
  }

  function openCompose(source?: {
    id: string;
    mode: 'reply' | 'reply-all' | 'forward';
    suggestion?: { jobId: string; index: number };
    mailboxId?: string;
    starter?: 'follow-up' | 'delegate' | 'triage-reply';
  }) {
    if (overview.isPending) return;
    const mailboxId = source
      ? (source.mailboxId ?? detail.data?.mailboxId)
      : (scopedMailbox?.id ?? overview.data?.mailboxes[0]?.id);
    if (!mailboxId) {
      setConnect(true);
      return;
    }
    if (opening.current) return;
    opening.current = true;
    void mailRequest(
      '/drafts',
      draftSchema,
      jsonRequest('POST', {
        mailboxId,
        sourceMessageId: source?.id,
        mode: source?.mode,
        suggestion: source?.suggestion,
        starter: source?.starter,
      }),
    )
      .then(setComposer, fail)
      .finally(() => {
        opening.current = false;
      });
  }

  function openSavedDraft(id: string) {
    if (opening.current) return;
    opening.current = true;
    void mailRequest(`/drafts/${id}`, draftSchema)
      .then(setComposer, fail)
      .finally(() => {
        opening.current = false;
      });
  }

  const undo = useMutation({
    mutationFn: (id: string) =>
      mailRequest(`/drafts/${id}/undo`, draftSchema, { method: 'POST' }),
    onSuccess: (draft) => {
      setSendToast(null);
      draftsChanged();
      setComposer(draft);
    },
    onError: (error) => {
      setSendToast(null);
      draftsChanged();
      fail(error);
    },
  });

  const canArchive =
    view === 'inbox' &&
    !search &&
    (!scopedFolder || scopedFolder.role === 'inbox');
  const archive = useMutation({
    mutationFn: (id: string) =>
      mailRequest(`/threads/${id}/archive`, okSchema, { method: 'POST' }),
    onMutate: async (id) => {
      const key = ['threads', scope, search];
      await client.cancelQueries({ queryKey: key });
      const previous = client.getQueryData<typeof list.data>(key);
      if (previous)
        client.setQueryData(key, {
          ...previous,
          pages: previous.pages.map((page) => ({
            ...page,
            items: page.items.filter((item) => item.id !== id),
          })),
        });
      if (openId === id) nav.setState({ selected: undefined, pane: 'inbox' });
      return { previous, key };
    },
    onError: (error, _id, backup) => {
      if (backup?.previous) client.setQueryData(backup.key, backup.previous);
      fail(error);
    },
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['threads'] }),
        client.invalidateQueries({ queryKey: assistantKey }),
      ]);
    },
  });

  function focusSearch() {
    setQueueExpanded(false);
    setView('inbox');
    nav.setState({ pane: 'inbox' });
    requestAnimationFrame(() => searchInput.current?.focus());
  }

  function openList(next: 'drafts' | 'outbox') {
    setView(next);
    nav.setState({ pane: 'inbox', selected: undefined });
  }

  const target = detail.data?.messages.at(-1)?.id;
  const commands: MailCommand[] = [
    { title: 'Compose message', shortcut: 'C', run: () => openCompose() },
    { title: 'Search mail', shortcut: '/', run: focusSearch },
    { title: 'Go to all inboxes', run: () => chooseScope({}) },
    { title: 'Open drafts', run: () => openList('drafts') },
    { title: 'Open outbox', run: () => openList('outbox') },
    {
      title: 'Reply',
      shortcut: 'R',
      disabled: !target,
      run: () => {
        if (target) openCompose({ id: target, mode: 'reply' });
      },
    },
    {
      title: 'Reply all',
      shortcut: 'A',
      disabled: !target,
      run: () => {
        if (target) openCompose({ id: target, mode: 'reply-all' });
      },
    },
    {
      title: 'Forward',
      shortcut: 'F',
      disabled: !target,
      run: () => {
        if (target) openCompose({ id: target, mode: 'forward' });
      },
    },
    {
      title: 'Archive conversation',
      shortcut: 'E',
      disabled: !openId || !canArchive,
      run: () => {
        if (openId && !archive.isPending) archive.mutate(openId);
      },
    },
    {
      title: 'Next conversation',
      shortcut: 'J',
      disabled: !rows[currentIndex + 1] || currentIndex < 0,
      run: () => {
        const next = rows[currentIndex + 1];
        if (next) openThread(next.id);
      },
    },
    {
      title: 'Previous conversation',
      shortcut: 'K',
      disabled: currentIndex < 1,
      run: () => {
        const previous = rows[currentIndex - 1];
        if (previous) openThread(previous.id);
      },
    },
    { title: 'Refresh mail', run: () => refresh.mutate() },
    { title: 'Connect a mailbox', run: () => setConnect(true) },
    { title: 'Compose preferences', run: () => setSettings(true) },
    { title: 'Ask Inbox', run: () => setAiDialog('ask') },
    { title: 'AI settings', run: () => setAiDialog('settings') },
    {
      title: 'Up next',
      run: () => {
        chooseScope({});
        setQueueExpanded(true);
      },
    },
    { title: 'The Brief', run: () => setAssistant('brief') },
    { title: 'Open Loops', run: () => setAssistant('loops') },
    { title: 'Smart Bundles', run: () => setAssistant('bundles') },
    { title: 'Triage Mode', run: () => setAssistant('triage') },
    { title: 'Gate', run: () => setAssistant('gate') },
    { title: 'Snoozed', run: () => setAssistant('snoozed') },
    { title: 'People', run: () => setAssistant('people') },
    { title: 'AI activity', run: () => setAssistant('activity') },
  ];
  const activeCommands = useRef(commands);
  activeCommands.current = commands;
  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      const nativeDialog = document.querySelector('dialog[open]');
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === 'k' &&
        !event.altKey
      ) {
        if (
          !nativeDialog ||
          nativeDialog.classList.contains('command-dialog')
        ) {
          event.preventDefault();
          setPalette((value) => !value);
        }
        return;
      }
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.isComposing ||
        event.repeat ||
        nativeDialog
      )
        return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest('input,textarea,select,[contenteditable=true]')
      )
        return;
      const command = activeCommands.current.find(
        (item) =>
          !item.disabled &&
          item.shortcut?.toLowerCase() === event.key.toLowerCase(),
      );
      if (command) {
        event.preventDefault();
        command.run();
      }
    }
    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  }, []);

  const busyMailbox = (
    scope.mailboxId ? [scopedMailbox] : (overview.data?.mailboxes ?? [])
  ).find(
    (mailbox) =>
      mailbox?.syncStatus === 'syncing' || mailbox?.syncStatus === 'queued',
  );
  const recentError = (
    scope.mailboxId ? [scopedMailbox] : (overview.data?.mailboxes ?? [])
  ).find((mailbox) => mailbox?.syncStatus === 'error');
  const empty = overview.isSuccess && accountCount === 0;
  const loneDemo = (overview.data?.mailboxes ?? []).some(
    (mailbox) => mailbox.provider === 'demo',
  );

  return (
    <main
      className="mail-workspace"
      data-theme={dark ? 'dark' : 'light'}
      data-pane={pane}
    >
      <header className="desk-toolbar" aria-label="Quill toolbar">
        <div className="desk-brand">
          <QuillMark />
          <span>Quill</span>
          <button
            type="button"
            className="icon-button"
            aria-label={dark ? 'Use light theme' : 'Use dark theme'}
            title={dark ? 'Use light theme' : 'Use dark theme'}
            onClick={changeAppearance}
          >
            {dark ? <Sun size={17} /> : <Moon size={17} />}
          </button>
        </div>
        <div className="thread-search">
          <Search size={16} />
          <input
            ref={searchInput}
            aria-label="Search mail"
            value={searchText}
            maxLength={350}
            placeholder="Search mail…"
            onChange={(event) => {
              if (view !== 'inbox' || pane !== 'inbox') {
                setView('inbox');
                nav.setState({ pane: 'inbox' });
              }
              setQueueExpanded(false);
              setSearchText(event.target.value);
            }}
          />
          {searchText ? (
            <button
              type="button"
              className="search-clear"
              aria-label="Clear search"
              onClick={() => {
                setSearchText('');
                searchInput.current?.focus();
              }}
            >
              ×
            </button>
          ) : (
            <kbd>/</kbd>
          )}
        </div>
        <div className="column-tools">
          <button
            className="action-button desk-compose"
            aria-label="Compose"
            type="button"
            onClick={() => openCompose()}
          >
            <SquarePen size={17} /> <span>Compose</span>
          </button>
          <button
            className="icon-button icon-outlined"
            aria-label="Command palette"
            title="Command palette (Ctrl or Cmd + K)"
            type="button"
            onClick={() => setPalette(true)}
          >
            <Command size={17} />
          </button>
          <button
            className="icon-button icon-outlined"
            aria-label="Refresh inbox"
            title="Refresh inbox"
            disabled={refresh.isPending}
            type="button"
            onClick={() => {
              setActionError('');
              refresh.mutate();
            }}
          >
            <RefreshCw
              size={17}
              className={refresh.isPending ? 'spinning' : undefined}
            />
          </button>
        </div>
      </header>
      <aside className="mail-sidebar" aria-label="Mailboxes and folders">
        <nav className="sidebar-navigation">
          <button
            type="button"
            className={
              scope.mailboxId ||
              scope.folderId ||
              view !== 'inbox' ||
              search ||
              queueExpanded
                ? 'nav-button'
                : 'nav-button current'
            }
            onClick={() => chooseScope({})}
          >
            <Inbox size={18} />
            <span>All inboxes</span>
          </button>
          <button
            className={view === 'drafts' ? 'nav-button current' : 'nav-button'}
            type="button"
            onClick={() => openList('drafts')}
          >
            <FileText size={17} />
            <span>Drafts</span>
          </button>
          <button
            className={view === 'outbox' ? 'nav-button current' : 'nav-button'}
            type="button"
            onClick={() => openList('outbox')}
          >
            <Timer size={17} />
            <span>Outbox</span>
          </button>
          <button
            className="nav-button"
            type="button"
            onClick={() => setAiDialog('ask')}
          >
            <Sparkles size={17} />
            <span>Ask Inbox</span>
          </button>
          <button
            className="nav-button"
            type="button"
            onClick={() => setAiDialog('settings')}
          >
            <Settings2 size={17} />
            <span>AI settings</span>
          </button>
          <button
            className={
              showQueue && queueExpanded ? 'nav-button current' : 'nav-button'
            }
            aria-current={showQueue && queueExpanded ? 'page' : undefined}
            type="button"
            onClick={() => {
              chooseScope({});
              setQueueExpanded(true);
            }}
          >
            <ListTodo size={17} />
            <span>Up next</span>
          </button>
          <button
            className="nav-button compact-appearance"
            type="button"
            onClick={changeAppearance}
          >
            {dark ? <Sun size={17} /> : <Moon size={17} />}{' '}
            {dark ? 'Use light theme' : 'Use dark theme'}
          </button>
          <div className="nav-heading">
            <h2>Mailboxes</h2>
            <button
              className="icon-button"
              aria-label="Connect a mailbox"
              title="Connect a mailbox"
              type="button"
              onClick={() => setConnect(true)}
            >
              <Plus size={16} />
            </button>
          </div>
          {overview.isPending && (
            <p className="sidebar-note">Loading mailboxes…</p>
          )}
          {(overview.data?.mailboxes ?? []).map((mailbox) => {
            const active = scope.mailboxId === mailbox.id;
            const Icon = mailbox.provider === 'demo' ? FlaskConical : Mail;
            const scopedFolders = (overview.data?.folders ?? []).filter(
              ({ mailboxId }) => mailboxId === mailbox.id,
            );
            return (
              <div className="nav-account" key={mailbox.id}>
                <button
                  type="button"
                  className={active ? 'nav-button current' : 'nav-button'}
                  onClick={() => chooseScope({ mailboxId: mailbox.id })}
                  title={mailbox.email}
                >
                  <Icon size={17} />
                  <span>
                    {mailbox.provider === 'demo'
                      ? 'Demo mailbox'
                      : mailbox.email}
                  </span>
                  {active ? (
                    <ChevronDown size={14} />
                  ) : (
                    <ChevronRight size={14} />
                  )}
                </button>
                {active &&
                  mailbox.syncStatus === 'error' &&
                  mailbox.provider !== 'demo' &&
                  mailbox.provider !== 'imap' && (
                    <button
                      className="nav-button"
                      type="button"
                      onClick={() => setConnect(true)}
                    >
                      Reconnect mailbox
                    </button>
                  )}
                {active && (
                  <AccountFolders
                    folders={scopedFolders}
                    selected={scope.folderId}
                    onFolder={(folderId) =>
                      chooseScope({ mailboxId: mailbox.id, folderId })
                    }
                    onDisconnect={() => setDisconnect(mailbox)}
                  />
                )}
              </div>
            );
          })}
          {!loneDemo && (
            <button
              className="nav-button nav-add"
              type="button"
              onClick={() => addDemo.mutate()}
              disabled={addDemo.isPending}
            >
              <FlaskConical size={16} />
              <span>
                {addDemo.isPending ? 'Preparing demo…' : 'Try demo mailbox'}
              </span>
            </button>
          )}
        </nav>
        <div className="sidebar-user">
          <Avatar name={account.email} />
          <div>
            <strong>Quill account</strong>
            <span title={account.email}>{account.email}</span>
          </div>
          <button
            className="icon-button"
            type="button"
            aria-label="Compose preferences"
            title="Compose preferences"
            onClick={() => setSettings(true)}
          >
            <Settings2 size={17} />
          </button>
          <button
            className="icon-button"
            aria-label="Sign out"
            title="Sign out"
            disabled={signingOut}
            type="button"
            onClick={signOut}
          >
            <LogOut size={17} />
          </button>
        </div>
      </aside>

      <section className="thread-column" aria-label={title}>
        <div className="thread-column-header">
          <div>
            <p>{subtitle}</p>
            <h1 ref={inboxHeading} tabIndex={-1}>
              {title}
            </h1>
          </div>
        </div>
        {busyMailbox && (
          <div className="sync-banner" role="status">
            <RefreshCw size={14} className="spinning" />
            <span>
              {busyMailbox.syncFolder
                ? `Syncing ${busyMailbox.syncFolder}`
                : 'Preparing mailbox sync'}
            </span>
            {busyMailbox.syncTotal > 0 && (
              <progress
                max={busyMailbox.syncTotal}
                value={busyMailbox.syncProcessed}
                aria-label="Mailbox sync progress"
              />
            )}
          </div>
        )}
        {recentError && (
          <div className="sync-banner sync-error" role="status">
            <CircleAlert size={15} />
            <span>Mailbox sync failed. Use Refresh to retry.</span>
          </div>
        )}
        {showQueue && (
          <Queue
            board={activeBoard}
            failed={board.isError}
            expanded={queueExpanded}
            onExpand={setQueueExpanded}
            open={openSource}
            draft={(item, starter) =>
              openCompose({
                id: item.id,
                mailboxId: item.mailboxId,
                mode: 'reply',
                starter,
              })
            }
            complete={(item) =>
              queueAction.mutate({
                kind: 'loop',
                messageId: item.source.id,
                loop: item.kind,
                done: true,
              })
            }
            busy={queueAction.isPending}
            navigate={setAssistant}
            bundles={(threads, title) =>
              queueAction.mutate({ kind: 'clear', threads, title })
            }
          />
        )}
        <div className="inbox-list-body" hidden={showQueue && queueExpanded}>
          {view !== 'inbox' ? (
            <div className="draft-list">
              {drafts.isPending ? (
                <div className="list-status">Loading drafts…</div>
              ) : drafts.isError ? (
                <div className="list-status">
                  <p>Couldn’t load drafts.</p>
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() => void drafts.refetch()}
                  >
                    Try again
                  </button>
                </div>
              ) : (
                (drafts.data ?? [])
                  .filter((draft) =>
                    view === 'drafts'
                      ? draft.status === 'draft' || draft.status === 'failed'
                      : draft.status !== 'draft',
                  )
                  .map((draft) => (
                    <div className="draft-list-row" key={draft.id}>
                      <FileText size={19} />
                      <div>
                        <strong>{draft.subject || '(No subject)'}</strong>
                        <small>
                          {draft.deliveryNote ??
                            (draft.dueAt
                              ? `Scheduled · ${new Date(draft.dueAt).toLocaleString()}`
                              : draft.status === 'draft'
                                ? draft.to.join(', ') || 'No recipients'
                                : draft.status)}
                        </small>
                      </div>
                      {draft.status === 'draft' || draft.status === 'failed' ? (
                        <button
                          className="secondary-button"
                          type="button"
                          onClick={() => openSavedDraft(draft.id)}
                        >
                          Edit draft
                        </button>
                      ) : draft.status === 'queued' ? (
                        <button
                          className="secondary-button"
                          type="button"
                          disabled={undo.isPending}
                          onClick={() => undo.mutate(draft.id)}
                        >
                          Cancel send
                        </button>
                      ) : null}
                    </div>
                  ))
              )}
              {drafts.isSuccess &&
                !(drafts.data ?? []).some((draft) =>
                  view === 'drafts'
                    ? draft.status === 'draft' || draft.status === 'failed'
                    : draft.status !== 'draft',
                ) && (
                  <div className="list-status">
                    <h2>
                      {view === 'drafts' ? 'No drafts' : 'Outbox is empty'}
                    </h2>
                  </div>
                )}
            </div>
          ) : overview.isError || list.isError ? (
            <div className="list-status">
              <CircleAlert size={23} />
              <h2>Couldn’t load mail</h2>
              {search && list.error && <p>{list.error.message}</p>}
              <button
                className="secondary-button"
                type="button"
                onClick={() =>
                  void Promise.all([overview.refetch(), list.refetch()])
                }
              >
                Try again
              </button>
            </div>
          ) : empty ? (
            <div className="list-status">
              <Inbox size={27} />
              <h2>No mailboxes yet</h2>
              <p>Connect an account to get started.</p>
              <button
                className="secondary-button mobile-demo-button"
                type="button"
                onClick={() => setConnect(true)}
              >
                <Plus size={16} /> Connect mailbox
              </button>
              <button
                className="secondary-button mobile-demo-button"
                type="button"
                onClick={() => addDemo.mutate()}
                disabled={addDemo.isPending}
              >
                <FlaskConical size={16} />{' '}
                {addDemo.isPending ? 'Preparing demo…' : 'Open demo mailbox'}
              </button>
            </div>
          ) : overview.isPending || list.isPending ? (
            <div className="list-status" role="status">
              Loading conversations…
            </div>
          ) : rows.length === 0 ? (
            <div className="list-status">
              <Inbox size={27} />
              <h2>
                {search
                  ? 'No matches'
                  : busyMailbox
                    ? 'Checking for mail'
                    : 'Nothing in this folder'}
              </h2>
              <p>
                {busyMailbox
                  ? 'Messages will appear as they sync.'
                  : search
                    ? 'Try a different term or filter.'
                    : 'New messages will appear here.'}
              </p>
            </div>
          ) : (
            <ThreadList
              key={`${scope.mailboxId ?? ''}:${scope.folderId ?? ''}:${search}`}
              rows={rows}
              selected={openId}
              onOpen={openThread}
              onArchive={
                canArchive && !archive.isPending
                  ? (id) => archive.mutate(id)
                  : undefined
              }
              onWarm={(id) => void client.prefetchQuery(threadQuery(id))}
              next={list.hasNextPage}
              nextPending={list.isFetchingNextPage}
              onNext={() => void list.fetchNextPage()}
            />
          )}
        </div>
      </section>

      <section className="reader-column" aria-label="Conversation">
        <header className="reader-toolbar">
          <button
            ref={readerBack}
            className="icon-button reader-back"
            aria-label="Back to inbox"
            type="button"
            onClick={returnToInbox}
          >
            <ArrowLeft size={19} />
          </button>
          <div className="reader-breadcrumb">
            <span>{title}</span>
            <ChevronRight size={14} />
            <strong>Conversation</strong>
          </div>
          {currentIndex >= 0 && (
            <div className="reader-steps">
              <button
                className="icon-button"
                aria-label="Previous conversation"
                title="Previous conversation"
                type="button"
                disabled={currentIndex === 0}
                onClick={() => {
                  const previous = rows[currentIndex - 1];
                  if (previous) openThread(previous.id);
                }}
              >
                <ChevronLeft size={19} />
              </button>
              <button
                className="icon-button"
                aria-label="Next conversation"
                title="Next conversation"
                type="button"
                disabled={currentIndex >= rows.length - 1}
                onClick={() => {
                  const next = rows[currentIndex + 1];
                  if (next) openThread(next.id);
                }}
              >
                <ChevronRight size={19} />
              </button>
            </div>
          )}
        </header>
        {view !== 'inbox' ? (
          <div className="reader-empty">
            <span className="empty-emblem">
              <FileText size={28} />
            </span>
            <h2>{view === 'drafts' ? 'Drafts' : 'Outbox'}</h2>
            <p>
              {view === 'drafts'
                ? 'Open a draft to pick up where you left off.'
                : 'Review scheduled and recently sent mail.'}
            </p>
          </div>
        ) : empty ? (
          <div className="reader-empty">
            <span className="empty-emblem">
              <Inbox size={32} />
            </span>
            <h2>Set up your inbox</h2>
            <p>Connect a mailbox or explore Quill with sample messages.</p>
            <div className="empty-actions">
              <button
                className="action-button"
                type="button"
                onClick={() => setConnect(true)}
              >
                <Plus size={17} /> Connect mailbox
              </button>
              <button
                className="secondary-button"
                type="button"
                onClick={() => addDemo.mutate()}
                disabled={addDemo.isPending}
              >
                <FlaskConical size={16} />{' '}
                {addDemo.isPending ? 'Preparing demo…' : 'Open demo mailbox'}
              </button>
            </div>
          </div>
        ) : openId && detail.data ? (
          <ThreadMessages
            key={detail.data.id}
            thread={detail.data}
            summary={rows.find(({ id }) => id === detail.data?.id)?.summary}
            actions={(() => {
              const source =
                detail.data.messages.find(
                  (message) => message.id === citedMessage,
                ) ?? detail.data.messages.at(-1);
              const threadId = detail.data.id;
              return (
                source && (
                  <div
                    className="reader-actionbar"
                    role="group"
                    aria-label="Conversation actions"
                  >
                    <button
                      type="button"
                      className="action-button"
                      aria-label="Reply to conversation"
                      onClick={() =>
                        openCompose({ id: source.id, mode: 'reply' })
                      }
                    >
                      <Reply size={16} /> Reply
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      aria-label="Snooze conversation"
                      onClick={() =>
                        setSnooze({
                          id: threadId,
                          sender: source.senderAddress,
                        })
                      }
                    >
                      <Clock3 size={16} /> Snooze
                    </button>
                    {canArchive && (
                      <button
                        type="button"
                        className="secondary-button"
                        aria-label="Archive conversation"
                        disabled={archive.isPending}
                        onClick={() => archive.mutate(threadId)}
                      >
                        <Archive size={16} /> Archive
                      </button>
                    )}
                  </div>
                )
              );
            })()}
            context={(() => {
              const loop = board.data?.loops.find(
                (item) =>
                  item.source.threadId === detail.data?.id &&
                  item.status !== 'done' &&
                  (item.kind === 'promised' || item.kind === 'waiting'),
              );
              return (
                loop && (
                  <div className="reader-loop">
                    <ListTodo size={17} />
                    <div>
                      <strong>
                        {loop.kind === 'promised'
                          ? 'You promised'
                          : 'Waiting on a reply'}
                        {loop.status === 'overdue' ? ' · Overdue' : ''}
                      </strong>
                      <p>{loop.text}</p>
                    </div>
                    <button
                      type="button"
                      className="queue-action"
                      disabled={queueAction.isPending}
                      onClick={() =>
                        queueAction.mutate({
                          kind: 'loop',
                          messageId: loop.source.id,
                          loop: loop.kind,
                          done: true,
                        })
                      }
                    >
                      <Check size={15} /> Done
                    </button>
                  </div>
                )
              );
            })()}
            citedMessage={citedMessage}
            onSuggest={(messageId) =>
              setSuggestions({ threadId: detail.data!.id, messageId })
            }
            imagesPending={images.isPending}
            onImages={(sender, trusted) => images.mutate({ sender, trusted })}
            dark={dark}
            onCompose={(id, mode) => openCompose({ id, mode })}
          />
        ) : openId && detail.isError ? (
          <div className="reader-empty">
            <CircleAlert size={28} />
            <h2>Conversation unavailable</h2>
            <button
              className="secondary-button"
              type="button"
              onClick={() => void detail.refetch()}
            >
              Try again
            </button>
          </div>
        ) : (
          <div className="reader-empty">
            <span className="empty-emblem">
              <Mail size={30} />
            </span>
            <h2>
              {openId ? 'Opening conversation…' : 'No conversation selected'}
            </h2>
          </div>
        )}
      </section>

      <nav className="mobile-nav" aria-label="Primary">
        <button
          type="button"
          aria-current={pane !== 'accounts' && !search ? 'page' : undefined}
          onClick={() => chooseScope({})}
        >
          <Inbox size={20} /> Inbox
        </button>
        <button
          type="button"
          aria-current={pane === 'accounts' ? 'page' : undefined}
          onClick={() => nav.setState({ pane: 'accounts' })}
        >
          <FolderIcon size={20} /> Mailboxes
        </button>
        <button
          type="button"
          aria-current={pane !== 'accounts' && search ? 'page' : undefined}
          onClick={focusSearch}
        >
          <Search size={20} /> Search
        </button>
      </nav>

      {oauthNotice && (
        <div className="workspace-notice" role="status">
          <span>{oauthNotice}</span>
          <button
            type="button"
            className="icon-button"
            aria-label="Dismiss mailbox status"
            onClick={() => setOAuthNotice(undefined)}
          >
            <X size={17} />
          </button>
        </div>
      )}
      {assistant && (
        <AssistantPanel
          initial={assistant}
          close={() => setAssistant(undefined)}
          open={(item: AssistantMessage) => {
            setAssistant(undefined);
            if (view !== 'inbox') chooseScope({ mailboxId: item.mailboxId });
            openSource(item);
          }}
          compose={(item, starter) => {
            openCompose({
              id: item.id,
              mailboxId: item.mailboxId,
              mode: starter === 'delegate' ? 'forward' : 'reply',
              starter,
            });
          }}
          archive={async (id) => {
            await archive.mutateAsync(id);
          }}
        />
      )}
      {snooze && (
        <SnoozeDialog
          threadId={snooze.id}
          sender={snooze.sender}
          close={() => setSnooze(undefined)}
          saved={() => {
            setSnooze(undefined);
            nav.setState({ selected: undefined, pane: 'inbox' });
            void client.invalidateQueries({ queryKey: ['threads'] });
            void client.invalidateQueries({ queryKey: assistantKey });
          }}
        />
      )}
      {aiDialog === 'ask' && (
        <AskInbox
          mailboxes={overview.data?.mailboxes ?? []}
          mailboxId={scope.mailboxId}
          close={() => setAiDialog(null)}
          onCitation={(threadId, messageId) => {
            setAiDialog(null);
            if (view !== 'inbox') chooseScope({});
            openThread(threadId);
            setCitedMessage(messageId);
          }}
        />
      )}
      {aiDialog === 'settings' && (
        <AiSettingsDialog
          close={() => setAiDialog(null)}
          saved={() => void client.invalidateQueries({ queryKey: ['threads'] })}
        />
      )}
      {suggestions && (
        <ReplySuggestions
          {...suggestions}
          close={() => setSuggestions(undefined)}
          useDraft={(jobId, index) => {
            setSuggestions(undefined);
            openCompose({
              id: suggestions.messageId,
              mode: 'reply',
              suggestion: { jobId, index },
            });
          }}
        />
      )}
      {palette && (
        <CommandPalette close={() => setPalette(false)} commands={commands} />
      )}
      {settings && (
        <ComposeSettings
          close={() => setSettings(false)}
          saved={() => {
            setSettings(false);
            void preferences.refetch();
          }}
        />
      )}
      {composer && (
        <Composer
          key={composer.id}
          initial={composer}
          mailboxes={overview.data?.mailboxes ?? []}
          undoSeconds={preferences.data?.undoSeconds ?? 15}
          close={() => setComposer(null)}
          changed={draftsChanged}
          queued={(draft) => {
            setComposer(null);
            setSendToast(draft);
            draftsChanged();
          }}
        />
      )}
      {sendToast && !actionError && (
        <div className="send-toast" role="status">
          <Timer size={17} />
          <span>
            {toastWait > 35
              ? 'Message scheduled'
              : `Sending in ${Math.max(0, toastWait)}s`}
          </span>
          <button
            className="secondary-button"
            disabled={undo.isPending}
            type="button"
            onClick={() => undo.mutate(sendToast.id)}
          >
            Undo send
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Dismiss send notice"
            onClick={() => setSendToast(null)}
          >
            ×
          </button>
        </div>
      )}

      {actionError && (
        <div className="mail-action-error" role="alert">
          <CircleAlert size={17} />
          <span>{actionError}</span>
          <button
            className="secondary-button"
            type="button"
            onClick={() => setActionError('')}
          >
            Dismiss
          </button>
        </div>
      )}
      {connect && (
        <ConnectDialog
          close={() => setConnect(false)}
          connected={(mailbox) => void mailboxChanged(mailbox)}
        />
      )}
      {disconnect && (
        <dialog
          className="mail-dialog confirm-dialog"
          aria-labelledby="disconnect-title"
          ref={disconnectDialog}
          onCancel={(event) => {
            event.preventDefault();
            if (!remove.isPending) setDisconnect(null);
          }}
        >
          <h2 id="disconnect-title">Disconnect mailbox?</h2>
          <p>
            Quill will remove its local copy of {disconnect.email}. Your mail
            stays with your provider.
          </p>
          <div className="dialog-actions">
            <button
              className="secondary-button"
              type="button"
              disabled={remove.isPending}
              onClick={() => setDisconnect(null)}
            >
              Cancel
            </button>
            <button
              className="danger-button"
              type="button"
              disabled={remove.isPending}
              onClick={() => remove.mutate(disconnect.id)}
            >
              Disconnect
            </button>
          </div>
        </dialog>
      )}
    </main>
  );
}

function AccountFolders({
  folders,
  selected,
  onFolder,
  onDisconnect,
}: {
  folders: Folder[];
  selected?: string;
  onFolder: (id: string) => void;
  onDisconnect: () => void;
}) {
  const sorted = [...folders].sort(
    (a, b) =>
      Number(b.role === 'inbox') - Number(a.role === 'inbox') ||
      a.name.localeCompare(b.name),
  );
  return (
    <div className="nested-folders">
      {sorted.map((folder) => {
        const Icon =
          folderIcons[folder.role as keyof typeof folderIcons] ?? FolderIcon;
        return (
          <button
            type="button"
            key={folder.id}
            className={
              selected === folder.id ? 'nav-button current' : 'nav-button'
            }
            onClick={() => onFolder(folder.id)}
          >
            <Icon size={15} />
            <span>{folder.name}</span>
          </button>
        );
      })}
      <button
        className="nav-button disconnect-action"
        type="button"
        onClick={onDisconnect}
      >
        <Trash2 size={15} />
        <span>Disconnect</span>
      </button>
    </div>
  );
}

function ThreadList({
  rows,
  selected,
  onOpen,
  onWarm,
  onArchive,
  next,
  nextPending,
  onNext,
}: {
  rows: ThreadRow[];
  selected?: string;
  onOpen: (id: string) => void;
  onWarm: (id: string) => void;
  onArchive?: (id: string) => void;
  next: boolean;
  nextPending: boolean;
  onNext: () => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const touchOrigin = useRef<{ x: number; y: number } | undefined>(undefined);
  const virtual = useVirtualizer({
    count: rows.length + Number(next),
    getScrollElement: () => scroller.current,
    getItemKey: (index) => rows[index]?.id ?? 'next',
    estimateSize: () => 84,
    overscan: 5,
  });
  return (
    <div className="thread-scroller" ref={scroller} aria-label="Conversations">
      <div
        className="thread-virtual"
        style={{ height: virtual.getTotalSize() }}
      >
        {virtual.getVirtualItems().map((item) => {
          const row = rows[item.index];
          const position = {
            transform: `translateY(${item.start}px)`,
            height: item.size,
          };
          if (!row)
            return (
              <div
                className="virtual-row load-more"
                key={item.key}
                style={position}
              >
                <button
                  className="secondary-button"
                  type="button"
                  disabled={nextPending}
                  onClick={onNext}
                >
                  {nextPending ? 'Loading…' : 'Load more conversations'}{' '}
                  <ArrowRight size={15} />
                </button>
              </div>
            );
          const sender = displaySender(row.sender);
          return (
            <div className="virtual-row" key={item.key} style={position}>
              <button
                className={
                  selected === row.id ? 'thread-row selected' : 'thread-row'
                }
                type="button"
                aria-pressed={selected === row.id}
                onClick={() => onOpen(row.id)}
                onPointerEnter={() => onWarm(row.id)}
                onTouchStart={(event) => {
                  const point = event.touches[0];
                  touchOrigin.current = point
                    ? { x: point.clientX, y: point.clientY }
                    : undefined;
                }}
                onTouchEnd={(event) => {
                  const point = event.changedTouches[0];
                  const start = touchOrigin.current;
                  touchOrigin.current = undefined;
                  if (
                    point &&
                    start &&
                    start.x - point.clientX > 90 &&
                    Math.abs(start.y - point.clientY) < 40
                  )
                    onArchive?.(row.id);
                }}
                onFocus={() => onWarm(row.id)}
              >
                <Avatar name={sender} small />
                <span className="thread-row-copy">
                  <span className="thread-sender">
                    <strong>{sender}</strong>
                    <time dateTime={row.latestAt}>
                      {shortDate.format(new Date(row.latestAt))}
                    </time>
                  </span>
                  <span className="thread-subject">
                    <span>{row.subject || '(No subject)'}</span>
                    {row.messageCount > 1 && <small>{row.messageCount}</small>}
                    {row.unread && (
                      <span
                        className="unread-dot"
                        role="img"
                        aria-label="Unread"
                      />
                    )}
                  </span>
                  <span className="thread-preview">
                    {row.summary && (
                      <Sparkles
                        className="row-summary-icon"
                        size={12}
                        aria-label="Summary"
                      />
                    )}
                    {(row.summary ?? row.preview).trim().replace(/\s+/g, ' ') ||
                      '(No preview)'}
                  </span>
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
