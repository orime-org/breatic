// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { TextToolEvent } from "@server/modules/text-tool/text-tool.service.js";
import type { TextToolControl } from "@server/modules/text-tool-run/text-tool-control.js";
import type { TextRunFinalization } from "@server/modules/text-tool-run/text-tool-run.repo.js";
import { withActorAdmission, registerAccountConsumer, NotFoundError, type AccountConsumer } from "@breatic/core";
import { t, type TextToolRunDetail, type TextToolRunPage } from "@breatic/shared";
import { assertAccess } from "@server/modules/project/project.service.js";
import { getTextToolsConfig } from "@server/config/text-tools.js";
import { getTextRun, listTextRuns, insertAcceptedTextRun, finalizeTextToolRun, type AcceptedTextRun } from "@server/modules/text-tool-run/text-tool-run.repo.js";
import { createTextToolControl } from "@server/modules/text-tool-run/text-tool-control.js";

/** A run and its exact protected output, registered before its admission commits. */
export interface AdmittedTextRun {
  readonly control: TextToolControl;
  readonly consumer: AccountConsumer;
}

/**
 * Save the original computation before its terminal output can be reported.
 * @param result - The original producer's completed facts.
 * @returns Whether the terminal transition was first applied.
 * @throws {Error} When the database cannot commit the result.
 */
export async function finalizeSavedRun(result: TextRunFinalization): Promise<boolean> { return finalizeTextToolRun(result); }

/**
 * Admit a durable text run under the same actor lock as account freeze.
 * @param input - The original session epoch and source facts.
 * @param onError - The application diagnostic boundary.
 * @returns The accepted computation and protected output controls.
 * @throws {Error} When identity, consumer registration or persistence refuses admission.
 */
export async function acceptTextRun(input: AcceptedTextRun, onError: (error: unknown) => void): Promise<AdmittedTextRun> {
  const control = createTextToolControl();
  let consumer: AccountConsumer | null = null;
  try {
    return await withActorAdmission(input.userId, async (tx, identity): Promise<AdmittedTextRun> => {
      const registered = await registerAccountConsumer({ ...identity, kind: "text", stop: (): void => control.stop("freeze"), onError });
      consumer = registered;
      await insertAcceptedTextRun({ ...input, accessVersion: identity.accessVersion }, tx);
      return { control, consumer: registered };
    }, input.accessVersion);
  } catch (error) {
    if (consumer !== null) await (consumer as AccountConsumer).release().catch(onError);
    throw error;
  }
}

/**
 * Read one Project's current-person metadata without requiring a surviving Document.
 * @param userId - The current actor.
 * @param query - The currently authorized Project and optional Document/cursor.
 * @param query.projectId - The Project whose viewing permission was checked.
 * @param query.spaceId - The optional source Document filter.
 * @param query.cursor - The prior page boundary.
 * @param query.cursor.id - The prior final row ID.
 * @param query.cursor.createdAt - Its exact database instant.
 * @returns One bounded metadata page.
 * @throws {Error} When current Project access or the read fails.
 */
export async function listRecords(userId: string, query: { projectId: string; spaceId?: string; cursor?: { id: string; createdAt: string } }): Promise<TextToolRunPage> {
  await assertAccess(query.projectId, userId, "viewer");
  return listTextRuns({ ...query, userId, pageSize: getTextToolsConfig().runs_page_size });
}

/**
 * Read an own result by current Project viewing permission, independently of its old epoch.
 * @param userId - The current actor.
 * @param projectId - Their current Project.
 * @param id - The requested saved run.
 * @returns The private result.
 * @throws {Error} When current access or the read fails.
 * @throws {NotFoundError} When no own record matches both identities.
 */
export async function readRecord(userId: string, projectId: string, id: string): Promise<TextToolRunDetail> {
  await assertAccess(projectId, userId, "viewer");
  const found = await getTextRun(userId, projectId, id);
  if (found === null) throw new NotFoundError(t("server.error.not_found"));
  return found;
}

/** The original producer and its independent, possibly closed, output. */
export interface AcceptedTextRunExecution {
  readonly id: string;
  readonly control: TextToolControl;
  readonly events: AsyncIterable<TextToolEvent>;
  readonly deliver: (event: TextToolEvent) => Promise<void>;
  readonly finalize: (result: TextRunFinalization) => Promise<boolean>;
  readonly onDeliveryError: (error: unknown) => void;
}

/**
 * Drain an accepted producer through finalization even after output closes.
 * @param execution - The precise accepted run and the original output.
 * @returns Once the producer and its durable finalizer have finished.
 * @throws {Error} When the original producer or result persistence fails.
 */
export async function consumeAcceptedTextRun(execution: AcceptedTextRunExecution): Promise<void> {
  const { id, control, events, finalize, deliver, onDeliveryError } = execution;
  let result = "";
  let finalized = false;
  /**
   * Send only to the still-active output; output failure becomes ordinary leave.
   * @param event - One frame from the accepted producer.
   */
  const send = async (event: TextToolEvent): Promise<void> => {
    if (control.outputSignal.aborted) return;
    try { await deliver(event); }
    catch (error) { control.stop("client_left_or_stop"); onDeliveryError(error); }
  };
  try {
    for await (const event of events) {
      if (event.type === "text_delta") {
        result += event.text;
        await send(event);
        continue;
      }
      if (event.type === "item") {
        await send(event);
        continue;
      }
      if (finalized) continue;
      finalized = true;
      const stopped = control.stopReason();
      const status = stopped === "client_left_or_stop" || event.type === "aborted" ? "aborted" : event.type === "error" ? "failed" : "completed";
      await finalize({ id, status, result, tokens: event.type === "error" ? null : event.tokens, stopReason: stopped });
      await send(event);
    }
    if (!finalized) {
      finalized = true;
      await finalize({ id, status: control.producerSignal.aborted ? "aborted" : "failed", result, tokens: null, stopReason: control.stopReason() });
    }
  } catch (error) {
    if (!finalized) {
      finalized = true;
      await finalize({ id, status: control.producerSignal.aborted ? "aborted" : "failed", result, tokens: null, stopReason: control.stopReason() });
    }
    throw error;
  }
}
