// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { ToolSet } from "ai";
import { ACCOUNT_CONSUMER_KIND, GenerationPausedError, generationAdmissionRepo, logger, registerAccountConsumer, withActorAdmission, type AccountConsumer, type AccountIdentity, type DbTx } from "@breatic/core";

/** The local abort reason that ends Agent continuation while accepted uploads settle. */
export const ACCOUNT_FROZEN_STOP = Symbol("account-frozen-stop");

/**
 * Admit each actual tool invocation independently of model telemetry callbacks.
 * @param tools - The already configured tools and their original contexts.
 * @param admit - Fixed account identity admission, called immediately before execution.
 * @returns Tools preserving their ordinary and streaming results.
 */
export function guardAgentTools(tools: ToolSet, admit: () => Promise<void>): ToolSet {
  return Object.fromEntries(Object.entries(tools).map(([name, tool]) => {
    const execute = tool.execute;
    if (!execute) return [name, tool];
    return [name, {
      ...tool,
      execute: async function* (...args: Parameters<typeof execute>): AsyncGenerator<unknown> {
        await admit();
        const output: unknown = await execute(...args);
        if (typeof output === "object" && output !== null && Symbol.asyncIterator in output) {
          yield* output as AsyncIterable<unknown>;
        } else yield output;
      },
    }];
  }));
}

/**
 * Admit a fixed HTTP Agent action; the common public error boundary localizes refusal.
 * @param identity - The identity parsed by requireAuth before any business checks.
 * @param action - The short queue/card admission under the shared actor lock.
 * @returns The original action's result.
 */
export async function admitAgentAction<T>(identity: AccountIdentity, action: (tx: DbTx) => Promise<T>): Promise<T> {
  return withActorAdmission(identity.userId, action, identity.accessVersion);
}

/**
 * Count a request that may open Agent runs from before it reads whether new generation is paused until every run it
 * opens has registered its own `agent` consumer (inner#2522, design 3.4), so a deployment's status never reads zero
 * between the two. A request that already reads a pause is refused before anything is registered, so steady refused
 * presses add nothing to that status; the request still checks with `assertOpen` where it writes its work.
 * @param identity - The identity the request was admitted with.
 * @returns The consumer, for the caller to release once its runs have opened or it opened none; its release never
 * fails the request, since a record left behind ends with its lease.
 * @throws {GenerationPausedError} When new generation is already paused.
 * @throws {AccountAccessError} When the account or identity is no longer usable.
 * @throws {Error} When the pause or the consumer registry cannot be read or written.
 */
export async function holdAgentAdmission(identity: AccountIdentity): Promise<AccountConsumer> {
  if (await generationAdmissionRepo.readPause() !== null) throw new GenerationPausedError();
  const consumer = await registerAccountConsumer({
    ...identity, kind: ACCOUNT_CONSUMER_KIND.agentAdmission,
    // It holds no work of its own to stop: the runs it waits for register and stop their own consumers.
    stop: () => {},
    onError: (err) => logger.error({ err, userId: identity.userId }, "agent_admission_consumer_failed"),
  });
  return {
    isActive: () => consumer.isActive(),
    release: () => consumer.release().catch((err: unknown) => {
      logger.error({ err, userId: identity.userId }, "agent_admission_release_failed");
    }),
  };
}

/**
 * Lease one resumable-stream reader without stopping its independently owned producer.
 * @param stream - The original Agent replay/output reader.
 * @param identity - The fixed credential version of this attachment.
 * @returns A stream checking the same local guard at every actual enqueue.
 */
export async function guardAgentOutput<T>(stream: ReadableStream<T>, identity: AccountIdentity): Promise<ReadableStream<T>> {
  const reader = stream.getReader();
  let stopped = false;
  let outputClosed = false;
  let controller: ReadableStreamDefaultController<T> | undefined;
  const owner: { consumer?: AccountConsumer } = {};
  let cancelling: Promise<void> | undefined;
  let releasing: Promise<void> | undefined;
  /**
   * Report an output-owner failure without exposing credentials.
   * @param error - The failed dependency operation.
   */
  const onError = (error: unknown): void => { logger.error({ err: error, userId: identity.userId }, "agent_output_consumer_failed"); };
  /** Release the precise output lease after the reader's terminal boundary. */
  const release = async (): Promise<void> => {
    if (!owner.consumer) return;
    releasing ??= owner.consumer.release().catch(onError);
    await releasing;
  };
  /** Close only this reader, including a stop that raced its construction. */
  const stop = async (): Promise<void> => {
    stopped = true;
    if (controller && !outputClosed) { outputClosed = true; controller.close(); }
    cancelling ??= reader.cancel().catch(onError);
    await cancelling;
    await release();
  };
  let consumer: AccountConsumer;
  try {
    consumer = await registerAccountConsumer({ ...identity, kind: "agent-sse", stop, onError });
  } catch (error) {
    await reader.cancel().catch(onError);
    throw error;
  }
  owner.consumer = consumer;
  return new ReadableStream<T>({
    start(found) {
      controller = found;
      if (stopped || !consumer.isActive()) void stop();
    },
    async pull(found) {
      if (stopped) return;
      if (!consumer.isActive()) { await stop(); return; }
      try {
        const next = await reader.read();
        if (stopped) return;
        if (!consumer.isActive()) { await stop(); return; }
        if (next.done) { stopped = true; outputClosed = true; found.close(); await release(); }
        else found.enqueue(next.value);
      } catch (error) {
        if (!stopped) { stopped = true; outputClosed = true; found.error(error); onError(error); }
        await release();
      }
    },
    cancel() {
      // The stream has already closed before its underlying cancel callback runs.
      outputClosed = true;
      return stop();
    },
  });
}
