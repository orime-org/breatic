// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { acceptedAgentUploadSchema, acceptedAgentUploadsDataSchema } from "../accepted-upload.js";

describe("accepted Agent upload metadata", () => {
  it("preserves the original opaque grant id and deadline without claiming success", () => {
    expect(acceptedAgentUploadSchema.parse({ uploadId: "url/2026/one.png", deadlineAt: 12345 })).toEqual({ uploadId: "url/2026/one.png", deadlineAt: 12345 });
  });
  it.each([{ uploadId: "", deadlineAt: 123 }, { uploadId: "one", deadlineAt: -1 }, { uploadId: "one", deadlineAt: 1.5 }, { uploadId: "one", deadlineAt: 1, status: "complete" }])("refuses malformed or invented outcome metadata %o", (value) => {
    expect(acceptedAgentUploadSchema.safeParse(value).success).toBe(false);
  });
  it("requires an actual tool call and at least one accepted grant", () => {
    expect(acceptedAgentUploadsDataSchema.safeParse({ toolCallId: "", uploads: [] }).success).toBe(false);
  });
});
