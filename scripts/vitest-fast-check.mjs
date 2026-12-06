// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Shared vitest setup for every package that uses fast-check, loaded from each of its vitest configs (repo-lint
 * `fast-check-setup-loaded` keeps the list complete).
 *
 * On CI a failing property stops at its first counterexample and reports it with its seed and path; shrinking a slow
 * property can take longer than the test's timeout, and the run then reports only the timeout. Locally it still
 * shrinks; replay a CI failure with the reported `seed` and `path`. In workerd (ingest's workers project) `CI` comes from
 * the test bindings in packages/ingest/vitest.config.ts.
 */

import fc from "fast-check";

fc.configureGlobal({ ...fc.readConfigureGlobal(), endOnFailure: process.env.CI === "true" });
