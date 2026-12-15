# @breatic/ingest

The ingest Worker on Cloudflare. The browser sends file bytes straight to it; it writes them into R2, hashes what landed, and runs the work that outlasts a request (finishing uploads, pulling links, containers) in Workflows instances and Durable Objects that report through completion messages our services pull. Read [README.md](./README.md) before configuring, running locally or deploying this Worker.

## Two runtimes

**`src/` runs on workerd: no `node:*`, no database, no Redis, and configuration comes only from the fetch handler's `env` (wrangler bindings and vars), never `process.env`; the one exception is a cloud edition overlaid under `src/platform/<cloud>/`, which may load the runtime it runs on (dependency-cruiser's `ingest-overlaid-cloud-behind-its-directory`).** This is the only package in the repo on workerd. Shared code reaches storage, outboxes, background tasks and error reporting only through `src/platform/types.ts`, so it loads on any platform; dependency-cruiser's `ingest-cloudflare-runtime-behind-entry` keeps the Cloudflare runtime in `src/index.ts`, `src/platform/cloudflare/` and the listed class shells. `container/` holds the media container (alpine and Node, see `Dockerfile`) that runs ffmpeg and vips, the web-animation runner (Debian, Node, Chromium and the DeepSeek Harness, see `web-animation.Dockerfile`) and the web-animation export renderer (Debian, Node, the HyperFrames producer, a Chromium headless shell and FFmpeg, see `web-animation-render.Dockerfile`); `web-reader/` is the page reader (Debian and Node, see `web-reader/Dockerfile`) that runs a Chromium headless shell; outside an overlaid platform directory, `node:*` is valid only in those two directories.

**Import only `@breatic/shared` (its entries), `@breatic/provider/messages` and `zod` (the Worker checks the media container's presentation answers with it in `src/presentation-run-contract.ts`); `web-reader/` alone also loads the four libraries `package.json` pins for it (`playwright-core`, `@mozilla/readability`, `turndown`, `unpdf`), and its Dockerfile installs exactly those versions.** Core and domain use Node APIs that workerd cannot load, and no lint rule catches that import; dependency-cruiser's `provider-messages-worker-safe` keeps the Messages relay loadable here. The upload ticket and per-part session token are signed and verified in `shared/src/upload/` because both this Worker and the server verify them; moved into this package, the server could not reach them and the two sides would drift apart and reject each other.

**The media container's own process loads only Node built-ins and this repo's code, and every module it loads must be listed in `container/tsconfig.json`.** ffmpeg, vips and the scene-cut analysis program (`container/analysis-runtime.py`, Python with PySceneDetect on a limited OpenCV build) run as separate processes so their libraries stay out of our process (`THIRD-PARTY.md`); the container process reads the presentation contract through the plain types in `src/presentation-run-types.ts`; `breatic/media-container-own-code-only` reports a missing entry. The GL renderer `container/gl-renderer/render.mjs`, which the `gl` variant of `Dockerfile` (`VARIANT=gl`) installs with headless-gl for the `MiniToolContainerGl` image, is such a separate program too: it is not in `container/tsconfig.json`, and the service only spawns it.

## Endpoints

`src/route.ts` routes uploads, Workflows instances, completion messages, Agent reads, container jobs and media reads, plus CORS, on the platform its entry assembles (`src/index.ts` on Cloudflare):

| Endpoint | Who calls it |
|---|---|
| `POST /uploads`, `PUT /uploads/{uploadId}/parts/{n}` | Our server opens an upload and the browser sends its parts; for a model run's inline output bytes our worker does both (`worker/src/handlers/aigc/store-outputs.ts`) |
| `POST /uploads/{uploadId}/complete` | Our worker, from the `upload-finish` task and when storing a model run's inline output bytes: checks the part list and starts the upload's `up_` instance (202 `{instanceId}`) |
| `POST /workflows/ft` | Our worker's `url-ingest` task, our worker storing a model run's link output, and an Agent turn on our server start an `ft_` link fetch (`src/workflows/routes.ts`) |
| `GET /workflows/{id}`, `POST /workflows/{id}/terminate` | Our services: an instance's status, with its last message as output once complete (404 when missing or past retention); terminate one, 200 when it had already ended |
| `POST /completions/pull`, `POST /completions/ack` | Our worker's pull loop (the shared outbox) and each server process (its own inbox): lease and settle completion messages (`src/completions/`) |
| `POST /video-presentation` | Our services: read, accept, prepare and advance a source's video presentation (frame grid, playback and edit files) on that key's `MediaContainer` (`src/video-presentation-route.ts`) |
| `POST /jobs`, `GET /jobs/{class}/{id}` | Our worker: submit and read container mini-tool jobs and web-animation creation and export jobs (`src/jobs/`) |
| `POST /jobs/{WebAnimationContainer\|WebAnimationRenderContainer}/{id}/cancel` | Our server, once when the user cancels a creation or an export; our worker, once after a call about a running job still failed and the execution was failed, except a submit answered 503 (no container started) |
| `/long-media/jobs*` | Our services: submit, inspect, plan, run and cancel durable long-media jobs, and acknowledge segment registration |
| `POST /page-reads`, `GET /page-reads/{id}`, `POST /page-reads/{id}/cancel` | Our server: start, read and cancel the page reads of one Agent `web_fetch` call (`src/read-request-routes.ts`) |
| `POST /media-reads`, `GET /media-reads/{id}?storageKey=`, `POST /media-reads/{id}/cancel` | Our server: start, read and cancel an Agent picture read of a stored object |
| `POST /media` | The maintenance scripts `scripts/backfill-peaks.ts` and `scripts/backfill-previews.ts`: read a stored object's media numbers, peaks, preview or Agent JPEG in one call |
| `GET /web-animation/{token}/index.html` | The browser: a web-animation package under a server-signed token, as `text/html` under a sandboxing CSP; the font set beside it is static assets |

**Work that outlasts a request answers at once and reports through a completion message: `up_` and `ft_` instances, container jobs, long-media jobs and Agent reads write a message into the `CompletionOutbox` Durable Object their waiter names (the shared outbox, or a server process's inbox), and our services pull it.** The Worker holds none of our addresses, so a message waits in the outbox until it is acknowledged. A Durable Object stores each message under its own sequence before it tries the write (`src/completions/source-announcer.ts`) and an instance writes it inside one `announce` step, so a retried write leaves one copy. How the whole flow fits: [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md#3-services).

**The three Workflows are `up_` (finish an upload, whether the browser or our worker sent its parts), `ft_` (pull a link into storage) and `pk_` (read an audio object's waveform beside it, then write a `peaks_ready` message nobody waits on), each instance id the prefix plus the first 40 hex digits of a SHA-256 of its storage key, computed by `workflowInstanceId`.** A second create under the same id meets the first, so nothing is started twice, and nothing restarts an instance: an errored one is settled as failed by whoever waits on it. Everything an `up_` or `ft_` instance does after its first message (an avatar's or a cover's deferred media read, starting `pk_`) is best effort and never changes its conclusion. **A read with no task row behind it (`pk_`'s `peaks`, `up_`'s deferred `media-read`) is held to its own start plus the `budgetMs` its creator passes, never the creator's deadline;** this Worker reads no configuration, so every creator of `up_`, `ft_`, `pk_` and every container mini-tool job carries `budgetMs` (core `default_budget_ms`); a planned job writes no audio and carries none.

**`POST /media` and the Agent JPEG of `/media-reads` write only derivatives of their authorized source: `wantPreview` requests the display WebP, `wantPeaks` requests audio peaks, and `agentPicture` requests a separately versioned static JPEG.** Agent JPEG creation is conditional: an existing object is never overwritten, and both a cache hit and a lost creation race return the stored winner's actual size and MIME. Reads of standing peaks alone or a standing Agent JPEG alone omit the container. The contracts and key ownership are described in [Agent picture requests](../../docs/ARCHITECTURE.md#agent-picture-requests).

**A finish with `deferMediaRead: true` skips the media read until after the `upload_finished` message, except for still images with EXIF orientation 2 to 8, which still go through the container to be turned upright.**

**Every route except `PUT` part and the signed web-animation package requires the shared secret (401 otherwise); the browser never holds it, so only our services can call them.** A ticket that verifies on `POST /uploads` without the secret is reported as `ingest_open_without_secret`, one event per request. Synchronous refusals on the upload path: ticket or token fails 401, bad part length or unfinished part 400, manifest missing parts 409, R2 part write failure 502; a stored or source type refused, a source over the ticket cap and a failed assembly or pull end in the instance's `refused` or `failed` message instead. `POST /workflows/ft` answers 400 for a non-https source; a create the platform refuses answers 429 or 503; `/media` answers 400 for a bad body and 404 when the key has no object.

## Outbound requests

**The Worker never calls our endpoints and holds none of their addresses; its outbound requests are an `ft_` instance pulling its link through `@breatic/shared`'s `httpRequest` with the User-Agent from `src/source-request.ts`, the web-animation container's model calls, which `src/jobs/web-animation-model-relay.ts` hands to `@breatic/provider`'s Messages relay along the job's plan, and the page reader's browser requests, resent by `webReaderOutbound` (`src/web-reader-outbound.ts`).** Some sites refuse requests without that User-Agent, and a Worker's `fetch` sends none of its own. `webReaderOutbound` refuses IP literals and `localhost` and sends with `redirect: "manual"`, so every redirect hop comes back through it.

**This Worker holds no model key of its own, and none reaches a container or storage.** A web-animation submit carries the run's keys sealed by our worker to `INGEST_KEY_SEAL_PUBLIC_KEY`, which `src/jobs/routes.ts` opens with `KEY_UNSEAL_PRIVATE_KEY` and hands to the job object, which holds them in memory only (never in storage, the job record or a log).

**Build every Durable Object stub through `src/durable-stub.ts`: `stubNamed` / `stubWithId` turn the platform's own resends off, and a container's outbound callback uses `callbackStubNamed` / `callbackStubWithId` with `maxRetries: 2`.** The runtime resends a failed Durable Object call up to five times by default, which stacked on a Workflow step's retries or our caller's `httpRequest` multiplies the sends ([root rule](../../AGENTS.md#graceful-shutdown)); a container process sends each callback once, so the stub's two resends are that call's one retry layer.

## State

**The upload path keeps no state between requests: the R2 `uploadId` and each part's etag travel with the caller and come back on every request.** This package also does not judge whether an upload is dead (the server computes task deadlines when a node's task list is read) or whether a key is already being finished (the server takes that grant from the ledger before calling).

**State lives in Durable Objects and Workflows: `CompletionOutbox` (`src/completions/completion-outbox.ts`, SQLite, the `COMPLETIONS` binding; one shared outbox and one inbox per server process), the three Workflows bindings (`UPLOAD_FINISH_WORKFLOW`, `FETCH_WORKFLOW`, `PEAKS_WORKFLOW`), and the container classes `MediaContainer` (one per storage key, also holding that key's Agent media reads by request id and its video presentation state, `src/video-presentation-store.ts`), `MiniToolContainerStd1` / `MiniToolContainerStd4` (`src/jobs/mini-tool-container.ts`, same image, one class per instance size, one instance per job id, destroyed at the job deadline; a resubmitted planned job whose request differs is answered 409), `MiniToolContainerGl` (the same class shape on the `gl` image, for transition windows; its `MINI_TOOL_GL` binding is optional and a job naming it answers 503 without it), `LongMediaContainer` (`src/jobs/long-media-container.ts`, durable long-media jobs), `WebAnimationContainer` (`src/jobs/web-animation-container.ts`, its own image `web-animation.Dockerfile`, one instance per creation or modification job), `WebAnimationRenderContainer` (`src/jobs/web-animation-render-container.ts`, its own image `web-animation-render.Dockerfile`, one instance per export) and `WebReaderContainer` (`src/web-reader-container.ts`, one instance per `web_fetch` call, destroyed when the read ends or past the call's deadline).** The mini-tool class is selected by `config/mini-tools.yaml`; long-media jobs use the `LONG_MEDIA` binding and page reads the `WEB_READER` binding.

**Web animation is optional: the `WEB_ANIMATION` and `WEB_ANIMATION_RENDER` bindings and the `KEY_UNSEAL_PRIVATE_KEY` secret stay out of `REQUIRED_SETTINGS`; without its binding a job route answers 501 `feature_disabled` after the secret check, and so does a creation submit with no model plan, without that secret, or whose sealed keys are absent or do not open (`src/jobs/routes.ts`); an export's render job runs no model call and carries no keys.** Its container also reaches `model.local`, where every call is registered with the job object before it is sent and ended exactly once; a job object that restarted has lost its keys, so its next call fails the job as `key_lost_on_restart`. **The font set's static assets are not optional: every Timeline preview with text reads `/web-animation/fonts/`, so `[assets]` is on in every environment and `scripts/dev.mjs` refuses to start a Worker without it.** Its `faces.json` and `glyphs.json` (`scripts/web-animation-fonts.mjs`) are served immutable, so changing either means a new `font_set_version`.

**A container cannot reach the internet; downloading the source, writing results back and reporting all go through the Worker's outbound handler, which only allows the keys the job names (`src/jobs/mini-tool-container.ts`; for web animation `src/jobs/web-animation-container.ts`, whose `r2.local`, `jobs.local` and `model.local` are the only addresses its container reaches, and `src/jobs/web-animation-render-container.ts`, whose container reaches only `r2.local` and `jobs.local`).** `WebReaderContainer` is the one container whose requests reach any public site, and only through `webReaderOutbound`. A job's Durable Object, not its container, writes the completion message when the job's state changes.

## Bytes and R2

`src/stored-object.ts` assembles the object and hashes it. `src/part-layout.ts` checks a part against the layout the ticket signed: once before writing to R2, the only moment bytes can still be stopped, and again item by item over the manifest at finish before counting parts.

## Failures

**Every failure goes through `noteFailure` in `src/error-monitoring.ts`; never `console.error` a new failure directly.** It always logs and reports by default, through `@sentry/cloudflare` unless the platform's entry hands in another reporter; pass `userInput: true` only when the user's own input caused it (an unreachable link they gave, a part whose sender stopped mid-body, stored bytes of a type we refuse). Check: do we need to fix this failure? Caused by the user's input → `userInput: true`; anything else → report.

**Keep "reading the source failed" apart from "writing R2 failed": the first is the sender's side, the second is ours.** `writeStreamAsParts` throws `SourceReadError` for the first.

**A new required var, secret or binding goes into `REQUIRED_SETTINGS` in `src/index.ts`, so a missing one answers 500 with its name.** It lists `INGEST_SHARED_SECRET`, `ALLOWED_ORIGINS`, `BUCKET`, `MEDIA`, `MINI_TOOL_STD1`, `MINI_TOOL_STD4`, `LONG_MEDIA`, `WEB_READER`, `COMPLETIONS` and the three Workflows bindings.

## Configuration

**Only people changing this Worker, or running a full upload on their own machine, need to configure it.** Typecheck, unit tests and integration tests never touch it, so do not set it up to run tests.

**Wrangler does not interpolate `${VAR}`; values in `wrangler.toml.template` are notes for humans.** A `${X}` in `[vars]` arrives as the literal string.

## Deploy

**A deployment needs the Workers Paid plan: Containers have no Free allowance, and the Workflows limits here are Paid ones.** On Paid, Workflows runs up to 50,000 instances at once per account, not counting instances waiting in `step.waitForEvent` or `step.sleep`, and creates up to 300 instances a second per account and 100 per Workflow; past that a create answers 429, which our caller's `httpRequest` sends again and then settles as failed. Each container class runs at most its `max_instances`, and a start past it is refused (503), settled the same way. The three Workflows keep finished and errored instances for one day (`default_retention`, success and error): long enough that a second create under the same id meets the first for the whole of a task's two hours, so a retry never starts the same work twice, and short enough that an instance's params are cleared a day after it ends.

**Deploy with `pnpm --filter @breatic/ingest deploy:worker` (it passes `--env production`); the script exists only in this package, so `pnpm deploy:worker` at the repo root fails.** The name has a suffix because `pnpm deploy` is a pnpm subcommand that would shadow a script called `deploy`.

### Redeploy after an ingest PR merges

**After a PR that changed `packages/ingest` merges, the production Worker is redeployed from a clean `origin/main`, never from a task branch, through the production handoff in [the root rule](../../AGENTS.md#cloudflare-worker-environments).** Production services sign tickets with `main`'s code, and a stale Worker fails their uploads. Check: `git diff --name-only <merge>^1 <merge> | grep ^packages/ingest/` prints anything → hand over a redeploy.

1. Check out `origin/main` in a separate worktree, run `pnpm install --frozen-lockfile`, and copy your `wrangler.toml` in.
2. Compare with what is live: `npx wrangler deployments list --env production`, then `npx wrangler versions view <id> --env production --json`; `npx wrangler deploy --env production --dry-run` must list the same bindings and vars (`containers`, Durable Object bindings, `exports` and `workflows` do not inherit into `[env.production]`, so each is written there again).
3. `pnpm --filter @breatic/ingest deploy:worker --var SENTRY_RELEASE:<merge commit>`, then confirm each container application reports `SUCCESS Modified application`.

## Tests

**Most tests run in real workerd (`@cloudflare/vitest-plugin`), because R2 multipart and `crypto.DigestStream` have no Node stand-in; a mock would only encode our guess about the platform.**

**Tests that touch neither run on Node and end in `.node.test.ts`; `vitest.config.ts` splits the two projects by that suffix.** Check: does this test assert platform behaviour or our own logic? Platform → workerd; our logic with no R2 and no `DigestStream` on the path → Node.

**The tests that run real ffmpeg (`MEDIA_TESTS` in `vitest.config.ts`: `container/__tests__` and the few beside it) run inside the production image with `scripts/test-container-in-image.sh`, which uses the image's ffmpeg; CI runs them only there, its package job leaving them out with `INGEST_MEDIA_TESTS=image`, and the image build runs the Python analysis tests.** Check: does this test depend on how ffmpeg decodes or encodes? Then it belongs in `MEDIA_TESTS` and the script's default paths.

**A test that asserts on elapsed time runs on Node.** Isolate start-up in the pool is scheduled by the pool, not the test, and varies by orders of magnitude between runs.

**`src/media-read.ts` (edge side) may only `import type` from `src/media-container.ts`; the dependency runs container → edge.** The container class pulls in `cloudflare:workers` at load time, and one value import drags it into Node tests.

**Tests declare their own bindings and compatibility date in `vitest.config.ts` and never read `wrangler.toml`.** That file is not committed, so a test reading it only runs on machines that happen to have one.
