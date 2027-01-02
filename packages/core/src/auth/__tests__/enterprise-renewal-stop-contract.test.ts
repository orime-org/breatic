// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The `renewalStop` field the back office reads beside an enterprise
 * operation's stored result (inner#2537 design §5.4): version 1, the task's
 * status, reason, round, conversion time, deadline, the current round's
 * receipt, how its alert went and whether it may be retried.
 */

import { describe, expect, it } from "vitest";
import { enterpriseRenewalStopSchema } from "@core/auth/enterprise-membership-contract.js";

const VIEW = {
  version: 1,
  status: "needs_reconciliation",
  reason: "no_receipt",
  attempt: 1,
  convertedAt: "2027-01-01T13:00:00.000Z",
  deadlineAt: "2027-01-01T13:30:00.000Z",
  receipt: null,
  alert: { openedAt: "2027-01-01T13:30:41.000Z", mailedAt: null, lastError: "backend_disabled" },
  retryable: true,
};

describe("renewalStop", () => {
  it("accepts the version-1 view of design 5.4", () => {
    expect(enterpriseRenewalStopSchema.parse(VIEW)).toEqual(VIEW);
  });

  it("accepts a confirmed task carrying its receipt", () => {
    const confirmed = {
      ...VIEW, status: "confirmed", reason: null, retryable: false,
      receipt: { version: 1, outcome: "no_action", decidedAt: "2027-01-01T13:20:05.123Z", subscriptions: [] },
    };
    expect(enterpriseRenewalStopSchema.safeParse(confirmed).success).toBe(true);
  });

  it.each([
    ["an unknown status", { status: "stopped" }],
    ["an unknown reason", { reason: "timeout" }],
    ["another version", { version: 2 }],
    ["round zero", { attempt: 0 }],
    ["a deadline that is no instant", { deadlineAt: "soon" }],
    ["a field it does not know", { customerEmail: "someone@example.test" }],
  ])("refuses %s", (_case, over) => {
    expect(enterpriseRenewalStopSchema.safeParse({ ...VIEW, ...over }).success).toBe(false);
  });
});
