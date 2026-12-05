// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { awaitingCallIdOf } from "../chat-queue.service.js";

describe("the call a stored card waits on", () => {
  it("is read from a card stored with its account", () => {
    const card = JSON.stringify({ v: 1, toolCallId: "read-1", userId: "u1", accessVersion: 0 });
    expect(awaitingCallIdOf(card)).toBe("read-1");
  });

  it("is the value itself for a card stored as the bare call id", () => {
    expect(awaitingCallIdOf("old-ask")).toBe("old-ask");
  });

  it("is nothing when no card waits", () => {
    expect(awaitingCallIdOf(null)).toBeNull();
    expect(awaitingCallIdOf("")).toBeNull();
  });
});
