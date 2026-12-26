// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MediaBinding, ProviderConfigInput } from "../../config/schema.js";
import { NoUpstreamAvailable } from "../../errors.js";
import { createProvider } from "../../provider.js";
import type { Route } from "../../routing/route.js";
import { createMediaRunner, type MediaAnswer, type MediaRunner, type MediaTicket, type PlanOptions } from "../runner.js";
import { accountKeys } from "../../__tests__/keys-harness.js";
import { accepted, result, submits, type FakeUpstream, fakeUpstream } from "./fake-upstream.js";

// A deployment stops offering an upstream (inner#2312) while tickets on it are stored: each one ends in a defined
// answer on the configuration that no longer declares it, never in a throw.

const pricing = { kind: "formula", base_price: 0, formula: "", discount_rate: 100 };
const DEFAULT: Route = { mode: "default" };

let kept: FakeUpstream;
let gone: FakeUpstream;
let other: FakeUpstream;

beforeEach(async () => {
  kept = await fakeUpstream();
  gone = await fakeUpstream();
  other = await fakeUpstream();
});

afterEach(async () => {
  await Promise.all([kept.close(), gone.close(), other.close()]);
});

/**
 * One binding of a model.
 * @param upstream - The upstream.
 * @param weight - Its weight.
 * @param extra - The rest of the binding.
 * @returns The binding.
 */
function bound(upstream: string, weight: number, extra: Partial<MediaBinding>): MediaBinding {
  return { upstream, weight, model_id: "m", pricing, ...extra };
}

const video: Partial<MediaBinding> = { model_id: "bytedance/seedance", prompt_field: "prompt", params: { duration: { field: "duration" } } };
const clone: Partial<MediaBinding> = {
  model_id: "minimax/voice-clone",
  params: { audio: { field: "audio" } },
  reused_by: "audio",
  extra_steps: [{ kind: "speak", endpoint: "minimax/speech-2.8-hd", at: "after" }],
};

/**
 * The configuration before and after the deployment stopped offering `gone`.
 * @param withGone - Whether `gone` is still declared.
 * @param name - The name `gone` is declared under; a stand-in of another kind, since the ticket records only the name.
 * @returns The raw configuration.
 */
function config(withGone: boolean, name = "gone"): ProviderConfigInput {
  const upstreams: ProviderConfigInput["upstreams"] = {
    kept: { kind: "wavespeed", base_url: kept.url, key_env: "KEPT_KEY" },
    other: { kind: "wavespeed", base_url: other.url, key_env: "OTHER_KEY" },
  };
  if (withGone) upstreams[name] = { kind: "wavespeed", base_url: gone.url, key_env: "GONE_KEY" };
  const pick = (both: MediaBinding[], after: MediaBinding[]): { upstreams: MediaBinding[] } => ({ upstreams: withGone ? both : after });
  return {
    upstreams,
    media: {
      models: {
        // Equal prices: the default route takes `gone` first by weight.
        seedance: pick([bound(name, 1, video), bound("kept", 2, video)], [bound("kept", 2, video)]),
        // Bound on `gone` alone before, so a ticket planned then has no next upstream.
        solo: pick([bound(name, 1, video)], [bound("kept", 1, video)]),
        "voice-clone": pick([bound(name, 1, clone), bound("kept", 2, clone)], [bound("kept", 2, clone)]),
        // `kept` first, with `gone` behind it, so a move on from `kept` passes `gone` by.
        ordered: pick([bound("kept", 1, video), bound(name, 2, video), bound("other", 3, video)], [bound("kept", 1, video), bound("other", 3, video)]),
        pair: pick([bound("kept", 1, video), bound(name, 2, video)], [bound("kept", 1, video)]),
        // Bound on `other` before, and no longer, though `other` stays declared for `ordered`.
        dropped: pick([bound("kept", 1, video), bound("other", 2, video)], [bound("kept", 1, video)]),
        moved: pick([bound("other", 1, video), bound("kept", 2, video)], [bound("kept", 2, video)]),
        // In the configuration before and gone from it after: the model left the catalog (inner#2082).
        ...(withGone ? { retired: { upstreams: [bound("kept", 1, video)] } } : {}),
      },
    },
  };
}

/**
 * A runner on one of the two configurations.
 * @param withGone - Whether `gone` is still declared.
 * @param name - The name `gone` is declared under.
 * @returns The runner.
 */
function runner(withGone: boolean, name = "gone"): MediaRunner {
  const keys: Record<string, string> = { KEPT_KEY: "key-kept", GONE_KEY: "key-gone", OTHER_KEY: "key-other" };
  const provider = createProvider({ config: config(withGone, name), keyOf: (name) => keys[name], llmMaxRetries: 2, cleanText: (t) => t });
  return createMediaRunner(provider, { mediaLimits: { maxMediaBytes: 1_000_000 }, pollIntervalMs: 0 });
}

const stored = (ticket: MediaTicket): MediaTicket => JSON.parse(JSON.stringify(ticket)) as MediaTicket;
const live = (): { deadlineAt: number } => ({ deadlineAt: Date.now() + 60_000 });
const options: PlanOptions = { idempotencyKey: "task-1", sourceKeys: { "https://cdn.example/a.mp3": "sha-a" }, clones: [], durations: {} };
const run = { prompt: "a fox in snow", params: { duration: 5 } };
const speech = { prompt: "hello there", params: { audio: "https://cdn.example/a.mp3" } };

/**
 * Narrow an answer to one state, failing the case otherwise.
 * @param answer - The answer.
 * @param state - The state expected.
 * @returns The answer, narrowed.
 */
function expectState<S extends MediaAnswer["state"]>(answer: MediaAnswer, state: S): Extract<MediaAnswer, { state: S }> {
  expect(answer.state).toBe(state);
  return answer as Extract<MediaAnswer, { state: S }>;
}

/**
 * Expect a failed answer that names `gone` as no longer offered.
 * @param answer - The answer.
 * @param name - The name `gone` was declared under.
 * @returns Its costs.
 */
function notOffered(answer: MediaAnswer, name = "gone"): unknown[] {
  const failed = expectState(answer, "failed");
  expect(failed.reason).toBeInstanceOf(NoUpstreamAvailable);
  expect((failed.reason as NoUpstreamAvailable).reasons).toEqual([{ upstream: name, kind: "not_offered" }]);
  return failed.costs;
}

describe("a ticket on an upstream the deployment no longer offers", () => {
  it("moves a step no upstream has accepted on to the next upstream still offered", async () => {
    kept.answer(() => accepted("p-kept"));
    const planned = expectState(await runner(true).plan("seedance", run, DEFAULT, options), "send");
    expect(planned.ticket.upstream).toBe("gone");

    const after = runner(false);
    const moved = expectState(await after.send(stored(planned.ticket), live()), "send");
    expect(moved.ticket.upstream).toBe("kept");
    expectState(await after.send(stored(moved.ticket), live()), "running");
    expect(submits(kept.seen)).toHaveLength(1);
    expect(gone.seen).toHaveLength(0);
  });

  it("fails a step no upstream has accepted when no next upstream is offered", async () => {
    const planned = expectState(await runner(true).plan("solo", run, DEFAULT, options), "send");
    // A ticket stored before tickets carried the reasons earlier upstreams were passed over.
    const { reasons: _reasons, ...older } = stored(planned.ticket) as unknown as Record<string, unknown>;
    expect(notOffered(await runner(false).send(older as unknown as MediaTicket, live()))).toEqual([]);
    expect(gone.seen).toHaveLength(0);
    expect(kept.seen).toHaveLength(0);
  });

  it("fails a run whose earlier step the upstream accepted, handing back that step's cost", async () => {
    gone.answer(({ method, path }) => {
      if (method === "POST" && path === "/minimax/voice-clone") return accepted("p-voice");
      return result("p-voice", "completed", []);
    });
    const before = runner(true);
    const planned = expectState(await before.plan("voice-clone", speech, DEFAULT, options), "send");
    const cloning = expectState(await before.send(stored(planned.ticket), live()), "running");
    const next = expectState(await before.poll(stored(cloning.ticket), live()), "send");
    expect(next.step.kind).toBe("speak");

    const costs = notOffered(await runner(false).send(stored(next.ticket), live()));
    expect(costs).toEqual([{ state: "pending", lookup: { upstream: "gone", predictionId: "p-voice" } }]);
    expect(submits(gone.seen)).toHaveLength(1);
    expect(kept.seen).toHaveLength(0);
  });

  it("fails a running step on poll, handing back its pending cost, and moves an unanswered send on through recover", async () => {
    gone.answer(() => accepted("p-gone"));
    const before = runner(true);
    const planned = expectState(await before.plan("seedance", run, DEFAULT, options), "send");
    const running = expectState(await before.send(stored(planned.ticket), live()), "running");

    const after = runner(false);
    const pending = [{ state: "pending", lookup: { upstream: "gone", predictionId: "p-gone" } }];
    expect(notOffered(await after.poll(stored(running.ticket), { ...live(), finalAsk: false }))).toEqual(pending);
    expect(kept.seen).toHaveLength(0);
    // No upstream accepted the planned ticket's step that went unanswered: as any recovered send, it goes out again.
    expect(expectState(await after.recover(stored(planned.ticket), live()), "send").ticket.upstream).toBe("kept");
  });

  it("reports what a cut send may have cost when recovery finds its upstream withdrawn (inner#2177)", async () => {
    const lost = { state: "missing", reason: expect.stringContaining("gone gave no answer to the generate step") };
    const before = runner(true);
    const after = runner(false);

    const moving = expectState(await before.plan("seedance", run, DEFAULT, options), "send");
    const moved = expectState(await after.recover(stored(moving.ticket), live()), "send");
    expect(after.abandon(stored(moved.ticket)).costs).toEqual([lost]);

    const last = expectState(await before.plan("solo", run, DEFAULT, options), "send");
    expect(notOffered(await after.recover(stored(last.ticket), live()))).toEqual([lost]);
  });

  it("fails a run routed to the account's key on that upstream, without its key reading as missing", async () => {
    const answer = await runner(false).plan("seedance", run, { mode: "upstream", upstream: "gone" }, { ...options, keys: accountKeys({ gone: "user-key" }) });
    expect(notOffered(answer)).toEqual([]);
    expect(gone.seen).toHaveLength(0);
  });
});

describe("a stored SandBase ticket whose step still carries the poll handle SandBase handed back (inner#2312)", () => {
  /**
   * A ticket as SandBase's adapter left it: the step at `index` holding the handle its questions read.
   * @param ticket - The ticket.
   * @param index - The step.
   * @returns The stored ticket.
   */
  const withHandle = (ticket: MediaTicket, index: number): MediaTicket => {
    const stored = JSON.parse(JSON.stringify(ticket)) as MediaTicket & { steps: Record<string, unknown>[] };
    stored.steps[index] = { ...stored.steps[index], handle: { status_url: "https://api.example/v1/run/s1" } };
    return stored;
  };

  it("moves a step SandBase never accepted on to the next upstream still bound, without a throw", async () => {
    kept.answer(() => accepted("p-kept"));
    const planned = expectState(await runner(true, "sandbase").plan("seedance", run, DEFAULT, options), "send");
    expect(planned.ticket.upstream).toBe("sandbase");

    const after = runner(false);
    const moved = expectState(await after.send(withHandle(planned.ticket, 0), live()), "send");
    expect(moved.ticket.upstream).toBe("kept");
    expectState(await after.send(stored(moved.ticket), live()), "running");
    expect(submits(kept.seen)).toHaveLength(1);
    expect(gone.seen).toHaveLength(0);
  });

  it("fails a step SandBase never accepted as not offered when no upstream still binds the model", async () => {
    const planned = expectState(await runner(true, "sandbase").plan("solo", run, DEFAULT, options), "send");
    expect(notOffered(await runner(false).send(withHandle(planned.ticket, 0), live()), "sandbase")).toEqual([]);
    expect([...gone.seen, ...kept.seen]).toHaveLength(0);
  });

  it("fails a step SandBase accepted on poll as not offered, handing back its pending cost, without a throw", async () => {
    gone.answer(() => accepted("p-sb"));
    const before = runner(true, "sandbase");
    const planned = expectState(await before.plan("seedance", run, DEFAULT, options), "send");
    const running = expectState(await before.send(stored(planned.ticket), live()), "running");

    const costs = notOffered(await runner(false).poll(withHandle(running.ticket, 0), { ...live(), finalAsk: false }), "sandbase");
    expect(costs).toEqual([{ state: "pending", lookup: { upstream: "sandbase", predictionId: "p-sb" } }]);
    expect(submits(gone.seen)).toHaveLength(1);
    expect(kept.seen).toHaveLength(0);
  });

  it("fails the next step of a run whose earlier step SandBase accepted, handing back that step's cost, without a throw", async () => {
    gone.answer(({ method, path }) => {
      if (method === "POST" && path === "/minimax/voice-clone") return accepted("p-voice");
      return result("p-voice", "completed", []);
    });
    const before = runner(true, "sandbase");
    const planned = expectState(await before.plan("voice-clone", speech, DEFAULT, options), "send");
    const cloning = expectState(await before.send(stored(planned.ticket), live()), "running");
    const next = expectState(await before.poll(stored(cloning.ticket), live()), "send");

    const costs = notOffered(await runner(false).send(withHandle(next.ticket, 0), live()), "sandbase");
    expect(costs).toEqual([{ state: "pending", lookup: { upstream: "sandbase", predictionId: "p-voice" } }]);
    expect(kept.seen).toHaveLength(0);
  });
});

describe("a ticket on an offered upstream with one no longer offered behind it", () => {
  it("passes the withdrawn upstream by when the offered one sends the run on", async () => {
    kept.answer(() => ({ status: 503, body: {} }));
    other.answer(() => accepted("p-other"));
    const planned = expectState(await runner(true).plan("ordered", run, DEFAULT, options), "send");
    expect([planned.ticket.upstream, (planned.ticket as unknown as { next: string[] }).next]).toEqual(["kept", ["gone", "other"]]);

    const after = runner(false);
    const moved = expectState(await after.send(stored(planned.ticket), live()), "send");
    expect(moved.ticket.upstream).toBe("other");
    expectState(await after.send(stored(moved.ticket), live()), "running");
    expect(submits(other.seen)).toHaveLength(1);
    expect(gone.seen).toHaveLength(0);
  });

  it("fails the run when only the withdrawn upstream was behind it", async () => {
    kept.answer(() => ({ status: 503, body: {} }));
    const planned = expectState(await runner(true).plan("pair", run, DEFAULT, options), "send");
    expect((planned.ticket as unknown as { next: string[] }).next).toEqual(["gone"]);

    const failed = expectState(await runner(false).send(stored(planned.ticket), live()), "failed");
    expect((failed.reason as NoUpstreamAvailable).reasons.at(-1)).toMatchObject({ upstream: "kept", kind: "failed" });
    expect(gone.seen).toHaveLength(0);
  });
});

describe("a ticket on an upstream still offered that no longer runs its model", () => {
  it("passes that upstream by when the run moves on", async () => {
    kept.answer(() => ({ status: 503, body: {} }));
    const planned = expectState(await runner(true).plan("dropped", run, DEFAULT, options), "send");
    expect((planned.ticket as unknown as { next: string[] }).next).toEqual(["other"]);

    const failed = expectState(await runner(false).send(stored(planned.ticket), live()), "failed");
    expect((failed.reason as NoUpstreamAvailable).reasons.at(-1)).toMatchObject({ upstream: "kept", kind: "failed" });
    expect(other.seen).toHaveLength(0);
  });

  it("refuses a route naming that upstream as no longer offered, before anything is sent", async () => {
    const answer = await runner(false).plan("dropped", run, { mode: "upstream", upstream: "other" }, options);
    const failed = expectState(answer, "failed");
    expect((failed.reason as NoUpstreamAvailable).reasons).toEqual([{ upstream: "other", kind: "not_offered" }]);
    expect(other.seen).toHaveLength(0);
  });

  it("moves a step no upstream has accepted off it, on to the next upstream that runs the model", async () => {
    kept.answer(() => accepted("p-kept"));
    const planned = expectState(await runner(true).plan("moved", run, DEFAULT, options), "send");
    expect(planned.ticket.upstream).toBe("other");

    const after = runner(false);
    const moved = expectState(await after.send(stored(planned.ticket), live()), "send");
    expect(moved.ticket.upstream).toBe("kept");
    expectState(await after.send(stored(moved.ticket), live()), "running");
    expect(other.seen).toHaveLength(0);
  });
});

describe("a ticket of a model the configuration no longer holds", () => {
  it("fails a step no upstream has accepted, naming the model withdrawn on the upstream it was on (inner#2082)", async () => {
    kept.answer(() => accepted("p-kept"));
    const planned = expectState(await runner(true).plan("dropped", run, DEFAULT, options), "send");
    const { media, ...rest } = config(false);
    const { dropped: _dropped, ...models } = media.models;
    const provider = createProvider({ config: { ...rest, media: { models } }, keyOf: () => "k", llmMaxRetries: 0, cleanText: (t) => t });
    const after = createMediaRunner(provider, { mediaLimits: { maxMediaBytes: 1_000_000 }, pollIntervalMs: 0 });

    const failed = expectState(await after.send(stored(planned.ticket), live()), "failed");
    expect((failed.reason as NoUpstreamAvailable).reasons).toEqual([{ upstream: "kept", kind: "model_withdrawn" }]);
    expect(kept.seen).toHaveLength(0);
  });
});

describe("a pending cost on an upstream the deployment no longer offers", () => {
  it("is missing, naming the upstream, and asks nothing", async () => {
    const provider = createProvider({ config: config(false), keyOf: () => "k", llmMaxRetries: 0, cleanText: (t) => t });
    expect(await provider.cost.lookup({ upstream: "gone", predictionId: "p-gone" }, { lastAttempt: false })).toEqual({ state: "missing", reason: "unknown upstream gone" });
    expect(gone.seen).toHaveLength(0);
  });

  it("is missing when a lookup on a media upstream names no prediction", async () => {
    const provider = createProvider({ config: config(false), keyOf: () => "k", llmMaxRetries: 0, cleanText: (t) => t });
    expect(await provider.cost.lookup({ upstream: "kept", generationId: "g-1" }, { lastAttempt: true })).toEqual({ state: "missing", reason: "the lookup names nothing to ask" });
    expect(kept.seen).toHaveLength(0);
  });
});

describe("a running ticket for a model the deployment no longer has (inner#2082)", () => {
  it("fails it on poll, handing back its pending cost", async () => {
    kept.answer(() => accepted("p-retired"));
    const before = runner(true);
    const planned = expectState(await before.plan("retired", run, DEFAULT, options), "send");
    const running = expectState(await before.send(stored(planned.ticket), live()), "running");
    const failed = expectState(await runner(false).poll(stored(running.ticket), { ...live(), finalAsk: false }), "failed");
    expect((failed.reason as NoUpstreamAvailable).reasons).toEqual([{ upstream: "kept", kind: "model_withdrawn" }]);
    expect(failed.costs).toEqual([{ state: "pending", lookup: { upstream: "kept", predictionId: "p-retired" } }]);
  });
});
