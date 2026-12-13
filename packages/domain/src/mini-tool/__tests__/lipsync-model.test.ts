// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2403: lip-sync runs only on the configured model; the draft's `params.modelId` from the old model picker is
 * ignored, and a deployment without lip-sync still refuses with 400.
 */
import { describe, expect, it } from "vitest";
import { getMiniToolsConfig } from "@breatic/core";
import { t } from "@breatic/shared";
import { lipSyncModel, type LipSyncRequest, type LipSyncSettings } from "../lipsync-admission.js";

/**
 * A lip-sync request whose draft names a model and has no dialogue rows.
 * @param modelId - The draft's model, absent when the draft names none.
 * @returns The request.
 */
function requestNaming(modelId: string | undefined): LipSyncRequest {
  return { draft: { params: { dialogues: [], ...(modelId === undefined ? {} : { modelId }) } } } as unknown as LipSyncRequest;
}

/**
 * The shipped lip-sync execution.
 * @returns The settings.
 * @throws {Error} When config/mini-tools.yaml offers no lip-sync.
 */
function shipped(): LipSyncSettings {
  const settings = getMiniToolsConfig().executions["video.lip-sync"];
  if (settings === undefined) throw new Error("config/mini-tools.yaml offers no video.lip-sync execution");
  return settings;
}

describe("lipSyncModel", () => {
  it.each([undefined, "sync-lipsync-3", "veed-lipsync", "not-a-model"])("runs on sync-lipsync-3 whatever the draft names (%s)", (modelId) => {
    expect(lipSyncModel(requestNaming(modelId), shipped()).model).toEqual({ name: "sync-lipsync-3", crop_size: 512 });
  });

  it("refuses with 400 where the deployment offers no lip-sync", () => {
    expect(() => lipSyncModel(requestNaming(undefined), undefined)).toThrow(expect.objectContaining({ statusCode: 400, message: t("server.mini_tool.lipSyncModelUnavailable") }));
    // inner#2403: there is no other model to choose, so the message does not ask for one.
    expect(t("server.mini_tool.lipSyncModelUnavailable")).not.toMatch(/another model/i);
  });
});
