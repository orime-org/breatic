// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Hands a user's request to the billing service and its answer back
 * (inner#1993 §3.2): a definite answer, and any answer its /v1 handlers
 * wrote whatever the status, goes back as it came; a billing service out of
 * reach is a 503 `billing_unavailable`.
 */

import type { Context } from "hono";
import { SignedCallError, ValidationError, isTrustedFrontendOrigin, isUnavailable, logger, type SignedCallResult } from "@breatic/core";
import { t } from "@breatic/shared";
import { billingUnavailable, callCommerce, type CommerceCall } from "@server/modules/commerce/commerce-client.js";

/**
 * Whether the answer was written by the billing service's /v1 handlers: the
 * public error shape `{ error: { code, message } }`. Its listener's own
 * refusals (signature, rate limit, body size) carry `{ code }` instead, and
 * a proxy or crashed process carries neither.
 * @param err - The billing service's refusal.
 * @returns True for an answer to pass on to the user as it came.
 */
function isBillingAnswer(err: SignedCallError): boolean {
  const error = (err.body as { error?: unknown } | null)?.error;
  return typeof error === "object" && error !== null && "code" in error && typeof (error as { message?: unknown }).message === "string";
}

/**
 * Call the billing service, or say what to answer the user when it did not
 * answer 2xx.
 * @param c - The request context.
 * @param call - What to send.
 * @returns Its 2xx answer, or the response that relays its refusal.
 * @throws {UnavailableError} When the billing service cannot be reached.
 */
export async function callCommerceOrAnswer(c: Context, call: CommerceCall): Promise<{ answer: SignedCallResult } | { response: Response }> {
  try {
    return { answer: await callCommerce(call) };
  } catch (err) {
    if (err instanceof SignedCallError && err.status !== null && (!isUnavailable(err) || isBillingAnswer(err))) {
      return { response: c.json(err.body ?? {}, err.status as 400) };
    }
    logger.error({ err, path: call.path }, "commerce_forward_unavailable");
    if (isUnavailable(err)) throw billingUnavailable();
    throw err;
  }
}

/**
 * Forward one call and send back what the billing service answered.
 * @param c - The request context.
 * @param call - What to send.
 * @returns The billing service's answer.
 * @throws {UnavailableError} When the billing service cannot be reached.
 */
export async function forwardToCommerce(c: Context, call: CommerceCall): Promise<Response> {
  const result = await callCommerceOrAnswer(c, call);
  if ("response" in result) return result.response;
  return c.json(result.answer.body ?? {}, result.answer.status as 200);
}

/**
 * The user's idempotency key, carried to the billing service as it came.
 * @param header - The validated headers.
 * @returns The key to send, if the request carried one.
 */
export function idempotencyKeyOf(header: { "idempotency-key"?: string | undefined }): { idempotencyKey?: string } {
  const key = header["idempotency-key"];
  return key === undefined ? {} : { idempotencyKey: key };
}

/**
 * Refuse a return address that is not one of our frontends (inner#2158): the
 * billing service's payment page renders it as its way back and redirects to
 * it, so a foreign or scripted address would turn that page into a redirect
 * or a script anyone can be sent to. Logged, so the attempt can be traced.
 * @param returnUrl - The address the request carries, if any.
 * @param userId - The signed-in account.
 * @returns Once the address is ours or absent.
 * @throws {ValidationError} When the address names a frontend we do not serve.
 */
export async function requireOurReturnUrl(returnUrl: string | undefined, userId: string): Promise<void> {
  if (returnUrl === undefined) return;
  const { origin } = new URL(returnUrl);
  if (await isTrustedFrontendOrigin(origin)) return;
  logger.warn({ userId, origin }, "return_url_untrusted");
  throw new ValidationError(t("server.error.validation"));
}
