# Contributing to Breatic

Thanks for your interest in contributing to Breatic! This document covers
the policies and workflows you need to know before opening a pull request.

## Code of Conduct

Be kind. Be technical. Assume good intent. Disagree with ideas, not people.

## Getting Started

1. Fork the repository and clone your fork.
2. Create a feature branch from `main`: `git checkout -b feat/your-feature`.
3. Install dependencies: `pnpm install`.
4. Copy environment template: `cp .env.dev .env` and fill in the values you need.
5. Run `pnpm typecheck` and `pnpm test` before committing.
6. Open a pull request targeting `main`.

For a complete first-run walkthrough, follow the [development setup guide](./self-host/DEVELOPMENT.md).
See [Architecture](./docs/ARCHITECTURE.md) for the architecture overview.

---

## Choosing a first contribution

Start with the [good first issues](https://github.com/orime-org/breatic/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22)
or [help wanted issues](https://github.com/orime-org/breatic/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22help%20wanted%22).
If there is no suitable open task, propose a bounded change before starting a large PR.

Useful first contributions include:

- Correcting a reproducible error or broken link in the existing documentation.
- Providing a minimal reproduction for a bug, with expected behavior, actual behavior,
  browser and version information. Do not include credentials or private project data.
- Adding a regression test for an agreed issue, following the testing rules in
  [testing rules](./AGENTS.md#testing) and the relevant package.
- Reviewing an existing translation in `locales/` and explaining a concrete correction.
  Discuss a new language or a change to translation keys before implementing it.

Use the [bug report form](https://github.com/orime-org/breatic/issues/new?template=bug_report.yml)
for reproducible defects and the [feature request form](https://github.com/orime-org/breatic/issues/new?template=feature_request.yml)
for feature proposals. For an actionable documentation or contributor-workflow concern,
use the [general issue form](https://github.com/orime-org/breatic/issues/new?template=general_issue.yml).
Search existing issues first and state an observable completion criterion.

Before a code change, read the [repository rules](./AGENTS.md#rule-files)
and the affected [package rules](./AGENTS.md#index).
Keep the first PR focused on one agreed outcome, link its issue, and include
the checks and tests appropriate to that change. New model integrations,
cross-package changes and changes to stored data require scope discussion first.

---

## Commit author / trailer policy

### Using tools to write code is fine

Using AI / autocomplete / refactor tooling while you write, review, or
refactor a change is allowed. Once you review, adapt, and take
responsibility for the change, the output is *your* contribution. You
are encouraged to describe such assistance in PR descriptions or commit
bodies if it helps reviewers understand the change.

### What is restricted

The authorship *identity* of the commit must be a human. Automated
tooling cannot grant copyright, so listing it in any of the fields
below creates licensing ambiguity — the project's licensing (the Breatic
Source-Available License 2.0 and the CLA) depends on identifiable human
authors being able to grant rights.

Don't put automated tooling in:

- `Author:` — the primary author of a commit
- `Committer:` — who committed the change
- `Co-Authored-By:` — trailer line in the commit message
- `Signed-off-by:` — trailer line in the commit message

A common reverse example to avoid (do **not** let trailers like this
end up in your commit message):

```text
Co-Authored-By: <tool name> <noreply@example.com>
Signed-off-by: <tool name> <...>
```

### Enforcement

Two layers reject violations:

- `.husky/commit-msg` blocks offending trailers locally (activated by
  `pnpm install` via the `prepare` script).
- `.github/workflows/no-ai-attribution.yml` runs on every PR targeting
  `main` and scans commit trailers and the Git author name/email of
  every commit in the range. Failing this check blocks the merge.

If CI rejects your PR, rewrite the offending commits:

```bash
# Trailer issue
git rebase -i <base-sha>   # mark commit as 'reword', remove the trailer
# Author issue
git rebase -i <base-sha>   # mark commit as 'edit'
git commit --amend --author="Your Name <you@example.com>"
git rebase --continue
git push --force-with-lease
```

---

## Commit Message Conventions

Follow [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<optional scope>): <short description>

<optional body>
```

Types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`, `ci`.

Examples:

```
feat(canvas): add node history API
fix(worker): handle null result from WaveSpeed
docs: update the architecture doc
chore(ci): bump pnpm to 9.15.0
```

Keep the subject line under 72 characters. Use the body to explain
*why*, not *what* (the diff already shows what).

---

## Soft Delete Policy (MANDATORY)

**All database delete operations must be soft deletes.** Breatic is a
creator platform — user content is a primary asset. Hard-deleting
creates permanent data loss that cannot be recovered even by support.

### Rules

- Every table that can be user-deleted has a `deleted_at: timestamp` column.
- `list` / `get` queries filter `deleted_at IS NULL` by default.
- Repo layer exposes `softDelete(id)` instead of raw `db.delete()`.
- Soft delete **does not** clean up the associated objects in R2. They are
  retained indefinitely.
- Exceptions (GDPR account deletion, regulatory cleanup) are handled by
  a separate administrative flow, not the regular code path.

If a feature needs to "delete" something, use soft delete. If you
genuinely need hard delete, open an issue for discussion first.

---

## Code Style

- **TypeScript strict**. No `any` — use `unknown` and narrow it.
- **TSDoc** for **every named function unit** — declarations, class
  methods, classes, and function/arrow expressions assigned to a
  variable. Exported and private are treated alike
  (`jsdoc/require-jsdoc` runs with `publicOnly: false`); inline
  anonymous callbacks and tests are exempt. A block carries a summary,
  `@param name - desc`, `@returns desc`, and `@throws {ErrorType}`
  where the function throws. Types belong in the signature, never in
  the comment.
- **Small files > large files**. 200–400 lines typical, 800 max.
- **Immutability by default**. Prefer new objects over mutation.
- **Error handling at every layer**. No bare `catch` — either handle
  specifically or re-throw.
- **Import paths**: every package has a globally unique alias —
  `@web` / `@shared` / `@core` / `@domain` / `@server` / `@worker` /
  `@collab`. Use the alias for every import outside tests, including
  same-directory ones. Relative paths are a CI error
  (`breatic/no-relative-import`, autofixable with `pnpm lint:fix`).

See [AGENTS.md](./AGENTS.md#rule-files) for the full project specification.

---

## Pull Request Process

1. Ensure `pnpm typecheck && pnpm lint && pnpm test` pass locally.
2. Open a PR targeting `main` with a clear description of the change.
3. Link any related issues.
4. Respond to review feedback within a reasonable time.
5. Once approved and CI is green, a maintainer will merge it.

CI runs on every PR. The required checks:

- `dev-proxy-guard` — the vite dev proxy points where it should
- `auth-bypass-residue` — no trace of the removed dev auth bypass
- `lint-typecheck-test` — passes when lint, the build and repo checks, typecheck and the unit tests all pass; those run as parallel jobs, web's unit tests in six shards, the other packages' in three and the media container's tests in five
- `integration-tests` — passes when every package declaring `test:integration` passes: `@breatic/server` (in three shards), `@breatic/collab`, `@breatic/domain` and `@breatic/integration-tests` against real PG and Redis, `@breatic/shared` and `@breatic/provider` (with its per-file coverage check) against real sockets on loopback
- `check-authorship` — no AI author/co-author (see above)

All five must pass before merging. CI also builds and checks the Docker images on every PR; that check is not required, and images are published only from a `v*` tag.

---

## Reporting Issues

Use [GitHub Issues](https://github.com/orime-org/breatic/issues) with
a clear title, reproduction steps, and environment info. For security
issues, email the maintainers privately instead of opening a public issue.

---

## License and CLA

Breatic is licensed under the Breatic Source-Available License 2.0 (see
[LICENSE](./LICENSE)). Before your first pull request can be merged, accept
the [Breatic Contributor License Agreement version 2.0](./CLA.md): a bot
comments on the pull request with a link to the fixed text, and you accept by
posting the exact sentence it shows. That acceptance covers your
contributions in that pull request and those you submit afterwards. You keep
the copyright in your contributions; Orime, Inc. may use, sublicense and
commercially license them and does not commit to offering them under an
OSI-approved license.

If your employer has rights in your contributions, the corporate agreement in
CLA.md is handled privately through contact@breatic.ai; do not post company
documents in a pull request. A green `CLA signed` check means each person on
the pull request has an acceptance record, is an Orime, Inc. account on a pull
request an Orime, Inc. account opened, or was cleared by a maintainer for the
current head commit. Corporate rights and
stop-coverage notices are reviewed by a maintainer before merging. Works you
create with Breatic are not contributions.

For maintainers: the records live on the `cla-signatures` branch under
`signatures/v2/`. Accounts that need a review go into
`review-required.json` as
`{"accounts": [{"id": 1001, "login": "alice", "reason": "corporate", "recordedAt": "2026-12-01T00:00:00Z"}]}`.
A stop-coverage notice uses `"reason": "notice"`; an optional
`"coverageRestartAt"` instant on it lets pull requests opened after that
instant pass on an acceptance made after it. A review clears one person for one head commit and goes
into `reviews.json` as
`{"reviews": [{"pullRequest": 7, "headSha": "<full 40-character sha>", "identity": {"id": 1001}, "reason": "...", "reviewer": "...", "reviewedAt": "..."}]}`,
using `{"email": "..."}` as the identity for an author with no account. The
failing check prints the entry for each person still waiting; fill in
`reason`, `reviewer` and `reviewedAt`, save it, then comment `recheck` on the
pull request.
