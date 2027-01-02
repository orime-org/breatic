// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One run of a local Agent, as the hidden page of the desktop client carries
 * it (inner#2487, design 3 and 6.1).
 *
 * The program works on through the client's main process; this gathers what it
 * does into batches for the server, numbered so that one sent again after a
 * lost answer counts once. What the user does meanwhile (a stop, an answer, a
 * message) comes back with each batch's reply, and `nudge` asks for one now.
 * The run ends once, after everything the program did is up: as the program
 * ended, as stopped by the user, or without a word when the server had ended
 * it already.
 */

import type { DesktopAgentHost, DesktopProject, LocalLentTool, LocalRunEvent, LocalRunMessage, LocalRunState, LocalRunTaken } from '@breatic/shared';
import type { UIMessageChunk } from 'ai';

import type { localAgentApi, LocalRunEnding } from '@web/data/api/local-agent';
import { ApiException } from '@web/data/api/types';
import { createRunFrames } from '@web/pages/agent-host/run-frames';

/** How long what the program does is gathered before it is sent. */
const GATHER_MS = 200;
/** How often a quiet run says it is there; its lease is five minutes (`local_run_lease_ms`). */
const ALIVE_MS = 60_000;
/** How long to wait before sending again when the server could not be reached. */
const AGAIN_MS = 3_000;
/** The most characters of frames in one request, whose body may take a megabyte (`request_body_max_bytes`). */
const BATCH_CHARS = 250_000;
/** The most of a tool's words a reply keeps, as the client keeps of a program's own tools. */
const SHOWN_CHARS = 8_000;

/** What a call of one of our tools came to. */
export interface PageToolResult {
  /** What the program reads. */
  text: string;
  error?: boolean;
  /** What the reply keeps of it, when that is not the words themselves. */
  shown?: unknown;
  /** What it cost, when it cost credits. */
  credits?: number;
}

/** What a run needs of the page. */
export interface LocalRunDeps {
  api: Pick<typeof localAgentApi, 'sendFrames' | 'takeMessages' | 'finish'>;
  host: Pick<DesktopAgentHost, 'start' | 'say' | 'stop' | 'answer' | 'toolResult'>;
  /** Put a file the user attached into the Project's folder; answers its path there, or null when it could not be had. */
  takeFile(project: DesktopProject, file: LocalRunMessage['files'][number]): Promise<string | null>;
  /** The page's own tools, lent beside the server's. */
  tools: readonly LocalLentTool[];
  /** Run one of our tools, the server's or the page's. */
  callTool(name: string, input: unknown, signal: AbortSignal): Promise<PageToolResult>;
}

/** Work taken from the server. */
export interface TakenRun {
  conversationId: string;
  project: DesktopProject;
  taken: Extract<LocalRunTaken, { status: 'start' }>;
}

/** A run going on. */
export interface LocalRunGoing {
  runId: string;
  /** What its program did. */
  heard(event: LocalRunEvent): void;
  /** The server has something for it: ask now. */
  nudge(): void;
  /** Settles once the run is over. */
  over: Promise<void>;
}

/**
 * The words of a throwable.
 * @param err - It.
 * @returns Its message, no longer than an ending may carry.
 */
function wordsOf(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 2000);
}

/**
 * Whether a request may get through if it is sent again: the server was not
 * reached, was too busy or broke.
 * @param err - What it threw.
 * @returns True when it may.
 */
function mayPass(err: unknown): boolean {
  return !(err instanceof ApiException) || err.status === 0 || err.status === 429 || err.status >= 500;
}

/**
 * Take the next batch off what is waiting.
 * @param unsent - What waits, oldest first; what is taken leaves it.
 * @returns The batch.
 */
function takeBatch(unsent: UIMessageChunk[]): UIMessageChunk[] {
  let chars = 0;
  let count = 0;
  for (const chunk of unsent) {
    chars += JSON.stringify(chunk).length;
    if (count > 0 && chars > BATCH_CHARS) break;
    count += 1;
  }
  return unsent.splice(0, count);
}

/**
 * Carry a run until it is over.
 * @param deps - What it needs of the page.
 * @param run - The work taken.
 * @returns The run.
 */
export function startLocalRun(deps: LocalRunDeps, run: TakenRun): LocalRunGoing {
  const { api, host } = deps;
  const { conversationId, project, taken } = run;
  const { runId } = taken;
  const frames = createRunFrames();
  const unsent: UIMessageChunk[] = [];
  const calls = new Map<string, AbortController>();
  /** The messages of the run the program has been handed. */
  let have = taken.messages.map(({ id }) => id);
  /** The answers handed to the program, and those of them the server has not been told of. */
  const answered = new Set<string>();
  const handled: string[] = [];
  /** Messages the program was too late to be told. */
  const unsaid: string[] = [];
  let hears = false;
  let hearing: Promise<void> | null = null;
  let ending: LocalRunEnding | null = null;
  let closed = false;
  /**
   * Settles `over`.
   * @returns Nothing.
   */
  let close = (): void => undefined;
  const over = new Promise<void>((resolve) => {
    close = resolve;
  });

  let seq = 1;
  /** The batch on its way, kept until the server has it. */
  let batch: { seq: number; chunks: UIMessageChunk[]; handled: string[] } | null = null;
  let sending = false;
  let due = Infinity;
  /** The server was not reached: nothing is sent before then. */
  let restUntil = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /**
   * Send at the latest in a while.
   * @param ms - How long.
   */
  const sendIn = (ms: number): void => {
    const at = Math.max(Date.now() + ms, restUntil);
    if (closed || at >= due) return;
    due = at;
    clearTimeout(timer);
    if (!sending) timer = setTimeout(() => void send(), at - Date.now());
  };
  /** The run is over: nothing of it is sent or heard any more. */
  const leave = (): void => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    for (const call of calls.values()) call.abort();
    close();
  };
  /**
   * Show something in the reply.
   * @param chunks - Its frames.
   */
  const show = (chunks: readonly UIMessageChunk[]): void => {
    if (ending !== null || closed) return;
    unsent.push(...chunks);
    if (chunks.length > 0) sendIn(GATHER_MS);
  };
  /**
   * End the run, once, after what is still to be sent.
   * @param how - How it ended.
   */
  const end = (how: LocalRunEnding): void => {
    if (ending !== null || closed) return;
    show(frames.close());
    ending = how;
    for (const call of calls.values()) call.abort();
    calls.clear();
    sendIn(0);
  };
  /**
   * End the program and the run with it.
   * @param how - How it ended.
   */
  const cut = (how: LocalRunEnding): void => {
    if (ending !== null) return;
    end(how);
    void host.stop(runId);
  };

  /**
   * The words of the user's messages for the program, their files put in the Project's folder first.
   * @param messages - The messages.
   * @returns The words.
   */
  const wordsFor = async (messages: readonly LocalRunMessage[]): Promise<string> => {
    const said = await Promise.all(messages.map(async ({ text, files }) => {
      const lines = await Promise.all(files.map(async (file) => {
        const path = await deps.takeFile(project, file).catch((err: unknown) => {
          console.warn('[agent-host] an attached file could not be had', err);
          return null;
        });
        return path === null ? `- ${file.name}: could not be downloaded` : `- ${path}`;
      }));
      return lines.length === 0 ? text : `${text}\n\nAttached files, copied into the project folder:\n${lines.join('\n')}`;
    }));
    return said.join('\n\n');
  };
  /**
   * Start the program on some words.
   * @param text - The words.
   */
  const start = async (text: string): Promise<void> => {
    try {
      ({ hears } = await host.start({
        runId, conversationId, turnIndex: taken.turnIndex, project, text,
        instructions: taken.instructions,
        ...(taken.history === undefined ? {} : { history: taken.history }),
        tools: [...taken.tools, ...deps.tools],
      }));
      // Something may have been said while it started.
      if (hears) sendIn(0);
    } catch (err) {
      end({ exit: 'failed', reason: 'local_program_failed', said: wordsOf(err) });
    }
  };
  /** Hand the program the messages sent since the run started. */
  const passOn = async (): Promise<void> => {
    let messages: LocalRunMessage[] | null = null;
    // The server says only once that they wait: an answer lost on the way is asked for again.
    while (messages === null) {
      messages = await api.takeMessages(runId, have).catch(async (err: unknown) => {
        if (!mayPass(err)) throw err;
        await new Promise((resolve) => setTimeout(resolve, AGAIN_MS));
        return null;
      });
      if (ending !== null || closed) return;
    }
    // The server has shown them in the reply: what the program says from here on goes below them.
    if (messages.length > 0) show(frames.close());
    have = [...have, ...messages.map(({ id }) => id)];
    const text = await wordsFor(messages);
    if (text !== '' && !(await host.say(runId, text))) unsaid.push(text);
  };
  /** The program is done; a message it was too late to be told starts it again in the same run. */
  const done = async (): Promise<void> => {
    while (hearing !== null) await hearing;
    if (ending !== null || closed) return;
    if (unsaid.length === 0) {
      end({ exit: 'completed' });
      return;
    }
    show(frames.close());
    await start(unsaid.splice(0).join('\n\n'));
  };
  /**
   * Run one of our tools for the program.
   * @param id - The call.
   * @param name - The tool.
   * @param input - Its arguments.
   */
  const call = async (id: string, name: string, input: unknown): Promise<void> => {
    show([...frames.close(), { type: 'tool-input-available', toolCallId: id, toolName: name, input }]);
    const control = new AbortController();
    calls.set(id, control);
    const { shown, credits, ...result } = await deps.callTool(name, input, control.signal).catch((err: unknown): PageToolResult => {
      if (!control.signal.aborted) console.error('[agent-host] a tool failed', { name, err });
      return { text: 'This failed on our side. Trying once more may work.', error: true };
    });
    // Given up, or the run is over.
    if (!calls.delete(id)) return;
    const words = result.text.slice(0, SHOWN_CHARS);
    // What failed at a cost is kept as an answer: an error frame has no place for the cost.
    const cost = credits === undefined ? undefined : { text: words, credits, ...(result.error ? { failed: true } : {}) };
    show([result.error && cost === undefined
      ? { type: 'tool-output-error', toolCallId: id, errorText: words }
      : { type: 'tool-output-available', toolCallId: id, output: shown ?? cost ?? words }]);
    void host.toolResult(runId, id, result);
  };

  /**
   * Do what the server says of the run.
   * @param state - It.
   */
  const act = (state: LocalRunState): void => {
    if (ending !== null) return;
    if (state.stop) {
      cut({ exit: 'stopped' });
      return;
    }
    for (const { askId, option } of state.answers) {
      if (answered.has(askId)) continue;
      answered.add(askId);
      handled.push(askId);
      void host.answer(runId, askId, option);
      sendIn(0);
    }
    if (state.waiting > 0 && hears && hearing === null) {
      hearing = passOn()
        // Refused, as for a run that is over, which the next batch learns.
        .catch((err: unknown) => console.warn('[agent-host] the messages could not be taken', err))
        .finally(() => { hearing = null; });
    }
  };
  /**
   * A request about the run failed for good, or may be sent again.
   * @param err - What it threw.
   * @returns True when it is to be sent again.
   */
  const again = (err: unknown): boolean => {
    if (mayPass(err)) return true;
    // Over, or never ours: the program has nobody to work for.
    if ((err as ApiException).status === 409 || (err as ApiException).status === 404) {
      void host.stop(runId);
      leave();
      return false;
    }
    console.error('[agent-host] the server refused a run', { runId, err });
    // What it refused it would refuse again.
    batch = null;
    unsent.length = 0;
    if (ending === null) cut({ exit: 'failed', reason: 'local_program_failed', said: wordsOf(err) });
    else leave();
    return false;
  };
  /** Send what waits, or the ending once nothing does. */
  const send = async (): Promise<void> => {
    if (closed || sending) return;
    sending = true;
    due = Infinity;
    let next = ALIVE_MS;
    try {
      if (batch === null && unsent.length === 0 && ending !== null) {
        await api.finish(runId, ending);
        leave();
        return;
      }
      batch ??= { seq, chunks: takeBatch(unsent), handled: handled.splice(0) };
      const state = await api.sendFrames(runId, batch);
      batch = null;
      seq = state.next;
      act(state);
      if (ending !== null) next = 0;
      else if (unsent.length > 0) next = GATHER_MS;
    } catch (err) {
      if (again(err)) restUntil = Date.now() + AGAIN_MS;
      next = 0;
    } finally {
      sending = false;
    }
    const sooner = Math.min(next, due - Date.now());
    due = Infinity;
    sendIn(Math.max(0, sooner));
  };

  void (async () => {
    const text = await wordsFor(taken.messages);
    if (ending === null && !closed) await start(text);
  })();
  sendIn(ALIVE_MS);

  return {
    runId,
    over,
    nudge: () => sendIn(0),
    heard: (event) => {
      if (ending !== null || closed) return;
      switch (event.kind) {
        case 'call':
          void call(event.id, event.name, event.input);
          break;
        case 'call_gone': {
          calls.get(event.id)?.abort();
          if (calls.delete(event.id)) show([{ type: 'tool-output-error', toolCallId: event.id, errorText: 'The program gave this up before it was done.' }]);
          break;
        }
        case 'done':
          void done();
          break;
        case 'failed':
          end({ exit: 'failed', reason: event.reason, said: event.said, ...(event.program === undefined ? {} : { program: event.program }) });
          break;
        default:
          show(frames.of(event));
      }
    },
  };
}
