# Deploy Quill on Railway

Quill uses five services in one Railway project. The `web` service is the
public HTTPS entry point. Railway private networking connects it to
`api`, which shares `Postgres` and `Redis` with `worker`.

## 1. Push to GitHub

Create a GitHub repository under the account you want Railway to use.
Keep it private if appropriate. Push Quill's committed `main` branch
and check that `.env` is absent from GitHub. Railway only needs access to
this repository. For a new GitHub repository, replace `OWNER/REPO` with its
path and run these commands from your Quill checkout.

```sh
git remote add origin https://github.com/OWNER/REPO.git
git push -u origin main
```

If the checkout already has an `origin`, check `git remote -v` and push to
the intended repository.

## 2. Create the project and data services

1. In Railway, choose **New Project → Empty Project** and name it **Quill**.
2. Select **New → Docker Image** and enter `pgvector/pgvector:pg17`. Rename
   the service to `Postgres`. This PostgreSQL image includes the vector
   extension used by Quill's migration.
3. Add a volume in the service settings at `/var/lib/postgresql/data`.
   Open **Variables** and set these values, then deploy the service.
   Use a random hexadecimal password, for example from `openssl rand -hex 32`.

   | Variable            | Value                  |
   | ------------------- | ---------------------- |
   | `POSTGRES_DB`       | `quill`                |
   | `POSTGRES_USER`     | `quill`                |
   | `POSTGRES_PASSWORD` | The generated password |

4. Select **New → Database → Add Redis** and name the service `Redis`.
   Keep PostgreSQL and Redis on private networking.

## 3. Set up the application services

1. Create three empty services named `web`, `api`, and `worker`.
2. In each service's **Settings**, leave the root directory at the repository
   root. Set the Railway config file to the matching path below. Each service
   uses the root Dockerfile and its own start command.

   | Service  | Config file                 |
   | -------- | --------------------------- |
   | `web`    | `/apps/web/railway.json`    |
   | `api`    | `/apps/api/railway.json`    |
   | `worker` | `/apps/worker/railway.json` |

3. In **web → Settings → Networking**, generate a public domain and use
   target port `3000`. Copy the exact HTTPS URL.
4. In each service's **Variables** tab, add the rows below. Railway resolves
   the references in `${{…}}`. The private DNS names can also be confirmed in
   each service's **Networking** tab.
5. In each service's **Settings → Source**, connect the same GitHub repository,
   choose `main`, and enable automatic deploys. If Railway asks for repository
   access, give its GitHub app access to Quill. Apply the staged changes if
   Railway presents an **Apply changes** button.

### web

| Variable  | Value                                         |
| --------- | --------------------------------------------- |
| `PORT`    | `3000`                                        |
| `API_URL` | `http://${{api.RAILWAY_PRIVATE_DOMAIN}}:4000` |

`API_URL` is a Docker build argument. Redeploy web after changing it.

### api

| Variable              | Value                                                                                                |
| --------------------- | ---------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`        | `postgresql://quill:${{Postgres.POSTGRES_PASSWORD}}@${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:5432/quill` |
| `REDIS_URL`           | `${{Redis.REDIS_URL}}`                                                                               |
| `APP_URL`             | The exact public HTTPS URL of `web`                                                                  |
| `SESSION_SECRET`      | Generate with `openssl rand -hex 32`                                                                 |
| `ENCRYPTION_KEY`      | Generate a separate value with `openssl rand -hex 32`                                                |
| `API_HOST`            | `::`                                                                                                 |
| `API_PORT` and `PORT` | Set each to `4000`                                                                                   |
| `ALLOW_LOCAL_MAIL`    | `false`                                                                                              |

The API config runs `pnpm db:migrate` before each release. Give the API
deployment a chance to finish its first migration before relying on the
worker. Keep a secure backup of `ENCRYPTION_KEY` for existing mailboxes.

### worker

| Variable                 | Value                     |
| ------------------------ | ------------------------- |
| `DATABASE_URL`           | `${{api.DATABASE_URL}}`   |
| `REDIS_URL`              | `${{Redis.REDIS_URL}}`    |
| `ENCRYPTION_KEY`         | `${{api.ENCRYPTION_KEY}}` |
| `WORKER_HOST`            | `::`                      |
| `WORKER_PORT` and `PORT` | Set each to `4001`        |
| `ALLOW_LOCAL_MAIL`       | `false`                   |

The demo mailbox works without provider credentials. To offer AI for private
mailboxes, set `OPENAI_API_KEY` as a sealed variable on both **api** and
**worker**. Set matching `OPENAI_CHAT_MODEL` and `OPENAI_EMBEDDING_MODEL`
values on both services if using models other than the defaults in
[.env.example](.env.example). Private mailbox AI still requires opt-in in Quill.

### Optional Gmail and Outlook connections

For Gmail, enable the Gmail API in a Google Cloud project, configure the OAuth
consent screen, and create a Web application credential. Register
`<APP_URL>/api/mail/oauth/gmail/callback` as an authorized redirect URI. Add test
accounts during testing. Google’s restricted-scope requirements apply to external
production use.

For Outlook and Microsoft 365, create a Microsoft Entra Web app registration
that supports the account types you intend to accept. Register
`<APP_URL>/api/mail/oauth/microsoft/callback` as a Web redirect URI and allow
delegated `User.Read`, `Mail.ReadWrite`, and `Mail.Send`. Some tenants require
administrator consent.

Set the configured provider’s client ID and secret on both **api** and
**worker**. The variables are `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
`MICROSOFT_CLIENT_ID`, and `MICROSOFT_CLIENT_SECRET`. Seal each secret in
Railway. Redeploy both services. The provider button appears in **Connect a
mailbox**. With a test account, verify consent, sync, attachments, and send.

## 4. Verify

1. In Railway's **Deployments** view, wait for all five services to be active.
2. Open your web URL followed by `/health` and `/api/health`. Both should
   return `{"status":"ok"}`.
3. Create a Quill account, select **Open demo mailbox**, compose a message
   from the demo mailbox, and check that it appears under **Sent**.
   Demo messages stay inside Quill. To seed it from a runtime terminal after
   creating the account, use `pnpm db:seed test-account@example.com`.
4. Push an ordinary commit to `main` and confirm that Railway starts new app
   deployments without changing the data service volumes.

SMTP egress depends on your Railway plan. Test port 465 or 587 for the chosen
mail provider before connecting a real mailbox. The demo mailbox and other
local functions work without SMTP egress.
