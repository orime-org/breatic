// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A stand-in for the `step` a Workflows instance's `run` is handed (inner#2072
 * design 4.6).
 *
 * The suite cannot run an instance: `WorkflowEntrypoint` refuses to be
 * constructed outside the runtime's own dispatch, and the pool declares no
 * Workflows binding. What is ours to test is the body of `run` — which steps it
 * names, in which order, what each returns and what it writes — so the body is
 * called with this object in place of the platform's.
 *
 * It keeps the platform rules the design leans on:
 * - a step that throws is retried up to `config.retries.limit` times, five
 *   when no config is given (the platform default);
 * - a `NonRetryableError` is never retried;
 * - on a replay, a step that already succeeded hands back its stored result
 *   without running again (`new FakeStep(earlier.succeeded(...))`), while code
 *   outside steps runs again.
 */

import type { WorkflowEvent } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";

/** One `step.do` call as this stand-in saw it. */
export interface StepCall {
  /** The step's name. */
  name: string;
  /** The config it was given, when it was given one. */
  config: StepConfig | undefined;
  /** How many times its callback ran. */
  attempts: number;
  /** What each failed attempt threw, in order. */
  thrown: unknown[];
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
  /** Every step's result, in the order the steps succeeded: what the engine would persist. */
  readonly results: unknown[] = [];
  /** Each succeeded step's result by name. */
  private readonly byName = new Map<string, unknown>();

  /**
   * A step API, replaying a run whose given steps already succeeded.
   * @param stored - The results the engine persisted, by step name.
   */
  constructor(private readonly stored: ReadonlyMap<string, unknown> = new Map()) {}

  /**
   * The stored results of the named steps, for a replay of this run.
   * @param names - The steps that succeeded before the replay.
   * @returns Their results, by name.
   * @throws {Error} When a named step never succeeded.
   */
  succeeded(...names: string[]): Map<string, unknown> {
    return new Map(names.map((name) => {
      if (!this.byName.has(name)) throw new Error(`step ${name} never succeeded`);
      return [name, this.byName.get(name)];
    }));
  }

  /**
   * Run one step.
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
    if (this.stored.has(name)) return this.stored.get(name) as T;
    const call: StepCall = { name, config, attempts: 0, thrown: [] };
    this.calls.push(call);
    const limit = config?.retries?.limit ?? DEFAULT_RETRY_LIMIT;
    for (let attempt = 1; ; attempt += 1) {
      call.attempts = attempt;
      try {
        const value = await callback({ attempt });
        this.results.push(value);
        this.byName.set(name, value);
        return value;
      } catch (err) {
        call.thrown.push(err);
        if (err instanceof NonRetryableError || attempt > limit) throw err;
      }
    }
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
