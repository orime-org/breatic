// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What every tool of the page is made with (inner#2487, design 4.3). */

import { newId, t, type DesktopAgentHost } from '@breatic/shared';
import type { z } from 'zod';

import type { localAgentApi } from '@web/data/api/local-agent';
import { uploadMedia, UploadFailedError, type UploadFailure } from '@web/data/upload/media-upload';
import { docName } from '@web/data/yjs/manager';
import { readSpaces, type ProjectSpace } from '@web/data/yjs/project-meta';
import type { AgentHand } from '@web/pages/agent-host/land-on-canvas';
import type { PageToolResult } from '@web/pages/agent-host/local-run';
import { ToolRefusal, type HeldDoc } from '@web/pages/agent-host/space-hold';
import type { LandedStep } from '@web/pages/project/chat/local-steps';
import { refusedFormatParams } from '@web/spaces/canvas/canvas-upload';
import { uploadFailureMessageKey } from '@web/spaces/canvas/upload-failure';
import type { SpaceReadLimits } from '@web/pages/project/chat/space-request-read';

/** What the tools of one run work with. */
export interface PageToolDeps extends AgentHand {
  runId: string;
  api: Pick<typeof localAgentApi, 'callTool'>;
  host: Pick<DesktopAgentHost, 'fillFileInput'>;
  /** The collaboration address reads dial. */
  url: string;
  limits: SpaceReadLimits;
}

/** A tool of the page: what the program is told of it, and what it does with checked arguments. */
export interface PageTool {
  description: string;
  input: z.ZodType;
  run(deps: PageToolDeps, input: unknown, signal: AbortSignal): Promise<PageToolResult>;
}

/**
 * Describe a tool and what it does.
 * @param description - What the program is told.
 * @param input - Its arguments.
 * @param run - What it does with them.
 * @returns The tool.
 */
export function pageTool<S extends z.ZodType>(description: string, input: S, run: (deps: PageToolDeps, input: z.infer<S>, signal: AbortSignal) => Promise<PageToolResult>): PageTool {
  return { description, input, run: run as PageTool['run'] };
}

/**
 * What a tool answers after it changed a Space.
 * @param text - The words for the program.
 * @param landed - Where the change is, which the reply links to.
 * @returns The answer.
 */
export function changed(text: string, landed: LandedStep): PageToolResult {
  return { text, shown: { landed } };
}

/**
 * The Project's Spaces as they are now.
 * @param hand - Whose hand asks.
 * @returns Its meta document and the Spaces.
 */
export async function spacesNow(hand: AgentHand): Promise<{ meta: HeldDoc; spaces: readonly ProjectSpace[] }> {
  const { hold, projectId } = hand;
  const meta = await hold.open(docName.projectMeta(projectId), false);
  return { meta, spaces: readSpaces(meta.doc) };
}

/** The Space types a tool may ask for, as a sentence names one. */
const SPACE_WORDS = { canvas: 'a canvas', '3d': 'a 3D Space' } as const;

/**
 * Refuse a Space that is not of the type a tool works on.
 * @param hand - Whose hand asks.
 * @param spaceId - The Space.
 * @param type - The type.
 * @throws {ToolRefusal} When it is none.
 */
export async function assertSpace(hand: AgentHand, spaceId: string, type: keyof typeof SPACE_WORDS): Promise<void> {
  const { spaces } = await spacesNow(hand);
  if (spaces.find((one) => one.id === spaceId)?.type === type) return;
  const fitting = spaces.filter((one) => one.type === type).map((one) => `${JSON.stringify(one.name)} (${one.id})`);
  throw new ToolRefusal(`${spaceId} is not ${SPACE_WORDS[type]} of this Project. ${fitting.length === 0 ? 'It has none; create_space makes one.' : `It has: ${fitting.join(', ')}.`}`);
}

/**
 * A file of the project folder.
 * @param deps - What the run works with.
 * @param deps.host - The client, which opens it.
 * @param deps.runId - The run.
 * @param path - Its path.
 * @returns The file.
 * @throws {ToolRefusal} When the folder has no such file.
 */
export async function folderFile({ host, runId }: PageToolDeps, path: string): Promise<File> {
  const field = document.createElement('input');
  field.type = 'file';
  field.id = `agent-file-${newId()}`;
  field.hidden = true;
  document.body.append(field);
  try {
    const filled = await host.fillFileInput(runId, path, field.id);
    const file = field.files?.[0];
    if (!filled || file === undefined) throw new ToolRefusal(`${path} is not a file inside the project folder.`);
    return file;
  } finally {
    field.remove();
  }
}

/**
 * Why a file did not go up, in the words the user's own page has for it.
 * @param failure - How the upload ended.
 * @param failure.reason - The reason.
 * @param failure.serverMessage - The server's own sentence, when it gave one.
 * @param file - The file.
 * @returns The refusal.
 */
export function uploadRefusal({ reason, serverMessage }: Pick<UploadFailure, 'reason' | 'serverMessage'>, file: File): ToolRefusal {
  return new ToolRefusal(serverMessage ?? t(uploadFailureMessageKey(reason), { filename: file.name, ...refusedFormatParams(file) })); // direction:allow a program reads it, not a screen
}

/**
 * Put a file in the Project, on nothing in a Space yet.
 * @param file - The file.
 * @param where - Where it was made.
 * @param where.projectId - The Project.
 * @param where.spaceId - The Space, when it was made in one.
 * @param signal - Stops it.
 * @returns The address it is stored under.
 * @throws {ToolRefusal} When it did not go up; says why.
 */
export async function storeFile(file: File, where: { projectId: string; spaceId?: string }, signal: AbortSignal): Promise<string> {
  const stored = await uploadMedia(file, { ...where, derived: true }, undefined, signal).catch((err: unknown) => {
    throw err instanceof UploadFailedError ? uploadRefusal(err, file) : err;
  });
  return stored.fileUrl;
}
