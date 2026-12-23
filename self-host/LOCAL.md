# Personal and LAN deployment

**English** | [简体中文](LOCAL-CN.md)

This edition runs storage, uploads and containers on Cloudflare. Other cloud editions exist; for them, contact contact@breatic.ai.

Use this guide to run Breatic for yourself or share it with your household, a private noncommercial group or colleagues within one organization. Install the application on one computer; other users connect through a browser. **Use published images, not development servers.** For source changes, see [Development setup](DEVELOPMENT.md).

Breatic is source-available under the [Breatic Source-Available License 2.0](../LICENSE). You may self-host it for personal use, a private noncommercial group or use within your organization without a software license fee. Without written authorization from Orime, Inc., an instance must run in Self-Deployment Mode with `PAYMENT_ENABLED=false`, and making it available to others as a commercial platform needs separate written authorization (LICENSE sections 10 and 11). Keep the Breatic name and logo visible; see [TRADEMARKS.md](../TRADEMARKS.md).

## 1. What you will run

```text
Local / LAN browser -> Host nginx -> API, collaboration, background jobs
                                      -> PostgreSQL + Redis
Browser uploads ----> Deployed Cloudflare Ingest Worker -> R2
API / background jobs -> Ingest Worker / AI providers
```

Docker Compose runs the application and databases on your host. The Ingest Worker and media container are deployed to **your Cloudflare account** and keep running independently of the terminal used to deploy them. Both the host and browsers need access to the upload and asset-read URLs.

This is not an offline installation: storage requires R2 and generation uses external models. Normal use does not require `pnpm dev`, `wrangler dev` or port `8787`. Initial cloud provisioning currently uses Node/pnpm/Wrangler to publish the matching components once; this is a deployment step, not an ongoing development session.

## 2. Prerequisites and versions

- Install and start Docker Engine or Docker Desktop with Compose v2. Published releases up to v0.0.3 are AMD64-only. This source prepares v0.0.4; use it for deployment only after that GitHub Release has completed. For native Apple Silicon / ARM64 use, confirm the selected Release's schema 2 `release.json` lists both architectures for backend and web, and obtain that release’s Compose file. Docker selects the host architecture from the same version tag. Do not assume old tags gained ARM64 support. On Windows, use a WSL2 terminal with Docker Desktop integration.
- Allow access to GitHub, GHCR, container registries, Cloudflare and the model providers you need.
- Enable R2 and subscribe the Cloudflare account to the Workers Paid plan: the upload service runs Containers, which have no Free allowance, and Workflows, whose Free limits are far lower. Check the [Cloudflare prerequisites](https://developers.cloudflare.com/containers/get-started/) for plan and billing requirements.
- Prepare your own model API keys and quota. Text chat needs a text provider; media generation needs the selected model's provider. A single [Orime gateway](https://token.orime.ai) key covers every model instead.
- On the machine publishing cloud components, install Node.js 24.15 or later in the 24 line (the `engines` range in `package.json`) and pnpm 9.15.0. This can be the application host or a separate computer. Docker must run while building the media container.
- Start single-computer use at `http://localhost`. For LAN sharing, use a fixed private IP and HTTPS trusted by every client; see section 7.

Check your tools:

```bash
docker version
docker compose version
node --version
npm install --global pnpm@9.15.0
pnpm --version
```

Docker must report a Server, Node should report `v24...` at 24.15 or later, and pnpm must report `9.15.0`. The repository does not yet provide a verified minimum hardware specification. Monitor CPU and memory with `docker stats`, and size resources for your workload and concurrency.

Download the source of a published release (`v0.2.0` below is only an example) and enter its root:

```bash
git clone --branch v0.2.0 https://github.com/orime-org/breatic.git
cd breatic
cp .env.docker .env
```

Alternatively, extract that Release's source ZIP and enter the directory containing `docker-compose.yml`, `Dockerfile` and `package.json`. Run subsequent commands from that root. Do not overwrite an existing `.env`.

**Keep versions together.** Images, Ingest source and configuration must match the selected release. From `v0.0.2` on, a stable release's `docker-compose.yml` already names its own images (candidate `-rc` sources name the upcoming stable version), so the source you download decides the version. Releases before `v0.0.2` ship their own LOCAL.md, which asks for `BREATIC_TAG`. See [Versioned releases](RELEASE.md).

## 3. Configure the application

Edit existing entries in `.env`, keeping one definition per key. For an initial HTTP installation accessible only from this computer:

```dotenv
WEB_BIND_ADDRESS=127.0.0.1
ENV=dev
COOKIE_DOMAIN=
ALLOWED_ORIGINS=http://localhost
CHARGING_ENABLED=false
EMAIL_BACKEND=disabled
REDIS_KEY_PREFIX=personal
```

In the current application, `ENV=dev` permits session cookies over HTTP. **It does not start development servers**: these containers still run compiled application code. Use `ENV=prod` after switching to HTTPS. Disabling credit charging does not eliminate external AI charges. `disabled` sends no email: signing up needs no code and shows a recovery code instead. Real email, Google sign-in and search can be configured separately using the template. Without written authorization from Orime, Inc., an instance must run in Self-Deployment Mode with `COMMERCE_API_URL` blank, selling no credits or memberships (LICENSE sections 10 and 11).

Keep container-internal connection addresses:

```dotenv
DATABASE_URL=postgres://breatic:breatic@postgres:5432/breatic
YJS_DATABASE_URL=postgres://breatic:breatic@postgres:5432/breatic_yjs
COLLAB_DATABASE_URL=postgres://breatic_collab:<your password>@postgres:5432/breatic
REDIS_URL=redis://redis:6379/0
REDIS_QUEUE_URL=redis://redis:6379/1
REDIS_STREAM_URL=redis://redis:6379/2
REDIS_COLLAB_URL=redis://redis:6379/3
```

`COLLAB_DATABASE_URL` is collab's own login on the same database as `DATABASE_URL`; pick its password yourself. The `migrate` service creates the login and keeps its password in step with this URL on every run, and collab does not start without it.

**Do not replace these hosts with `localhost`**: inside an application container, localhost means that container itself. Keep the template's internal application ports. The web entry point defaults to loopback, as do the database, Redis and API host ports. LAN clients should reach the application through nginx only.

The bundled nginx refuses request bodies over 1 MiB (`client_max_body_size 1m` in `docker/breatic-locations.conf`), the same limit as `request_body_max_bytes` in `config/limits.yaml`. Change both together.

Replace sample provider keys with your own valid keys; leave unused keys empty. `OPENROUTER_API_KEY` supplies the text-model route when no direct vendor key is configured, and runs the media models bound on OpenRouter, subject to model availability and account quota. Each upstream reads the variable named by `key_env` in `config/provider/upstreams.yaml`; an image, video or other generation model needs the key of at least one of its upstreams in `config/provider/media/<type>.yaml`, for example `WAVESPEED_API_KEY` or `OPENROUTER_API_KEY`. `ORIME_API_KEY`, the key of the [Orime model gateway](https://token.orime.ai), is optional: once it is set, every model call on the deployment's keys goes through the gateway alone, whatever other keys are set, while users' own keys (BYOK) still go to their own provider. It does not cover the Agent's web and image search: set `BRAVE_SEARCH_API_KEY` for that and leave `ORIME_SEARCH_ENABLED=false`, since only an official gateway key may search there.

To let users bring their own upstream keys (BYOK settings in the account menu), set `BYOK_ENABLED=true` together with `PROVIDER_KEY_SECRET_ID` and `PROVIDER_KEY_SECRETS` as `.env.docker` describes; the keys users save are stored sealed with the master keys, and `BYOK_ENABLED=true` without them refuses to start. Keep every master key listed while keys sealed with it are stored, or those keys can no longer be opened. With `BYOK_ENABLED` anything but `true`, the account menu has no BYOK settings and every call uses the keys above; keys users saved stay stored for when it is turned back on.

<a id="cloudflare"></a>
## 4. Deploy the Cloudflare upload service

### 4.1 Create storage and an asset-read URL

Create a dedicated R2 bucket, such as `creator-assets-personal`. Create **Object Read & Write** S3 credentials scoped to that bucket, and save the Access Key ID, Secret Access Key and S3 endpoint. Do not share another installation's production bucket.

For local evaluation, enable the bucket's Public Development URL and copy its `https://pub-....r2.dev` address. The word Development here describes Cloudflare's public read endpoint, not a local Worker. For sustained use, connect your own asset domain; `r2.dev` has usage limits. See [Public buckets](https://developers.cloudflare.com/r2/buckets/public-buckets/).

The canvas node menu's **Download** opens the file's own address with `download=1` appended. On a custom asset domain, add a Cloudflare response header transform rule: when the query string contains `download`, set `Content-Disposition` to `attachment`; the browser then saves the file under the last segment of its address. An `r2.dev` address cannot carry this rule, so there Download opens the file in a new tab.

Assets are currently read through public URLs. A private Breatic instance does not automatically make R2 files private. Do not put files requiring authenticated access into this public-read setup.

Text too large for one request (a long pasted text node, its history snapshot, an Agent message with large attachments, a snapshot of a long Document) is uploaded as a temporary transfer file under the `transfer/` prefix and read back by the server with the S3 credentials. Add an R2 lifecycle rule to the bucket that deletes objects with the prefix `transfer/` after 1 day. On a custom asset domain, also add a Cloudflare WAF custom rule that blocks requests whose path starts with `/transfer/`; an `r2.dev` address cannot carry this rule. See [Object lifecycles](https://developers.cloudflare.com/r2/buckets/object-lifecycles/).

Web animation (Motion Spaces and their copies on a Timeline) is optional and off unless you enable it ([packages/ingest/README.md](../packages/ingest/README.md#web-animation)). Its packages are stored under the private `web-animation/` prefix and are read only through the Worker's signed preview route. If you enable it on a custom asset domain, add a Cloudflare WAF custom rule that blocks requests whose path starts with `/web-animation/`; an `r2.dev` address cannot carry this rule.

Save the following bucket CORS configuration:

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

R2 GET CORS enables asset reads and image cropping. Reads carry no credentials and the files are public already, so any origin may read them; the same rule serves every site and every cached copy. The upload Worker has its own origin setting (`ALLOWED_ORIGINS` in `wrangler.toml`). See [R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/).

### 4.2 Prepare the deployment configuration

On the publishing machine, in the matching source checkout:

```bash
pnpm install --frozen-lockfile
pnpm --filter @breatic/ingest exec wrangler login
pnpm --filter @breatic/ingest exec wrangler whoami
```

Confirm that you logged into the account owning the bucket. Create `packages/ingest/wrangler.toml` with this deployment-only configuration, replacing the account ID and bucket name. Git ignores this file. If you already have a development configuration, back it up first; do not merge the two configurations.

```toml
name = "creator-ingest-config"
main = "src/index.ts"
compatibility_date = "2026-03-10"
compatibility_flags = ["nodejs_compat", "enable_request_signal"]
account_id = "YOUR_CLOUDFLARE_ACCOUNT_ID"

[env.production]
name = "creator-ingest-personal"
workers_dev = true

[env.production.vars]
ALLOWED_ORIGINS = "http://localhost"

[[env.production.r2_buckets]]
binding = "BUCKET"
bucket_name = "creator-assets-personal"

[[env.production.containers]]
class_name = "MediaContainer"
image = "./Dockerfile"
image_build_context = "../.."
max_instances = 5

[[env.production.durable_objects.bindings]]
name = "MEDIA"
class_name = "MediaContainer"

[env.production.exports.MediaContainer]
type = "durable-object"
storage = "sqlite"

[[env.production.containers]]
class_name = "MiniToolContainerStd1"
image = "./Dockerfile"
image_build_context = "../.."
instance_type = "standard-1"
max_instances = 3

[[env.production.containers]]
class_name = "MiniToolContainerStd4"
image = "./Dockerfile"
image_build_context = "../.."
instance_type = "standard-4"
max_instances = 1

[[env.production.durable_objects.bindings]]
name = "MINI_TOOL_STD1"
class_name = "MiniToolContainerStd1"

[[env.production.durable_objects.bindings]]
name = "MINI_TOOL_STD4"
class_name = "MiniToolContainerStd4"

[env.production.exports.MiniToolContainerStd1]
type = "durable-object"
storage = "sqlite"

[env.production.exports.MiniToolContainerStd4]
type = "durable-object"
storage = "sqlite"

[[env.production.containers]]
class_name = "MiniToolContainerGl"
image = "./Dockerfile"
image_build_context = "../.."
instance_type = "standard-4"
max_instances = 1
image_vars = { VARIANT = "gl" }

[[env.production.durable_objects.bindings]]
name = "MINI_TOOL_GL"
class_name = "MiniToolContainerGl"

[env.production.exports.MiniToolContainerGl]
type = "durable-object"
storage = "sqlite"

[[env.production.containers]]
class_name = "LongMediaContainer"
image = "./Dockerfile"
image_build_context = "../.."
instance_type = "standard-4"
max_instances = 2

[[env.production.durable_objects.bindings]]
name = "LONG_MEDIA"
class_name = "LongMediaContainer"

[env.production.exports.LongMediaContainer]
type = "durable-object"
storage = "sqlite"

[[env.production.containers]]
class_name = "WebReaderContainer"
image = "./web-reader/Dockerfile"
image_build_context = "../.."
instance_type = "standard-2"
max_instances = 3

[[env.production.durable_objects.bindings]]
name = "WEB_READER"
class_name = "WebReaderContainer"

[env.production.exports.WebReaderContainer]
type = "durable-object"
storage = "sqlite"

[[env.production.durable_objects.bindings]]
name = "COMPLETIONS"
class_name = "CompletionOutbox"

[env.production.exports.CompletionOutbox]
type = "durable-object"
storage = "sqlite"

[[env.production.workflows]]
name = "creator-ingest-personal-upload-finish"
binding = "UPLOAD_FINISH_WORKFLOW"
class_name = "UploadFinishWorkflow"
default_retention = { success_retention = "1 day", error_retention = "1 day" }

[[env.production.workflows]]
name = "creator-ingest-personal-fetch"
binding = "FETCH_WORKFLOW"
class_name = "FetchWorkflow"
default_retention = { success_retention = "1 day", error_retention = "1 day" }

[[env.production.workflows]]
name = "creator-ingest-personal-peaks"
binding = "PEAKS_WORKFLOW"
class_name = "PeaksWorkflow"
default_retention = { success_retention = "1 day", error_retention = "1 day" }

[[env.production.workflows]]
name = "creator-ingest-personal-media-measure"
binding = "MEDIA_MEASURE_WORKFLOW"
class_name = "MediaMeasureWorkflow"
default_retention = { success_retention = "1 day", error_retention = "1 day" }

[env.production.assets]
directory = "./assets"
```

`compatibility_flags` is required: without `nodejs_compat` the Worker fails to load (`No such module "node:async_hooks"`), and `enable_request_signal` lets a web-animation model call stop when its container drops the request. Every container class, the completion outbox and the four Workflows above are required as well: a Worker missing one of the bindings `MEDIA`, `MINI_TOOL_STD1`, `MINI_TOOL_STD4`, `LONG_MEDIA`, `WEB_READER`, `COMPLETIONS`, `UPLOAD_FINISH_WORKFLOW`, `FETCH_WORKFLOW`, `PEAKS_WORKFLOW` or `MEDIA_MEASURE_WORKFLOW`, or the secret `INGEST_SHARED_SECRET`, answers every request with 500 naming it. `MINI_TOOL_GL` is the one optional container binding: its class `MiniToolContainerGl` builds the `gl` variant of the same Dockerfile (`image_vars = { VARIANT = "gl" }`, without which the block builds the standard image) and renders the overlap of a Transitions export; a Worker without it answers those jobs 503 naming the binding, so every Crossfade or Wipe export fails while Cut still works. A configuration created before these lines were added needs them before the next deploy: when upgrading, copy the `COMPLETIONS` binding, the `[env.production.exports.CompletionOutbox]` entry and the four `[[env.production.workflows]]` blocks into your existing `wrangler.toml`. The Workflows keep finished instances for one day; leave `default_retention` as it is. `max_instances` caps how many instances of each class run at once; raise it for more simultaneous users, except `LongMediaContainer`, which stays at the `container_max_instances` that `config/understand.yaml` sets. `[env.production.assets]` is required too: it serves the font set that every Timeline preview with text reads, under `/web-animation/fonts/`, whether or not web animation is enabled, and `deploy:worker` lays the font set out into `assets/` before it deploys. A configuration created before this block was added needs it before the next deploy, and the ingest Worker is deployed with it before web. No error-reporting settings are needed; with no `SENTRY_DSN` the Worker reports nothing.

Each application stack needs its own Worker: every stack's `worker` service pulls the Worker's one shared completion outbox, so two stacks on one Worker take each other's upload and generation results. For multiple instances in one Cloudflare account, give each a distinct production `name`, Workflow `name`s, bucket and shared secret. Do not overwrite an existing Worker. This deployment configuration has no `[dev].port`, `remote=true` or `.dev.vars`.

Generate and securely save a random shared secret:

```bash
node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))'
```

Store it in Cloudflare by pasting the generated value when prompted:

```bash
pnpm --filter @breatic/ingest exec wrangler secret put INGEST_SHARED_SECRET --env production
pnpm --filter @breatic/ingest deploy:worker
```

If the first secret command asks to create a missing Worker, confirm that its name is the new instance you intend to create. Initial deployment builds and uploads the media container and the page reader and prints the actual Worker HTTPS URL. Use that output, for example `https://creator-ingest-personal.YOUR_SUBDOMAIN.workers.dev`; do not guess your account subdomain. See [Deploy Containers](https://developers.cloudflare.com/containers/guides/deploy/).

If Containers access, image building or deployment fails, resolve the error. Disabling the media container does not produce a complete upload setup.

### 4.3 Connect the application

On the application host, fill in the root `.env`:

```dotenv
CLOUD_PROVIDER=cloudflare
R2_BUCKET=creator-assets-personal
R2_ACCESS_KEY=YOUR_R2_ACCESS_KEY_ID
R2_SECRET_KEY=YOUR_R2_SECRET_ACCESS_KEY
R2_S3_ENDPOINT=https://YOUR_ACCOUNT_ID.r2.cloudflarestorage.com
UPLOAD_BASE_URL=https://pub-YOUR_PUBLIC_BUCKET_ID.r2.dev
INGEST_BASE_URL=https://creator-ingest-personal.YOUR_SUBDOMAIN.workers.dev
INGEST_SHARED_SECRET=YOUR_GENERATED_SECRET
```

Replace every `YOUR_...` value. The shared secret must exactly match the Cloudflare secret, and both sides must name the same bucket. Do not interchange the public read URL and S3 endpoint. Omit trailing slashes from base URLs and never commit credentials.

If you enable web animation, also set `WEB_ANIMATION_PREVIEW_BASE_URL` to the HTTPS address that serves the Worker's preview route, ideally a domain of its own, and `INGEST_KEY_SEAL_PUBLIC_KEY` to the public half of a key pair whose private half goes into the Worker with `wrangler secret put KEY_UNSEAL_PRIVATE_KEY --env production` (`.env.docker` shows how to make it). The Worker holds no model key: each run's keys travel sealed with the job, so the model key (such as `OPENROUTER_API_KEY`) is set only in the application's `.env`, which the worker reads at each submit, and never in the Worker.

The Worker does not need to call back into the local application: it keeps each finished upload, link fetch and generation as a completion message that the `server` and `worker` services pull from it. Personal use therefore does not require router port forwarding, a tunnel or a public domain for the application.

## 5. Start the application

Complete sections 3 and 4 first. Ensure ports 80, 443, 5432, 6379 and 3000 are not occupied by another service, then run:

```bash
docker compose config --quiet
docker compose pull
docker compose up -d
docker compose ps -a
docker compose logs --tail=100 migrate
```

Startup order is infrastructure health, migrations for both databases, application services, then web. A successful `migrate` exit (`Exited (0)`) is expected; it is not a long-running service. Other services should run, with server, collab, worker, postgres and redis healthy.

Open **http://localhost**, register your own account and complete your personal Studio setup. With `EMAIL_BACKEND=disabled` there is no sign-up code; save the recovery code shown after you register. Do not bypass a failed migration to start the application.

For an older PostgreSQL volume missing the second database, confirm that it is absent before creating it:

```bash
docker compose exec postgres psql -U breatic -d postgres -c '\l'
# Only when breatic_yjs is absent:
docker compose exec postgres psql -U breatic -d postgres -c 'CREATE DATABASE breatic_yjs;'
docker compose up -d
```

An existing volume keeps the database password set during its initial creation. Editing the template does not change that database user's password.

## 6. Verify the complete installation

- [ ] `docker compose ps -a` shows a successful migration and running, healthy services.
- [ ] Register, sign out and sign back in; create and reopen a project.
- [ ] In that project, create a Document Space and two Canvas Spaces, give them distinct names and switch between them. Write a short script in the document and add content to both canvases; reload and confirm that each Space retains its own content.
- [ ] Upload an image, reload the page and crop a region successfully.
- [ ] Upload a short video and verify its cover, media information and playback.
- [ ] Open the same Space in two tabs or two authorized users' browsers; edits synchronize. Check both a Canvas Space and a Document Space.
- [ ] Receive a text-model response and complete one generation with a configured media model; its result appears on the canvas.
- [ ] Restart the application; projects, uploads and generated results remain readable.

There is no local `8787` check in this workflow. Healthy application probes do not validate cloud storage or model access; perform actual uploads and generation.

## 7. Share with people on your LAN

Use the same containers; each user needs only a browser. Give the host a fixed private IP, such as `192.168.1.50`. Other devices cannot reach it using `localhost`, which points to each device itself.

### 7.1 Set up trusted HTTPS

An HTTP page on a LAN IP does not receive localhost's secure-context exception; browser capabilities such as clipboard access can be restricted. Use trusted HTTPS for LAN access. Bypassing a certificate warning is not a completed certificate setup.

For a household or small team, install mkcert following its [official instructions](https://github.com/FiloSottile/mkcert), then create a local CA and certificate:

```bash
mkcert -install
mkdir -p docker/certs
mkcert -cert-file docker/certs/cert.pem -key-file docker/certs/cert.key localhost 127.0.0.1 ::1 192.168.1.50
mkcert -CAROOT
```

Replace the example IP with the host's fixed address. `mkcert -install` trusts the CA only on this computer. On every other client, install and trust **`rootCA.pem`** from the printed CA directory according to that operating system/browser's instructions. Verify that the browser shows no certificate warning. **Never distribute `rootCA-key.pem` or the site's private key.** Organizations should use their own CA trusted by clients. Certificates must cover the actual IP or domain; reissue them when addresses change.

### 7.2 Update all origins

Change the application's `.env`:

```dotenv
WEB_BIND_ADDRESS=0.0.0.0
ENV=prod
COOKIE_DOMAIN=
ALLOWED_ORIGINS=https://192.168.1.50,https://localhost
```

`0.0.0.0` listens on all IPv4 interfaces. Restrict ports 80/443 to your trusted LAN in the host firewall and do not forward them from the public Internet. To use just one interface, set `WEB_BIND_ADDRESS` to its private IP instead.

Set `[env.production.vars].ALLOWED_ORIGINS` in `wrangler.toml` to the same origin list and redeploy with `pnpm --filter @breatic/ingest deploy:worker`. R2 CORS already allows every origin to read, so it needs no change. Match protocol, hostname and port exactly, with no trailing slash. You do not add every visitor's device IP: these are the origins of the application page.

Recreate application containers to load `.env` changes and let nginx select the certificate configuration:

```bash
docker compose up -d --force-recreate server collab worker web
```

Everyone visits **https://192.168.1.50**. Repeat login, upload, cropping and collaboration checks from section 6 on another computer. After renewing certificate files, run `docker compose restart web`. An `.env` change requires container recreation; `restart` alone does not reload Compose environment values.

## 8. Daily operation, backups and upgrades

Stop with `docker compose stop`; start again with `docker compose up -d`. Docker and the host must remain running; LAN users lose access while the host sleeps. Stopping local services does not stop the cloud Worker or remove R2 objects.

Do not run `docker compose down -v`: it deletes the database volumes. Avoid changing the checkout directory name or Compose project name, which can make Compose use a different set of empty volumes.

Before upgrading, have users leave, wait for generation jobs to finish, then stop application writes and back up both databases:

```bash
docker compose stop web server worker collab
mkdir -p backups
backup_stamp=$(date +%Y%m%d-%H%M%S)
docker compose exec -T postgres pg_dump -U breatic -Fc breatic > "backups/business-${backup_stamp}.dump"
docker compose exec -T postgres pg_dump -U breatic -Fc breatic_yjs > "backups/yjs-${backup_stamp}.dump"
```

Check that every command succeeds. Separately preserve `.env`, cloud configuration/secrets, certificates, the source version, both image digests and R2 object backups. Database dumps do not contain R2 files or unfinished queue jobs; do not claim a consistent snapshot while jobs are running. Do not commit `backups/`.

Read the target release's upgrade notes and obtain matching source and configuration, preserving your own settings. Publish the corresponding Ingest version, then run:

```bash
docker compose pull
docker compose up -d
docker compose ps -a
```

Repeat section 6. If rollback requires database recovery, stop the application and restore the matching pair of databases, application version, Ingest version and configuration. Merely selecting an older image does not guarantee compatibility. Test recovery in an isolated instance before restoring over data in use.

## 9. Troubleshooting

| Symptom | Check or action |
| --- | --- |
| Image missing or no matching platform | Confirm both tags exist and support the host CPU; do not mix releases or assume an unpublished architecture is supported |
| Web fails or returns 502 | Read `docker compose logs --tail=100 web server collab`; check that the API service is `server` and the image matches the checked-out source version |
| Migration exits nonzero | Read migration logs; check both databases, credentials, versions and migration files; do not bypass it |
| Migration stops with `Studio transfers still accepting` | Start the previous release's `server` until it finishes those transfers (it checks every minute), stop it again and rerun the upgrade |
| `0127_remove_regions` fails adding a foreign key | The database once ran as one of several regions. A global region's database: delete the rows that name Studios or Projects other regions held, then rerun the upgrade. Another region's database holds no accounts and cannot be upgraded on its own |
| Works locally but not from another device | Check the host IP, `WEB_BIND_ADDRESS`, firewall, host sleep and client certificate trust |
| HTTPS login loops | Use a trusted certificate, `ENV=prod`, an empty `COOKIE_DOMAIN` and one consistent address |
| Upload returns 401 | Match the application and Cloudflare shared secrets, then recreate application containers |
| Upload CORS error | Update the deployed Worker's origin list and redeploy; a LAN setup must not still name only localhost |
| Image returns 404 or cropping fails | Check the R2 bucket, public read URL and GET CORS; upload CORS does not replace read CORS |
| Video has no cover | Check the Cloudflare media container's deployment, runtime and logs; do not disable it |
| Uploads or generations stay running until they time out | Check that the Worker was deployed with `COMPLETIONS` and the four Workflows, and look for `completion_pull_failed` in `docker compose logs worker` and `completion_inbox_pull_failed` in `docker compose logs server` |
| AI errors | Check the selected provider, credentials, quota and connectivity; the credit charging switch (`CHARGING_ENABLED`) cannot fix provider access |
| No email arrives | `disabled` and `console` deliver nothing (`console` logs only each mail's recipient and subject); real delivery needs SMTP |

On the publishing machine, inspect cloud logs with `pnpm --filter @breatic/ingest exec wrangler tail --env production`. Remove credentials, cookies and signed tokens before sharing logs.

## Google sign-in (optional)

Create a Google OAuth **Web application** client and add one **Authorized redirect URI** per deployment: `<first ALLOWED_ORIGINS item>/api/v1/auth/google/callback` when `COOKIE_DOMAIN` is set, otherwise `<origin>/api/v1/auth/google/callback` for each origin that offers Google sign-in (when the API has its own host, `API_PUBLIC_URL` takes the place of `<origin>/api/v1`). This local deployment registers `http://localhost/api/v1/auth/google/callback`. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`; the server reads both, and the sign-in and sign-up pages show the button only when both are set.

Sign-in is a full-page redirect through the server, so changing these values needs a server restart and no frontend rebuild. Google does not accept a bare IP address as a redirect URI (localhost excepted); use localhost or an HTTPS host name. Email sign-in remains available when Google is unreachable.
