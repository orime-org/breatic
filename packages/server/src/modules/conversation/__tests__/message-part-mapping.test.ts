// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The store keeps our shape; the wire carries the SDK's. Two functions between.
 *
 * The transport moves to the SDK's protocol and the store does not follow.
 * A model of a library decides how the library talks, not how our rows are
 * laid out -- the code can be rewritten when the dependency changes, the rows
 * that are already written cannot.
 *
 * So there is a boundary, and a boundary has two directions: what a finished
 * turn writes down, and what a conversation hands back when it is opened.
 * Both are pure functions and both are here.
 *
 * Three of our parts have no counterpart in the SDK's list. `interrupted` and
 * `failed` are things we know about a turn, not things a model streamed, so
 * they travel as data parts -- the one channel the protocol leaves open for
 * what it does not define. They are not transient: a user who reloads has
 * to still see that a turn was cut off.
 */
import { LEGACY_FAILURE_LINES, NEVER_RAN, TURNED_AWAY } from "@breatic/shared";
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import type { UIMessage } from "ai";
import { ATTACHMENT_DATA_PART, NOTHING_SAID_WHY } from "@breatic/shared";
import { NOTHING_OF_IT_RAN } from "@server/agent/tool-ending.js";
import type { MessagePart } from "@breatic/shared";
import {
  toStoredParts,
  toUiMessages,
  toUiParts,
} from "@server/modules/conversation/message-part-mapping.js";

describe("what a finished turn writes down", () => {
  it("carries a turn's ending back out the way it came in", () => {
    // The three marks make the round trip on their own: a reload reads them
    // out of storage and the panel draws from what `toUiParts` hands back,
    // so a mark that survives storage and not the way back is invisible.
    for (const [stored, wire] of [
      ["interrupted", "data-interrupted"],
      ["failed", "data-failed"],
      ["truncated", "data-truncated"],
    ] as const) {
      expect(toUiParts([{ type: stored }])).toEqual([{ type: wire, data: {} }]);
      expect(toStoredParts([{ type: wire, data: {} }] as never)).toEqual([{ type: stored }]);
    }
  });

  it("reads back the mark a reply stored before inner#1542 carries when it stopped to ask", () => {
    expect(toUiParts([{ type: "blocked" }])).toEqual([{ type: "data-blocked", data: {} }]);
  });

  it("carries how long the turn thought, both ways", () => {
    // 时长跟那四个标记同一条通道：它是我们知道的关于这一轮的事，模型没有流过
    // 它。走 data part 才能一次同时到实时流和存储，刷新之后读到的是同一个数。
    expect(toUiParts([{ type: "thinking-time", ms: 6200 }])).toEqual([
      { type: "data-thinking-time", data: { ms: 6200 } },
    ]);
    expect(toStoredParts([{ type: "data-thinking-time", data: { ms: 6200 } }] as never)).toEqual([
      { type: "thinking-time", ms: 6200 },
    ]);
  });

  it("keeps prose and reasoning as they came", () => {
    const stored = toStoredParts([
      { type: "text", text: "好的" },
      { type: "reasoning", text: "先想一下" },
    ]);

    expect(stored).toEqual([
      { type: "text", text: "好的" },
      { type: "reasoning", text: "先想一下" },
    ]);
  });

  it("folds a tool call and its result into one part", () => {
    // One use of one tool is one thing that happened. The SDK streams the
    // call and the result as states of a single part, and that is what gets
    // written: a reader should never have to pair two rows by id.
    const stored = toStoredParts([
      {
        type: "tool-web_search",
        toolCallId: "call-1",
        state: "output-available",
        input: { url: "https://example.com" },
        output: "拿到了",
      },
    ]);

    expect(stored).toEqual([
      {
        type: "tool",
        toolCallId: "call-1",
        toolName: "web_search",
        input: { url: "https://example.com" },
        status: "success",
        output: "拿到了",
      },
    ]);
  });

  it("keeps an interaction tool's payload structured", () => {
    // These tools hand back an object now that the sentinel prefix is gone.
    // Serialising it here would put the parsing back on the reader, which is
    // the thing that was just removed.
    const stored = toStoredParts([
      {
        type: "tool-ask_user",
        toolCallId: "call-2",
        state: "output-available",
        input: { question: "哪个方向？" },
        output: { question: "哪个方向？", options: ["左", "右"] },
      },
    ]);

    expect(stored[0]).toMatchObject({
      type: "tool",
      toolName: "ask_user",
      output: { question: "哪个方向？", options: ["左", "右"] },
    });
  });

  it("keeps what the model sent when its arguments were not valid JSON", () => {
    // The SDK puts what arrived on `rawInput`, and when the arguments would
    // not parse that is the raw string rather than an object. Recording an
    // empty object instead hands the model back a record of itself calling
    // the tool with nothing, next to an error about arguments it cannot see.
    const stored = toStoredParts([
      {
        type: "tool-web_search",
        toolCallId: "call-9",
        state: "output-error",
        rawInput: '{"url": broken',
        errorText: "An error occurred.",
      } as unknown as UIMessage["parts"][number],
    ]);

    expect(stored[0]).toMatchObject({ input: '{"url": broken' });
  });

  it("records a failed call as failed, without inventing why", () => {
    const stored = toStoredParts([
      {
        type: "tool-web_search",
        toolCallId: "call-3",
        state: "output-error",
        input: { url: "https://example.com" },
        errorText: "chat.tool.failure.upstream",
      },
    ]);

    // What the wire carries on that field is the line a user is shown, not
    // the reason the model needs -- two different things, and this side of
    // the boundary only ever has the first. The turn fills in the reason
    // afterwards from the callback handed the error itself; what is written
    // here stands for the case where no callback saw it, and says so.
    expect(stored[0]).toEqual({
      type: "tool",
      toolCallId: "call-3",
      toolName: "web_search",
      input: { url: "https://example.com" },
      status: "error",
      failure: NOTHING_SAID_WHY,
    });
    expect((stored[0] as { failure: { forModel: string } }).failure.forModel).not.toBe(
      "chat.tool.failure.upstream",
    );
  });

  it("marks a call whose arguments never finished arriving", () => {
    // `input-streaming` means the model was still emitting the arguments, so
    // whatever is in `input` came from a partial JSON parse.
    const stored = toStoredParts([
      {
        type: "tool-web_search",
        toolCallId: "call-9",
        state: "input-streaming",
        input: { url: "https://en.wikipedia.org/wiki/Bau" },
      },
    ]);

    expect(stored[0]).toMatchObject({ status: "pending", argumentsIncomplete: true });
  });

  it("does not mark one whose arguments arrived whole", () => {
    const stored = toStoredParts([
      {
        type: "tool-web_search",
        toolCallId: "call-10",
        state: "input-available",
        input: { url: "https://example.com" },
      },
    ]);

    expect(stored[0]).not.toHaveProperty("argumentsIncomplete");
  });

  it("does not leave a tool that never came back looking finished", () => {
    // A turn stopped mid-tool. Written as pending rather than dropped: a
    // reader that meets a call with no result would otherwise have to invent
    // an answer for a state the store could have told it.
    const stored = toStoredParts([
      {
        type: "tool-web_search",
        toolCallId: "call-4",
        state: "input-available",
        input: { url: "https://example.com" },
      },
    ]);

    expect(stored[0]).toMatchObject({ type: "tool", status: "pending" });
    expect(stored[0]).not.toHaveProperty("output");
  });
});

describe("what a conversation hands back when it is opened", () => {
  it("returns prose and reasoning to the shapes the SDK renders", () => {
    const ui = toUiParts([
      { type: "text", text: "好的" },
      { type: "reasoning", text: "先想一下" },
    ]);

    expect(ui).toEqual([
      { type: "text", text: "好的" },
      { type: "reasoning", text: "先想一下" },
    ]);
  });

  it("names the tool in the part type, the way the SDK does", () => {
    const ui = toUiParts([
      {
        type: "tool",
        toolCallId: "call-1",
        toolName: "web_search",
        input: { url: "https://example.com" },
        status: "success",
        output: "拿到了",
      },
    ]);

    expect(ui[0]).toMatchObject({
      type: "tool-web_search",
      toolCallId: "call-1",
      state: "output-available",
      output: "拿到了",
    });
  });

  it("keeps the model's copy of a result out of what the browser is sent", () => {
    // The panel draws from the tool's own answer. The model's copy is for
    // replay, and can be the size of the whole model catalogue.
    const ui = toUiParts([
      {
        type: "tool",
        toolCallId: "call-1",
        toolName: "list_generation_models",
        input: {},
        status: "success",
        output: { available: true, models: [] },
        forModel: { type: "text", value: "the models, as the model read them" },
      },
    ]);

    expect(ui[0]).not.toHaveProperty("forModel");
    expect(JSON.stringify(ui)).not.toContain("the models, as the model read them");
  });

  it("carries a stopped turn back as something the user can see", () => {
    const ui = toUiParts([{ type: "text", text: "写到一半" }, { type: "interrupted" }]);

    // A data part, because the protocol has no part meaning "this was cut
    // off" and data parts are where what it does not define goes. Not
    // transient: reloading has to show it again.
    expect(ui[1]).toMatchObject({ type: "data-interrupted" });
    expect(ui[1]).not.toHaveProperty("transient");
  });

  it("carries a failed turn back the same way", () => {
    const ui = toUiParts([{ type: "failed" }]);
    expect(ui[0]).toMatchObject({ type: "data-failed" });
  });

  it("hands an attached item back whole, ahead of the words", () => {
    const chip = {
      id: "a1",
      type: "image" as const,
      name: "cover.png",
      data_snapshot: { url: "https://cdn.example/cover.png" },
    };

    const ui = toUiParts([{ type: "attachment", chip }, { type: "text", text: "look" }]);

    expect(ui).toEqual([
      { type: ATTACHMENT_DATA_PART, data: chip },
      { type: "text", text: "look" },
    ]);
  });
});

describe("a message that goes out and comes back", () => {
  it("is the same message", () => {
    // The property that matters more than either direction on its own: the
    // boundary does not quietly lose a field. Every kind of part we store is
    // in here, including the two the SDK has no name for.
    const original: MessagePart[] = [
      { type: "text", text: "好的" },
      { type: "reasoning", text: "先想一下" },
      {
        type: "tool",
        toolCallId: "call-1",
        toolName: "web_search",
        input: { url: "https://example.com" },
        status: "success",
        output: "拿到了",
      },
      {
        type: "tool",
        toolCallId: "call-2",
        toolName: "web_search",
        input: { query: "参考图" },
        status: "error",
        failure: {
          kind: "tool_failed",
          forModel: "读不到",
          userKey: "chat.tool.failure.generic",
        },
      },
      { type: "interrupted" },
    ];

    // One field does not survive, deliberately: the model's copy of the
    // reason does not go out to the browser, so what comes back carries the
    // user's key in its place. Everything else is the same message.
    const back = toStoredParts(toUiParts(original));
    expect(back.map((p) => p.type)).toEqual(original.map((p) => p.type));
    expect(back[0]).toEqual(original[0]);
    expect(back[1]).toEqual(original[1]);
    expect(back[2]).toEqual(original[2]);
    expect(back[3]).toMatchObject({
      toolCallId: "call-2",
      status: "error",
      failure: { kind: "tool_failed", userKey: "chat.tool.failure.ourFault" },
    });
    expect(back[4]).toEqual(original[4]);
  });

  it("does not carry the model's reason out to the browser", () => {
    // The one field that deliberately does not survive the round trip. It
    // names hosts, statuses and, for a refused fetch, addresses inside the
    // network; the browser is given a key to translate and what kind of
    // ending it was, and that is the whole of it.
    const [part] = toUiParts([
      {
        type: "tool",
        toolCallId: "call-5",
        toolName: "web_search",
        input: { url: "https://example.com" },
        status: "error",
        failure: {
          kind: "tool_failed",
          forModel: "Fetching https://example.com failed: the site answered HTTP 404.",
          userKey: "chat.tool.failure.upstream",
        },
      },
    ]);

    // The status and the sentence around it. The host is not checked here:
    // `input` carries it out on purpose, because the card shows the address
    // it was asked to fetch.
    expect(JSON.stringify(part)).not.toContain("404");
    expect(JSON.stringify(part)).not.toContain("answered HTTP");
    expect(part).toMatchObject({
      state: "output-error",
      errorText: "chat.tool.failure.upstream",
      failureKind: "tool_failed",
    });
  });

  it("says which of the two endings a stopped call was", () => {
    const [part] = toUiParts([
      {
        type: "tool",
        toolCallId: "call-6",
        toolName: "web_search",
        input: { query: "x" },
        status: "error",
        failure: {
          kind: "user_aborted",
          forModel: "The user stopped this turn while the tool was still running.",
          userKey: "chat.tool.unfinished",
        },
      },
    ]);

    expect(part).toMatchObject({ failureKind: "user_aborted" });
  });
});

describe("a stored message on its way to the browser", () => {
  it("carries the row's own id, so the list keys on what the store knows", () => {
    const [message] = toUiMessages([
      {
        id: "row-1",
        role: "user",
        parts: [{ type: "text", text: "说点什么" }],
        content: "说点什么",
        ts: "2026-08-19T00:00:00Z",
        turnIndex: 3,
      },
    ]);

    expect(message?.id).toBe("row-1");
    expect(message?.role).toBe("user");
    expect(message?.parts).toEqual([{ type: "text", text: "说点什么" }]);
  });

  it("keeps the turn it belongs to, which is how the page before it is asked for", () => {
    // Paging back through a conversation is done by turn: the client holds the
    // oldest turn it has and asks for what came before. Dropping this leaves
    // it with nothing to ask with.
    const [message] = toUiMessages([
      {
        id: "row-1",
        role: "assistant",
        parts: [{ type: "text", text: "好的" }],
        content: "好的",
        ts: "2026-08-19T00:00:01Z",
        turnIndex: 3,
      },
    ]);

    expect(message?.metadata).toEqual({ turnIndex: 3, ts: "2026-08-19T00:00:01Z" });
  });

  it("drops the flat views, which the browser now works out for itself", () => {
    // `content` and `thinking` are the parts read out flat, stored twice so a
    // reader that only wants the prose does not have to walk them. On the wire
    // they would be a second copy the client has to keep in step with the
    // first, and the protocol gives it no place to put them.
    const [message] = toUiMessages([
      {
        id: "row-1",
        role: "assistant",
        parts: [
          { type: "reasoning", text: "先想一下" },
          { type: "text", text: "好的" },
        ],
        content: "好的",
        thinking: "先想一下",
        ts: "2026-08-19T00:00:01Z",
        turnIndex: 3,
      },
    ]);

    expect(message).not.toHaveProperty("content");
    expect(message).not.toHaveProperty("thinking");
    expect(message?.parts).toEqual([
      { type: "reasoning", text: "先想一下" },
      { type: "text", text: "好的" },
    ]);
  });
});

describe("a call that was turned away, read back", () => {
  it("tells the panel to draw nothing for it, and says which ending it was", () => {
    const [part] = toUiParts([
      {
        type: "tool",
        toolCallId: "tc-1",
        toolName: "ask_user",
        input: { question: "How long?" },
        status: "error",
        failure: { kind: "turned_away", forModel: "This question was not put to the user." },
      },
    ]);

    expect(part).toMatchObject({
      state: "output-error",
      errorText: TURNED_AWAY,
      failureKind: "turned_away",
    });
  });
});

describe("a call that never ran (inner#1620)", () => {
  it("reads back with the mark that draws nothing", () => {
    const [part] = toUiParts([
      {
        type: "tool",
        toolCallId: "tc-1",
        toolName: "web_search",
        input: { query: "q" },
        status: "error",
        failure: { kind: "never_ran", forModel: NOTHING_OF_IT_RAN },
      },
    ]);
    expect(part).toMatchObject({ state: "output-error", errorText: NEVER_RAN, failureKind: "never_ran" });
  });

  it("reads a row stored before the mark existed the same way", () => {
    const [part] = toUiParts([
      {
        type: "tool",
        toolCallId: "tc-2",
        toolName: "web_search",
        input: { query: "q" },
        status: "error",
        failure: { kind: "tool_failed", forModel: NOTHING_OF_IT_RAN, userKey: LEGACY_FAILURE_LINES.generic },
      },
    ]);
    expect(part).toMatchObject({ state: "output-error", errorText: NEVER_RAN, failureKind: "never_ran" });
  });
});

describe("a failure stored under the pre-#1378 name", () => {
  it.each([
    ["tool_failed", "chat.tool.failure.upstream"],
    ["tool_failed", LEGACY_FAILURE_LINES.generic],
    ["user_aborted", "chat.tool.unfinished"],
  ])("reads a %s row keyed readerKey the same as one keyed userKey (%s)", (kind, key) => {
    /**
     * One stored failed call whose line sits under the given field name.
     * @param field - The name the row stored the line under.
     * @returns The part as the browser receives it.
     */
    const read = (field: "readerKey" | "userKey"): unknown =>
      toUiParts([
        {
          type: "tool",
          toolCallId: "tc-old",
          toolName: "web_search",
          input: { query: "q" },
          status: "error",
          failure: { kind, forModel: "the site answered 503", [field]: key },
        } as unknown as MessagePart,
      ])[0];

    expect(read("readerKey")).toEqual(read("userKey"));
    expect(read("readerKey")).toMatchObject({ errorText: key, failureKind: kind });
  });
});

describe("a questionnaire waiting for the user (inner#1542)", () => {
  it("reads back as the call, followed by the mark naming it as the card the user is shown", () => {
    const parts = toUiParts([
      { type: "tool", toolCallId: "ask-1", toolName: "ask_user", input: { questions: [] }, status: "awaiting" },
    ]);

    expect(parts).toEqual([
      { type: "tool-ask_user", toolCallId: "ask-1", input: { questions: [] }, state: "input-available" },
      { type: "data-ask-awaiting", data: { toolCallId: "ask-1" } },
    ]);
  });

  it("puts the mark after everything else the asking segment holds, where the live stream writes it", () => {
    const parts = toUiParts([
      { type: "text", text: "Two things first." },
      { type: "tool", toolCallId: "ask-1", toolName: "ask_user", input: { questions: [] }, status: "awaiting" },
      { type: "thinking-time", ms: 1200 },
    ]);

    expect(parts.map((p) => p.type)).toEqual(["text", "tool-ask_user", "data-thinking-time", "data-ask-awaiting"]);
  });

  it("reads back as an answered call once the user has answered", () => {
    const parts = toUiParts([
      {
        type: "tool",
        toolCallId: "ask-2",
        toolName: "ask_user",
        input: { questions: [] },
        status: "success",
        output: { repliedInChat: true },
      },
    ]);

    expect(parts).toEqual([
      { type: "tool-ask_user", toolCallId: "ask-2", input: { questions: [] }, state: "output-available", output: { repliedInChat: true } },
    ]);
  });
});

describe("a message taken in while the turn ran (inner#1717)", () => {
  const CHIP_A = { kind: "file", name: "brief.pdf", assetId: "a-1" } as never;
  const CHIP_B = { kind: "file", name: "moodboard.png", assetId: "a-2" } as never;
  const WIRE = {
    type: "data-user-message",
    data: { id: "m-2", words: "Make it blue", chips: [CHIP_A, CHIP_B], sentAt: "2026-11-12T08:00:00.000Z" },
  } as unknown as UIMessage["parts"][number];

  it("is stored as one part holding its attachments and words, and read back as it came (PT-01)", () => {
    const stored = toStoredParts([WIRE]);
    expect(stored).toEqual([
      {
        type: "user-message",
        id: "m-2",
        sentAt: "2026-11-12T08:00:00.000Z",
        parts: [
          { type: "attachment", chip: CHIP_A },
          { type: "attachment", chip: CHIP_B },
          { type: "text", text: "Make it blue" },
        ],
      },
    ]);
    expect(toUiParts(stored)).toEqual([WIRE]);
  });

  it("survives the round trip for any words and attachments (PT-02)", () => {
    const chip = fc.record({ kind: fc.constant("file"), name: fc.string(), assetId: fc.uuid() });
    fc.assert(
      fc.property(
        fc.uuid(),
        fc.oneof(fc.string(), fc.constantFrom("", "改成蓝色\n第二行", "line\r\nbreak")),
        fc.array(chip, { maxLength: 5 }),
        fc.date({ noInvalidDate: true }).map((d) => d.toISOString()),
        (id, words, chips, sentAt) => {
          const wire = { type: "data-user-message", data: { id, words, chips, sentAt } } as unknown as UIMessage["parts"][number];
          expect(toUiParts(toStoredParts([wire]))).toEqual([wire]);
        },
      ),
    );
  });

  it("keeps a shutdown as the reason a turn failed (PT-03)", () => {
    const wire = { type: "data-failed", data: { reason: "shutdown" } } as unknown as UIMessage["parts"][number];
    const stored = toStoredParts([wire]);
    expect(stored).toEqual([{ type: "failed", reason: "shutdown" }]);
    expect(toUiParts(stored)).toEqual([wire]);
  });
});

describe("accepted upload facts on a stopped tool", () => {
  it("retains original grant references through the SDK data channel without fabricating output", () => {
    const uploads = [{ uploadId: "url/accepted.png", deadlineAt: 123456 }];
    const part: MessagePart = { type: "tool", toolName: "save_image", toolCallId: "save-1", input: { url: "https://example.test/image" }, status: "error", acceptedUploads: uploads };
    const wire = toUiParts([part]);
    const restored = toStoredParts(wire).find((value) => value.type === "tool");
    expect(restored).toMatchObject({ toolCallId: "save-1", status: "error", acceptedUploads: uploads });
    expect(restored).not.toHaveProperty("output");
  });
  it("validates metadata on read and attaches it only to the exact original tool call", () => {
    const restored = toStoredParts([
      { type: "tool-save_image", toolCallId: "one", input: {}, state: "input-available" },
      { type: "tool-save_image", toolCallId: "two", input: {}, state: "input-available" },
      { type: "data-accepted-uploads", data: { toolCallId: "one", uploads: [{ uploadId: "original", deadlineAt: 123 }] } },
      { type: "data-accepted-uploads", data: { toolCallId: "two", uploads: [{ uploadId: "invented", deadlineAt: -1 }] } },
    ] as never);
    expect(restored[0]).toHaveProperty("acceptedUploads", [{ uploadId: "original", deadlineAt: 123 }]);
    expect(restored[1]).not.toHaveProperty("acceptedUploads");
  });
});

it("keeps an account interruption source across the custom data wire channel", () => {
  const part = { type: "interrupted", reason: "account_access" } as const;
  expect(toStoredParts(toUiParts([part]))).toEqual([part]);
});

describe("what the user answered a local Agent's program (inner#2487)", () => {
  const ASK = { type: "data-local-ask", id: "k1", data: { title: "~/Desktop/a.png", options: ["once", "deny"] } };
  const ANSWER = { type: "data-local-answer", id: "k1", data: { askId: "k1", option: "once" } };

  it("is stored with what was asked, and read back as one answer", () => {
    const stored = toStoredParts([ASK, ANSWER] as never);
    expect(stored).toEqual([{ type: "local-answer", askId: "k1", title: "~/Desktop/a.png", option: "once" }]);
    expect(toUiParts(stored)).toEqual([{ type: "data-local-answer", data: { askId: "k1", title: "~/Desktop/a.png", option: "once" } }]);
  });

  it("is not stored while nobody has answered, or for an answer to nothing", () => {
    expect(toStoredParts([ASK] as never)).toEqual([]);
    expect(toStoredParts([ANSWER] as never)).toEqual([]);
  });
});
