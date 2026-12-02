// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 execution design §12.4 "账号自己的 key" row: `accountKeys`, `runRoute` and `taskKeyRows` move from server's
 * `run-keys.ts` into domain, so the server routes and the planned run's `prepare` (execution-admission.service.ts) share
 * one copy. Behaviour is the server copy's: the payer's key set or none, the payer's route when its key pays and the asked
 * one otherwise, and the key rows a task records.
 */
import { describe, expect, it } from "vitest";
import type { KeySet } from "@breatic/provider";
import { accountKeys, runRoute, taskKeyRows } from "@domain/provider/run-keys.js";
import type { ResolvedKeys } from "@domain/provider/provider-keys.js";

const DEPLOYMENT: KeySet = { owner: "deployment", keyOf: () => "deployment-key" };
const ACCOUNT: KeySet = { owner: "account", keyOf: (upstream) => (upstream === "fal" ? "payer-key" : undefined) };
const OURS: ResolvedKeys = { keys: DEPLOYMENT, route: { mode: "default" }, keyId: null, payerUserId: null };
const PAYERS: ResolvedKeys = { keys: ACCOUNT, route: { mode: "upstream", upstream: "fal" }, keyId: "92000000-0000-4000-8000-000000000001", payerUserId: "93000000-0000-4000-8000-000000000001" };
const WAVESPEED = { mode: "upstream", upstream: "wavespeed" } as const;

describe("the run's keys in domain (execution design §12.4)", () => {
  it("hands no key set on our keys and the payer's set on the payer's", () => {
    expect(accountKeys(OURS)).toBeUndefined();
    expect(accountKeys(PAYERS)).toBe(ACCOUNT);
  });

  it("routes a deployment-paid call as asked and a payer-paid call to the payer's upstream", () => {
    expect(runRoute({ media: OURS, llm: null, llmCharged: false }, WAVESPEED)).toEqual(WAVESPEED);
    expect(runRoute({ media: PAYERS, llm: null, llmCharged: false }, WAVESPEED)).toEqual({ mode: "upstream", upstream: "fal" });
  });

  it("records the media key row, null on our keys", () => {
    expect(taskKeyRows({ media: OURS, llm: null, llmCharged: false })).toEqual({ keyId: null, llmKeyId: null });
    expect(taskKeyRows({ media: PAYERS, llm: null, llmCharged: false })).toEqual({ keyId: PAYERS.keyId, llmKeyId: null });
  });
});
