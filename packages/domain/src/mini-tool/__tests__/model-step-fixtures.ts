// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import type { Cost } from "@breatic/provider";
import { miniToolConsumptionKey, type MiniToolConsumptionIdentity } from "@breatic/shared/mini-tools";
import { endMiniToolModelStep, markStepSending } from "@domain/index.js";
import type { ExecutionFixture, FixturePg } from "./execution-lifecycle-fixtures.js";

// Model steps on a seeded execution through the domain's own entries (inner#1306 §11.2, §11.4), beside the container job
// execution-step-fixtures.ts opens; kept apart so that file's importers do not import the model-step entries.

/** Open one model step of the fixture run, send it and end it returned with these costs (inner#1306 §11.2, §11.4); the
 * costs say whose keys paid them (inner#2048 §12.4).
 * @param pg - The fixture connection.
 * @param f - The run.
 * @param costs - What the step's run handed over.
 * @param position - The step's item index, so a run can hold several model steps.
 * @param model - The catalog model the step runs.
 * @returns The step, its consumption key and its identity.
 * @throws {Error} When an original SQL persistence owner fails.
 */
export async function endedModelStep(pg: FixturePg, f: ExecutionFixture, costs: Cost[], position = 0, model = "bria-fibo-video-background-remover"): Promise<{ stepId: string; key: string; identity: MiniToolConsumptionIdentity }> {
  // Model steps sit after the container job `executionIdentity` opens at position 0.
  const s = { id: randomUUID() };
  await pg`INSERT INTO task_upstream_steps (id,task_id,position,kind,endpoint,item_index,status,output)
    VALUES (${s.id},${f.taskId},${100 + position},'generate',${model},${position},'pending',${pg.json({})})`;
  await markStepSending(f.taskId, s.id, 4070908800000, "wavespeed");
  await endMiniToolModelStep({ taskId: f.taskId, stepId: s.id, end: { kind: "returned", link: `https://provider.example.test/out-${position}.webm` }, costs, servedBy: "wavespeed" });
  const identity: MiniToolConsumptionIdentity = { kind: "provider", stepId: s.id };
  return { stepId: s.id, key: await miniToolConsumptionKey({ taskId: f.taskId, stepId: s.id, identity }), identity };
}
