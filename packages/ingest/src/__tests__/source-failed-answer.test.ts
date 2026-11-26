// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How a pull (`pullIntoUpload`, the ft_ instance's `fetch` step) ends when
 * its source broke partway through its body.
 *
 * The fetch stand-in does not fail a body midway, so the transfer itself is stood in
 * for here and `write-stream-as-parts.test.ts` drives the real one against a
 * failing stream, which is where its `SourceReadError` comes from. What this file asserts is the answer and who hears of it:
 * the caller is told the source failed, and only a provider's link is
 * reported, since a link the user handed us is theirs to replace.
 */

import { describe, it, expect, afterEach, beforeAll, beforeEach, vi, type MockInstance } from "vitest";
import type * as StoredObject from "@ingest/stored-object.js";
import {
  catchEnvelopes,
  pull,
  sentEvents,
  SOURCE_ORIGIN,
  SOURCE_PATH,
} from "./helpers/reported-events.js";
import { answerWith, stubFetch } from "./helpers/fetch-stub.js";

vi.mock("@ingest/stored-object.js", async (importOriginal) => {
  const actual = await importOriginal<typeof StoredObject>();
  return {
    ...actual,
    writeStreamAsParts: async (): Promise<never> => {
      throw new actual.SourceReadError(new Error("connection reset mid-body"));
    },
  };
});

let logged: MockInstance<typeof console.error>;

beforeAll(() => {
  stubFetch();
});

beforeEach(() => {
  logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  catchEnvelopes();
  answerWith({ origin: SOURCE_ORIGIN, path: SOURCE_PATH, method: "GET" }, 200, new Uint8Array(1024), { "content-type": "image/png" });
});

afterEach(() => {
  logged.mockRestore();
});

describe("a source that breaks partway through its body", () => {
  it("is answered as unreachable and reported when it is a provider's result link", async () => {
    const outcome = await pull();

    expect(outcome).toMatchObject({ ok: false, code: "source_unreachable", status: 502, refused: true });
    const events = sentEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.tags?.label).toBe("ingest_source_read_failed");
  });

  it("is answered as unreachable and only logged when the user handed us the link", async () => {
    const outcome = await pull({ contentType: "application/octet-stream", typeFromSource: true });

    expect(outcome).toMatchObject({ ok: false, code: "source_unreachable" });
    expect(sentEvents()).toHaveLength(0);
    expect(logged).toHaveBeenCalledWith(
      "ingest_source_read_failed",
      expect.objectContaining({ err: expect.stringContaining("connection reset mid-body") }),
    );
  });
});
