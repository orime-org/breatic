// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { initCore, env, loadLocales, requestAccountConsumerFreeze, closeAccountConsumers, setSession, getRedis, sessionCookieName } from "@breatic/core";
import { spaceContentDocName } from "@breatic/shared";
import { createCollabServer } from "@collab/hocuspocus.js";
import { adminSql as sql } from "./helpers/admin-sql.js";
import { seedCollabActivity, connectCollabActivity, type ActivityClient } from "./helpers/account-activity-fixture.js";
import { syncFrame, SYNC, WIRE, waitFor } from "./helpers/live-hocuspocus.js";

initCore(process.env);
loadLocales();
const servers: Awaited<ReturnType<typeof createCollabServer>>[] = [];
const clients: ActivityClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) { client.socket.terminate(); client.document.destroy(); }
  for (const owner of servers.splice(0)) {
    const port = owner.server.address.port;
    await owner.server.destroy();
    appendFileSync(join(tmpdir(), "backoffice189-collab-resources.jsonl"), `${JSON.stringify({ event: "closed", pid: process.pid, port, instanceId: owner.instanceId })}\n`);
  }
  await closeAccountConsumers();
});

/** The real production factory, listener and independent account controller boot. */
async function serve(): Promise<Awaited<ReturnType<typeof createCollabServer>>> {
  const owner = await createCollabServer({ collabRedisUrl: env.REDIS_COLLAB_URL, redisKeyPrefix: env.REDIS_KEY_PREFIX, address: "127.0.0.1", port: 0, shutdownDeadline: () => undefined });
  servers.push(owner); await owner.server.listen();
  appendFileSync(join(tmpdir(), "backoffice189-collab-resources.jsonl"), `${JSON.stringify({ event: "listen", pid: process.pid, port: owner.server.address.port, instanceId: owner.instanceId })}\n`);
  return owner;
}

/** The code the server closes a client's socket with. */
function closeCode(client: ActivityClient): Promise<number> {
  return new Promise((resolve) => { client.socket.once("close", resolve); });
}

/** Capture the exact update produced by an ordinary other member's edit. */
function edit(client: ActivityClient, key: string): Uint8Array {
  let update!: Uint8Array;
  client.document.once("update", (bytes: Uint8Array) => { update = bytes; });
  client.document.getMap("activity-test").set(key, "accepted-other-member");
  return update;
}

describe("account freeze through actual production Hocuspocus transport", () => {
  it("closes silent old sockets across both boots while another member and a restored epoch keep syncing", async () => {
    const alice = await seedCollabActivity(); const bob = await seedCollabActivity();
    await sql`INSERT INTO project_members(project_id,user_id,role) VALUES(${alice.projectId},${bob.userId},'editor')`;
    const [project] = await sql<{ studio_id: string }[]>`SELECT studio_id FROM projects WHERE id=${alice.projectId}`;
    await sql`INSERT INTO studio_members(studio_id,user_id,role) VALUES(${project!.studio_id},${bob.userId},'member')`;
    const one = await serve(); const two = await serve();
    const docName = spaceContentDocName(alice.projectId, alice.spaceIds.canvas, "canvas");
    const oldOne = await connectCollabActivity(one.server, alice, docName); clients.push(oldOne);
    const oldTwo = await connectCollabActivity(two.server, alice, docName); clients.push(oldTwo);
    const other = await connectCollabActivity(two.server, bob, docName); clients.push(other);
    for (const client of [oldOne, oldTwo, other]) {
      client.socket.send(syncFrame(docName, WIRE.sync, SYNC.step1, Y.encodeStateVector(client.document)));
      await waitFor(() => client.document.getMap("activity-test").get("existing") === "preserved", "production content sync");
      client.socket.send(syncFrame(docName, WIRE.sync, SYNC.step2, Y.encodeStateAsUpdate(client.document)));
    }
    const frozenCodes = [closeCode(oldOne), closeCode(oldTwo)];
    const control = { key: `bo-${randomUUID()}`, userId: alice.userId, cutoffVersion: 1 };
    await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`running-tasks:${alice.userId}`}))`;
      await tx`UPDATE users SET frozen_at=now(),freeze_reason='native transport test',access_version=1 WHERE id=${alice.userId}`;
    });
    await expect.poll(async () => (await requestAccountConsumerFreeze(control)).status, { timeout: 10_000 }).toBe("completed");
    expect(oldOne.socket.readyState).toBe(3);
    expect(oldTwo.socket.readyState).toBe(3);
    expect(await Promise.all(frozenCodes)).toEqual([4401, 4401]);
    other.socket.send(syncFrame(docName, WIRE.sync, SYNC.update, edit(other, "after-freeze")));
    await waitFor(() => two.hocuspocus.documents.get(docName)?.getMap("activity-test").get("after-freeze") === "accepted-other-member", "unfrozen actor remains writable");
    expect(oldOne.document.getMap("activity-test").has("after-freeze")).toBe(false);
    expect(oldTwo.document.getMap("activity-test").has("after-freeze")).toBe(false);
    await sql`UPDATE users SET frozen_at=NULL,freeze_reason=NULL WHERE id=${alice.userId}`;
    const token = randomUUID(); await setSession(getRedis(), token, alice.userId);
    const restored = await connectCollabActivity(one.server, { ...alice, cookie: `${sessionCookieName()}=${token}` }, docName); clients.push(restored);
    expect(await requestAccountConsumerFreeze(control)).toEqual({ status: "completed" });
    restored.socket.send(syncFrame(docName, WIRE.sync, SYNC.step1, Y.encodeStateVector(restored.document)));
    await waitFor(() => restored.document.getMap("activity-test").get("after-freeze") === "accepted-other-member", "restored epoch sync");
    expect(restored.socket.readyState).toBe(1);
  });

  it("closes sockets of an account in good standing as a service restart when collab shuts down", async () => {
    const alice = await seedCollabActivity();
    const owner = await serve();
    const docName = spaceContentDocName(alice.projectId, alice.spaceIds.canvas, "canvas");
    const client = await connectCollabActivity(owner.server, alice, docName); clients.push(client);
    client.socket.send(syncFrame(docName, WIRE.sync, SYNC.step1, Y.encodeStateVector(client.document)));
    await waitFor(() => client.document.getMap("activity-test").get("existing") === "preserved", "production content sync");
    const code = closeCode(client);
    await owner.server.destroy();
    expect(await code).toBe(1012);
  });
});
