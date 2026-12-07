// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Our own gateway's Messages endpoint (inner#2339), and its refusal forms, which its chat and task endpoints share. It
 * takes OpenRouter's Messages request and answers in OpenRouter's shapes, error bodies included.
 */

import { messageOf, type MessagesSpeaker, type Refusal } from "@provider/llm/upstreams/common.js";
import { openRouterMessages } from "@provider/llm/upstreams/openrouter.messages.js";

/** The gateway's words for a model it does not have, a 404 on every endpoint. */
const UNKNOWN_MODEL = /^Model `.*` does not exist$/;

/**
 * What the gateway's refusal means beyond its status: a 404 in its own words for a model it does not have (a reference
 * it does not know is a 404 in other words), and a 402 for a balance too low.
 * @param status - The status.
 * @param body - The parsed body.
 * @returns The refusal, or undefined.
 */
export function orimeRefusal(status: number, body: unknown): Refusal | undefined {
  if (status === 402) return "insufficient_balance";
  return status === 404 && UNKNOWN_MODEL.test(messageOf(body)) ? "model_not_found" : undefined;
}

export const orimeMessages: MessagesSpeaker = { ...openRouterMessages, refusal: orimeRefusal };
