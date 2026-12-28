// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { endMiniToolModelStep, listUnresolvedMiniToolModelSteps } from "@breatic/domain";
import { mediaRunner } from "@worker/handlers/model-task.js";

/**
 * End every model step a video mini-tool run or analysis leaves unresolved before its final state is written (inner#1306
 * execution design §11.4 run end, inner#2048 §12.4): each is abandoned through provider, and what the abandon hands over ends
 * it `failed`, as a `timeout` when the run's deadline ended it, storing the `tool_failed` task row code (§12.3). One
 * whose send went out with no answer costs what provider cannot know, recorded as missing (inner#2177); a step with no
 * ticket was never sent and cost nothing.
 * @param taskId - The run's or analysis's task.
 * @param reason - Why it ends: its deadline, or anything else.
 * @throws {Error} When a step's end cannot be recorded.
 */
export async function abandonUnresolvedModelSteps(taskId: string, reason: "deadline" | "failed"): Promise<void> {
  const category = reason === "deadline" ? "timeout" : "failed";
  for (const step of await listUnresolvedMiniToolModelSteps(taskId)) {
    const costs = step.ticket === null ? [] : mediaRunner().abandon(step.ticket, step.sending).costs;
    await endMiniToolModelStep({ taskId, stepId: step.stepId, end: { kind: "failed", category, error: { code: category, message: "tool_failed" } },
      // Abandon does not name who served; the step recorded the upstream it was sent to.
      costs, servedBy: step.ticket === null ? null : step.upstream });
  }
}
