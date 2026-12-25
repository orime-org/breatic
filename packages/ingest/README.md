# @breatic/ingest

The Worker the browser sends its file bytes to. It writes them into R2, hashes
what actually landed, and runs the work that outlasts a request: finishing an
upload, pulling a link, reading a waveform and reading a file's size, length
and cover again (four Workflows: `up_`, `ft_`, `pk_`, `md_`) and the
containers. What that work ends with goes into a completion
message held by the `CompletionOutbox` Durable Object, which our worker service
and each server process pull.

It holds no database and asks us nothing. Everything it is allowed to do comes
from a ticket our server signed: the storage key, the studio, the part layout
and the size ceiling all travel inside one HMAC, so every check it performs is
against values the browser cannot alter. The ticket never reaches the browser:
our server opens the upload with it and the shared secret, and the browser
sends its parts with the session token each answer hands back.

For installation and a deployed Worker, start with [personal/LAN deployment](../../self-host/LOCAL.md).
For source debugging, use [development setup](../../self-host/DEVELOPMENT.md).
The local Wrangler instructions below are for development, not normal product use.

## Setting it up

Two files carry this Worker's own configuration, and neither is committed. Each
has a committed template beside it; copy the template, drop the `.template`
suffix, and replace the values with your own.

| Copy this | To this | Put in it |
|---|---|---|
| `wrangler.toml.template` | `wrangler.toml` | Bucket name, the port it listens on, the origins allowed to send it parts, and where errors are reported |
| `.dev.vars.template` | `.dev.vars` | The shared secret, and the optional key web-animation runs open their model keys with |

Nothing appears in both files, so nothing overrides anything: what a name means
is decided in exactly one place.

**Docker has to be running on this machine.** The Worker starts a container to
read an object's media numbers and cut a cover frame, and another to read the
web pages the Agent's `web_fetch` names. Their images are built from the
Dockerfile here and from `web-reader/Dockerfile` for `wrangler dev` or direct
source deployment. Official release CI builds and publishes
`breatic-ingest-media:<product-tag>` and `breatic-ingest-web-reader:<product-tag>`
to GHCR. The production deployment tools download their immutable digests from
the product Release manifest, bundle the images, and later push those same images
to Cloudflare’s registry without rebuilding. See [versioned releases](../../self-host/RELEASE.md). Without Docker, `wrangler dev`
says which of the two is missing (the CLI, or the daemon) and exits;
`--enable-containers=false` starts it anyway, and uploads through it carry no
media numbers and no cover, and the Agent cannot read pages.

**The images build from the repository root**, which is what puts
`THIRD-PARTY.md` inside the context. The template carries
`image_build_context = "../.."` in every `[[containers]]` and
`[[env.production.containers]]` block. The configured classes are `MediaContainer`,
`MiniToolContainerStd1`, `MiniToolContainerStd4`, `MiniToolContainerGl`, `LongMediaContainer` and
`WebReaderContainer`, plus `WebAnimationContainer` and
`WebAnimationRenderContainer`, whose blocks stay commented out until web
animation is enabled. Each block needs its own context because
`containers` does not inherit into an environment.

**A `wrangler.toml` copied before the page reader was added needs seven additions
from the template:** the `WebReaderContainer` container block, the `WEB_READER`
Durable Object binding and `[exports.WebReaderContainer]`, once at the top level
and once under `[env.production]`, plus `"enable_request_signal"` in the top-level
`compatibility_flags`. Without the binding every request answers 500 naming
`WEB_READER`.

**A `wrangler.toml` copied before completion messages were added needs, once at
the top level and once under `[env.production]`,** the `COMPLETIONS` Durable
Object binding with `[exports.CompletionOutbox]` (`storage = "sqlite"`) and the
four `[[workflows]]` blocks (`UPLOAD_FINISH_WORKFLOW`, `FETCH_WORKFLOW`,
`PEAKS_WORKFLOW`, `MEDIA_MEASURE_WORKFLOW`, each with its
`default_retention`), copied from the template. Delete any
`HARNESS_` line left in `.dev.vars`: nothing reads it. Until they are there,
every request answers 500 naming what is missing.

**A `wrangler.toml` copied before error reporting was added needs
`compatibility_flags = ["nodejs_compat"]`** at the top level, next to
`compatibility_date`; it inherits into `[env.production]`. The Sentry SDK is
imported whether or not a DSN is set, and without the flag bundling only warns
while the runtime refuses to load the Worker: `wrangler dev` stops with
`No such module "node:async_hooks"`.

**Each top-level `[[containers]]` block needs
`image_vars = { DEV_COPY = "<name>" }`**, with the same name in every block and a
name no other copy of the repository on this machine uses. It goes into a label
on the image, so each copy builds an image of its own. Copies that build
identical images share one image ID, and after every build wrangler removes each
`cloudflare-dev` tag on that ID other than its own; one copy's rebuild then
deletes the tag another copy's Worker starts its containers from, and that
Worker answers `No such image available named cloudflare-dev/mediacontainer:…`:
uploads carry no media numbers and no cover, and container tools fail. `pnpm dev`
checks for the line and, when a block lacks it, says what to add and leaves this
Worker stopped.

**Both `MiniToolContainerGl` blocks, top-level and production, carry
`VARIANT = "gl"` in `image_vars`.** The transition renderer is installed only
by the `gl` variant of the Dockerfile; a block without it builds the standard
image, which starts and then fails every Crossfade and Wipe export. `pnpm dev`
checks the top-level block for it as well. The other production blocks carry
no `image_vars`.

### The server side of the same pipeline

The Worker writes the bytes; the server mints the keys and resolves them into
the URLs that land on nodes. Both halves have to name the same bucket, so the
repo-root `.env` needs these as well — this Worker running perfectly is not
enough on its own.

| In the repo-root `.env` | What it is |
|---|---|
| `CLOUD_PROVIDER=cloudflare` | The default and the only cloud this edition installs; anything else refuses to start |
| `R2_BUCKET` | The same bucket as `bucket_name` in `wrangler.toml` |
| `R2_ACCESS_KEY`, `R2_SECRET_KEY` | An R2 API token's pair. The server reads and writes the bucket over the S3 API with them |
| `R2_S3_ENDPOINT` | `https://<account>.r2.cloudflarestorage.com` — the signed API endpoint, not a public one |
| `UPLOAD_BASE_URL` | Where a stored object is publicly readable: the bucket's r2.dev address or a custom domain. This is the URL written onto nodes |
| `INGEST_BASE_URL` | Where the browser sends its parts: `http://localhost:<[dev] port>` locally, the Worker's public address on a deployment |
| `INGEST_SHARED_SECRET` | The same string as in `.dev.vars` |
| `WEB_ANIMATION_PREVIEW_BASE_URL` | Where the browser loads web-animation previews from this Worker's signed `/web-animation/<token>/index.html`: the same address as `INGEST_BASE_URL` locally, a host of its own on a deployment. Needed only with web animation enabled |

### wrangler.toml

Every setting appears once per environment. The top level is what
`wrangler dev` runs; `[env.production]` is what `pnpm deploy:worker` deploys. The two
environments differ only in what the values are.

| Setting | Local value | Production value |
|---|---|---|
| `[dev] port` | The port this Worker listens on. Every worktree on one machine runs its own, so each needs its own — and it has to match the port in the repo-root `.env`'s `INGEST_BASE_URL` | Absent |
| `bucket_name` | The bucket your local server writes to — the same as `R2_BUCKET` in the repo-root `.env` | The live bucket |
| `ALLOWED_ORIGINS` | `http://localhost:<VITE_DEV_PORT>`, from the same `.env` | The live site host |
| `remote` on the R2 binding | `true` | Absent — a deployed Worker is already next to the bucket |
| `compatibility_flags` | `["nodejs_compat", "enable_request_signal"]`, at the top level only | Inherited |
| `SENTRY_DSN` | Empty — nothing is reported | The ingest project's DSN, or empty to report nothing |
| `SENTRY_ENVIRONMENT` | `development` | `production` (or `staging`) |

`ALLOWED_ORIGINS` is what the browser is checked against. The browser sends its
parts to this Worker rather than to the bucket, so this Worker answers the
preflight itself and uploading needs no bucket CORS rule. Reading assets back is a separate path:
the bucket public endpoint needs GET CORS for the web origin so canvas image
cropping works; see the deployment guide. A part carries
`x-upload-token`, which makes it a non-simple request, so a browser whose origin
is not listed here never sends the bytes at all.

`SENTRY_RELEASE` is in neither file. It is the full commit the deployed code was
built from, so it is passed when deploying (`--var SENTRY_RELEASE:<commit>`). A
value that is not a full 40-character lowercase commit is ignored, and an
`SENTRY_ENVIRONMENT` that is not `production`, `staging` or `development` is
reported as `development`.

Every failure this Worker writes to its log also goes to Sentry, except the ones
the user caused: a link they handed us that cannot be fetched or is not a
kind we take, a part whose sender stopped mid-body, and stored bytes of a kind
we do not take. Those are only logged.

### .dev.vars

The required value is `INGEST_SHARED_SECRET`. It must be the same string as
`INGEST_SHARED_SECRET` in the repo-root `.env` — the server signs upload tickets
with it and sends it to open each upload, and this Worker checks both, so a
mismatch rejects every upload with 401. Generate one with `openssl rand -hex 32`.

The deployed Worker gets the same value through
`wrangler secret put INGEST_SHARED_SECRET --env production`, which stores it on
Cloudflare rather than in any file. The binding table a deploy prints lists
only vars and bindings, so the secret never appears there; to tell "set" from
"never set", run `wrangler secret list --env production`, which lists it by
name. Without it every request except a CORS preflight answers 500.

The optional `KEY_UNSEAL_PRIVATE_KEY` is what web-animation runs need. The
Worker holds no model key of its own: our worker reads the keys a run uses
(ours, or the paying account's own) and sends them with each submit, sealed to
the Worker's public key (our worker's `INGEST_KEY_SEAL_PUBLIC_KEY`). This
secret is the private half (PKCS#8 PEM); it opens them into the job object's
memory only, and the Worker's `model.local` relay sends each call with them;
the container never sees them. Store the whole PEM file by piping it in:
`wrangler secret put KEY_UNSEAL_PRIVATE_KEY --env production < unseal.pem`
(the one-line form with `\n` for each line break, as `.dev.vars` holds it,
reads the same). See [Web animation](#web-animation).

### If a setting is missing

Non-preflight requests answer 500 with the names of missing settings before
anything reads a binding. A `SENTRY_DSN` that is set but is not a Sentry DSN
(the template's placeholder left in, for instance) leaves reporting off; the
Worker keeps serving and logs `ingest_sentry_dsn_invalid` once per isolate. OPTIONS preflight is answered first, so successful
preflight alone does not validate the secret or storage bindings.

## Running it

| What | Command |
|---|---|
| Locally | `pnpm dev` from the repo root, or `npx wrangler dev` here — listens on the `[dev] port` |
| Tests | `pnpm test` from the repo root |
| Deploy | `pnpm deploy:worker` here, or `pnpm --filter @breatic/ingest deploy:worker` from the repo root (it passes `--env production`) |

Point the repo-root `.env`'s `INGEST_BASE_URL` at whichever one the browser
should talk to, and restart the server so it reads the new value — `.env` is not
watched, so a running server keeps whatever it started with.

`pnpm dev` with no `wrangler.toml` prints what to copy and starts nothing, so a
checkout that has not configured this Worker still gets its frontend and its
API. Uploads are what stops working until it is configured.

`remote = true` on the R2 binding is what makes a local upload land in the real
bucket. Without it `wrangler dev` simulates R2 on disk, and every object it
stores resolves to a 404 at its public URL — which fails anything that reads an
asset back, such as a node's image or video.

The Worker itself still runs on this machine, because that is the address it
has to answer on: our own services open and finish the upload there, and the
browser sends its parts there. It never calls our services in return — what it
measured over the stored object goes into a completion message that our
services pull from it — so it holds no address of ours at all. Every checkout
that runs its own stack runs its own Worker: two stacks pulling one Worker's
shared outbox would take each other's messages.

This Worker binds container Durable Object classes: the media container
(`MEDIA`, one instance per storage key), the two mini-tool containers
(`MINI_TOOL_STD1`, `MINI_TOOL_STD4`, one instance per job and instance size),
`LongMediaContainer` (`LONG_MEDIA`) for durable long-media jobs, the page
reader (`WEB_READER`, one instance per `web_fetch` call), and, when enabled,
`WebAnimationContainer` (`WEB_ANIMATION`, one instance per creation or
modification job) and `WebAnimationRenderContainer` (`WEB_ANIMATION_RENDER`,
one instance per export). It also binds
the completion outbox (`COMPLETIONS`, class `CompletionOutbox`) and the four
Workflows (`UPLOAD_FINISH_WORKFLOW`, `FETCH_WORKFLOW`, `PEAKS_WORKFLOW`,
`MEDIA_MEASURE_WORKFLOW`), which keep finished and errored instances for one day. Keep
these bindings and their `exports` aligned with the template in each
environment.
The upload path itself keeps nothing between requests: an upload's id and its
part receipts travel with the browser and come back to finish it.

### Web animation

Web-animation execution (`WebAnimationContainer`, `WEB_ANIMATION`) and its
export (`WebAnimationRenderContainer`, `WEB_ANIMATION_RENDER`) are off unless
you enable them: their container, binding and export blocks are commented out
in the template, and `KEY_UNSEAL_PRIVATE_KEY` is unset.
Without a binding its job routes, cancel
(`POST /jobs/{WebAnimationContainer|WebAnimationRenderContainer}/{id}/cancel`)
included, answer 501 `feature_disabled`, and so does a creation submit without
that secret; an export's render job carries no keys. Everything else works. To
develop it, uncomment those blocks, make a key pair (`.env.dev` shows how), put
the private half in `.dev.vars` as `KEY_UNSEAL_PRIVATE_KEY` and the public half
in the repo-root `.env` as `INGEST_KEY_SEAL_PUBLIC_KEY`, and give our worker the
model key (for example `OPENROUTER_API_KEY`). A job object that restarts mid-run
loses the keys it held, and the run fails as `key_lost_on_restart`. Its image (`web-animation.Dockerfile`: Node, Chromium,
the DeepSeek Harness, the HyperFrames runtime and the font set) is large, so
the first `wrangler dev` builds for a while.

The font set is served as static assets from `assets/web-animation/fonts`
whether or not web animation is enabled, because every Timeline preview with
text reads it: `[assets]` and `[env.production.assets]` are on in the template,
and `pnpm dev` refuses to start a Worker whose `wrangler.toml` lacks `[assets]`
and prints the two lines to add. It is laid out from the pinned
`@fontsource-variable/*` and `fontkit` devDependencies (one written `catalog:`
has its version in `pnpm-workspace.yaml`) by `scripts/web-animation-fonts.mjs`, every released version beside the current
one, because a stored package names the set it was packed with; `pnpm dev` and
`deploy:worker` run it on every start and deploy. Each version directory holds
`faces.json` (file, `unicodeRange` and weight of each slice) and `glyphs.json`
(the code points each slice really holds, read with fontkit and cut to its
`unicodeRange`, disjoint inside a family; a slice left with none is not
listed), which the Timeline preview reads through the schemas in
`@breatic/shared`. A version's files are served immutable, so a change to
either file means a new `font_set_version`. The images run the same script on
the same versions, so the stylesheet a package embeds and the files the preview
loads always match.

## Tests

Most of them run inside workerd, the runtime this Worker deploys to. The things worth
testing here have no Node equivalent to stand in for them: R2 multipart uploads
and `crypto.DigestStream`. A mock of either would be a mock of what we believe
the platform does.
Tests that touch neither, and every test that asserts on elapsed time, run on
Node instead; their files end in `.node.test.ts`, and `vitest.config.ts` splits
the two by that suffix.

The test configuration declares its own bindings and compatibility date in
`vitest.config.ts`, so the suite runs on a checkout that has no `wrangler.toml`.

`compatibility_date` is pinned to what the workerd bundled with
`@cloudflare/vitest-plugin` supports. A later date deploys under runtime
flags the tests never ran against. Raise both together.
