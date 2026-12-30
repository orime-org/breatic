# breatic agent rules

## Rule files

Rules for coding agents live only in `AGENTS.md` files: this one for the whole repository, `packages/<pkg>/AGENTS.md` for one package. Every `CLAUDE.md` holds the single line `@AGENTS.md` and nothing else; repo-lint `agent-rule-files` fails the build otherwise. Invoke `/editing-agent-rules` ([skill](.claude/skills/editing-agent-rules/SKILL.md)) before editing any `AGENTS.md`, `CLAUDE.md` or project skill.

## Project overview

breatic is the real-time collaborative AI workspace for creative teams: a TypeScript pnpm + turbo monorepo of 11 packages, with three Node services (`server`, `worker`, `collab`), the `web` front end, the `ingest` Cloudflare Worker and the `desktop` Electron client. The product nouns are Studio, Project and Space (a Space type is canvas, document, 3d, timeline or web_animation, shown as Motion); never invent a `Workspace` entity or name. An Agent is online (our servers run it) or local (a program on its user's computer runs it, through the desktop client); use no other name for either.

- **breatic is a content-creation tool, not a design tool.** Benchmark it against content-creation products and describe it that way in copy, docs and the Agent's product guide.
- **The person using the product is the user, never the reader, in identifiers, comments, docs, tests and text sent to the model.** breatic is a tool, and whoever works in it is its user. Check: does this word mean someone using breatic? Then `user`; screen readers, code that reads data and people reading documentation keep `reader`.
- **breatic is source-available under the [Breatic Source-Available License 2.0](LICENSE) (`LicenseRef-Breatic-Source-Available-2.0`), not an OSI-approved licence; keeping the Breatic name, logo and notices is a condition of section 12, and [TRADEMARKS.md](TRADEMARKS.md) describes the branding rules.** Outside contributors accept the [CLA](CLA.md) version 2.0 before their first pull request merges, which lets Orime, Inc. license the code commercially. Check a dependency's licence before adding it: no GPL or AGPL code inside our packages or bundles, because that code could not be licensed under our terms; a separate GPL program shipped beside ours (the ingest container's ffmpeg) is recorded in `THIRD-PARTY.md`.

| Read | When |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | before changing package structure, a data flow, configuration or anything else it describes; its Frontend part before web implementation work |
| [docs/DD-PROCESS.md](docs/DD-PROCESS.md) | before designing anything that hits a trigger in its section 1 |
| [docs/TDD-MANDATE.md](docs/TDD-MANDATE.md) | before writing tests for new or changed behaviour, and for critical-path test requirements |
| [docs/TEST-MANDATE.md](docs/TEST-MANDATE.md) | before writing or running smoke and E2E tests, or deciding which test tier a case belongs to |
| [docs/ACCESSIBILITY-BOUNDARY.md](docs/ACCESSIBILITY-BOUNDARY.md) | before scoping accessibility work or answering an accessibility finding |
| [self-host/DEVELOPMENT.md](self-host/DEVELOPMENT.md) | when setting up local development from scratch |

## Commands

```bash
cp .env.dev .env && docker compose up -d postgres redis  # first local run: Docker runs only Postgres and Redis; services run on the host, so DB and Redis URLs use localhost
pnpm db:migrate                 # from the repo root, after every pull or merge of main that brings migrations
git diff --name-only HEAD@{1} HEAD -- packages/core/src/db/migrations packages/core/src/db/migrations-yjs  # did it bring any?
pnpm dev                        # turbo builds dependencies first, then watches every service
pnpm db:journal-add <NNNN_name> # after hand-writing a migration (add --yjs for the Yjs database); never type the journal `when`
pnpm db:journal-repair          # once per database after a journal timestamp fix: read the report, then rerun with --apply
pnpm typecheck && pnpm lint && pnpm lint:repo && pnpm lint:dependency-cruiser && pnpm test && pnpm test:integration
pnpm lint:fix                   # adds missing license headers and rewrites relative imports to aliases
pnpm install --frozen-lockfile  # before pushing whenever a package.json or pnpm-workspace.yaml changed
```

Full Docker deployment: `cp .env.docker .env`, follow [self-host/LOCAL.md](self-host/LOCAL.md), then `docker compose up -d`. The CI check list is the `pnpm` lines in `.github/workflows/ci.yml`; read them before claiming a branch passes CI. To debug a running service, grep `logs/<service>/<service>.<yyyy-MM-dd>.log` (pino JSON); stdout is piped through turbo and cannot be read by killing the process. Starting, reusing or stopping `pnpm dev` and other long-lived processes: invoke `/dev-processes` ([skill](.claude/skills/dev-processes/SKILL.md)).

## Conventions

### Function definition format
**Every named function unit (function declaration, class, class method, arrow or function expression assigned to a variable) has a TSDoc comment, an explicit return type and `@throws {ErrorType}` for what it throws; types live in the signature, never in the comment.** Exported or private makes no difference; inline anonymous callbacks and tests are exempt. ESLint enforces it; read [docs/ARCHITECTURE.md#coding-standards-function-definition-format](docs/ARCHITECTURE.md#coding-standards-function-definition-format) before writing a doc comment you are unsure of.

### TypeScript strictness
**TypeScript is strict everywhere: no `any` (use `unknown`), no `var`, no `require()`.** The same lint level applies to every package, front end included.

- **Every first-party TypeScript file, tests included, starts with the two-line SPDX header (`// Copyright (c) 2026 Orime, Inc.` and `// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0`); the shadcn vendor directory `packages/web/src/components/ui/` carries none.** `breatic/no-missing-license-header` checks both lines; `pnpm lint:fix` writes it.
- **Non-test code imports through the package's own alias (`@shared`, `@core`, `@domain`, `@collab`, `@worker`, `@server`, `@web`, `@desktop`, `@ingest`, `@integration-tests`, `@provider`), never `./` or `../`, and nothing uses `@/`.** A unique prefix per package keeps imports resolvable when one package's source is compiled inside another's; `breatic/no-relative-import` enforces it and `pnpm lint:fix` rewrites violations. Judging whether a tsconfig alias is dead: invoke `/build-tooling` ([skill](.claude/skills/build-tooling/SKILL.md)).
- **There is no Prettier; formatting is ESLint's job.** Never run `prettier`: it reflows whole files against the ESLint `indent` rule. Fix format with `pnpm lint:fix` (`eslint --fix`), which touches only violating lines.
- **Test files live in a `__tests__/` directory beside the code they test (`breatic/test-file-location`).** When moving a test there, deepen its relative imports and the path argument of every `vi.mock("./x")`; a missed `vi.mock` path fails silently as `.mockResolvedValueOnce is not a function`.
- **`no-cjk` keeps CJK out of tracked and untracked non-ignored `.ts .mts .cts .tsx .css .yaml .yml .sh .mjs .cjs` files, every `AGENTS.md` and project skills; it exempts the JSON catalogs under `locales/`, its two allowlisted data files and test files (`TEST_FILE` in `repo-lint/src/file-kinds.ts`).** The test exemption exists only because the guard cannot tell required CJK from careless CJK: test names, assertions and comments are still English, and CJK is allowed only when the behaviour under test is multilingual or the data must be CJK. Scaffolding under `src/` that only tests import (`packages/web/src/test-utils/a11y.ts`) is scanned.
- **Runtime parameters (rate limits, page sizes, member caps, concurrency, timeouts, debounces) live in `config/*.yaml`, read through a zod loader with `.default()` and a getter; never write the number in code.** Rate limiting always goes through `rateLimitFor` in `packages/server/src/middleware/rate-limit.ts`. Deployment settings (ports, database, Redis, secrets, origins) are environment variables in the core env schema. Check: would operations or product want to change this without a code change? Yes → yaml; a contract bound such as a maximum string length → the zod schema.
- **Calls to our own backend from web use the axios instance in `packages/web/src/data/api/request.ts`; calls to anything external (cloud storage, vendor APIs, arbitrary URLs) use `httpRequest` from `@breatic/shared`, on both sides.** Bare `fetch` is blocked by `breatic/no-naked-fetch`. The one exemption the lint grants is `@breatic/provider`, which carries its own HTTP module because it is meant to be able to leave this repository (the ingest Worker is outside the rule's scope): [packages/provider/AGENTS.md#its-own-http-module](packages/provider/AGENTS.md#its-own-http-module).
- **Servers record time in UTC (`timestamp with time zone`, `now()`, microseconds); the wire carries absolute instants in the field's existing form (ISO string or epoch ms); web shows the user's local time.** Check: turning a timestamp into text? Never slice the string (`iso.slice(0, 10)` is the UTC day), parse with `new Date(iso)` and pass `getLocale()` to every `toLocale*` call. Check: does a database timestamp pass through `Date` and back into a query, as keyset cursors do? Carry the full-precision text instead; `Date` drops microseconds and rows sharing a millisecond are skipped.
- **The interface languages are one list, `INTERFACE_LOCALES` in `packages/shared/src/i18n/interface-locales.ts` (code, direction, English name); adding one means a row there, its four catalogs (`locales/<code>.json` and the same file under `template-styles/`, `agent-roles/` and `model-catalog/`), its word for every concept in `repo-lint/src/termbase.json`, the tables a missing language fails to compile in (`packages/web/src/i18n/locale-bootstrap.ts`, `packages/web/src/features/preferences/supported-langs.ts`, `packages/web/src/spaces/canvas/generate/template-style-messages.ts`, `packages/web/src/pages/project/chrome/agent-rail/agent-role-templates.ts`, `packages/desktop/src/main/strings.ts`), the ones a test or repo-lint reports: `NAME_COLLATIONS` (`packages/domain/src/project/project-list-cursor.ts`), `Name[xx]` in `packages/desktop/electron-builder.config.mjs` and `KEPT_SAME_WORDS` for a language in Latin letters, and the ones nothing reports: `FALLBACK_BY_LOCALE` (`packages/web/src/lib/text-decode.ts`), a font for a script Inter lacks (`packages/web/src/theme/script-fonts.css` with `--font-sans`, and `FAMILIES` in `packages/ingest/scripts/web-animation-fonts.mjs`), the quotes in `repo-lint/src/catalog-grammar.ts` and `packages/shared/src/official-site.ts` once the website has it; then a full `pnpm test`, `pnpm test:integration` and `pnpm lint:repo`.** Code that needs the languages reads the list and never writes its own.
- **On-screen presentation uses a third-party library whenever one fits (renderers, editors, charts, highlighting, virtual scroll, overlay positioning, animation); data formats, database schema, API contracts, domain models and state machines are always ours.** A library's bugs are fixed by everyone who uses it, and a third-party shape leaking into stored data is ours forever. Only two things justify building UI ourselves: no fitting library exists (name the ones checked) or none has a commercially usable licence.
- **A file is dead only when every exported symbol has no caller across the repository, searched one by one past barrel re-exports (excluding the file itself, barrels and tests).** Consumers import symbols through `index.ts` barrels, so a filename search finds nothing for live code. Read the docstring before deleting; if it contradicts the deletion, raise it.

## Architecture

### Shared or core
**`@breatic/shared` holds what web or the ingest Worker uses as well as the backend and must stay browser-safe ([packages/shared/AGENTS.md#browser-safe-dependencies-only](packages/shared/AGENTS.md#browser-safe-dependencies-only)); `@breatic/core` holds what only the Node backend shares.** The ingest Worker cannot load core, and a format written twice (such as the upload ticket in `packages/shared/src/upload/ticket.ts`) drifts until each side rejects the other's. Check: does web or the ingest Worker use it? Either → shared; neither → core, or the one service that uses it. Only production code counts: a test on the other side holds its output to the shared schema and never pulls a one-side check into shared. Main entry versus subpath entries: [packages/shared/AGENTS.md#main-entry-and-subpaths](packages/shared/AGENTS.md#main-entry-and-subpaths).

### Backend package boundaries
**Place backend code by who uses it: `@breatic/core` when collab and another service use it, or it is infrastructure, shared schema or a cross-service event; `@breatic/domain` when only server and worker use it (the AIGC business); otherwise the one service that uses it.** The dependency graph is `shared ← core ← {domain, collab}`, `domain ← {server, worker}`; dependency-cruiser enforces `library-no-app-import` and `collab-no-domain-import`. Inside a package, routes, worker handlers and collab hooks only translate protocol into service calls; services hold the business logic and never import `hono` (`service-no-hono`). Cross-service: a synchronous answer is a function call; asynchronous or fan-out work is a Redis event whose contract lives in core or shared.
- **Each table has one repository module; services call it and never write SQL (`breatic/no-raw-sql-outside-repo`).** Check: before calling a table single-owner, did a repository-wide search over `packages/*/src` find every read and write? A "X-owned" comment is not evidence, and the lint checks only where SQL is written, not how many repositories touch a table.
- **Drizzle types (`$inferSelect`, `$inferInsert`) stay inside `*.repo.ts`; repositories map rows to hand-written entities in `packages/shared/src/types/entities.ts` (`breatic/no-drizzle-type-leak`).** Exporting a new entity: [packages/shared/AGENTS.md#main-entry-and-subpaths](packages/shared/AGENTS.md#main-entry-and-subpaths).
- **The front end alone creates canvas nodes and sets their position and layout; the backend only updates an existing node's status and result.** The backend has no knowledge of layout. The one exception is annotations: collab writes a sticky note (`annotation` node) at the position the page gives, and the notes, replies and resolves on stickies and media nodes, on their author's behalf, so a Commenter, whose connection is read-only, can annotate (inner#2291).
- **Work that touches money, secrets or heavy compute (all AIGC, transcoding, very large file parsing) runs in the backend; pure media transforms a browser can handle (rotate, crop, split, compress, thumbnail) may run in web and upload their result like any upload.** Credits are charged only for paid external calls, meaning AIGC model calls and Cloudflare container compute (by what it used), wherever the work runs.

### Library packages do not read env
**`@breatic/core`, `@breatic/shared`, `@breatic/domain` and `@breatic/provider` never read `process.env` or load `.env`; each service's `src/bootstrap-config.ts`, the first import of its entry, calls `dotenv` and `initCore(process.env)` once, and provider reads the deployment's keys through the `keyOf` its caller passes and takes an account's own keys on each call.** `breatic/no-library-env-access` enforces it; how libraries then read configuration: [packages/core/AGENTS.md#config-is-injected-and-read-lazily](packages/core/AGENTS.md#config-is-injected-and-read-lazily).

### Library packages do not log
**The library packages (`@breatic/core`, `@breatic/shared`, `@breatic/domain`, `@breatic/provider`) never call `logger.*` or `console.*`: they throw, or return a typed result or sentinel (`{ exists: false }`) when throwing is impossible.** Only the application layer knows the request context and whether to alert, so audit lines (`user_registered`, `payment_completed`) are logged by the route after the service returns, and event-emitter error listeners are attached by the service entry. `breatic/no-library-logger` enforces it.

### Library packages do not exit the process
**Library code never calls `process.exit()`; it throws a typed error (`InfraNotReadyError`) and the service entry catches it at top level, logs and exits.** Only the entry knows what exiting means for its service.

### AIGC generation runs in the worker
**Image, video and audio generation runs as BullMQ jobs in the worker, never synchronously inside a server request.** The only server modules that may call a model directly are the streaming entry points the dependency-cruiser rule `server-no-sync-aigc` allows: agent chat, memory consolidation and the Text mini-tool.

### Prompts pass through extractPromptText
**Every AIGC prompt passes through `extractPromptText()` (`packages/shared/src/agent/extract-prompt.ts`) first, which strips HTML, comments and invisible characters.**
- **Model output is not user-provided content; the rule against rendering user HTML (`packages/web/AGENTS.md`) does not decide how agent output is handled.** Check: did the user type this, or did our model produce it?

### Task time limit
**Every task on a canvas node (upload, generation, understanding, mini-tool, container tools) has one limit, two hours: `default_budget_ms` in `config/node-tasks.yaml`.** Container deadlines and worker waits take this value; a shorter limit kills healthy tasks inside their budget. Time a task spends waiting for a running slot (`running_tasks_per_user`) is not counted: its budget starts when it is let through. Check: writing a timeout or deadline for a task? It is two hours; any other value is asked about first.

### Space task state lives in the Space document
**A background result that has a field in a Space's Yjs document (a canvas node's task counts and content, a Document body media block's upload, a Timeline upload clip, a 3D part's picture, a Space's task change version for its SQL rows) reaches browsers only through that document: the server or worker publishes to the task-events stream, collab writes the field into that Space's document, and the browser reacts to the document.** The document is already synced, persisted and replayed on reconnect, so such a result never rests on a message that can be lost; a Space type takes a change version by being listed in `SPACE_TASKS_TYPES` (`packages/shared/src/types/space-tasks.ts`), written by `packages/collab/src/services/task-listener.ts`, the same listener that writes the results with an event type of their own (canvas node counts, `asset-media`, `document-upload`, `timeline-upload`, `scene-look-picture`). **A result with no field in any Space document but kept in a SQL row (an uploaded 3D part picture that collab did not put on its part, which stays among the Project's images; a project-wide fact such as the activity feed or credits) goes out from collab as a stateless message on the project meta document after its commit, or when it comes due, and the pages that care read it again. A temporary task's result, kept in neither, goes only to the person who started it (`upload:ended`), only the page waiting for it acts on it, and it is redone if lost.** Check: where is the result kept? A Space document field → collab writes it there; a SQL row → a meta-document stateless message; neither → a message to the person who started it.

**The Project page never asks the server again on a timer, except the Agent panel, which keeps its own SSE stream, and the version check; the Studio page, which opens no document, has exactly one poll (`GET /studio-page/poll`, interval in `config/studio-page.yaml`).** The page then shows a change as soon as it is committed without every open tab asking every few seconds; a message lost while a connection is down is not promised, and a page reads everything again when it opens. `packages/web/src/pages/project/__tests__/project-page-no-polling.test.ts` fails on any other timed read among the Project page's modules; the triggers, the deadline sweep and the relay are described in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Check: about to add a `refetchInterval` or a timer that reads the server on the Project page? Put the result in a document field or a meta message instead.

### Storage
**Storage is Cloudflare R2 (`CLOUD_PROVIDER=cloudflare`, the only cloud this edition installs), and the browser never writes to it directly.** The browser asks `POST /assets/upload-ticket`, whose answer is an upload our server has already opened at the ingest Worker with the shared secret (a signed ticket never leaves our services, so each opens exactly one upload), and sends chunks to the Worker, which writes the bucket and hashes the bytes as it writes. Finishing the upload is a task the server queues: it has the Worker start an `up_` Workflows instance that assembles and measures the object, and the result comes back as a completion message our services pull from the Worker, which never calls us. Check: who holds the bytes now?

| Bytes are | Path |
|---|---|
| in the browser | hash in the browser first; a dedup hit skips the upload |
| in our process (provider-returned bytes) | upload first without hashing locally, in parts through the ingest Worker's upload route, which finishes it in an `up_` instance; dedup after its completion message reports |
| only a URL (AIGC temporary link, user link via `POST /canvas/ingest-url` or, for a document's pending media, `POST /assets/ingest-url`) | the ingest Worker fetches it in an `ft_` instance, registered through its completion message (a picture a generation makes only for its own next call is stored the same way and never registered); never download and re-upload; a user URL is untrusted and is validated and rate-limited first |
| produced in a container we started | the container writes through the ingest Worker and registers like an upload; a web-animation package and its Manifest stay under the private `web-animation/` prefix as a `timeline_web_animation_sources` row, never a studio asset, read only through the signed preview route; a video's presentation (its frame-grid descriptor, playback and edit files) is derived under keys from the source key, never a studio asset, read through the server's video-presentation route |

Upload and generation paths only insert objects, never delete them (dedup losers are queued for offline reclaim); every URL a consumer stores comes from the registered record (`publicUrl(record.storage_key)`), never from a freshly written key; a failed registration is a failed upload; hash, size and content type come from the Worker's report on the stored bytes, never from client claims. Mechanism, thumbnails, covers and avatars: the storage paragraph of [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) "Canvas collaboration".
**Space documents store our media by address with their media facts, as a canvas node does, and a medium joins its Project's media (`project_asset_refs`) in the request of the entry that brings it in: an upload, a dedup hit, a generation, a URL ingest, a Motion export's finish, a Project copy, or `POST /canvas/paste`, which every other way our media enter a Space from the browser goes through (`canvasApi.paste`, Agent proposals and Document AI answers included).** Relations are never derived from document bytes afterwards, so collab writes none. Check: does this change bring our media into a Space without passing one of these entries?

### Cloudflare Worker environments
**Breatic has two Worker environments: each worktree runs its own local development Worker, and the production Worker serves users; there is no shared development Worker.** A development stack points `INGEST_BASE_URL` at its own local Worker, so a merged Worker PR needs no development redeploy. Production deployments belong to the deploy Agent, and every handoff must explicitly name the production Worker as its target.
**Transfer uploads are the other exception to registration: on the five routes that mount `acceptTransferBody` (`/canvas/paste`, `/canvas/node-history/snapshot`, `/chat/message`, `/documents/versions`, `/local-agent/runs/:id/tools/:name`), a JSON request body over `request_body_max_bytes` (`config/limits.yaml`) goes up through `POST /assets/transfer-ticket` under the `transfer/` prefix in our own `application/vnd.breatic.transfer` format, and the route is sent `{ "transfer": key }` instead; every other route answers such a body with 413.** The finish marks the grant complete with no `studio_assets` row and no storage usage, and each reference is read once. The deployment must keep the prefix off the public asset domain and give the bucket a one-day lifecycle rule for it ([self-host/LOCAL.md](self-host/LOCAL.md)).

## Server production standards

### Application-layer error logging
**Every `catch` at the application layer (server route, collab hook, worker job handler) logs `logger.error({ err, ctx })`, except a failed model call, which logs at the level `gradeFailure` (`@breatic/domain`) gives, with its cause, model and upstream; an empty or silent catch is forbidden.** Only that layer has the user, request and project context, and only a failure that is ours to mend should reach on-call as an error. Check: at 3am, could on-call trace the root cause from the logs alone? No → add the log and the metric before writing the catch.

### Health checks
**Each service exposes `/healthz` that probes every critical connection (each Postgres and Redis connection it uses), and its entry really calls the logger and `startHealthServer` (`breatic/service-observability`; repo-lint `service-entries-present` keeps the three entries existing).** A load balancer or orchestrator replaces an unhealthy instance; single-host `docker compose` does not (`restart:` reacts only to exits), so there recovery relies on monitoring alerts.
- **Auth failures, rate-limit hits, abnormal queries and pool exhaustion produce structured logs, and production reports error rate, pool size and acquire latency.**

### Graceful shutdown
**Every service shuts down gracefully on SIGTERM, finishing in-flight work before exiting, and every critical path has alerting plus retry or a degraded fallback.** **A remote call made while waiting on work (a status read, a create) relies on `httpRequest`'s three sends; if it still fails, the work is settled as failed and the user starts it again. Never add a retry loop on top, recheck a failed call until a deadline or hand it to a queue retry.** A status read of an AIGC generation the vendor already accepted is the exception: it answers "still waiting" and is asked again until the task's deadline, since the generation is paid for and only its result is late. So is reading a stored file's size, length and cover: the upload already stands without them, and the worker's `media_read_sweep` (`config/worker.yaml`) asks again on its own schedule, five times at most. Beyond those, only payment notifications need a guarantee longer than the transport's; stacked retries multiply calls against a platform that is already down. Check: count the sends every layer adds up to. More than three?

## Testing

- **Run tests from the repository root through turbo (`pnpm test`, `pnpm test:integration`), never `pnpm --filter <pkg> test` or `pnpm --filter <pkg> test:integration`.** turbo builds dependencies first; a filtered run reads stale `dist` of `@breatic/*` and fails with errors CI never shows (a missing column, `is not a function`). `test:smoke` and `test:visual` exist only in web and run as [packages/web/AGENTS.md#tests-and-smoke](packages/web/AGENTS.md#tests-and-smoke) says. Check: was this failure produced through turbo? No → rerun correctly before investigating.
- **Tests that import another package run against its `dist`, so after changing `shared`, `core` or `domain` source, run `pnpm build` before testing, including when mutating code to see whether a test protects it.** Check: did the code under test actually change? Zero red tests after a mutation means suspect the build first.
- Smoke and E2E: read [docs/TEST-MANDATE.md](docs/TEST-MANDATE.md) first and invoke `/smoke-e2e` ([skill](.claude/skills/smoke-e2e/SKILL.md)).

### Critical paths
**Payment, auth, data integrity, AI tool calls, credit deduction and Yjs collaboration need 100% test coverage, explicit invariants and property-based tests (`fast-check`); overall coverage below 80% does not block, an uncovered critical path does.** Definitions: [docs/TDD-MANDATE.md](docs/TDD-MANDATE.md#%E5%85%B3%E9%94%AE%E8%B7%AF%E5%BE%84%E5%AE%9A%E4%B9%896-%E7%B1%BB).

### Test-driven development
**New or changed behaviour follows [docs/TDD-MANDATE.md](docs/TDD-MANDATE.md); read it before writing tests.** It holds the anti-patterns, invariant tooling and how TDD follows DD.

### Due diligence
**A design that hits a trigger in section 1 of [docs/DD-PROCESS.md](docs/DD-PROCESS.md) (security model, cross-package, already shipped, architecture, state machine) runs the DD there before design work, starting with candidate enumeration.** A design's selection section carries a candidate table and a comparison matrix; one candidate is not an enumeration. A state-transition table is the one in section 9, filled for every place the fact is stored.

## Product scope

### Members are trusted
**A path that a legitimate project member can only trigger by deliberately harming another member, whose harm stays on that member's display and clears on refresh, gets no code defence and no todo.** This holds because members are invited by the owner or a studio admin, who sees and can remove them. It decides only whether to add a defence: a branch that breaks the server's own rules is deleted regardless. Not exempt: anything an outsider, an unauthenticated client or another tenant can trigger, and anything that crashes a service, leaks or corrupts data or reaches another project; those get entry-point enforcement.

- **The product is live with real users and data; Yjs document data evolves like any other production data.** Check: about to argue "not launched yet" or "no users"? That reason no longer exists.
- **breatic supports desktop web only: hover may be a primary interaction, and there are no tap fallbacks, touch gestures or mobile layouts.** A finding that touch is not covered is answered with this policy.
- **breatic is a content-creation tool worked with the mouse: every operation is designed for the mouse first, and a keyboard path is built only where it makes creating faster than the mouse (shortcuts such as undo, delete or duplicate); a keyboard route whose only purpose is that the keyboard can reach something is out of scope and never a defect.** Someone who cannot work a mouse cannot do visual creation, the same reasoning as for screen readers. Answer "not reachable by keyboard" findings with this policy. Check: does this key make a creator faster than the mouse? No → do not build it.
- **The product does not support screen readers: anything that only works with screen-reader support (`aria-label`, `aria-live`, `alt`, announcements, screen-reader-driven flows) is out of scope and never a defect, while readable contrast, understandable errors, semantic HTML and visible focus on whatever the keyboard does reach are always built.** Viewers seeing and hearing existing content is a permission matter and fully supported. Answer screen-reader findings from any review with this policy; never claim WCAG 2.1 AA or EN 301 549 conformance, but describe what is done truthfully. Check: does a mouse user benefit? Yes → build it. Read [docs/ACCESSIBILITY-BOUNDARY.md](docs/ACCESSIBILITY-BOUNDARY.md) for the full boundary.
- **Membership tiers differ only in capacity, collaboration size, commercial use and governance; every creative feature and model works on every tier, relaxed moderation alone excepted: it needs a signed enterprise agreement.** Check: about to switch off any other generation feature by tier? Wrong; tiers only limit capacity.
- **"Stored in the database" means a SQL column; a key inside a Yjs document (stored as a blob in `yjs_documents.data`) is that document's internal structure and needs no schema justification.** A real SQL column keeps the full bar: soft delete, `created_at`, a hand-written migration.
- **"Tab" means a Space tab on the Project page, not a browser tab.** Closing a Space tab detaches that Space's Yjs document while the project connection stays alive.

## Public repository

- **This repository is public: commits, PR bodies, docs, comments and `.gitignore` notes must not name the private repository, expose internal service URLs or leak security-sensitive detail.** Say "private documentation" or "internal backlog" when internal material must be mentioned. `no-private-repo-path` enforces the naming half; a path fragment that names no private repository (`design/tokens.css`) is fine and is not reported.
- **`inner#N` (no space; N is the private issue or PR number) is the only way to point at private work; code comments point at the task issue, not a PR.** Wrong: `inner #N`, `inner issue #N`, `inner PR #N`, a path or document name. Right: `inner#123`. An issue in this repository is `#N`.
- **Maintainers track their tasks privately and point at them as `inner#N`; this repository's issues are for outside contributors: the reports they open and the invitations written for them to pick up (`good first issue`, `help wanted`), all under the same public rule.**
- **`docs/` holds only long-lived constitution-level documents; progress, deployment runbooks and configuration registers do not go there, and adding or deleting a markdown file in this repository needs the maintainer's approval first.** Editing an existing file's content needs none. Check: is this document a constraint that rarely changes? No → it does not belong in `docs/`.
- **Docs carry no provenance markers (PR numbers, dates, history); `git blame` answers when.** Hex colours and numbered list items are not provenance.
- **A reference to a document that is not in this repository is deleted outright, never replaced with "see internal docs".**
- **Never read, write or grep a runtime `.env`, and never run a command that interpolates its values into output (`docker compose config`, `env`, `printenv`, dotenv CLIs, `envsubst`); the tracked templates `.env.dev` and `.env.docker` are fine.**
- **A PR updates the docs it affects: the touched `docs/*`, package `AGENTS.md` files and, when it restructures a package, that package's `AGENTS.md`, its `docs/ARCHITECTURE.md` section and its description here.**

## Prohibitions

Each is a rule above, enforced by lint where it can be: business logic in routes or `hono` in services and SQL or Drizzle types outside repositories ([boundaries](#backend-package-boundaries)); a bare `catch` ([logging](#application-layer-error-logging)); `any`, `var`, `require()` ([strictness](#typescript-strictness)); relative imports ([conventions](#conventions)); env reads, logging or `process.exit()` in library packages ([libraries](#library-packages-do-not-read-env)); synchronous AIGC ([worker](#aigc-generation-runs-in-the-worker)); hand-typed journal `when` and non-atomic credit deduction ([core](packages/core/AGENTS.md), [domain](packages/domain/AGENTS.md)).

## Index

| Package rules | Covers |
|---|---|
| [packages/collab/AGENTS.md](packages/collab/AGENTS.md) | Hocuspocus collaboration service |
| [packages/core/AGENTS.md](packages/core/AGENTS.md) | backend kernel: infrastructure, schema, migrations, auth, config |
| [packages/desktop/AGENTS.md](packages/desktop/AGENTS.md) | Electron desktop client: brands, the shell around the web app, the programs of local Agents, its end-to-end cases |
| [packages/domain/AGENTS.md](packages/domain/AGENTS.md) | server and worker AIGC business: assets, credits, tasks, agent |
| [packages/ingest/AGENTS.md](packages/ingest/AGENTS.md) | Cloudflare upload Worker and media containers |
| [packages/integration-tests/AGENTS.md](packages/integration-tests/AGENTS.md) | cross-service integration tests |
| [packages/provider/AGENTS.md](packages/provider/AGENTS.md) | model provider layer: upstream routing, param mapping, estimates and actual costs |
| [packages/server/AGENTS.md](packages/server/AGENTS.md) | HTTP API, auth routes, SSE, agent |
| [packages/shared/AGENTS.md](packages/shared/AGENTS.md) | browser-safe shared code and entry points |
| [packages/web/AGENTS.md](packages/web/AGENTS.md) | React front end |
| [packages/worker/AGENTS.md](packages/worker/AGENTS.md) | BullMQ jobs and their handlers |

| Invoke | Before |
|---|---|
| [`/build-tooling`](.claude/skills/build-tooling/SKILL.md) | changing build, turbo, tsconfig, dependency or lint-guard setup, or when a local build or test run fails oddly |
| [`/postgres-drizzle`](.claude/skills/postgres-drizzle/SKILL.md) | writing schema, queries or migrations |
| [`/dev-processes`](.claude/skills/dev-processes/SKILL.md) | starting, reusing or stopping `pnpm dev` or any long-lived or load process |
| [`/smoke-e2e`](.claude/skills/smoke-e2e/SKILL.md) | writing or running smoke and E2E tests or verifying in a real browser |
| [`/tiptap-prosemirror`](.claude/skills/tiptap-prosemirror/SKILL.md) | changing the document Space editor |
| [`/canvas-reactflow`](.claude/skills/canvas-reactflow/SKILL.md) | changing the canvas Space, its nodes or canvas data |
| [`/web-layout-measure`](.claude/skills/web-layout-measure/SKILL.md) | layout, measurement, scrolling or overlay positioning work in web |
| [`/tailwind-tokens`](.claude/skills/tailwind-tokens/SKILL.md) | writing Tailwind classes, design tokens or CSS |
| [`/radix-shadcn`](.claude/skills/radix-shadcn/SKILL.md) | using or changing Radix or shadcn primitives, or evaluating a UI library |
| [`/react-state-traps`](.claude/skills/react-state-traps/SKILL.md) | writing hooks, effects, stores or optimistic updates |
| [`/web-unit-testing`](.claude/skills/web-unit-testing/SKILL.md) | writing web unit tests or checking that a test protects what it claims |
| [`/web-i18n`](.claude/skills/web-i18n/SKILL.md) | adding or changing UI copy or locale keys |
| [`/ui-demo-fidelity`](.claude/skills/ui-demo-fidelity/SKILL.md) | implementing UI from an approved demo |
| [`/product-guide-sync`](.claude/skills/product-guide-sync/SKILL.md) | changing how users operate the canvas, document space, project page or chat panel (the Agent's product guide) |
| [`/editing-agent-rules`](.claude/skills/editing-agent-rules/SKILL.md) | editing any `AGENTS.md`, `CLAUDE.md` or project skill |
