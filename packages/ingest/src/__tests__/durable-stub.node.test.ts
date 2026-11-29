// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Every Durable Object stub has exactly one retry layer of at most three sends
 * (root AGENTS.md#graceful-shutdown). The runtime resends a failed call up to
 * five times by default. A stub whose caller already has its retry layer (a
 * Workflow step's `STEP_RETRIES`, a source's announcement retries, or the
 * worker service that called the route) turns the platform's off; a stub built
 * in a container's outbound handler, whose caller is the container process
 * sending once, keeps two platform resends as its one layer.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { callbackStubNamed, callbackStubWithId, stubNamed, stubWithId } from "@ingest/durable-stub.js";

const SRC = join(__dirname, "..");
const HELPER = "durable-stub.ts";
/** The files whose outbound handlers answer a container, the only callers of the callback stubs. */
const OUTBOUND_HANDLERS = ["jobs/long-media-routes.ts", "jobs/mini-tool-container.ts", "jobs/web-animation-container.ts", "jobs/web-animation-render-container.ts"];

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

  it("is built from a name with two platform resends for a container's callback", () => {
    const { namespace, calls } = recordingNamespace();
    callbackStubNamed(namespace, "job-1");
    expect(calls).toEqual([[{ name: "job-1" }, { retry: { maxRetries: 2 } }]]);
  });

  it("is built from an id string with two platform resends for a container's callback", () => {
    const { namespace, calls } = recordingNamespace();
    callbackStubWithId(namespace, "abc123");
    expect(calls).toEqual([[{ id: "abc123" }, { retry: { maxRetries: 2 } }]]);
  });

  // The container process sends each request once, so its handler's stub is the call's one retry layer.
  it("is built for a container's callback in every outbound handler file, and only there", () => {
    const callers = sources(SRC)
      .filter((file) => file !== HELPER && /\bcallbackStub(?:Named|WithId)\(/.test(withoutComments(readFileSync(join(SRC, file), "utf8"))))
      .sort();
    expect(callers).toEqual(OUTBOUND_HANDLERS);
    for (const file of OUTBOUND_HANDLERS.filter((f) => f !== "jobs/long-media-routes.ts")) {
      expect(withoutComments(readFileSync(join(SRC, file), "utf8"))).not.toMatch(/\bstub(?:Named|WithId)\(/);
    }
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
