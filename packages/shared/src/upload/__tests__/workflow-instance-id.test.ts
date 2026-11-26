// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Workflows instance ids (#1532 design 4.6, 4.8).
 *
 * An instance id is derived from its key and never stored: `ai_` from the task
 * id, `up_`/`ft_`/`pk_` from the storage key, each followed by the first 40
 * hex characters of the key's SHA-256. The worker service, the server and the
 * ingest Worker all compute it, so it is one browser-safe (Web Crypto)
 * function here.
 */
import { createHash } from "node:crypto";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  WORKFLOW_INSTANCE_PREFIXES,
  workflowInstanceId,
} from "@shared/upload/workflow-instance-id.js";

/** Workflows' own instance-id rule: at most 100 characters of this alphabet. */
const WORKFLOWS_ID = /^[a-zA-Z0-9_][a-zA-Z0-9-_]{0,99}$/;

describe("workflowInstanceId", () => {
  it("lists the four instance prefixes", () => {
    expect([...WORKFLOW_INSTANCE_PREFIXES].sort()).toEqual(["ai", "ft", "pk", "up"]);
  });

  it("derives ai_ from the task id with the first 40 hex chars of its SHA-256", async () => {
    // SHA-256("abc") = ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
    await expect(workflowInstanceId("ai", "abc")).resolves.toBe(
      "ai_ba7816bf8f01cfea414140de5dae2223b00361a3",
    );
  });

  it("hashes the key's UTF-8 bytes for every prefix", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...WORKFLOW_INSTANCE_PREFIXES),
        fc.string({ unit: "grapheme", minLength: 1, maxLength: 200 }),
        async (prefix, key) => {
          const expected = `${prefix}_${createHash("sha256").update(key, "utf8").digest("hex").slice(0, 40)}`;
          expect(await workflowInstanceId(prefix, key)).toBe(expected);
        },
      ),
    );
  });

  it("always yields an id Workflows accepts", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...WORKFLOW_INSTANCE_PREFIXES),
        fc.string({ maxLength: 500 }),
        async (prefix, key) => {
          const id = await workflowInstanceId(prefix, key);
          expect(id).toMatch(WORKFLOWS_ID);
          expect(id).toMatch(/^(ai|up|ft|pk)_[0-9a-f]{40}$/);
        },
      ),
    );
  });

  it("gives up_, ft_ and pk_ of the same storage key distinct ids", async () => {
    const key = "1756555200000_0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e0f.mp3";
    const ids = await Promise.all(["up", "ft", "pk"].map((p) => workflowInstanceId(p as "up", key)));
    expect(new Set(ids).size).toBe(3);
  });

  it("is exported from the package entry", async () => {
    const entry: Record<string, unknown> = await import("@shared/index.js");
    expect(entry.workflowInstanceId).toBeTypeOf("function");
    expect(entry.WORKFLOW_INSTANCE_PREFIXES).toBeDefined();
  });
});
