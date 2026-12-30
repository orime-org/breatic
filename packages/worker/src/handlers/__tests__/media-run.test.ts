// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One pickup of a media run through provider's tickets (inner#1743, design §12.2): every paid request goes out with a
 * ticket naming it stored first and the sending mark set; a pickup goes on from whatever the task holds — a ticket
 * running upstream is asked about, one whose send was cut is recovered, an older task is turned into a ticket, a new
 * one is planned; clones each answer made or retired are written back; a run still going goes back to the queue.
 */

import { describe, expect, it, vi } from "vitest";

// The real grading alone: the rest of domain loads what the mocks below leave out.
vi.mock("@breatic/domain", () => import("@domain/provider/grade-failure.js"));

vi.mock("@breatic/core", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { DeadlinePassed, encodeTaskFailure, readTaskFailure, setLocale, setLocaleMessages } from "@breatic/shared";
import { DeadlinePassed as ProviderDeadlinePassed, NoUpstreamAvailable, UpstreamRequestRejected, UpstreamTaskFailed, type Cost } from "@breatic/provider";
import type { MediaAnswer, MediaRunner, MediaTicket } from "@breatic/provider/media";
import { logger } from "@breatic/core";

import { MediaRunFailed, runMedia, type MediaRun, type MediaRunDeps } from "@worker/handlers/media-run.js";
import { StillRunning } from "@worker/handlers/still-running.js";

/** What the task row holds, as the fake store keeps it. */
interface Held {
  ticket: MediaTicket | null;
  sendingAt: Date | null;
  /** Every write, in order, for the cases that read the order. */
  log: string[];
}

const NONE = { clones: [], retiredClones: [], warnings: [] };
const LATER = Date.now() + 3_600_000;

/**
 * A ticket at one phase, its next step a generation.
 * @param version - Its version.
 * @param phase - Its phase.
 * @returns The ticket.
 */
function ticket(version: number, phase: "send" | "running"): MediaTicket {
  return { version, phase, steps: [{ kind: "generate", status: phase === "send" ? "pending" : "submitted" }] };
}

/**
 * Answers of each kind.
 */
const send = (t: MediaTicket): MediaAnswer => ({ state: "send", ticket: t, step: { kind: "generate" }, ...NONE });
const running = (t: MediaTicket, askAgainAt = LATER): MediaAnswer => ({ state: "running", ticket: t, askAgainAt, ...NONE });
const COST: Cost = { state: "known", usd: 0.25, source: "billing" };
/** What the run hands provider once opened. */
const INPUT = { prompt: "hello", params: { audio: "https://cdn/a.mp3", speed: 1 } };
const done = (urls: string[], extra: { notice?: "rig_failed"; passedOverCosts?: Cost[] } = {}): MediaAnswer => ({
  state: "done", outputs: urls.map((url) => ({ kind: "url" as const, url })), costs: [COST], servedBy: "reseller", passedOverCosts: [], ...extra, ...NONE,
});

/**
 * A run and its dependencies over a fake runner and store.
 * @param held - What the task row holds before the pickup.
 * @param runner - The runner's answers.
 * @param legacy - What a task from before the provider layer left behind.
 * @returns The run, its dependencies and the store.
 */
function setup(held: Partial<Held> = {}, runner: Partial<MediaRunner> = {}, legacy = {}): { run: MediaRun; deps: MediaRunDeps; store: Held; recorded: unknown[][]; retired: unknown[][] } {
  const store: Held = { ticket: null, sendingAt: null, log: [], ...held };
  const recorded: unknown[][] = [];
  const retired: unknown[][] = [];
  const deps: MediaRunDeps = {
    runner: {
      plan: vi.fn(),
      send: vi.fn(),
      poll: vi.fn(),
      recover: vi.fn(),
      ticketFromLegacy: vi.fn(),
      abandon: vi.fn(() => ({ costs: [] })),
      ...runner,
    },
    tickets: {
      getProviderTicket: async () => ({ ticket: store.ticket as never, sendingAt: store.sendingAt }),
      storeTicket: async (_id, t) => {
        if (store.ticket !== null && store.ticket.version >= t.version) return false;
        store.ticket = t;
        store.sendingAt = null;
        store.log.push(`store ${t.version}`);
        return true;
      },
      markSending: async () => {
        store.sendingAt = new Date();
        store.log.push("mark");
      },
    },
    clones: {
      liveClonesFor: async () => [{ upstream: "wavespeed", kind: "voice", sourceKey: "sha-a", upstreamId: "v-1" }],
      recordClone: async (...args) => {
        recorded.push(args);
        return true;
      },
      retireClone: async (...args) => {
        retired.push(args);
      },
    },
    sourceOf: async (url) => (url === "https://cdn/a.mp3" ? { sha256: "sha-a", durationSeconds: 12.5, width: null, height: null } : null),
    legacy: async () => legacy,
    pollIntervalMs: 1_000,
  };
  const run: MediaRun = {
    taskId: "task-1",
    studioId: "studio-1",
    cloneOwner: "deployment",
    model: "voice-model",
    displayName: "Voice Model",
    input: vi.fn(async () => INPUT),
    route: { mode: "default" },
    deadlineAt: LATER,
    outputCount: 1,
  };
  return { run, deps, store, recorded, retired };
}

describe("a new task", () => {
  it("plans the run with its source keys and the live clones of its sources, then stores the ticket and marks the send before sending", async () => {
    const planned = ticket(1, "send");
    const sent = ticket(2, "running");
    const { run, deps, store } = setup({}, {
      plan: vi.fn(async () => send(planned)),
      send: vi.fn(async (t) => {
        expect(store.log).toEqual(["store 1", "mark"]);
        expect(t).toEqual(planned);
        return running(sent);
      }),
    });

    await expect(runMedia(run, deps)).rejects.toBeInstanceOf(StillRunning);

    expect(run.input).toHaveBeenCalledWith({});
    expect(deps.runner.plan).toHaveBeenCalledWith("voice-model", INPUT, run.route, {
      idempotencyKey: "task-1",
      sourceKeys: { "https://cdn/a.mp3": "sha-a" },
      clones: [{ upstream: "wavespeed", kind: "voice", sourceKey: "sha-a", upstreamId: "v-1" }],
      durations: { audio: [12.5] },
      pixels: {},
    });
    expect(store.log).toEqual(["store 1", "mark", "store 2"]);
    expect(store.ticket).toEqual(sent);
  });

  it("plans with each source's length, a list's only when every entry's is known", async () => {
    const lengths: Record<string, number | null> = { "https://cdn/a.mp4": 4, "https://cdn/b.mp4": 6, "https://cdn/c.mp4": null };
    const { run, deps } = setup({}, { plan: vi.fn(async () => send(ticket(1, "send"))), send: vi.fn(async () => running(ticket(2, "running"))) });
    deps.sourceOf = async (url) => (url in lengths ? { sha256: `sha-${url.slice(-5, -4)}`, durationSeconds: lengths[url]!, width: null, height: null } : null);
    const input = {
      prompt: "",
      params: {
        video: "https://cdn/a.mp4",
        clips: ["https://cdn/a.mp4", "https://cdn/b.mp4"],
        mixed: ["https://cdn/a.mp4", "https://cdn/c.mp4"],
        unknown: "https://cdn/c.mp4",
        theirs: "https://elsewhere/x.mp4",
        speed: 1,
      },
    };

    await expect(runMedia({ ...run, input: vi.fn(async () => input) }, deps)).rejects.toBeInstanceOf(StillRunning);

    expect(vi.mocked(deps.runner.plan).mock.calls[0]![3].durations).toEqual({ video: [4], clips: [4, 6] });
  });

  // inner#2504: an upstream that bills by the pixels it makes is ordered by the source's frame.
  it("plans with the pixels of each source's frame, a list's only when every entry's size is known", async () => {
    const sizes: Record<string, [number, number] | null> = { "https://cdn/a.mp4": [1280, 720], "https://cdn/b.mp4": [640, 360], "https://cdn/c.mp4": null };
    const { run, deps } = setup({}, { plan: vi.fn(async () => send(ticket(1, "send"))), send: vi.fn(async () => running(ticket(2, "running"))) });
    deps.sourceOf = async (url) => ({ sha256: "sha-a", durationSeconds: null, width: sizes[url]?.[0] ?? null, height: sizes[url]?.[1] ?? null });
    const input = {
      prompt: "",
      params: { video: "https://cdn/a.mp4", clips: ["https://cdn/a.mp4", "https://cdn/b.mp4"], mixed: ["https://cdn/a.mp4", "https://cdn/c.mp4"], unknown: "https://cdn/c.mp4" },
    };

    await expect(runMedia({ ...run, input: vi.fn(async () => input) }, deps)).rejects.toBeInstanceOf(StillRunning);

    expect(vi.mocked(deps.runner.plan).mock.calls[0]![3].pixels).toEqual({ video: [921_600], clips: [921_600, 230_400] });
  });

  it("goes back to the queue until the time the running answer names", async () => {
    const { run, deps } = setup({}, { plan: vi.fn(async () => send(ticket(1, "send"))), send: vi.fn(async () => running(ticket(2, "running"), 12_345)) });

    await expect(runMedia(run, deps)).rejects.toMatchObject({ resumeAt: 12_345 });
  });

  it("sends each next step in the same pickup until the run is running or done", async () => {
    const { run, deps } = setup({}, {
      plan: vi.fn(async () => send(ticket(1, "send"))),
      send: vi.fn()
        .mockResolvedValueOnce(send(ticket(2, "send")))
        .mockResolvedValueOnce(done(["https://up/a.wav", "https://up/b.wav"])),
    });

    const result = await runMedia(run, deps);

    expect(deps.runner.send).toHaveBeenCalledTimes(2);
    // A generation writes as many outputs as it has nodes for.
    expect(result).toEqual({ outputs: [{ kind: "url", url: "https://up/a.wav" }], costs: [COST], servedBy: "reseller", passedOverCosts: [] });
  });

  it("hands back a passed-over optional step's notice and what it cost, apart from the delivered steps", async () => {
    const RIG: Cost = { state: "known", usd: 0.3, source: "billing" };
    const { run, deps } = setup({}, {
      plan: vi.fn(async () => send(ticket(1, "send"))),
      send: vi.fn(async () => done(["https://up/a.glb"], { notice: "rig_failed", passedOverCosts: [RIG] })),
    });

    const result = await runMedia(run, deps);

    expect(result).toEqual({ outputs: [{ kind: "url", url: "https://up/a.glb" }], costs: [COST], servedBy: "reseller", passedOverCosts: [RIG], notice: "rig_failed" });
  });

  it("keeps the sending mark of a send that finished the run, for the caller to clear once the result is recorded", async () => {
    const { run, deps, store } = setup({}, { plan: vi.fn(async () => send(ticket(1, "send"))), send: vi.fn(async () => done(["https://up/a.wav"])) });

    await runMedia(run, deps);

    expect(store.sendingAt).not.toBeNull();
  });

  it("turns a task from before the provider layer into a ticket from what it left behind", async () => {
    const left = { providerTaskId: "pred-1" };
    const { run, deps } = setup({}, { ticketFromLegacy: vi.fn(async () => running(ticket(1, "running"))) }, left);

    await expect(runMedia(run, deps)).rejects.toBeInstanceOf(StillRunning);

    expect(run.input).toHaveBeenCalledWith(left);
    expect(deps.runner.ticketFromLegacy).toHaveBeenCalledWith("voice-model", INPUT, run.route, expect.objectContaining({ idempotencyKey: "task-1" }), left);
    expect(deps.runner.plan).not.toHaveBeenCalled();
  });
});

describe("a task holding a ticket", () => {
  it("asks about a running ticket, and asks once more past the deadline", async () => {
    const held = ticket(3, "running");
    const { run, deps } = setup({ ticket: held }, { poll: vi.fn(async () => done(["https://up/a.wav"])) });

    await runMedia(run, deps);
    expect(deps.runner.poll).toHaveBeenCalledWith(held, { deadlineAt: LATER, finalAsk: false });
    // A run already opened is not laid out again: a rewrite of its prompt would be paid for twice.
    expect(run.input).not.toHaveBeenCalled();

    await runMedia({ ...run, deadlineAt: Date.now() - 1 }, deps);
    expect(deps.runner.poll).toHaveBeenLastCalledWith(held, expect.objectContaining({ finalAsk: true }));
    expect(deps.runner.plan).not.toHaveBeenCalled();
  });

  it("recovers a send ticket whose send was cut, and sends nothing more when the step is found upstream", async () => {
    const held = ticket(3, "send");
    const { run, deps, store } = setup({ ticket: held, sendingAt: new Date() }, { recover: vi.fn(async () => running(ticket(4, "running"))) });

    await expect(runMedia(run, deps)).rejects.toBeInstanceOf(StillRunning);

    expect(deps.runner.recover).toHaveBeenCalledWith(held, { deadlineAt: LATER });
    expect(deps.runner.send).not.toHaveBeenCalled();
    expect(store.sendingAt).toBeNull();
  });

  it("sends a stored send ticket nobody was sending", async () => {
    const held = ticket(3, "send");
    const { run, deps } = setup({ ticket: held }, { send: vi.fn(async () => running(ticket(4, "running"))) });

    await expect(runMedia(run, deps)).rejects.toBeInstanceOf(StillRunning);

    expect(deps.runner.send).toHaveBeenCalledWith(held, { deadlineAt: LATER });
  });

  it("keeps the mark of a cut send found past the deadline, which is not sent again, so its cost is reported missing (inner#2177)", async () => {
    const held = ticket(3, "send");
    const { run, deps, store } = setup({ ticket: held, sendingAt: new Date() }, { recover: vi.fn(async () => send(held)) });

    await expect(runMedia({ ...run, deadlineAt: Date.now() - 1 }, deps)).rejects.toBeInstanceOf(DeadlinePassed);

    expect(deps.runner.send).not.toHaveBeenCalled();
    expect(store.sendingAt).not.toBeNull();
  });

  it("sends nothing new past the deadline", async () => {
    const { run, deps } = setup({ ticket: ticket(3, "send") });

    await expect(runMedia({ ...run, deadlineAt: Date.now() - 1 }, deps)).rejects.toBeInstanceOf(DeadlinePassed);
    expect(deps.runner.send).not.toHaveBeenCalled();
  });

  it("stops without sending when another run stored a newer ticket meanwhile", async () => {
    const { run, deps, store } = setup({ ticket: ticket(5, "running") });
    deps.runner.poll = vi.fn(async () => {
      store.ticket = ticket(6, "running");
      return send(ticket(6, "send"));
    });

    await expect(runMedia(run, deps)).rejects.toBeInstanceOf(StillRunning);
    expect(deps.runner.send).not.toHaveBeenCalled();
  });
});

describe("a synchronous step (inner#2160)", () => {
  /**
   * A send ticket whose next step is one synchronous call, as provider stores it.
   * @param version - Its version.
   * @returns The ticket.
   */
  const syncTicket = (version: number): MediaTicket => ({ ...ticket(version, "send"), syncSend: true });
  const syncSend = (t: MediaTicket): MediaAnswer => ({ state: "send", ticket: t, step: { kind: "generate", sync: true }, ...NONE });

  it("is handed to the sync place with its ticket stored, and the loop goes on from what the place answers", async () => {
    const planned = syncTicket(1);
    const { run, deps, store } = setup({}, { plan: vi.fn(async () => syncSend(planned)) });
    const place = vi.fn(async () => running(ticket(2, "running")));
    deps.syncPlace = place;

    await expect(runMedia(run, deps)).rejects.toBeInstanceOf(StillRunning);

    expect(place).toHaveBeenCalledWith(planned);
    expect(deps.runner.send).not.toHaveBeenCalled();
    expect(store.log).toEqual(["store 1", "store 2"]);
  });

  it("goes back to the sync place, never recovering, when the task holds it with the sending mark its child job wrote", async () => {
    const held = syncTicket(3);
    const { run, deps } = setup({ ticket: held, sendingAt: new Date() });
    const place = vi.fn(async () => running(ticket(4, "running")));
    deps.syncPlace = place;

    await expect(runMedia(run, deps)).rejects.toBeInstanceOf(StillRunning);

    expect(place).toHaveBeenCalledWith(held);
    expect(deps.runner.recover).not.toHaveBeenCalled();
    expect(deps.runner.send).not.toHaveBeenCalled();
  });

  it("keeps its child job's mark while it waits on that ticket, and clears it once the ticket the child answered is stored", async () => {
    const held = syncTicket(3);
    const { run, deps, store } = setup({ ticket: held, sendingAt: new Date() });
    let markWhileWaiting: Date | null = null;
    deps.syncPlace = async () => {
      markWhileWaiting = store.sendingAt;
      return running(ticket(4, "running"));
    };

    await expect(runMedia(run, deps)).rejects.toBeInstanceOf(StillRunning);

    expect(markWhileWaiting).not.toBeNull();
    expect(store.log).toEqual(["store 4"]);
  });

  it("keeps its child job's mark when that job died", async () => {
    const { run, deps, store } = setup({ ticket: syncTicket(3), sendingAt: new Date() });
    deps.syncPlace = async () => Promise.reject(new Error("the provider-sync job failed: job stalled more than allowable limit"));

    await expect(runMedia(run, deps)).rejects.toThrow("stalled");
    expect(store.sendingAt).not.toBeNull();
  });

  it("clears the mark the first sync job wrote before a second sync step goes to its own job", async () => {
    const { run, deps, store } = setup({ ticket: syncTicket(3), sendingAt: new Date() });
    const seen: (Date | null)[] = [];
    deps.syncPlace = vi.fn(async (t: MediaTicket) => {
      seen.push(store.sendingAt);
      return t.version === 3 ? syncSend(syncTicket(4)) : running(ticket(5, "running"));
    });

    await expect(runMedia(run, deps)).rejects.toBeInstanceOf(StillRunning);

    expect(seen[1]).toBeNull();
    expect(store.log).toEqual(["store 4", "store 5"]);
  });

  it("is still handed to the sync place past the deadline, which alone knows whether its child already answered", async () => {
    const held = syncTicket(3);
    const { run, deps } = setup({ ticket: held, sendingAt: new Date() });
    const answered = new MediaRunFailed(new Error("openrouter task failed: blocked"), [], "GPT Image 2.6");
    const place = vi.fn(async () => Promise.reject(answered));
    deps.syncPlace = place;

    await expect(runMedia({ ...run, deadlineAt: Date.now() - 1 }, deps)).rejects.toBe(answered);

    expect(place).toHaveBeenCalledWith(held);
  });

  it("is sent in place, its mark written first, when the run is given no sync place", async () => {
    const { run, deps, store } = setup({ ticket: syncTicket(3) }, { send: vi.fn(async () => running(ticket(4, "running"))) });

    await expect(runMedia(run, deps)).rejects.toBeInstanceOf(StillRunning);

    expect(deps.runner.send).toHaveBeenCalledOnce();
    expect(store.log[0]).toBe("mark");
  });
});

describe("how a run ends", () => {
  it("fails a run no upstream took the send of after one send, the mark kept until the failure is recorded (inner#2177)", async () => {
    const reason = new NoUpstreamAvailable("voice-model", [{ upstream: "reseller", kind: "failed", failure: "http_status", status: 503 }]);
    const { run, deps, store } = setup({ ticket: ticket(3, "send") }, { send: vi.fn(async (): Promise<MediaAnswer> => ({ state: "failed", reason, costs: [COST], ...NONE })) });

    const failed = await runMedia(run, deps).catch((e: unknown) => e);

    expect(failed).toBeInstanceOf(MediaRunFailed);
    expect(readTaskFailure((failed as MediaRunFailed).message)).toEqual({ reason: "generation_failed", model: run.displayName });
    expect((failed as MediaRunFailed).costs).toEqual([COST]);
    expect(deps.runner.send).toHaveBeenCalledOnce();
    // A crash before the failure is on the row then recovers the send, which warns of a possible duplicate cost.
    expect(store.sendingAt).not.toBeNull();
  });

  it("ends at the task's deadline when provider says the deadline cut a call, the way every other call on the chain ends", async () => {
    const { run, deps } = setup({ ticket: ticket(3, "running") }, { poll: vi.fn(async () => Promise.reject(new ProviderDeadlinePassed(LATER))) });

    await expect(runMedia(run, deps)).rejects.toBeInstanceOf(DeadlinePassed);
  });

  it("keeps the mark when the send was cut before provider could answer, so the next pickup recovers", async () => {
    const lost = new Error("socket hang up");
    const { run, deps, store } = setup({ ticket: ticket(3, "send") }, { send: vi.fn(async () => Promise.reject(lost)) });

    await expect(runMedia(run, deps)).rejects.toBe(lost);
    expect(store.sendingAt).not.toBeNull();
  });

  it("keeps the mark of a send the deadline cut", async () => {
    const { run, deps, store } = setup({ ticket: ticket(3, "send") }, { send: vi.fn(async () => Promise.reject(new ProviderDeadlinePassed(LATER))) });

    await expect(runMedia(run, deps)).rejects.toBeInstanceOf(DeadlinePassed);
    expect(store.sendingAt).not.toBeNull();
  });

  it("fails with the upstream's reason", async () => {
    const reason = new UpstreamTaskFailed("reseller", "content flagged");
    const { run, deps } = setup({ ticket: ticket(3, "running") }, { poll: vi.fn(async (): Promise<MediaAnswer> => ({ state: "failed", reason, costs: [COST], ...NONE })) });

    const failed = await runMedia(run, deps).catch((e: unknown) => e);

    expect(failed).toBeInstanceOf(MediaRunFailed);
    expect((failed as MediaRunFailed).reason).toBe(reason);
    expect(readTaskFailure((failed as MediaRunFailed).message)).toEqual({ reason: "generation_failed", model: run.displayName, said: "content flagged" });
    expect((failed as MediaRunFailed).costs).toEqual([COST]);
  });

  it("fails with the upstream's own words when it refused the run, and with none when it refused or failed the run without any", async () => {
    const failedWith = async (reason: Error): Promise<unknown> => {
      const { run, deps } = setup({ ticket: ticket(3, "running") }, { poll: vi.fn(async (): Promise<MediaAnswer> => ({ state: "failed", reason, costs: [], ...NONE })) });
      return runMedia(run, deps).catch((e: unknown) => (e as MediaRunFailed).message);
    };
    const refused = new UpstreamRequestRejected("m", "reseller", 'Request to https://api.example/v3 answered 400: {"message":"duration must be 5 or 10"}', [], { status: 400, upstreamError: "duration must be 5 or 10" });
    const model = setup().run.displayName;
    expect(await failedWith(refused)).toBe(encodeTaskFailure("generation_failed", { model, said: "duration must be 5 or 10" }));
    expect(await failedWith(new UpstreamTaskFailed("reseller", undefined))).toBe(encodeTaskFailure("generation_failed", { model }));
    expect(await failedWith(new UpstreamRequestRejected("m", "reseller", "Request to https://api.example/v3 answered 400: ", [], { status: 400 }))).toBe(encodeTaskFailure("generation_failed", { model }));
    // Refused for its content, it says so, in the model's own words when it gave any (inner#2417).
    expect(await failedWith(new UpstreamTaskFailed("reseller", "InputTextSensitiveContentDetected", undefined, "content_blocked"))).toBe(encodeTaskFailure("content_blocked", { said: "InputTextSensitiveContentDetected" }));
    expect(await failedWith(new UpstreamRequestRejected("m", "reseller", "no", [], { status: 403, reason: "content_blocked" }))).toBe("content_blocked");
    // No upstream left: none of them is named to the user.
    expect(await failedWith(new NoUpstreamAvailable("m", [{ upstream: "reseller", kind: "failed", failure: "http_status", status: 502 }]))).toBe(encodeTaskFailure("generation_failed", { model }));
  });

  it("says the model did not finish for any other reason, keeping provider's own words to the log", async () => {
    const reason = new Error("no upstream serves kling-o3-pro: WAVESPEED_API_KEY is not set");
    const { run, deps } = setup({ ticket: ticket(3, "running") }, { poll: vi.fn(async (): Promise<MediaAnswer> => ({ state: "failed", reason, costs: [], ...NONE })) });

    await expect(runMedia(run, deps)).rejects.toMatchObject({ message: encodeTaskFailure("generation_failed", { model: run.displayName }), reason });
  });

  it("stores which variables the deployment is missing when no upstream has its key, for each viewer's own sentence", async () => {
    setLocaleMessages("en", JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../../../locales/en.json"), "utf8")) as Record<string, unknown>);
    setLocale("en");
    const reason = new NoUpstreamAvailable("voice-model", [
      { upstream: "wavespeed", kind: "missing_key", envVar: "WAVESPEED_API_KEY" },
      { upstream: "openrouter", kind: "missing_key", envVar: "OPENROUTER_API_KEY" },
    ]);
    const { run, deps } = setup({ ticket: ticket(3, "running") }, { poll: vi.fn(async (): Promise<MediaAnswer> => ({ state: "failed", reason, costs: [], ...NONE })) });

    await expect(runMedia(run, deps)).rejects.toMatchObject({
      reason,
      message: encodeTaskFailure("model_not_configured", { model: "Voice Model", envVars: ["WAVESPEED_API_KEY", "OPENROUTER_API_KEY"] }),
    });
  });

  it("stores which limit the run broke when the upstreams here refused its input, for each viewer's own sentence (#1521)", async () => {
    setLocaleMessages("en", JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../../../locales/en.json"), "utf8")) as Record<string, unknown>);
    setLocale("en");
    const reason = new NoUpstreamAvailable("voice-model", [
      { upstream: "wavespeed", kind: "unsupported_input", reason: "WaveSpeed text maxLength 8000", limit: { field: "prompt", measure: "characters", max: 8000 } },
      { upstream: "openrouter", kind: "missing_key", envVar: "OPENROUTER_API_KEY" },
    ]);
    const { run, deps } = setup({ ticket: ticket(3, "running") }, { poll: vi.fn(async (): Promise<MediaAnswer> => ({ state: "failed", reason, costs: [], ...NONE })) });

    await expect(runMedia(run, deps)).rejects.toMatchObject({
      reason,
      message: encodeTaskFailure("input_refused", { model: "Voice Model", limit: { field: "prompt", measure: "characters", max: 8000 } }),
    });
  });

  it("stores the setting relaxed moderation does not take (inner#2496)", async () => {
    const reason = new NoUpstreamAvailable("voice-model", [{ upstream: "orime", kind: "unsupported_input", reason: "1080p and below", relaxed: "resolution" }]);
    const { run, deps } = setup({ ticket: ticket(3, "running") }, { poll: vi.fn(async (): Promise<MediaAnswer> => ({ state: "failed", reason, costs: [], ...NONE })) });

    await expect(runMedia(run, deps)).rejects.toMatchObject({ message: encodeTaskFailure("input_refused", { model: "Voice Model", relaxed: "resolution" }) });
  });

  it("stores the refusal without a limit when it names no count", async () => {
    setLocaleMessages("en", JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../../../locales/en.json"), "utf8")) as Record<string, unknown>);
    setLocale("en");
    const reason = new NoUpstreamAvailable("voice-model", [{ upstream: "wavespeed", kind: "unsupported_input", param: "voice_id", value: "Nobody" }]);
    const { run, deps } = setup({ ticket: ticket(3, "running") }, { poll: vi.fn(async (): Promise<MediaAnswer> => ({ state: "failed", reason, costs: [], ...NONE })) });

    await expect(runMedia(run, deps)).rejects.toMatchObject({ message: encodeTaskFailure("input_refused", { model: "Voice Model" }) });
  });

  it("stores that the run's upstream is no longer offered, naming it, for each viewer's own sentence (inner#2312)", async () => {
    const reason = new NoUpstreamAvailable("voice-model", [{ upstream: "reseller", kind: "not_offered" }]);
    const { run, deps } = setup({ ticket: ticket(3, "running") }, { poll: vi.fn(async (): Promise<MediaAnswer> => ({ state: "failed", reason, costs: [], ...NONE })) });

    await expect(runMedia(run, deps)).rejects.toMatchObject({
      reason,
      message: encodeTaskFailure("upstream_not_offered", { model: "Voice Model", upstream: "reseller" }),
    });
  });

  it("stores that the run's model left the catalog, naming no model (inner#2082)", async () => {
    const reason = new NoUpstreamAvailable("old-model", [{ upstream: "reseller", kind: "model_withdrawn" }]);
    const { run, deps } = setup({ ticket: ticket(3, "running") }, { poll: vi.fn(async (): Promise<MediaAnswer> => ({ state: "failed", reason, costs: [], ...NONE })) });

    await expect(runMedia(run, deps)).rejects.toMatchObject({ reason, message: encodeTaskFailure("model_retired") });
  });

  it("says the model did not finish when an upstream ended the run, not that the one it moved off was withdrawn (inner#2312)", async () => {
    const reason = new NoUpstreamAvailable("voice-model", [
      { upstream: "reseller", kind: "not_offered" },
      { upstream: "wavespeed", kind: "failed", failure: "http_status", status: 503 },
    ]);
    const { run, deps } = setup({ ticket: ticket(3, "running") }, { poll: vi.fn(async (): Promise<MediaAnswer> => ({ state: "failed", reason, costs: [], ...NONE })) });

    await expect(runMedia(run, deps)).rejects.toMatchObject({ message: encodeTaskFailure("generation_failed", { model: run.displayName }) });
  });

  it("says the model did not finish, not which key is missing, when an upstream that had its key failed too", async () => {
    const reason = new NoUpstreamAvailable("voice-model", [
      { upstream: "wavespeed", kind: "missing_key", envVar: "WAVESPEED_API_KEY" },
      { upstream: "openrouter", kind: "failed", failure: "http_status", status: 503 },
    ]);
    const { run, deps } = setup({ ticket: ticket(3, "running") }, { poll: vi.fn(async (): Promise<MediaAnswer> => ({ state: "failed", reason, costs: [], ...NONE })) });

    await expect(runMedia(run, deps)).rejects.toMatchObject({ message: encodeTaskFailure("generation_failed", { model: run.displayName }) });
  });

  it("writes back every clone an answer made or retired, and logs its warnings", async () => {
    const made = { upstream: "reseller", kind: "voice" as const, sourceKey: "sha-a", upstreamId: "fv-1" };
    const gone = { upstream: "wavespeed", kind: "voice" as const, sourceKey: "sha-a", upstreamId: "v-1" };
    const { run, deps, recorded, retired } = setup({ ticket: ticket(3, "running") }, {
      poll: vi.fn(async (): Promise<MediaAnswer> => ({ ...done(["https://up/a.wav"]), clones: [made], retiredClones: [gone], warnings: [{ code: "upstream_switched", detail: { to: "reseller" } }] })),
    });

    await runMedia(run, deps);

    expect(recorded).toEqual([["studio-1", "reseller", "voice", "sha-a", "fv-1", "deployment"]]);
    expect(retired).toEqual([["studio-1", "wavespeed", "voice", "v-1", "deployment"]]);
    expect(logger.warn).toHaveBeenCalledWith({ taskId: "task-1", to: "reseller" }, "upstream_switched");
  });

  it("writes no clone for a run outside a studio", async () => {
    const { run, deps, recorded } = setup({ ticket: ticket(3, "running") }, {
      poll: vi.fn(async (): Promise<MediaAnswer> => ({ ...done(["https://up/a.wav"]), clones: [{ upstream: "reseller", kind: "voice", sourceKey: "sha-a", upstreamId: "x" }] })),
    });

    await runMedia({ ...run, studioId: null }, deps);

    expect(recorded).toEqual([]);
  });
});
