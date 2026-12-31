# @breatic/core

The backend shared kernel. These rules apply when you change anything under `packages/core/`.

## Database

### Database code lives in core

**The Drizzle schema, migrations and database clients live only in `src/db/`; worker has no `drizzle-orm` dependency and reaches the database through repository and service APIs in `@breatic/core` and `@breatic/domain`.** Repos in server, domain and collab all query through core's `db` / `yjsDb`, so a second schema or client elsewhere would split the pool and the migration history.

### Queries bind to the open transaction

**While a transaction is open, a query issued through `db` or `yjsDb` in the same async flow runs on that transaction, and a transaction opened inside it is a savepoint (`bindToOpenTransaction` in `src/db/client.ts`).** A transaction that waits for a second pool connection holds the service's whole pool once every connection is held by such a transaction, until the queue timeouts fail the waiting requests. A query built inside the transaction keeps the session it was built on, as one built on `tx` does, so await it before the callback returns. Passing `tx` explicitly stays correct; a test that needs a separate session while holding a transaction starts it from an `AsyncLocalStorage.snapshot()` taken before the transaction began.

### Two Postgres databases

**There are two databases: the product database (`db/schema.ts`, `db/migrations/`, clients `db` / `rawPg`) and the Yjs database (`db/yjs-schema.ts`, `db/migrations-yjs/` with its own journal, clients `yjsDb` / `yjsRawPg`, URL `YJS_DATABASE_URL`).** Every migration belongs to exactly one of them, so name which one, and pass `--yjs` to `pnpm db:journal-add` for the Yjs database.

### Collab's write scope

**collab logs in as its own login holding `collab_writer` (migration `0146`), and its write list is `COLLAB_WRITE_SCOPE` in `src/db/collab-write-scope.ts`; a change to what collab writes changes the grants in a migration and that list in the same change.** collab compares its grants with the list at startup (`checkWriteScope`) and exits on any difference, and its integration suite runs every collab write under such a login. Check: does this migration grant `collab_writer` something, or create a `SECURITY DEFINER` function? Then collab will refuse to start until the list matches or the function is gone.

### Migrations are hand-written

**Since `0018` every migration is a hand-written `NNNN_name.sql`; never run `drizzle-kit generate`.** drizzle-kit's snapshot is frozen at `0017`, so generating diffs `schema.ts` against it and emits every later change again as new.

To add a table or index: write the `.sql` (a partial unique index is written out in full, `CREATE UNIQUE INDEX ... WHERE ...`), run `pnpm db:journal-add <tag>`, then add the `pgTable` definition to `schema.ts`. Index declarations in `schema.ts` are documentation only; the `.sql` is what runs.

### Journal timestamps come from the command

**Add every journal entry with `pnpm db:journal-add <tag>`; never type a `when` by hand.** `drizzle-orm` decides what to run from the newest `created_at` recorded in the database, so a `when` in the future makes every later migration be skipped while `pnpm db:migrate` reports success and exits 0. `repo-lint`'s `migration-journal` check guards the file only.

**A green check does not mean a database will run its migrations.** The database stores each `when` verbatim, so after pulling a journal timestamp correction run `pnpm db:journal-repair` (report) and then `pnpm db:journal-repair --apply` once against every database you have; it rewrites the stored times and runs the migrations that were skipped.

Before renumbering a migration that collided with one already on main, or after merging a migration whose `when` is below the newest one your database has run, invoke `/postgres-drizzle` ([skill](../../.claude/skills/postgres-drizzle/SKILL.md)).

Check: am I about to type a number into a journal? Run the command instead.

### Every table has created_at

**Every table has `created_at timestamp with time zone DEFAULT now() NOT NULL`, with no exemptions.** Entity tables use the `timestamps` helper in `schema.ts` (`created_at` + `updated_at`); append-only history and event tables use `created_at` alone. Tables use UUID primary keys. `breatic/schema-timestamps` enforces this and fails any table whose columns it cannot read.

### Soft delete only

**Rows are never hard-deleted: every table has `deleted_at`, foreign keys are `restrict`, and list queries filter `deleted_at IS NULL`.** Account erasure has its own flow. A table with nothing to soft-delete (append-only ledger, internal queue, one-time credential) goes into `NO_SOFT_DELETE` in `eslint-rules/src/rules/schema-timestamps.ts` with its reason written beside it; an entry without a reason is a violation.
Check: about to add a table to `NO_SOFT_DELETE`? Ask whether its rows go away with their project; project-scoped audit and business rows (activity feed, node history) keep `deleted_at`, and being append-only is not by itself a reason.

### Partial unique indexes cannot use now()

**A partial unique index predicate must be immutable, so it cannot reference `now()`; uniqueness that depends on time ("one live pending invite") is enforced in code before the insert.** An expired row keeps its slot in the index until something moves it to a terminal state, as `expireStalePending` does for studio invites.

### Runtime imports in schema.ts must load under require

**Every package `schema.ts` imports at runtime must expose an `exports` condition that `require` matches.** drizzle-kit (`db:studio`) loads the schema as CommonJS; a package without such a condition fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`, and the error names that package, not `schema.ts`. `@breatic/shared` has a `default` condition on every entry for this, and `src/db/__tests__/drizzle-kit-loads-schema.test.ts` runs drizzle-kit against the schema.

Check: am I adding a runtime import to `schema.ts` from a new package? Then run that test.

### DDL in sql templates needs sql.raw

**In DDL fragments in `schema.ts` (CHECK constraints, defaults), interpolate values with `sql.raw`, never `${value}`.** A `${value}` inside drizzle's `sql` template becomes a bind parameter, and DDL cannot carry parameters.

Check: render the fragment with `new PgDialect().sqlToQuery(...)`; any `$1` means it will break.

## Identity and membership

### Membership limits

**Configured tiers use `config/membership.yaml`; active enterprise membership uses the account's saved negotiated limits.** Count ceilings are non-negative integers checked as `count >= limit`, so zero means zero and large values remain ordinary limits; `running_tasks_per_user` is at least 1 (1–30 in an agreement). An active agreement's `storage_bytes` caps storage like any tier; only an enterprise account without a saved agreement keeps uncapped storage. The running-task limit comes only from `runningTasksPerUserOf`, which gives an account without an agreement the constant 10 instead of the limits lookup's error.

**Read effective tiers, limits, storage and subscription-settlement protection through `auth/membership.repo.ts`, which derives them from one membership snapshot.** Studio entitlement belongs to its current admin; missing legacy enterprise information remains explicit. Read [membership entitlements](../../docs/ARCHITECTURE.md#membership-entitlements) before changing expiry, origin protection, presentation or management writes.

**Enterprise information writes share the account row lock and retain the checked revision and immutable operation result in one transaction.** Quota consumers keep the lock on the entity whose set they count.

Check: does this decision use one complete membership reading and the current admin, with the counted set's existing lock retained?

### A stopped account consumer says why

**An account consumer's `stop(cause)` tells the user their session ended only for `access_ended`; `interrupted` is this service failing to vouch for the account (shutdown, lost Redis subscription, lease not renewed) and is answered as a temporary failure: 1012 on a collab socket, 503 on an HTTP request.** A restart reported as an ended session tells signed-in users that they signed in elsewhere and closes their page.

Check: does this code answer 401 or 4401? Then the account or session itself was refused.

### Mutable state reads the current source

**Who owns or administers something is read from `studio_members.role`, never from an audit column such as `studios.created_by_user_id`.** Audit columns record the creator and never change, so after a transfer they still name the previous owner.

Check: can this state change? Then it cannot come from an immutable field.

## Redis

### Redis databases and keys

**Redis is split by database: DB0 sessions, locks and rate limits (`getRedis`); DB1 BullMQ (`getQueueRedis`); DB2 cross-service streams (`getStreamRedis`); DB3 collab instance coordination (`getCollabRedis`).** Keys start with `{env}:` and then their kind (`{env}:session:{token}`, `{env}:stream:task-events`), every key has a TTL except the Agent chat queue's `queue`, `taken` and `awaiting` (`packages/server/src/modules/chat-queue/chat-queue.service.ts`), which hold what the user sent and the call waiting for an answer (a questionnaire, or a read of Spaces the Project page answers) until they are answered, withdrawn, refused or the conversation is deleted, the set of conversations paused at a read of Spaces (`packages/server/src/modules/conversation/running-turns.service.ts`), which keeps them until the user comes back, the mark that a local Agent's last run failed (`halted` in `packages/server/src/agent/local-run-store.ts`), which holds back what waits there until the user sends again or the conversation is deleted, and the deadline sweep's watermark (`packages/worker/src/handlers/deadline-sweep.ts`), one key per deployment that must outlive any stop of the sweep so the next round covers everything due since, and streams are trimmed to `STREAM_MAXLEN` in `infra/event-stream.ts`.

**Pub/sub channels and the session cookie are separated between deployments on one host only by `REDIS_KEY_PREFIX`.** `SUBSCRIBE` ignores the DB number and a browser shares cookies across ports of one host; session cookie names are built only in `infra/session-store.ts` (`sessionCookieName()`, and `hostOnlySessionCookieName()` for the host-only name the server expires once site-wide sign-in is on).

Check: is this really separated by DB number or port? Channels and cookie names are not.

### Dedicated Redis connections stay separate

**Subscriber, blocking-read and pub/sub connections each keep their own socket; never merge them to save connections.** Those commands take over the connection by protocol, so sharing one blocks or breaks every other user of it.

### Stream keys

**Cross-service stream keys come only from `taskEventsStreamKey()` and `lifecycleStreamKey()` in `infra/event-stream.ts`.** A hand-built key makes the publisher and the consumer disagree without any error.

## Connections, startup and config

### Connection lifetimes are explicit

**Every Postgres, Redis and queue client sets its idle timeout, lifetime, keepalive and reconnect behaviour explicitly (`idle_timeout` / `max_lifetime` in `db/client.ts`, `keepAlive` / `reconnectOnError` in `infra/redis.ts`).** Client defaults do not recycle idle connections, so a long-running process ends up holding stale ones its pool still thinks are alive.

**Every Postgres pool bounds how long a query may wait for a connection and how long opening one may take (`queue_timeout_s` / `connect_timeout_s` in `config/database.yaml`, applied by `createPgClient`); each timeout is reported once through `onDatabaseWaitTimeout` (`db/wait-timeouts.ts`) and logged by the service entry as `db_wait_timeout`.** postgres.js waits for a free connection without limit by default, so one exhausted pool hangs every request behind it.

### Startup checks infrastructure

**Every service calls `checkInfraReady()` (`infra/connectivity-check.ts`) at startup with the Redis clients it uses; it probes both Postgres databases and those clients and throws `InfraNotReadyError`, and the entry exits. Migrations are a separate step that startup never runs.** A service that starts without its infrastructure hangs silently instead of failing.

### Config is injected and read lazily

**The db, Redis and logger singletons build themselves on first use, so the `@breatic/core` barrel can be imported before `initCore` runs.** Every known key, including the health ports (`SERVER_HEALTH_PORT`, `WORKER_HEALTH_PORT`, `COLLAB_HEALTH_PORT`) and `INTERNAL_API_*`, is in the zod schema in `config/schema.ts` and read through `env` or `getConfig()`; keys outside the schema (`PATH`, `HOME`, an upstream's `key_env` in `config/provider/upstreams.yaml`) are read with `getRawEnvVar()`.

### Logger methods need their instance

**Call pino level methods on the logger (`logger.error(...)`); never assign one to a variable and call it bare.** They use `this`, and tests cannot catch the mistake because the default `logger` export is an auto-binding Proxy until `initLogger` swaps in the raw instance that production uses.

## Durable account activity

**All first-party account activity inserts go through `accountActivityRepo.recordActivity(input, tx?)`.** User-facing business writes pass their existing product transaction; worker completion, automatic memory and deferred usage do not produce fresh interactions. Project access carries a stable account-scoped `visitId`; its original row is the immutable receipt.

**Collection coverage starts empty and is opened only after every promised collector is verified.** Use `accountActivityCoverageRepo` through `pnpm db:activity-coverage <open|close> --version 1 --operator <operator-id>`; never synthesize coverage from legacy timestamps or bridge a known outage.
