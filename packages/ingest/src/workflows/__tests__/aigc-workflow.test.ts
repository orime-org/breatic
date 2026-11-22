// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The ai_ instance's body, ingest's side of it (#1532 design 4.6 ai_ row, 4.7,
 * 4.8, 4.9 "ingest 侧负责", F2, F3).
 *
 * The generation steps belong to `@breatic/provider` (breatic#1564, not merged
 * yet). The body is therefore driven with a stand-in that has the shape the
 * design and #1564 name: `generate` gets the Workflows `step`, the launch spec,
 * the opened keys, the callback address (or none), the deadline, the ordered
 * output grants and the storage function, and returns `{status, outputs, costs, passedOverCosts,
 * pending, servedBy, notice, upstreamMessage, clones, retiredClones,
 * warnings}`; `lookUpCosts` gets the pending lookups and returns the `Cost`
 * found for each, in dollars. As #1564 asks of the provider, the stand-in
 * hands output i to grant i and drops outputs past the last grant; it wraps
 * every call to the storage function in a step of its own, so what
 * `storeOutput` resolves with is that step's cached value.
 *
 * What is ingest's and is asserted here:
 * - the sealed keys are opened with `PROVIDER_KEY_SEAL_SECRET` in memory and
 *   handed to the provider step; no step result and no message holds them;
 * - the callback address is handed over only on a public HTTPS origin,
 *   `PUBLIC_ORIGIN` first, the creating request's origin otherwise;
 * - `storeOutput({url} | {bytes}, grant)` writes the output into exactly that
 *   grant's storage key and resolves with the storage report alone; an audio
 *   output starts pk_ once stored, and a pk_ that cannot be created is logged
 *   and does not fail the store;
 * - the result message (`announce-id`, `announce`) carries everything the
 *   provider returned plus the task's waiter; with pending costs a cost message
 *   follows carrying the whole result plus `lookedUpCosts`; `run` returns the
 *   last message body;
 * - a restart from the provider's declared step makes a new random id.
 */

import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { completionMessageSchema, sealProviderKeys, type CompletionWaiter, type MiniToolJobOutput, type ProviderKeyEntry } from "@breatic/shared";
import {
  AIGC_RESTART_STEP,
  runAigc,
  type AigcGeneration,
  type AigcGenerateInput,
  type AigcLookUpInput,
  type AigcParams,
  type AigcProvider,
  type AigcStoredOutput,
} from "@ingest/workflows/aigc-workflow.js";
import { announce } from "@ingest/workflows/announce.js";
import type { ProbeReport } from "@ingest/media-metadata.js";
import { head } from "../../__tests__/helpers/encoder-heads.js";
import { containerAnswering } from "../../__tests__/helpers/stand-in-container.js";
import { FakeStep, eventFor } from "./helpers/fake-step.js";
import { expectedInstanceId } from "./helpers/fake-workflow.js";
import { send, storedHash, workflowEnv, type WorkflowEnv } from "./helpers/workflow-env.js";

vi.mock("@ingest/workflows/announce.js", () => ({ announce: vi.fn() }));

const announced = vi.mocked(announce);

const SEAL_SECRET = "test-provider-key-seal-secret";
const PLAINTEXT_KEY = "fal-key-plaintext-7f3c1e";
const KEYS: ProviderKeyEntry[] = [
  { owner: "deployment", upstream: "fal", keyEnv: "FAL_KEY", key: PLAINTEXT_KEY },
  { owner: "deployment", upstream: "wavespeed", keyEnv: "WAVESPEED_API_KEY", key: "wavespeed-key-plaintext-90ab" },
];
const WAITER: CompletionWaiter = { queue: "tasks", jobId: "job-41" };
const DEADLINE_AT = Date.now() + 7_200_000;
const SPEC = { plan: "nano-banana-2@fal", params: { prompt: "a lighthouse" } };

const KNOWN_COST = { state: "known", usd: 0.039, source: "reported" } as const;
const PENDING_LOOKUP = { state: "pending", lookup: { upstream: "fal", requestId: "req-9" } } as const;
const FOUND_COST = { state: "known", usd: 0.041, source: "billing" } as const;
const CLONE = { upstream: "fal", sourceSha256: "a".repeat(64), cloneId: "voice-1" };
const RETIRED = { upstream: "fal", cloneId: "voice-0" };
const WARNING = { code: "upstream_switched", from: "fal", to: "wavespeed" };

/** A still picture as ffprobe reports it, so the stored output is measured without a container. */
const STILL: ProbeReport = {
  durationSeconds: null,
  streams: [{ index: 0, codecType: "video", codecName: "png", width: 32, height: 32, attachedPic: false }],
};

/** A sound as ffprobe reports it. */
const SOUND: ProbeReport = {
  durationSeconds: 3,
  streams: [{ index: 0, codecType: "audio", codecName: "mp3", width: null, height: null, attachedPic: false }],
};

let seq = 0;

/** What `announce` was handed, in order. */
function messages(): { dedupeKey: string; body: Record<string, unknown> }[] {
  return announced.mock.calls.map((call) => call[1] as { dedupeKey: string; body: Record<string, unknown> });
}

/**
 * A grant nothing else in this file uses.
 * @param ext - The key's extension.
 * @param contentType - What the grant was opened for.
 * @returns The grant.
 */
function grant(ext = "png", contentType = "image/png"): MiniToolJobOutput {
  return { storageKey: `ai/2026-11-19/${seq++}_${crypto.randomUUID()}.${ext}`, contentType };
}

/**
 * The ai_ params our worker service sends for a task.
 * @param over - Params to override.
 * @returns The params and the instance id they run under.
 */
async function paramsFor(over: Partial<AigcParams> = {}): Promise<{ params: AigcParams; instanceId: string }> {
  const taskId = over.taskId ?? `task-${crypto.randomUUID()}`;
  const params: AigcParams = {
    taskId,
    waiter: WAITER,
    spec: SPEC,
    sealedKeys: await sealProviderKeys(KEYS, SEAL_SECRET),
    grants: [grant()],
    deadlineAt: DEADLINE_AT,
    requestOrigin: "https://ingest.example.com",
    ...over,
  };
  return { params, instanceId: await expectedInstanceId("ai", taskId) };
}

/** What the stand-in provider was handed. */
interface ProviderSeen {
  generate: AigcGenerateInput[];
  lookUp: AigcLookUpInput[];
  /** What each `storeOutput` call resolved with, in the order the provider made the calls. */
  stored: AigcStoredOutput[];
  /** How many messages had been written when `lookUpCosts` was called. */
  messagesAtLookUp: number | null;
}

type UpstreamOutput = { bytes: Uint8Array } | { url: string };

/**
 * What #1564 asks of the provider step: output i goes to grant i, and outputs
 * past the last grant are dropped.
 * @param outputs - The outputs the upstream made, in its order.
 * @param grants - The grants ingest handed over, in order.
 * @returns Each output kept, paired with the grant it is stored into.
 */
function byGrantOrder(outputs: UpstreamOutput[], grants: MiniToolJobOutput[]): [UpstreamOutput, MiniToolJobOutput][] {
  return outputs.flatMap((output, index): [UpstreamOutput, MiniToolJobOutput][] => {
    const target = grants[index];
    return target === undefined ? [] : [[output, target]];
  });
}

/**
 * A stand-in for the provider's Cloudflare generation steps (#1564 shape).
 * @param options - What it does.
 * @param options.outputs - The outputs the upstream made, in its order.
 * @param options.assign - How the outputs are paired with grants; #1564's order by default.
 * @param options.result - Fields of the result to override.
 * @param options.lookedUp - What the cost lookup finds, one per pending entry.
 * @returns The provider and what it saw.
 */
function providerAnswering(options: {
  outputs?: UpstreamOutput[];
  assign?: (outputs: UpstreamOutput[], grants: MiniToolJobOutput[]) => [UpstreamOutput, MiniToolJobOutput][];
  result?: Partial<AigcGeneration>;
  lookedUp?: unknown[];
}): { provider: AigcProvider; seen: ProviderSeen } {
  const seen: ProviderSeen = { generate: [], lookUp: [], stored: [], messagesAtLookUp: null };
  const outputs = options.outputs ?? [{ bytes: head("png") }];
  const provider: AigcProvider = {
    generate: async (input) => {
      seen.generate.push(input);
      await input.step.do(AIGC_RESTART_STEP, async () => "submitted");
      const reports: AigcStoredOutput[] = [];
      const pairs = (options.assign ?? byGrantOrder)(outputs, input.grants);
      for (const [index, [output, target]] of pairs.entries()) {
        const report = await input.step.do(
          `store-output-${index}`,
          () => input.storeOutput(output, target),
        );
        seen.stored.push(report);
        reports.push(report);
      }
      return {
        status: "done",
        outputs: reports,
        costs: [KNOWN_COST],
        passedOverCosts: [],
        pending: [],
        servedBy: "fal",
        notice: undefined,
        upstreamMessage: undefined,
        clones: [],
        retiredClones: [],
        warnings: [],
        ...options.result,
      };
    },
    lookUpCosts: async (input) => {
      seen.lookUp.push(input);
      seen.messagesAtLookUp = announced.mock.calls.length;
      return options.lookedUp ?? [];
    },
  };
  return { provider, seen };
}

/**
 * Bindings for one run: the stand-in Workflows, the seal secret, and a media
 * container that answers with `report`.
 * @param report - What the media container reads off a stored output.
 * @param over - Bindings to replace on top.
 * @returns The bindings.
 */
function bindings(report: ProbeReport = STILL, over: Record<string, unknown> = {}): WorkflowEnv {
  return workflowEnv({
    MEDIA: containerAnswering(report, null).media,
    PROVIDER_KEY_SEAL_SECRET: SEAL_SECRET,
    PUBLIC_ORIGIN: undefined,
    ...over,
  });
}

beforeEach(() => {
  announced.mockReset();
  announced.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the provider's keys", () => {
  it("hands the provider step the keys opened with PROVIDER_KEY_SEAL_SECRET", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    const { provider, seen } = providerAnswering({});

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(seen.generate).toHaveLength(1);
    expect(seen.generate[0]?.keys).toEqual(KEYS);
  });

  it("keeps the opened keys out of every step result and every message", async () => {
    // Step results are persisted by Workflows; the plaintext may live only in
    // the isolate's memory (acceptance 15).
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    const { provider } = providerAnswering({ result: { pending: [PENDING_LOOKUP] }, lookedUp: [FOUND_COST] });
    const step = new FakeStep();

    await runAigc(wf.env, eventFor(params, instanceId), step as never, provider);

    expect(JSON.stringify([...step.results.values()])).not.toContain(PLAINTEXT_KEY);
    expect(JSON.stringify(messages())).not.toContain(PLAINTEXT_KEY);
  });

  it("hands the cost lookup the same opened keys", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    const { provider, seen } = providerAnswering({ result: { pending: [PENDING_LOOKUP] }, lookedUp: [FOUND_COST] });

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(seen.lookUp[0]?.keys).toEqual(KEYS);
  });
});

describe("the callback address", () => {
  it("hands over an address on PUBLIC_ORIGIN when that is a public HTTPS origin", async () => {
    const wf = bindings(STILL, { PUBLIC_ORIGIN: "https://tunnel.example.com" });
    const { params, instanceId } = await paramsFor({ requestOrigin: "https://ingest.example.com" });
    const { provider, seen } = providerAnswering({});

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(seen.generate[0]?.callbackUrl).toMatch(/^https:\/\/tunnel\.example\.com\/provider-callback\/[A-Za-z0-9_-]+$/);
  });

  it("falls back to the creating request's origin when PUBLIC_ORIGIN is not set", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor({ requestOrigin: "https://ingest.example.com" });
    const { provider, seen } = providerAnswering({});

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(seen.generate[0]?.callbackUrl).toMatch(/^https:\/\/ingest\.example\.com\/provider-callback\/[A-Za-z0-9_-]+$/);
  });

  it.each(["http://localhost:8737", "http://ingest.example.com", "https://127.0.0.1"])(
    "hands over no address when the only origin is %s, so the provider checks by itself",
    async (origin) => {
      const wf = bindings();
      const { params, instanceId } = await paramsFor({ requestOrigin: origin });
      const { provider, seen } = providerAnswering({});

      await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

      expect(seen.generate[0]?.callbackUrl).toBeNull();
    },
  );

  it("hands over an address whose token the callback entry accepts for this very instance", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor({ requestOrigin: "https://ingest.example.com" });
    const { provider, seen } = providerAnswering({});
    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);
    const instance = wf.aigc.seed(instanceId, { status: "waiting" });
    const address = seen.generate[0]?.callbackUrl ?? "https://ingest.example.com/provider-callback/none";

    const response = await send(wf.env, new Request(address, { method: "POST", body: "{}" }));

    expect(response.status).toBe(200);
    expect(instance.sendEvent).toHaveBeenCalledTimes(1);
    expect(instance.sendEvent.mock.calls[0]?.[0]).toMatchObject({ type: "callback" });
  });
});

describe("storeOutput", () => {
  it("hands the provider step the grants in order", async () => {
    const wf = bindings();
    const grants = [grant(), grant()];
    const { params, instanceId } = await paramsFor({ grants });
    const { provider, seen } = providerAnswering({});

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(seen.generate[0]?.grants).toEqual(grants);
  });

  it("writes each output into the grant it is handed with and resolves with that grant's storage report", async () => {
    const wf = bindings();
    const grants = [grant(), grant()];
    const { params, instanceId } = await paramsFor({ grants });
    const first = head("png");
    const second = new Uint8Array([...head("png"), 1, 2, 3, 4]);
    const { provider, seen } = providerAnswering({ outputs: [{ bytes: first }, { bytes: second }] });

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(seen.stored[0]).toMatchObject({
      storageKey: grants[0]?.storageKey,
      sha256: await storedHash(grants[0]?.storageKey ?? ""),
      sizeBytes: first.byteLength,
      contentType: "image/png",
    });
    expect(seen.stored[1]).toMatchObject({
      storageKey: grants[1]?.storageKey,
      sha256: await storedHash(grants[1]?.storageKey ?? ""),
      sizeBytes: second.byteLength,
    });
  });

  it("writes into exactly the grant it is handed, whatever position the output had", async () => {
    // The grant, not an index, names the storage key: an output handed with
    // the second grant lands there and the first grant stays empty.
    const wf = bindings();
    const grants = [grant(), grant()];
    const { params, instanceId } = await paramsFor({ grants });
    const bytes = new Uint8Array([...head("png"), 9, 9]);
    const { provider, seen } = providerAnswering({
      outputs: [{ bytes }],
      assign: (outputs, handed) => outputs.flatMap((output): [UpstreamOutput, MiniToolJobOutput][] => {
        const target = handed[1];
        return target === undefined ? [] : [[output, target]];
      }),
    });

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(seen.stored[0]).toMatchObject({ storageKey: grants[1]?.storageKey, sizeBytes: bytes.byteLength });
    expect((await env.BUCKET.head(grants[1]?.storageKey ?? ""))?.size).toBe(bytes.byteLength);
    expect(await env.BUCKET.head(grants[0]?.storageKey ?? "")).toBeNull();
  });

  it("carries the storage reports in grant order when the provider kept fewer outputs than the upstream made", async () => {
    // audio.separate opens two grants; the provider step stores outputs[i]
    // into grants[i] and drops the third (#1564), so the result message holds
    // two reports, the first grant's first.
    const wf = bindings();
    const grants = [grant(), grant()];
    const { params, instanceId } = await paramsFor({ grants });
    const { provider } = providerAnswering({
      outputs: [{ bytes: head("png") }, { bytes: new Uint8Array([...head("png"), 1]) }, { bytes: head("png") }],
    });

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    const outputs = messages()[0]?.body.outputs as { storageKey: string }[];
    expect(outputs.map((o) => o.storageKey)).toEqual(grants.map((g) => g.storageKey));
  });

  it("resolves with the storage report alone, which is what the provider's step caches", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    const { provider, seen } = providerAnswering({});

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    const allowed = new Set(["storageKey", "sha256", "sizeBytes", "contentType", "width", "height", "durationSeconds", "cover"]);
    const report = seen.stored[0] as Record<string, unknown> | undefined;
    expect(report).toBeDefined();
    expect(Object.keys(report ?? {}).filter((key) => !allowed.has(key))).toEqual([]);
  });

  it("stores an output the provider hands over as a link", async () => {
    const wf = bindings();
    const grants = [grant()];
    const { params, instanceId } = await paramsFor({ grants });
    const bytes = head("png");
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(new Response(bytes, { status: 200, headers: { "content-type": "image/png" } })),
    );
    const { provider, seen } = providerAnswering({ outputs: [{ url: "https://cdn.provider.test.example/out.png" }] });

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(seen.stored[0]).toMatchObject({ storageKey: grants[0]?.storageKey, sizeBytes: bytes.byteLength });
    expect(await env.BUCKET.head(grants[0]?.storageKey ?? "")).not.toBeNull();
  });

  it("starts pk_ for an audio output once its bytes are stored", async () => {
    const wf = bindings(SOUND);
    const audio = grant("mp3", "audio/mpeg");
    const { params, instanceId } = await paramsFor({ grants: [audio] });
    const storedAtCreate: boolean[] = [];
    const binding = wf.peaks.binding as { create: (o: unknown) => Promise<unknown>; createBatch: (b: unknown[]) => Promise<unknown> };
    const create = binding.create;
    const createBatch = binding.createBatch;
    binding.create = async (o) => {
      storedAtCreate.push((await env.BUCKET.head(audio.storageKey)) !== null);
      return create(o);
    };
    binding.createBatch = async (b) => {
      storedAtCreate.push((await env.BUCKET.head(audio.storageKey)) !== null);
      return createBatch(b);
    };
    const { provider } = providerAnswering({ outputs: [{ bytes: head("mp3") }] });

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(wf.peaks.created.map((c) => c.id)).toEqual([await expectedInstanceId("pk", audio.storageKey)]);
    expect(wf.peaks.created[0]?.params).toMatchObject({ storageKey: audio.storageKey });
    expect(storedAtCreate).toEqual([true]);
  });

  it("does not start pk_ for a picture", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    const { provider } = providerAnswering({});

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(wf.peaks.created).toEqual([]);
  });

  it("logs a pk_ that cannot be created at error level and still resolves with the report", async () => {
    const wf = bindings(SOUND);
    const audio = grant("mp3", "audio/mpeg");
    const { params, instanceId } = await paramsFor({ grants: [audio] });
    const binding = wf.peaks.binding as { create: unknown; createBatch: unknown };
    binding.create = () => Promise.reject(new Error("Workflows unavailable"));
    binding.createBatch = () => Promise.reject(new Error("Workflows unavailable"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { provider, seen } = providerAnswering({ outputs: [{ bytes: head("mp3") }] });

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(seen.stored[0]).toMatchObject({ storageKey: audio.storageKey });
    const aboutPeaks = logged.mock.calls.filter((call) => /peak/i.test(JSON.stringify(call)) && JSON.stringify(call).includes(audio.storageKey));
    expect(aboutPeaks.length).toBeGreaterThan(0);
    expect(messages()[0]?.body).toMatchObject({ kind: "aigc_result", status: "done" });
  });
});

describe("the result message", () => {
  it("writes announce-id then announce after the provider's steps, keyed on instance id, kind and the random id", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    const { provider } = providerAnswering({});
    const step = new FakeStep();

    await runAigc(wf.env, eventFor(params, instanceId), step as never, provider);

    expect(step.names().filter((name) => name.startsWith("announce"))).toEqual(["announce-id", "announce"]);
    expect(step.names().indexOf("announce-id")).toBeGreaterThan(step.names().indexOf(AIGC_RESTART_STEP));
    const randomId = step.results.get("announce-id#1");
    expect(typeof randomId).toBe("string");
    expect(messages()).toHaveLength(1);
    expect(messages()[0]?.dedupeKey).toBe(`${instanceId}:aigc_result:${randomId as string}`);
  });

  it("carries the reports, dollar costs, pending, servedBy, notice, upstream words, clone changes, warnings and the task's waiter", async () => {
    const wf = bindings();
    const grants = [grant()];
    const { params, instanceId } = await paramsFor({ grants });
    const { provider, seen } = providerAnswering({
      result: {
        costs: [KNOWN_COST],
        passedOverCosts: [{ state: "known", usd: 0.002, source: "price_table" }],
        servedBy: "wavespeed",
        notice: "rig_failed",
        upstreamMessage: "switched after fal timed out",
        clones: [CLONE],
        retiredClones: [RETIRED],
        warnings: [WARNING],
      },
    });

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(messages()[0]?.body).toMatchObject({
      kind: "aigc_result",
      waiter: WAITER,
      objectId: params.taskId,
      source: instanceId,
      status: "done",
      outputs: [seen.stored[0]],
      costs: [KNOWN_COST],
      passedOverCosts: [{ state: "known", usd: 0.002, source: "price_table" }],
      pending: [],
      servedBy: "wavespeed",
      notice: "rig_failed",
      upstreamMessage: "switched after fal timed out",
      clones: [CLONE],
      retiredClones: [RETIRED],
      warnings: [WARNING],
    });
  });

  it("carries costs in dollars as the provider gave them, with no credits worked out on Cloudflare", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    const { provider } = providerAnswering({ result: { costs: [KNOWN_COST] } });

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    const body = messages()[0]?.body ?? {};
    expect(body.costs).toEqual([KNOWN_COST]);
    expect(body).not.toHaveProperty("credits");
  });

  it("carries a failed result with its clone changes and warnings", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    const { provider } = providerAnswering({
      outputs: [],
      result: { status: "failed", upstreamMessage: "content policy", clones: [CLONE], retiredClones: [RETIRED], warnings: [WARNING] },
    });

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(messages()).toHaveLength(1);
    expect(messages()[0]?.body).toMatchObject({
      kind: "aigc_result",
      status: "failed",
      upstreamMessage: "content policy",
      clones: [CLONE],
      retiredClones: [RETIRED],
      warnings: [WARNING],
      waiter: WAITER,
    });
  });

  it("writes one message and does not look costs up when nothing is pending, returning that message body", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    const { provider, seen } = providerAnswering({});

    const output = await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(seen.lookUp).toEqual([]);
    expect(messages()).toHaveLength(1);
    expect(output).toEqual(messages()[0]?.body);
  });
});

describe("provider strings longer than the message allows", () => {
  // The shared message schema caps servedBy at 100, notice at 200,
  // upstreamMessage at 4000 and reason at 200 characters. An upstream's own
  // words can run longer; a message that fails the schema is one the task can
  // never read, so the writer cuts each to its cap.
  const LIMITS = { servedBy: 100, notice: 200, upstreamMessage: 4_000, reason: 200 } as const;
  const long = {
    servedBy: `upstream-${"s".repeat(400)}`,
    notice: `notice-${"n".repeat(800)}`,
    upstreamMessage: `upstream said: ${"u".repeat(12_000)}`,
    reason: `reason-${"r".repeat(800)}`,
  };

  /**
   * Assert each long field was cut to its cap and still begins as the provider wrote it.
   * @param body - A written message body.
   */
  function expectCut(body: Record<string, unknown>): void {
    for (const field of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
      const value = body[field];
      expect(typeof value, field).toBe("string");
      const text = value as string;
      expect(text.length, field).toBeLessThanOrEqual(LIMITS[field]);
      expect(text.length, field).toBeGreaterThan(0);
      expect(long[field].startsWith(text.slice(0, LIMITS[field] - 1)), field).toBe(true);
    }
  }

  it("cuts servedBy, notice, upstreamMessage and reason to the schema's caps, so the result message parses", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    const { provider } = providerAnswering({ outputs: [], result: { status: "failed", ...long } });

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    const body = messages()[0]?.body ?? {};
    expectCut(body);
    expect(completionMessageSchema.safeParse(body).success).toBe(true);
  });

  it("cuts the same fields in the cost message that follows", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    const { provider } = providerAnswering({ result: { pending: [PENDING_LOOKUP], ...long }, lookedUp: [FOUND_COST] });

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    const cost = messages()[1]?.body ?? {};
    expect(cost.kind).toBe("aigc_cost");
    expectCut(cost);
    expect(completionMessageSchema.safeParse(cost).success).toBe(true);
  });
});

describe("the cost message", () => {
  it("writes the result message first, then looks the pending costs up", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    const { provider, seen } = providerAnswering({ result: { pending: [PENDING_LOOKUP] }, lookedUp: [FOUND_COST] });

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(seen.messagesAtLookUp).toBe(1);
    expect(seen.lookUp[0]?.pending).toEqual([PENDING_LOOKUP]);
  });

  it("writes an aigc_cost message carrying the whole result plus lookedUpCosts, under its own random id", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    const { provider } = providerAnswering({
      result: { pending: [PENDING_LOOKUP], clones: [CLONE], servedBy: "fal" },
      lookedUp: [FOUND_COST],
    });
    const step = new FakeStep();

    await runAigc(wf.env, eventFor(params, instanceId), step as never, provider);

    expect(step.names().filter((name) => name.startsWith("announce"))).toEqual([
      "announce-id",
      "announce",
      "announce-id-2",
      "announce-2",
    ]);
    expect(messages().map((m) => m.body.kind)).toEqual(["aigc_result", "aigc_cost"]);
    const { kind: _resultKind, ...result } = messages()[0]?.body ?? {};
    expect(messages()[1]?.body).toMatchObject({ ...result, kind: "aigc_cost", lookedUpCosts: [FOUND_COST] });
    const secondId = step.results.get("announce-id-2#1") as string;
    expect(messages()[1]?.dedupeKey).toBe(`${instanceId}:aigc_cost:${secondId}`);
  });

  it("returns the cost message body, the last one written", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    const { provider } = providerAnswering({ result: { pending: [PENDING_LOOKUP] }, lookedUp: [FOUND_COST] });

    const output = await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(output).toEqual(messages().at(-1)?.body);
    expect(output).toMatchObject({ kind: "aigc_cost" });
  });
});

describe("a restart", () => {
  it("rewrites the same key when announce is retried within the run", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    const { provider } = providerAnswering({});
    announced.mockRejectedValueOnce(new Error("outbox briefly unreachable"));

    await runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, provider);

    expect(messages()).toHaveLength(2);
    expect(messages()[1]?.dedupeKey).toBe(messages()[0]?.dedupeKey);
  });

  it("restarted from the provider's declared step, writes the result under a new random id", async () => {
    // F2 ended/errored row for ai_: the restart route restarts from the
    // provider's step and the random id is made again, so the new message is
    // not held back by an older one still standing in the outbox.
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    const first = new FakeStep();
    await runAigc(wf.env, eventFor(params, instanceId), first as never, providerAnswering({}).provider);
    const keyBefore = messages()[0]?.dedupeKey;
    announced.mockClear();

    const restarted = new FakeStep(first.cacheBefore(AIGC_RESTART_STEP));
    await runAigc(wf.env, eventFor(params, instanceId), restarted as never, providerAnswering({}).provider);

    expect(restarted.call("announce-id")?.cached).toBe(false);
    expect(messages()).toHaveLength(1);
    expect(messages()[0]?.dedupeKey).not.toBe(keyBefore);
    expect(messages()[0]?.dedupeKey.startsWith(`${instanceId}:aigc_result:`)).toBe(true);
  });

  it("errors the instance when the result message cannot be written once retries run out", async () => {
    const wf = bindings();
    const { params, instanceId } = await paramsFor();
    announced.mockRejectedValue(new Error("outbox down"));

    await expect(
      runAigc(wf.env, eventFor(params, instanceId), new FakeStep() as never, providerAnswering({}).provider),
    ).rejects.toThrow();
  });
});
