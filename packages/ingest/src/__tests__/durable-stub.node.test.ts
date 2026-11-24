// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Every Durable Object stub is built with the platform's own retries off
 * (root AGENTS.md#graceful-shutdown): the runtime resends a failed call up to
 * five times by default, and our callers already have their retry layer
 * (a Workflow step's `STEP_RETRIES`, a source's announcement retries, or the
 * worker service that called the route).
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { stubNamed, stubWithId } from "@ingest/durable-stub.js";

const SRC = join(__dirname, "..");
const HELPER = "durable-stub.ts";

/**
 * A namespace that records how each stub was asked for.
 * @returns The namespace and the recorded `get` calls.
 */
function recordingNamespace(): { namespace: DurableObjectNamespace; calls: unknown[][] } {
  const calls: unknown[][] = [];
  const namespace = {
    idFromName: (name: string) => ({ name }),
    idFromString: (id: string) => ({ id }),
    get: (...args: unknown[]) => {
      calls.push(args);
      return {};
    },
  };
  return { namespace: namespace as unknown as DurableObjectNamespace, calls };
}

/**
 * Every non-test TypeScript source under `src/`.
 * @param dir - Where to start.
 * @returns Paths relative to `src/`.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return entry === "__tests__" ? [] : sources(path);
    return entry.endsWith(".ts") ? [relative(SRC, path)] : [];
  });
}

/**
 * The source with its comments removed, so a doc comment naming a call is not
 * read as one.
 * @param text - The source.
 * @returns It without comments.
 */
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("a Durable Object stub", () => {
  it("is built from a name with the platform's retries off", () => {
    const { namespace, calls } = recordingNamespace();
    stubNamed(namespace, "job-1");
    expect(calls).toEqual([[{ name: "job-1" }, { retry: { maxRetries: 0 } }]]);
  });

  it("is built from an id string with the platform's retries off", () => {
    const { namespace, calls } = recordingNamespace();
    stubWithId(namespace, "abc123");
    expect(calls).toEqual([[{ id: "abc123" }, { retry: { maxRetries: 0 } }]]);
  });

  it("is never built anywhere but the helper", () => {
    const offenders: string[] = [];
    for (const file of sources(SRC)) {
      if (file === HELPER) continue;
      const text = withoutComments(readFileSync(join(SRC, file), "utf8"));
      if (/\.getByName\(|\.newUniqueId\(/.test(text)) offenders.push(`${file}: getByName/newUniqueId`);
      // An id is only ever compared; turning one into a stub is the helper's.
      for (const match of text.matchAll(/(\.equals\(\s*)?[\w.[\]]*\.idFrom(?:Name|String)\(/g)) {
        if (match[1] === undefined) offenders.push(`${file}: ${match[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
