// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

export {
  AccountKeyFailure,
  accountKeyFailureIn,
  BilledAnswerLost,
  DeadlinePassed,
  NoUpstreamAvailable,
  SendNotAccepted,
  UpstreamRequestRejected,
  UpstreamTaskFailed,
  UnderstandInterrupted,
  costsOf,
  type AccountKeyFailureFacts,
  type AccountKeyFailureKind,
  type AccountKeyFailureReason,
  type UnavailableReason,
} from "@provider/errors.js";
export { chainOf, failedCallOf, noteFailedCall, type FailedCall } from "@provider/failed-call.js";
export { failureCauseOf, isOurFault, upstreamWordsOf, type FailureCause } from "@provider/failure-cause.js";
export { ACCOUNT_LLM_UPSTREAM, MalformedKey, type KeySet } from "@provider/keys.js";
export type { KeyBalance, KeyCheck, KeyUsage } from "@provider/check-key.js";
export { costSchema, type Cost, type CostLookup, type Payer, type PendingCost, type RunPart, type TokenBuckets } from "@provider/cost.js";
export { createProvider, type Provider, type ProviderOptions } from "@provider/provider.js";
export { providerErrorOf, readContextOverflow, unrecognised400, type ContextOverflow } from "@provider/llm/context-overflow.js";
export type { Route } from "@provider/routing/route.js";
export { SYSTEM_PART_ORDER } from "@provider/llm/api.js";
export { routeOn, type Availability, type InputLimit, type RejectedInput, type UpstreamRefusals } from "@provider/pricing/estimate.js";
export type { MessagesCallEnd, MessagesCandidate, MessagesPlan, MessagesTokens } from "@provider/messages/relay.js";
export { exclusiveOn, ProviderConfigError, type CatalogShape, type ProviderConfigInput } from "@provider/config/schema.js";
export type {
  CallWants,
  CapabilityPolicy,
  FinishedCall,
  JudgeAnswer,
  JudgeRequest,
  LlmApi,
  PreparedCall,
  SystemPart,
  SystemParts,
  UnderstandAnswer,
  UnderstandMedia,
  UnderstandRequest,
} from "@provider/llm/api.js";
