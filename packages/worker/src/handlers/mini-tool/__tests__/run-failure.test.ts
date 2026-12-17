// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a failed remove-background, erase or expand run records (inner#2048, execution design §12.3): one worker function maps
 * every failure to `{ code, message, step }`, where `message` is the task row code the node's task row shows as one sentence
 * (`execution-completion.ts` reads `error.message`), `code` is `expired` for a run that ran out of time and `mini_tool_failed`
 * otherwise, and `step` names where it failed. The mapping takes the first row of the §12.3 table that holds:
 *
 * 1. a key failure (inside a model step's `MediaRunFailed`, or a bare `AccountKeyFailure` from `keysById` at pickup) is stored
 *    as `keyFailureStored`, naming the model, the upstream, why and whose key it was;
 * 2. a run that ran out of time is `expired`;
 * 3. an erase the model refused is `erase_rejected`;
 * 4. an erase composite whose result frames do not match the range is `erase_mismatch`;
 * 5. an expand the model refused is `expand_rejected`;
 * 6. a remove-background the model refused is `media_refused`;
 * 7. a running mask or composite job's `tracking_output_mismatch` or `empty_foreground` is `internal` (admission checked them);
 * 8. any other container reason or report refusal (`tool_failed`, `internal`, `no_audio_track`, `over_cap`, `empty`) as itself;
 * 9. any other model step category (`timeout`, `failed`) is `tool_failed`.
 *
 * Every message is a code `readTaskFailure` reads back, so the web's `failureSentence` has a sentence for it.
 */
import { describe, expect, it } from "vitest";
import { AccountKeyFailure, NoUpstreamAvailable, SendNotAccepted, UpstreamRequestRejected, UpstreamTaskFailed, type UnavailableReason } from "@breatic/provider";
import { clearRegisteredSecrets, DeadlinePassed, encodeTaskFailure, readTaskFailure, registerSecret, TASK_FAILURE_REASONS } from "@breatic/shared";
import { CONTAINER_FAILURES } from "@breatic/shared/mini-tools";
import { MediaRunFailed } from "@worker/handlers/media-run.js";
import { videoToolFailure } from "@worker/handlers/mini-tool/run-failure.js";

const OWNER = "8b1c0f4e-0000-4000-8000-000000000002";

/**
 * A run provider answered failed, as `runMedia` throws it.
 * @param reason - provider's reason.
 * @param displayName - The model as the user knows it.
 * @returns The error.
 */
function failed(reason: Error, displayName = "Bria Video Eraser"): MediaRunFailed {
  return new MediaRunFailed(reason, [], displayName);
}

/**
 * A submit the upstream refused with a status.
 * @param status - The status.
 * @returns The error.
 */
function refused(status: number): MediaRunFailed {
  return failed(new UpstreamRequestRejected("m", "wavespeed", "refused", [], { status }));
}

/**
 * A run no upstream could serve.
 * @param reasons - Why each was skipped.
 * @returns The error.
 */
function unavailable(...reasons: UnavailableReason[]): MediaRunFailed {
  return failed(new NoUpstreamAvailable("m", reasons));
}

/**
 * An asynchronous model failure carrying the upstream's error object (execution design §11.3).
 * @param detail - The error object.
 * @returns The error.
 */
function asyncFailure(detail: unknown): MediaRunFailed {
  return failed(new UpstreamTaskFailed("wavespeed", JSON.stringify(detail), detail));
}

describe("row 1: a key failure names the key (execution design §12.3 row 1)", () => {
  it("RF01 a model step that failed on the payer's key stores the key's code, the model, the upstream, why and whose key", () => {
    const error = failed(new AccountKeyFailure("bria-video-eraser-mask", "account_key_failed", { upstream: "wavespeed", reason: "no_balance" }));
    const stored = videoToolFailure("video.erase", "generate", { thrown: error }, OWNER);
    expect(stored.code).toBe("mini_tool_failed");
    expect(stored.step).toBe("generate");
    expect(readTaskFailure(stored.message)).toEqual({
      reason: "account_key_failed", model: "Bria Video Eraser", upstream: "wavespeed", keyReason: "no_balance", keyOwner: OWNER,
    });
  });

  it("RF02 an upstream the payer's key runs on that could not be reached stores upstream_unavailable", () => {
    const error = failed(new AccountKeyFailure("wan-2.1-14b-vace", "upstream_unavailable", { upstream: "wavespeed", lasting: false }), "Wan VACE");
    const stored = videoToolFailure("video.expand", "generate", { thrown: error }, OWNER);
    expect(readTaskFailure(stored.message)).toMatchObject({ reason: "upstream_unavailable", model: "Wan VACE", upstream: "wavespeed", keyOwner: OWNER });
  });

  it("RF03 a bare AccountKeyFailure keysById threw at pickup stores account_key_missing, naming the upstream and the owner", () => {
    // keysById throws this when the task's key row was replaced or deleted after admission.
    const error = new AccountKeyFailure("", "account_key_missing", { upstream: "wavespeed" });
    const stored = videoToolFailure("video.remove-bg", "generate", { thrown: error }, OWNER);
    expect(stored.code).toBe("mini_tool_failed");
    expect(readTaskFailure(stored.message)).toMatchObject({ reason: "account_key_missing", upstream: "wavespeed", keyOwner: OWNER });
  });

  it("RF04 a key failure wins over the model's own refusal category", () => {
    const error = failed(new AccountKeyFailure("bria-video-eraser-mask", "account_key_failed", { upstream: "wavespeed", reason: "invalid" }));
    const stored = videoToolFailure("video.erase", "generate", { thrown: error, category: "model_rejected" }, OWNER);
    expect(readTaskFailure(stored.message).reason).toBe("account_key_failed");
  });
});

describe("row 2: a run that ran out of time is expired (execution design §12.3 row 2)", () => {
  it.each([
    ["video.erase", "mask", { reason: "expired" }],
    ["video.expand", "window_mask", { reason: "expired" }],
    ["video.remove-bg", "prepare", { reason: "expired" }],
    ["video.erase", "generate", { thrown: new DeadlinePassed() }],
    ["video.expand", "generate", { thrown: new DeadlinePassed() }],
  ] as const)("RF05 %s at %s from %j stores expired with the step expired", (tool, step, cause) => {
    expect(videoToolFailure(tool, step, cause)).toEqual({ code: "expired", message: "expired", step: "expired" });
  });
});

describe("rows 3–6: the model's refusal per tool (execution design §12.3 rows 3–6)", () => {
  it.each([
    ["RF06 an erase the model refused with 400", "video.erase", { thrown: refused(400) }, "erase_rejected"],
    ["RF07 an erase Bria refused asynchronously (category model_rejected)", "video.erase", { thrown: asyncFailure({ code: 1401 }), category: "model_rejected" as const }, "erase_rejected"],
    ["RF08 an expand the model refused with 422", "video.expand", { thrown: refused(422) }, "expand_rejected"],
    ["RF09 an expand no upstream takes", "video.expand", { thrown: unavailable({ upstream: "wavespeed", kind: "unsupported_input", reason: "at most 5 seconds" }) }, "expand_rejected"],
    ["RF10 a remove-background the model refused", "video.remove-bg", { thrown: refused(400) }, "media_refused"],
    ["RF11 a remove-background no upstream takes", "video.remove-bg", { thrown: unavailable({ upstream: "wavespeed", kind: "unsupported_input", reason: "at most 60 seconds" }) }, "media_refused"],
  ] as const)("%s stores %s", (_name, tool, cause, message) => {
    expect(videoToolFailure(tool, "generate", cause)).toEqual({ code: "mini_tool_failed", message, step: "generate" });
  });

  it("RF12 an erase composite whose result frame count differs from the range stores erase_mismatch", () => {
    expect(videoToolFailure("video.erase", "composite", { reason: "model_output_mismatch" })).toEqual({ code: "mini_tool_failed", message: "erase_mismatch", step: "composite" });
  });
});

describe("a model's refusal of the content (inner#2417)", () => {
  const blocked = (): MediaRunFailed => failed(new UpstreamTaskFailed("wavespeed", "Flagged", { code: 1200 }, "content_blocked"));
  it("RF34 says a content refusal in the model's words for a removal, an erase and an expand; a lip-sync keeps its model-failed sentence with the person and the model's words", () => {
    for (const tool of ["video.remove-bg", "video.erase", "video.expand"] as const) {
      expect(videoToolFailure(tool, "generate", { thrown: blocked() })).toEqual({ code: "mini_tool_failed", message: encodeTaskFailure("content_blocked", { said: "Flagged" }), step: "generate" });
    }
    expect(readTaskFailure(videoToolFailure("video.lip-sync", "generate", { thrown: blocked() }, undefined, 2).message)).toMatchObject({ reason: "lipsync_model_failed", person: 2, said: "Flagged" });
  });
});

describe("row 7: a tracking result that no longer fits during the run is ours (execution design §12.3 row 7)", () => {
  it.each([
    ["mask", "tracking_output_mismatch"], ["mask", "empty_foreground"], ["composite", "tracking_output_mismatch"], ["composite", "empty_foreground"],
  ] as const)("RF13 an erase %s job that answers %s stores internal", (step, reason) => {
    expect(videoToolFailure("video.erase", step, { reason })).toEqual({ code: "mini_tool_failed", message: "internal", step });
  });
});

describe("row 8: other container reasons and report refusals as themselves (execution design §12.3 row 8)", () => {
  it.each([
    ["video.erase", "prepare", "tool_failed"], ["video.erase", "stitch", "internal"], ["video.erase", "prepare", "no_audio_track"],
    ["video.expand", "window", "tool_failed"], ["video.expand", "condition", "internal"], ["video.expand", "composite", "no_audio_track"],
    // The remove-background model input preparation is a container step: its failure lands here, never as a step error (§12.3).
    ["video.remove-bg", "prepare", "internal"], ["video.remove-bg", "prepare", "tool_failed"], ["video.remove-bg", "stitch", "tool_failed"],
    // The remove-background output the ingest Worker pulled, refused by ingestReportRefusal: the run fails with its reason (§12.4).
    ["video.remove-bg", "generate", "over_cap"], ["video.remove-bg", "generate", "empty"],
  ] as const)("RF14 %s at %s answering %s stores it as it is", (tool, step, reason) => {
    expect(videoToolFailure(tool, step, { reason })).toEqual({ code: "mini_tool_failed", message: reason, step });
  });
});

describe("row 9: any other model step category is tool_failed (execution design §12.3 row 9)", () => {
  it.each([
    ["an erase every upstream answered 429 (timeout)", "video.erase", { thrown: unavailable({ upstream: "wavespeed", kind: "failed", failure: "http_status", status: 429 }) }],
    ["an erase the submit refused with 403 (failed)", "video.erase", { thrown: refused(403) }],
    ["an expand VACE failed asynchronously (failed)", "video.expand", { thrown: asyncFailure({ code: 1401 }) }],
    ["a remove-background whose sends the upstream never took (timeout)", "video.remove-bg", { thrown: new Error("busy"), category: "timeout" as const }],
    ["a remove-background that threw anything else", "video.remove-bg", { thrown: new Error("boom") }],
  ] as const)("RF15 %s stores tool_failed", (_name, tool, cause) => {
    expect(videoToolFailure(tool, "generate", cause)).toEqual({ code: "mini_tool_failed", message: "tool_failed", step: "generate" });
  });
});

describe("every restored container reason lands on a row (execution design §12.3 row 8 list)", () => {
  // The restored CONTAINER_FAILURES and where an erase composite answering each lands. inner#2047 §13.4 adds `no_face`, the
  // lip-sync faces job's answer; an erase never meets it, and any container reason not stored as itself is tool_failed.
  const LANDS: Record<string, string> = {
    tool_failed: "tool_failed", no_audio_track: "no_audio_track", internal: "internal", empty_foreground: "internal",
    tracking_output_mismatch: "internal", model_output_mismatch: "erase_mismatch", expired: "expired", no_face: "tool_failed",
  };

  it("RF16 the restored CONTAINER_FAILURES are exactly the seven §12.3 names and §13.4's no_face", () => {
    expect([...CONTAINER_FAILURES].sort()).toEqual(Object.keys(LANDS).sort());
  });

  it.each(Object.entries(LANDS))("RF17 an erase composite answering %s stores %s", (reason, message) => {
    expect(videoToolFailure("video.erase", "composite", { reason }).message).toBe(message);
  });
});

describe("what the worker writes reads back as a task row sentence (execution design §12.3, §12.7 shared and worker row)", () => {
  const CASES: readonly (readonly [Parameters<typeof videoToolFailure>[0], string, Parameters<typeof videoToolFailure>[2]])[] = [
    ["video.erase", "generate", { thrown: refused(400) }],
    ["video.erase", "composite", { reason: "model_output_mismatch" }],
    ["video.expand", "generate", { thrown: refused(400) }],
    ["video.remove-bg", "generate", { thrown: refused(400) }],
    ["video.erase", "mask", { reason: "empty_foreground" }],
    ["video.remove-bg", "generate", { reason: "over_cap" }],
    ["video.remove-bg", "generate", { reason: "empty" }],
    ["video.expand", "condition", { reason: "no_audio_track" }],
    ["video.expand", "generate", { thrown: asyncFailure({ code: 9 }) }],
    ["video.erase", "mask", { reason: "expired" }],
  ];

  it.each(CASES)("RF18 %s at %s: the message is a task failure code readTaskFailure reads back as itself", (tool, step, cause) => {
    const { message } = videoToolFailure(tool, step, cause);
    expect((TASK_FAILURE_REASONS as readonly string[]).includes(message)).toBe(true);
    expect(readTaskFailure(message).reason).toBe(message);
  });
});

// inner#2047 execution design §13.6 (and the restore DD's lip-sync failure mapping rows): a lip-sync run fails as one whole with
// one task row code. A person found with no face in the range it is used over (`lipsync_faces` answering `no_face`, or the
// person's track join or faces job answering `empty_foreground`) is `lipsync_no_face`; the lip-sync model refusing a person's
// input is `lipsync_rejected`; the tracker refusing is not the person's refusal and, like `tracking_output_mismatch` and every
// other container reason, is `tool_failed`. Which person it was travels in the message; the walk tests pin that part
// (run-model-tools.lip-sync.test.ts), since §13.6 leaves the argument that carries it to the implementation.
describe("a lip-sync run's failure (inner#2047 execution design §13.6)", () => {
  it.each([
    ["faces", "no_face"], ["faces", "empty_foreground"], ["join", "empty_foreground"],
  ] as const)("RF20 a %s job answering %s stores lipsync_no_face", (step, reason) => {
    const stored = videoToolFailure("video.lip-sync", step, { reason });
    expect(stored).toMatchObject({ code: "mini_tool_failed", step });
    expect(readTaskFailure(stored.message).reason).toBe("lipsync_no_face");
  });

  it.each([
    ["join", "tracking_output_mismatch"], ["faces", "tracking_output_mismatch"], ["faces", "tool_failed"], ["clip", "tool_failed"],
    ["stem", "tool_failed"], ["composite", "tool_failed"], ["stitch", "tool_failed"], ["prepare", "tool_failed"],
  ] as const)("RF21 a %s job answering %s stores tool_failed", (step, reason) => {
    expect(videoToolFailure("video.lip-sync", step, { reason })).toEqual({ code: "mini_tool_failed", message: "tool_failed", step });
  });

  it("RF22 the lip-sync model refusing a person's input stores lipsync_rejected", () => {
    const stored = videoToolFailure("video.lip-sync", "generate", { thrown: refused(422) });
    expect(stored).toMatchObject({ code: "mini_tool_failed", step: "generate" });
    expect(readTaskFailure(stored.message).reason).toBe("lipsync_rejected");
  });

  it("RF23 the tracker refusing a person's clip is no lip-sync refusal: tool_failed", () => {
    expect(videoToolFailure("video.lip-sync", "track", { thrown: refused(400), category: "model_rejected" }))
      .toEqual({ code: "mini_tool_failed", message: "tool_failed", step: "track" });
  });

  it("RF24 a lip-sync run that ran out of time is expired", () => {
    expect(videoToolFailure("video.lip-sync", "composite", { reason: "expired" })).toEqual({ code: "expired", message: "expired", step: "expired" });
  });

  // Review round 2: the vendor's own failure reaches the user with the person and the vendor's words (user decision: a
  // limit the vendor states nowhere is not ours to enforce, and the vendor's error goes back to the user).
  it("RF26 the lip-sync model failing a person's task after accepting it stores lipsync_model_failed with its words", () => {
    const stored = videoToolFailure("video.lip-sync", "generate", { thrown: failed(new UpstreamTaskFailed("wavespeed", "The job failed unexpectedly.")) }, undefined, 2);
    expect(stored).toMatchObject({ code: "mini_tool_failed", step: "generate" });
    expect(readTaskFailure(stored.message)).toEqual({ reason: "lipsync_model_failed", person: 2, said: "The job failed unexpectedly." });
  });

  it("RF27 the lip-sync model refusing a person's input stores lipsync_rejected with the upstream's own words, never our request's", () => {
    const refusal = new UpstreamRequestRejected("m", "wavespeed", 'Request to https://api.example/v3/lipsync answered 400: {"code":400,"message":"audio too long"}', [], { status: 400, upstreamError: "audio too long" });
    const stored = videoToolFailure("video.lip-sync", "generate", { thrown: failed(refusal) }, undefined, 1);
    expect(readTaskFailure(stored.message)).toEqual({ reason: "lipsync_rejected", person: 1, said: "audio too long" });
  });

  it("RF29 a refusal or a failed task that came with no words names the person and stores none", () => {
    const refusal = new UpstreamRequestRejected("m", "wavespeed", "Request to https://api.example/v3/lipsync answered 400: ", [], { status: 400 });
    expect(readTaskFailure(videoToolFailure("video.lip-sync", "generate", { thrown: failed(refusal) }, undefined, 1).message)).toEqual({ reason: "lipsync_rejected", person: 1 });
    expect(readTaskFailure(videoToolFailure("video.lip-sync", "generate", { thrown: failed(new UpstreamTaskFailed("wavespeed", undefined)) }, undefined, 1).message))
      .toEqual({ reason: "lipsync_model_failed", person: 1 });
  });

  it("RF30 a secret in the upstream's words is stored redacted", () => {
    const secret = "lip-sync-secret-value-for-redaction";
    registerSecret(secret);
    const stored = videoToolFailure("video.lip-sync", "generate", { thrown: failed(new UpstreamTaskFailed("wavespeed", `bad key ${secret}`)) }, undefined, 1);
    clearRegisteredSecrets();
    expect(readTaskFailure(stored.message)).toEqual({ reason: "lipsync_model_failed", person: 1, said: "bad key [Redacted]" });
  });

  it.each<[string, unknown, string | undefined]>([
    ["a send the upstream never took", new SendNotAccepted("wavespeed", new Error("busy")), undefined],
    ["every upstream answering 503", unavailable({ upstream: "wavespeed", kind: "failed", failure: "http_status", status: 503 }), undefined],
    ["an upstream account out of balance", unavailable({ upstream: "wavespeed", kind: "failed", failure: "insufficient_balance" }), undefined],
    ["a refusal that is neither 400 nor 422", failed(new UpstreamRequestRejected("m", "wavespeed", "Request to https://api.example answered 403: no", [], { status: 403, upstreamError: "moderation" })), "moderation"],
    ["a run that produced no output", failed(new Error("The run produced no output")), undefined],
  ])("RF31 the lip-sync model step ending with %s is lipsync_model_failed and names the person", (_name, thrown, said) => {
    const stored = videoToolFailure("video.lip-sync", "generate", { thrown }, undefined, 2);
    expect(stored).toMatchObject({ code: "mini_tool_failed", step: "generate" });
    expect(readTaskFailure(stored.message)).toEqual({ reason: "lipsync_model_failed", person: 2, ...(said === undefined ? {} : { said }) });
  });

  it("RF32 a lip-sync model step ending with an upstream failure about no known person says so without a number", () => {
    expect(videoToolFailure("video.lip-sync", "generate", { thrown: new SendNotAccepted("wavespeed", new Error("busy")) }).message).toBe("lipsync_model_failed");
  });

  it("RF28 the tracker failing a person's clip after accepting it is still tool_failed", () => {
    expect(videoToolFailure("video.lip-sync", "track", { thrown: asyncFailure({ code: 1 }) }, undefined, 1))
      .toEqual({ code: "mini_tool_failed", message: "tool_failed", step: "track" });
  });

  it.each<[string, AccountKeyFailure, Record<string, unknown>]>([
    ["turned down", new AccountKeyFailure("m", "account_key_failed", { upstream: "wavespeed", reason: "invalid" }), { reason: "account_key_failed", keyReason: "invalid" }],
    ["out of balance", new AccountKeyFailure("m", "account_key_failed", { upstream: "wavespeed", reason: "no_balance" }), { reason: "account_key_failed", keyReason: "no_balance" }],
    ["without the model", new AccountKeyFailure("m", "account_key_failed", { upstream: "wavespeed", reason: "model_not_found" }), { reason: "account_key_failed", keyReason: "model_not_found" }],
    ["rate limited", new AccountKeyFailure("m", "account_key_failed", { upstream: "wavespeed", reason: "rate_limited" }), { reason: "account_key_failed", keyReason: "rate_limited" }],
    ["on an upstream that stays down", new AccountKeyFailure("m", "upstream_unavailable", { upstream: "wavespeed", lasting: false }), { reason: "upstream_unavailable" }],
    ["deleted", new AccountKeyFailure("", "account_key_missing", { upstream: "wavespeed" }), { reason: "account_key_missing" }],
  ])("RF33 a lip-sync model step on the payer's key, %s, tells the key's failure", (_name, thrown, told) => {
    const stored = videoToolFailure("video.lip-sync", "generate", { thrown: failed(thrown) }, OWNER, 2);
    expect(readTaskFailure(stored.message)).toMatchObject({ ...told, upstream: "wavespeed", keyOwner: OWNER });
  });
});

// inner#2047 execution design §13.6 转场 row: a transitions run fails as split and remove-background do, one sentence, no retry.
// It has no model step, so its container reasons land on the frames runner's `failedResult` (run-transitions.test.ts).

// inner#2262: Seedance refusing a retake is told in its own words, since the user can change the prompt it refused; the
// model not finishing (a failed task, or a result too short to place) is told with its words and a Run again; any other
// container reason the composite or a still gives is ours.
describe("a segment retake's failure (inner#2262)", () => {
  it("RF40 Seedance refusing the request stores retake_rejected with the upstream's own words", () => {
    const refusal = new UpstreamRequestRejected("m", "wavespeed", 'Request to https://api.example/v3/seedance answered 400: {"message":"prompt flagged"}', [], { status: 400, upstreamError: "prompt flagged" });
    const stored = videoToolFailure("video.retake", "generate", { thrown: failed(refusal) });
    expect(stored).toMatchObject({ code: "mini_tool_failed", step: "generate" });
    expect(readTaskFailure(stored.message)).toEqual({ reason: "retake_rejected", said: "prompt flagged" });
  });

  it("RF41 a refusal with no words stores retake_rejected alone", () => {
    expect(readTaskFailure(videoToolFailure("video.retake", "generate", { thrown: refused(400), category: "model_rejected" }).message)).toEqual({ reason: "retake_rejected" });
  });

  it.each([["head", "tool_failed", "tool_failed"], ["generate", "expired", "expired"]] as const)("RF42 %s answering %s stores %s", (step, reason, code) => {
    expect(videoToolFailure("video.retake", step, { reason }).message).toBe(code);
  });

  it("RF44 a task the model accepted and then failed stores retake_model_failed with its own words", () => {
    const stored = videoToolFailure("video.retake", "generate", { thrown: failed(new UpstreamTaskFailed("wavespeed", "output may contain sensitive content")) });
    expect(stored).toMatchObject({ code: "mini_tool_failed", step: "generate" });
    expect(readTaskFailure(stored.message)).toEqual({ reason: "retake_model_failed", said: "output may contain sensitive content" });
  });

  it("RF45 a model failure with no words stores retake_model_failed alone", () => {
    expect(readTaskFailure(videoToolFailure("video.retake", "generate", { thrown: failed(new UpstreamTaskFailed("wavespeed", undefined)) }).message)).toEqual({ reason: "retake_model_failed" });
  });

  it("RF46 a result too short to place is retake_model_failed, the model not finishing", () => {
    expect(readTaskFailure(videoToolFailure("video.retake", "composite", { reason: "model_output_mismatch" }).message)).toEqual({ reason: "retake_model_failed" });
  });

  it("RF47 a content refusal is told as one, in the model's words, as for an erase", () => {
    const blocked = failed(new UpstreamTaskFailed("wavespeed", "Flagged", { code: 1200 }, "content_blocked"));
    expect(videoToolFailure("video.retake", "generate", { thrown: blocked })).toEqual({ code: "mini_tool_failed", message: encodeTaskFailure("content_blocked", { said: "Flagged" }), step: "generate" });
  });
});
