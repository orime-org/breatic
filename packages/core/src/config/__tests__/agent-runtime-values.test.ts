// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Three figures this build reads from `config/agent.yaml` rather than source.
 *
 * The model is one of them because a model id is data, not a choice made in
 * code. The other two are on the path between pressing send and the first
 * frame arriving: how often the server says the stream is alive, and how many
 * messages one page of a conversation holds. Both were literals -- the beat
 * in `shared/src/agent/sse-events.ts`, the page size in the message repo as
 * `MAX_HISTORY = 50`, a figure with no recorded reason.
 *
 * How many missed beats mean the stream is gone stays in code at three, and
 * deliberately: the server garbage collects, two misses in a row happen to a
 * healthy stream, and a deployment that tuned this down would start killing
 * turns that were doing fine.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { agentConfigSchemaForTests } from "@core/config/loader.js";

/** The model every chat turn and every consolidation runs on. */
const MODEL = "deepseek/deepseek-v4.1-flash-1214";

/**
 * The shipped `config/agent.yaml`, parsed.
 *
 * Read straight off disk rather than through `getAgentConfig`, which wants
 * the environment loaded first. What is being checked here is the file we
 * ship, so the file is what gets opened.
 * @returns Its top-level keys and values.
 */
function shippedConfig(): Record<string, unknown> {
  const path = resolve(import.meta.dirname, "../../../../../config/agent.yaml");
  return parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

/**
 * Every default the schema hands back when the file says nothing.
 * @returns The parsed defaults.
 */
function defaults(): Record<string, unknown> {
  return agentConfigSchemaForTests.parse({});
}

describe("the model this build talks to", () => {
  it("is DeepSeek V4.1 Flash 1214 in the shipped config", () => {
    const config = shippedConfig();
    expect(config.default_model).toBe(MODEL);
    // Consolidation stays on this one model whatever model a conversation
    // picked.
    expect(config.consolidation_model).toBe(MODEL);
  });

  it("is the schema default too, so a missing key cannot resurrect the old one", () => {
    const parsed = defaults();
    expect(parsed.default_model).toBe(MODEL);
    expect(parsed.consolidation_model).toBe(MODEL);
  });

  it("has a direct price, so a deployment that reaches DeepSeek directly still starts", () => {
    // Through OpenRouter the call reports its own cost; with a DeepSeek key the
    // startup check (`assertModelsPriced`) refuses to run a model with no price.
    const path = resolve(import.meta.dirname, "../../../../../config/provider/llm.yaml");
    const llm = parse(readFileSync(path, "utf8")) as { prices: Record<string, Array<Record<string, unknown>>> };
    expect(llm.prices[MODEL]?.[0]).toMatchObject({
      input_cache_hit_per_mtok: 0.006,
      input_cache_miss_per_mtok: 0.3,
      output_per_mtok: 1.2,
    });
  });
});

describe("the models the user can pick (inner#2335)", () => {
  it("lists MiniMax M4, Gemini 4 Neon and GPT 6.3 Astra in the shipped config exactly as the schema default does", () => {
    const shipped = shippedConfig().chat_models;
    expect(shipped).toContainEqual({ id: "minimax/minimax-m4", name: "MiniMax M4" });
    expect(shipped).toContainEqual({ id: "google/gemini-4-neon", name: "Gemini 4 Neon" });
    expect(shipped).toContainEqual({ id: "openai/gpt-6.3-astra", name: "GPT 6.3 Astra" });
    expect(shipped).toEqual(defaults().chat_models);
  });
});

describe("how long a cached prompt prefix lives", () => {
  it("is an hour in the shipped config and by default", () => {
    expect(shippedConfig().prompt_cache_ttl).toBe("1h");
    expect(defaults().prompt_cache_ttl).toBe("1h");
  });
});

describe("the figures on the path from pressing send to the first frame", () => {
  it("declares how often the server says the stream is alive", () => {
    expect(defaults().sse_heartbeat_interval_ms).toBe(5000);
    expect(shippedConfig().sse_heartbeat_interval_ms).toBe(5000);
  });

  it("declares how often an open conversation list asks which conversations are running", () => {
    // Both halves: the yaml ships the figure, the schema answers for a
    // deployment whose file does not carry the key (#1394).
    expect(defaults().running_poll_interval_ms).toBe(5000);
    expect(shippedConfig().running_poll_interval_ms).toBe(5000);
  });

  it("rejects a running poll interval that is not a positive whole number", () => {
    // It reaches a browser timer: zero or a negative is a list that asks
    // without pause, a fraction is not an interval a timer takes.
    for (const bad of [0, -1, 1.5]) {
      expect(agentConfigSchemaForTests.safeParse({ running_poll_interval_ms: bad }).success).toBe(false);
    }
  });

  it("declares how many messages one page of a conversation holds", () => {
    // Thirty, the same figure `conversation_page_size` already uses: the two
    // are the same kind of dial and whoever reads this file should not have
    // to hold two numbers. The 50 it replaces had no reason written anywhere.
    expect(defaults().message_page_size).toBe(30);
    expect(shippedConfig().message_page_size).toBe(30);
  });

  it("declares how many sent messages the arrows in the chat box go back through", () => {
    expect(defaults().composer_history_max_messages).toBe(50);
    expect(shippedConfig().composer_history_max_messages).toBe(50);
    for (const bad of [0, -1, 1.5]) {
      expect(agentConfigSchemaForTests.safeParse({ composer_history_max_messages: bad }).success).toBe(false);
    }
  });

  it("declares how much a model may write about one piece of media", () => {
    // Both halves, because the yaml ships with the image and the schema's
    // default is what a deployment without that key would get: a figure raised
    // in one place and left behind in the other is one value with two answers,
    // and nothing reports the disagreement.
    expect(defaults().understand_media_max_output_tokens).toBe(8192);
    expect(shippedConfig().understand_media_max_output_tokens).toBe(8192);
  });

  it("declares the smallest read budget a media body gets", () => {
    // The budget is the file's size over the rate, and three bytes at 65536 a
    // second is 0.046ms. Both halves, for the reason the ceiling above needs
    // both: the yaml ships the figure and the schema answers for a deployment
    // whose file does not carry that key.
    expect(defaults().understand_media_read_floor_ms).toBe(5000);
    expect(shippedConfig().understand_media_read_floor_ms).toBe(5000);
  });

  it("rejects an output ceiling too low to finish a description", () => {
    // Measured: 2048 returns about a third of the text 8192 does, so a figure
    // below the floor is not a shorter answer, it is a sentence that stops.
    for (const bad of [1, 8, 512, 65_536, 4096.5]) {
      expect(
        agentConfigSchemaForTests.safeParse({ understand_media_max_output_tokens: bad }).success,
      ).toBe(false);
    }
  });

  it("rejects a page size or interval that is not a positive whole number", () => {
    // These reach a timer and a SQL limit. A zero, a negative or a fraction
    // is not a slower stream or a shorter page -- it is a stream that never
    // says anything and a page that returns nothing.
    for (const bad of [0, -1, 1.5]) {
      expect(agentConfigSchemaForTests.safeParse({ message_page_size: bad }).success).toBe(
        false,
      );
      expect(
        agentConfigSchemaForTests.safeParse({ sse_heartbeat_interval_ms: bad }).success,
      ).toBe(false);
    }
  });
});

describe("the memory keep line", () => {
  it("takes the keep line and the overflow numbers the file ships with", () => {
    const config = shippedConfig();
    // Read off disk, so editing a line in the file is what this answers.
    // Presence is asserted first: absent, the schema hands back its own
    // defaults and the values checked would be ones nobody ships.
    expect(typeof config.memory_keep_tokens).toBe("number");
    expect(config.context_window_fallback_tokens).toBe(1_000_000);
    expect(config.overflow_folds_per_turn).toBe(2);
    expect(config.memory_index_max_entries).toBe(200);
    expect(config.memory_progress_max_chars).toBe(2000);
    expect(
      agentConfigSchemaForTests.safeParse({
        memory_keep_tokens: config.memory_keep_tokens,
        context_window_fallback_tokens: config.context_window_fallback_tokens,
        overflow_folds_per_turn: config.overflow_folds_per_turn,
        memory_index_max_entries: config.memory_index_max_entries,
        memory_progress_max_chars: config.memory_progress_max_chars,
      }).success,
    ).toBe(true);
  });

  it("refuses ceilings that take the keep line exactly", () => {
    // The line the pass runs to is the keep line less the reserve. Take
    // exactly the whole of it and that line is zero: the loop's `remaining
    // <= keep` is false only while something is left, so a fold takes every
    // turn there is. The reserve is 2 × (entries × 159 + progress), which
    // 1000 entries and a 91000-character note bring to 500000.
    expect(
      agentConfigSchemaForTests.safeParse({
        memory_keep_tokens: 500_000,
        memory_index_max_entries: 1000,
        memory_progress_max_chars: 91_000,
      }).success,
    ).toBe(false);
    // One character under it passes, which is what makes the line above a
    // boundary rather than a range.
    expect(
      agentConfigSchemaForTests.safeParse({
        memory_keep_tokens: 500_000,
        memory_index_max_entries: 1000,
        memory_progress_max_chars: 90_999,
      }).success,
    ).toBe(true);
  });

  it("refuses memory ceilings that leave a pass nothing to run to", () => {
    // A pass runs to the keep line less the room the fold may add to memory,
    // so the memory ceilings together have to leave something under it. Take
    // more and the line goes negative, which the loop reads as "never stop".
    expect(
      agentConfigSchemaForTests.safeParse({
        memory_keep_tokens: 500_000,
        memory_index_max_entries: 5000,
      }).success,
    ).toBe(false);
    expect(
      agentConfigSchemaForTests.safeParse({
        memory_keep_tokens: 500_000,
        memory_progress_max_chars: 400_000,
      }).success,
    ).toBe(false);
  });

  it.each([
    ["server", "../../../../server/src/index.ts"],
    ["worker", "../../../../worker/src/index.ts"],
  ])("is read by the %s at startup, not on the first request", (_name, path) => {
    // The reader is lazy, like every config reader here, so a file the schema
    // now refuses would otherwise be found by whoever spoke first: a 500 for
    // them, a process that started fine and a healthz still green behind it.
    // What is asserted is only that the call is still in the entry — whether
    // it exits is the entry's own `await exitProcess(1)`, three lines below it.
    const entry = readFileSync(resolve(import.meta.dirname, path), "utf8");
    // The call, and the exit that makes it a preflight rather than a read.
    // Matching the call alone passes on one sitting in a comment, or on one
    // whose failure is swallowed — either of which starts the process on a
    // config the schema refuses.
    expect(entry).toMatch(
      /\n\s*getAgentConfig\(\);\n\} catch \(err\) \{[\s\S]{0,300}?await exitProcess\(1\);/,
    );
  });
});

describe("the fold trigger line (inner#1879)", () => {
  it("ships a trigger of 750,000, a keep line of 300,000 and an output ceiling of 128,000", () => {
    const config = shippedConfig();

    expect(config.fold_trigger_tokens).toBe(750_000);
    expect(config.memory_keep_tokens).toBe(300_000);
    expect(config.max_output_tokens).toBe(128_000);
    expect(config.length_continuations_per_turn).toBe(3);
  });

  it("defaults to the shipped figures", () => {
    expect(defaults().fold_trigger_tokens).toBe(750_000);
    expect(defaults().max_output_tokens).toBe(128_000);
    expect(defaults().length_continuations_per_turn).toBe(3);
  });

  it("refuses a keep line at or above the trigger, which would fold again on the next call", () => {
    // A fold stops once what remains is under the keep line, and the next
    // call reports at least that much. With the keep line at the trigger the
    // count is back on the line at once, and every call pays for a fold.
    const at = agentConfigSchemaForTests.safeParse({ fold_trigger_tokens: 750_000, memory_keep_tokens: 750_000 });
    const under = agentConfigSchemaForTests.safeParse({ fold_trigger_tokens: 750_000, memory_keep_tokens: 749_999 });

    expect(at.success).toBe(false);
    expect(JSON.stringify(at.error?.issues)).toContain("fold_trigger_tokens");
    expect(under.success).toBe(true);
  });
});

describe("agent.yaml — the media knobs that size one another", () => {
  it("refuses a rate that puts the read budget past what a timer holds", () => {
    // The read budget is `size / rate`, handed to `AbortSignal.timeout`. A
    // figure past the timer's range is rewritten to 1ms, so every video and
    // every audio clip would fail instantly and be reported as slow. Refusing
    // at load puts the complaint in front of whoever typed the number.
    const parsed = agentConfigSchemaForTests.safeParse({
      ...shippedConfig(),
      understand_media_max_bytes: 31_457_280,
      understand_media_min_bytes_per_sec: 14,
    });

    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.error?.issues)).toContain("understand_media_min_bytes_per_sec");
  });

  it("takes the shipped pair", () => {
    expect(agentConfigSchemaForTests.safeParse(shippedConfig()).success).toBe(true);
  });

  it("refuses a ceiling past what the endpoint takes from any of the three", () => {
    // Both of the endpoint's own ceilings are measured: 31,457,280 bytes for an
    // image it fetches itself, and a 100,000,000-byte request body for inline
    // media, which a file reaches as ceil(N/3)*4. The lower of the two is the
    // one a single figure has to stay under, or the refusal arrives from the
    // endpoint after the wait rather than from here before it.
    expect(
      agentConfigSchemaForTests.safeParse({ understand_media_max_bytes: 31_457_281 }).success,
    ).toBe(false);
    expect(
      agentConfigSchemaForTests.safeParse({ understand_media_max_bytes: 31_457_280 }).success,
    ).toBe(true);
  });
});
