// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * T34 (inner#1006 §4.3): what the up_ instance of a transfer upload is
 * handed. A transfer has no media to read, so its run says `deferMediaRead:
 * false` without ever consulting `readsMediaAtFinish`. The up_ Workflow reads
 * `true` as "send the first message, then read media and send an
 * `upload_media` message" (inner#2072); a transfer's finish reads nothing (the
 * Worker's media read answers `not_media` for its type), so no second media
 * step and no `upload_media` message runs for it. An ordinary upload
 * (`assetSource: null`) still asks `readsMediaAtFinish` exactly once.
 *
 * That a transfer writes no asset row once the Worker has stored it is pinned
 * in `settle-measured-upload.test.ts`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as mediaReadModule from "@domain/asset/media-read.service.js";

const KEY = "transfer/2026-10-24/1_00000000-0000-4000-8000-000000000001.transfer";

const readsMediaAtFinish = vi.hoisted(() => vi.fn());

vi.mock("@domain/asset/media-read.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof mediaReadModule>();
  readsMediaAtFinish.mockImplementation(real.readsMediaAtFinish);
  return { ...real, readsMediaAtFinish };
});

const { uploadFinishRun } = await import("@domain/asset/upload-finish.service.js");
const { instanceRunFor } = await import("@domain/asset/asset.service.js");
const realMediaRead = await import("@domain/asset/media-read.service.js");

beforeEach(() => {
  readsMediaAtFinish.mockClear();
});

describe("T34 the run of a transfer upload's up_ instance", () => {
  it("asks for no deferred media read, and so no upload_media message, without asking readsMediaAtFinish", () => {
    const run = uploadFinishRun(KEY, "transfer");

    expect(readsMediaAtFinish).toHaveBeenCalledTimes(0);
    expect(run.deferMediaRead).toBe(false);
    const expectedRun = instanceRunFor(KEY);
    expect(run.coverKey).toBe(expectedRun.coverKey);
    expect(run.limits).toEqual(expectedRun.limits);
  });

  it("still asks readsMediaAtFinish exactly once for an ordinary upload", () => {
    const run = uploadFinishRun("image/2026-10-24/1_a.png", null);

    expect(readsMediaAtFinish).toHaveBeenCalledTimes(1);
    expect(readsMediaAtFinish).toHaveBeenCalledWith(null);
    expect(run.deferMediaRead).toBe(false);
  });

  it("does not let readsMediaAtFinish take transfer", () => {
    // @ts-expect-error -- the parameter is StudioAssetEntity["source"] | null, which never holds "transfer".
    expect(realMediaRead.readsMediaAtFinish("transfer")).toBe(true);
  });
});
