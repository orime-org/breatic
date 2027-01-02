// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Property: however a run's frames travel, the reply is the same (inner#2487
 * design 9).
 *
 * A client numbers its batches and may send any of them again or ahead of
 * time: a request it thinks was lost, or two on the wire at once. It ends by
 * sending each batch the server says it is missing. The stored reply and what
 * a page reads must equal those of a client that sent every batch once.
 */
import { describe, it, expect, beforeAll, afterAll, inject } from "vitest";
import fc from "fast-check";
import postgres from "postgres";
import { initCore, loadLocales } from "@breatic/core";
import { initProvider } from "@breatic/domain";
import type { Hono } from "hono";
import { attach, seedOwner, send, turnFrames, type Seeded } from "./chat-run-harness.js";
import { createLocalAgent, finish, frames, prose, started } from "./local-agent-harness.js";

let sql: ReturnType<typeof postgres>;
let app: Hono;
let owner: Seeded;

beforeAll(async () => {
  // The key is a placeholder: what a run is told of the models needs one, and nothing here calls them.
  initCore({ ...process.env, WAVESPEED_API_KEY: "unused" });
  initProvider();
  loadLocales();
  sql = postgres(inject("DATABASE_URL"), { max: 2, prepare: false });
  const { createApp } = await import("@server/app.js");
  app = createApp();
  owner = await seedOwner(sql, app);
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

describe("the frames of a run", () => {
  it("make one reply whatever order and however often they arrive", async () => {
    const scenario = fc
      .array(fc.array(fc.string({ minLength: 1, maxLength: 12 }), { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 5 })
      .chain((batches) => fc.record({
        batches: fc.constant(batches),
        early: fc.array(fc.array(fc.integer({ min: 1, max: batches.length }), { minLength: 1, maxLength: 3 }), { maxLength: 6 }),
      }));
    const who = await createLocalAgent(app, owner);
    await fc.assert(
      fc.asyncProperty(scenario, async ({ batches, early }) => {
        await send(app, who);
        const { runId, turnIndex } = await started(app, who);
        const sent = batches.map((pieces, i) => prose(`s${i}`, ...pieces));
        const push = async (seq: number): Promise<number> => {
          const res = await frames(app, who.cookie, runId, seq, sent[seq - 1]!);
          expect(res.status).toBe(200);
          return res.json.data.next;
        };
        for (const together of early) await Promise.all(together.map(push));
        let next = 1;
        while (next <= sent.length) next = await push(next);
        const page = attach(app, who);
        await finish(app, who.cookie, runId);
        expect(turnFrames((await page).frames).slice(1, -1)).toEqual(sent.flat());
        const [reply] = await sql<{ parts: unknown }[]>`
          SELECT parts FROM conversation_messages WHERE conversation_id = ${who.conversationId} AND role = 'assistant' AND turn_index = ${turnIndex}
        `;
        expect(reply!.parts).toEqual(batches.map((pieces) => ({ type: "text", text: pieces.join("") })));
      }),
      { numRuns: 40 },
    );
  });
});
