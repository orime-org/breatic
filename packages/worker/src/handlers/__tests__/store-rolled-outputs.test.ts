// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Storing a picture turned half way round, and one that only feeds the task's next call (inner#1696). */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as domainModule from "@breatic/domain";
import type { HalfWidthRoll } from "@breatic/shared";

const h = vi.hoisted(() => ({
  aigcOutputState: vi.fn(),
  openAigcOutputs: vi.fn(async () => [{ storageKey: "image/1.png", contentType: "image/png" }]),
  startAigcOutputFetch: vi.fn(async () => undefined),
  startAigcOutputUpload: vi.fn(async () => undefined),
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  env: {},
  getStorageAdapter: async () => ({ keyFromUrl: () => null }),
  getNodeTaskConfig: () => ({ final_check_lead_ms: 1_000 }),
}));
vi.mock("@breatic/domain", async (importOriginal) => ({ ...(await importOriginal<typeof domainModule>()), ...h }));

import { storeOutputsAtIngest, type OutputsToStore } from "@worker/handlers/aigc/store-outputs.js";

const KIND = { taskType: "image", ext: ".png", contentType: "image/png" };
const STORE: OutputsToStore = {
  taskId: "task-1",
  projectId: "proj-1",
  userId: "user-1",
  deadlineAt: Date.now() + 60_000,
  waiter: { queue: "tasks", jobId: "job-1" },
  outputs: [{ url: "https://vendor.example/out.png" }],
  kinds: [KIND],
  grants: undefined,
  recordGrants: async () => undefined,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.aigcOutputState.mockResolvedValue({ state: "pending" });
});

describe("storing a picture turned half way round", () => {
  it.each<[HalfWidthRoll]>([[true], [{ repairOf: "image/0_upright.png" }]])("asks for the roll of a link and of inline bytes: %j", async (rollHalfWidth) => {
    await storeOutputsAtIngest({ ...STORE, rollHalfWidth });
    await storeOutputsAtIngest({ ...STORE, rollHalfWidth, outputs: [{ inline: true, contentType: "image/png" }], inline: [new Blob(["x"])] });

    expect(h.startAigcOutputFetch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ rollHalfWidth }), "https://vendor.example/out.png");
    expect(h.startAigcOutputUpload).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ rollHalfWidth }), expect.any(Blob));
  });

  it("asks for no roll of any other output", async () => {
    await storeOutputsAtIngest(STORE);

    expect(h.startAigcOutputFetch).toHaveBeenCalledExactlyOnceWith(expect.not.objectContaining({ rollHalfWidth: expect.anything() }), expect.anything());
  });

  it("opens an intermediate as one and answers it, once stored, as the address of its turned copy", async () => {
    h.aigcOutputState.mockResolvedValue({ state: "intermediate", url: "https://cdn/image/1_upright.png" });

    const standing = await storeOutputsAtIngest({ ...STORE, kinds: [{ ...KIND, intermediate: true }], rollHalfWidth: true });

    expect(h.openAigcOutputs).toHaveBeenCalledWith(expect.objectContaining({ outputs: [{ ...KIND, intermediate: true }] }));
    expect(standing).toEqual({ state: "stored", outputs: [{ url: "https://cdn/image/1_upright.png" }] });
  });
});
