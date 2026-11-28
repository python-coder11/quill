# Quill

Quill is an email client in development. Connect an IMAP/SMTP mailbox to read
mail, or open a demo mailbox with more than 275 fictional messages. Phase 2
includes a unified inbox, per-mailbox folders, conversations, and a safe
reader on desktop and mobile, plus compose, drafts, search, and an installable web app.

## Local setup

Install Node.js 24, Docker with Compose v2 and BuildKit, and pnpm 11.25.0.
Corepack can select the version in `package.json` after `corepack enable`.

```sh
pnpm install --frozen-lockfile
cp .env.example .env
```

Run `openssl rand -hex 32` twice and paste the distinct values into
`SESSION_SECRET` and `ENCRYPTION_KEY` in `.env`. Preserve the encryption key
alongside your database backups. The worker needs it to open existing mailbox credentials.

```sh
docker compose up -d --wait
pnpm db:migrate
pnpm dev
```

Open [localhost:3000](http://localhost:3000) and create a Quill account with a
password of at least 12 characters. Choose **Open demo mailbox** to explore
sample mail or **Connect mailbox** to enter provider credentials. On a narrow
screen, the **Mailboxes** tab opens account and folder navigation. The Quill
account is separate from any mailbox you connect.

For local signup and demo alone, run `docker compose up -d --wait postgres redis`
instead of starting GreenMail. To stop Compose while retaining its data volumes,
run `docker compose down`.

### Connect a mailbox

Enter the mailbox address and choose **Find settings** for domains Quill knows.
Examples include Gmail, iCloud, Yahoo, Fastmail, and consumer Outlook. You can
override the settings or enter both servers manually, including a separate
SMTP username and password. Use the app password provided by your mail
service when required.

Quill verifies credentials on both servers before saving the account. Phase 1
supports password-based IMAP and SMTP with TLS. Some providers, particularly
Microsoft 365 and organizations using Google Workspace, enforce OAuth or
disable SMTP authentication. Settings discovery will still show a suggested
configuration for known domains, and connection will fail when the provider
requires OAuth.

For the local GreenMail mailbox, set `ALLOW_LOCAL_MAIL=true` in `.env` and
restart `pnpm dev`. Use `demo@quill.test` as the mailbox email,
`demo` as the username and password, and `127.0.0.1` as both hosts. Choose
**None (local test only)** for both security settings. The IMAP port is
`3143` and SMTP is `3025`. GreenMail holds mail in memory.

## Architecture

```mermaid
flowchart LR
    Browser -->|HTTP + SSE| Web["Next.js web"]
    Web -->|Same-origin proxy| API["Fastify / Zod / OpenAPI"]
    API -->|Account and mail queries| DB[("PostgreSQL + pgvector")]
    API -->|Mailbox IDs| Redis[("Redis / BullMQ")]
    Redis --> Worker["Sync worker"]
    Worker -->|UIDs, flags and MIME| Mail["IMAP provider"]
    API -->|Connection verification| Mail
    API -->|Connection verification| SMTP["SMTP provider"]
    Worker -->|Batched writes| DB
```

- `packages/shared` provides client/server schemas and queue identifiers.
- `packages/email-providers` contains the provider interface, ImapFlow and
  Nodemailer adapter, MIME parsing, sanitization, and credential encryption.
- `packages/mail-store` contains the Drizzle schema, demo data, and sync
  persistence shared by API and worker. Migration SQL lives in
  `apps/api/drizzle`.

Initial sync imports each selectable folder in batches and surfaces progress.
Later scans compare UIDs and flags, download new message bodies, and reconcile
moves and expunges. Removed messages disappear from the inbox immediately
after reconciliation. Quill keeps their identities briefly to match moves
across folders scanned at different times. IMAP IDLE wakes sync for Inbox changes
on servers that support it.
Scheduled scans cover other folders and providers without IDLE. Phase 1 keeps
one IDLE connection per mailbox for up to six mailboxes per worker and polls
the rest about once a minute. Messages above 8 MiB are represented by their
envelope. Attachment names and sizes appear in the reader. Downloads for synced messages
are fetched from the provider; the demo mailbox supplies sample files. Opening a conversation displays synced read status. Archive moves
the conversation to the provider’s archive folder.

### API and health

- Web [localhost:3000/health](http://localhost:3000/health)
- API [localhost:3000/api/health](http://localhost:3000/api/health) and [OpenAPI](http://localhost:3000/api/openapi.json)
- Worker [127.0.0.1:4001/health](http://127.0.0.1:4001/health)

Use the hostname in `APP_URL` when accessing the web app. If you change the
API listener port, update both `API_PORT` and `API_URL`.

## Compose and search

Choose **Compose**, or use **Reply**, **Reply all**, or **Forward** under a
message. Drafts save automatically. Upload up to 12 attachments, at most 3 MiB
per file and 5 MiB per draft. PNG, JPEG, GIF, and WebP can be inserted inline. Forwarding includes original
attachments that fit the same limits. Configure a signature and a 10–30 second
undo window in **Compose preferences**. The clock in the composer schedules
delivery for a specific time. **Outbox** shows queued messages and delivery
status. Delivery uses its own queue so initial mailbox sync can run alongside
scheduled mail. Demo delivery stores a message in the demo Sent folder without using
SMTP. Quill surfaces uncertain SMTP results for manual review.

Search supports terms and quoted phrases, plus `from:`, `to:`,
`has:attachment`, `before:YYYY-MM-DD`, `after:YYYY-MM-DD`, and `is:unread`.
Use **Cmd/Ctrl+K** for the command palette or **/** to focus search. On mobile,
swipe left across an inbox conversation to archive it. Install Quill from a
compatible browser on HTTPS or localhost using a production build. Its
offline fallback keeps mail and private attachments out of the browser cache.

See [DEPLOY.md](DEPLOY.md) for the Railway setup.

## Verification

Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and
`pnpm format:check`. Use `pnpm db:generate` to create a migration from a schema
change.

Install Chromium with `pnpm exec playwright install chromium`. With PostgreSQL
and Redis available and migrations applied, run `pnpm test:e2e` for browser
signup, demo browsing, and authorization checks. Playwright starts the app when
it is stopped. For the additional SMTP and IMAP integration test, start
GreenMail, enable `ALLOW_LOCAL_MAIL`, and run `QUILL_TEST_IMAP=1 pnpm test:e2e`.
Tests use synthetic local accounts and mail.

## Privacy and security

The Fastify API owns account authentication. It uses salted scrypt hashes and
revocable PostgreSQL sessions with HTTP-only, SameSite cookies. HTTPS origins
use Secure cookies. Email verification and password recovery are future work.

Mailbox credentials use AES-256-GCM with a random nonce and the mailbox ID as
authenticated data. Jobs carry mailbox IDs. Quill does not log message bodies,
credentials, or provider responses. Network connections require validated
TLS and a public endpoint, with an explicit exception for the loopback test
mail ports.

Quill sanitizes email HTML and renders it in a sandboxed iframe. Remote images
are blocked by default. If you explicitly allow images for a sender, your
browser contacts the image host and may reveal that you opened the message.
The preference is reversible. The sender address shown in an email can be
forged.

### AI data handling

Quill currently makes no AI calls and sends no data to an AI provider. Before adding
AI features, Quill will document the fields and provider involved per feature
and send only what is necessary. The design requires provider settings that
exclude training on user data and explicit approval before sending any draft.

## Next phase

Phase 3 adds the AI provider layer, embeddings, thread summaries, smart reply,
voice matching, cited inbox Q&A, and AI settings and usage.
