// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the ticket endpoint answers (#173, design §4.2).
 *
 * The sending itself is `sendBytesToIngest` in `@breatic/shared`: the backend
 * sends its own output the same way (#181), and one implementation is what
 * makes that one path rather than two that drift. Finishing is not shared —
 * the Worker asks for a secret a page cannot hold, so the browser hands what
 * it collected to our server (`sendFileAndFinish`) and our server finishes on
 * its behalf. What stays here is the shape our own ticket endpoint answers
 * with, which only the browser asks for.
 */

import type { PoseScene, TierLimitReached } from '@breatic/shared';

/**
 * What the ticket endpoint hands back when bytes have to move: an upload our
 * server already opened at the Worker (inner#1595), so the page can only send
 * parts into this one upload and never open another.
 */
export interface UploadTicket {
  /** R2's id for the open multipart upload. */
  uploadId: string;
  /** The session token the first part carries. */
  token: string;
  /** The key the bytes land under — the server minted it. */
  storageKey: string;
  /** The ingest Worker's base address. */
  uploadUrl: string;
  /** The asset kind the server filed this under. */
  kind: string;
  /** How long every part but the last must be. */
  partSize: number;
  /** How many parts the file was cut into. */
  totalParts: number;
  /**
   * The task row this upload opened on its node (#186). A failed upload's
   * File is stashed under it, so two uploads onto one node each keep their
   * own for a retry. Absent on an upload with no node behind it.
   */
  taskId?: string;
}

/**
 * Where an upload lands and what it is for: a project, which may be uploading
 * its cover (filed as the asset's source) or a 3D scene model (filed as an
 * ordinary upload with no node), or a studio, which uploads nothing but its
 * avatar (filed as the asset's source). An Agent's avatar names its
 * conversation; the ticket carries no project, so it never joins the
 * Project's media (inner#2250), and the project is held here only for the
 * page's own bookkeeping.
 */
export type UploadTargetParams =
  | { projectId: string; studioId?: never; conversationId?: never; purpose?: 'project_cover' | 'scene_model' | 'scene_look' }
  | { studioId: string; projectId?: never; conversationId?: never; purpose: 'studio_avatar' }
  | { projectId: string; conversationId: string; studioId?: never; purpose: 'conversation_avatar' };

/** The Space types whose documents hold upload placeholders collab writes the ending into (inner#1709). */
export type SpaceUploadTarget = 'document' | 'timeline';

/**
 * Where an upload lands and what it is for.
 *
 * All of it is checked against this user's access when the ticket is issued
 * and then stored on the grant, so what the Worker reports back is read
 * against context we hold rather than context a client could restate.
 */
export type UploadContext = UploadTargetParams & {
  /** The node the bytes land on, when this upload has one. */
  nodeId?: string;
  /** The space that node or Document block lives in. */
  spaceId?: string;
  /** The Space placeholder the bytes land in, by its `uploadId`: the server announces the ending and collab writes the placeholder (breatic#1574, inner#1709). */
  uploadId?: string;
  /** The Space type whose document holds that placeholder; named together with `uploadId`. */
  uploadTarget?: SpaceUploadTarget;
  /** `mini_tool` for a mini-tool product. */
  source?: 'mini_tool';
  /** The mini-tool's name when `source` says so. */
  toolName?: string;
  /** True for a byproduct, registered without an activity-feed row of its own. */
  derived?: true;
  /** The name a 3D model is imported under; required with `scene_model`. */
  label?: string;
  /** The 3D object, part and the part's starting picture (null for none); required with `scene_look` (inner#1693). */
  objectId?: string;
  part?: string;
  startMap?: string | null;
  /** The figures a pose image was drawn from, with its node (inner#1827). */
  pose?: PoseScene;
  /** The mark the uploads of one press share (`thisPress`), when it was taken before this one started; it stays in the page. */
  press?: string;
  /** Made by a press that generates rather than uploads, for the words of a full storage; it stays in the page. */
  generating?: boolean;
};

/**
 * What a browser mini-tool's export carries on its ticket, so the task row
 * reads as that tool (inner#888 §7.5).
 */
export interface MiniToolUploadTag {
  source: 'mini_tool';
  toolName: string;
}

/** What a file made in the browser for a node carries on its ticket, kept with the file for Retry: its tool, or its figures (inner#1827). */
export type NodeUploadTag = MiniToolUploadTag | { pose: PoseScene };

/** A ticket request: where the upload lands, and the file it is for. */
export type UploadTicketRequest = UploadContext & {
  filename: string;
  contentType: string;
  size: number;
  /** Mandatory — a hashless upload is refused before it is asked for. */
  hash: string;
};

/**
 * The ticket endpoint's other answer: this studio already holds this content,
 * so nothing moves and the existing URL is reused.
 */
export interface UploadAlreadyStored {
  alreadyExists: true;
  /** The ledger row being reused. */
  assetId: string;
  fileUrl: string;
  kind: string;
  /** Its pixel size, read off it when it was stored; null when there is none. */
  width: number | null;
  height: number | null;
  /** The media facts a Space stores beside the address, as a finished upload's result carries them (inner#2171). */
  coverUrl: string | null;
  durationSeconds: number | null;
  mimeType: string;
  sizeBytes: number;
  /** A 3D model's task row, opened already holding the model (inner#1690). */
  taskId?: string;
}

/**
 * The ticket endpoint's answer when our server could not open the upload at
 * the Worker (inner#1595). The grant and the task row are already settled on
 * the server; `taskId` names that row when the upload opened one.
 */
export interface OpenFailedAnswer {
  openFailed: { reason: string };
  taskId?: string;
}

/** Any answer the ticket endpoint can give. */
export type UploadTicketResponse = UploadTicket | UploadAlreadyStored | OpenFailedAnswer;

/**
 * Tell the two ticket answers apart.
 * @param res - What the ticket endpoint answered.
 * @returns True when nothing needs uploading.
 */
export function isAlreadyStored(
  res: UploadTicketResponse,
): res is UploadAlreadyStored {
  return 'alreadyExists' in res && res.alreadyExists;
}

/**
 * Tell an upload our server could not open from the other answers.
 * @param res - What the ticket endpoint answered.
 * @returns True when no upload was opened.
 */
export function isOpenFailed(res: UploadTicketResponse): res is OpenFailedAnswer {
  return 'openFailed' in res;
}

/** The batch form's other answer: this file was turned down before any bytes moved. */
export interface UploadRefused {
  refused: { reason: 'too_large' } | { reason: 'storage'; full: TierLimitReached };
}

/** What the batch form answers for each file, in the order asked. */
export type BatchTicketAnswer = UploadTicketResponse | UploadRefused;

/**
 * One browser tool's export of many files onto one Space, each on its own node
 * (inner#1303 §7).
 */
export interface BatchTicketRequest {
  projectId: string;
  spaceId: string;
  source: 'mini_tool';
  toolName: string;
  items: { filename: string; contentType: string; size: number; hash: string; nodeId: string }[];
}

/**
 * Tell a refusal from the other two answers.
 * @param res - One file's answer.
 * @returns True when the file was turned down.
 */
export function isRefused(res: BatchTicketAnswer): res is UploadRefused {
  return 'refused' in res;
}

