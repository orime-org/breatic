// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * TipTap custom node for an `@`-picked reference image in the prompt. It renders
 * inline as a small thumbnail chip (design 2026-07-10 §2.2 — option A, no `#N`
 * numbering). The chip is an atom: it stores the STABLE `sourceNodeId` (used for
 * the execute payload + cascade-delete) plus a snapshot `thumbnail` / `label`
 * for display. The t2i grey-out (§2.4 option C) is applied by the editor
 * container's `data-mode` + CSS, so the chip itself never reads the mode.
 */

import { Node, getTextBetween, getTextSerializersFromSchema, mergeAttributes, type Editor, type TextSerializer } from '@tiptap/core';
import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { Plugin } from '@tiptap/pm/state';
import { NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react';
import type { NodeViewProps } from '@tiptap/react';
import { Suggestion, type SuggestionOptions } from '@tiptap/suggestion';
import * as React from 'react';
import type * as Y from 'yjs';

import { useTranslation } from '@web/i18n/use-translation';
import { PROMPT_NOTE_NODE } from '@web/features/prompt-note/prompt-note';
import { MENTION_SOURCE_ID_ATTR, REFERENCE_MENTION_NODE } from '@web/features/reference-mention/mention-node';
import { blockMentions, heldBackBy, MENTION_OPTIONAL_ATTR } from '@web/spaces/canvas/generate/optional-paragraph';
import type { ReferenceRailItem } from '@web/spaces/canvas/generate/derive-references';
import { NO_MENTION_TOKENS, type MentionTokens } from '@web/spaces/canvas/generate/reference-urls';
import { createReferenceMentionCaret } from '@web/features/reference-mention/reference-mention-caret';
import { createLocalUserInputTracker } from '@web/features/reference-mention/reference-mention-local-input';
import { createReferenceMentionRangeHighlight } from '@web/features/reference-mention/reference-mention-range-decoration';
import { SPEAKER_ATTR } from '@web/spaces/canvas/generate/dialogue-line';
import { getNodeIcon } from '@web/spaces/canvas/lib/node-icon';
import { HoverPreview } from '@web/spaces/canvas/nodes/_shared/HoverPreview';
import { useCanvasContext } from '@web/spaces/canvas/canvas-context';
import { poseWords } from '@web/spaces/canvas/pose/pose-words';
import type { MediaFullscreenSource } from '@web/spaces/canvas/nodes/_shared/MediaFullscreen';
import { dialogueText, getLocale, isolate, t, type NodeType } from '@breatic/shared';
import { PreviewImg } from '@web/components/PreviewImg';

/** Options for the {@link ReferenceMention} node. */
export interface ReferenceMentionOptions {
  /**
   * The `@` suggestion config, installed as a ProseMirror plugin so typing `@`
   * opens the picker. Supplied via `.configure({ suggestion })`; `editor` is
   * injected by the node itself (see addProseMirrorPlugins).
   */
  suggestion: Omit<SuggestionOptions<ReferenceRailItem>, 'editor'>;
  /**
   * Reads the CURRENT reference pool — the chip's hover preview resolves a
   * text reference's live content through it (spec §9.1) instead of freezing
   * the content into an attr that would go stale on later edits.
   */
  getPool?: () => ReferenceRailItem[];
}

/** Attr key on a reference-mention node carrying the snapshot thumbnail URL. */
export const MENTION_THUMBNAIL_ATTR = 'thumbnail';
/** Attr key on a reference-mention node carrying the source node's display name. */
export const MENTION_LABEL_ATTR = 'label';
/** Attr key on a reference-mention node carrying the source node modality (icon fallback). */
export const MENTION_KIND_ATTR = 'kind';

/**
 * A stored reference chip read as the name its pill shows.
 * @param element - An element inside a prompt fragment.
 * @param fallback - The name for a chip that carries none.
 * @returns `@` and the name, or undefined when the element is not a chip.
 */
export function chipDisplayText(element: Y.XmlElement, fallback: string): string | undefined {
  if (element.nodeName !== REFERENCE_MENTION_NODE) return undefined;
  const label = element.getAttribute(MENTION_LABEL_ATTR);
  return `@${typeof label === 'string' && label !== '' ? label : fallback}`;
}

/**
 * What a chip opens full screen (inner#1844): its source itself, where the
 * chip and its preview carry only a thumbnail.
 * @param row - The source's live pool row, if it is still in the pool.
 * @returns The image or video to show, or null when there is none.
 */
export function referenceFullscreen(row: ReferenceRailItem | undefined): MediaFullscreenSource | null {
  if (!row?.mediaUrl) return null;
  if (row.sourceNodeType === 'video') return { kind: 'video', src: row.mediaUrl, poster: row.thumbnail };
  if (row.sourceNodeType === 'image') return { kind: 'image', src: row.mediaUrl };
  return null;
}

/**
 * What the model is told of a reference beside its picture, called by its name: what a pose image means (inner#1827).
 * @param row - The reference's pool row.
 * @returns The words, or undefined for any other reference.
 */
export function referenceNote(row: ReferenceRailItem | undefined): string | undefined {
  return row?.pose && poseWords(row.pose, isolate(row.sourceNodeName || t('canvas.generatePanel.reference'), getLocale()));
}

/**
 * A prompt opening with what each pose image it mentions means (inner#1827), a paragraph each, in the order they are
 * first mentioned. One the model has no way to name is left out.
 * @param prompt - The prompt.
 * @param mentioned - The sources it mentions, in order.
 * @param pool - The node's reference rows.
 * @param tokens - Each media chip's words, by source id.
 * @returns The prompt the model gets.
 */
export function withPoseWords(
  prompt: string,
  mentioned: Iterable<string>,
  pool: ReadonlyArray<ReferenceRailItem>,
  tokens: MentionTokens,
): string {
  const notes = [...new Set(mentioned)].flatMap((id) => {
    const pose = pool.find((row) => row.sourceNodeId === id)?.pose;
    return pose !== undefined && Object.hasOwn(tokens, id) ? [poseWords(pose, tokens[id]!)] : [];
  });
  return [...notes, prompt].join('\n\n');
}

/**
 * Builds the ProseMirror content for a reference-mention atom from a pool row,
 * so the `@` suggestion and the click-to-insert path (reference rail) stay in
 * sync on the exact same attrs. No trailing space is added (user 2026-07-10:
 * no auto space) — the gap between adjacent chips stays reachable via the
 * chip-boundary caret plugin (reference-mention-caret.ts).
 * @param item - The picked reference pool row.
 * @returns The reference-mention node content (attrs = id / thumbnail / label / kind).
 */
export function referenceMentionContent(item: ReferenceRailItem): {
  type: string;
  attrs: Record<string, string | null>;
} {
  return {
    type: REFERENCE_MENTION_NODE,
    attrs: {
      [MENTION_SOURCE_ID_ATTR]: item.sourceNodeId,
      [MENTION_THUMBNAIL_ATTR]: item.thumbnail ?? null,
      [MENTION_LABEL_ATTR]: item.sourceNodeName || null,
      [MENTION_KIND_ATTR]: item.sourceNodeType,
    },
  };
}

/**
 * Serializes the prompt for the BACKEND (spec §9.1, user 2026-07-10): the chip
 * stays a chip in the editor, but the string sent to generation substitutes a
 * TEXT chip with its source text node's current content — "@ a text node" means
 * "insert that node's words here". A picture, clip or track chip is written the
 * way the model reads it (`tokens`, #2156) and adds nothing when the model names
 * no way; its file travels in the pool lists either way. A text chip whose
 * pool row vanished (edge removed mid-flight) or whose node is empty resolves
 * to an empty string. A paragraph an empty optional template input holds back
 * is left out (`heldBackBy`). What a mentioned pose image means goes ahead of it all
 * ({@link withPoseWords}). Pool content is read at CALL time, so invoking this at
 * execute-click picks up the text node's latest words even when the prompt doc
 * itself never changed.
 * @param editor - The prompt editor.
 * @param pool - The current reference pool (source of live text content).
 * @param blockSeparator - What joins two blocks. TipTap's own default is a
 *   blank line, which is what a prompt reads as; a lyrics box asks for lines
 *   and passes a single newline (#1960).
 * @param tokens - Each media chip's words by pool id, as `mentionTokens` builds them.
 * @returns The backend-bound prompt string.
 */
export function serializePromptText(
  editor: Editor,
  pool: ReadonlyArray<ReferenceRailItem>,
  blockSeparator = '\n\n',
  tokens: MentionTokens = NO_MENTION_TOKENS,
): string {
  const { doc } = editor.state;
  const textSerializers = promptSerializers(editor, pool, tokens);
  // Notes are never sent, nor a paragraph an empty optional input holds back (inner#1811).
  const sent: string[] = [];
  const mentioned: string[] = [];
  doc.forEach((block, offset) => {
    const mentions = [...blockMentions(block)];
    if (block.type.name === PROMPT_NOTE_NODE || heldBackBy(mentions, pool).length > 0) return;
    mentioned.push(...mentions.flatMap(({ id }) => (typeof id === 'string' ? [id] : [])));
    sent.push(getTextBetween(doc, { from: offset, to: offset + block.nodeSize }, { blockSeparator, textSerializers }));
  });
  return withPoseWords(sent.join(blockSeparator), mentioned, pool, tokens);
}

/**
 * How each node of a prompt reads in the string the model gets: a chip as
 * {@link chipWordsReader} says, everything else as the schema says.
 * @param editor - The prompt editor.
 * @param pool - The current reference pool.
 * @param tokens - Each media chip's words by pool id.
 * @returns The serializers.
 */
function promptSerializers(
  editor: Editor,
  pool: ReadonlyArray<ReferenceRailItem>,
  tokens: MentionTokens,
): Record<string, TextSerializer> {
  const words = chipWordsReader(pool, tokens);
  return {
    ...getTextSerializersFromSchema(editor.schema),
    [REFERENCE_MENTION_NODE]: ({ node }): string =>
      words(
        node.attrs[MENTION_SOURCE_ID_ATTR] as string | null,
        node.attrs[MENTION_KIND_ATTR] as string | null,
      ),
  };
}

/**
 * Serializes a dialogue for the backend (inner#1825 design 8.5): each line's
 * words, chips read as {@link serializePromptText} reads them, after its
 * speaker's name, as `dialogueText` writes the script.
 * @param editor - The prompt editor on the dialogue side.
 * @param pool - The current reference pool.
 * @param names - The speakers' names, from speaker 1.
 * @param tokens - Each media chip's words by pool id.
 * @returns The script.
 */
export function serializeDialogueText(
  editor: Editor,
  pool: ReadonlyArray<ReferenceRailItem>,
  names: readonly string[],
  tokens: MentionTokens = NO_MENTION_TOKENS,
): string {
  const textSerializers = promptSerializers(editor, pool, tokens);
  const lines: Array<{ speaker: number | null; text: string }> = [];
  editor.state.doc.forEach((block, offset) => {
    // A line an empty optional input holds back is left out, as the box greys it (inner#1811).
    if (block.type.name !== 'paragraph' || heldBackBy(blockMentions(block), pool).length > 0) return;
    const speaker = Number(block.attrs[SPEAKER_ATTR]);
    lines.push({
      speaker: Number.isInteger(speaker) ? speaker : null,
      text: getTextBetween(editor.state.doc, { from: offset + 1, to: offset + block.nodeSize - 1 }, { textSerializers }),
    });
  });
  return dialogueText(lines, names.map((speaker) => ({ speaker })));
}

/**
 * What a chip reads as in the prompt the model gets: a text chip its source's
 * words, any other chip its token. One rule for every reader of a prompt, the
 * mounted editor and the fragment read at submit alike (#2218).
 * @param pool - The node's reference rows, for what a text chip says.
 * @param tokens - Each media chip's words, by source id.
 * @returns Reads one chip, given its source id and kind.
 */
export function chipWordsReader(
  pool: ReadonlyArray<ReferenceRailItem>,
  tokens: MentionTokens,
): (id: string | null, kind: string | null) => string {
  const textById = new Map(
    pool
      .filter((r) => r.sourceNodeType === 'text')
      .map((r) => [r.sourceNodeId, r.textContent ?? '']),
  );
  return (id, kind) => {
    if (id == null) return '';
    if (kind === 'text') return textById.get(id) ?? '';
    return Object.hasOwn(tokens, id) ? tokens[id]! : '';
  };
}

/**
 * Strips reference-mention chips whose source node is NOT in `poolIds` from a
 * pasted slice (E, user 2026-07-12), keeping the surrounding text. A chip means
 * "this node references that source", so pasting one into a node not wired to
 * the source (copy from node A's prompt into node B) is a contradiction — drop
 * the chip, keep the words. Chips whose source IS in the pool (same-node paste)
 * survive untouched, mirroring the cascade-clear invariant (a chip must be in
 * the reference pool).
 * @param slice - The pasted slice.
 * @param poolIds - The target node's current reference-pool source ids.
 * @returns A slice with foreign chips removed.
 */
export function stripForeignReferenceChips(
  slice: Slice,
  poolIds: ReadonlySet<string>,
): Slice {
  /**
   * Recursively rebuilds a fragment, dropping foreign reference-mention chips
   * and recursing into block content.
   * @param fragment - The fragment to filter.
   * @returns The fragment without foreign chips.
   */
  const rebuild = (fragment: Fragment): Fragment => {
    const kept: PMNode[] = [];
    fragment.forEach((child) => {
      if (child.type.name === REFERENCE_MENTION_NODE) {
        const id = child.attrs[MENTION_SOURCE_ID_ATTR] as string | null;
        if (typeof id === 'string' && poolIds.has(id)) kept.push(child);
        return; // foreign chip → dropped (its text neighbours stay)
      }
      kept.push(
        child.content.size > 0 ? child.copy(rebuild(child.content)) : child,
      );
    });
    return Fragment.fromArray(kept);
  };
  return new Slice(rebuild(slice.content), slice.openStart, slice.openEnd);
}

/**
 * Inline chip NodeView for an `@`-picked reference image: a small thumbnail (or
 * a broken-image fallback) labelled by the source node name. Rendered by
 * ReactNodeViewRenderer; `data-reference-mention` marks it for the CSS t2i
 * grey-out. Non-editable content — the atom node is selected/deleted as a unit.
 * @param root0 - NodeView props from TipTap.
 * @param root0.node - The reference-mention ProseMirror node.
 * @param root0.extension - The ReferenceMention extension (carries getPool).
 * @returns The inline thumbnail chip.
 */
function ReferenceMentionChip({
  node,
  extension,
}: NodeViewProps): React.JSX.Element {
  const t = useTranslation();
  const thumbnail = node.attrs[MENTION_THUMBNAIL_ATTR] as string | null;
  const kind = node.attrs[MENTION_KIND_ATTR] as NodeType | null;
  // Localized fallback for a source node with no display name (nameOf → '')
  // instead of a hardcoded English literal (i18n mandate). useTranslation is a
  // global-store hook, so it works inside this ReactNodeView.
  const label =
    (node.attrs[MENTION_LABEL_ATTR] as string | null) ||
    t('canvas.generatePanel.reference');
  // A non-image source (text / audio / …) has no thumbnail — show its modality
  // icon rather than a broken-image placeholder. Old mentions carry no kind, so
  // default to image (the historical @-picker was image-centric).
  const FallbackIcon = getNodeIcon(kind ?? 'image');
  const sourceId = node.attrs[MENTION_SOURCE_ID_ATTR] as string | null;
  const options = extension.options as ReferenceMentionOptions;
  const { projectId } = useCanvasContext();
  const isVisual = kind === 'image' || kind === 'video';
  // A visual chip with no thumbnail shows a static "not yet filled" hint. It is
  // attr-backed (the F sync writes the live thumbnail, so this re-computes on the
  // ensuing re-render), so it needs no live resolver and never blanks on the
  // tooltip's fade-out.
  const staticEmptyHint =
    isVisual && !thumbnail
      ? t('canvas.generatePanel.emptyImageReference')
      : undefined;
  // Only a TEXT chip resolves live at hover-open (design 2026-07-12 invariant,
  // decision C; batch-5 I5): its body is NOT a synced attr (freezing it would
  // duplicate it into the Yjs prompt doc), so the NodeView cannot re-render on a
  // source edit — read the pool live on open instead. Image / video read from
  // the synced `src` / `emptyHint` above; an unhandled modality (audio / 3d /
  // web / legacy) passes neither, so it gets NO tooltip rather than an empty box
  // (batch-5 adversarial finding 2).
  const resolveTextHover = React.useCallback((): {
    text?: string;
    emptyHint?: string;
  } => {
    const row =
      sourceId != null
        ? options.getPool?.().find((r) => r.sourceNodeId === sourceId)
        : undefined;
    const content = row?.textContent;
    return content
      ? { text: content }
      : { emptyHint: t('canvas.generatePanel.emptyTextReference') };
  }, [options, sourceId, t]);
  // Read at hover-open from the live pool, as the text body is.
  const resolveFullscreen = React.useCallback(
    (): MediaFullscreenSource | null =>
      referenceFullscreen(
        sourceId != null ? options.getPool?.().find((r) => r.sourceNodeId === sourceId) : undefined,
      ),
    [options, sourceId],
  );
  const resolveNote = React.useCallback(
    () => referenceNote(options.getPool?.().find((r) => r.sourceNodeId === sourceId)),
    [options, sourceId],
  );
  return (
    <HoverPreview
      // A text chip previews its source text live; every other chip (image /
      // video, whose only display payload is the snapshot thumbnail) previews
      // that thumbnail as a static image. The chip carries no raw media URL, so
      // video / audio chips are NOT playable here — a faithful migration of the
      // old preview onto the unified component (spec §2), not a feature add.
      kind={kind === 'text' ? 'text' : 'image'}
      src={thumbnail ?? undefined}
      alt={label}
      emptyHint={staticEmptyHint}
      resolveOnOpen={kind === 'text' ? resolveTextHover : undefined}
      fullscreen={isVisual ? resolveFullscreen : undefined}
      note={kind === 'image' ? resolveNote : undefined}
      projectId={projectId}
      // The preview is NOT dimmed, in either mode. Its job is to say what this
      // chip IS; whether the mode can use it is said by the chip body's own
      // grey-out and by the rail (user 2026-08-13). Greying it made the one
      // thing meant to be legible the hardest to read, and the rail's preview
      // had already stopped doing it, so the same image previewed two ways in
      // one panel.
      // The chip lives inside the generate panel's NodeToolbar (canvas space),
      // so the open card must follow the viewport as the canvas pans / zooms.
      followCanvas
    >
      <NodeViewWrapper
        as='span'
        data-reference-mention=''
        // The whole atomic chip is its own drag handle: tiptap's stopEvent
        // preventDefault()s a NodeView drag unless the preceding mousedown
        // landed inside a [data-drag-handle] (item ⑥, user 2026-07-14 — a
        // selected chip could not be dragged in any browser).
        data-drag-handle=''
        // data-kind lets the t2i grey-out target IMAGE chips only — a text
        // chip's substitution still takes effect in t2i (round-2 adversarial).
        data-kind={kind ?? 'image'}
        // No horizontal margin: the whitespace invariant (reference-mention-
        // whitespace.ts) keeps a real space on each side, so the chip's spacing
        // comes from that space, not a CSS margin (design 2026-07-13 §6 — avoids
        // margin + space double-gap).
        // h-[18px]: exactly the 18px line pitch so the chip no longer stretches
        // the line box (user 2026-07-14 — a 20px chip made Safari paint the
        // native selection highlight with all the extra space above the text).
        // align value: measured on the real machine to put the chip's
        // centerline exactly on the TEXT centerline (numeric vertical-align;
        // `align-middle` sat it ~1.2px low under Inter 13px metrics).
        className='reference-mention inline-flex h-[18px] max-w-[10rem] select-none items-center gap-1 overflow-hidden rounded-content-xs border border-border bg-chip ps-1 pe-1.5 align-[-1.25px] text-xs text-foreground'
        contentEditable={false}
      >
        {typeof thumbnail === 'string' && thumbnail.length > 0 ? (
          <PreviewImg
            src={thumbnail}
            alt={label}
            className='h-3 w-3 shrink-0 rounded-content-xs object-cover'
            draggable={false}
          />
        ) : (
          <FallbackIcon className='h-3 w-3 shrink-0' aria-hidden='true' />
        )}
        <span dir='auto' className='truncate'>{label}</span>
      </NodeViewWrapper>
    </HoverPreview>
  );
}

/**
 * The reference-mention custom node: an inline, atomic, DRAGGABLE node
 * carrying a stable `sourceNodeId` + snapshot `thumbnail` / `label`. Under the
 * Collaboration (Yjs) extension the node + its attributes sync automatically
 * because they are part of the shared ProseMirror schema. Insertion is driven
 * by the `@` suggestion, which this extension INSTALLS as a ProseMirror plugin
 * (addProseMirrorPlugins) — the `.configure({ suggestion })` config alone does
 * nothing until it is wired into the editor as a plugin.
 */
export const ReferenceMention = Node.create<ReferenceMentionOptions>({
  name: REFERENCE_MENTION_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  // Draggable so a selected chip (or a chip-only selection) can be moved by
  // mouse (item ⑥). With `false`, tiptap's NodeView.stopEvent preventDefault()s
  // EVERY drag event on the chip and swallows it from ProseMirror — the drag
  // never starts in any browser. `true` makes PM keep a standing
  // draggable=true on the outer wrapper and lets the drag through, provided
  // the mousedown hit the [data-drag-handle] (the whole chip, see the
  // NodeViewWrapper). Dropping is a plain PM move transaction, so the
  // whitespace invariant (appendTransaction) heals both ends and yUndo
  // reverts it as one step.
  draggable: true,

  addOptions() {
    return {
      // Overridden by .configure({ suggestion: makeReferenceSuggestion(...) }).
      suggestion: {} as Omit<SuggestionOptions<ReferenceRailItem>, 'editor'>,
    };
  },

  addAttributes() {
    return {
      [MENTION_SOURCE_ID_ATTR]: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-source-id'),
        renderHTML: (attrs) =>
          attrs[MENTION_SOURCE_ID_ATTR]
            ? { 'data-source-id': attrs[MENTION_SOURCE_ID_ATTR] as string }
            : {},
      },
      [MENTION_THUMBNAIL_ATTR]: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-thumbnail'),
        renderHTML: (attrs) =>
          attrs[MENTION_THUMBNAIL_ATTR]
            ? { 'data-thumbnail': attrs[MENTION_THUMBNAIL_ATTR] as string }
            : {},
      },
      [MENTION_LABEL_ATTR]: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-label'),
        renderHTML: (attrs) =>
          attrs[MENTION_LABEL_ATTR]
            ? { 'data-label': attrs[MENTION_LABEL_ATTR] as string }
            : {},
      },
      [MENTION_KIND_ATTR]: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-kind'),
        renderHTML: (attrs) =>
          attrs[MENTION_KIND_ATTR]
            ? { 'data-kind': attrs[MENTION_KIND_ATTR] as string }
            : {},
      },
      // A template's mention of an input the user may leave empty (inner#1811).
      [MENTION_OPTIONAL_ATTR]: {
        default: null,
        parseHTML: (el) => (el.getAttribute('data-optional') === 'true' ? true : null),
        renderHTML: (attrs) => (attrs[MENTION_OPTIONAL_ATTR] === true ? { 'data-optional': 'true' } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-reference-mention]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      mergeAttributes({ 'data-reference-mention': '' }, HTMLAttributes),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ReferenceMentionChip);
  },

  addProseMirrorPlugins() {
    // Install the `@` suggestion plugin (the missing wiring that made typing `@`
    // do nothing). `editor` is injected here; the rest (char / items / command /
    // render) comes from makeReferenceSuggestion via .configure. The caret
    // plugin makes the gap between adjacent chips clickable and visible —
    // browsers cannot paint a native caret with no text node to anchor to.
    const getPool = this.options.getPool;
    return [
      Suggestion<ReferenceRailItem>({
        editor: this.editor,
        ...this.options.suggestion,
      }),
      createReferenceMentionCaret(),
      // Track whether the last doc change was a local user keystroke, so the `@`
      // suggestion drives popup visibility by local intent only — a remote peer
      // edit or a machine-derived local dispatch (cascade-clear) never
      // resurrects a dismissed popup (collaboration residual 1, #1802).
      createLocalUserInputTracker(),
      // Highlight chips caught inside a text range selection (I2, user
      // 2026-07-12): a select-none atom is skipped by the browser's native
      // selection paint, so without this a selected chip reads as un-selected.
      createReferenceMentionRangeHighlight(),
      // Strip chips referencing a source this node isn't wired to when pasting
      // across nodes (E, user 2026-07-12): the words survive, the invalid chip
      // does not — a chip must be in the reference pool (same invariant the
      // cascade-clear effect enforces for edge removals).
      new Plugin({
        props: {
          transformPasted: (slice): Slice =>
            stripForeignReferenceChips(
              slice,
              new Set((getPool?.() ?? []).map((r) => r.sourceNodeId)),
            ),
        },
      }),
    ];
  },
});
