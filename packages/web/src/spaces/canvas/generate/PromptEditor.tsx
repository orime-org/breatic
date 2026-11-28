// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { HocuspocusProvider } from '@hocuspocus/provider';
import { Placeholder } from '@tiptap/extension-placeholder';
import { Text } from '@tiptap/extension-text';
import { Plus } from 'lucide-react';
import { Editor, EditorContent } from '@tiptap/react';
import * as React from 'react';
import * as Y from 'yjs';
import { CANVAS_NODES_KEY, REFERENCE_KINDS, type ReferenceKind } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { useTranslation } from '@web/i18n/use-translation';
import { useCanvasContext, useCanvasSession, useCanvasSessionStore } from '@web/spaces/canvas/canvas-context';
import { endKeptEditor, keptEditor } from '@web/spaces/canvas/kept-editors';
import { useCollabCaretPresence } from '@web/features/collab-editor/use-collab-caret-presence';
import { buildCollabExtensions } from '@web/features/collab-editor/collab-extensions';
import { useCollaboratorNames } from '@web/features/collab-editor/collaborator-names-context';

import {
  extractAtMentionedSourceIds,
  planMentionDeletions,
  planChipDisplayUpdates,
  type MentionOccurrence,
  type ChipDisplaySnapshot,
} from '@web/spaces/canvas/generate/at-reference';
import { PromptDocument, PromptNote } from '@web/features/prompt-note/prompt-note';
import { MENTION_SOURCE_ID_ATTR, REFERENCE_MENTION_NODE } from '@web/features/reference-mention/mention-node';
import {
  deriveReferences, focusToRailItem, type ReferenceRailItem,
} from '@web/spaces/canvas/generate/derive-references';
import { validFocusImages } from '@breatic/shared';
import { readEdges, readNodes } from '@web/data/yjs/canvas-space';
import { useDocSize } from '@web/data/yjs/doc-size';
import { docNameOf } from '@web/data/yjs/manager';
import {
  MENTION_LABEL_ATTR,
  MENTION_THUMBNAIL_ATTR,
  ReferenceMention,
  referenceMentionContent,
  serializeDialogueText,
  serializePromptText,
} from '@web/spaces/canvas/generate/reference-mention';
import {
  addDialogueLine,
  DialogueLines,
  DialogueParagraph,
  dialogueNormalisation,
  SpeakerParagraph,
} from '@web/spaces/canvas/generate/dialogue-line';
import { dispatchMachineEdit } from '@web/features/reference-mention/reference-mention-local-input';
import { HELD_BACK_ATTR, OptionalParagraphs } from '@web/spaces/canvas/generate/optional-paragraph';
import { caretOutsideStyle, roomOutsideStyle, StyleThumbHostRegistry, TemplateStyleParagraphs } from '@web/spaces/canvas/generate/template-style-paragraph';
import { TemplateStyleThumbs, type TemplateStyleActions } from '@web/spaces/canvas/generate/TemplateStyleThumb';
import { HOVER_OPEN_DELAY_MS } from '@web/spaces/canvas/nodes/_shared/hover-preview-timing';
import { useFollowCanvasViewport } from '@web/spaces/canvas/generate/use-follow-canvas-viewport';
import { NO_MENTION_TOKENS, type MentionTokens } from '@web/spaces/canvas/generate/reference-urls';
import { makeReferenceSuggestion } from '@web/spaces/canvas/generate/reference-mention-suggestion';
import { planCascadeDeletion } from '@web/features/reference-mention/reference-mention-whitespace';
import { useFocusReturn } from '@web/lib/use-focus-return';
import { closeMentionList } from '@web/features/reference-mention/mention-suggestion';
import { TextFullscreen } from '@web/spaces/canvas/nodes/_shared/TextFullscreen';

/** Imperative handle exposed to the container to insert a reference at the cursor. */
export interface PromptEditorHandle {
  /**
   * Inserts a reference-mention at the current cursor, or appends it to the end
   * when the editor has no live cursor (user 2026-07-10 item 8).
   * @param item - The reference pool row to insert.
   */
  insertReference: (item: ReferenceRailItem) => void;
  /**
   * Serializes the backend-bound prompt string RIGHT NOW (spec §9.1): text
   * chips substitute their source node's current content, media chips are
   * written as `tokens` says. Called at execute-click so a text node edited
   * since the last prompt keystroke still lands its latest words.
   * @param tokens - Media chips' words from the same snapshot as the lists
   *   the submit sends; the last rendered ones when absent.
   * @returns The backend prompt string, or null when the editor is not ready.
   */
  serializePrompt: (tokens?: MentionTokens) => string | null;
  /**
   * Inserts plain text at the caret the user last left in this editor, or
   * at the end when they never put one here. A popover opening takes focus
   * away, so "has a caret" means "was focused since this editor was built",
   * and the selection ProseMirror keeps through the blur is where it goes.
   * A space is added on a side that would otherwise touch a word.
   * @param text - The text to insert.
   */
  insertText: (text: string) => void;
  /**
   * Puts the caret in this editor: back where the user last left it, or at
   * the end when they never put one here. Any focus counts as a placed caret
   * from then on, so a caret dropped at the start would draw every later
   * insert to the start.
   */
  focus: () => void;
  /**
   * Closes the `@` list this editor has on screen (inner#2115), for full
   * screen, which takes Escape before the editor does.
   * @returns True when a list was open and is now closed.
   */
  closeMentionList: () => boolean;
}

/**
 * The classes greying one kind of `@` chip. Written out whole per kind so the
 * stylesheet builder finds each class in the source.
 */
const DIM_CHIP: Readonly<Record<ReferenceKind, string>> = {
  image: ' [&_.reference-mention[data-kind=image]]:opacity-40 [&_.reference-mention[data-kind=image]]:grayscale',
  video: ' [&_.reference-mention[data-kind=video]]:opacity-40 [&_.reference-mention[data-kind=video]]:grayscale',
  audio: ' [&_.reference-mention[data-kind=audio]]:opacity-40 [&_.reference-mention[data-kind=audio]]:grayscale',
};
/**
 * What a kept editor reads from whichever component is showing it now. The
 * component that built it may have unmounted since (StrictMode mounts it
 * twice), so its handlers and extensions read through this rather than that
 * component's closure.
 */
interface PromptWiring {
  references: ReferenceRailItem[];
  referenceKinds: readonly ReferenceKind[];
  blockSeparator?: string;
  mentionTokens: MentionTokens;
  placeholder: string;
  onTextChange: (text: string) => void;
  onAtMentionsChange: (sourceIds: string[]) => void;
  /** The speakers' names on the dialogue side, from speaker 1. */
  dialogueNames: readonly string[];
  /** Each speaker's voice name beside them, empty for a speaker with none. */
  dialogueVoices: readonly string[];
  /** Where the open `@` popup registers its refresh. */
  suggestionRefresh: { current: (() => void) | null };
}

/** Text bodies are not needed to tell which sources a pool holds. */
const NO_TEXT: ReadonlyMap<string, string> = new Map();

/** Each kept editor's wiring, what it was built on, and whether the caret goes back into it when it is shown. */
const keptOf = new WeakMap<
  Editor,
  {
    wiring: PromptWiring;
    caretProvider: Pick<HocuspocusProvider, 'awareness'> | null;
    mentionEmptyLabel: string;
    /** Whether it was built with dialogue lines. */
    dialogue: boolean;
    /** Whether the user has put a caret in this editor since it was built. */
    caretPlaced: boolean;
    hadFocus: boolean;
    returning: boolean;
    /** Where its style thumbnails' hosts are registered (inner#2196). */
    styleThumbs: StyleThumbHostRegistry;
  }
>();

interface PromptEditorProps {
  /** The node's prompt Y.XmlFragment — the collaborative binding target. */
  fragment: Y.XmlFragment;
  /**
   * What tests reach for this editor by (#1960).
   *
   * A prop because the music modes mount TWO of these — a style brief and a
   * lyrics box — and one id on both makes every `getByTestId` on the panel
   * ambiguous, which fails a strict-mode locator rather than picking one.
   * Defaults to the prompt's own id, so the panels mounting one keep theirs.
   */
  testId?: string;
  /**
   * How tall the box opens before anything is typed (#1960).
   *
   * `full` is 6.5rem, the floor every prompt box has had since user 2026-07-12
   * P6. `half` is exactly half of it, for a box that asks for a line or two
   * rather than a passage — the music modes' style brief beside a lyrics box
   * holding a whole song. Both grow with what is typed and cap at the same
   * ceiling; this is where each starts.
   */
  startingHeight?: 'full' | 'half';
  /**
   * What joins two blocks in the string this box hands to the model (#1960).
   *
   * The editor's schema has no hard break, so Enter is the only line the user
   * can make and it always splits a block. A prompt reads as prose and takes
   * TipTap's own default of a blank line; a lyrics box asks for lines, where
   * a blank line between every pair is not what was typed.
   */
  blockSeparator?: string;
  /**
   * How each picture, clip or track chip is written into the prompt the model
   * reads, by pool id (#2156, design §13.2). Absent, such chips add nothing.
   */
  mentionTokens?: MentionTokens;
  /**
   * Placeholder shown while the box is empty.
   *
   * Read live rather than baked in at creation, so a box whose state changes
   * what it asks for can hand over a different sentence without the editor
   * being rebuilt under it.
   */
  placeholder: string;
  /** Called with the current plain-text prompt (drives the execute gate). */
  onTextChange: (text: string) => void;
  /**
   * Called with the source node ids `@`-picked in the prompt (first-appearance
   * order, de-duped). Fires alongside {@link PromptEditorProps.onTextChange} so
   * the container can snapshot the i2i source subset at execute time — same
   * "report the derived value up, keep TipTap encapsulated" contract as the text.
   */
  onAtMentionsChange: (sourceIds: string[]) => void;
  /** Current reference pool (incoming edges) — the `@` picker's options. */
  references: ReferenceRailItem[];
  /**
   * Which kinds of `@` mention the active model's pool takes in this mode
   * (#2156) — a picture, clip or track chip of any other kind is inert and
   * greyed (design §2.4 C). The kinds rather than the mode itself: this is
   * the only thing the editor ever asked the mode, and every panel that
   * mounts it answers it its own way.
   */
  referenceKinds: readonly ReferenceKind[];
  /** Localized empty-state text for the `@` picker popup. */
  mentionEmptyLabel: string;
  /**
   * The canvas-space doc's provider (its awareness carries collaborator
   * carets — batch-2 item 14). Null until the socket connects; the caret
   * extension mounts only when present (it throws on a null provider).
   */
  caretProvider?: Pick<HocuspocusProvider, 'awareness'> | null;
  /**
   * On the dialogue side of a model whose speakers stand in for its voice
   * (inner#1825 design 8.5): the speakers' names, from speaker 1. The box then
   * holds one line per turn, each with a picker for who says it, and reports
   * and serializes the lines as the `Name: line` script. Absent, it is one
   * prompt. `voices` names each speaker's voice beside it in the picker.
   */
  dialogue?: { readonly names: readonly string[]; readonly voices?: readonly string[] };
  /** What a style paragraph's thumbnail lets the user do (inner#2196); it only shows without them. */
  templateStyleActions?: TemplateStyleActions;
}

/** What the editor itself takes: the props, and whether it is the full-screen one. */
interface PromptEditorBodyProps extends PromptEditorProps {
  /** The full-screen editor (inner#2115): kept apart from the panel's, and drawn at the reading size. */
  fullscreen?: boolean;
}

/** Each prompt's full-screen key, apart from the panel's, which is the fragment itself. */
const fullscreenKeys = new WeakMap<Y.XmlFragment, object>();

/**
 * What a prompt's full-screen editor is kept under.
 * @param fragment - The prompt.
 * @returns The key, the same object for the same prompt.
 */
function fullscreenKeyOf(fragment: Y.XmlFragment): object {
  let key = fullscreenKeys.get(fragment);
  if (key === undefined) {
    key = {};
    fullscreenKeys.set(fragment, key);
  }
  return key;
}

/**
 * The string a prompt editor hands the model: its words, or on the dialogue
 * side its lines as the script.
 * @param editor - The editor.
 * @param wiring - What it reads from the component showing it.
 * @param dialogue - Whether it holds dialogue lines.
 * @param tokens - Each media chip's words; the wiring's when absent.
 * @returns The string.
 */
function serialized(editor: Editor, wiring: PromptWiring, dialogue: boolean, tokens?: MentionTokens): string {
  return dialogue
    ? serializeDialogueText(editor, wiring.references, wiring.dialogueNames, tokens ?? wiring.mentionTokens)
    : serializePromptText(editor, wiring.references, wiring.blockSeparator, tokens ?? wiring.mentionTokens);
}

/**
 * Removes every chip whose source is stale, each with the spaces it owns, as
 * one machine edit.
 * @param editor - The prompt editor.
 * @param isStale - Whether a chip's source has left the pool.
 * @throws {never} Never.
 */
function clearStaleChips(editor: Editor, isStale: (sourceNodeId: string) => boolean): void {
  if (editor.isDestroyed) return;
  const occurrences: MentionOccurrence[] = [];
  editor.state.doc.descendants((n, pos) => {
    if (n.type.name !== REFERENCE_MENTION_NODE) return;
    const id: unknown = n.attrs[MENTION_SOURCE_ID_ATTR];
    if (typeof id === 'string') {
      occurrences.push({ sourceNodeId: id, from: pos, to: pos + n.nodeSize });
    }
  });
  const kept = new Set(occurrences.map((o) => o.sourceNodeId).filter((id) => !isStale(id)));
  const deletions = planMentionDeletions(occurrences, kept);
  if (deletions.length === 0) return;
  // Delete each stale chip WITH its owned spaces (same deletion-unit model as
  // the keyboard path), so a cascade clear leaves NO orphan space — a space
  // shared with a SURVIVING chip is kept (design 2026-07-13 §5; adversarial
  // finding: the old chip-node-only delete left orphan spaces, diverging from
  // the keyboard path). Ranges are descending + merged, so each delete leaves
  // the remaining (lower) positions valid.
  const stalePositions = new Set(deletions.map((d) => d.from));
  const ranges = planCascadeDeletion(editor.state.doc, stalePositions);
  const tr = editor.state.tr;
  for (const { from, to } of ranges) tr.delete(from, to);
  // Edge-driven chip removal is a CONSEQUENCE of a canvas action, not a prompt
  // edit: dispatchMachineEdit keeps it out of the undo stack (Cmd+Z can't
  // resurrect an orphan chip whose reference is gone) AND tags it machine-
  // derived so the local-input tracker never counts it as a keystroke —
  // deleting a chip BEFORE an active `@` shifts its range and fires onUpdate,
  // which must not resurrect a dismissed popup (#1802 round-4; batch-4).
  dispatchMachineEdit(editor.view, tr);
}

/**
 * Keeps every chip a LIVE PROJECTION of its source's pool row, for every
 * modality (design 2026-07-12 invariant; batch-5 I5): the name and thumbnail
 * are frozen into attributes at insert time, so a renamed or regenerated
 * source is re-synced here. Chips whose source is not in `pool` are left
 * alone; {@link clearStaleChips} removes them. A text chip's hover CONTENT is
 * not synced: it is read live at hover-open (HoverPreview's resolveOnOpen),
 * keeping the source node the single truth.
 * @param editor - The prompt editor.
 * @param pool - The live pool rows.
 * @throws {never} Never.
 */
function syncChipDisplay(editor: Editor, pool: readonly ReferenceRailItem[]): void {
  if (editor.isDestroyed) return;
  const chips: ChipDisplaySnapshot[] = [];
  editor.state.doc.descendants((n, pos) => {
    if (n.type.name !== REFERENCE_MENTION_NODE) return;
    const id: unknown = n.attrs[MENTION_SOURCE_ID_ATTR];
    if (typeof id !== 'string') return;
    chips.push({
      pos,
      sourceNodeId: id,
      label: (n.attrs[MENTION_LABEL_ATTR] as string | null) ?? null,
      thumbnail: (n.attrs[MENTION_THUMBNAIL_ATTR] as string | null) ?? null,
    });
  });
  const updates = planChipDisplayUpdates(chips, pool);
  if (updates.length === 0) return;
  const tr = editor.state.tr;
  for (const u of updates) {
    if ('label' in u) {
      tr.setNodeAttribute(u.pos, MENTION_LABEL_ATTR, u.label ?? null);
    }
    if ('thumbnail' in u) {
      tr.setNodeAttribute(u.pos, MENTION_THUMBNAIL_ATTR, u.thumbnail ?? null);
    }
  }
  // Machine-derived cosmetic sync: dispatchMachineEdit keeps it OUT of the
  // collaborative undo stack (else Cmd+Z reverts a name / thumbnail refresh
  // instead of the user's own edit, and — gated on `references`, not the doc —
  // that revert never self-heals) AND tags it so the local-input tracker never
  // counts it as a keystroke (#1802 round-4; batch-4).
  dispatchMachineEdit(editor.view, tr);
}

/**
 * Whether a transaction can change a reference pool: a top-level map entry
 * (node or edge added or removed), a node's name, or a node's focus crops.
 * Prompt and body typing (XML types only) and moves do not.
 * @param transaction - The finished transaction.
 * @returns Whether the pool may have changed.
 * @throws {never} Never.
 */
function touchesPool(transaction: Y.Transaction): boolean {
  for (const [type, keys] of transaction.changed) {
    if (type._item === null || type instanceof Y.Array) return true;
    if (type instanceof Y.Map && keys.has('name')) return true;
  }
  return false;
}

/**
 * The canvas node a prompt fragment is stored under.
 * @param fragment - The prompt fragment.
 * @param nodesMap - The canvas node map.
 * @returns The node id, or null when the fragment is not under a node.
 * @throws {never} Never.
 */
function hostNodeOf(fragment: Y.XmlFragment, nodesMap: Y.Map<unknown>): string | null {
  let item = fragment._item;
  while (item !== null) {
    const parent = item.parent;
    if (parent === nodesMap) return item.parentSub;
    item = parent instanceof Y.AbstractType ? parent._item : null;
  }
  return null;
}

/**
 * Applies a local canvas write's consequences to an editor's chips right
 * after the write, from the pool the document now gives its host node. Only
 * sources the editor's current pool holds are judged: a source the container
 * filters out is left to the effects.
 * @param editor - The prompt editor.
 * @param fragment - The fragment it edits.
 * @param transaction - The finished canvas transaction.
 * @throws {never} Never.
 */
function projectChipsAfterWrite(editor: Editor, fragment: Y.XmlFragment, transaction: Y.Transaction): void {
  if (editor.isDestroyed || !transaction.local || !touchesPool(transaction)) return;
  const shown = keptOf.get(editor)?.wiring.references ?? [];
  const doc = fragment.doc;
  if (shown.length === 0 || doc === null) return;
  const host = hostNodeOf(fragment, doc.getMap(CANVAS_NODES_KEY));
  if (host === null) return;
  const nodes = readNodes(doc);
  const hostView = nodes.find((n) => n.id === host);
  if (hostView === undefined) return;
  const shownIds = new Set(shown.map((r) => r.sourceNodeId));
  const live = [
    ...deriveReferences(host, nodes, readEdges(doc), NO_TEXT),
    ...validFocusImages((hostView.data as { focusImages?: unknown }).focusImages).map(focusToRailItem),
  ].filter((r) => shownIds.has(r.sourceNodeId));
  const liveIds = new Set(live.map((r) => r.sourceNodeId));
  clearStaleChips(editor, (id) => shownIds.has(id) && !liveIds.has(id));
  syncChipDisplay(editor, live);
}

/** Where a held-back paragraph sits in the box, and the inputs it waits for. */
interface HeldBackHint {
  box: React.CSSProperties;
  names: string;
}

/** The area showing the hint, and the hint showing in it. */
interface HeldBackHintArea {
  areaRef: React.RefObject<HTMLDivElement | null>;
  hint: HeldBackHint | null;
  onPointerOver: (event: React.PointerEvent) => void;
  onPointerLeave: () => void;
}

/**
 * The hint over a paragraph an empty optional template input holds back
 * (inner#1811): shown while the pointer is on the paragraph's words, not on a
 * chip in it, which has its own preview. Its anchor sits over the paragraph
 * inside the box, in the box's own coordinates, so it scrolls and zooms with
 * the canvas.
 * @returns The area's ref and handlers, and the hint showing, if any.
 */
function useHeldBackHint(): HeldBackHintArea {
  const areaRef = React.useRef<HTMLDivElement | null>(null);
  const [hint, setHint] = React.useState<HeldBackHint | null>(null);
  const shown = React.useRef<Element | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  useFollowCanvasViewport(hint !== null);
  const cancel = React.useCallback((): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  React.useEffect(() => cancel, [cancel]);
  const onPointerOver = React.useCallback((event: React.PointerEvent): void => {
    const target = event.target instanceof Element ? event.target : null;
    const found = target?.closest(`[${HELD_BACK_ATTR}]`);
    const paragraph = found instanceof HTMLElement && !target?.closest('[data-reference-mention]') ? found : null;
    if (paragraph === shown.current) return;
    shown.current = paragraph;
    cancel();
    setHint(null);
    if (paragraph === null) return;
    // Opens after the same rest as every other tooltip, so a pointer passing over on its way elsewhere shows nothing.
    timer.current = setTimeout(() => {
      timer.current = null;
      const area = areaRef.current;
      if (area === null || !paragraph.isConnected) return;
      const outer = area.getBoundingClientRect();
      const inner = paragraph.getBoundingClientRect();
      // The canvas zoom scales both rects; the box's own pixels are what the anchor is placed in.
      const scale = area.offsetWidth > 0 ? outer.width / area.offsetWidth : 1;
      setHint({
        box: { top: (inner.top - outer.top) / scale, left: (inner.left - outer.left) / scale, width: inner.width / scale, height: inner.height / scale },
        names: paragraph.getAttribute(HELD_BACK_ATTR) ?? '',
      });
    }, HOVER_OPEN_DELAY_MS);
  }, [cancel]);
  const onPointerLeave = React.useCallback((): void => {
    cancel();
    shown.current = null;
    setHint(null);
  }, [cancel]);
  return { areaRef, hint, onPointerOver, onPointerLeave };
}

/**
 * The Generate panel's collaborative prompt editor. Slice 1 is plain text: a
 * minimal TipTap schema (Document / Paragraph / Text) bound to the node's
 * prompt Y.XmlFragment via the Collaboration extension, so every collaborator
 * sees keystrokes live (rich text + @-mentions arrive in slice 2). The editor
 * lives as long as the opening of the panel it was built in, not as long as
 * this component: hiding the Space cleans up its effects, a cleanup cannot
 * tell hiding from unmounting, and the caret and the undo history are on the
 * editor (inner#1235 A13). The
 * fragment is external Yjs data and is never destroyed here.
 * @param root0 - Component props.
 * @param root0.fragment - The prompt Y.XmlFragment to bind to.
 * @param root0.placeholder - Empty-state placeholder text.
 * @param root0.onTextChange - Receives the current plain-text prompt.
 * @param root0.onAtMentionsChange - Receives the `@`-picked source node ids.
 * @param root0.references - The current reference pool (the `@` picker options).
 * @param root0.referenceKinds - The kinds of `@` chip the pool takes; the rest are inert (greyed).
 * @param root0.mentionEmptyLabel - Localized text for "this mode has nothing to offer".
 * @param root0.caretProvider - Canvas-space doc provider whose awareness carries collaborator carets (null until connected).
 * @param root0.testId - What tests reach for this editor by.
 * @param root0.startingHeight - How tall the box opens before anything is typed.
 * @param root0.blockSeparator - What joins two blocks in the serialized string.
 * @param root0.mentionTokens - Each media chip's words in the serialized string, by pool id.
 * @param root0.dialogue - The speakers' names on the dialogue side; absent for one prompt.
 * @param ref - Imperative handle exposing `insertReference` (click-to-insert).
 * @returns The prompt editor.
 */
const PromptEditorBody = React.forwardRef<
  PromptEditorHandle,
  PromptEditorBodyProps
>(function PromptEditorBody(
  {
    fragment,
    placeholder,
    onTextChange,
    onAtMentionsChange,
    references,
    referenceKinds,
    mentionEmptyLabel,
    caretProvider = null,
    testId = 'generate-prompt-editor',
    startingHeight = 'full',
    blockSeparator,
    mentionTokens = NO_MENTION_TOKENS,
    dialogue,
    fullscreen = false,
    templateStyleActions,
  }: PromptEditorBodyProps,
  ref,
): React.JSX.Element {
  // From context, not from a prop: the roster is a project-level fact and every
  // layer between here and the project page used to have to forward it.
  const collaboratorNames = useCollaboratorNames();
  const { spaceId } = useCanvasContext();
  const sessionStore = useCanvasSessionStore();
  // Which opening of the panel this editor belongs to: a panel closed, or
  // replaced by another, ends it; hiding the Space does not (inner#1235 A13).
  const panelSession = useCanvasSession((st) => st.panelSession);
  const resolveName = collaboratorNames?.resolve;
  const t = useTranslation();
  const dialogueOn = dialogue !== undefined;
  const dialogueNames = dialogue?.names;
  const dialogueVoices = dialogue?.voices;
  const editor = React.useMemo((): Editor => {
    /**
     * Builds the editor, with its handlers reading the wiring box.
     * @returns The editor.
     */
    const build = (): Editor => {
      const wiring: PromptWiring = {
        references,
        referenceKinds,
        blockSeparator,
        mentionTokens,
        placeholder,
        onTextChange,
        onAtMentionsChange,
        dialogueNames: dialogueNames ?? [],
        dialogueVoices: dialogueVoices ?? [],
        suggestionRefresh: { current: null },
      };
      // The editor is built during render, and binding it to a fragment that
      // already holds a prompt (a template just applied) dispatches an update
      // before the constructor returns; reporting it then would update the
      // container mid-render. The effects below report once it is mounted.
      let constructing = true;
      const styleThumbs = new StyleThumbHostRegistry();
      /**
       * Reports both derived values: the backend-bound prompt text (execute
       * gate — text chips substitute their source content, so "@ a non-empty
       * text node" alone is a valid prompt) and the `@`-picked source ids (i2i
       * subset). Remote collaborator edits also arrive as updates through
       * y-prosemirror, so the container's mirrors follow both.
       * @param e - The editor.
       */
      const report = (e: Editor): void => {
        if (constructing) return;
        wiring.onTextChange(serialized(e, wiring, dialogueOn));
        wiring.onAtMentionsChange(extractAtMentionedSourceIds(e.getJSON(), wiring.references));
      };
      const built = new Editor({
        extensions: [
          // Notes on operating the panel sit above the words and are never
          // sent (inner#977); the document keeps a line below them to write in.
          PromptDocument,
          // On the dialogue side each paragraph is a line with its speaker
          // (inner#1825 design 8.5); every box keeps the attribute, so a
          // line's speaker survives an edit made reading in one voice.
          ...(dialogueOn
            ? [
              DialogueParagraph.configure({ names: () => wiring.dialogueNames, voices: () => wiring.dialogueVoices }),
              DialogueLines.configure({ names: () => wiring.dialogueNames }),
            ]
            : [SpeakerParagraph]),
          Text,
          PromptNote,
          // The caret between two adjacent chips (no auto space — user
          // 2026-07-10 item 5) is handled by the chip-boundary caret plugin
          // that ReferenceMention installs (reference-mention-caret.ts).
          // Gapcursor was the wrong tool: its valid() rejects textblock
          // parents, so it never fired inside the paragraph (batch-2 item 5).
          // Collaboration provides history (yUndo); do NOT add UndoRedo alongside.
          // The whole collaboration half — history binding, undo selection
          // hand-off, caret refresh, and safely-rendered collaborator carets —
          // comes from one place, shared with the document editor. Carets within
          // it mount only when awareness is available: the extension THROWS in
          // onCreate on a null provider, and before the socket's first connect
          // there is genuinely nothing to publish carets through.
          ...buildCollabExtensions({
            fragment,
            caretProvider,
            resolveCollaboratorName: resolveName,
          }),
          // A function rather than a string: the sentence changes with the mode
          // and the extension is baked in at creation, so it reads the wiring
          // every time the view republishes (see the setEditable effect below).
          // index.css draws the sentence on an empty box and on the empty
          // line under the notes, where the caret lands.
          Placeholder.configure({
            placeholder: () => wiring.placeholder,
          }),
          ReferenceMention.configure({
            suggestion: makeReferenceSuggestion({
              getPool: () => wiring.references,
              emptyLabel: mentionEmptyLabel,
              // Same verdict as the rail's insert button, from the same call:
              // a row the picker offers is a row the rail would insert.
              getUsabilityContext: () => ({
                referenceKinds: wiring.referenceKinds,
                // Always true here: BOTH containers render a line of copy in
                // place of this editor when the model consumes no prompt
                // (#1966), so there is no `@` picker to open in that state.
                takesPrompt: true,
              }),
              refreshRef: wiring.suggestionRefresh,
            }),
            // The chip's text-reference hover resolves live content through the
            // same pool (spec §9.1).
            getPool: () => wiring.references,
          }),
          // A paragraph an empty optional template input holds back is greyed,
          // as it is left out of what is sent (inner#1811).
          OptionalParagraphs.configure({ getPool: () => wiring.references }),
          // A picked template style's paragraph: its record, its thumbnail and its edited mark (inner#2196).
          TemplateStyleParagraphs.configure({ hosts: styleThumbs }),
        ],
        onCreate: ({ editor: e }) => report(e),
        onUpdate: ({ editor: e }) => report(e),
        onFocus: ({ editor: e }) => {
          const placed = keptOf.get(e);
          if (placed !== undefined) placed.caretPlaced = true;
        },
      });
      constructing = false;
      keptOf.set(built, {
        wiring,
        caretProvider,
        mentionEmptyLabel,
        dialogue: dialogueOn,
        caretPlaced: false,
        hadFocus: false,
        returning: false,
        styleThumbs,
      });
      // Ends with the opening of the panel it was built in.
      const session = sessionStore.getState().panelSession;
      const stop = sessionStore.subscribe((st) => {
        if (st.panelSession === session) return;
        stop();
        if (!built.isDestroyed) endKeptEditor(spaceId, fullscreen ? fullscreenKeyOf(fragment) : fragment);
      });
      return built;
    };
    // A kept editor is reused while it is bound to the same caret connection
    // with the same captured string. The empty-list label is baked into the
    // extensions and changes only on a locale switch; the caret connection
    // arrives once, on the socket's first connect.
    return keptEditor(spaceId, fullscreen ? fullscreenKeyOf(fragment) : fragment, build, (kept) => {
      const bound = keptOf.get(kept);
      return (
        bound?.caretProvider === caretProvider &&
        bound.mentionEmptyLabel === mentionEmptyLabel &&
        bound.dialogue === dialogueOn
      );
    });
    // Everything else reaches a kept editor through its wiring below, not by
    // rebuilding it. The panel's session is listed so that a panel ending
    // under a mounted editor builds this one a new editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spaceId, fragment, caretProvider, mentionEmptyLabel, resolveName, panelSession, dialogueOn, fullscreen]);

  const kept = keptOf.get(editor);
  if (kept !== undefined) {
    Object.assign(kept.wiring, {
      references,
      referenceKinds,
      blockSeparator,
      mentionTokens,
      placeholder,
      onTextChange,
      onAtMentionsChange,
      dialogueNames: dialogueNames ?? [],
      dialogueVoices: dialogueVoices ?? [],
    });
  }
  // Back on screen after a switch of Space, the caret goes back in if it was
  // here when the Space was hidden. Kept with the editor, so a return still
  // waiting when Strict Mode undoes a mount is carried to the next mount.
  useFocusReturn(
    kept,
    () => !editor.isDestroyed && editor.view.hasFocus(),
    () => {
      if (!editor.isDestroyed) editor.view.focus();
    },
  );
  // A kept editor shown again reported its values when it was built, to
  // whichever container showed it then; this one has to hear them too.
  // The pool also says which paragraphs are sent (inner#1811): a picture put
  // into an optional input's node, or taken out, changes them with no edit to
  // the prompt, so they are redrawn and the sources reported again.
  React.useEffect(() => {
    if (editor.isDestroyed) return;
    onAtMentionsChange(extractAtMentionedSourceIds(editor.getJSON(), references));
    // This effect can run inside the view's own update: a chip's React view
    // flushes pending effects while the view draws it, and a transaction
    // dispatched then is drawn by a nested update the outer one overwrites.
    // The greyed paragraphs are redrawn once that update has returned.
    queueMicrotask(() => {
      if (!editor.isDestroyed) dispatchMachineEdit(editor.view, editor.state.tr);
    });
  }, [editor, onAtMentionsChange, references]);
  // Publish this window's focus and dim collaborators who have left theirs.
  // Shared with the document editor — both halves have to travel together,
  // or one side publishes into a void and the other renders a flag nobody
  // sets.
  useCollabCaretPresence(editor, caretProvider);
  // Click-to-insert (reference rail → prompt, user 2026-07-10 item 8): expose a
  // narrow imperative handle rather than the raw editor, keeping TipTap
  // encapsulated (same boundary as the onTextChange / onAtMentionsChange
  // "report derived values up" contract).
  React.useImperativeHandle(
    ref,
    () => ({
      insertReference: (item: ReferenceRailItem): void => {
        if (editor.isDestroyed) return;
        const content = referenceMentionContent(item);
        // Focused → insert at the caret; unfocused (no live cursor) → where
        // `roomOutsideStyle` puts it. The rail button preventDefaults mousedown so it never blurs.
        if (editor.isFocused) {
          editor.chain().insertContent(content).run();
        } else {
          editor
            .chain()
            .focus()
            .command(({ tr }) => {
              roomOutsideStyle(tr);
              return true;
            })
            .insertContent(content)
            .run();
        }
      },
      insertText: (text: string): void => {
        if (editor.isDestroyed) return;
        const caretPlaced = keptOf.get(editor)?.caretPlaced === true;
        editor
          .chain()
          .focus()
          .command(({ tr, commands }) => {
            if (!caretPlaced) roomOutsideStyle(tr);
            const { from, to } = tr.selection;
            /**
             * Whether the text between two positions is a non-space character.
             * @param a - Start position.
             * @param b - End position.
             * @returns True when the insert would touch a word there.
             */
            const touches = (a: number, b: number): boolean => /\S/.test(tr.doc.textBetween(a, b));
            const before = from > 1 && touches(from - 1, from) ? ' ' : '';
            const after = to < tr.doc.content.size - 1 && touches(to, to + 1) ? ' ' : '';
            return commands.insertContentAt({ from, to }, { type: 'text', text: `${before}${text}${after}` });
          })
          .run();
      },
      focus: (): void => {
        if (editor.isDestroyed) return;
        if (keptOf.get(editor)?.caretPlaced === true) editor.commands.focus(null);
        else {
          editor
            .chain()
            .focus()
            .command(({ tr }) => {
              caretOutsideStyle(tr);
              return true;
            })
            .run();
        }
      },
      serializePrompt: (tokens?: MentionTokens): string | null => {
        const wiring = keptOf.get(editor)?.wiring;
        return editor.isDestroyed || wiring === undefined ? null : serialized(editor, wiring, dialogueOn, tokens);
      },
      closeMentionList: (): boolean => !editor.isDestroyed && closeMentionList(editor),
    }),
    [editor, dialogueOn],
  );
  // Re-report the substituted prompt text when the POOL changes (round-2
  // adversarial): a text chip resolves its source node's content at
  // serialization time, and that content can change with NO prompt-document
  // edit (the user types into the text node on the canvas) — onUpdate never
  // fires, so the container's execute-gate mirror would stay stuck on the
  // stale substitution (an empty node @-ed keeps the button dead after the
  // node gains words; an emptied node leaves the button lit but dead). A media
  // chip's words move the same way: mentioning a second picture or switching
  // model renumbers them with no edit to this chip.
  const namesKey = dialogueNames?.join('\n');
  React.useEffect(() => {
    const wiring = keptOf.get(editor)?.wiring;
    if (editor.isDestroyed || wiring === undefined) return;
    onTextChange(serialized(editor, wiring, dialogueOn));
  }, [editor, references, blockSeparator, mentionTokens, onTextChange, dialogueOn, namesKey]);
  // The lines read the speakers' names too: a renamed speaker is put right on
  // every line (a typed prefix may name one now) and shown at once, through a
  // machine edit even when no line changes, which the lines re-read on; a
  // changed voice is shown the same way.
  const voicesKey = dialogueVoices?.join('\n');
  React.useEffect(() => {
    const wiring = keptOf.get(editor)?.wiring;
    if (!dialogueOn || editor.isDestroyed || wiring === undefined) return;
    dispatchMachineEdit(editor.view, dialogueNormalisation(editor.state, wiring.dialogueNames) ?? editor.state.tr);
  }, [editor, dialogueOn, namesKey, voicesKey]);

  // Refresh an OPEN `@` popup's list when the mode or pool changes (collaboration
  // residual 2): a REMOTE peer toggling this node's mode or editing its
  // references updates `referenceKinds` / `references` here but fires NO
  // prompt-doc transaction, so @tiptap/suggestion never re-runs items() and a VISIBLE popup
  // keeps its pre-change list. The popup registers a refresh() (a no-op while
  // hidden) that recomputes its content from the live pool + mode. A LOCAL mode
  // change hides the popup first (clicking the picker), so this only bites the
  // remote case.
  React.useEffect(() => {
    keptOf.get(editor)?.wiring.suggestionRefresh.current?.();
  }, [editor, referenceKinds, references]);

  // A chip only picks from the pool (design §2.1) and shows its source's live
  // name and thumbnail; these two effects keep it so for whatever reaches the
  // pool, remote writes included.
  // While the Space is full, over its ceiling or resyncing, the size gate
  // drops what these machine edits cannot write, so a peer's rename shows the
  // old name until the size state changes; they run again then (inner#1790
  // design 5.3).
  const { phase: sizePhase, overCeiling } = useDocSize(docNameOf(fragment.doc) ?? '');
  React.useEffect(() => {
    const poolIds = new Set(references.map((r) => r.sourceNodeId));
    clearStaleChips(editor, (id) => !poolIds.has(id));
  }, [editor, references, sizePhase, overCeiling]);
  React.useEffect(() => {
    syncChipDisplay(editor, references);
  }, [editor, references, sizePhase, overCeiling]);
  // A local canvas write that changes the pool (rename, cut edge, delete
  // source, remove crop, undo of a connect) gets its chip follow-up in the same
  // task, so both leave as one Update message: collab judges the size cap per
  // message (inner#1790 design 5.6), and the effects above run only after the
  // container re-renders, past the provider's send window.
  React.useEffect(() => {
    const doc = fragment.doc;
    if (doc === null) return undefined;
    /**
     * Projects the chips after one transaction of the canvas document.
     * @param transaction - The finished transaction.
     */
    const onTransaction = (transaction: Y.Transaction): void => {
      projectChipsAfterWrite(editor, fragment, transaction);
    };
    doc.on('afterTransaction', onTransaction);
    return (): void => doc.off('afterTransaction', onTransaction);
  }, [editor, fragment]);
  // Kept in step here rather than passed at creation: the editor's options are
  // read once when it is built, and rebuilding it for this would take the
  // collaborative binding and the caret down with it.
  //
  // `emitUpdate` off: it defaults to true, and the handler it would fire
  // re-serializes the prompt and re-walks the document for `@` mentions — work
  // `onCreate` has already done, on every mount of every panel's editor.
  //
  // `placeholder` is the dependency because this call is what republishes it:
  // `setEditable` goes through `setOptions`, which ends in `view.updateState`,
  // and that is when the extension re-reads the function behind the
  // placeholder. Without it the box would keep the sentence it was created
  // with until the next keystroke.
  React.useEffect(() => {
    if (!editor.isDestroyed) editor.setEditable(true, false);
  }, [editor, placeholder]);
  // A chip of a kind the pool does not take is greyed (design §2.4 C): a mode
  // or model switch visually pre-announces it will not take effect, since the
  // payload sends only the kinds the pool takes. TEXT chips stay
  // full-strength — their substitution feeds the prompt string, and this
  // signal is about references (round-2 adversarial: dimming them lied about
  // their effect).
  // A mode whose model declares no prompt sends an empty one (#1950), but it
  // mounts no editor either, so no chip is on screen to dim.
  const heldBack = useHeldBackHint();
  const dimReferences = REFERENCE_KINDS.filter((kind) => !referenceKinds.includes(kind))
    .map((kind) => DIM_CHIP[kind])
    .join('');
  const body = (
    <>
      <div ref={heldBack.areaRef} className='relative' onPointerOver={heldBack.onPointerOver} onPointerLeave={heldBack.onPointerLeave}>
        <EditorContent editor={editor} />
        {kept !== undefined && <TemplateStyleThumbs hosts={kept.styleThumbs} actions={templateStyleActions} />}
        {heldBack.hint !== null && (
          <Tooltip open>
            <TooltipTrigger asChild>
              <span aria-hidden='true' className='pointer-events-none absolute' style={heldBack.hint.box} />
            </TooltipTrigger>
            <TooltipContent side='top' avoidCollisions={false}>
              {t('canvas.generatePanel.optionalParagraphHint', { name: heldBack.hint.names })}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      {dialogueOn && (
        <Button
          type='button'
          variant={null}
          size={null}
          data-testid='dialogue-add-line'
          onClick={() => addDialogueLine(editor, keptOf.get(editor)?.wiring.dialogueNames.length ?? 0)}
          className='mt-1 inline-flex h-6 w-fit items-center gap-1 rounded-chrome px-1.5 text-xs text-muted-foreground hover-enabled:bg-accent hover-enabled:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
        >
          <Plus className='size-3' aria-hidden='true' />
          {t('canvas.generatePanel.dialogueAddLine')}
        </Button>
      )}
    </>
  );
  if (fullscreen) {
    // Full screen (inner#2115): the reading size, no height of its own and no
    // scroller of its own, the layer's being the only one; the panel box's
    // chip dimming, cursors (`.prompt-editor` in index.css) and outline rule
    // stay.
    return (
      <div
        data-testid={testId}
        className={'prompt-editor text-base text-foreground [&_.ProseMirror]:min-h-[60vh] [&_.ProseMirror]:outline-none' + dimReferences}
      >
        {body}
      </div>
    );
  }
  return (
    // ScrollArea (#1773): the prompt scrolls behind a custom OVERLAY scrollbar
    // (appears only while scrolling, no layout space, hover changes color
    // only) — native scrollbars can't deliver that combination. The Radix
    // VIEWPORT is the actual scroller, so the line caps (min 4 lines /
    // max-h-40) and the content padding live on it (padding must scroll with
    // the content); the chrome (border, bg, focus ring) stays on the root.
    // The testid stays on the root because that is where tests reach for the
    // whole control. The caret label flip no longer measures against it — it
    // finds the Radix viewport itself (caret-render.ts), which is the element
    // that actually clips and works for every editor, not just this one.
    <ScrollArea
      data-testid={testId}
      className={
        // `prompt-editor` is what index.css reaches for: the test id is a prop
        // now (#1960), and a rule keyed on one instance's id leaves every other
        // instance without it.
        'prompt-editor nowheel rounded-overlay border border-border bg-background text-sm text-foreground transition-colors focus-within:border-active-border'
      }
      viewportClassName={
        // `full` opens at 6.5rem (user 2026-07-12 P6): the panel opened at ~2
        // lines, which felt cramped for a prompt. `half` opens at half of that,
        // for a box asking for a line or two beside one holding a whole song
        // (#1960). Both cap at max-h-40 and scroll past their floor.
        // ProseMirror's own min-h carries the floor so the empty editor renders
        // at its height, not just the placeholder line.
        // Original symmetric padding (D, user 2026-07-12): the P3 top padding
        // (pt-5) that gave a first-line collaborator caret's above-label room is
        // reverted — the label now FLIPS below the caret on the first line
        // (caret-render.ts + .collaboration-carets__label--below), so no extra
        // top gap is needed and the prompt keeps its original edges.
        // The placeholder itself is drawn by a rule in index.css, shared with
        // every other editor that installs the extension.
        // Half states its floor once, on ProseMirror alone: the viewport's own
        // min-height measures the border box, so an outer floor below
        // `content + py-2` never binds. 2.25 + the 1rem of py-2 = 3.25rem,
        // exactly half of full's 6.5rem.
        (startingHeight === 'half'
          ? '[&_.ProseMirror]:min-h-[2.25rem] '
          : 'min-h-[6.5rem] [&_.ProseMirror]:min-h-[5.25rem] ') +
        'max-h-40 px-2.5 py-2 [&_.ProseMirror]:outline-none' +
        dimReferences
      }
    >
      {body}
    </ScrollArea>
  );
});

/**
 * Ends a prompt's full-screen editor once full screen stops showing that
 * prompt: the user closed it, the panel closed it because the box left, or the
 * box moved to another prompt (inner#2115). It runs in the panel, which holds
 * full screen and outlives the box: the box unmounts in the same render that
 * closes it. A hidden Space keeps the panel's value, so revealing ends nothing.
 * @param spaceId - The Space the editor is kept in.
 * @param fragment - The prompt open full screen, null when none is.
 */
export function useEndFullscreenEditor(spaceId: string, fragment: Y.XmlFragment | null): void {
  const shown = React.useRef<Y.XmlFragment | null>(null);
  React.useLayoutEffect(() => {
    if (shown.current !== null && shown.current !== fragment) endKeptEditor(spaceId, fullscreenKeyOf(shown.current));
    shown.current = fragment;
  }, [spaceId, fragment]);
}

/** A prompt box's full screen, as its panel holds it (inner#2115). */
export interface PromptFullscreenLayer {
  /** Whether this box is open full screen. */
  open: boolean;
  /** The title: the node's name, and the box's when the panel has several. */
  title: string;
  /** Closes it. */
  onClose: () => void;
}

/** Props for {@link PromptEditor}. */
interface PromptEditorOuterProps extends PromptEditorProps {
  /** This box's full screen; none for a box that never opens it. */
  fullscreenLayer?: PromptFullscreenLayer;
}

/**
 * A prompt box, which the panel can open full screen (inner#2115). Full screen
 * has an editor of its own on the same prompt: the panel's ends as it opens,
 * so one editor at a time holds this person's caret, and the box shows that
 * it is open full screen. The handle reaches whichever editor is on screen, so
 * the reference rail inserts into full screen too. The panel closes it when
 * it stops showing the box (a shot removed, a model that takes no prompt).
 */
export const PromptEditor = React.forwardRef<PromptEditorHandle, PromptEditorOuterProps>(function PromptEditor(
  { fullscreenLayer, ...props },
  ref,
): React.JSX.Element {
  const t = useTranslation();
  const { spaceId } = useCanvasContext();
  const { fragment } = props;
  const open = fullscreenLayer?.open === true;
  const inner = React.useRef<PromptEditorHandle>(null);
  const onClose = React.useRef(fullscreenLayer?.onClose);
  onClose.current = fullscreenLayer?.onClose;
  React.useImperativeHandle(
    ref,
    () => ({
      insertReference: (item) => inner.current?.insertReference(item),
      serializePrompt: (tokens) => inner.current?.serializePrompt(tokens) ?? null,
      insertText: (text) => inner.current?.insertText(text),
      focus: () => inner.current?.focus(),
      closeMentionList: () => inner.current?.closeMentionList() ?? false,
    }),
    [],
  );
  // The panel's editor is kept past an unmount, so opening ends it here.
  React.useLayoutEffect(() => {
    if (open) endKeptEditor(spaceId, fragment);
  }, [open, spaceId, fragment]);
  const close = React.useCallback((): void => onClose.current?.(), []);

  if (!open || fullscreenLayer === undefined) return <PromptEditorBody ref={inner} {...props} />;
  return (
    <>
      <div
        data-testid='prompt-fullscreen-placeholder'
        // The box's own floor, so the panel keeps its height while full screen is open.
        className={`flex ${props.startingHeight === 'half' ? 'min-h-[3.25rem]' : 'min-h-[6.5rem]'} items-center justify-center rounded-overlay border border-border bg-background px-2.5 py-2 text-xs text-muted-foreground`}
      >
        {t('canvas.textFullscreen.inProgress')}
      </div>
      <TextFullscreen
        title={fullscreenLayer.title}
        forwardHistoryShortcuts
        onClose={close}
        onEscapeWithin={() => inner.current?.closeMentionList() ?? false}
        onOpenFocus={() => inner.current?.focus()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          queueMicrotask(() => inner.current?.focus());
        }}
        testId='prompt-fullscreen'
      >
        <PromptEditorBody ref={inner} {...props} fullscreen />
      </TextFullscreen>
    </>
  );
});
