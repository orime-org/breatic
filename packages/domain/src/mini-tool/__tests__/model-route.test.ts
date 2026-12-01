// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1306 execution design §11.2 route row: a video mini-tool's model calls take the configured upstream the tools'
 * models were measured on, which admission freezes into the run's plan; §12.4 keeps it as the route of every call the
 * deployment pays for.
 */
import { describe, expect, it, vi } from "vitest";
import type * as Core from "@breatic/core";
import { miniToolModelRoute } from "@domain/mini-tool/model-call-admission.js";

const configured = vi.hoisted(() => ({ upstream: undefined as string | undefined }));

vi.mock("@breatic/core", async (importOriginal) => {
  const core = await importOriginal<typeof Core>();
  return {
    ...core,
    getMiniToolsConfig: (): Core.MiniToolsConfig => {
      const shipped = core.getMiniToolsConfig();
      return configured.upstream === undefined ? shipped : { ...shipped, model_upstream: configured.upstream };
    },
  };
});

describe("the route of a video mini-tool's model calls", () => {
  it("is the configured upstream", () => {
    configured.upstream = "configured-upstream";
    expect(miniToolModelRoute()).toEqual({ mode: "upstream", upstream: "configured-upstream" });
  });

  it("is WaveSpeed in the shipped configuration, the upstream every tool model was measured on", () => {
    configured.upstream = undefined;
    expect(miniToolModelRoute()).toEqual({ mode: "upstream", upstream: "wavespeed" });
  });
});
