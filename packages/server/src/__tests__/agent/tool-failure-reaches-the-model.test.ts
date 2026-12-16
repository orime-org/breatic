// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A tool that failed is in front of the model on its very next step.
 *
 * This is the whole point of the tools throwing rather than answering, and it
 * is the one thing the pieces either side cannot show on their own: the tool
 * test proves the throw carries a reason, the storage test proves the reason
 * is written down, and neither says whether the model ever sees it.
 *
 * The model is the double; the tool is a stand-in that fails the way ours do,
 * because what it says is checked where the real ones live. What is asserted
 * is the prompt the SDK assembled, not one this file wrote.
 *
 * Only the model's half is checked here. Whether the user's half stays out
 * of the prompt is not this file's to prove: within one turn the SDK reads
 * nothing but the error's message, so an assertion here would hold no matter
 * what the code did. It is checked where it can fail — the conversion that
 * replays a stored turn, in model-messages.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { tool } from "ai";
import { z } from "zod";
import { NoUpstreamAvailable, UpstreamRequestRejected } from "@breatic/provider";
import type * as CoreModule from "@breatic/core";
import { FINISHED_ASKING_FOR_A_TOOL, saying } from "../helpers/model-double.js";
import type { ModelStreamPart } from "../helpers/model-double.js";

const addMessage = vi.fn(async (_id: string, _msg: Record<string, unknown>) => 1);

/** Every prompt the model was handed this turn, in order. */
const promptsSeen: unknown[] = [];

/** What the tool does, and how many steps the model has taken. */
const thisCase = vi.hoisted(() => ({ step: 0, uncarried: false, under: undefined as Error | undefined }));

vi.mock("@server/agent/turn-context.js", () => ({
  buildTurnContext: vi.fn(async () => ({
    memoryContext: { entries: [], migrated: [], olderCount: 0, progress: "" },
    history: [],
  })),
}));

vi.mock("@breatic/core", async (importOriginal) => {
  const { coreMock } = await import("../helpers/mock-core.js");
  const base = await coreMock(importOriginal);
  const actual = await importOriginal<typeof CoreModule>();
  return { ...base, runWithContext: actual.runWithContext, getContext: actual.getContext };
});

vi.mock("@breatic/domain", async (importOriginal) => {
  const { domainMock } = await import("../helpers/mock-core.js");
  const base = await domainMock();
  const actual = await importOriginal<Record<string, unknown>>();
  const { modelProducing } = await import("../helpers/model-double.js");
  const { carrying } = await import("@breatic/shared");
  return {
    ...base,
    streamTextRetry: actual.streamTextRetry,
    buildAgentConfig: () => ({
      modelId: "test",
      instructions: { base: "system" },
      tools: {
        // A tool that fails the way ours do: it throws, and the error carries
        // both halves of the reason. What it says is the real tools' business
        // and is checked where they live; what matters here is where each
        // half ends up.
        web_search: tool({
          description: "fetch a page",
          inputSchema: z.object({ url: z.string() }),
          execute: async (): Promise<string> => {
            if (thisCase.uncarried) throw new TypeError("cannot read properties of undefined");
            throw carrying(new Error(FOR_MODEL, { cause: thisCase.under }), {
              kind: "tool_failed",
              forModel: FOR_MODEL,
              userKey: FOR_USER,
            });
          },
        }),
      },
    }),
    finalizeTurn: async (opts: { steps: { persist?: () => Promise<void> } }) => {
      await opts.steps.persist?.();
      return [];
    },
    provider: (await import("../helpers/fake-provider.js")).fakeProvider(() =>
      modelProducing(
        () => {
          thisCase.step += 1;
          // Ask for the tool once, then speak. What it says does not matter:
          // this is about what it was handed, not what it does with it.
          return thisCase.step === 1
            ? [asksForTheTool, FINISHED_ASKING_FOR_A_TOOL]
            : saying("could not read that page");
        },
        ({ prompt }) => promptsSeen.push(prompt),
      )),
  };
});

const getMessages = vi.fn(async () => ({ messages: [], hasMore: false }));

vi.mock("@server/modules/conversation/conversation-message.repo.js", () => ({
  addMessage,
  addUserMessage: async (id: string, msg: Record<string, unknown>) => ({ turnIndex: await addMessage(id, msg), closedAsks: [] }),
  getMessages,
}));
vi.mock("@server/modules/conversation/conversation.service.js", () => ({
  getMessagesForLlm: async () => [],
  titleForTurn: vi.fn(async () => "already named"),
}));
vi.mock("@server/agent/turn-fold.js", () => ({
  foldIfTooLong: vi.fn(async () => "none"),
}));
vi.mock("@server/agent/context.js", () => ({ buildSystemPrompt: () => "system" }));

const { MainAgent } = await import("@server/agent/main-agent.js");
const { runWithContext, logger } = await import("@breatic/core");

/** The address the stubbed tool in this file is asked for, and fails on. */
const REFUSED = "https://public.example/page";

/** The model asking for the one tool this file registers. */
const asksForTheTool: ModelStreamPart = {
  type: "tool-call",
  toolCallId: "tc-1",
  toolName: "web_search",
  input: JSON.stringify({ url: REFUSED }),
};

/** The specific reason, of the kind only the model is given. */
const FOR_MODEL =
  `Fetching ${REFUSED} failed: the site answered HTTP 404. Do not fetch the same address again.`;

/** The coarse line a user is shown, which the model has no use for. */
const FOR_USER = "chat.tool.failure.upstream";

/** Run one turn of the agent against the double model, to its end. */
async function runTurn(): Promise<void> {
  await runWithContext({ userId: "u1", conversationId: "c1", projectId: "p1" }, async () => {
    const turn = await new MainAgent().chat("read that page", new AbortController().signal);
    for await (const _chunk of turn) {
      // drained
    }
  });
}

describe("what the model is handed after a tool fails", () => {
  beforeEach(() => {
    thisCase.step = 0;
    thisCase.uncarried = false;
    thisCase.under = undefined;
    promptsSeen.length = 0;
    addMessage.mockClear();
    vi.mocked(logger.warn).mockClear();
    vi.mocked(logger.error).mockClear();
  });

  it("puts the reason in front of it on the next step of the same turn", async () => {
    await runTurn();

    expect(promptsSeen.length).toBeGreaterThanOrEqual(2);
    const second = JSON.stringify(promptsSeen[1]);

    // The SDK's own way of saying "this call failed", rather than a result
    // that happens to read like a complaint.
    expect(second).toContain("error-text");
    expect(second).toContain("404");
    expect(second).toContain(REFUSED);
  });

  it("leaves a line in the log naming the tool and why it failed", async () => {
    await runTurn();

    // The tool said what went wrong, and the user was told.
    expect(logger.error).not.toHaveBeenCalledWith(expect.anything(), "agent_tool_failed");
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: "web_search",
        toolCallId: "tc-1",
        userId: "u1",
        conversationId: "c1",
        projectId: "p1",
        forModel: FOR_MODEL,
      }),
      "agent_tool_failed",
    );
  });

  it("logs a described failure as an error when our key or request was refused under it, and a warning when an upstream was down (inner#2417)", async () => {
    for (const [under, level, cause] of [
      [new UpstreamRequestRejected("m", "up", "no", [], { status: 401 }), "error", "key_refused"],
      [new NoUpstreamAvailable("m", [{ upstream: "up", kind: "failed", failure: "http_status", status: 503 }]), "warn", "upstream_unavailable"],
    ] as const) {
      thisCase.step = 0;
      thisCase.under = under;
      vi.mocked(logger.warn).mockClear();
      vi.mocked(logger.error).mockClear();
      await runTurn();
      expect(logger[level]).toHaveBeenCalledWith(expect.objectContaining({ toolName: "web_search", cause }), "agent_tool_failed");
      expect(logger[level === "warn" ? "error" : "warn"]).not.toHaveBeenCalledWith(expect.anything(), "agent_tool_failed");
    }
  });

  it("logs a throw the tool did not describe as an error", async () => {
    thisCase.uncarried = true;
    await runTurn();

    expect(logger.warn).not.toHaveBeenCalledWith(expect.anything(), "agent_tool_failed");
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ toolName: "web_search", toolCallId: "tc-1", err: expect.any(TypeError) }),
      "agent_tool_failed",
    );
  });
});
