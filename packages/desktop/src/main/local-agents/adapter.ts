// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the three ways of driving a local Agent's program share (inner#2487,
 * design 4.5): the turn they are given and what they report of it.
 */

import type { ChildProcess } from "node:child_process";
import { relative } from "node:path";
import type { LocalAskOption, LocalFailureReason, LocalRunEvent } from "@breatic/shared";
import { under } from "@desktop/main/local-agents/limits.js";

/** How a program is started. */
export interface Launch {
  command: string;
  args: string[];
  env?: Record<string, string>;
  /** Where the program itself lies, for one that has to start itself again inside its own limits. */
  lies?: string[];
}

/** One turn of a local Agent. */
export interface Turn {
  launch: Launch;
  /** What the tool server and the permission profile are called, the build's id. */
  name: string;
  /** The app's name and version, as it introduces itself to a program. */
  title: string;
  version: string;
  /** The Project's folder. */
  cwd: string;
  /** Where files of the turn's own may be written. */
  temp: string;
  instructions: string;
  text: string;
  /** What was said before, for a session that does not hold it. */
  history?: string;
  /** The program's session to take up. */
  session?: string;
  toolsAddress: string;
  toolNames: string[];
}

/** Hears of a turn as it goes. */
export interface TurnListener {
  /** The last one is `done` or `failed`, and there is just the one of them. */
  event(event: LocalRunEvent): void;
  /** The session the turn goes on in. */
  session(id: string): void;
  ask(title: string, options: LocalAskOption[]): Promise<LocalAskOption>;
}

/** A turn going on. */
export interface Going {
  /** Tell the program more; false when it is too late. Absent when it cannot be told. */
  say?(text: string): Promise<boolean>;
  /** End the program and everything it started. */
  stop(): void;
}

/** One way of driving a program. */
export type Adapter = (turn: Turn, on: TurnListener) => Going;

/** How long the last words of a program that has ended may take to come. */
const LAST_WORDS_MS = 1000;

/** The most of a tool's output that is told. */
const OUTPUT_CHARS = 8000;

/**
 * The first words of a turn in a session that holds nothing of the conversation.
 * @param turn - The turn.
 * @returns The words.
 */
export function openingText(turn: Turn): string {
  if (!turn.history) return turn.text;
  return `Earlier conversation, held in another session (read_conversation reads what came before it). Another program with other tools and permissions may have held it, so what was refused then may work now:\n\n${turn.history}\n\nCarry on from there. Now:\n\n${turn.text}`;
}

/**
 * How a tool ended, its output cut to what is told.
 * @param id - The tool use.
 * @param output - Its output.
 * @param failed - Whether it failed.
 * @returns The event.
 */
export function toolEnd(id: string, output: string, failed: boolean): LocalRunEvent {
  return { kind: "tool_end", id, output: output.length > OUTPUT_CHARS ? `${output.slice(0, OUTPUT_CHARS)}\u2026` : output, failed };
}

/**
 * A turn that could not go on.
 * @param reason - Why.
 * @param said - The program's words.
 * @returns The event.
 */
export function failed(reason: LocalFailureReason, said: string): LocalRunEvent {
  return { kind: "failed", reason, said: said.slice(0, 2000) };
}

/**
 * Tell of a turn's end once, whichever way it comes, and end the program.
 * @param on - Hears of the turn.
 * @param stop - Ends the program.
 * @returns Takes the end; true for the first.
 */
export function ending(on: TurnListener, stop: () => void): (event: LocalRunEvent) => boolean {
  let over = false;
  return (event) => {
    if (over) return false;
    over = true;
    stop();
    on.event(event);
    return true;
  };
}

/**
 * Hear a program that could not be started or ended before its turn did. What
 * it started may live on and hold its output open, so that ends with it.
 * @param child - The program.
 * @param stop - Ends the program and what it started.
 * @param said - Its last words.
 * @param end - Takes the end of the turn.
 */
export function whenItEnds(child: ChildProcess, stop: () => void, said: () => string, end: (event: LocalRunEvent) => void): void {
  child.on("error", (error) => end(failed("local_program_failed", error.message)));
  child.on("exit", () => {
    stop();
    // On Windows, and where one of them left its group, they cannot be found any more.
    setTimeout(() => {
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, LAST_WORDS_MS);
  });
  child.on("close", (code) => end(failed("local_program_failed", said() || `the program ended with ${code}`)));
}

/**
 * A path as the chat shows it: from the Project's folder when it lies there.
 * @param cwd - The folder.
 * @param path - The path.
 * @returns What to show.
 */
export function shownPath(cwd: string, path: string): string {
  return under(path, cwd) ? relative(cwd, path) || "." : path;
}
