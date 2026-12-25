---
name: build-tooling
description: Use before changing build or test configuration in breatic (turbo.json, tsup, vite, vitest, tsconfig paths, package.json scripts or dependencies, Dockerfiles, CI workflows), before adding or reorganising a workspace package, when a local typecheck, build or test fails in a way that does not match the change, and before writing an ESLint rule or a repo-lint check.
---

# Build tooling, tests and guards

Writing an ESLint rule or a repo-lint check: read [guards.md](guards.md) first.

## Builds and the package graph

**A `--filter` build or dev run skips the dependency builds that turbo would run first.** Libraries are consumed through `exports.import`, which points at `./dist`.

| Command | What goes wrong |
|---|---|
| `pnpm --filter @breatic/web build` | Runs `vite build` alone, against the old `shared/dist`: a new shared export never reaches the bundle and `verify:chunks` passes falsely. A running root `pnpm dev` rebuilds `dist` in the background and hides this on your machine |
| `pnpm --filter @breatic/server dev` (and root `dev:server`, `dev:worker`, `dev:collab`) | Starts `tsx watch` on the service alone, against the old `domain`/`core`/`shared` `dist`; edits to those packages never load |

Build first (`pnpm build`, or `pnpm build --filter=@breatic/<pkg>...`) or use root `pnpm dev`. A command written into a doc for others to copy must include that build step.

Check: is the code I changed in a different package from the one I am building or starting?

**After restructuring one package, search the whole repository for deep imports into it and run the full `pnpm typecheck`.** Another package importing a moved path breaks, and typechecking only the package you moved stays green while CI goes red.

**A tsconfig path alias can be live with zero uses in its own package.** `shared`, `core` and `domain` point `exports.types` at their `src`, so a consumer's TypeScript reads the dependency's source and meets that package's internal aliases; `integration-tests` reaches the `server`, `worker` and `collab` source through `@server/*`, `@worker/*`, `@collab/*`. Web's tsconfig keeps `@shared/*` although `packages/web/src` never writes it. Whether an alias is dead depends on which packages can reach that source through the dependency graph; a search with zero hits is only the first condition.

**Arguments after `--` go to every task the turbo run starts.** `pnpm turbo run typecheck test --filter=<pkg> -- <test file>` hands the file to `tsc` as well, which then ignores `tsconfig.json` and reports `esModuleInterop` and unresolved-alias errors that have nothing to do with the change; run the tasks separately.

**Restart `pnpm dev` after changing tsup, vite or tsconfig configuration.** The running watchers keep building with the old configuration.

**tsup, vite and vitest only transpile; types are checked only by `pnpm typecheck`.** CI runs `pnpm turbo typecheck`, which reaches a package only through its own `typecheck` script, so a new package without one is never typechecked.

**A new workspace library that a service imports must be added to the runtime stage of `Dockerfile`.** The runtime stage copies each library's `dist` and `package.json` by name, and the `sentry-cli sourcemaps inject` line lists each `dist`; the build stage copies the whole workspace and does not need it. `scripts/backend-sourcemaps.mjs` reads the libraries from each service's `dependencies`, so a missing copy or injection builds locally and fails only in the Docker job's image check.

**A new workspace library that web imports must have its `package.json` copied in `Dockerfile.web` before `pnpm install`.** The web image copies package manifests by name and then builds `@breatic/web^...`; without the manifest, pnpm never links the library and vite fails with `Rollup failed to resolve import`.

## Dependencies

**After changing any dependency, run a plain `pnpm install`, never one with `--filter`.** `pnpm install --filter <pkg>` and `pnpm --filter <pkg> add|remove <dep>` relink other packages' `node_modules`, for example pointing web's `vite` at another installed version, and typecheck then fails in files unrelated to the change while the lockfile diff looks clean.

Check: does the failing file have anything to do with my change? No → run a full `pnpm install` before concluding the code was already broken. To confirm, `ls -l packages/<pkg>/node_modules/<dep>` and compare the linked `.pnpm` version with the declared range.

**Change a file in `patches/` only through `pnpm patch <pkg>@<version>` and `pnpm patch-commit <dir>`, and commit the `pnpm-lock.yaml` change with it.** The lockfile records a hash of every patch file, so a patch edited by hand fails CI's and the Dockerfile's `pnpm install --frozen-lockfile` with `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`. An edit made inside `node_modules/.pnpm` never reaches a commit and the next install overwrites it, so testing a patch change, mutations included, means `patch-commit`, `pnpm install`, then restoring both files.

**A Dockerfile that reads a version from a `package.json` and hands it to `npm install` breaks when that version is written `catalog:`: npm stops with `EUNSUPPORTEDPROTOCOL`.** `shared-deps-in-catalog` moves a dependency there as soon as a second package uses it. Copy `pnpm-workspace.yaml` in and read the version from it, as the `fonts` stage of `packages/ingest/web-animation.Dockerfile` does, and build that stage locally before pushing: no local check builds the images.

Check: does a Dockerfile read the `package.json` I am changing? `git grep -n "package.json" -- '*Dockerfile*'`

**Before saying `main` is broken, check CI: `gh run list --branch main --limit 5`.** Green there means the failure is local. `pnpm install` reports nothing to do while `node_modules/.pnpm` still holds an older copy of a package next to the current one, and the older `.d.ts` can lack a new export; delete the `node_modules` directories and install again.

Check: have I seen this error happen on CI?

**When vitest reports that a `vi.mock` factory references top-level variables, read the `Caused by:` line; the first message is a generic template.** The cause is often that the mocked module itself cannot load, typically because a dependency is missing locally (a `tsc: Cannot find module` at the same time points the same way). Two different errors appearing together are likely one cause.

Check: can the mocked module be imported on its own?

## turbo and environment variables

**Every environment variable a task reads must be listed in `globalPassThroughEnv` in `turbo.json`.** turbo runs tasks with a filtered environment; locally the services load `.env` themselves and hide the gap, and CI fails. When adding one, list every variable the code reads in the same change, found with a search such as `git grep -ohE 'process\.env\.[A-Z0-9_]+' | sort -u`, not only the one CI complained about.

## Vitest

**A package's `test` script is `vitest run`.** Bare `vitest` starts watch mode and turbo waits on it forever.

**`Error: [vitest-worker]: Timeout calling "onTaskUpdate"` after a few files means one file kept its fork busy too long, not that the machine is loaded.** Time the file the log printed last on your branch and on `main` (`pnpm exec vitest run <file>` in each); a file several times slower on the branch is the change's own regression, usually per-case setup that redoes expensive work such as parsing every config file before each case.

**Adding an alias to `packages/web/vite.config.mts` means adding the same alias to `packages/web/vitest.config.mts` in the same change.** The vitest config has its own `resolve.alias`; without the mirror every test importing through the alias fails with `Failed to resolve import`.

**A partial `vi.mock` must spread the real module.** The factory replaces the whole module, so any export it does not list becomes `undefined`, including exports added later.

```ts
vi.mock('@core/x', async (importOriginal) => ({ ...(await importOriginal<typeof import('@core/x')>()), fn: vi.fn() }));
```

**The unit tests of every package except `@breatic/ingest` (web and `eslint-rules` included) run each file in a fresh fork (`pool: 'forks'`, `isolate: true`), one at a time (`maxWorkers: 1`) except web, which runs half the machine's cores side by side (`maxWorkers: '50%'`): a shared fork kept every earlier file's module copies after the registry reset, so domain's and worker's suites and web's full run ran out of heap, and web's files also saw what earlier files left in the shared jsdom document. The integration config of `integration-tests` shares one process; server's runs one file per fresh fork (`packages/server/vitest.integration.config.ts`), and collab's inherits the fresh fork per file from the unit config it spreads.** vitest 4 has no `singleFork`: `isolate: false` alone shares every module between files, including copies evaluated under another file's `vi.mock`, so a single-process config lists `scripts/vitest-file-isolation.mjs` first in `setupFiles`; it resets the module registry after each file, including the modules a `vi.mock` factory replaced (`vi.resetModules()` alone leaves the factory on the module, so a later file mocking it another way got the earlier file's factory result). In a single-process config such as `packages/integration-tests/vitest.integration.config.ts` these survive from file to file:

| Shared state | Example |
|---|---|
| Module-level state of `node_modules` packages | ProseMirror names the second `new PluginKey('x')` `x$1`; Radix focus-guards keep a counter |
| Process singletons | React Query's `onlineManager` left offline |
| Stubbed globals | A `vi.stubGlobal` a file never undoes, unless the config sets `unstubGlobals: true` |

Look plugins up by key object (`key.get(state)`), never by printed name. Resets of shared state belong in the package's global setup (`vitest.setup.ts`), never in a test body that a failure can skip.

Check: does this test change something that exists once per process and does not belong to this file?

**In `vitest.setup.ts`, run the resets that must always happen before any hygiene step that can throw.** One exception in an `afterEach` skips the lines after it for every later test in the file, not only the failing test.

**A suite that leaves the process heap large slows every file that runs after it in a single-process config, and vitest's file order changes from run to run; give such a suite a vitest project of its own.** A test that fails on its timeout only on some runs, and passes alone, points here. A project with `extends: true` adds its `include` to the root's, so declare `include` in each project and none at the root, and clear `projects` in a config that spreads this one (`packages/collab/vitest.integration.config.ts`).

**Web's unit tests run unsharded locally, since each file has a fork of its own and half the cores run files side by side; CI splits them into six shards only to cut wall time.** To reproduce one CI shard, run `pnpm turbo run test --filter=@breatic/web -- --shard=N/6`. Web's and server's forks get an 8 GB heap from the root `execArgv` in their vitest config, and the root value overrides `NODE_OPTIONS`.

**vitest has no `list` reporter.** `--reporter=list` makes it look for a package named `list`, it runs no tests, and the exit looks like a finished run. Use one of vitest's own reporter names (`default`, `tree`, `verbose`, `dot`, `json`); in vitest 4 `verbose` is a flat list and `tree` is the old nested one.

**A `vi.fn()` the code under test calls with `new` needs a `function` or `class` implementation.** vitest 4 constructs through the implementation, and an arrow function fails with `is not a constructor`: write `vi.fn().mockImplementation(function () { return { verify }; })`.

## CI

**Renaming a job's `name:` in `.github/workflows/*.yml` can block every PR.** Branch protection matches required checks by job display name (`ci.yml` marks `Lint + Typecheck + Test` as the required one), and that list lives in the repository settings, not in any file. Before merging a rename, compare with:

```sh
gh api repos/<owner>/<repo>/branches/main/protection --jq '.required_status_checks.contexts[]'
```

If a renamed check is required, a maintainer must update the setting first and the PR merges after; in the other order, every later PR waits for a check that never reports.
