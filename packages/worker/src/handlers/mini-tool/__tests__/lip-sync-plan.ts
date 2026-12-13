// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The frozen lip-sync run the worker's lip-sync tests start from, in the shape admission stores it (`LipSyncExecution`,
 * inner#2047 execution design §13.4): a 96-frame 25 fps source, one dialogue row per person on its own registered 2 s audio
 * input, row p starting at p seconds, a cut_off timeline as long as the video.
 */
import type { AcceptedMiniToolExecution, LipSyncExecution } from "@breatic/domain";
import { plannedStageJobs } from "@breatic/shared/mini-tools";
import { frozenVersion } from "./frozen-presentation.js";

/** A frozen lip-sync run. */
export type LipSyncPlan = Extract<AcceptedMiniToolExecution, LipSyncExecution>;

/** What a test sets of the run: its identity, its two models and their pairs, its people and its layout. */
export interface LipSyncPlanFields {
  taskId: string; projectId: string; spaceId: string; nodeId: string; model: string; trackingModel: string;
  modelKeys: LipSyncPlan["modelKeys"]; persons: LipSyncPlan["persons"]; layout: LipSyncPlan["layout"];
}

const DRAFT = "70000000-0000-4000-8000-000000000501";
const ANALYSIS = "80000000-0000-4000-8000-000000000501";
const SOURCE_URL = "https://assets.test.invalid/video/source.mp4";

/**
 * The audio input id of a person's row.
 * @param at - The person's place in the run.
 * @returns A UUID.
 */
const audioInputOf = (at: number): string => `a0000000-0000-4000-8000-${String(at + 1).padStart(12, "0")}`;

/**
 * A frozen lip-sync run of these fields.
 * @param fields - What the test sets.
 * @returns The plan.
 */
export function lipSyncPlan(fields: LipSyncPlanFields): LipSyncPlan {
  const version = frozenVersion();
  const { display } = version;
  const seconds = (display.frameCount * display.fps.denominator) / display.fps.numerator;
  const mediaInfo = { width: display.width, height: display.height, duration: seconds, mimeType: "video/mp4" };
  const rows = fields.persons.map((person, at) => ({ dialogueId: `d0000000-0000-4000-8000-${String(at + 1).padStart(12, "0")}`, personId: person.personId,
    audioInputId: audioInputOf(at), startTime: at }));
  return {
    schemaVersion: 1, tool: "video.lip-sync", taskId: fields.taskId, projectId: fields.projectId, spaceId: fields.spaceId, targetNodeIds: [fields.nodeId],
    binding: { assetId: "90000000-0000-4000-8000-000000000501", contentHash: version.sourceFingerprint, canonicalURL: SOURCE_URL, kind: "video", mediaInfo },
    sourceKey: "video/source.mp4",
    draft: { version: 1, draftId: DRAFT, revision: "71000000-0000-4000-8000-000000000501", source: { nodeId: "60000000-0000-4000-8000-000000000501", canonicalURL: SOURCE_URL, mediaInfo },
      inputs: rows.map((row) => ({ inputId: row.audioInputId, url: `https://assets.test.invalid/audio/${row.audioInputId}.m4a`, mediaInfo: { duration: 2, mimeType: "audio/mp4" } })),
      params: { anchor: fields.persons[0]!.anchor, dialogues: rows.map((row) => ({ ...row, analysisRunId: ANALYSIS })), syncMode: "cut_off", modelId: fields.model } },
    analysisRefs: [{ version: 1, draftId: DRAFT, analysisRunId: ANALYSIS, inputFingerprint: "a".repeat(64), toolId: "video.lip-sync", kind: "people" }],
    outputs: [{ outputIndex: 0, nodeId: fields.nodeId, recipe: { kind: "lip-sync" } }],
    model: fields.model, credits: 10, requestFingerprint: "c".repeat(64), planFingerprint: "d".repeat(64), chargeTo: "user",
    presentationRef: { source: { toolInputId: version.toolInputId, planSha256: version.planSha256 } }, presentations: { source: version }, versionIds: { source: version.versionId },
    modelKeys: fields.modelKeys, timeline: { duration: seconds, videoDuration: seconds, syncMode: "cut_off" }, usedRange: { start: 0, end: display.frameCount },
    dialogues: rows.map((row) => ({ ...row, duration: 2 })), persons: fields.persons, tracking: { model: fields.trackingModel }, cropSize: 512, faceFeather: 0.5,
    faceProfile: { id: "face-detector", version: "1", weightsHash: null, params: { threshold: 0.5 } },
    layout: fields.layout, stageJobs: plannedStageJobs(fields.layout),
    container: { containerClass: "MiniToolContainerStd4", precheckSeconds: 300, size: { instance_type: "standard-4", vcpu: 4, memory_gib: 12, disk_gb: 20 },
      prices: { vcpu_second_usd: 0.00002, memory_gib_second_usd: 0.0000025, disk_gb_second_usd: 0.00000007 },
      limits: { probeStdoutBytes: 1, analysisStdoutBytes: 1, stderrTailBytes: 1 }, startSeconds: 3, encode: { crf: 18, preset: "fast" }, chunkRetries: 1,
      rawDiskBytes: 1_000_000_000 },
  };
}
