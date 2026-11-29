import type { StyleProfile } from '@quill/ai';
import type { AiOutput, AiRequest, AiSettings } from '@quill/shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  pgEnum,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

const date = (name: string) => timestamp(name, { withTimezone: true });
const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    createdAt: date('created_at').defaultNow().notNull(),
  },
  (table) => [
    check('users_email_lowercase', sql`${table.email} = lower(${table.email})`),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: date('expires_at').notNull(),
  },
  (table) => [
    index('sessions_user_idx').on(table.userId),
    index('sessions_expiry_idx').on(table.expiresAt),
  ],
);

export const mailboxSyncStatus = pgEnum('mailbox_sync_status', [
  'queued',
  'syncing',
  'ready',
  'error',
]);

export const mailboxAccounts = pgTable(
  'mailbox_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    provider: text('provider').notNull(),
    encryptedCredentials: text('encrypted_credentials'),
    syncStatus: mailboxSyncStatus('sync_status').notNull().default('queued'),
    syncFolder: text('sync_folder'),
    syncProcessed: integer('sync_processed').notNull().default(0),
    syncTotal: integer('sync_total').notNull().default(0),
    lastSyncedAt: date('last_synced_at'),
    lastAttemptAt: date('last_attempt_at'),
    syncRequestedAt: date('sync_requested_at'),
    providerCursors: jsonb('provider_cursors'),
    createdAt: date('created_at').defaultNow().notNull(),
  },
  (table) => [
    unique().on(table.userId, table.provider, table.email),
    index('mailbox_provider_attempt_idx').on(
      table.provider,
      table.lastAttemptAt,
    ),
  ],
);

export const folders = pgTable(
  'folders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    mailboxId: uuid('mailbox_id')
      .notNull()
      .references(() => mailboxAccounts.id, { onDelete: 'cascade' }),
    remoteKey: text('remote_key').notNull(),
    name: text('name').notNull(),
    role: text('role'),
    uidValidity: bigint('uid_validity', { mode: 'bigint' }),
    lastUid: bigint('last_uid', { mode: 'bigint' }),
    highestModSeq: bigint('highest_mod_seq', { mode: 'bigint' }),
  },
  (table) => [
    unique().on(table.mailboxId, table.remoteKey),
    unique().on(table.mailboxId, table.id),
  ],
);

export const threads = pgTable(
  'threads',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    mailboxId: uuid('mailbox_id')
      .notNull()
      .references(() => mailboxAccounts.id, { onDelete: 'cascade' }),
    subject: text('subject').notNull().default(''),
    latestMessageAt: date('latest_message_at').notNull(),
    normalizedSubject: text('normalized_subject').notNull().default(''),
  },
  (table) => [
    index('threads_mailbox_subject_idx').on(
      table.mailboxId,
      table.normalizedSubject,
      table.latestMessageAt,
    ),
    index('threads_mailbox_latest_idx').on(
      table.mailboxId,
      table.latestMessageAt.desc(),
    ),
    unique().on(table.mailboxId, table.id),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    mailboxId: uuid('mailbox_id')
      .notNull()
      .references(() => mailboxAccounts.id, { onDelete: 'cascade' }),
    threadId: uuid('thread_id').notNull(),
    messageId: text('message_id'),
    contentKey: text('content_key'),
    nativeId: text('native_id'),
    inReplyTo: text('in_reply_to'),
    references: text('references')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    sender: text('sender').notNull(),
    senderAddress: text('sender_address'),
    replyTo: text('reply_to')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    recipients: text('recipients')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    subject: text('subject').notNull().default(''),
    bodyText: text('body_text').notNull().default(''),
    sanitizedHtml: text('sanitized_html'),
    receivedAt: date('received_at').notNull(),
    orphanedAt: date('orphaned_at'),
    search: tsvector('search').generatedAlwaysAs(
      sql`to_tsvector('simple'::regconfig, subject || ' ' || body_text)`,
    ),
    embedding: vector('embedding', { dimensions: 1536 }),
    embeddingModel: text('embedding_model'),
    unsubscribeUrl: text('unsubscribe_url'),
  },
  (table) => [
    foreignKey({
      columns: [table.mailboxId, table.threadId],
      foreignColumns: [threads.mailboxId, threads.id],
    }).onDelete('cascade'),
    unique().on(table.mailboxId, table.id),
    unique().on(table.mailboxId, table.contentKey),
    unique().on(table.mailboxId, table.nativeId),
    index('messages_reply_idx').on(table.mailboxId, table.inReplyTo),
    index('messages_references_idx').using('gin', table.references),
    index('messages_thread_received_idx').on(table.threadId, table.receivedAt),
    index('messages_mailbox_message_id_idx').on(
      table.mailboxId,
      table.messageId,
    ),
    index('messages_search_idx').using('gin', table.search),
    index('messages_embedding_idx')
      .using('hnsw', table.embedding.op('vector_cosine_ops'))
      .where(sql`${table.embedding} is not null`),
  ],
);

export const folderMessages = pgTable(
  'folder_messages',
  {
    mailboxId: uuid('mailbox_id').notNull(),
    folderId: uuid('folder_id').notNull(),
    messageId: uuid('message_id').notNull(),
    remoteKey: text('remote_key').notNull(),
    nativeSyncEpoch: uuid('native_sync_epoch'),
    seen: boolean('seen').notNull().default(false),
    flags: text('flags')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
  },
  (table) => [
    primaryKey({ columns: [table.folderId, table.remoteKey] }),
    foreignKey({
      columns: [table.mailboxId, table.folderId],
      foreignColumns: [folders.mailboxId, folders.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.mailboxId, table.messageId],
      foreignColumns: [messages.mailboxId, messages.id],
    }).onDelete('cascade'),
    index('folder_messages_visible_idx').on(table.folderId, table.messageId),
    index('folder_messages_message_idx').on(table.mailboxId, table.messageId),
  ],
);

export const attachments = pgTable(
  'attachments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    partKey: text('part_key').notNull(),
    filename: text('filename'),
    mediaType: text('media_type').notNull(),
    size: bigint('size', { mode: 'number' }),
    contentId: text('content_id'),
    storageKey: text('storage_key'),
    content: bytea('content'),
  },
  (table) => [unique().on(table.messageId, table.partKey)],
);

export const userSettings = pgTable('user_settings', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  settings: jsonb('settings')
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
});

export const trustedImageSenders = pgTable(
  'trusted_image_senders',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sender: text('sender').notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.sender] })],
);

export const draftStatus = pgEnum('draft_status', [
  'draft',
  'queued',
  'sending',
  'sent',
  'failed',
  'unknown',
]);

export const drafts = pgTable(
  'drafts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    mailboxId: uuid('mailbox_id')
      .notNull()
      .references(() => mailboxAccounts.id, { onDelete: 'cascade' }),
    threadId: uuid('thread_id').references(() => threads.id, {
      onDelete: 'set null',
    }),
    sourceMessageId: uuid('source_message_id').references(() => messages.id, {
      onDelete: 'set null',
    }),
    mode: text('mode'),
    to: text('to')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    cc: text('cc')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    bcc: text('bcc')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    subject: text('subject').notNull().default(''),
    text: text('text').notNull().default(''),
    html: text('html').notNull().default(''),
    revision: integer('revision').notNull().default(1),
    status: draftStatus('status').notNull().default('draft'),
    dueAt: date('due_at'),
    claimedAt: date('claimed_at'),
    deliveredAt: date('delivered_at'),
    deliveryNote: text('delivery_note'),
    updatedAt: date('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('drafts_mailbox_updated_idx').on(table.mailboxId, table.updatedAt),
    index('drafts_status_due_idx').on(table.status, table.dueAt),
  ],
);

export const draftAttachments = pgTable(
  'draft_attachments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    draftId: uuid('draft_id')
      .notNull()
      .references(() => drafts.id, { onDelete: 'cascade' }),
    filename: text('filename').notNull(),
    mediaType: text('media_type').notNull(),
    size: integer('size').notNull(),
    inline: boolean('inline').notNull().default(false),
    content: bytea('content').notNull(),
  },
  (table) => [index('draft_files_draft_idx').on(table.draftId)],
);

export const aiPreferences = pgTable('ai_preferences', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  settings: jsonb('settings').notNull().$type<AiSettings>(),
  changedAt: date('changed_at').defaultNow().notNull(),
});

export const aiStatus = pgEnum('ai_status', [
  'queued',
  'running',
  'ready',
  'failed',
]);

export const aiJobs = pgTable(
  'ai_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    mailboxId: uuid('mailbox_id')
      .notNull()
      .references(() => mailboxAccounts.id, { onDelete: 'cascade' }),
    threadId: uuid('thread_id').references(() => threads.id, {
      onDelete: 'cascade',
    }),
    key: text('key').notNull(),
    kind: text('kind').notNull(),
    model: text('model').notNull(),
    demo: boolean('demo').notNull(),
    request: jsonb('request').notNull().$type<AiRequest>(),
    sourceVersion: text('source_version').notNull(),
    since: date('since'),
    status: aiStatus('status').default('queued').notNull(),
    output: jsonb('output').$type<AiOutput>(),
    updatedAt: date('updated_at').defaultNow().notNull(),
  },
  (table) => [
    unique().on(table.userId, table.key),
    index('ai_jobs_status_updated_idx').on(table.status, table.updatedAt),
    index('ai_jobs_thread_kind_idx').on(
      table.threadId,
      table.kind,
      table.updatedAt.desc(),
    ),
  ],
);

export const aiThreadViews = pgTable(
  'ai_thread_views',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    threadId: uuid('thread_id')
      .notNull()
      .references(() => threads.id, { onDelete: 'cascade' }),
    viewedThrough: date('viewed_through').notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.threadId] })],
);

export const aiUsage = pgTable(
  'ai_usage',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    model: text('model').notNull(),
    input: integer('input').notNull(),
    output: integer('output').notNull(),
    microdollars: integer('microdollars'),
    createdAt: date('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('ai_usage_user_created_idx').on(table.userId, table.createdAt),
  ],
);

export const aiStyleProfiles = pgTable(
  'ai_style_profiles',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    mailboxId: uuid('mailbox_id')
      .notNull()
      .references(() => mailboxAccounts.id, { onDelete: 'cascade' }),
    fingerprint: text('fingerprint').notNull(),
    profile: jsonb('profile').notNull().$type<StyleProfile>(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.mailboxId] })],
);

export const assistantState = pgTable(
  'assistant_state',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    key: text('key').notNull(),
    value: jsonb('value'),
    revision: uuid('revision').notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.kind, table.key] })],
);

export const assistantActivity = pgTable(
  'assistant_activity',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    changes: jsonb('changes').notNull().$type<
      {
        kind: string;
        key: string;
        before: unknown;
        beforeRevision?: string;
        revision: string | null;
      }[]
    >(),
    createdAt: date('created_at').notNull().defaultNow(),
    undone: boolean('undone').notNull().default(false),
  },
  (table) => [
    index('assistant_activity_owner_date_idx').on(
      table.userId,
      table.createdAt.desc(),
    ),
  ],
);

export const pushDevices = pgTable(
  'push_devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    fingerprint: text('fingerprint').notNull(),
    sealedToken: text('sealed_token').notNull(),
    environment: text('environment').notNull(),
    updatedAt: date('updated_at').notNull().defaultNow(),
  },
  (table) => [unique().on(table.userId, table.fingerprint, table.environment)],
);
