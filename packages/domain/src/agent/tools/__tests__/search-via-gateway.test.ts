// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where the two search tools send a search (inner#2460).
 *
 * The gateway's search endpoint takes official keys only, and a self-hosted
 * deployment's gateway key is refused there; so a deployment declares that
 * its gateway key may search with ORIME_SEARCH_ENABLED, as it declares
 * bring-your-own-key with BYOK_ENABLED. With the switch on and the gateway
 * routing the deployment's model calls, search goes there too; otherwise a
 * Brave key goes straight to Brave; with neither the tools are not offered.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as sharedModule from "@breatic/shared";
import type * as coreModule from "@breatic/core";

const httpRequestMock = vi.fn();

vi.mock("@breatic/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof sharedModule>();
  return { ...actual, httpRequest: (...args: unknown[]) => httpRequestMock(...args) };
});

/** The deployment's settings, per test. */
const deployment: { braveKey: string; searchEnabled: boolean; gatewayKey: string | undefined } = { braveKey: "", searchEnabled: false, gatewayKey: undefined };

vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<typeof coreModule>();
  return {
    ...actual,
    env: new Proxy(actual.env, {
      get: (target, prop: string) =>
        prop === "BRAVE_SEARCH_API_KEY" ? deployment.braveKey
          : prop === "ORIME_SEARCH_ENABLED" ? deployment.searchEnabled
            : Reflect.get(target, prop),
    }),
  };
});

vi.mock("@domain/provider/instance.js", () => ({
  provider: () => ({
    config: {
      exclusive: { upstream: "orime" },
      upstreams: { orime: { kind: "orime", base_url: "https://token.orime.ai/v1", key_env: "ORIME_API_KEY", exclusive: true } },
    },
    deploymentKeys: { owner: "deployment", keyOf: (upstream: string) => (upstream === "orime" ? deployment.gatewayKey : undefined) },
  }),
}));

vi.stubGlobal("fetch", () => {
  throw new Error("a real fetch escaped: search must go through httpRequest");
});

import { searchRoute } from "@domain/agent/tools/brave.js";
import { makeSearchTools } from "@domain/agent/tools/web-search.js";
import { imageSearch } from "@domain/agent/tools/image-search.js";
import { buildToolSet } from "@domain/agent/tools/index.js";
import { toolOptions, usageSpy } from "@domain/agent/__tests__/helpers/usage-spy.js";

const grounding = (headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify({ grounding: { generic: [{ url: "https://a.example", title: "A", snippets: ["s"] }] } }), {
    status: 200, headers: { "content-type": "application/json", ...headers },
  });
const images = (headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify({ results: [{ title: "Cat", url: "https://p.example", source: "p.example", thumbnail: { src: "https://imgs.search.brave.com/t.jpg" }, properties: { url: "https://p.example/c.jpg", width: 10, height: 10 } }] }), {
    status: 200, headers: { "content-type": "application/json", ...headers },
  });

async function webSearch(recorder = usageSpy().recorder) {
  const execute = makeSearchTools().web_search.execute;
  if (execute === undefined) throw new Error("web_search has no execute");
  return execute({ query: "breatic", count: 5 }, toolOptions({}, recorder) as never);
}
async function searchImages(recorder = usageSpy().recorder) {
  if (imageSearch.execute === undefined) throw new Error("image search has no execute");
  return imageSearch.execute({ query: "cat", count: 8 }, toolOptions({}, recorder) as never);
}

beforeEach(() => {
  deployment.braveKey = "";
  deployment.searchEnabled = false;
  deployment.gatewayKey = undefined;
  httpRequestMock.mockReset();
});

describe("searchRoute", () => {
  it("goes to the gateway with its key when the switch is on and the gateway routes the deployment's calls", () => {
    deployment.searchEnabled = true;
    deployment.gatewayKey = "og-official";
    deployment.braveKey = "brave-key";
    expect(searchRoute()).toEqual({ base: "https://token.orime.ai/v1/brave", headers: { Authorization: "Bearer og-official" }, provider: "orime", viaGateway: true });
  });

  it("goes straight to Brave when the switch is off, even with a gateway key", () => {
    deployment.gatewayKey = "og-self-hosted";
    deployment.braveKey = "brave-key";
    expect(searchRoute()).toEqual({ base: "https://api.search.brave.com", headers: { "X-Subscription-Token": "brave-key" }, provider: "brave", viaGateway: false });
  });

  it("goes straight to Brave when the switch is on but no gateway key is set", () => {
    deployment.searchEnabled = true;
    deployment.braveKey = "brave-key";
    expect(searchRoute()?.provider).toBe("brave");
  });

  it("has no route with neither, or with only a gateway key and the switch off", () => {
    expect(searchRoute()).toBeNull();
    deployment.gatewayKey = "og-self-hosted";
    expect(searchRoute()).toBeNull();
  });
});

describe("the tools on the gateway", () => {
  beforeEach(() => {
    deployment.searchEnabled = true;
    deployment.gatewayKey = "og-official";
  });

  it("sends web_search to the gateway's Brave path with the gateway key and no Brave key", async () => {
    httpRequestMock.mockImplementation(async () => grounding({ "x-orime-cost": "0.0123" }));
    await webSearch();
    const [url, init] = httpRequestMock.mock.calls[0] as [string, { headers: Record<string, string>; redirect: string }];
    expect(url.startsWith("https://token.orime.ai/v1/brave/res/v1/llm/context?")).toBe(true);
    expect(new URL(url).searchParams.get("q")).toBe("breatic");
    expect(init).toStrictEqual({ headers: { Accept: "application/json", Authorization: "Bearer og-official" }, redirect: "manual" });
  });

  it("records the gateway's charge from X-Orime-Cost under the gateway", async () => {
    httpRequestMock.mockImplementation(async () => grounding({ "x-orime-cost": "0.0123" }));
    const spy = usageSpy();
    await webSearch(spy.recorder);
    expect(spy.serviceCalls).toEqual([
      { source: "tool:web_search", service: "brave_web_search", provider: "orime", requests: 1, costUsd: 0.0123, costSource: "provider" },
    ]);
  });

  it("prices a gateway search from the table when the charge is missing or unreadable", async () => {
    const answers: Record<string, string>[] = [{}, { "x-orime-cost": "lots" }, { "x-orime-cost": "-1" }];
    for (const headers of answers) {
      httpRequestMock.mockImplementation(async () => grounding(headers));
      const spy = usageSpy();
      await webSearch(spy.recorder);
      expect(spy.serviceCalls).toEqual([{ source: "tool:web_search", service: "brave_web_search", provider: "orime", requests: 1 }]);
    }
  });

  it("sends the image search the same way and records its charge", async () => {
    httpRequestMock.mockImplementation(async () => images({ "x-orime-cost": "0.0123" }));
    const spy = usageSpy();
    await searchImages(spy.recorder);
    const [url, init] = httpRequestMock.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(url.startsWith("https://token.orime.ai/v1/brave/res/v1/images/search?")).toBe(true);
    expect(init.headers).toStrictEqual({ Accept: "application/json", Authorization: "Bearer og-official" });
    expect(spy.serviceCalls).toEqual([
      { source: "tool:search_images", service: "brave_image_search", provider: "orime", requests: 1, costUsd: 0.0123, costSource: "provider" },
    ]);
  });
});

describe("which deployments offer the search tools", () => {
  it("offers both with the switch on and only a gateway key", () => {
    deployment.searchEnabled = true;
    deployment.gatewayKey = "og-official";
    expect(Object.keys(buildToolSet(["web_search", "search_images"])).sort()).toEqual(["search_images", "web_search"]);
  });

  it("offers neither with only a gateway key and the switch off", () => {
    deployment.gatewayKey = "og-self-hosted";
    expect(buildToolSet(["web_search", "search_images"])).toEqual({});
  });
});
