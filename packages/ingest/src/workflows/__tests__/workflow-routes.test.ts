// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The Workflows routes our services call (#1532 design 4.6, 4.8, 4.11, F3,
 * F9, F10).
 *
 * All take the shared secret. The instance id names its Workflow by its
 * prefix (`up_`, `ft_`, `pk_`, `ai_`), so one set of routes serves the four:
 * - status `GET /workflows/{instanceId}`: Workflows `status()`, with `output`
 *   only when complete; 404 when the instance does not exist or is past
 *   retention;
 * - restart `POST /workflows/{instanceId}/restart`: up_/ft_ errored → restart
 *   from `announce`; complete, running, waiting, queued, terminated → 409;
 *   missing → 404;
 * - terminate `POST /workflows/{instanceId}/terminate`: 200, including when the
 *   platform refuses because the instance already ended or never existed;
 * - create ft_ `POST /workflows/ft`: verifies the upload ticket, creates
 *   `ft_` + SHA-256(storage key)[0..40] with the link and finish params, 202;
 *   10405 counts as created.
 * `/fetch` and its synchronous pull are gone (4.11).
 */

import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { signUploadTicket } from "@breatic/shared";
import type { Env } from "@ingest/index.js";
import { expectedInstanceId, workflowsUnavailable, type FakeStatus } from "./helpers/fake-workflow.js";
import { PART_SIZE, send, workflowEnv } from "./helpers/workflow-env.js";

const ORIGIN = "https://ingest.example.com";
const SECRET = { "x-ingest-secret": env.INGEST_SHARED_SECRET };
const INBOX = "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f";

let seq = 0;

/**
 * A fresh instance id with this prefix.
 * @param prefix - `up` or `ft`.
 * @returns The id.
 */
async function freshId(prefix: string): Promise<string> {
  return expectedInstanceId(prefix, `wf/2026-11-19/${seq++}_${crypto.randomUUID()}.png`);
}

/**
 * `GET /workflows/{id}` with the secret.
 * @param e - The bindings.
 * @param id - The instance id.
 * @param headers - Headers to send instead.
 * @returns The answer.
 */
function status(e: Env, id: string, headers: Record<string, string> = SECRET): Promise<Response> {
  return send(e, new Request(`${ORIGIN}/workflows/${id}`, { headers }));
}

/**
 * `POST /workflows/{id}/{action}` with the secret.
 * @param e - The bindings.
 * @param id - The instance id.
 * @param action - `restart` or `terminate`.
 * @returns The answer.
 */
function act(e: Env, id: string, action: "restart" | "terminate"): Promise<Response> {
  return send(e, new Request(`${ORIGIN}/workflows/${id}/${action}`, { method: "POST", headers: SECRET }));
}

describe("reading an instance's status", () => {
  it("answers a complete instance's status with its output, the last message body", async () => {
    const wf = workflowEnv();
    const id = await freshId("up");
    const output = { kind: "upload_finished", status: "done", objectId: "k", source: id };
    wf.upload.seed(id, { status: "complete", output });

    const response = await status(wf.env, id);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "complete", output });
  });

  it("answers any other status without an output", async () => {
    const wf = workflowEnv();
    const id = await freshId("ft");
    wf.fetch.seed(id, { status: "errored", error: { name: "Error", message: "outbox down" } });

    const response = await status(wf.env, id);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "errored" });
  });

  it("reads the instance from the Workflow its prefix names", async () => {
    const wf = workflowEnv();
    const id = await freshId("ft");
    wf.fetch.seed(id, { status: "running" });

    const response = await status(wf.env, id);

    expect(await response.json()).toEqual({ status: "running" });
  });

  it("answers 404 only for the instance that does not exist or is past retention", async () => {
    const wf = workflowEnv();
    const present = await freshId("up");
    wf.upload.seed(present, { status: "running" });

    const missing = await status(wf.env, await freshId("up"));
    const found = await status(wf.env, present);

    expect(missing.status).toBe(404);
    expect(found.status).toBe(200);
  });

  it("answers 401 without the shared secret", async () => {
    const wf = workflowEnv();
    const id = await freshId("up");
    wf.upload.seed(id, { status: "running" });

    const response = await status(wf.env, id, {});

    expect(response.status).toBe(401);
  });
});

describe("restarting an up_ or ft_ instance", () => {
  it.each(["up", "ft"])("restarts an errored %s_ instance from announce", async (prefix) => {
    const wf = workflowEnv();
    const id = await freshId(prefix);
    const instance = (prefix === "up" ? wf.upload : wf.fetch).seed(id, { status: "errored" });

    const response = await act(wf.env, id, "restart");

    expect(response.status).toBe(200);
    expect(instance.restart).toHaveBeenCalledTimes(1);
    expect(instance.restart).toHaveBeenCalledWith({ from: { name: "announce" } });
  });

  it.each<FakeStatus>(["complete", "running", "waiting", "queued", "terminated"])(
    "answers 409 and does not restart an instance that is %s",
    async (state) => {
      const wf = workflowEnv();
      const id = await freshId("up");
      const instance = wf.upload.seed(id, { status: state });

      const response = await act(wf.env, id, "restart");

      expect(response.status).toBe(409);
      expect(instance.restart).not.toHaveBeenCalled();
    },
  );

  it("answers 404 only for the instance that does not exist", async () => {
    const wf = workflowEnv();
    const present = await freshId("ft");
    wf.fetch.seed(present, { status: "complete", output: {} });

    const missing = await act(wf.env, await freshId("ft"), "restart");
    const found = await act(wf.env, present, "restart");

    expect(missing.status).toBe(404);
    expect(found.status).toBe(409);
  });
});

describe("terminating an instance", () => {
  it("terminates a running instance", async () => {
    const wf = workflowEnv();
    const id = await freshId("ft");
    const instance = wf.fetch.seed(id, { status: "running" });

    const response = await act(wf.env, id, "terminate");

    expect(response.status).toBe(200);
    expect(instance.terminate).toHaveBeenCalledTimes(1);
  });

  it.each<FakeStatus>(["complete", "errored", "terminated"])(
    "answers 200 when the platform refuses because the instance is already %s",
    async (state) => {
      const wf = workflowEnv();
      const id = await freshId("ft");
      wf.fetch.seed(id, { status: state });

      const response = await act(wf.env, id, "terminate");

      expect(response.status).toBe(200);
    },
  );

  it("answers 200 for an instance that never existed", async () => {
    const wf = workflowEnv();

    const response = await act(wf.env, await freshId("ft"), "terminate");

    expect(response.status).toBe(200);
  });
});

describe("creating an ft_ instance for a link", () => {
  /**
   * `POST /workflows/ft` with a ticket and a body.
   * @param e - The bindings.
   * @param body - What the request carries.
   * @param headers - Headers beyond the ticket.
   * @param storageKey - The key the ticket names.
   * @returns The answer and the key the ticket names.
   */
  async function createFetch(
    e: Env,
    body: Record<string, unknown>,
    headers: Record<string, string> = SECRET,
    storageKey = `wf/2026-11-19/${seq++}_${crypto.randomUUID()}_pulled.png`,
  ): Promise<{ response: Response; storageKey: string }> {
    const ticket = await signUploadTicket(
      {
        storageKey,
        studioId: "studio-1",
        userId: "user-1",
        totalParts: 4,
        partSize: PART_SIZE,
        contentType: "image/png",
        expiresAt: Date.now() + 300_000,
        deadlineAt: Date.now() + 7_200_000,
      },
      env.INGEST_SHARED_SECRET,
    );
    const response = await send(
      e,
      new Request(`${ORIGIN}/workflows/ft`, {
        method: "POST",
        headers: { ...headers, "x-upload-ticket": ticket, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    return { response, storageKey };
  }

  it("answers 202 with the ft_ id derived from the ticket's storage key", async () => {
    const wf = workflowEnv();
    const deadlineAt = Date.now() + 7_200_000;

    const { response, storageKey } = await createFetch(wf.env, { url: "https://a.example/x.png", deadlineAt });

    expect(response.status).toBe(202);
    const instanceId = await expectedInstanceId("ft", storageKey);
    expect(await response.json()).toEqual({ instanceId });
    expect(wf.fetch.created.map((c) => c.id)).toEqual([instanceId]);
  });

  it("passes the verified ticket, the link, the deadline and the waiter as params", async () => {
    const wf = workflowEnv();
    const deadlineAt = Date.now() + 7_200_000;
    const waiter = { inbox: INBOX, key: "turn-3:save-1" };

    const { storageKey } = await createFetch(wf.env, {
      url: "https://a.example/x.png",
      deadlineAt,
      coverKey: "cover/x.jpg",
      waiter,
    });

    expect(wf.fetch.created[0]?.params).toMatchObject({
      upload: { storageKey, contentType: "image/png", totalParts: 4, partSize: PART_SIZE },
      url: "https://a.example/x.png",
      deadlineAt,
      coverKey: "cover/x.jpg",
      waiter,
    });
  });

  it("treats an id that already exists (10405) as created", async () => {
    // A re-run of the url-ingest job for the same key gets 10405 and must
    // still be answered as started (F9).
    const wf = workflowEnv();
    const storageKey = `wf/2026-11-19/${seq++}_${crypto.randomUUID()}_pulled.png`;
    const instanceId = await expectedInstanceId("ft", storageKey);
    wf.fetch.seed(instanceId, { status: "running" });

    const { response } = await createFetch(
      wf.env,
      { url: "https://a.example/x.png", deadlineAt: Date.now() + 7_200_000 },
      SECRET,
      storageKey,
    );

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ instanceId });
  });

  // Moved from the deleted `/fetch` route: this is now the one endpoint that
  // makes the Worker fetch an address the caller names, and every browser
  // holds a ticket, so a ticket alone never starts a pull.
  it.each([
    ["no shared secret", {}],
    ["a secret that does not match", { "x-ingest-secret": "not-the-secret" }],
  ])("refuses a caller with %s with 401 and creates nothing", async (_label, headers) => {
    const wf = workflowEnv();

    const { response } = await createFetch(
      wf.env,
      { url: "https://a.example/x.png", deadlineAt: Date.now() + 60_000 },
      headers,
    );

    expect(response.status).toBe(401);
    expect(wf.fetch.created).toEqual([]);
  });

  it("refuses a ticket that does not verify with 401 and creates nothing", async () => {
    const wf = workflowEnv();

    const response = await send(
      wf.env,
      new Request(`${ORIGIN}/workflows/ft`, {
        method: "POST",
        headers: { ...SECRET, "x-upload-ticket": "not.a.ticket", "content-type": "application/json" },
        body: JSON.stringify({ url: "https://a.example/x.png", deadlineAt: Date.now() + 60_000 }),
      }),
    );

    expect(response.status).toBe(401);
    expect(wf.fetch.created).toEqual([]);
  });

  it("refuses a body that names no https url with 400 and creates nothing", async () => {
    const wf = workflowEnv();

    const { response } = await createFetch(wf.env, { url: "http://a.example/x.png", deadlineAt: Date.now() + 60_000 });

    expect(response.status).toBe(400);
    expect(wf.fetch.created).toEqual([]);
  });
});

describe("what this change removes", () => {
  it("no longer answers POST /fetch", async () => {
    const wf = workflowEnv();
    const ticket = await signUploadTicket(
      {
        storageKey: `wf/2026-11-19/${seq++}_gone.png`,
        studioId: "studio-1",
        userId: "user-1",
        totalParts: 1,
        partSize: PART_SIZE,
        contentType: "image/png",
        expiresAt: Date.now() + 300_000,
        deadlineAt: Date.now() + 7_200_000,
      },
      env.INGEST_SHARED_SECRET,
    );

    const response = await send(
      wf.env,
      new Request(`${ORIGIN}/fetch`, {
        method: "POST",
        headers: { ...SECRET, "x-upload-ticket": ticket },
        body: JSON.stringify({ url: "http://a.example/x.png" }),
      }),
    );

    expect(response.status).toBe(404);
  });
});

describe("a lookup the platform could not answer", () => {
  // Only the platform's `instance.not_found` means the instance is gone. Any
  // other failure of `get()` says nothing about the instance, and a 404 would
  // tell our task that its work is past retention when it may still be
  // running. The error escapes the route, and the Worker's top-level handler
  // answers it with 500.
  it("answers a status read with 500, not 404, when get() fails for another reason", async () => {
    const wf = workflowEnv();
    const id = await freshId("up");
    wf.upload.seed(id, { status: "running" });
    wf.upload.failGet = workflowsUnavailable();

    const response = await status(wf.env, id);

    expect(response.status).toBe(500);
  });

  it("answers a restart with 500, not 404, when get() fails for another reason", async () => {
    const wf = workflowEnv();
    const id = await freshId("up");
    const instance = wf.upload.seed(id, { status: "errored" });
    wf.upload.failGet = workflowsUnavailable();

    const response = await act(wf.env, id, "restart");

    expect(response.status).toBe(500);
    expect(instance.restart).not.toHaveBeenCalled();
  });

  it("answers a terminate with 500, not 200, when get() fails for another reason", async () => {
    const wf = workflowEnv();
    const id = await freshId("ft");
    const instance = wf.fetch.seed(id, { status: "running" });
    wf.fetch.failGet = workflowsUnavailable();

    const response = await act(wf.env, id, "terminate");

    expect(response.status).toBe(500);
    expect(instance.terminate).not.toHaveBeenCalled();
  });
});

describe("required configuration", () => {
  it.each(["UPLOAD_FINISH_WORKFLOW", "FETCH_WORKFLOW", "PEAKS_WORKFLOW", "AIGC_WORKFLOW"])(
    "answers 500 naming %s when its binding is missing",
    async (name) => {
      const wf = workflowEnv({ [name]: undefined });

      const response = await status(wf.env, await freshId("up"));

      expect(response.status).toBe(500);
      expect(await response.text()).toContain(name);
    },
  );
});
