// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What each tool of a turn is handed (inner#1315): every tool keeps the
 * turn's usage recorder, the save gets the server's storing, and the proposal
 * check gets the studio whose material counts.
 */

import { describe, it, expect } from "vitest";
import { withoutProposed } from "@breatic/shared";
import { turnToolsContext } from "@server/agent/turn-tools-context.js";
import { readCanvasesOf, readDocumentsOf, type ReplayRow } from "@server/agent/history-replay.js";

const usage = { recordServiceCall: () => undefined, recordModelCall: () => undefined } as never;
const saveToStorage = async () => ({ url: "u", mimeType: "image/png", width: 1, height: 1 });
const tools = {
  web_search: {},
  understand_media: {},
  save_image: {},
  propose_canvas_action: {},
  propose_document_edit: {},
  list_generation_models: {},
  get_generation_template: {},
  search_conversations: {},
  read_conversation: {},
  read_node_history: {},
  list_project_activity: {},
  save_memory: {},
  delete_memory: {},
  read_memory: {},
};
const records = { spaceName: () => undefined } as never;
const memory = { read: async () => [] } as never;
const completionWaits = { register: () => { throw new Error("no wait is registered here"); } };

describe("turnToolsContext", () => {
  const readDocuments = [{ spaceId: "d1", spaceName: "Storyboard", blocks: [] }];
  const readCanvases = [{ spaceId: "c1", spaceName: "Cast", nodes: [], edges: [] }];
  const readPages = async () => ({ pages: [], usage: { wallMs: 0, cpuUsec: null } });
  const context = turnToolsContext(tools, usage, { saveToStorage, studioId: "s1", readDocuments, readCanvases, records, memory, readPages, completionWaits });

  it("keeps the usage recorder on every tool", () => {
    for (const name of Object.keys(tools)) expect(context[name]).toMatchObject({ usage });
  });

  it("hands the save its storing", () => {
    expect(context.save_image).toMatchObject({ usage, saveToStorage });
  });

  it("hands media understanding the same canonical storage capability", () => {
    expect(context.understand_media).toMatchObject({ usage, saveToStorage, studioId: "s1", completionWaits });
    expect(context.understand_media?.resolveCanonicalMediaSource).toEqual(expect.any(Function));
  });

  it("hands the proposal check the studio", () => {
    expect(context.propose_canvas_action).toMatchObject({ usage, studioId: "s1" });
  });

  it("hands the canvas proposal the canvases the conversation read (inner#2039)", () => {
    expect(context.propose_canvas_action).toEqual({ usage, studioId: "s1", readCanvases });
  });

  it("hands the catalog tools the studio whose payer's keys a run goes out on (inner#1953)", () => {
    expect(context.list_generation_models).toMatchObject({ usage, studioId: "s1" });
    expect(context.get_generation_template).toMatchObject({ usage, studioId: "s1" });
  });

  it("hands the document proposal the documents the conversation read (inner#2258)", () => {
    expect(context.propose_document_edit).toMatchObject({ usage, readDocuments });
  });

  it("hands the four record tools the turn's records", () => {
    for (const name of ["search_conversations", "read_conversation", "read_node_history", "list_project_activity"]) {
      expect(context[name]).toEqual({ usage, records });
    }
  });

  it("hands the three memory tools the turn's memory (#1363)", () => {
    for (const name of ["save_memory", "delete_memory", "read_memory"]) {
      expect(context[name]).toEqual({ usage, memory });
    }
  });

  it("gives other tools nothing more", () => {
    expect(Object.keys(context.web_search ?? {})).toEqual(["usage"]);
  });
});

describe("turnToolsContext for web_fetch (inner#1664)", () => {
  const readPages = async () => ({ pages: [], usage: { wallMs: 0, cpuUsec: null } });
  const context = turnToolsContext({ web_search: {}, web_fetch: {} }, usage, { saveToStorage, studioId: "s1", readDocuments: [], readCanvases: [], records, memory, readPages, completionWaits });

  it("hands web_fetch the turn's page read beside its usage recorder", () => {
    expect(context.web_fetch).toEqual({ usage, readPages });
  });

  it("gives web_search nothing more than its usage recorder", () => {
    expect(context.web_search).toEqual({ usage });
  });
});

describe("readDocumentsOf (inner#2258)", () => {
  const block = (id: string): { id: string; type: string; text: string; lossy: boolean; partial: boolean } =>
    ({ id, type: "paragraph", text: id, lossy: false, partial: false });

  /**
   * A reply row whose reads showed these documents.
   * @param readDocuments - The documents, by read call.
   * @returns The row.
   */
  function reply(readDocuments: Record<string, unknown[]>): ReplayRow {
    return { role: "assistant", content: "", parts: [], forModel: { messages: [], readDocuments } } as unknown as ReplayRow;
  }

  it("is each document as the conversation last read it, whole or in part", () => {
    const whole = { spaceId: "d1", spaceName: "Storyboard", blocks: [block("a"), block("b")] };
    const part = { spaceId: "d1", spaceName: "Storyboard", blocks: [block("b")], first: 2 };
    const other = { spaceId: "d2", spaceName: "Notes", blocks: [block("x")] };

    expect(readDocumentsOf([reply({ r1: [whole, other] }), reply({ r2: [part] })])).toEqual([part, other]);
  });

  it("forgets what a turn the content filter ended read, whichever of its replies read it (inner#2472)", () => {
    const older = { spaceId: "d1", spaceName: "Storyboard", blocks: [block("a")] };
    const newer = { spaceId: "d1", spaceName: "Storyboard", blocks: [block("a"), block("b")] };
    const at = (turnIndex: number, row: ReplayRow, parts: unknown[] = []): ReplayRow => ({ ...row, turnIndex, parts }) as unknown as ReplayRow;
    const refused = [{ type: "failed", reason: "content_blocked" }];

    expect(readDocumentsOf([at(1, reply({ r1: [older] })), at(2, reply({ r2: [newer] })), at(2, reply({}), refused)])).toEqual([older]);
    expect(readDocumentsOf([at(1, reply({ r1: [older] })), at(2, reply({ r2: [newer] }), [{ type: "failed" }])])).toEqual([newer]);
  });

  it("is nothing for a conversation that read no document", () => {
    const user = { role: "user", content: "hi", parts: [], forModel: { messages: [] } } as unknown as ReplayRow;
    expect(readDocumentsOf([user, reply({})])).toEqual([]);
  });
});

describe("readCanvasesOf (inner#2039 design 5.1)", () => {
  type Node = { id: string; type: string; name: string; locked: boolean; text?: string; generation?: Record<string, unknown>; partial: boolean; cut: string[] };
  type Canvas = { spaceId: string; spaceName: string; nodes: Node[]; edges: Array<{ source: string; target: string }> };

  /**
   * A node as a read records it.
   * @param id - Its id.
   * @param prompt - Its prompt.
   * @returns The node.
   */
  const node = (id: string, prompt: string): Node => ({
    id,
    type: "image",
    name: id,
    locked: false,
    generation: { mode: "t2i", model: "nano-banana-2", params: {}, prompt, outputCount: 1 },
    partial: false,
    cut: [],
  });

  /**
   * A reply row whose Space requests read these canvases.
   * @param readCanvases - The canvases, by read call.
   * @returns The row.
   */
  function reply(readCanvases: Record<string, unknown>): ReplayRow {
    return { role: "assistant", content: "", parts: readParts(readCanvases), forModel: { messages: [], readCanvases } } as unknown as ReplayRow;
  }

  /**
   * The Space requests a reply made.
   * @param readCanvases - What they read, by call.
   * @returns Their parts.
   */
  function readParts(readCanvases: Record<string, unknown>): unknown[] {
    return Object.keys(readCanvases).map((id) => ({ type: "tool", toolCallId: id, toolName: "request_space_content", input: {}, status: "success", output: {} }));
  }

  /**
   * A user row attaching a piece of a canvas that carries its read record.
   * @param read - The record.
   * @returns The row.
   */
  function attached(read: Canvas): ReplayRow {
    const chip = { id: "canvas-1-x", type: "canvas", name: "", data_snapshot: { nodes: [], edges: [], read } };
    return { role: "user", content: "", parts: [{ type: "attachment", chip }], forModel: { messages: [] } } as unknown as ReplayRow;
  }

  /**
   * The canvases with their nodes and edges in one order, so two reads merged in either order compare.
   * @param canvases - The canvases.
   * @returns The same canvases, sorted.
   */
  function sorted(canvases: readonly Canvas[]): Canvas[] {
    return [...canvases]
      .sort((a, b) => a.spaceId.localeCompare(b.spaceId))
      .map((canvas) => ({
        ...canvas,
        nodes: [...canvas.nodes].sort((a, b) => a.id.localeCompare(b.id)),
        edges: [...canvas.edges].sort((a, b) => `${a.source}>${a.target}`.localeCompare(`${b.source}>${b.target}`)),
      }));
  }

  it("is each canvas a Space request read, as stored beside the reply", () => {
    const cast: Canvas = { spaceId: "c1", spaceName: "Cast", nodes: [node("a", "one")], edges: [] };
    expect(readCanvasesOf([reply({ r1: [cast] })])).toEqual([cast]);
  });

  it("is each canvas a user's attached piece carried, from its read key", () => {
    const cast: Canvas = { spaceId: "c1", spaceName: "Cast", nodes: [node("a", "one"), node("b", "two")], edges: [{ source: "a", target: "b" }] };
    expect(readCanvasesOf([attached(cast)])).toEqual([cast]);
  });

  it("is what a message sent while a reply ran attached, where the reply took it in", () => {
    const cast: Canvas = { spaceId: "c1", spaceName: "Cast", nodes: [node("a", "old")], edges: [] };
    const now: Canvas = { ...cast, nodes: [node("a", "new")] };
    const taken = { type: "user-message", id: "m1", sentAt: "2026-12-11T00:00:00.000Z", parts: [...attached(now).parts, { type: "text", text: "and this" }] };
    const row = (parts: unknown[]): ReplayRow => ({ ...reply({ r1: [cast] }), parts }) as unknown as ReplayRow;
    expect(readCanvasesOf([row([...readParts({ r1: [cast] }), taken])])).toEqual([now]);
    expect(readCanvasesOf([row([taken, ...readParts({ r1: [cast] })])])).toEqual([cast]);
  });

  it("forgets what a turn the content filter ended read or had attached, and still drops the nodes it proposed to change (inner#2472)", () => {
    const older: Canvas = { spaceId: "c1", spaceName: "Cast", nodes: [node("a", "old"), node("b", "kept")], edges: [] };
    const newer: Canvas = { ...older, nodes: [node("a", "new"), node("b", "new")] };
    const at = (turnIndex: number, row: ReplayRow, more: unknown[] = []): ReplayRow => ({ ...row, turnIndex, parts: [...row.parts, ...more] }) as unknown as ReplayRow;
    const proposal = { type: "tool", toolCallId: "p1", toolName: "propose_canvas_action", input: {}, status: "success", output: { spaceId: "c1", nodes: [{ existing: "a", before: {} }] } };
    const refused = { type: "failed", reason: "content_blocked" };

    expect(readCanvasesOf([at(1, reply({ r1: [older] })), at(2, attached(newer)), at(2, reply({ r2: [newer] }), [refused])])).toEqual([older]);
    expect(readCanvasesOf([at(1, reply({ r1: [older] })), at(2, reply({ r2: [newer] }), [proposal, refused])])).toEqual([{ ...older, nodes: [node("b", "kept")] }]);
  });

  it("keeps each node as its newest read showed it, whichever way it was read, and the nodes older reads alone showed", () => {
    const first: Canvas = { spaceId: "c1", spaceName: "Cast", nodes: [node("a", "old"), node("b", "kept")], edges: [] };
    const second: Canvas = { spaceId: "c1", spaceName: "Cast, renamed", nodes: [node("a", "new")], edges: [] };
    expect(sorted(readCanvasesOf([reply({ r1: [first] }), attached(second)]))).toEqual(
      sorted([{ spaceId: "c1", spaceName: "Cast, renamed", nodes: [node("a", "new"), node("b", "kept")], edges: [] }]),
    );
    expect(sorted(readCanvasesOf([attached(second), reply({ r1: [first] })]))).toEqual(
      sorted([{ spaceId: "c1", spaceName: "Cast", nodes: [node("a", "old"), node("b", "kept")], edges: [] }]),
    );
  });

  it("decides each edge by the newest read of the node it goes into", () => {
    const wired: Canvas = { spaceId: "c1", spaceName: "Cast", nodes: [node("a", "1"), node("b", "2")], edges: [{ source: "a", target: "b" }] };
    const unwired: Canvas = { spaceId: "c1", spaceName: "Cast", nodes: [node("a", "1"), node("b", "2")], edges: [] };
    const oneEnd: Canvas = { spaceId: "c1", spaceName: "Cast", nodes: [node("a", "1")], edges: [] };

    expect(readCanvasesOf([reply({ r1: [wired] }), reply({ r2: [unwired] })])[0]?.edges).toEqual([]);
    expect(readCanvasesOf([reply({ r1: [wired] }), reply({ r2: [oneEnd] })])[0]?.edges).toEqual([{ source: "a", target: "b" }]);
    const target: Canvas = { spaceId: "c1", spaceName: "Cast", nodes: [node("b", "2")], edges: [] };
    expect(readCanvasesOf([reply({ r1: [wired] }), reply({ r2: [target] })])[0]?.edges).toEqual([]);
    expect(readCanvasesOf([reply({ r1: [target] }), reply({ r2: [{ ...target, edges: wired.edges }] })])[0]?.edges).toEqual([{ source: "a", target: "b" }]);
    expect(readCanvasesOf([reply({ r1: [unwired] }), attached(wired)])[0]?.edges).toEqual([{ source: "a", target: "b" }]);
  });

  it("keeps two canvases apart", () => {
    const cast: Canvas = { spaceId: "c1", spaceName: "Cast", nodes: [node("a", "1")], edges: [] };
    const props: Canvas = { spaceId: "c2", spaceName: "Props", nodes: [node("a", "2")], edges: [] };
    expect(sorted(readCanvasesOf([reply({ r1: [cast, props] })]))).toEqual(sorted([cast, props]));
  });

  it("is nothing for a conversation that read no canvas, and reads past a row whose record does not parse", () => {
    const user = { role: "user", content: "hi", parts: [{ type: "text", text: "hi" }], forModel: { messages: [] } } as unknown as ReplayRow;
    const broken = reply({ r1: [{ spaceId: 7 }] });
    const cast: Canvas = { spaceId: "c1", spaceName: "Cast", nodes: [node("a", "1")], edges: [] };
    expect(readCanvasesOf([user, reply({})])).toEqual([]);
    expect(readCanvasesOf([broken, reply({ r2: [cast] })])).toEqual([cast]);
  });

  /**
   * A reply row that proposed changes on a canvas, after reading it.
   * @param spaceId - The canvas.
   * @param nodes - The proposal's nodes: which existing node each is, and what it changes from.
   * @param readCanvases - The canvases the reply read before proposing, by read call.
   * @returns The row.
   */
  function proposedOn(spaceId: string, nodes: Array<{ existing?: string; before?: Record<string, unknown> }>, readCanvases: Record<string, Canvas[]> = {}): ReplayRow {
    const proposal = { type: "tool", toolCallId: "p1", toolName: "propose_canvas_action", input: {}, status: "success", output: { placed: true, spaceId, nodes, edges: [] } };
    return { role: "assistant", content: "", parts: [...readParts(readCanvases), proposal], forModel: { messages: [], readCanvases } } as unknown as ReplayRow;
  }

  it("forgets a node a later proposal changes, so the next proposal on it reads it again, and keeps the edges at it", () => {
    const cast: Canvas = { spaceId: "c1", spaceName: "Cast", nodes: [node("a", "1"), node("b", "2")], edges: [{ source: "a", target: "b" }] };
    expect(readCanvasesOf([reply({ r1: [cast] }), proposedOn("c1", [{ existing: "a", before: { name: "a" } }])])).toEqual([
      { spaceId: "c1", spaceName: "Cast", nodes: [node("b", "2")], edges: [{ source: "a", target: "b" }] },
    ]);
  });

  it("keeps a node a proposal only refers to, a node of another canvas and a read made after the proposal", () => {
    const cast: Canvas = { spaceId: "c1", spaceName: "Cast", nodes: [node("a", "1"), node("b", "2")], edges: [] };
    expect(readCanvasesOf([reply({ r1: [cast] }), proposedOn("c1", [{ existing: "a" }]), proposedOn("c2", [{ existing: "b", before: { name: "b" } }])])).toEqual([cast]);
    const again: Canvas = { spaceId: "c1", spaceName: "Cast", nodes: [node("a", "3")], edges: [] };
    expect(sorted(readCanvasesOf([reply({ r1: [cast] }), proposedOn("c1", [{ existing: "a", before: { name: "a" } }]), attached(again)]))).toEqual(
      sorted([{ spaceId: "c1", spaceName: "Cast", nodes: [node("a", "3"), node("b", "2")], edges: [] }]),
    );
  });

  it("forgets a node a reply changed after it read it in the same reply", () => {
    const cast: Canvas = { spaceId: "c1", spaceName: "Cast", nodes: [node("a", "1")], edges: [] };
    expect(readCanvasesOf([proposedOn("c1", [{ existing: "a", before: { name: "a" } }], { r1: [cast] })])).toEqual([
      { spaceId: "c1", spaceName: "Cast", nodes: [], edges: [] },
    ]);
  });

  it("forgets a node whose words @ a node the proposal removes or unwires from it, since its words lose that @", () => {
    const hero = (id: string): Record<string, unknown> => ({ ...node(id, "1"), mentions: { cover: "Cover" } });
    const cast = { spaceId: "c1", spaceName: "Cast", nodes: [node("cover", "1"), hero("a"), hero("b"), node("c", "1")], edges: ["a", "b", "c"].map((target) => ({ source: "cover", target })) };
    const left = (answer: Record<string, unknown>): string[] =>
      withoutProposed([cast] as never, { placed: true, spaceId: "c1", edges: [], ...answer }).flatMap((canvas) => canvas.nodes.map((one) => one.id));

    expect(left({ nodes: [{ existing: "cover" }, { existing: "a" }, { existing: "c" }], removeEdges: [{ fromIndex: 0, toIndex: 1 }, { fromIndex: 0, toIndex: 2 }] })).toEqual(["cover", "b", "c"]);
    expect(left({ nodes: [{ existing: "cover", remove: true, before: { name: "Cover" } }] })).toEqual(["c"]);
  });

  it("forgets, within a turn, the nodes an answer of the proposal tool changes", () => {
    const cast: Canvas = { spaceId: "c1", spaceName: "Cast", nodes: [node("a", "1"), node("b", "2")], edges: [] };
    expect(withoutProposed([cast] as never, { placed: true, spaceId: "c1", nodes: [{ existing: "b", before: { name: "b" } }, { name: "new" }], edges: [] })).toEqual([
      { spaceId: "c1", spaceName: "Cast", nodes: [node("a", "1")], edges: [] },
    ]);
    expect(withoutProposed([cast] as never, "not an answer")).toEqual([cast]);
  });
});
