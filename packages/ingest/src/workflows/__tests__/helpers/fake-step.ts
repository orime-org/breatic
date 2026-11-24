// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A stand-in for the `step` a Workflows instance's `run` is handed (#1532
 * design 4.6).
 *
 * The suite cannot run an instance: `WorkflowEntrypoint` refuses to be
 * constructed outside the runtime's own dispatch, and the pool declares no
 * Workflows binding. What is ours to test is the body of `run` — which steps it
 * names, in which order, what each returns and what it writes — so the body is
 * called with this object in place of the platform's.
 *
 * It keeps the three platform rules the design leans on:
 * - a step's result is cached by its name and occurrence, so a run handed the
 *   cache of an earlier one (the engine replaying it) skips every step that
 *   already finished and gets the same values back;
 * - a step that throws is retried up to `config.retries.limit` times, five
 *   when no config is given (the platform default);
 * - a `NonRetryableError` is never retried.
 */

import type { WorkflowEvent } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";

/** One `step.do` call as this stand-in saw it. */
export interface StepCall {
  /** The step's name. */
  name: string;
  /** The config it was given, when it was given one. */
  config: StepConfig | undefined;
  /** How many times its callback ran; 0 when the result came from the cache. */
  attempts: number;
  /** What each failed attempt threw, in order. */
  thrown: unknown[];
  /** Whether the result came from the cache of an earlier run. */
  cached: boolean;
}

/** The part of a step config this stand-in reads. */
export interface StepConfig {
  retries?: { limit?: number; delay?: unknown; backoff?: unknown };
  timeout?: unknown;
}

/** The platform's retry limit for a step given no config. */
const DEFAULT_RETRY_LIMIT = 5;

/** Workflows' `step`, as far as an instance body here uses it. */
export class FakeStep {
  /** Every `step.do` call, in the order made. */
  readonly calls: StepCall[] = [];
  /** Results by `name#occurrence`, filled as steps succeed. */
  readonly results = new Map<string, unknown>();
  /** How many times each name has been called in this run. */
  private readonly seen = new Map<string, number>();

  /**
   * @param cached - Results an earlier run cached, as an engine replay keeps them.
   */
  constructor(private readonly cached: Map<string, unknown> = new Map()) {}

  /**
   * Run one step, or hand back its cached result.
   * @param name - The step's name.
   * @param configOrCallback - The config, or the callback when none is given.
   * @param maybeCallback - The callback when a config was given.
   * @returns What the callback returned.
   * @throws {Error} What the last attempt threw, once retries run out, or a
   *   `NonRetryableError` at once.
   */
  async do<T>(
    name: string,
    configOrCallback: StepConfig | ((ctx: { attempt: number }) => Promise<T>),
    maybeCallback?: (ctx: { attempt: number }) => Promise<T>,
  ): Promise<T> {
    const callback = typeof configOrCallback === "function" ? configOrCallback : maybeCallback;
    const config = typeof configOrCallback === "function" ? undefined : configOrCallback;
    if (callback === undefined) throw new Error(`step ${name} has no callback`);
    const occurrence = (this.seen.get(name) ?? 0) + 1;
    this.seen.set(name, occurrence);
    const key = `${name}#${occurrence}`;
    const call: StepCall = { name, config, attempts: 0, thrown: [], cached: false };
    this.calls.push(call);
    if (this.cached.has(key)) {
      call.cached = true;
      const value = this.cached.get(key) as T;
      this.results.set(key, value);
      return value;
    }
    const limit = config?.retries?.limit ?? DEFAULT_RETRY_LIMIT;
    for (let attempt = 1; ; attempt += 1) {
      call.attempts = attempt;
      try {
        const value = await callback({ attempt });
        this.results.set(key, value);
        return value;
      } catch (err) {
        call.thrown.push(err);
        if (err instanceof NonRetryableError || attempt > limit) throw err;
      }
    }
  }

  /**
   * The results an engine replay keeps when the run stopped at `from`: every
   * step this run finished before the first call named `from`.
   * @param from - The step the replay runs again.
   * @returns The cache to hand the replayed run.
   */
  cacheBefore(from: string): Map<string, unknown> {
    const kept = new Map<string, unknown>();
    const counts = new Map<string, number>();
    for (const call of this.calls) {
      if (call.name === from) break;
      const occurrence = (counts.get(call.name) ?? 0) + 1;
      counts.set(call.name, occurrence);
      const key = `${call.name}#${occurrence}`;
      if (this.results.has(key)) kept.set(key, this.results.get(key));
    }
    return kept;
  }

  /**
   * The names of the steps called, in order.
   * @returns The names.
   */
  names(): string[] {
    return this.calls.map((call) => call.name);
  }

  /**
   * The first call with this name.
   * @param name - The step's name.
   * @returns The call, or undefined when it was never made.
   */
  call(name: string): StepCall | undefined {
    return this.calls.find((c) => c.name === name);
  }

  /**
   * Not used by the bodies under test.
   * @throws {Error} Always.
   */
  sleep(): Promise<void> {
    throw new Error("step.sleep is not expected here");
  }

  /**
   * Not used by the bodies under test.
   * @throws {Error} Always.
   */
  sleepUntil(): Promise<void> {
    throw new Error("step.sleepUntil is not expected here");
  }

  /**
   * Not used by the bodies under test.
   * @throws {Error} Always.
   */
  waitForEvent(): Promise<never> {
    throw new Error("step.waitForEvent is not expected here");
  }
}

/**
 * The event a run is handed.
 * @param payload - The instance's params.
 * @param instanceId - The instance id.
 * @returns The event.
 */
export function eventFor<T>(payload: T, instanceId: string): WorkflowEvent<T> {
  // No body under test reads the workflow name; the type requires one.
  return { payload, timestamp: new Date(), instanceId, workflowName: "test-workflow" };
}
