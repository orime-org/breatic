// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a local Agent's program does with its own tools, as a reply keeps it
 * (inner#2487): a tool call named by its kind, so no tool of ours is taken
 * for one of them.
 */

import type { LocalAskOption, LocalToolKind, ProposalPrice } from '@breatic/shared';

import type { ChatLocalStep } from '@web/pages/project/chat/types';

const PREFIX = 'local_';

/** The server's tool that watches video and listens to sound for a program, at a cost in credits. */
export const WATCH_TOOL = 'understand_media';

/** Every kind, so one a later client sends is told apart from ours. */
const KINDS: Readonly<Record<LocalToolKind, true>> = { command: true, write: true, read: true, web: true, plan: true, other: true };

/**
 * The name a step is kept under.
 * @param kind - What the program does.
 * @returns The name.
 */
export function localStepName(kind: LocalToolKind): string {
  return PREFIX + kind;
}

/**
 * What a kept step does.
 * @param name - The name a tool call is kept under.
 * @returns Its kind, or null when it is no step of a program's own.
 */
export function localStepKind(name: string): LocalToolKind | null {
  const kind = name.startsWith(PREFIX) ? name.slice(PREFIX.length) : '';
  return kind in KINDS ? (kind as LocalToolKind) : null;
}

/** Where a local Agent changed or looked at something, as the reply keeps it: the Space, and the nodes when it is on a canvas. */
export interface LandedStep {
  spaceId: string;
  nodeIds?: string[];
  /** The name of a model brought in. */
  file?: string;
  /** How many of the nodes were not on the canvas before. */
  placed?: number;
  /** The nodes, or a 3D model, generate at these estimates; empty when no credits are charged. */
  generating?: ProposalPrice[];
}

/** What each kind of step reads as. */
const STEPS: Readonly<Record<LocalToolKind, Pick<ChatLocalStep, 'mark' | 'key'>>> = {
  command: { mark: 'run', key: 'chat.local.step.command' },
  write: { mark: 'edit', key: 'chat.local.step.write' },
  read: { mark: 'read', key: 'chat.local.step.read' },
  web: { mark: 'read', key: 'chat.local.step.web' },
  plan: { mark: 'edit', key: 'chat.local.step.plan' },
  other: { mark: 'run', key: 'chat.local.step.other' },
};

/** What each tool of ours that works in one Space reads as. */
const CHANGES: Readonly<Record<string, Pick<ChatLocalStep, 'mark' | 'key'>>> = {
  propose_canvas_action: { mark: 'canvas', key: 'chat.local.step.placed' },
  propose_document_edit: { mark: 'edit', key: 'chat.local.step.edited' },
  edit_scene: { mark: 'edit', key: 'chat.local.step.edited' },
  import_model: { mark: 'edit', key: 'chat.local.step.imported' },
  propose_scene_generation: { mark: 'generate', key: 'chat.local.step.generatingModel' },
  view_scene: { mark: 'read', key: 'chat.local.step.viewed' },
  move_or_rename_nodes: { mark: 'canvas', key: 'chat.local.step.arranged' },
  reply_to_annotation: { mark: 'edit', key: 'chat.local.step.replied' },
  create_space: { mark: 'edit', key: 'chat.local.step.space' },
  undo_last_step: { mark: 'edit', key: 'chat.local.step.undone' },
};

/** A path outside the folder; the client writes the ones inside from the folder. */
const OUTSIDE = /^(?:[/~\\]|\.\.|[a-z]:)/i;

/**
 * What a step was about, on one line.
 * @param input - What it was called with.
 * @returns The words, or an empty string.
 */
export function detailOf(input: unknown): string {
  const detail = (input as { detail?: unknown } | null | undefined)?.detail;
  return typeof detail === 'string' ? detail.trim().replaceAll(/\s*\n\s*/g, ', ') : '';
}

/**
 * The line a finished call of a local Agent's is drawn with. What only the
 * program needs to know draws none: looking up models or guides, and a call
 * of ours that was refused, which it reads and tries again. One that failed
 * at a cost says so, with the cost.
 * @param name - The tool.
 * @param call - The call.
 * @param call.input - What it was called with.
 * @param call.output - What it answered; undefined when it failed.
 * @param call.failed - Whether it failed.
 * @returns The line, or null.
 */
export function localStepLine(name: string, { input, output, failed }: { input: unknown; output: unknown; failed: boolean }): ChatLocalStep | null {
  const kind = localStepKind(name);
  if (kind !== null) {
    const detail = detailOf(input);
    if (!failed) return detail === '' && kind !== 'plan' ? null : { ...STEPS[kind], params: { detail } };
    if (detail === '') return null;
    const outside = (kind === 'read' || kind === 'write') && OUTSIDE.test(detail);
    return { mark: 'no', key: outside ? 'chat.local.step.outside' : 'chat.local.step.failed', params: { detail } };
  }
  if (failed) return null;
  if (name === WATCH_TOOL) {
    const { credits, failed: atACost } = (output ?? {}) as { credits?: number; failed?: boolean };
    const step = atACost ? { mark: 'no' as const, key: 'chat.local.step.watchFailed' } : { mark: 'read' as const, key: 'chat.local.step.watched' };
    return { ...step, ...(credits === undefined ? {} : { credits }) };
  }
  if (output === null || typeof output !== 'object') return null;
  const { landed, spaces, file } = output as { landed?: LandedStep; spaces?: Array<{ name?: string }>; file?: string };
  if (landed !== undefined && CHANGES[name] !== undefined) {
    const step = landed.placed === 0 ? { mark: 'canvas' as const, key: 'chat.local.step.edited' } : CHANGES[name];
    return { ...step, params: { count: landed.placed ?? landed.nodeIds?.length ?? 0, generating: landed.generating === undefined ? 'no' : 'yes', ...(landed.file === undefined ? {} : { detail: landed.file }) }, landed };
  }
  if (Array.isArray(spaces)) {
    const names = spaces.flatMap((space) => (typeof space.name === 'string' ? [space.name] : []));
    return names.length === 0 ? null : { mark: 'read', key: 'chat.local.step.read', params: { detail: names.join(', ') } };
  }
  return typeof file === 'string' ? { mark: 'edit', key: 'chat.local.step.uploaded', params: { detail: file } } : null;
}

/**
 * The line of a question the user answered.
 * @param title - What was asked.
 * @param option - The answer.
 * @returns The line.
 */
export function answeredLine(title: string, option: LocalAskOption): ChatLocalStep {
  return { mark: option === 'deny' ? 'refused' : 'read', key: `chat.local.answered.${option}`, params: { detail: title } };
}
