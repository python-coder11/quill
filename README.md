# Quill

Quill is an email client in development. Connect an IMAP/SMTP mailbox to read
mail, or open a demo mailbox with more than 275 fictional messages. Quill
includes a unified inbox, conversations, drafts, search, and an installable
web app. Phase 3 adds thread summaries, editable reply suggestions, voice
matching, and inbox answers that link to their source messages.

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
supports password-based IMAP and SMTP with TLS. Gmail and Microsoft OAuth are
available when their application credentials are configured.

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

Private mailbox AI is off by default. To enable the provider, set
`OPENAI_API_KEY` in the API and worker environment, restart both services,
and opt in under **AI settings**. The default models are GPT-4.1 mini and
text-embedding-3-small. The demo mailbox uses local summaries, reply templates,
and excerpt search, and makes zero provider calls.

| Feature               | Data sent to OpenAI after opt-in                                                   |
| --------------------- | ---------------------------------------------------------------------------------- |
| Summaries and updates | A bounded set of plain-text thread excerpts and subjects                           |
| Reply drafting        | The user’s instructions, up to four excerpts, and an optional local style profile  |
| Ask Inbox             | The question and up to eight retrieved excerpts with numbered references           |
| Semantic search       | Short subject/body excerpts for indexing and the user’s search query for retrieval |

Quill removes recognizable email addresses and quoted history from excerpts where
possible. It keeps attachments, raw HTML, account credentials, and recipient
lists out of provider calls. Style learning uses final messages from Sent, so
edits contribute after a draft is reviewed and sent. Only the compact learned
profile is shared for personalized drafting. Drafts always require explicit
approval to send.

OpenAI’s API excludes customer data from training by default. Quill sets
`store: false` for chat completions. Provider abuse-monitoring retention is
governed by the OpenAI API account. Quill stores job results and embeddings
in its own database and clears private results, embeddings, and profiles when
you disable private AI. The 30-day usage view shows estimated token charges
for validated provider responses. [OpenAI API data controls](https://platform.openai.com/docs/guides/your-data)

## Inbox assistant

Open **The Brief** to find replies, commitments, dates, and collapsed digests.
Use the assistant’s tabs to review Open Loops, correct a Smart Bundle, triage
mail, screen senders in Gate, check snoozes, or browse People. Activity shows
reversible actions and switches for individual checks.

Phase 4 checks run inside Quill. They use explainable rules over recent mail
and mailbox metadata, so date, risk, and tone flags can miss context. Gate
screening is opt-in and holds mail in Quill while leaving provider folders
alone. Clearing a noise bundle hides the current conversations in Quill’s
inbox and appears in Activity for undo. A new message can bring the conversation
back. Triage archive uses the provider’s archive action. For newly imported
subscriptions with an HTTPS unsubscribe header, Quill shows the destination
and lets you open the provider’s form. The demo uses a local mute action.

Snoozes resurface at their chosen time, after a matching reply or its fallback,
or when Quill gains focus on a laptop-sized device with a mouse or trackpad.
“No reply” snoozes return to the inbox early when the reply arrives and fall
back to the selected deadline otherwise. Undoing an automated resurface pauses
it for at least another day. Regret Guard reviews saved drafts without sending
them. Its suggested wording is editable and the sender makes the final call.

## Native mail providers and iPhone groundwork

Gmail and Outlook can connect by OAuth when their application credentials are
configured. Follow the [deployment instructions](DEPLOY.md) for provider setup.
Gmail sync uses history checkpoints and Microsoft Graph uses folder delta
links. Google Workspace verification and Microsoft tenant consent depend on
your provider registration. Large Microsoft MIME sends may exceed Graph’s
single-request size limit. Existing IMAP/SMTP connections remain available.

The API publishes its [OpenAPI document](https://web-production-1e554805.up.railway.app/api/openapi.json).
Use `pnpm api:generate` to refresh the checked-in contract and typed TypeScript
client. See the [iPhone plan](docs/ios.md) and [security checklist](SECURITY.md).
