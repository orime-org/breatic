// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The words a failed run stores are its error's words with no secret in them
 * (inner#2244): a registered key, a bearer token, or the parameters of a
 * database query the run failed on.
 */

import { afterEach, describe, expect, it } from "vitest";
import { UpstreamTaskFailed } from "@breatic/provider";
import { clearRegisteredSecrets, registerSecret } from "@breatic/shared";
import { MediaRunFailed } from "@worker/handlers/media-run.js";
import { storedFailure } from "@worker/handlers/stored-failure.js";

const KEY = "sk-or-v1-0123456789abcdef0123456789abcdef";
const TOKEN = "f3b1c0de9a8b7c6d5e4f3a2b1c0d9e8f";

/**
 * An error shaped like drizzle-orm 0.45.2 `DrizzleQueryError`.
 * @param params - Query parameters.
 * @returns The error.
 */
function drizzleQueryError(params: unknown[]): Error {
  const query = 'update "node_tasks" set "error_message" = $1 where "id" = $2';
  return Object.assign(new Error(`Failed query: ${query}\nparams: ${String(params)}`), { query, params });
}

afterEach(() => {
  clearRegisteredSecrets();
});

describe("storedFailure redaction", () => {
  it("drops the parameters of a query the run failed on", () => {
    const out = storedFailure("image", drizzleQueryError([TOKEN, "row-1"]));
    expect(out).not.toContain(TOKEN);
    expect(out).toContain("Failed query:");
  });

  it("drops a registered key and a bearer token from a provider's reason", () => {
    registerSecret(KEY);
    const reason = new UpstreamTaskFailed("reseller", `401 Unauthorized for ${KEY} (Authorization: Bearer ${TOKEN})`);
    const out = storedFailure("image", new MediaRunFailed(reason, [], "Seedream 4"));
    expect(out).not.toContain(KEY);
    expect(out).not.toContain(TOKEN);
    expect(out).toContain("401 Unauthorized");
  });

  it("drops a registered key from any other thrown error", () => {
    registerSecret(KEY);
    expect(storedFailure("video", new Error(`boom ${KEY}`))).toBe("boom [Redacted]");
    expect(storedFailure("video", `boom ${KEY}`)).toBe("boom [Redacted]");
  });
});
