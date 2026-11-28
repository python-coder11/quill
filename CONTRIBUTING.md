# Contributing to Quill

Use the [README](README.md) to start the local services and run the app. Use a
topic branch and make focused Conventional Commits such as
`fix(auth): expire stale sessions`. Include the tests you ran in your PR.

Before opening a PR, run `pnpm lint`, `pnpm typecheck`, `pnpm test`,
`pnpm build`, and `pnpm format:check`. For browser changes, run
`pnpm test:e2e` against the local database. For schema changes, run
`pnpm db:generate` and commit the reviewed migration and snapshot together.
Use local test accounts and synthetic messages in tests and examples.
