// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Our own gateway (inner#2339): a run is a task, `POST {base_url}/tasks` with our model id and our params as they are,
 * asked about at `GET /tasks/{id}`; the same answer says what the task cost once the gateway settled it. The gateway
 * runs each model's bindings itself, so a step around a model is a model of its own: a step before it (an upload or a
 * clone) answers a reference (`orf_…`) the next task takes, and a step after it (speech, a rig) answers the run's file.
 */

import { z } from "zod";
import { charge, type UpstreamCharge } from "@provider/cost.js";
import { BilledAnswerLost } from "@provider/errors.js";
import { NoAnswer, type HttpStatus } from "@provider/http/errors.js";
import { fetchJson, parsed } from "@provider/http/request.js";
import {
  bearerHeaders as headers,
  billingFailure,
  billingMissing,
  outputUrls,
  readOptions,
  submitText,
  unbilled,
  type Asked,
  type MediaAdapter,
  type Reach,
  type Refusal,
  type RequestBounds,
  type StepCodec,
  type Submitted,
  vendorCloneGone,
} from "@provider/media/adapter.js";
import { contentBlockedIn, messageOf } from "@provider/llm/upstreams/common.js";
import { orimeRefusal } from "@provider/llm/upstreams/orime.messages.js";
import { buildBody } from "@provider/media/body.js";
import { gatewayPrices } from "@provider/media/orime/prices.js";
import type { MediaWarning } from "@provider/media/runner.js";

/** A task the gateway took, as far as it is read. */
const takenSchema = z.looseObject({ id: z.string().min(1) });

/** One output of a finished task: a file by its link, or a value such as a reference. */
const outputSchema = z.union([
  z.looseObject({ type: z.literal("file"), url: z.string().min(1), track: z.string().optional().catch(undefined) }),
  z.looseObject({ type: z.literal("value"), value: z.unknown() }),
]);

/** A task as the gateway shows it, as far as it is read; a part it cannot read reads as absent. */
const taskSchema = z.looseObject({
  status: z.string().optional().catch(undefined),
  outputs: z.array(outputSchema).optional().catch(undefined),
  error: z.unknown().optional(),
  /** Why the task failed, when its upstream said so in a code: OpenRouter's error type. */
  error_type: z.string().optional(),
  cost_status: z.string().optional().catch(undefined),
  cost: z.number().min(0).optional().catch(undefined),
});

/**
 * The task's address.
 * @param reach - The gateway.
 * @param taskId - The task.
 * @returns Its url.
 */
const taskUrl = (reach: Reach, taskId: string): string => `${reach.decl.base_url}/tasks/${encodeURIComponent(taskId)}`;

/**
 * Submit one task, sent once.
 * @param reach - The gateway.
 * @param endpoint - The gateway's model id: ours, or a step model's.
 * @param body - Our params and prompt.
 * @param bounds - The deadline and signal.
 * @returns The task id.
 * @throws {NotSent | NoAnswer | HttpStatus | Aborted} As the HTTP module classifies the failure.
 * @throws {NoAnswer} With a BilledAnswerLost cause carrying one missing cost, when a 2xx answer names no task.
 */
async function submit(reach: Reach, endpoint: string, body: Record<string, unknown>, bounds: RequestBounds): Promise<Submitted> {
  const url = `${reach.decl.base_url}/tasks`;
  const text = await submitText(reach, url, { model: endpoint, input: body }, headers(reach), bounds);
  const read = takenSchema.safeParse(parsed(text));
  if (!read.success) throw new NoAnswer(url, new BilledAnswerLost(`${reach.name} answered no task id it could read`));
  return { predictionId: read.data.id, outputs: undefined };
}

/**
 * Read a task once.
 * @param reach - The gateway.
 * @param taskId - The task.
 * @param bounds - The deadline and signal.
 * @returns The task as far as it is read, or undefined when the answer cannot be read.
 * @throws {NotSent | NoAnswer | HttpStatus | Aborted} As the HTTP module classifies the failure.
 * @throws {SyntaxError} When a 2xx answer is not JSON.
 */
async function taskOf(reach: Reach, taskId: string, bounds: RequestBounds): Promise<z.infer<typeof taskSchema> | undefined> {
  const read = taskSchema.safeParse(await fetchJson({ url: taskUrl(reach, taskId), method: "GET", headers: headers(reach) }, readOptions(bounds)));
  return read.success ? read.data : undefined;
}

/**
 * Ask once about a task: files are delivered by their links, each separated track labelled with the type the gateway
 * names, and a value (a reference) is handed to the step that reads it.
 * @param reach - The gateway.
 * @param taskId - The task.
 * @param bounds - The deadline and signal.
 * @returns Whether it is running, done with its outputs, or failed with the gateway's words.
 * @throws {NotSent | NoAnswer | HttpStatus | Aborted} As the HTTP module classifies the failure.
 * @throws {SyntaxError} When a 2xx answer is not JSON.
 */
async function ask(reach: Reach, taskId: string, bounds: RequestBounds): Promise<Asked> {
  const task = await taskOf(reach, taskId, bounds);
  if (task?.status === "succeeded") {
    const outputs = task.outputs ?? [];
    const tracks = outputs.map((o) => (o.type === "file" ? o.track : undefined));
    const values = outputs.flatMap((o) => (o.type === "value" && typeof o.value === "string" ? [o.value] : []));
    return {
      state: "done",
      outputs: outputs.map((o) => (o.type === "file" ? o.url : o.value)),
      ...(tracks.every((t): t is string => t !== undefined) && tracks.length > 0 ? { labels: tracks } : {}),
      ...(values.length > 0 ? { values } : {}),
    };
  }
  if (task?.status === "failed") {
    return { state: "failed", error: task.error === undefined || task.error === null ? undefined : String(task.error), contentBlocked: contentBlockedIn({ error: { error_type: task.error_type } }) };
  }
  return { state: "running" };
}

/**
 * What a task cost: the gateway's settled amount, which already holds its upstream's charge and its own margin.
 * @param reach - The gateway.
 * @param taskId - The task.
 * @param bounds - The deadline and signal.
 * @param lastAttempt - Whether no later lookup follows: a cost not settled yet is then missing, not pending.
 * @returns The cost and anything to log.
 */
async function billed(reach: Reach, taskId: string, bounds: RequestBounds, lastAttempt: boolean): Promise<{ cost: UpstreamCharge; warnings: MediaWarning[] }> {
  let task;
  try {
    task = await taskOf(reach, taskId, bounds);
  } catch (error) {
    return billingMissing(billingFailure(error), { upstream: reach.name, predictionId: taskId, error: String(error) });
  }
  if (task === undefined) return billingMissing("billing_query_unreadable", { upstream: reach.name, predictionId: taskId });
  if (task.cost_status === "settled" && task.cost !== undefined) return { cost: charge.known(task.cost, "billing"), warnings: [] };
  return { cost: unbilled(reach, taskId, lastAttempt, "the gateway has not settled the task's cost"), warnings: [] };
}

/**
 * What a refused task says, read as the gateway's chat and Messages refusals are.
 * @param error - The refusal.
 * @returns `model_not_found` or `insufficient_balance` for those answers, otherwise nothing.
 */
function refusal(error: HttpStatus): Refusal {
  return orimeRefusal(error.status, parsed(error.body));
}

/**
 * Whether a clone is gone: the gateway says a reference it once gave is gone or unknown, or the vendor behind it, whose
 * words the gateway passes on, says the clone is gone.
 * @param kind - The clone's kind.
 * @param message - The gateway's words, its error body among them.
 * @returns True when the clone should be retired.
 */
function gone(kind: string, message: string): boolean {
  return /\bref_(?:gone|not_found)\b/.test(message) || vendorCloneGone(kind, message);
}

/** How the gateway writes a reference to a resource it registered. */
const REFERENCE = /^orf_[0-9a-f]{32}$/;

/**
 * The reference a step's task answered, wherever among its outputs the gateway put it (after the vendor's own outputs,
 * such as a cloned voice's preview).
 * @param outputs - The task's outputs.
 * @returns The reference.
 * @throws {Error} When the task answered none.
 */
function reference(outputs: readonly unknown[]): string {
  const found = outputs.find((output): output is string => typeof output === "string" && REFERENCE.test(output));
  if (found === undefined) throw new Error("The gateway answered no reference");
  return found;
}

/** A step that uploads its source and is read back as the reference the model's own call takes in the step's param. */
const upload: StepCodec = {
  body: (context) => ({ audio: context.source() }),
  output: (outputs, context) => ({ param: context.param, id: reference(outputs) }),
};

/** The gateway's steps: each its own model, its result a reference or a file. */
const STEPS: MediaAdapter["steps"] = {
  upload_reference: upload,
  upload_melody: upload,
  vocal: upload,
  suno_task: upload,
  voice: {
    // The run's own call registers the voice under the name the run gave it; the gateway answers its reference.
    body: (context) => ({ ...buildBody(context.binding, { params: context.params, prompt: "" }), custom_voice_id: context.customVoiceId }),
    output: (outputs) => ({ voiceId: reference(outputs) }),
  },
  speak: {
    body: (context) => ({ prompt: context.prompt, voice_id: context.voice() }),
    output: (outputs) => ({ urls: [outputUrls(outputs)[0]!] }),
  },
  rig: {
    body: (context) => ({ model: context.generated() }),
    output: (outputs) => ({ urls: [outputUrls(outputs)[0]!] }),
  },
};

/** The gateway's model for each kind of extra step. */
const STEP_MODELS: MediaAdapter["stepModels"] = {
  upload_reference: "mureka-upload-reference",
  upload_melody: "mureka-upload-melody",
  vocal: "mureka-vocal-clone",
  speak: "minimax-speech-2.8-hd",
  rig: "tripo-rig",
  suno_task: "suno-upload-task",
};

/** Our gateway, as the runner and cost lookups reach it. */
export const orimeAdapter: MediaAdapter = {
  submit,
  sync: () => false,
  ask,
  billed,
  refusal,
  refusalWords: (error) => messageOf(parsed(error.body)) || undefined,
  contentBlocked: (error) => contentBlockedIn(parsed(error.body)),
  gone,
  steps: STEPS,
  stepModels: STEP_MODELS,
  prices: gatewayPrices,
};
