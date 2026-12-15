// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A write that settles after a newer change (inner#2072 design 4.5, state table F2).
 *
 * A retry of sequence N is still waiting on the outbox when the source
 * changes again: `announceChange` stores sequence N+1 with the new body and
 * writes it. When the retry's write then settles, written or failed, the
 * stored announcement must be read again and the event applied to what is
 * there now. Writing back the record read before the outbox call would put
 * the old body and the old sequence over the newer change.
 *
 * Storage and the COMPLETIONS namespace are stand-ins; the outbox `append`
 * of the first write is held open so the test decides when it settles.
 */

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import type { CompletionsEnv } from "@ingest/completions/routes.js";
import type { AnnounceStorage } from "@ingest/completions/source-announcer.js";
import { announceChange, retryAnnouncement } from "@ingest/completions/source-announcer.js";
import { cloudflareOutbox } from "@ingest/platform/cloudflare/outbox.js";

const ABOUT = { source: "do-1", scope: "" };
const WAITER = { queue: "aigc", jobId: "task-1" };
const OLD_BODY = { kind: "mini_tool", objectId: "task:1", status: "progress", waiter: WAITER };
const NEW_BODY = { kind: "mini_tool", objectId: "task:1", status: "done", waiter: WAITER };
const N = 3;

/** What one stored announcement looks like. */
interface Stored {
  state: { phase: string; seq: number; failures?: number };
  body: Record<string, unknown> | null;
}

/**
 * Storage that copies on put and get, as Durable Object storage does, and
 * records every sequence it was given.
 * @param initial - The announcement stored before the test.
 * @returns The storage and the sequences of every put.
 */
function storageWith(initial: Stored): { storage: AnnounceStorage; read: () => Stored; seqs: number[] } {
  const map = new Map<string, unknown>([["announce", structuredClone(initial)]]);
  const seqs: number[] = [];
  return {
    seqs,
    read: () => structuredClone(map.get("announce")) as Stored,
    storage: {
      get: async <T,>(key: string): Promise<T | undefined> => structuredClone(map.get(key)) as T | undefined,
      put: async (key: string, value: unknown): Promise<void> => {
        seqs.push((value as Stored).state.seq);
        map.set(key, structuredClone(value));
      },
    },
  };
}

/**
 * A COMPLETIONS namespace whose first `append` waits until the test settles it.
 * @returns The bindings, the append spy and how to settle the first append.
 */
function heldOutbox(): {
  env: Pick<CompletionsEnv, "COMPLETIONS">;
  append: ReturnType<typeof vi.fn>;
  release: () => void;
  fail: (err: Error) => void;
} {
  let release: () => void = () => undefined;
  let fail: (err: Error) => void = () => undefined;
  const held = new Promise<void>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  const append = vi.fn(async (): Promise<void> => undefined).mockImplementationOnce(() => held);
  const namespace = {
    idFromName: (name: string) => name,
    get: () => ({ append }),
  };
  return {
    env: { COMPLETIONS: namespace as unknown as CompletionsEnv["COMPLETIONS"] },
    append,
    release: () => release(),
    fail: (err) => fail(err),
  };
}

/**
 * Whether a list of numbers never goes down.
 * @param seqs - The numbers.
 * @returns True when each is at least the one before.
 */
function neverBackwards(seqs: readonly number[]): boolean {
  return seqs.every((seq, i) => i === 0 || seq >= seqs[i - 1]!);
}

let consoleError: MockInstance<typeof console.error>;

beforeEach(() => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  consoleError.mockRestore();
});

describe("a retried write that settles after a newer change", () => {
  it("keeps the newer change announced when the held retry's write then succeeds", async () => {
    const { storage, read, seqs } = storageWith({ state: { phase: "due", seq: N }, body: OLD_BODY });
    const outbox = heldOutbox();

    const retry = retryAnnouncement(storage, cloudflareOutbox(outbox.env), ABOUT);
    await vi.waitFor(() => expect(outbox.append).toHaveBeenCalledTimes(1));
    await expect(announceChange(storage, cloudflareOutbox(outbox.env), ABOUT, { body: NEW_BODY })).resolves.toBe(true);
    expect(read()).toEqual({ state: { phase: "announced", seq: N + 1 }, body: NEW_BODY });

    outbox.release();
    await expect(retry).resolves.toBe(true);

    expect(read()).toEqual({ state: { phase: "announced", seq: N + 1 }, body: NEW_BODY });
    expect(neverBackwards(seqs)).toBe(true);
  });

  it("keeps the newer change announced when the held retry's write then fails", async () => {
    const { storage, read, seqs } = storageWith({ state: { phase: "due", seq: N }, body: OLD_BODY });
    const outbox = heldOutbox();

    const retry = retryAnnouncement(storage, cloudflareOutbox(outbox.env), ABOUT);
    await vi.waitFor(() => expect(outbox.append).toHaveBeenCalledTimes(1));
    await expect(announceChange(storage, cloudflareOutbox(outbox.env), ABOUT, { body: NEW_BODY })).resolves.toBe(true);

    outbox.fail(new Error("outbox unreachable"));
    await expect(retry).resolves.toBe(true);

    expect(read()).toEqual({ state: { phase: "announced", seq: N + 1 }, body: NEW_BODY });
    expect(neverBackwards(seqs)).toBe(true);
  });
});

describe("a message whose write keeps failing", () => {
  /**
   * A COMPLETIONS namespace whose every `append` fails.
   * @returns The bindings and the append spy.
   */
  function downOutbox(): { env: Pick<CompletionsEnv, "COMPLETIONS">; append: ReturnType<typeof vi.fn> } {
    const append = vi.fn(async (): Promise<void> => {
      throw new Error("outbox unreachable");
    });
    const namespace = { idFromName: (name: string) => name, get: () => ({ append }) };
    return { env: { COMPLETIONS: namespace as unknown as CompletionsEnv["COMPLETIONS"] }, append };
  }

  /**
   * The labels `noteFailure` logged.
   * @returns Each label, in order.
   */
  function loggedLabels(): unknown[] {
    return consoleError.mock.calls.map((call) => call[0]);
  }

  it("is written three times in all, then given up once and never rescheduled", async () => {
    const { storage, read } = storageWith({ state: { phase: "announced", seq: N }, body: OLD_BODY });
    const outbox = downOutbox();

    await expect(announceChange(storage, cloudflareOutbox(outbox.env), ABOUT, { body: NEW_BODY })).resolves.toBe(false);
    await expect(retryAnnouncement(storage, cloudflareOutbox(outbox.env), ABOUT)).resolves.toBe(false);
    await expect(retryAnnouncement(storage, cloudflareOutbox(outbox.env), ABOUT)).resolves.toBe(true);
    await expect(retryAnnouncement(storage, cloudflareOutbox(outbox.env), ABOUT)).resolves.toBe(true);

    expect(outbox.append).toHaveBeenCalledTimes(3);
    expect(loggedLabels().filter((label) => label === "ingest_completion_write_abandoned")).toHaveLength(1);
    // The body stays stored for nothing but the record; the source's own report is what the task reads.
    expect(read()).toMatchObject({ state: { phase: "abandoned", seq: N + 1 }, body: NEW_BODY });
  });

  it("starts a new count for the next change", async () => {
    const { storage } = storageWith({ state: { phase: "abandoned", seq: N, failures: 3 }, body: OLD_BODY });
    const outbox = downOutbox();

    await expect(announceChange(storage, cloudflareOutbox(outbox.env), ABOUT, { body: NEW_BODY })).resolves.toBe(false);
    await expect(retryAnnouncement(storage, cloudflareOutbox(outbox.env), ABOUT)).resolves.toBe(false);

    expect(outbox.append).toHaveBeenCalledTimes(2);
  });
});
