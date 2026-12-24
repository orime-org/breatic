# Development setup

**English** | [简体中文](DEVELOPMENT-CN.md)

This edition deploys on Cloudflare. Other cloud editions exist; for them, contact contact@breatic.ai.

This guide is for changing source code, debugging and contributing. To install and use the product, follow [Personal and LAN deployment](LOCAL.md). Run commands from the repository root unless specified otherwise. Keep a second terminal available for checks while services run.

**This is the source-development workflow:** Node.js runs the application; Docker runs PostgreSQL, Redis and the upload service's media container; Wrangler can run Ingest locally. The web entry point is `http://localhost:8000`. The local-Ingest path needs neither a domain nor a deployed Cloudflare Worker.

**This is not offline development.** The current storage implementation needs real Cloudflare R2. AI features need provider accounts, keys and available quota. An accessible homepage does not prove that storage or generation works.

## 1. Tools and accounts

| Requirement | Purpose |
| --- | --- |
| Git | Clone the repository; extracting a full source ZIP also works |
| Node.js | Use 24.15 or later in the 24 line, the `engines` range in `package.json` |
| pnpm | **9.15.0**, as specified by the root `packageManager`; do not use an arbitrary global version |
| Docker | Running Engine/Desktop with Compose v2 |
| FFmpeg | Host `ffmpeg` and `ffprobe` are used by media verification and voice-sample development tools; application media processing runs in Ingest containers |
| Cloudflare | R2 enabled, with a dedicated development bucket and read/write credentials |
| AI providers | A text provider such as OpenRouter, plus credentials for media models you need; or a single [Orime gateway](https://token.orime.ai) key for every model |

Use a terminal on macOS/Linux. On Windows, use a WSL2 Linux terminal with Docker Desktop integration enabled. Keep Node, pnpm, FFmpeg and source in the same WSL environment. These are not PowerShell commands.

Install the tools, then check:

```bash
node --version
npm install --global pnpm@9.15.0
pnpm --version
docker version
docker compose version
ffmpeg -version
ffprobe -version
```

Expect Node `v24...` at 24.15 or later, pnpm `9.15.0`, and both Docker Client and Server information. If global installation fails on permissions, correct your Node installation permissions or use a user-level Node version manager first.

## 2. Get the source and environment file

```bash
git clone https://github.com/orime-org/breatic.git
cd breatic
cp .env.dev .env
pnpm install --frozen-lockfile
```

For a ZIP, extract it and enter the directory containing **`package.json` and `pnpm-workspace.yaml`**, then start with `cp .env.dev .env`. If repository access requires authentication, download with an authorized GitHub account.

Edit `.env`, leaving `.env.dev` as the template. Do not use `.env.docker`: its addresses are for containers, not host-side Node processes. Do not overwrite an existing `.env`.

Keep one definition per key. Replace sample keys with real credentials and clear unused provider keys; fake values may be treated as configured services.

```dotenv
ENV=dev
COOKIE_DOMAIN=
PORT=3000
COLLAB_PORT=1234
SERVER_HEALTH_PORT=3001
WORKER_HEALTH_PORT=9101
COLLAB_HEALTH_PORT=1235
VITE_DEV_PORT=8000
ALLOWED_ORIGINS=http://localhost:8000
DATABASE_URL=postgres://breatic:breatic@localhost:5432/breatic
YJS_DATABASE_URL=postgres://breatic:breatic@localhost:5432/breatic_yjs
COLLAB_DATABASE_URL=postgres://breatic_collab:breatic_collab@localhost:5432/breatic
REDIS_URL=redis://localhost:6379/0
REDIS_QUEUE_URL=redis://localhost:6379/1
REDIS_STREAM_URL=redis://localhost:6379/2
REDIS_COLLAB_URL=redis://localhost:6379/3
REDIS_KEY_PREFIX=local-breatic
CHARGING_ENABLED=false
EMAIL_BACKEND=disabled
```

`CHARGING_ENABLED=false` turns off credit recording and the corresponding credit checks; **external model charges still apply**. `EMAIL_BACKEND=disabled` sends no email. Email/password registration works without Google OAuth; with `disabled` there is no code step and a recovery code is shown instead; save it. To receive sign-up and password-reset mail locally, start the stack with `pnpm dev:mailpit` instead of `pnpm dev` and read the mail at http://127.0.0.1:8025 (`MAILPIT_HTTP_PORT`).

This guide assumes one local instance. Required free ports are `5432`, `6379`, `3000`, `3001`, `1234`, `1235`, `9101`, `8000` and, for local Ingest, `8787`; with `INTERNAL_API_ENABLED=true`, also `3002`. Do not accidentally connect to another instance's data. See the `.env.dev` header for multi-instance isolation.

## 3. Configure R2 storage

1. Create a dedicated development bucket, for example `breatic-local-yourname`; do not use an existing production bucket.
2. Create **Object Read & Write** R2 S3 credentials scoped to that bucket. Save the Access Key ID, Secret Access Key and account S3 endpoint. These are separate from Wrangler login credentials.
3. Enable the bucket's **Public Development URL**, such as `https://pub-....r2.dev`. Files are publicly readable through their URLs; do not upload confidential material. On an `r2.dev` address the canvas node menu's **Download** opens the file in a new tab; saving it needs a custom domain with the response header rule described in [LOCAL.md](LOCAL.md).
4. Save this bucket CORS rule:

```json
[
  {
    "AllowedOrigins": ["*"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

The rule enables browser reads and image cropping. Uploads go to Ingest, which uses a separate `ALLOWED_ORIGINS` setting in section 4. Configure both.

5. Add a lifecycle rule that deletes objects with the prefix `transfer/` after 1 day. The server refuses request bodies over 1 MiB (`request_body_max_bytes` in `config/limits.yaml`); larger pastes, snapshots and Agent messages are uploaded there as temporary transfer files. See [Object lifecycles](https://developers.cloudflare.com/r2/buckets/object-lifecycles/).

In the root `.env`:

```dotenv
CLOUD_PROVIDER=cloudflare
R2_BUCKET=breatic-local-yourname
R2_ACCESS_KEY=YOUR_R2_ACCESS_KEY_ID
R2_SECRET_KEY=YOUR_R2_SECRET_ACCESS_KEY
R2_S3_ENDPOINT=https://YOUR_ACCOUNT_ID.r2.cloudflarestorage.com
UPLOAD_BASE_URL=https://pub-YOUR_PUBLIC_BUCKET_ID.r2.dev
INGEST_BASE_URL=http://localhost:8787
INGEST_SHARED_SECRET=YOUR_GENERATED_SECRET
```

Replace all `YOUR_...` values. Use the S3 endpoint for `R2_S3_ENDPOINT` and the public read URL for `UPLOAD_BASE_URL`; do not interchange them. Omit trailing slashes.

Generate a shared upload secret:

```bash
node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))'
```

Put it in `.env` as `INGEST_SHARED_SECRET` and retain it for the next step. Do not commit secrets.

Official references: [Public buckets](https://developers.cloudflare.com/r2/buckets/public-buckets/) and [R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/).

## 4. Choose the upload service

If you are not modifying Ingest, you can [deploy it normally](LOCAL.md#cloudflare), set `INGEST_BASE_URL` to its HTTPS URL, use the same shared secret, and add `http://localhost:8000` to the deployed Worker's and R2's origins. That Worker must serve this development stack alone: every stack's `worker` service pulls its Worker's one shared completion outbox, so two stacks on one Worker (another checkout, or your LAN deployment) take each other's upload and generation results. Do not create a local `wrangler.toml` in this development checkout; `pnpm dev` will then skip local Ingest, which is expected for this option. Verify uploads against the actual deployed URL.

Only follow the local steps below, using `8787`, when you need to change or debug Ingest.

### Configure local Ingest and media processing

```bash
cp packages/ingest/wrangler.toml.template packages/ingest/wrangler.toml
cp packages/ingest/.dev.vars.template packages/ingest/.dev.vars
pnpm --filter @breatic/ingest exec wrangler login
pnpm --filter @breatic/ingest exec wrangler whoami
```

Complete browser authorization and confirm the account owns your bucket. With multiple accounts, set `account_id = "YOUR_ACCOUNT_ID"` at the top of `wrangler.toml`.

Replace **every angle-bracket placeholder** in `packages/ingest/wrangler.toml`. Invalid numeric placeholders in the production section still prevent TOML parsing even when running locally.

| Setting | Local-development value |
| --- | --- |
| Top-level `[[r2_buckets]].bucket_name` | Exactly the root `.env`'s `R2_BUCKET` |
| Top-level `[[r2_buckets]].remote` | Keep `true` |
| Top-level `[[containers]].max_instances` | Keep each block's template value; replace remaining placeholders with unquoted integers |
| Top-level `[[containers]].image_vars` | `{ DEV_COPY = "breatic" }` in every top-level container block; when several copies of the repository run on one machine, give each its own name |
| `[dev].port` | Integer `8787` |
| `[vars].ALLOWED_ORIGINS` | `"http://localhost:8000"` |
| `[env.production.vars].ALLOWED_ORIGINS` | For this local-only setup, fill with `"http://localhost:8000"` to complete the template |
| `[[env.production.r2_buckets]].bucket_name` | For this local-only setup, use the same development bucket |
| `[[env.production.containers]].max_instances` | Keep each block's template value; replace remaining placeholders with unquoted integers |

Keep every `image_build_context = "../.."` line and the template's `compatibility_date`, `compatibility_flags`, Durable Object bindings and `exports`. Filling production fields here only makes the template valid; **this local workflow does not run `deploy:worker`**. For a deployed upload service, configure cloud resources using the [Cloudflare deployment steps](LOCAL.md#cloudflare).

Edit `packages/ingest/.dev.vars`:

```dotenv
INGEST_SHARED_SECRET=YOUR_GENERATED_SECRET
```

The secret must exactly match the root `.env`. Do not put bucket, port or CORS settings, or any model key, in `.dev.vars`.

**Upgrading an existing local configuration:** a `wrangler.toml` copied from an older template needs, at the top level and again under `[env.production]`, the `COMPLETIONS` Durable Object binding, the `CompletionOutbox` `exports` entry and the four `[[workflows]]` blocks (`UPLOAD_FINISH_WORKFLOW`, `FETCH_WORKFLOW`, `PEAKS_WORKFLOW`, `MEDIA_MEASURE_WORKFLOW`) copied from `wrangler.toml.template`, and `[assets]` at the top level with `[env.production.assets]` under it (`directory = "./assets"`), which serve the font set every Timeline preview with text reads; delete any `HARNESS_` line in `.dev.vars`, which nothing reads. Until then `pnpm dev` does not start the local Worker: it prints `ingest Worker: wrangler.toml lacks … so it is not starting` (or `wrangler.toml has no [assets], so it is not starting`, or `.dev.vars leaves … unset`) with the missing names, and the rest of the stack starts as usual; a Worker started directly with `wrangler dev` answers every request with 500 naming what is missing. Each checkout runs its own local Worker on its own port; never point two checkouts at one.

`remote = true` makes the local Worker write to real R2. Without it, files land in simulated local storage while the application still reads from public R2 URLs, resulting in missing assets. See [R2 Worker local development](https://developers.cloudflare.com/r2/get-started/workers-api/).

## 5. Configure AI capabilities

Every model call goes through the provider layer, which tries a text model's upstreams in weight order and a media model's from the cheapest, its top-up fee in it, and skips any whose key is not set. Each upstream reads its key from the variable named by `key_env` in `config/provider/upstreams.yaml`. Set your `OPENROUTER_API_KEY` in `.env` and confirm access and quota for the configured models: text models are routed to a vendor's own API when its key is set and otherwise to OpenRouter (`config/provider/llm.yaml`). Leave unused `OPENAI_API_KEY`, `GOOGLE_API_KEY`, `ANTHROPIC_API_KEY` and `DEEPSEEK_API_KEY` empty.

The OpenRouter key also runs the image, video, audio and speech models bound on OpenRouter; the others run on WaveSpeed and need `WAVESPEED_API_KEY`. Each model lists its upstreams in `config/provider/media/<type>.yaml`. Every model stays in the list whatever is configured; a run of one with no configured upstream is refused, naming the variables it needs. Unconfigured models are outside your current acceptance checks.

`ORIME_API_KEY` is the key of the [Orime model gateway](https://token.orime.ai). Left empty, calls use the direct keys above. Once it is set, every model call on the deployment's keys (media generation, language models, reading media, web animation) goes through the gateway alone, at the prices the gateway publishes, whatever other keys are set; a user's own keys (BYOK) still go to their own provider. The gateway key does not cover the Agent's web and image search: set `BRAVE_SEARCH_API_KEY` for that and leave `ORIME_SEARCH_ENABLED=false`, since only an official gateway key may search there.

Google sign-in, real SMTP email and Brave search are optional integrations. Without written authorization from Orime, Inc., an instance must run in Self-Deployment Mode with `COMMERCE_API_URL` blank, selling no credits or memberships (LICENSE sections 10 and 11). Configure them in the relevant `.env.dev` sections when needed. Enabling `CHARGING_ENABLED` does not solve model-provider quota issues.

## 6. Start databases and run both migrations

After the root `.env` exists:

```bash
docker compose up -d postgres redis
docker compose ps postgres redis
```

Wait for both services to report `healthy`. **Keep `postgres redis` in the command**; omitting them starts the separate GHCR-image deployment stack.

For a fresh volume, initialization creates both `breatic` and `breatic_yjs`. Check:

```bash
docker compose exec postgres psql -U breatic -d postgres -c '\l'
```

If an older volume lacks `breatic_yjs`, create it only after confirming its absence:

```bash
docker compose exec postgres psql -U breatic -d postgres -c 'CREATE DATABASE breatic_yjs;'
```

Build the packages imported by the migration script before migrating:

```bash
pnpm exec turbo run build --filter=@breatic/core...
pnpm db:migrate
pnpm db:check-watermark
```

Migration should report business-database success, then Yjs-database success, then `✓ collab login ready`, and exit successfully. That last step creates collab's own login from `COLLAB_DATABASE_URL`, which can write only the few tables collab owns; collab does not start without it. The watermark check must also succeed. Running only `pnpm install` before migrating fails because `packages/core/dist/index.js` has not been built.

These steps target a new database. Back up existing data before upgrading. For historical migration-timestamp problems, read the report from `pnpm db:journal-repair` before deciding to repair; do not experiment with existing migration records.

## 7. Start the application

Keep Docker running and execute from the repository root:

```bash
pnpm dev
```

Leave the terminal open. The command builds dependencies and starts web, API, background jobs, collaboration and, when configured, local Ingest. The first local Ingest start downloads base images and builds the media container; duration depends on connectivity and hardware.

If you chose local Ingest but see `ingest Worker: no wrangler.toml here`, complete section 4. Developers using deployed Ingest need no local Worker. Do not use `--enable-containers=false` when validating video metadata and covers.

Open **http://localhost:8000**. Do not mix `localhost` and `127.0.0.1`; cookies and CORS origins differ. Register your own account, complete your personal Studio/handle setup and create a project. There is no shared default administrator account or login bypass.

## 8. Verify actual behavior

From another terminal in the same checkout:

```bash
curl --fail http://localhost:3001/healthz
curl --fail http://localhost:9101/healthz
curl --fail http://localhost:1235/healthz
curl --fail --output /dev/null http://localhost:8000
curl --fail -i -X OPTIONS http://localhost:8787/ \
  -H 'Origin: http://localhost:8000' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: x-upload-token,content-type'
```

If using deployed Ingest, substitute its URL for `http://localhost:8787/`. The first three probes should return HTTP 200, the web page should load, and upload preflight should allow `http://localhost:8000`. Preflight checks reachability and the allowed origin, not secrets, R2 bindings or successful writes; actual uploads verify those.

In the browser:

- [ ] Register, sign out and sign back in; create and reopen a project.
- [ ] In that project, create a Document Space and two Canvas Spaces, give them distinct names and switch between them. Write a short script in the document and add content to both canvases; reload and confirm that each Space retains its own content.
- [ ] Open the same Space in two tabs, edit and see synchronized changes; reload and confirm persistence. Repeat for both Canvas and Document Spaces.
- [ ] Upload an image, reload and complete a crop operation.
- [ ] Upload a short video and check its cover, media information and playback.
- [ ] Send a text-model message and receive a complete response.
- [ ] Complete a generation using a configured model; its result appears and remains after reloading.

A feature is verified only when its check succeeds. Healthy services do not prove valid storage credentials, model keys or quota.

With `pnpm dev` still running in another terminal, install browser dependencies and run the default checks:

```bash
pnpm typecheck
pnpm test
pnpm --filter @breatic/web exec playwright install chromium
pnpm --filter @breatic/web test:smoke
pnpm --filter @breatic/web test:visual
```

On Linux, install missing browser system libraries as Playwright directs. Run the two browser suites sequentially, not concurrently. The default suites omit external-model/storage scenarios and do not replace manual checks above. See [Test requirements](../docs/TEST-MANDATE.md).

## 9. Stop, restart and update

Stop the application with `Ctrl+C` in the `pnpm dev` terminal. Stop this checkout's infrastructure:

```bash
docker compose stop postgres redis
```

Start again:

```bash
docker compose up -d postgres redis
pnpm dev
```

These commands affect local processes, not a deployed Cloudflare Worker. Databases live in Docker named volumes and assets in R2. Stopping processes does not delete them. **Do not use `docker compose down -v`**, which deletes this project's database volumes. Restart `pnpm dev` after environment or Ingest configuration changes.

Before updating, stop the application and back up both databases while their container remains running. Timestamped filenames avoid overwriting older backups:

```bash
mkdir -p backups
backup_stamp=$(date +%Y%m%d-%H%M%S)
docker compose exec -T postgres pg_dump -U breatic -Fc breatic > "backups/breatic-${backup_stamp}.dump"
docker compose exec -T postgres pg_dump -U breatic -Fc breatic_yjs > "backups/breatic_yjs-${backup_stamp}.dump"
```

Check command success, keep backups somewhere safe and do not commit them. These dumps do not include R2 files. For a Git checkout:

```bash
git pull --ff-only
pnpm install --frozen-lockfile
pnpm exec turbo run build --filter=@breatic/core...
pnpm db:migrate
pnpm db:check-watermark
pnpm dev
```

After an update that changes `wrangler.toml.template` or `.dev.vars.template`, compare your local copies with them (section 4 lists the latest additions). ZIP users should download the new source and preserve their `.env`, Ingest configuration and secrets. Keep the directory name/location consistent: changing the default Compose project name can make old data appear missing by selecting new volumes. Repeat section 8 after upgrading. Reverting source alone does not guarantee rollback after database migrations.

## 10. Troubleshooting

| Symptom | Check or action |
| --- | --- |
| pnpm ignores overrides/patches or rejects the lockfile | Require version 9.15.0; do not delete the lockfile or upgrade dependencies to bypass the error |
| Docker has only Client information | Start the daemon/Desktop and check WSL integration |
| Address already in use | Check section 2's ports; stop conflicting instances or update ports and all matching origins together |
| Missing `core/dist/index.js` | Run the dependency build in section 6 |
| Missing `breatic_yjs`, tables or columns | Check both database URLs and run both migrations and the watermark check |
| Database password mismatch | Existing volumes keep their original password; editing the template does not change it |
| Wrangler cannot parse configuration | Replace all placeholders, especially container `max_instances` values and `[dev].port`; numbers are unquoted |
| Wrangler cannot access R2 | Check `wrangler whoami`, account ID and bucket ownership; S3 credentials do not replace Wrangler authorization |
| Upload returns 401 | Match the two shared secrets and restart |
| Upload CORS error | Match Ingest's origin to the page exactly, with no trailing slash |
| Uploaded file returns 404 | Check `remote=true`, matching buckets, public access and `UPLOAD_BASE_URL` |
| Images display but cropping fails | Configure GET CORS on the R2 public endpoint, not just upload CORS |
| Video has no cover or media image build fails | Inspect Ingest output, Docker, downloads and build context; do not disable the container |
| ffmpeg/ffprobe not found during media verification or voice-sample work | Verify both host commands in the same terminal used for development checks |
| Model credentials/quota errors | Check the selected provider, clear unused fake keys and inspect API/Worker logs |
| Login returns to the sign-in screen | Keep `ENV=dev`, empty `COOKIE_DOMAIN` and consistent `localhost:8000` access |
| No email arrives | `disabled` and `console` deliver nothing (`console` logs only each mail's recipient and subject); run `pnpm dev:mailpit` to read mail locally, or configure SMTP |

Infrastructure logs: `docker compose logs --tail=100 postgres redis`. For application logs, start with the `pnpm dev` terminal and `logs/`. Remove secrets, cookies and signed upload tokens before sharing logs.

## Google sign-in (optional)

Create a Google OAuth **Web application** client and add one **Authorized redirect URI** per deployment: `<first ALLOWED_ORIGINS item>/api/v1/auth/google/callback` when `COOKIE_DOMAIN` is set, otherwise `<origin>/api/v1/auth/google/callback` for each origin that offers Google sign-in (when the API has its own host, `API_PUBLIC_URL` takes the place of `<origin>/api/v1`). Development registers `http://localhost:8000/api/v1/auth/google/callback`. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`; the server reads both, and the sign-in and sign-up pages show the button only when both are set.

Sign-in is a full-page redirect through the server, so changing these values needs a server restart and no frontend rebuild. Google does not accept a bare IP address as a redirect URI (localhost excepted); use localhost or an HTTPS host name. Email sign-in remains available when Google is unreachable.
