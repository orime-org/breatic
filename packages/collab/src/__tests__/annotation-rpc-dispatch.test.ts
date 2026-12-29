// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `onStateless` routes annotation requests (inner#2291 design 4.2): an `annotation:*` message on a Space document's
 * own connection goes to `handleAnnotationRpc` with the connection's user and the name of the document it arrived
 * on, never with anything the message says about who sent it, and the answer goes back to that connection. A
 * commenter's connection is read-only and is still answered: stateless messages are not document writes.
 *
 * The hook is the one `createCollabServer` hands to the Hocuspocus `Server` (as `document-size-hooks.test.ts` takes
 * it): the constructor is replaced by one that records the configuration. The handler itself is a spy; what it does
 * is `services/__tests__/annotation-rpc.test.ts`'s subject.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { Document } from "@hocuspocus/server";
import type * as HocuspocusServerModule from "@hocuspocus/server";
import type * as CoreModuleShape from "@breatic/core";
import {
  canvasSpaceDocName,
  documentSpaceDocName,
  projectMetaDocName,
  threeDSpaceDocName,
  webAnimationSpaceDocName,
} from "@breatic/shared";

const { serverSpy, annotationRpc, checkRateLimit, loggerError } = vi.hoisted(() => ({
  serverSpy: vi.fn(),
  annotationRpc: vi.fn(),
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
  loggerError: vi.fn(),
}));

vi.mock("@hocuspocus/server", async (importOriginal) => ({
  ...(await importOriginal<typeof HocuspocusServerModule>()),
  Server: class {
    hocuspocus = { documents: new Map() };
    constructor(config: unknown) {
      serverSpy(config);
    }
  },
}));

vi.mock("@hocuspocus/extension-redis", () => ({ Redis: class { sub = { options: {} }; } }));

vi.mock("@collab/infra/upgrade-session-gate.js", async () => ({
  createUpgradeSessionGate: (await import("./helpers/account-consumer-fixture.js")).createPostUpgradeSessionGateFixture,
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof CoreModuleShape>()),
  createAccountConsumerRuntime: (await import("./helpers/account-consumer-fixture.js")).createAccountConsumerFixture,
  withActorAdmission: (await import("./helpers/account-consumer-fixture.js")).withAdmittedAccountFixture,
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: loggerError, debug: vi.fn() }),
  createRedisClient: vi.fn(() => ({ on: vi.fn(), subscribe: vi.fn(async () => 1), unsubscribe: vi.fn(async () => 1) })),
  getRedis: vi.fn(() => ({ on: vi.fn() })),
  getCollabRedis: vi.fn(() => ({ on: vi.fn(), publish: vi.fn(async () => 1), set: vi.fn(async () => null) })),
  getSession: vi.fn(async (_redis: unknown, token: string) => token),
  sendMail: vi.fn(async () => ({ status: "skipped", reason: "backend_disabled" })),
  MONOREPO_ROOT: "/tmp",
  getProjectConcurrentEditorLimit: vi.fn(async () => 100),
  projectAuthService: { loadProjectRole: vi.fn(async () => "editor") },
  runWithConsent: <T>(_consent: unknown, fn: () => T): T => fn(),
  checkRateLimit,
}));

vi.mock("@collab/services/persistence.js", () => ({
  createPersistenceExtension: vi.fn(() => ({ name: "persistence-stub" })),
  staysLoaded: vi.fn(() => false),
  storeDocumentNow: vi.fn(async () => undefined),
}));

vi.mock("@collab/services/connection-registry.js", () => ({
  createConnectionRegistry: vi.fn(() => ({
    start: vi.fn(),
    stop: vi.fn(),
    unregister: vi.fn(async () => undefined),
    count: vi.fn(async () => 0),
    takeSeat: vi.fn(async () => ({ outcome: "seated" })),
    hasOwnSeat: vi.fn(async () => "no"),
    refreshSocket: vi.fn(async () => []),
    forgetSeat: vi.fn(async () => undefined),
  })),
}));

vi.mock("@collab/services/annotation-rpc.js", () => ({ handleAnnotationRpc: annotationRpc }));

const PID = "11111111-1111-4111-8111-111111111111";
const SID = "22222222-2222-4222-8222-222222222222";
const COMMENTER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SOMEONE_ELSE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

type OnStateless = (payload: unknown) => Promise<void>;

/** A Space connection as `onStateless` reads it. */
interface FakeConnection {
  readOnly: boolean;
  context: { user?: { id: string; role: string } };
  sendStateless: ReturnType<typeof vi.fn>;
}

let onStateless: OnStateless;

/**
 * Boot a fresh `createCollabServer` and take its `onStateless`.
 * @returns The hook.
 */
async function boot(): Promise<OnStateless> {
  vi.resetModules();
  const { createCollabServer } = await import("@collab/hocuspocus.js");
  serverSpy.mockClear();
  await createCollabServer({
    collabRedisUrl: "redis://localhost:6379/3",
    port: 0,
    redisKeyPrefix: "annotation-rpc-dispatch",
    shutdownDeadline: () => undefined,
  });
  return (serverSpy.mock.calls.at(-1)?.[0] as { onStateless: OnStateless }).onStateless;
}

/**
 * A commenter's read-only connection.
 * @param user - Who the connection authenticated as; null for an anonymous one.
 * @returns The connection.
 */
function connection(user: { id: string; role: string } | null = { id: COMMENTER, role: "commenter" }): FakeConnection {
  return { readOnly: true, context: user ? { user } : {}, sendStateless: vi.fn() };
}

/**
 * Deliver one message through the production hook.
 * @param docName - The document it arrived on.
 * @param conn - The connection.
 * @param message - The message.
 */
async function deliver(docName: string, conn: FakeConnection, message: unknown): Promise<void> {
  await onStateless({
    documentName: docName,
    document: new Document(docName, undefined, { flushDelay: false }),
    connection: conn,
    payload: JSON.stringify(message),
  });
}

/**
 * A valid request for a Space of the given document.
 * @param type - The request type.
 * @param payload - The payload, `spaceId` added.
 * @returns The request.
 */
function request(type: string, payload: Record<string, unknown>): { id: string; type: string; payload: Record<string, unknown> } {
  return { id: "rpc-7", type, payload: { spaceId: SID, ...payload } };
}

beforeEach(async () => {
  annotationRpc.mockReset();
  annotationRpc.mockImplementation(async (_ctx: unknown, _caller: unknown, _doc: string, req: { id: string }) => ({ id: req.id, ok: true, result: { nodeId: "n-1" } }));
  onStateless = await boot();
});

describe("onStateless — annotation requests", () => {
  it.each([
    ["canvas", canvasSpaceDocName(PID, SID), request("annotation:sticky:create", { name: "Note", position: { x: 1, y: 2 }, body: "a note" })],
    ["document", documentSpaceDocName(PID, SID), request("annotation:thread:resolve", { target: { surface: "document" }, threadId: "t-1" })],
    ["Motion", webAnimationSpaceDocName(PID, SID), request("annotation:thread:resolve", { target: { surface: "motion" }, threadId: "t-1" })],
  ])("hands a %s document's request to handleAnnotationRpc as the connection's user, and answers on that connection", async (_kind, docName, message) => {
    const conn = connection();
    await deliver(docName, conn, message);
    expect(annotationRpc).toHaveBeenCalledTimes(1);
    const [ctx, caller, doc, req] = annotationRpc.mock.calls[0]!;
    expect((ctx as { hocuspocus?: unknown }).hocuspocus).toBeDefined();
    expect(caller).toEqual({ userId: COMMENTER, role: "commenter" });
    expect(doc).toBe(docName);
    expect(req).toMatchObject({ id: message.id, type: message.type, payload: message.payload });
    expect(conn.sendStateless).toHaveBeenCalledTimes(1);
    expect(JSON.parse(conn.sendStateless.mock.calls[0]![0] as string)).toEqual({ id: "rpc-7", ok: true, result: { nodeId: "n-1" } });
  });

  // inner#2291 design 4.7: collab runs one caller's request id once, on core's run-once records.
  it("hands the handler run-once records to run each request id once", async () => {
    await deliver(canvasSpaceDocName(PID, SID), connection(), request("annotation:sticky:create", { name: "Note", position: { x: 1, y: 2 }, body: "a note" }));
    const [ctx] = annotationRpc.mock.calls[0]!;
    const records = (ctx as { runRecords?: Record<string, unknown> }).runRecords;
    expect(typeof records?.claim).toBe("function");
    expect(typeof records?.keepLease).toBe("function");
    expect(typeof records?.finish).toBe("function");
  });

  it("takes the caller from the connection even when the payload names someone else", async () => {
    const conn = connection();
    await deliver(canvasSpaceDocName(PID, SID), conn, request("annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: "a note", userId: SOMEONE_ELSE, role: "owner" }));
    // Either the schema refuses the stray fields, or the handler runs as the connection's user; both answer.
    expect(conn.sendStateless).toHaveBeenCalledTimes(1);
    for (const [, caller] of annotationRpc.mock.calls) expect(caller).toEqual({ userId: COMMENTER, role: "commenter" });
  });

  it("answers an anonymous connection FORBIDDEN without calling the handler", async () => {
    const conn = connection(null);
    await deliver(canvasSpaceDocName(PID, SID), conn, request("annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: "a note" }));
    expect(annotationRpc).not.toHaveBeenCalled();
    expect(conn.sendStateless).toHaveBeenCalledTimes(1);
    expect(JSON.parse(conn.sendStateless.mock.calls[0]![0] as string)).toMatchObject({ id: "rpc-7", ok: false, error: { code: "FORBIDDEN" } });
  });

  it("answers a request the schema refuses with a refusal on the same id, and does not call the handler", async () => {
    const conn = connection();
    await deliver(canvasSpaceDocName(PID, SID), conn, request("annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: "x".repeat(301) }));
    expect(annotationRpc).not.toHaveBeenCalled();
    expect(conn.sendStateless).toHaveBeenCalledTimes(1);
    // A shape a page from an older release still sends is named as such, so that page offers the update (inner#2384).
    expect(JSON.parse(conn.sendStateless.mock.calls[0]![0] as string)).toMatchObject({ id: "rpc-7", ok: false, error: { code: "INVALID_INPUT", reason: "request_shape" } });
  });

  it("does not route an annotation request that arrived on the meta document", async () => {
    await deliver(projectMetaDocName(PID), connection(), request("annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: "a note" }));
    expect(annotationRpc).not.toHaveBeenCalled();
  });

  // Every `annotation:*` message on a Space document is answered; the handler refuses a Space kind that holds none.
  it("routes an annotation request that arrived on a 3D document, so it is answered", async () => {
    const conn = connection();
    const docName = threeDSpaceDocName(PID, SID);
    await deliver(docName, conn, request("annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: "a note" }));
    expect(annotationRpc).toHaveBeenCalledTimes(1);
    expect(annotationRpc.mock.calls[0]![2]).toBe(docName);
    expect(conn.sendStateless).toHaveBeenCalledTimes(1);
  });

  it("answers INTERNAL once and logs when the handler rejects, and nothing rejects past the hook", async () => {
    annotationRpc.mockRejectedValueOnce(new Error("Connection is closed."));
    loggerError.mockClear();
    const conn = connection();
    await expect(deliver(canvasSpaceDocName(PID, SID), conn, request("annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: "a note" }))).resolves.toBeUndefined();
    expect(conn.sendStateless).toHaveBeenCalledTimes(1);
    expect(JSON.parse(conn.sendStateless.mock.calls[0]![0] as string)).toMatchObject({ id: "rpc-7", ok: false, error: { code: "INTERNAL" } });
    expect(loggerError).toHaveBeenCalled();
  });

  // inner#2291: annotation requests are rate-limited per user, on core's sliding window, as every other rate limit is.
  it("hands the handler a per-user rate limit counted on checkRateLimit over a minute", async () => {
    await deliver(canvasSpaceDocName(PID, SID), connection(), request("annotation:sticky:create", { name: "Note", position: { x: 1, y: 2 }, body: "a note" }));
    const [ctx] = annotationRpc.mock.calls[0]!;
    const limit = (ctx as { limit?: (userId: string) => Promise<boolean> }).limit;
    expect(typeof limit).toBe("function");
    const { getCollabConfig } = await import("@collab/config.js");
    const max = (getCollabConfig() as { annotation_requests_per_minute?: number }).annotation_requests_per_minute;
    expect(max).toBeGreaterThan(0);

    checkRateLimit.mockClear();
    checkRateLimit.mockResolvedValueOnce({ allowed: true });
    expect(await limit!(COMMENTER)).toBe(true);
    checkRateLimit.mockResolvedValueOnce({ allowed: false });
    expect(await limit!(SOMEONE_ELSE)).toBe(false);
    expect(checkRateLimit).toHaveBeenCalledTimes(2);
    const [, first] = checkRateLimit.mock.calls[0] as unknown as [unknown, Array<{ key: string; max: number; windowSeconds: number }>];
    const [, second] = checkRateLimit.mock.calls[1] as unknown as [unknown, Array<{ key: string; max: number; windowSeconds: number }>];
    expect(first).toEqual([{ key: expect.stringContaining(COMMENTER), max, windowSeconds: 60 }]);
    expect(second).toEqual([{ key: expect.stringContaining(SOMEONE_ELSE), max, windowSeconds: 60 }]);
    expect(first[0]!.key).not.toBe(second[0]!.key);
  });
});
