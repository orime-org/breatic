// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One node's fields as the Agent reads them and a proposal on it changes them
 * (inner#2039): read off a `snapshotOfPick` entry, the same entry the Agent is
 * handed. Reading a canvas, adding nodes to the Agent and the check at the
 * press all call {@link nodeFieldsOf}, so what the read recorded and what the
 * press finds compare value for value.
 */

import { GENERATION_NODE_MODES, extractPromptText, isGenerationNodeType, isStandInOn, type ReadCanvas, type ReadCanvasNode, type ReadGeneration } from '@breatic/shared';

import type { CanvasEdge } from '@web/data/yjs/canvas-space';
import type { PickSnapshot } from '@web/spaces/canvas/attach-nodes';
import { slotsFor } from '@web/spaces/canvas/generate/proposal-fills';

/** A node's fields, without how the read handed them to the model. */
export type NodeFields = Omit<ReadCanvasNode, 'partial' | 'cut'>;

/**
 * A value as a record, or an empty one.
 * @param value - Anything.
 * @returns The record.
 */
function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * A value as a string holding more than blanks, or undefined.
 * @param value - Anything.
 * @returns The string.
 */
function wordsOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/**
 * A dialogue's lines read back off its script, each `Name: words` line paired
 * with its speaker's number; the notes before them are not lines.
 * @param script - The script the snapshot carries for the mode.
 * @param speakers - The speakers, in order.
 * @returns The lines.
 */
function linesOf(script: string, speakers: readonly unknown[]): NonNullable<ReadGeneration['lines']> {
  const names = speakers.map((one) => extractPromptText(String(recordOf(one).speaker ?? '')));
  return script.split('\n').flatMap((line) => {
    const at = names.findIndex((name) => name !== '' && line.startsWith(`${name}: `));
    const name = names[at];
    return name === undefined ? [] : [{ speaker: at + 1, prompt: line.slice(name.length + 2) }];
  });
}

/**
 * What a generating node runs as it stands: the current mode's model and
 * params, its words as the run sends them (shots or a dialogue's lines in
 * place of the main prompt), and how many results it asks for.
 * @param entry - The node's snapshot entry.
 * @returns The generation, or undefined for a node that generates nothing.
 */
function generationOf(entry: PickSnapshot['nodes'][number]): ReadGeneration | undefined {
  const current = recordOf(entry.current);
  const mode = current.mode;
  const model = current.model;
  if (typeof mode !== 'string' || typeof model !== 'string') return undefined;
  const data = recordOf(entry.data);
  const record = recordOf(recordOf(data.paramsByModel)[model]);
  const said = wordsOf(recordOf(data.prompts)[mode]);
  const speakers = Array.isArray(record.speakers) ? record.speakers : [];
  const dialogue = isStandInOn(record) && speakers.length > 0;
  const stored = Array.isArray(data.shots)
    ? data.shots.map((shot) => ({ prompt: String(recordOf(shot).prompt ?? ''), duration: Number(recordOf(shot).duration) }))
    : [];
  const multiShot = data.multiShot === true;
  const shots = multiShot && Array.isArray(data.shots) ? stored : undefined;
  return {
    mode,
    model,
    params: recordOf(current.params) as ReadGeneration['params'],
    ...(shots !== undefined ? { shots } : dialogue ? { lines: said === undefined ? [] : linesOf(said, speakers) } : said === undefined ? {} : { prompt: said }),
    ...(typeof data.outputCount === 'number' ? { outputCount: data.outputCount } : {}),
    // Words sent to a clip turn Multi-shot on or off, and replace the shots it keeps aside on Single shot.
    ...(entry.type === 'video' ? { multiShot, ...(multiShot || stored.length === 0 ? {} : { heldShots: stored }) } : {}),
    ...wordsByMode('promptsByMode', data.prompts),
    ...wordsByMode('lyricsByMode', data.lyrics),
    ...slotsHeld(String(entry.type), data),
  };
}

/**
 * What each mode's slots hold, by mode and then by the slot's param, as the
 * node stores them: modes share param names for different slots (a video's
 * `image` is its first frame in one mode and its character in another).
 * @param type - The node's type.
 * @param data - The node's data as the snapshot carries it.
 * @returns The field, or nothing when every slot is empty.
 */
function slotsHeld(type: string, data: Record<string, unknown>): Pick<ReadGeneration, 'slots'> {
  const modes = isGenerationNodeType(type) ? GENERATION_NODE_MODES[type] : [];
  const byMode = Object.fromEntries(modes.flatMap((mode) => {
    const held = Object.fromEntries(slotsFor(type, mode).flatMap((spec) => {
      const value = data[spec.field];
      return value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0) ? [] : [[spec.param, value]];
    }));
    return Object.keys(held).length === 0 ? [] : [[mode, held]];
  }));
  return Object.keys(byMode).length === 0 ? {} : { slots: byMode as NonNullable<ReadGeneration['slots']> };
}

/**
 * Each mode's words a node holds under a per-mode map, the empty ones left out.
 * @param key - The field the words go under.
 * @param value - The map as the snapshot carries it: each mode's words as text.
 * @returns The field, or nothing when no mode holds words.
 */
function wordsByMode<K extends 'promptsByMode' | 'lyricsByMode'>(key: K, value: unknown): Partial<Record<K, Record<string, string>>> {
  const words = Object.fromEntries(Object.entries(recordOf(value)).flatMap(([mode, text]) => {
    const said = wordsOf(text);
    return said === undefined ? [] : [[mode, said]];
  }));
  return Object.keys(words).length === 0 ? {} : ({ [key]: words } as Partial<Record<K, Record<string, string>>>);
}

/**
 * One node's fields: its name and lock, what it holds (a text node's words, any
 * other node's material or result), what it runs when it generates, and the
 * nodes its words @.
 * @param entry - The node's snapshot entry.
 * @returns The fields.
 */
export function nodeFieldsOf(entry: PickSnapshot['nodes'][number]): NodeFields {
  const data = recordOf(entry.data);
  const type = String(entry.type);
  const generation = type === 'text' ? undefined : generationOf(entry);
  const text = type === 'text' ? (wordsOf(data.body) ?? wordsOf(data.content)) : undefined;
  const content = type === 'text' ? undefined : wordsOf(data.content);
  return {
    id: entry.id,
    type,
    name: typeof data.name === 'string' ? data.name : '',
    locked: data.locked === true,
    ...(content === undefined ? {} : { content }),
    ...(text === undefined ? {} : { text }),
    ...(generation === undefined ? {} : { generation }),
    ...(entry.mentions === undefined ? {} : { mentions: entry.mentions as NonNullable<NodeFields['mentions']> }),
  };
}

/** How a read handed each node to the model: fitted to its name, or with some fields' words cut short. */
export interface NodeFit {
  partial: boolean;
  cut: string[];
}

/**
 * A read canvas as the server keeps it: each node's fields, how the read handed
 * it to the model, and every link into the nodes read, so a node's newest read
 * says all that feeds it. A node that reached the model as its name alone is
 * kept to what it is: a proposal on it has it read again first.
 * @param nodes - The nodes read, as the snapshot hands them over.
 * @param links - The links on the canvas.
 * @param space - The canvas they are on.
 * @param space.id - Its Space id.
 * @param space.name - Its name.
 * @param fitOf - How each node went to the model; whole when not given.
 * @returns The record.
 */
export function readCanvasOf(
  nodes: PickSnapshot['nodes'],
  links: readonly CanvasEdge[],
  space: { id: string; name: string },
  fitOf: (id: string) => NodeFit = () => ({ partial: false, cut: [] }),
): ReadCanvas {
  const read = new Set(nodes.map((entry) => entry.id));
  return {
    spaceId: space.id,
    spaceName: space.name,
    nodes: nodes.map((entry) => {
      const fit = fitOf(entry.id);
      const fields = nodeFieldsOf(entry);
      if (!fit.partial) return { ...fields, ...fit };
      const { id, type, name, locked, content } = fields;
      return { id, type, name, locked, ...(content === undefined ? {} : { content }), ...fit };
    }),
    edges: links.flatMap(({ source, target }) => (read.has(target) ? [{ source, target }] : [])),
  };
}
