// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * When an Agent turn checks remote work itself (inner#2072 design 4.4, acceptance 16).
 *
 * The turn waits on its inbox for the work's message and checks the work
 * once at the final check, `lead` before the deadline, then every
 * `poll_interval` until the deadline. The lead is `final_check_lead_ms`, but
 * never more than half of the time from the call's start to the deadline: a
 * web_fetch read with a 90 s deadline under a 300 s lead would otherwise be
 * past its final check from the start and ask "is it done" every poll. A
 * read that fails ends the wait at once: the transport already sent it three
 * times.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Shared from "@breatic/shared";
import type { WorkAnswer } from "@server/agent/await-remote-work.js";

const LEAD = 300_000;
const POLL = 3_000;

vi.mock("@breatic/core", () => ({
  getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000, final_check_lead_ms: LEAD }),
  getWorkerConfig: () => ({ poll_interval: POLL }),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
// The real wake-up time, driven by the config mock above.
vi.mock("@breatic/domain", async () => await import("@domain/agent/completion-waits.js"));
// Any object stands for a message here; what a message says is onMessage's business.
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof Shared>()),
  completionMessageSchema: { safeParse: (body: unknown) => ({ success: true, data: body }) },
}));

const remote = await import("@server/agent/await-remote-work.js");
const { awaitRemoteWork } = remote;
/** The work runs on, typed as the answer the calls below expect. */
const STILL_RUNNING = remote.STILL_RUNNING as WorkAnswer<string>;

const START = Date.parse("2026-11-21T00:00:00.000Z");
/** Decides on a read that already holds the answer. */
const decide = async (answer: WorkAnswer<string>): Promise<WorkAnswer<string>> => answer;
const MESSAGE = { status: "done" };

/**
 * A wait on the fake clock: a message arrives at `arrivesAt` (if any);
 * otherwise each `next` moves the clock to its `until` and answers null.
 * @param arrivesAt - When the message arrives, epoch ms.
 * @returns The wait and the `until` of every `next` call.
 */
function clockedWait(arrivesAt?: number): { wait: { waiter: { inbox: string; key: string }; next: (until: number) => Promise<unknown>; close: () => void }; untils: number[] } {
  const untils: number[] = [];
  let delivered = false;
  return {
    untils,
    wait: {
      waiter: { inbox: "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f", key: "turn-1:read-1" },
      next: async (until: number): Promise<unknown> => {
        untils.push(until);
        if (untils.length > 500) throw new Error("the turn kept waiting past the guard");
        if (!delivered && arrivesAt !== undefined && arrivesAt <= until) {
          delivered = true;
          vi.setSystemTime(Math.max(Date.now(), arrivesAt));
          return MESSAGE;
        }
        vi.setSystemTime(Math.max(Date.now(), until));
        return null;
      },
      close: vi.fn(),
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("awaitRemoteWork with a deadline shorter than final_check_lead_ms", () => {
  const DEADLINE = START + 90_000;
  /** Half of the 90 s from the call's start: 45 s before the deadline. */
  const FINAL_CHECK = START + 45_000;

  it("checks nothing during the first half while no message arrives, then rechecks every poll until the deadline", async () => {
    const { wait } = clockedWait();
    const checkTimes: number[] = [];
    const check = vi.fn(async () => {
      checkTimes.push(Date.now());
      return STILL_RUNNING;
    });

    await expect(awaitRemoteWork<string, WorkAnswer<string>>({ wait, deadlineAt: DEADLINE, onMessage: async () => STILL_RUNNING, read: check, decide, onStop: async () => {} }))
      .rejects.toThrow("did not finish by its deadline");

    expect(checkTimes.filter((at) => at < FINAL_CHECK)).toEqual([]);
    expect(checkTimes[0]).toBe(FINAL_CHECK);
    expect(checkTimes.slice(1).map((at, i) => at - checkTimes[i]!)).toEqual(Array(checkTimes.length - 1).fill(POLL));
    expect(checkTimes.at(-1)).toBe(DEADLINE);
  });

  it("answers a message that arrives before the final check without any check", async () => {
    const { wait } = clockedWait(START + 20_000);
    const check = vi.fn(async () => STILL_RUNNING);

    const answer = await awaitRemoteWork<string, WorkAnswer<string>>({
      wait,
      deadlineAt: DEADLINE,
      onMessage: async () => "page text",
      read: check,
      decide,
      onStop: async () => {},
    });

    expect(answer).toBe("page text");
    expect(check).not.toHaveBeenCalled();
  });
});

describe("awaitRemoteWork with a deadline longer than twice final_check_lead_ms", () => {
  it("waits for the message until final_check_lead_ms before the deadline", async () => {
    const deadline = START + 7_200_000;
    const { wait, untils } = clockedWait();
    const check = vi.fn(async () => "result");

    await expect(awaitRemoteWork<string, WorkAnswer<string>>({ wait, deadlineAt: deadline, onMessage: async () => STILL_RUNNING, read: check, decide, onStop: async () => {} }))
      .resolves.toBe("result");

    expect(untils[0]).toBe(deadline - LEAD);
    expect(check).toHaveBeenCalledOnce();
  });
});

describe("awaitRemoteWork when a read fails", () => {
  it("ends the wait with the read's error, reading once", async () => {
    const { wait } = clockedWait();
    const failed = new Error("ingest unreachable");
    const check = vi.fn(async (): Promise<WorkAnswer<string>> => {
      throw failed;
    });

    await expect(awaitRemoteWork<string, WorkAnswer<string>>({ wait, deadlineAt: START + 7_200_000, onMessage: async () => STILL_RUNNING, read: check, decide, onStop: async () => {} }))
      .rejects.toBe(failed);

    expect(check).toHaveBeenCalledOnce();
    expect(wait.close).toHaveBeenCalled();
  });
});
