// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Shared vitest setup for every package that uses fast-check, loaded from each of its vitest configs (repo-lint
 * `fast-check-setup-loaded` keeps the list complete).
 *
 * On CI a failing property stops at its first counterexample and reports it with its seed and path; shrinking a slow
 * property can take longer than the test's timeout, and the run then reports only the timeout. Locally it still
 * shrinks; replay a CI failure with the reported `seed` and `path`. Where `process` does not exist (the ingest Worker
 * runtime) it behaves as on CI.
 */

import fc from "fast-check";

const onCi = typeof process === "undefined" || process.env.CI === "true";
fc.configureGlobal({ ...fc.readConfigureGlobal(), endOnFailure: onCi });
