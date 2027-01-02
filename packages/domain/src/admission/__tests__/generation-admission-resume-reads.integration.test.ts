// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Resuming new generation announces every Agent turn paused at a read of Spaces again (inner#2522, design 3.4).
 *
 * While new generation is paused, the Project page's answer to such a read is refused with 503 `generation_paused`
 * and the page forgets it without a timer, as for a busy turn. The page answers again only when it is told: so
 * `generationAdmissionControl.resume()`, once it closed a pause, publishes one `chat:awaiting-read` for each
 * conversation on the awaiting-read sets the server keeps, and says how many it announced. Real Postgres and Redis;
 * the event is read on a dedicated subscriber connection, as collab reads it.
 *
 * The suite's Redis is its own container, and every case starts with no awaiting-read set, so the counts are exact.
 */

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chatAwaitingReadChannelName,
  createRedisClient,
  env,
  getRedis,
  initCore,
  listChatAwaitingReads,
  loadLocales,
} from "@breatic/core";
import * as domain from "@domain/index.js";

let subscriber: ReturnType<typeof createRedisClient>;
let heard: unknown[] = [];

beforeAll(async () => {
  initCore(process.env);
  loadLocales();
  subscriber = createRedisClient(env.REDIS_STREAM_URL, { name: "resume-reads-subscriber" });
  await subscriber.connect();
  subscriber.on("message", (_channel: string, message: string) => heard.push(JSON.parse(message)));
  await subscriber.subscribe(chatAwaitingReadChannelName());
  await domain.generationAdmissionControl.resume("test-setup");
});

beforeEach(async () => {
  const keys = await getRedis().keys(`${env.REDIS_KEY_PREFIX}:server:chat-awaiting-read:*`);
  if (keys.length > 0) await getRedis().del(...keys);
  heard = [];
});

afterEach(async () => {
  await domain.generationAdmissionControl.resume("test-cleanup");
});

afterAll(async () => {
  await subscriber?.quit();
});

/**
 * The awaiting-read set of one user in one project, spelled as the server's running-turns service keeps it.
 * @param userId - The user.
 * @param projectId - The project.
 * @returns The Redis key.
 */
function literalKey(userId: string, projectId: string): string {
  return `${env.REDIS_KEY_PREFIX}:server:chat-awaiting-read:${userId}:${projectId}`;
}

/**
 * Two users, each in their own project, each with one conversation paused at a read.
 * @returns The waiting conversations.
 */
async function seedTwoWaiting(): Promise<Array<{ userId: string; projectId: string; conversationId: string }>> {
  const waiting = [
    { userId: randomUUID(), projectId: randomUUID(), conversationId: randomUUID() },
    { userId: randomUUID(), projectId: randomUUID(), conversationId: randomUUID() },
  ];
  for (const w of waiting) await getRedis().sadd(literalKey(w.userId, w.projectId), w.conversationId);
  return waiting;
}

/**
 * Let any publish already made reach the subscriber.
 * @returns When a round trip on the publishing side has passed and a little more.
 */
async function delivered(): Promise<void> {
  await new Promise((r) => setTimeout(r, 200));
}

describe("the awaiting-read sets in core", () => {
  it("listChatAwaitingReads lists every member of every user's and project's set", async () => {
    const waiting = await seedTwoWaiting();
    const second = randomUUID();
    await getRedis().sadd(literalKey(waiting[0]!.userId, waiting[0]!.projectId), second);
    const listed = await listChatAwaitingReads();
    const byConversation = (a: { conversationId: string }, b: { conversationId: string }): number => a.conversationId.localeCompare(b.conversationId);
    expect([...listed].sort(byConversation)).toEqual(
      [...waiting, { userId: waiting[0]!.userId, projectId: waiting[0]!.projectId, conversationId: second }].sort(byConversation),
    );
  });

  it("listChatAwaitingReads answers nothing when no set exists", async () => {
    expect(await listChatAwaitingReads()).toEqual([]);
  });
});

describe("generationAdmissionControl.resume", () => {
  it("announces each conversation paused at a read once, says how many, and leaves the sets as they were", async () => {
    const waiting = await seedTwoWaiting();
    await domain.generationAdmissionControl.pause("deploy-test");

    const answer = await domain.generationAdmissionControl.resume("deploy-test");

    expect(answer).toMatchObject({ wasPaused: true, announcedReads: 2 });
    await vi.waitFor(() => expect(heard).toHaveLength(2));
    await delivered();
    const byConversation = (a: unknown, b: unknown): number =>
      (a as { conversationId: string }).conversationId.localeCompare((b as { conversationId: string }).conversationId);
    expect([...heard].sort(byConversation)).toEqual(
      waiting.map((w) => ({ type: "chat:awaiting-read", ...w })).sort(byConversation),
    );
    for (const w of waiting) expect(await getRedis().smembers(literalKey(w.userId, w.projectId))).toEqual([w.conversationId]);
  });

  it("announces nothing and says zero when no pause was open, even with conversations paused at a read", async () => {
    const waiting = await seedTwoWaiting();

    const answer = await domain.generationAdmissionControl.resume("deploy-test");

    expect(answer).toMatchObject({ wasPaused: false, announcedReads: 0 });
    await delivered();
    expect(heard).toEqual([]);
    for (const w of waiting) expect(await getRedis().smembers(literalKey(w.userId, w.projectId))).toEqual([w.conversationId]);
  });

  it("says zero when a pause closes with no conversation paused at a read", async () => {
    await domain.generationAdmissionControl.pause("deploy-test");

    const answer = await domain.generationAdmissionControl.resume("deploy-test");

    expect(answer).toMatchObject({ wasPaused: true, announcedReads: 0 });
    await delivered();
    expect(heard).toEqual([]);
  });
});
