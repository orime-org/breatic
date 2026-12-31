// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The runs of local Agents on this computer (inner#2487, design 4.5 and 4.8):
 * the hidden page starts them and hears what they do; what they ask or call
 * waits here for its answer.
 */

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { DesktopProject, LocalAskOption, LocalRunEvent, LocalRunStart } from "@breatic/shared";
import { runAcp } from "@desktop/main/local-agents/acp.js";
import { failed, type Adapter, type Going } from "@desktop/main/local-agents/adapter.js";
import { runClaude } from "@desktop/main/local-agents/claude.js";
import { runCodex } from "@desktop/main/local-agents/codex.js";
import type { ToolServer } from "@desktop/main/local-agents/mcp.js";
import { isMaker, type Programs } from "@desktop/main/local-agents/programs.js";
import type { Store } from "@desktop/main/local-agents/store.js";

/** What the runs need of the client. */
export interface RunsDeps {
  store: Store;
  programs: Pick<Programs, "launch" | "signedOut">;
  tools: ToolServer;
  /** How the client introduces itself to a program. */
  who: { name: string; title: string; version: string };
  /** Where files of a run's own wait. */
  temp: string;
  /** A Project's folder, made when it has none yet. */
  folderOf(project: DesktopProject): string;
  /** Tell the page what a run does. */
  emit(runId: string, event: LocalRunEvent): void;
  /** Keep the computer from sleeping while any run goes on. */
  keepAwake(on: boolean): void;
}

/** The runs going on. */
export interface Runs {
  start(run: LocalRunStart): Promise<{ hears: boolean }>;
  say(runId: string, text: string): Promise<boolean>;
  stop(runId: string): void;
  answer(runId: string, askId: string, option: LocalAskOption): void;
  toolResult(runId: string, callId: string, result: { text: string; error?: boolean }): void;
  /** The folder a run works in; null when it is over. */
  folder(runId: string): string | null;
  stopAll(): void;
}

/** A run going on. */
interface Run {
  folder: string;
  going?: Going;
  asks: Map<string, (option: LocalAskOption) => void>;
  calls: Map<string, (result: { text: string; error?: boolean }) => void>;
}

/**
 * The runs on this computer.
 * @param deps - What they need of the client.
 * @returns The runs.
 */
export function createRuns(deps: RunsDeps): Runs {
  const runs = new Map<string, Run>();

  /**
   * A run is over: nothing of it is heard any more.
   * @param runId - The run.
   * @param run - What is known of it; another of the same id may have begun.
   * @returns False when it was over already.
   */
  const over = (runId: string, run: Run): boolean => {
    if (runs.get(runId) !== run) return false;
    runs.delete(runId);
    deps.tools.forget(runId);
    if (runs.size === 0) deps.keepAwake(false);
    return true;
  };
  /**
   * End a run's program without a word.
   * @param runId - The run.
   */
  const stop = (runId: string): void => {
    const run = runs.get(runId);
    if (!run || !over(runId, run)) return;
    run.going?.stop();
  };

  /**
   * Start a program on a turn.
   * @param turn - The turn.
   * @returns Whether it can be told more while it works.
   */
  const start = async (turn: LocalRunStart): Promise<{ hears: boolean }> => {
    const { runId, conversationId } = turn;
    stop(runId);
    const folder = deps.folderOf(turn.project);
    const run: Run = { folder, asks: new Map(), calls: new Map() };
    if (runs.size === 0) deps.keepAwake(true);
    runs.set(runId, run);
    const program = deps.store.program();
    /**
     * Tell the page what the run does, until it is over.
     * @param event - What it does.
     */
    const emit = (event: LocalRunEvent): void => {
      if (runs.get(runId) !== run) return;
      if (event.kind === "done" || event.kind === "failed") over(runId, run);
      deps.emit(runId, event.kind === "failed" && program ? { ...event, program: program.name } : event);
    };

    if (!existsSync(folder)) {
      emit(failed("local_folder_missing", folder));
      return { hears: false };
    }
    const launch = program && (await deps.programs.launch(program.id).catch(() => null));
    if (!launch) {
      emit({ kind: "failed", reason: "local_no_program" });
      return { hears: false };
    }
    try {
      const toolsAddress = await deps.tools.open(runId, turn.tools, (name, input, signal) => {
        const id = randomUUID();
        return new Promise((resolve) => {
          run.calls.set(id, resolve);
          signal.addEventListener("abort", () => {
            if (run.calls.delete(id)) emit({ kind: "call_gone", id });
          });
          emit({ kind: "call", id, name, input });
        });
      });
      // Stopped while it was getting ready.
      if (runs.get(runId) !== run) {
        deps.tools.forget(runId);
        return { hears: false };
      }

      const kept = deps.store.session(conversationId);
      // A session of another program, or one that missed a turn taken on another computer, does not hold the conversation.
      const session = kept?.program === program.id && kept.turn >= turn.turnIndex - 1 ? kept.id : undefined;
      const adapter: Adapter = !isMaker(program.id) ? runAcp : program.id === "claude" ? runClaude : runCodex;
      run.going = adapter(
        {
          launch, ...deps.who, cwd: folder, temp: deps.temp, instructions: turn.instructions, text: turn.text, toolsAddress, toolNames: turn.tools.map(({ name }) => name),
          ...(turn.history ? { history: turn.history } : {}),
          ...(session ? { session } : {}),
        },
        {
          event: (event) => {
            if (event.kind === "done") deps.programs.signedOut(program.id, false);
            else if (event.kind === "failed" && event.reason === "local_signed_out") deps.programs.signedOut(program.id, true);
            emit(event);
          },
          session: (id) => deps.store.setSession(conversationId, { program: program.id, id, turn: turn.turnIndex }),
          ask: (title, options) => {
            const id = randomUUID();
            return new Promise((resolve) => {
              run.asks.set(id, resolve);
              emit({ kind: "ask", id, title, options });
            });
          },
        },
      );
      return { hears: run.going.say !== undefined };
    } catch (err) {
      // Such as a command line longer than the system takes: the run is over like any other that failed.
      emit(failed("local_program_failed", err instanceof Error ? err.message : String(err)));
      return { hears: false };
    }
  };

  /**
   * Hand a waiting ask or call its answer, once.
   * @param waiting - What waits.
   * @param id - Which.
   * @param value - The answer.
   */
  const settle = <T>(waiting: Map<string, (value: T) => void> | undefined, id: string, value: T): void => {
    const take = waiting?.get(id);
    waiting?.delete(id);
    take?.(value);
  };

  return {
    start,
    say: async (runId, text) => (await runs.get(runId)?.going?.say?.(text)) ?? false,
    stop,
    answer: (runId, askId, option) => settle(runs.get(runId)?.asks, askId, option),
    toolResult: (runId, callId, result) => settle(runs.get(runId)?.calls, callId, result),
    folder: (runId) => runs.get(runId)?.folder ?? null,
    stopAll: () => [...runs.keys()].forEach(stop),
  };
}
