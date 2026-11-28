# Working on Quill

Quill uses a pnpm workspace and strict TypeScript. Use Node.js 24 and the pnpm
version in the root package manifest.

- `apps/web` contains the Next.js client. Call the HTTP API through the
  same-origin `/api` proxy.
- `apps/api` owns Fastify routes, Quill authentication, and checked-in migrations.
- `packages/mail-store` owns the Drizzle schema and shared sync persistence.
- `apps/worker` owns Redis/BullMQ background processing.
- `packages/shared` contains the Zod schemas and types used by clients and API.
- `packages/email-providers` owns the mailbox adapter interface and protocols.
- `packages/ai` is reserved for model providers and AI tasks.

Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build` before finishing.
Use `pnpm test:e2e` for browser flows after starting the local dependencies and
migrating the database. Format with `pnpm format`. Add focused regression tests
for behavior changes. Use Conventional Commits and keep each change focused.

Keep transport schemas in Zod and expose validated endpoints through OpenAPI.
Scope mailbox reads and writes to the authenticated owner. Keep credentials,
tokens, email bodies, and sensitive job payloads out of logs. Store provider
credentials only after AES-256-GCM encryption with the environment key. Keep
provider-specific logic out of routes and UI. Keep job handlers idempotent.

Generate migrations with `pnpm db:generate` and review the SQL and snapshot
before committing. Add a new migration for changes to an applied schema.

Complete one user-authorized phase at a time and stop after reporting its
verification and remaining gaps.
