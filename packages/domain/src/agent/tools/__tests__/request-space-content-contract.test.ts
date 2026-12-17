// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One tool reads Spaces (inner#1552); the user's page reads them by itself,
 * with no card to answer (inner#2258).
 *
 * Like `ask_user` it has no `execute`: a call is a request waiting for the
 * page, and what it read comes back as its result in a later request.
 * What only the turn knows is checked here, when the call arrives: that each
 * id is in the Space list this turn sent the model, once, that a block range
 * names a document and node ids a canvas, and the configured cap on node ids.
 */
import { describe, it, expect } from "vitest";
import { getAgentConfig } from "@breatic/core";
import type { ChatSpace } from "@breatic/shared";

import {
  ASK_USER,
  AWAITS_USER,
  BASELINE_TOOLS,
  makeRequestSpaceContentTool,
  REQUEST_SPACE_CONTENT,
  TOOL_MAP,
} from "@domain/agent/tools/index.js";
import * as domain from "@domain/index.js";

/** The Spaces this turn listed for the model. */
const LISTED: ChatSpace[] = [
  { id: "d1", name: "Storyboard", kind: "document" },
  { id: "c1", name: "Cast", kind: "canvas" },
  { id: "t1", name: "Cut", kind: "timeline" },
  { id: "x1", name: "Model", kind: "3d" },
  { id: "d2", name: "Notes", kind: "document" },
];

/** The configured caps, read the way the tool reads them. */
const caps = getAgentConfig() as unknown as {
  space_request_max_node_ids: number;
  space_read_timeout_ms: number;
};

/** One turn's tool, over this turn's Space list. */
const tool = makeRequestSpaceContentTool({ spaces: LISTED });

/** The schema, in the one shape a test can call. */
type Parsing = { safeParse: (value: unknown) => { success: boolean; error?: { issues: Array<{ message: string }> } } };

/**
 * Whether a tool accepts these arguments.
 * @param value - What the model would have sent.
 * @param on - The tool to ask; this turn's by default.
 * @returns True when the schema lets it through.
 */
function accepts(value: unknown, on: { inputSchema: unknown } = tool): boolean {
  return (on.inputSchema as Parsing).safeParse(value).success;
}

/**
 * What the schema says about arguments it refuses.
 * @param value - What the model would have sent.
 * @returns Every issue message, joined.
 */
function refusal(value: unknown): string {
  const parsed = (tool.inputSchema as Parsing).safeParse(value);
  return (parsed.error?.issues ?? []).map((issue) => issue.message).join("\n");
}

/**
 * A request for these Spaces.
 * @param spaces - The entries.
 * @returns The arguments.
 */
function asking(...spaces: Array<Record<string, unknown>>): Record<string, unknown> {
  return { reason: "To read the earlier scene.", spaces };
}

describe("the one name this tool has", () => {
  it("is request_space_content in the registry and in the list a chat turn is offered", () => {
    expect(REQUEST_SPACE_CONTENT).toBe("request_space_content");
    expect(Object.keys(TOOL_MAP)).toContain("request_space_content");
    expect(BASELINE_TOOLS).toContain("request_space_content");
  });

  it("is one of the tools a turn waits on the user for, beside ask_user and nothing else", () => {
    expect(AWAITS_USER).toEqual([ASK_USER, REQUEST_SPACE_CONTENT]);
    expect(AWAITS_USER).toEqual(["ask_user", "request_space_content"]);
  });

  it("is exported with that set from the package entry the server reads", () => {
    expect((domain as Record<string, unknown>).REQUEST_SPACE_CONTENT).toBe("request_space_content");
    expect((domain as Record<string, unknown>).AWAITS_USER).toEqual(["ask_user", "request_space_content"]);
  });
});

describe("how the tool runs", () => {
  it("has no execute, so a call waits for the user", () => {
    expect((tool as { execute?: unknown }).execute).toBeUndefined();
  });

  it("tells the model to name Spaces by the id in the list, to ask for a part with blocks or node_ids, and to call once a step", () => {
    expect(tool.description).toMatch(/\bid\b/);
    expect(tool.description).toContain("blocks");
    expect(tool.description).toContain("node_ids");
    expect(tool.description).toMatch(/once/i);
  });
});

describe("the configured caps", () => {
  it("default to a hundred node ids and twenty seconds to read", () => {
    expect(caps.space_request_max_node_ids).toBe(100);
    expect(caps.space_read_timeout_ms).toBe(20000);
  });

  it("bound how many node ids one canvas is asked for", () => {
    const nodeIds = (n: number): string[] => Array.from({ length: n }, (_, i) => `n${String(i)}`);
    expect(accepts(asking({ id: "c1", node_ids: nodeIds(caps.space_request_max_node_ids) }))).toBe(true);
    expect(accepts(asking({ id: "c1", node_ids: nodeIds(caps.space_request_max_node_ids + 1) }))).toBe(false);
  });
});

describe("what only this turn can check", () => {
  it("takes Spaces from this turn's list, whole or in part", () => {
    expect(accepts(asking({ id: "d1" }, { id: "c1" }))).toBe(true);
    expect(accepts(asking({ id: "d1", blocks: { from: 4, to: 9 } }))).toBe(true);
    expect(accepts(asking({ id: "c1", node_ids: ["n1", "n2"] }))).toBe(true);
  });

  it("takes a Space whose kind cannot be read, whose result will say so", () => {
    expect(accepts(asking({ id: "t1" }, { id: "x1" }))).toBe(true);
  });

  it("refuses an id that is not in this turn's list, and says which", () => {
    expect(accepts(asking({ id: "d404" }))).toBe(false);
    expect(refusal(asking({ id: "d404" }))).toContain("d404");
  });

  it("refuses the same Space asked for twice in one call, and says which", () => {
    expect(accepts(asking({ id: "d1" }, { id: "d1", blocks: { from: 2 } }))).toBe(false);
    expect(refusal(asking({ id: "d1" }, { id: "d1" }))).toContain("d1");
  });

  it("takes a block range only for a document, and node ids only for a canvas", () => {
    expect(accepts(asking({ id: "c1", blocks: { from: 1 } }))).toBe(false);
    expect(accepts(asking({ id: "t1", blocks: { from: 1 } }))).toBe(false);
    expect(accepts(asking({ id: "d1", node_ids: ["n1"] }))).toBe(false);
    expect(accepts(asking({ id: "x1", node_ids: ["n1"] }))).toBe(false);
    expect(refusal(asking({ id: "c1", blocks: { from: 1 } }))).toContain("c1");
    expect(refusal(asking({ id: "d1", node_ids: ["n1"] }))).toContain("d1");
  });

  it("takes a span of seconds only for a Timeline (inner#1451)", () => {
    expect(accepts(asking({ id: "t1", seconds: { from: 30, to: 60 } }))).toBe(true);
    expect(accepts(asking({ id: "t1", seconds: { from: 0 } }))).toBe(true);
    expect(accepts(asking({ id: "d1", seconds: { from: 0 } }))).toBe(false);
    expect(accepts(asking({ id: "c1", seconds: { from: 0 } }))).toBe(false);
    expect(accepts(asking({ id: "x1", seconds: { from: 0 } }))).toBe(false);
    expect(refusal(asking({ id: "c1", seconds: { from: 0 } }))).toContain("c1");
  });

  it("tells the model it reads a Timeline, whole or by seconds, and still not a 3D or Motion Space (inner#1451)", () => {
    expect(tool.description).toMatch(/timeline/i);
    expect(tool.description).toMatch(/seconds/);
    expect(tool.description).toMatch(/listed_until_seconds/);
    expect(tool.description).toMatch(/span of `seconds` that fits comes back in full/);
    expect(tool.description).toMatch(/video, picture or sound clip[^.]*`source\.url`/);
    expect(tool.description).toMatch(/in a full read a field left out holds its default/i);
    expect(tool.description).toMatch(/brief read gives no `frames`, `source`, speed, `volume`, `muted`, `placement`, `text_size`, `covered` or `gaps`/);
    expect(tool.description).toMatch(/brief read[^.]*still gives each clip's `status`/);
    expect(tool.description).not.toMatch(/timeline[^.]*has no content to read/i);
    expect(tool.description).toMatch(/3D[^.]*Motion|Motion[^.]*3D/);
  });

  it("is checked against the list the tool was built with, so a tool built with none takes no Space", () => {
    const bare = TOOL_MAP[REQUEST_SPACE_CONTENT]!();
    expect(accepts(asking({ id: "d1" }), bare)).toBe(false);
    const other = makeRequestSpaceContentTool({ spaces: [{ id: "d9", name: "Other", kind: "document" }] });
    expect(accepts(asking({ id: "d9" }), other)).toBe(true);
    expect(accepts(asking({ id: "d1" }), other)).toBe(false);
  });

  it("still holds the shape every request has", () => {
    expect(accepts({ spaces: [{ id: "d1" }] })).toBe(true);
    expect(accepts({ reason: "", spaces: [{ id: "d1" }] })).toBe(false);
    expect(accepts(asking())).toBe(false);
    expect(accepts(asking({ id: "d1", blocks: { from: 1 }, node_ids: ["n1"] }))).toBe(false);
  });
});

describe("reading Spaces without asking the user (inner#2258)", () => {
  /** The caps as they stand once a read needs no consent. */
  const config = getAgentConfig() as unknown as Record<string, unknown>;

  it("names any number of the listed Spaces in one call", () => {
    expect(accepts(asking({ id: "d1" }, { id: "c1" }, { id: "t1" }, { id: "x1" }, { id: "d2" }))).toBe(true);
  });

  it("has no cap on how many Spaces one call names, and one cap on what one call reads in total", () => {
    expect(config).not.toHaveProperty("space_request_max_spaces");
    expect(config).not.toHaveProperty("current_space_max_chars");
    expect(config.space_read_max_chars).toBe(100000);
  });

  it("caps how many selected nodes one message names", () => {
    expect(config.selected_nodes_max_items).toEqual(expect.any(Number));
    expect(Number.isInteger(config.selected_nodes_max_items) && (config.selected_nodes_max_items as number) > 0).toBe(true);
  });

  it("tells the model it reads any listed Canvas or Document, the current one included, without the user's consent", () => {
    expect(tool.description).toMatch(/current/i);
    expect(tool.description).toMatch(/canvas/i);
    expect(tool.description).toMatch(/document/i);
    expect(tool.description).not.toMatch(/declin/i);
    expect(tool.description).not.toMatch(/ask the user|let you read|the card/i);
    expect(tool.description).not.toMatch(/other than the one they have open/i);
  });

  it("asks the model for no reason, since nobody is asked to agree", () => {
    expect(tool.description).not.toMatch(/reason/i);
  });
});
