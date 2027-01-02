// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 execution design §12.4 "账号自己的 key" row, admission check: `admitModelCall` takes the run's keys and hands
 * `accountKeys(keys.media)` and the route `runRoute` gives to `servability`, `inputRefusalFor` and `estimateModelCredits`.
 * The route is the payer's `keys.media.route` when the payer's key pays, the frozen WaveSpeed route (§11.2) otherwise; a
 * 503 is answered only when neither the deployment nor the payer has a usable key, which `servability` decides on the
 * key set it is handed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as catalogModule from "@domain/model-catalog/model-catalog.js";
import { loadLocales } from "@breatic/core";
import type { KeySet } from "@breatic/provider";
import type { ResolvedKeys } from "@domain/provider/provider-keys.js";
import { admitModelCall } from "@domain/mini-tool/model-call-admission.js";

const catalog = vi.hoisted(() => ({
  findCatalogEntry: vi.fn(), servability: vi.fn(), inputRefusalFor: vi.fn(), estimateModelCredits: vi.fn(),
}));
vi.mock("@domain/model-catalog/model-catalog.js", async (original) => ({ ...await original<typeof catalogModule>(), ...catalog }));

const MODEL = "bria-fibo-video-background-remover";
const INPUT = { params: {}, durations: { video: [5.055] }, sources: ["video"] };
const WAVESPEED = { mode: "upstream", upstream: "wavespeed" } as const;
const DEPLOYMENT_KEYS: KeySet = { owner: "deployment", keyOf: () => undefined };
const ACCOUNT_KEYS: KeySet = { owner: "account", keyOf: (upstream) => (upstream === "wavespeed" ? "payer-key" : undefined) };

/** The run's keys on the deployment's keys. @returns Them. */
function onDeployment(): { media: ResolvedKeys } {
  return { media: { keys: DEPLOYMENT_KEYS, route: { mode: "default" }, keyId: null, payerUserId: null } };
}

/** The run's keys on the payer's WaveSpeed key. @returns Them. */
function onPayer(): { media: ResolvedKeys } {
  return { media: { keys: ACCOUNT_KEYS, route: { mode: "upstream", upstream: "wavespeed" }, keyId: "90000000-0000-4000-8000-000000000001", payerUserId: "91000000-0000-4000-8000-000000000001" } };
}

beforeEach(() => {
  vi.resetAllMocks();
  loadLocales();
  catalog.findCatalogEntry.mockReturnValue({ name: MODEL, display_name: "Video background remover" });
  catalog.inputRefusalFor.mockResolvedValue(null);
  catalog.estimateModelCredits.mockResolvedValue({ credits: 30, bound: "exact" });
  // Servable only on a key set that holds a WaveSpeed key: the deployment here has none.
  catalog.servability.mockImplementation((_model: string, _route: unknown, keys?: KeySet) => (keys?.keyOf("wavespeed") === undefined
    ? { servable: false, reason: "unconfigured", envVars: ["WAVESPEED_API_KEY"] } : { servable: true }));
});

describe("admitModelCall on the run's keys (execution design §12.4)", () => {
  it("checks, refuses and prices a payer-paid call on the payer's key set and route", async () => {
    expect(await admitModelCall(MODEL, INPUT, onPayer())).toBe(30);
    expect(catalog.servability).toHaveBeenCalledExactlyOnceWith(MODEL, WAVESPEED, ACCOUNT_KEYS);
    expect(catalog.inputRefusalFor).toHaveBeenCalledExactlyOnceWith(MODEL, INPUT, WAVESPEED, ACCOUNT_KEYS);
    expect(catalog.estimateModelCredits).toHaveBeenCalledExactlyOnceWith(MODEL, INPUT, WAVESPEED, ACCOUNT_KEYS);
  });

  it("takes the payer's chosen upstream as the route when the payer's key pays", async () => {
    const keys = onPayer();
    const openrouter: KeySet = { owner: "account", keyOf: (upstream) => (upstream === "openrouter" ? "payer-or-key" : undefined) };
    keys.media = { ...keys.media, keys: openrouter, route: { mode: "upstream", upstream: "openrouter" } };
    catalog.servability.mockReturnValue({ servable: true });
    await admitModelCall(MODEL, INPUT, keys);
    expect(catalog.servability).toHaveBeenCalledExactlyOnceWith(MODEL, { mode: "upstream", upstream: "openrouter" }, openrouter);
    expect(catalog.estimateModelCredits).toHaveBeenCalledExactlyOnceWith(MODEL, INPUT, { mode: "upstream", upstream: "openrouter" }, openrouter);
  });

  it("checks a deployment-paid call on the frozen WaveSpeed route with no account key set", async () => {
    catalog.servability.mockReturnValue({ servable: true });
    expect(await admitModelCall(MODEL, INPUT, onDeployment())).toBe(30);
    expect(catalog.servability).toHaveBeenCalledExactlyOnceWith(MODEL, WAVESPEED, undefined);
    expect(catalog.inputRefusalFor).toHaveBeenCalledExactlyOnceWith(MODEL, INPUT, WAVESPEED, undefined);
    expect(catalog.estimateModelCredits).toHaveBeenCalledExactlyOnceWith(MODEL, INPUT, WAVESPEED, undefined);
  });

  it("answers 503 only when neither the deployment nor the payer has a usable key", async () => {
    await expect(admitModelCall(MODEL, INPUT, onDeployment())).rejects.toMatchObject({ statusCode: 503 });
    expect(catalog.estimateModelCredits).not.toHaveBeenCalled();
    await expect(admitModelCall(MODEL, INPUT, onPayer())).resolves.toBe(30);
  });

  it("refuses a call the payer's upstream would not take, before pricing it", async () => {
    catalog.inputRefusalFor.mockResolvedValue({ upstream: "wavespeed", limit: { field: "video", measure: "seconds", max: 60 } });
    await expect(admitModelCall(MODEL, INPUT, onPayer())).rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(/^This tool takes at most 60 seconds/) });
    expect(catalog.estimateModelCredits).not.toHaveBeenCalled();
  });
});
