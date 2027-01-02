// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The page that carries out a local Agent's work (inner#2487) writes to a
 * Space and takes no seat: it is the user's own hand, and a full document
 * must not demote the tab they are looking at because their Agent works in
 * it. The token alone gives nothing: collab honours it only while Redis holds
 * a run of this user in this project.
 *
 * Driven the way `read-only-token` is: production hooks, the real seat
 * registry on real Redis, the meta doc in memory.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import * as Y from "yjs";

import type * as CoreModuleShape from "@breatic/core";
import type * as HocuspocusServerModule from "@hocuspocus/server";
import type { Redis } from "@breatic/core";

const { serverSpy, clients } = vi.hoisted(() => ({
  serverSpy: vi.fn(),
  clients: [] as { quit(): Promise<unknown> }[],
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

vi.mock("@hocuspocus/extension-redis", () => ({ Redis: class {} }));

vi.mock("@collab/services/persistence.js", () => ({
  createPersistenceExtension: vi.fn(() => ({ name: "persistence-stub" })),
}));

vi.mock("@breatic/core", async (importOriginal) => {
  const real = await importOriginal<typeof CoreModuleShape>();
  return {
    ...real,
    createRedisClient: (...args: Parameters<typeof real.createRedisClient>): Redis => {
      const client = real.createRedisClient(...args);
      clients.push(client);
      return client;
    },
    projectAuthService: { ...real.projectAuthService, loadProjectRole: async () => "editor" },
    // One writable seat per document, so a second writer is visible at once.
    getProjectConcurrentEditorLimit: async (): Promise<number> => 1,
  };
});

import { getRedis, holdLocalRun, initCore, releaseLocalRun, sessionCookieName, setSession } from "@breatic/core";
import { LOCAL_AGENT_COLLAB_TOKEN, projectMetaDocName, spaceContentDocName } from "@breatic/shared";
import { createCollabServer } from "@collab/hocuspocus.js";
import { seedSessionUser } from "./helpers/session-user.js";

/** The placeholder token an ordinary browser connection sends. */
const COOKIE_AUTH_TOKEN = "__cookie_auth__";

/** A connection stand-in that ends the way the framework ends one. */
interface FakeConnection {
  readOnly: boolean;
  closed: boolean;
  close: () => void;
  context: Record<string, unknown>;
  document: Y.Doc;
  webSocket: EventEmitter & { send: ReturnType<typeof vi.fn> };
}

/** The production hooks this suite drives. */
interface Hooks {
  onAuthenticate: (payload: unknown) => Promise<Record<string, unknown>>;
  connected: (payload: unknown) => Promise<void>;
  onDisconnect: (payload: unknown) => Promise<void>;
}

const USER_IDS = { alice: randomUUID(), bob: randomUUID(), carol: randomUUID() };
const TOKENS = { alice: randomUUID(), bob: randomUUID(), carol: randomUUID() };
type Actor = keyof typeof USER_IDS;

const stops: (() => Promise<void> | void)[] = [];

beforeAll(async () => {
  initCore(process.env);
  for (const actor of Object.keys(USER_IDS) as Actor[]) {
    await seedSessionUser(USER_IDS[actor]);
    await setSession(getRedis(), TOKENS[actor], USER_IDS[actor]);
  }
});

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

afterAll(async () => {
  for (const client of clients.splice(0)) await client.quit().catch(() => undefined);
});

/**
 * Start a server and hand back its hooks.
 * @returns The hooks it registered.
 */
async function startServer(): Promise<Hooks> {
  serverSpy.mockClear();
  const result = await createCollabServer({
    collabRedisUrl: process.env.REDIS_COLLAB_URL!,
    port: 0,
    redisKeyPrefix: `itest-local-${randomUUID()}`,
    shutdownDeadline: () => undefined,
  });
  stops.push(() => result.storeLoop.stop(), () => result.stopUpgradeSessions(), () => result.seatHandover.stop());
  const hooks = serverSpy.mock.calls.at(-1)?.[0] as Hooks & {
    extensions: Array<{ onDestroy?: () => Promise<void> }>;
  };
  stops.push(async () => {
    for (const extension of hooks.extensions) await extension.onDestroy?.();
  });
  return hooks;
}

/** One canvas Space, listed in its project's meta doc held in memory. */
interface World {
  projectId: string;
  open: (userId: Actor, socketId: string, token: string) => Promise<FakeConnection>;
}

/**
 * A fresh server and canvas document, and a way to open it.
 * @returns The world.
 */
async function world(): Promise<World> {
  const hooks = await startServer();
  const projectId = randomUUID();
  const spaceId = randomUUID();
  const documentName = spaceContentDocName(projectId, spaceId, "canvas");
  const meta = new Y.Doc();
  const entry = new Y.Map<unknown>();
  entry.set("id", spaceId);
  entry.set("type", "canvas");
  entry.set("name", "Cast");
  meta.getMap("spaces").set(spaceId, entry);
  const instance = { documents: new Map([[projectMetaDocName(projectId), meta]]) };
  const sockets = new Map<string, FakeConnection["webSocket"]>();

  /**
   * Run a handshake and, when it lets the connection in, its `connected` hook.
   * @param userId - Whose cookie.
   * @param socketId - The socket it rides.
   * @param token - The token in the auth frame.
   * @returns The connection, as the framework would hold it.
   */
  async function open(userId: Actor, socketId: string, token: string): Promise<FakeConnection> {
    const connectionConfig = { readOnly: false };
    const context = await hooks.onAuthenticate({
      token,
      documentName,
      requestHeaders: new Headers({ cookie: `${sessionCookieName()}=${TOKENS[userId]}` }),
      connectionConfig,
      instance,
      request: new Request(`http://localhost/${documentName}`),
      socketId,
    });
    const webSocket = sockets.get(socketId) ?? Object.assign(new EventEmitter(), { send: vi.fn() });
    sockets.set(socketId, webSocket);
    const connection: FakeConnection = {
      readOnly: connectionConfig.readOnly,
      closed: false,
      close(): void {
        if (connection.closed) return;
        connection.closed = true;
        void hooks.onDisconnect({ documentName, context, socketId });
      },
      context,
      document: new Y.Doc(),
      webSocket,
    };
    await hooks.connected({
      documentName,
      socketId,
      context,
      instance: { documents: new Map() },
      connectionConfig,
      connection,
    });
    // Let a demote request travel the real channel and come back.
    await new Promise<void>((resolve) => setTimeout(resolve, 300));
    return connection;
  }

  return { projectId, open };
}

describe("the page a local Agent works through", () => {
  it("writes without a seat, and leaves its user's own tab writable", async () => {
    const w = await world();
    const tab = await w.open("alice", "sock-tab", COOKIE_AUTH_TOKEN);
    await holdLocalRun({ userId: USER_IDS.alice, projectId: w.projectId, runId: "r1" }, 60_000);

    const hand = await w.open("alice", "sock-hand", LOCAL_AGENT_COLLAB_TOKEN);

    expect(hand.readOnly).toBe(false);
    expect(hand.context.seatCap).toBeNull();
    expect(tab.readOnly).toBe(false);
    expect(tab.webSocket.send).not.toHaveBeenCalled();
    // The tab still holds the one seat.
    expect((await w.open("carol", "sock-carol", COOKIE_AUTH_TOKEN)).readOnly).toBe(true);
  });

  it.each([
    ["no run", async () => undefined],
    ["a run in another project", async () => holdLocalRun({ userId: USER_IDS.alice, projectId: randomUUID(), runId: "r2" }, 60_000)],
    ["a run of somebody else", async (projectId: string) => holdLocalRun({ userId: USER_IDS.bob, projectId, runId: "r3" }, 60_000)],
    ["a run whose hold ran out", async (projectId: string) => holdLocalRun({ userId: USER_IDS.alice, projectId, runId: "r4" }, -1)],
    ["a run that is over", async (projectId: string) => {
      const run = { userId: USER_IDS.alice, projectId, runId: "r5" };
      await holdLocalRun(run, 60_000);
      await releaseLocalRun(run);
    }],
  ])("is judged like any other connection with %s", async (_case, prepare: (projectId: string) => Promise<void>) => {
    const w = await world();
    await w.open("bob", "sock-bob", COOKIE_AUTH_TOKEN);
    await prepare(w.projectId);
    expect((await w.open("alice", "sock-hand", LOCAL_AGENT_COLLAB_TOKEN)).readOnly).toBe(true);
  });

  it("holds while another run of the same user goes on", async () => {
    const w = await world();
    const runs = ["r6", "r7"].map((runId) => ({ userId: USER_IDS.alice, projectId: w.projectId, runId }));
    for (const run of runs) await holdLocalRun(run, 60_000);
    await releaseLocalRun(runs[0]!);
    expect((await w.open("alice", "sock-hand", LOCAL_AGENT_COLLAB_TOKEN)).context.seatCap).toBeNull();
  });
});
