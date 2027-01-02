// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Bring a picture found elsewhere into our storage (inner#1315).
 *
 * A proposal carries only material in our storage, and a picture the model
 * found is on somebody else's server. Saving it is the model's call to make,
 * so it is a tool of its own; the proposal check only says when an address is
 * not ours yet. The storing itself needs the project, the user and the
 * server's gates, so the server hands it in through the tool's context.
 */

import { tool, type Tool } from "ai";
import { z } from "zod";
import { FAILURE_LINES, type FailureLine } from "@breatic/shared";
import { userUrlSchema } from "@domain/asset/source-url.js";
import { isStop, stoppedByUser, toolFailed, turnedAway } from "@domain/agent/tools/failure.js";
import { PROPOSE_CANVAS_ACTION } from "@domain/agent/tools/tool-names.js";

/** A saved picture, as the model reads it back. */
export interface SavedMaterial {
  /** Its address in our storage. */
  url: string;
  /** What the stored bytes are, as the ledger judged them. */
  mimeType: string;
  width: number | null;
  height: number | null;
}

/** Why a save did not happen, as far as the model needs to know. */
export type SaveRefusalKind = "address" | "link" | "rate_limited" | "storage_full" | "no_access";

/** A save the server refused, and why. */
export class SaveRefused extends Error {
  /**
   * A refusal of one kind.
   * @param kind - Which gate refused it.
   * @param detail - For a link, the reason its transfer was settled with.
   * @throws {never} Never.
   */
  constructor(
    readonly kind: SaveRefusalKind,
    readonly detail?: string,
  ) {
    super(`the save was refused: ${kind}${detail ? ` (${detail})` : ""}`);
    this.name = "SaveRefused";
  }
}

/** How the server stores a link for this turn's project and user. */
export type SaveToStorage = (url: string, signal?: AbortSignal, call?: { toolCallId: string }) => Promise<SavedMaterial>;

/** What this tool is handed in its context. */
export interface SaveContext extends Record<string, unknown> {
  saveToStorage: SaveToStorage;
}

const saveContextSchema: z.ZodType<SaveContext> = z.object({
  saveToStorage: z.custom<SaveToStorage>((value) => typeof value === "function", "a save function"),
});

const inputSchema = z.object({
  url: userUrlSchema.describe("The https address of the picture to save, as it was found."),
});

/** The user's cause for each reason a link could not be saved. */
const LINK_LINES: Readonly<Record<string, FailureLine>> = {
  source_unreachable: FAILURE_LINES.linkUnreachable,
  unsupported_type: FAILURE_LINES.unsupportedType,
  over_cap: FAILURE_LINES.fileTooLarge,
  empty: FAILURE_LINES.emptyFile,
};

/**
 * The failure the model and the user are told when a file was not stored, whichever tool wanted it stored.
 * @param err - What the save threw: a refusal, or a fault on our side.
 * @returns The error to throw from `execute`.
 * @throws {never} Never.
 */
export function saveFailure(err: unknown): Error {
  if (!(err instanceof SaveRefused)) {
    return toolFailed("Storing the file failed on our side. Trying once more may work.", FAILURE_LINES.ourFault, err);
  }
  switch (err.kind) {
    case "address":
      return toolFailed(
        "Only a file at an https address of at most 2048 characters can be stored. Ask the user for such an address, " +
          "or for the file itself.",
        FAILURE_LINES.linkUnreachable,
      );
    case "link":
      return toolFailed(
        `The file at that address could not be saved (${err.detail ?? "no reason given"}). ` +
          "Use another address rather than trying this one again.",
        LINK_LINES[err.detail ?? ""] ?? FAILURE_LINES.ourFault,
      );
    case "rate_limited":
      return toolFailed(
        "Too many links were fetched into storage in a short time (saves and links pasted on the canvas count " +
          "together). Wait a minute before saving another.",
        FAILURE_LINES.tooFrequent,
      );
    case "storage_full":
      return toolFailed(
        "The studio has no storage left, so nothing can be saved. Tell the user, and do not try again.",
        FAILURE_LINES.storageFull,
      );
    case "no_access":
      return toolFailed(
        "The user cannot add material to this project. Tell the user, and do not try again.",
        FAILURE_LINES.noPermission,
      );
  }
}

/**
 * The save tool, as a turn receives it.
 *
 * A fresh one per turn, for the same reason as `understand_media`: the model
 * can send several calls in one step, and one picture at a time is what keeps
 * a step from holding several transfers at once. A call that arrives while one
 * is saving is turned away, naming what to wait for.
 * @returns The tool.
 * @throws {Error} From `execute`, a failure the model reads.
 */
export function makeSaveImageTool(): Tool<z.infer<typeof inputSchema>, SavedMaterial, SaveContext> {
  let running = false;

  return tool({
    description:
      "Save a picture found on the web into the user's storage, so a node can hold it. " +
      `Nodes in ${PROPOSE_CANVAS_ACTION} only take material from our storage, so save a found ` +
      "picture first and use the address this answers with. Save one picture at a time, and " +
      "wait for the answer before saving the next.",
    inputSchema,
    contextSchema: saveContextSchema,
    metadata: { runningLine: "chat.tool.savingImage" },
    execute: async (
      { url },
      { abortSignal, context, toolCallId }: { abortSignal?: AbortSignal; context: SaveContext; toolCallId: string },
    ): Promise<SavedMaterial> => {
      if (running) {
        // Past tense: this sentence is stored on the call and read again by
        // every later turn, when nothing is saving any more.
        throw turnedAway(
          "Another picture was already being saved when this one arrived. Read that answer, " +
            "then save this one.",
        );
      }
      running = true;

      let saved;
      try {
        saved = await context.saveToStorage(url, abortSignal, { toolCallId });
      } catch (err) {
        if (isStop(err, abortSignal)) throw stoppedByUser();
        throw saveFailure(err);
      } finally {
        running = false;
      }

      if (!saved.mimeType.startsWith("image/")) {
        throw toolFailed(
          `That address holds ${saved.mimeType}, not a picture. Save only addresses of pictures.`,
          FAILURE_LINES.unsupportedType,
        );
      }
      return saved;
    },
  });
}
