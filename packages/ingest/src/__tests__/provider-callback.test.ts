// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The provider callback entry (#1532 design 4.8, acceptance 8, state table F3).
 *
 * `POST /provider-callback/{token}` is the one new entry that takes no secret:
 * a provider (fal, WaveSpeed, SandBase) calls it when a generation finishes.
 * The token is `signPayload({kind: "provider_callback", instanceId, exp})`
 * wrapped in base64url, and its shape cannot pass for an upload ticket, a
 * session token or a preview token. A forged, expired or malformed token is
 * answered 401. A good one sends the ai_ instance an event of type `callback`
 * with no body (the instance reads the result from the upstream itself, once);
 * an instance that has already ended still gets 200, and any other failure to
 * reach it is 503 so the provider sends again.
 *
 * The Workflows binding (`AIGC_WORKFLOW`) is a stand-in: the pool cannot run
 * the provider steps, and what is asserted is what the entry asks of it.
 */

import { env, createExecutionContext } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";

import { signSessionToken, signUploadTicket } from "@breatic/shared";
import type * as ErrorMonitoring from "@ingest/error-monitoring.js";
import { providerCallbackUrl, signProviderCallbackToken } from "@ingest/provider-callback.js";
import worker from "@ingest/index.js";
import { notFound, workflowsUnavailable } from "@ingest/workflows/__tests__/helpers/fake-workflow.js";

/** Every failure the route reports, still reported as the real module does. */
const reported = vi.hoisted(() => ({ noteFailure: vi.fn() }));

vi.mock("@ingest/error-monitoring.js", async (importOriginal) => {
  const actual = await importOriginal<typeof ErrorMonitoring>();
  reported.noteFailure.mockImplementation(actual.noteFailure);
  return { ...actual, noteFailure: reported.noteFailure };
});

const INSTANCE_ID = "ai_ba7816bf8f01cfea414140de5dae2223b00361a3";

/** What the stand-in instance does. */
interface InstanceBehaviour {
  sendEvent?: () => Promise<void>;
  status?: string;
}

/**
 * A Workflows binding whose one instance records what it was sent.
 * @param behaviour - How the instance answers.
 * @returns The binding and the instance.
 */
function workflowStandIn(behaviour: InstanceBehaviour = {}) {
  const instance = {
    id: INSTANCE_ID,
    sendEvent: vi.fn(async (_event: { type: string; payload?: unknown }) => {
      if (behaviour.sendEvent) await behaviour.sendEvent();
    }),
    status: vi.fn(async () => ({ status: behaviour.status ?? "waiting" })),
  };
  const binding = {
    get: vi.fn(async (_id: string) => instance),
    create: vi.fn(),
    createBatch: vi.fn(),
  };
  return { binding, instance };
}

/**
 * Send one callback the way a provider does: no secret, a JSON body.
 * @param token - The path token.
 * @param binding - The stand-in Workflows binding.
 * @returns The response.
 */
async function callback(token: string, binding: unknown): Promise<Response> {
  const bindings = { ...env, AIGC_WORKFLOW: binding } as unknown as typeof env;
  return worker.fetch(
    new Request(`https://ingest.example.com/provider-callback/${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ request_id: "r-1", status: "OK", payload: { images: [{ url: "https://cdn.example/x.png" }] } }),
    }),
    bindings,
    createExecutionContext(),
  );
}

/**
 * A good token for the instance.
 * @param exp - When it expires, epoch ms.
 * @param secret - What signs it.
 * @returns The token.
 */
function goodToken(exp = Date.now() + 3_600_000, secret = env.INGEST_SHARED_SECRET): Promise<string> {
  return signProviderCallbackToken({ instanceId: INSTANCE_ID, exp }, secret);
}

describe("signProviderCallbackToken", () => {
  it("mints a token that sits in a URL path as it is", async () => {
    expect(await goodToken()).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe("POST /provider-callback/{token} refusing what it cannot trust", () => {
  it("answers 401 to a token signed with another secret", async () => {
    const { binding, instance } = workflowStandIn();
    const res = await callback(await goodToken(Date.now() + 3_600_000, "not-our-secret"), binding);
    expect(res.status).toBe(401);
    expect(instance.sendEvent).not.toHaveBeenCalled();
  });

  it("answers 401 to an expired token", async () => {
    const { binding, instance } = workflowStandIn();
    const res = await callback(await goodToken(Date.now() - 1_000), binding);
    expect(res.status).toBe(401);
    expect(instance.sendEvent).not.toHaveBeenCalled();
  });

  it("answers 401 to a token that is not one", async () => {
    const { binding } = workflowStandIn();
    expect((await callback("not-a-token", binding)).status).toBe(401);
  });

  it("answers 401 to a token altered after it was signed", async () => {
    const { binding } = workflowStandIn();
    const token = await goodToken();
    const altered = `${token.slice(0, -2)}${token.endsWith("AA") ? "BB" : "AA"}`;
    expect((await callback(altered, binding)).status).toBe(401);
  });

  it("answers 401 to an upload ticket or a session token signed with the same secret", async () => {
    const { binding, instance } = workflowStandIn();
    const ticket = await signUploadTicket(
      {
        storageKey: "image/a.png",
        studioId: "studio-1",
        userId: "user-1",
        totalParts: 1,
        partSize: 1024,
        contentType: "image/png",
        expiresAt: Date.now() + 300_000,
        deadlineAt: Date.now() + 7_200_000,
      },
      env.INGEST_SHARED_SECRET,
    );
    const session = await signSessionToken(
      {
        storageKey: "image/a.png",
        uploadId: "u-1",
        contentType: "image/png",
        expiresAt: Date.now() + 300_000,
        partSize: 1024,
        totalParts: 1,
      },
      env.INGEST_SHARED_SECRET,
    );

    expect((await callback(ticket, binding)).status).toBe(401);
    expect((await callback(session, binding)).status).toBe(401);
    expect(instance.sendEvent).not.toHaveBeenCalled();
  });
});

describe("POST /provider-callback/{token} forwarding a good callback", () => {
  it("answers 200 and sends the named instance a callback event without the provider's body", async () => {
    const { binding, instance } = workflowStandIn();

    const res = await callback(await goodToken(), binding);

    expect(res.status).toBe(200);
    expect(binding.get).toHaveBeenCalledWith(INSTANCE_ID);
    expect(instance.sendEvent).toHaveBeenCalledTimes(1);
    expect(instance.sendEvent.mock.calls[0]?.[0]).toEqual({ type: "callback" });
    expect(Object.keys(instance.sendEvent.mock.calls[0]?.[0] ?? {})).toEqual(["type"]);
  });

  it("answers a repeated callback 200 as well, leaving the single read to the instance", async () => {
    const { binding, instance } = workflowStandIn();
    const token = await goodToken();

    expect((await callback(token, binding)).status).toBe(200);
    expect((await callback(token, binding)).status).toBe(200);
    expect(instance.sendEvent).toHaveBeenCalledTimes(2);
  });

  it.each(["complete", "errored", "terminated"])(
    "answers 200 when the event cannot be sent because the instance has ended (%s)",
    async (status) => {
      const { binding } = workflowStandIn({
        status,
        sendEvent: () => Promise.reject(new Error("the instance is not running")),
      });
      expect((await callback(await goodToken(), binding)).status).toBe(200);
    },
  );

  it("answers 503 when the event cannot be sent to an instance that is still live, so the provider sends again", async () => {
    const { binding } = workflowStandIn({
      status: "waiting",
      sendEvent: () => Promise.reject(new Error("workflows temporarily unavailable")),
    });
    expect((await callback(await goodToken(), binding)).status).toBe(503);
  });
});

describe("POST /provider-callback/{token} when the instance cannot be looked up", () => {
  it("answers 200 to an instance the platform does not know, a callback nobody waits for", async () => {
    const { binding } = workflowStandIn();
    const missing = notFound();
    binding.get.mockRejectedValue(missing);
    reported.noteFailure.mockClear();

    expect((await callback(await goodToken(), binding)).status).toBe(200);
    // Nobody is waiting: written down, but not an error-monitoring event.
    expect(reported.noteFailure).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ instanceId: INSTANCE_ID }),
      missing,
      expect.objectContaining({ userInput: true }),
    );
  });

  it("answers 503 and reports to error monitoring when the lookup fails for any other reason, so the provider sends again", async () => {
    const { binding, instance } = workflowStandIn();
    const down = workflowsUnavailable();
    binding.get.mockRejectedValue(down);
    reported.noteFailure.mockClear();

    const res = await callback(await goodToken(), binding);

    expect(res.status).toBe(503);
    expect(instance.sendEvent).not.toHaveBeenCalled();
    const calls = reported.noteFailure.mock.calls.filter(([, , err]) => err === down);
    expect(calls).toHaveLength(1);
    const [, ctx, , kind] = calls[0]!;
    expect(ctx).toEqual(expect.objectContaining({ instanceId: INSTANCE_ID }));
    expect((kind as ErrorMonitoring.FailureKind | undefined)?.userInput).not.toBe(true);
  });
});

describe("providerCallbackUrl", () => {
  it("builds the callback address on a public HTTPS origin", () => {
    expect(providerCallbackUrl("https://ingest.example.com", "tok")).toBe(
      "https://ingest.example.com/provider-callback/tok",
    );
  });

  it.each([
    "http://localhost:8737",
    "http://ingest.example.com",
    "https://localhost:8737",
    "https://127.0.0.1",
    "https://10.0.0.5",
    "https://192.168.1.10",
  ])("gives no address for %s, so the submit carries no callback and the instance checks by itself", (origin) => {
    expect(providerCallbackUrl(origin, "tok")).toBeNull();
  });
});
