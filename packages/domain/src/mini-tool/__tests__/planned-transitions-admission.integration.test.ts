// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Transitions admission in domain (inner#2047 execution design §13.5 受理, 类型与时长 and 入点与出点 rows, §13.8 domain row;
 * frames-split §7.11 fresh row, §7.15 execution row, §5.4 派发 row; restore DD transitions domain rows TransitionsExecution,
 * containerPolicy, prepareTransitions and claimPrepared):
 *
 * - `presentation_ref`, and the plan's `presentationRef`, `presentations` and `versionIds`, are maps keyed by each input's
 *   id; a single-input tool keeps its one `source` entry.
 * - Admission pins both clips' tool sources for the run, one execution pin per input.
 * - Encode chunks and the stitch freeze the standard-4 policy, the overlap window the `MiniToolContainerGl` policy with that
 *   class's own size and the frozen prices; the window's GL render work is part of the container quote.
 * - The transition length is bounded by the panel's own rule (at most half the shorter clip); a clip shorter than one output
 *   frame is refused.
 *
 * Each clip's in and out are frame numbers on that clip's own grid; the transition length is seconds (§13.5). Real
 * PostgreSQL; the shipped configuration, changed per case only where a case says; the ingest snapshots of the selected
 * versions are faked as in planned-video-payer-keys.integration.test.ts; nothing reaches an upstream.
 */
import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import type * as core from "@breatic/core";
import { ValidationError, createPgClient, getStorageAdapter, initCore, loadLocales, type MiniToolsConfig } from "@breatic/core";
import type * as shared from "@breatic/shared";
import type { MiniToolPlannedRequest } from "@breatic/shared/mini-tools";
import { acceptMiniToolExecution, quoteMiniToolExecution, type AcceptedMiniToolExecution } from "@domain/index.js";
import { seedStudioFixture } from "../../../../server/src/__tests__/integration/studio-credit-fixtures.js";
import { REMOVAL_PLAN, presentedSource, type PresentedOptions, type ToolInputRef } from "../../../../server/src/__tests__/integration/presentation-fixtures.js";

const outside = vi.hoisted(() => ({ snapshots: new Map<string, unknown>(), config: vi.fn() }));
vi.mock("@breatic/core", async (original) => ({ ...await original<typeof core>(), getMiniToolsConfig: outside.config }));
vi.mock("@breatic/shared", async (original) => ({
  ...await original<typeof shared>(),
  videoPresentationAtIngest: vi.fn(async (_url: string, _secret: string, input: { action: string; storageKey: string }): Promise<unknown> => {
    const snapshot = outside.snapshots.get(input.storageKey);
    if (!snapshot) throw new Error("Unseeded external presentation snapshot");
    return structuredClone(snapshot);
  }),
}));

type Transition = { kind: "cut" | "fade" | "wipeLeft" | "wipeRight"; duration: number };
interface Clip { clipId: string; inputId: string; in: number; out: number; transition: Transition }
interface Media { width: number; height: number; duration: number; mimeType: string }
interface Body {
  tool: "video.transitions"; project_id: string; space_id: string; run_id: string;
  draft: { version: 1; draftId: string; revision: string; source: { nodeId: string; canonicalURL: string; mediaInfo: Media };
    inputs: { inputId: string; url: string; mediaInfo: Media; sourceNodeId: string }[]; params: { clips: Clip[] } };
  analysis_refs: []; presentation_ref: Record<string, ToolInputRef>;
  outputs: { outputIndex: number; nodeId: string; recipe: { kind: "transitions" } }[];
}
interface Fixture { userId: string; projectId: string; body: Body; current: string; picked: string }
/** A frozen container policy as the plan stores it. */
interface Policy { containerClass: string; precheckSeconds: number; size: unknown; prices: unknown }
/** The transitions-specific plan fields these cases read (restore DD TransitionsExecution row). */
interface TransitionsPlan {
  presentationRef: Record<string, ToolInputRef>; presentations: Record<string, { versionId: string; toolInputId: string }>; versionIds: Record<string, string>;
  container: Policy; windowContainer: Policy;
}

/** presentation-fixtures: 1011 frames at 200 fps, display duration 5.055 s. */
const MEDIA: Media = { width: 960, height: 540, duration: 5.055, mimeType: "video/mp4" };
const FADE: Transition = { kind: "fade", duration: 0.5 };
const CUT: Transition = { kind: "cut", duration: 0 };
/** The same 960×540 source on a 25 fps grid: 126 frames, 5.04 s. */
const AT_25: PresentedOptions = { plan: { ...REMOVAL_PLAN, grid: { ...REMOVAL_PLAN.grid, fps: { numerator: 25, denominator: 1 } } }, display: { frameCount: 126, realFrameCount: 126 }, duration: 5.04 };

let pg: ReturnType<typeof createPgClient>;
let publicUrl: (key: string) => string;
let base: MiniToolsConfig;
let settings: MiniToolsConfig;

beforeAll(async () => {
  initCore({ ...process.env, PAYMENT_ENABLED: "false", CREDIT_MULTIPLIER: "1", UPLOAD_BASE_URL: "https://assets.example.test" });
  loadLocales();
  const actual = await vi.importActual<typeof core>("@breatic/core");
  base = structuredClone(actual.getMiniToolsConfig());
  pg = createPgClient(inject("DATABASE_URL"), { name: "planned-transitions-admission", max: 6 });
  const storage = await getStorageAdapter();
  publicUrl = storage.publicUrl.bind(storage);
});
beforeEach(() => {
  settings = structuredClone(base);
  outside.config.mockImplementation(() => settings);
});
afterAll(async () => { await pg.end(); initCore(process.env); });

/**
 * Register one video in the Studio and declare its selected, ready tool input.
 * @param f - The Studio and its user.
 * @param f.studioId - The Studio.
 * @param f.userId - The producer.
 * @param options - Its selected plan; the 200 fps fixture by default.
 * @returns Its public URL and tool-input ref.
 */
async function registered(f: { studioId: string; userId: string }, options: PresentedOptions = {}): Promise<{ url: string; ref: ToolInputRef }> {
  const id = crypto.randomUUID(); const key = `video/transitions-admission/${id}.mp4`; const hash = crypto.randomBytes(32).toString("hex");
  await pg`INSERT INTO studio_assets (id,studio_id,content_hash,storage_key,file_url,size_bytes,mime_type,kind,source,produced_by_user_id,width,height,duration_seconds)
    VALUES (${id},${f.studioId},${hash},${key},${publicUrl(key)},4096,'video/mp4','video','upload',${f.userId},960,540,${options.duration ?? MEDIA.duration})`;
  const source = await presentedSource(hash, key, publicUrl, options);
  outside.snapshots.set(key, source.snapshot);
  return { url: publicUrl(key), ref: source.presentationRef.source };
}

/**
 * An owner, the host node's current video and one picked video, and a request playing the current video's frames
 * [0, currentOut), then the transition, then the picked video's frames [0, pickedOut); in and out are frames of each
 * clip's own grid (§13.5).
 * @param transition - The transition between the clips.
 * @param timing - Each clip's out frame and selected plan.
 * @param timing.currentOut - The current video's out frame.
 * @param timing.pickedOut - The picked video's out frame.
 * @param timing.current - The current video's plan.
 * @param timing.picked - The picked video's plan.
 * @returns The fixture.
 */
async function seed(transition: Transition = FADE, timing: { currentOut: number; pickedOut: number; current?: PresentedOptions; picked?: PresentedOptions } = { currentOut: 800, pickedOut: 800 }): Promise<Fixture> {
  const { userId, studioId, projectId } = await seedStudioFixture(pg, "transitions-admission");
  await pg`INSERT INTO project_members (project_id,user_id,role) VALUES (${projectId},${userId},'owner')`;
  const host = crypto.randomUUID(); const current = crypto.randomUUID(); const picked = crypto.randomUUID();
  const a = await registered({ studioId, userId }, timing.current); const b = await registered({ studioId, userId }, timing.picked);
  const mediaA = { ...MEDIA, duration: timing.current?.duration ?? MEDIA.duration }; const mediaB = { ...MEDIA, duration: timing.picked?.duration ?? MEDIA.duration };
  const body: Body = { tool: "video.transitions", project_id: projectId, space_id: crypto.randomUUID(), run_id: crypto.randomUUID(),
    draft: { version: 1, draftId: crypto.randomUUID(), revision: crypto.randomUUID(), source: { nodeId: host, canonicalURL: a.url, mediaInfo: mediaA },
      inputs: [{ inputId: current, url: a.url, mediaInfo: mediaA, sourceNodeId: host }, { inputId: picked, url: b.url, mediaInfo: mediaB, sourceNodeId: crypto.randomUUID() }],
      params: { clips: [{ clipId: crypto.randomUUID(), inputId: current, in: 0, out: timing.currentOut, transition }, { clipId: crypto.randomUUID(), inputId: picked, in: 0, out: timing.pickedOut, transition: CUT }] } },
    analysis_refs: [], presentation_ref: { [current]: a.ref, [picked]: b.ref },
    outputs: [{ outputIndex: 0, nodeId: crypto.randomUUID(), recipe: { kind: "transitions" } }] };
  return { userId, projectId, body, current, picked };
}

/**
 * A copy of the request on a fresh run id and destination.
 * @param body - The request.
 * @returns The copy.
 */
function fresh(body: Body): Body {
  const copy = structuredClone(body);
  copy.run_id = crypto.randomUUID();
  copy.outputs = copy.outputs.map((output) => ({ ...output, nodeId: crypto.randomUUID() }));
  return copy;
}

/**
 * Admit a request with a hold that records what it is asked to hold.
 * @param f - The fixture.
 * @param body - The request.
 * @returns What was held and the frozen plan.
 */
async function admit(f: Fixture, body: Body = f.body): Promise<{ held: number | null; accepted: AcceptedMiniToolExecution & TransitionsPlan }> {
  let held: number | null = null; let accepted: AcceptedMiniToolExecution | undefined;
  await acceptMiniToolExecution(body as unknown as MiniToolPlannedRequest, f.userId, async (plan) => { accepted = plan; return "pending"; }, async (_taskId, credits) => { held = credits; });
  if (accepted === undefined) throw new Error("Admission did not start the run");
  return { held, accepted: accepted as AcceptedMiniToolExecution & TransitionsPlan };
}

/**
 * Refuse a request: the error admission throws, with no task row and no pin left behind.
 * @param f - The fixture.
 * @param body - The request.
 * @returns The error.
 */
async function refusal(f: Fixture, body: Body = f.body): Promise<unknown> {
  const error: unknown = await acceptMiniToolExecution(body as unknown as MiniToolPlannedRequest, f.userId, async () => "pending", async () => undefined)
    .then(() => null, (reason: unknown) => reason);
  expect(error).not.toBeNull();
  const [row] = await pg<{ tasks: number; pins: number }[]>`SELECT (SELECT count(*)::int FROM tasks WHERE id=${body.run_id}) AS tasks,
    (SELECT count(*)::int FROM presentation_pins WHERE holder_id=${body.run_id} AND deleted_at IS NULL) AS pins`;
  expect(row).toEqual({ tasks: 0, pins: 0 });
  return error;
}

describe("transitions admission names each input's tool input (§13.5 受理 row)", () => {
  it("TA01 freezes presentationRef, presentations and versionIds keyed by the two input ids", async () => {
    const f = await seed();
    const { accepted } = await admit(f);
    expect(accepted.presentationRef).toEqual(f.body.presentation_ref);
    expect(Object.keys(accepted.presentations).sort()).toEqual([f.current, f.picked].sort());
    expect(Object.keys(accepted.versionIds).sort()).toEqual([f.current, f.picked].sort());
    for (const id of [f.current, f.picked]) {
      expect(accepted.presentations[id]!.toolInputId).toBe(f.body.presentation_ref[id]!.toolInputId);
      expect(accepted.versionIds[id]).toBe(accepted.presentations[id]!.versionId);
    }
  });

  it("TA02 refuses a presentation_ref that misses one of the inputs", async () => {
    const f = await seed();
    await admit(f, fresh(f.body));
    const missing = fresh(f.body);
    missing.presentation_ref = { [f.current]: f.body.presentation_ref[f.current]! };
    await refusal(f, missing);
  });
});

describe("transitions admission pins both clips (§13.5 受理 row; frames-split §7.15 execution row)", () => {
  it("TP01 takes one live execution pin per input's tool source, in the admission", async () => {
    const f = await seed();
    await admit(f);
    const pins = await pg<{ tool_input_id: string }[]>`SELECT tool_input_id FROM presentation_pins
      WHERE holder_kind='execution' AND holder_id=${f.body.run_id} AND deleted_at IS NULL ORDER BY tool_input_id`;
    expect(pins.map((pin) => pin.tool_input_id)).toEqual([f.body.presentation_ref[f.current]!.toolInputId, f.body.presentation_ref[f.picked]!.toolInputId].sort());
  });
});

describe("the GL window class is a frozen policy priced by containerCredits (§13.5 受理 and GL 容器类 rows)", () => {
  it("TG01 freezes standard-4 for encode chunks and the stitch, and MiniToolContainerGl with its own size and the frozen prices for the window", async () => {
    const f = await seed();
    const { accepted } = await admit(f);
    const gl = settings.classes.MiniToolContainerGl;
    expect(gl).toBeDefined();
    expect(accepted.container).toMatchObject({ containerClass: "MiniToolContainerStd4", size: settings.classes.MiniToolContainerStd4, prices: settings.prices });
    expect(accepted.windowContainer).toMatchObject({ containerClass: "MiniToolContainerGl", size: gl, prices: settings.prices });
  });

  it("TG02 a slower GL render raises a fade's quote and hold, and leaves a Cut's unchanged", async () => {
    // Room for any chunking, so only the GL rate differs between the two quotes.
    settings.encoding.max_parallel_chunks = 1000;
    const outputPixels = 960 * 540;
    const quoteAt = async (transition: Transition, renderSecondsPerFrame: number): Promise<{ quoted: number; held: number | null }> => {
      Reflect.set(settings.classes.MiniToolContainerGl!, "render_pixels_per_second", outputPixels / renderSecondsPerFrame);
      const f = await seed(transition);
      const quoted = (await quoteMiniToolExecution(f.body as unknown as MiniToolPlannedRequest, f.userId)).credits;
      const { held } = await admit(f);
      return { quoted, held };
    };
    // A 0.5 s fade at 200 fps is a 100-frame window: 1e-6 s against 5 s a frame is 500 s of render, over the 300 s floor.
    const fast = await quoteAt(FADE, 1e-6);
    const slow = await quoteAt(FADE, 5);
    expect(slow.quoted).toBeGreaterThan(fast.quoted);
    expect(fast.held).toBe(fast.quoted);
    expect(slow.held).toBe(slow.quoted);
    const cutFast = await quoteAt(CUT, 1e-6);
    const cutSlow = await quoteAt(CUT, 5);
    expect(cutSlow.quoted).toBe(cutFast.quoted);
  });
});

describe("transition length bounds (§13.5 类型与时长 row)", () => {
  it("TD01 refuses a 1.9 s fade over two 2 s clips and admits the 1 s fade at half the shorter clip", async () => {
    const over = await seed({ kind: "fade", duration: 1.9 }, { currentOut: 400, pickedOut: 400 });
    expect(await refusal(over)).toBeInstanceOf(ValidationError);
    await admit(await seed({ kind: "fade", duration: 1 }, { currentOut: 400, pickedOut: 400 }));
  });

  it("TD02 refuses a later clip shorter than one frame of the output grid, and admits it two output frames long", async () => {
    // The output grid is the earlier clip's 25 fps; one 200 fps frame of the later clip (5 ms) shows on no 40 ms output frame.
    const short = await seed(CUT, { currentOut: 100, pickedOut: 1, current: AT_25 });
    await refusal(short);
    await admit(await seed(CUT, { currentOut: 100, pickedOut: 16, current: AT_25 }));
  });

  it("TD03 admits a later clip whose rate differs and whose In point is not 0, with in and out on its own grid", async () => {
    // The 200 fps later clip from frame 200 (1 s) to frame 1000 (5 s) after 4 s of the 25 fps earlier clip.
    const f = await seed(FADE, { currentOut: 100, pickedOut: 1000, current: AT_25 });
    f.body.draft.params.clips[1]!.in = 200;
    const { accepted } = await admit(f);
    expect(Object.keys(accepted.presentations).sort()).toEqual([f.current, f.picked].sort());
  });
});
