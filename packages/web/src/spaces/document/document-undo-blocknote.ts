// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The document body's undo manager, and the plugin that uses it.
 *
 * Tracking origins decides WHICH edits land on this client's stack. It says
 * nothing about what is destroyed when one of them is rolled back — and two
 * people writing into the same block share a container, so undoing our own
 * insert of that container takes their text with it, synced to everyone and
 * absent from their undo stack.
 *
 * yjs guards that with a delete filter, and two things about it are ours:
 *
 * - **The set of protected names.** y-prosemirror defaults to one, `paragraph`
 *   (`undo-plugin.js:43`), because that default was written for documents made
 *   of paragraphs. Ours holds nine block types inside two container types.
 * - **The filter is wrapped**, because saving the container is not enough:
 *   upstream's never sees the container's ATTRIBUTES, so a heading came back
 *   without its level and rendered as an h1. Three of the four props a block
 *   carries here are new to this migration — `quoted`, `numbered`, `number` —
 *   and all three are attributes.
 *
 * The extension takes the key BlockNote's own undo extension uses. Extensions
 * are de-duplicated by key and the first registration wins
 * (`ExtensionManager/index.ts`), and a caller's extensions are
 * registered ahead of `CollaborationExtension`, so registering this one
 * replaces the built-in. Keeping the key is also what leaves `editor.undo()`
 * working: it looks the extension up by that exact string
 * (`StateManager.ts`).
 */

import { createExtension, type ExtensionFactoryInstance } from '@blocknote/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { defaultDeleteFilter, redoCommand, undoCommand, ySyncPluginKey, yUndoPlugin } from 'y-prosemirror';
import * as Y from 'yjs';

import { documentBodyFragment } from '@breatic/shared';
import { itemNow, itemsIn, KeepingUndoManager, liesIn, type Staying, type UndoStep } from '@web/data/yjs/keeping-undo-manager';
import { docNameOf } from '@web/data/yjs/manager';
import { withDestroyListenerCleanup } from '@web/data/yjs/undo-manager-cleanup';
import { SPACE_DELETE_META } from '@web/features/collab-editor/space-delete-executor';
import { gatedHistoryCommand } from '@web/features/collab-editor/space-size-gate';
import { blocksOf, boxHolding, boxIdOf, boxOf, holdsBoxes, idItemOf, changedBox, leaveBox, type LeftBox } from '@web/spaces/document/block-state';
import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { isOwnUndoStep } from '@web/spaces/document/document-undo-step';
import { isCommentMarkWrite } from '@web/spaces/document/document-comment-undo-filter';
import { changedWords, dispatched, followedBy, goneOn, movedWords, rewrittenBy, takenBack, wordsPut, type Dispatch, type MovedWords, type Rewritten } from '@web/spaces/document/moved-words';
import { documentUndoSelectionPlugin } from '@web/spaces/document/document-undo-selection';
import { fromYjs } from '@web/spaces/document/document-yjs-origin';

/** Computed once; the schema is fixed for the lifetime of the bundle. */
let protectedNodesCache: Set<string> | null = null;

/**
 * Every block-level node the document can hold.
 *
 * Derived from the schema rather than listed, so a slice that registers a new
 * block type is protected the day it lands and there is no second list to
 * drift out of step with the first.
 * @returns Block node names, excluding the document root itself.
 */
function protectedNodes(): Set<string> {
  if (protectedNodesCache) {
    return protectedNodesCache;
  }
  const probe = new Y.Doc();
  try {
    const { pmSchema } = buildDocumentEditor({
      fragment: probe.getXmlFragment('probe'),
    });
    protectedNodesCache = new Set(
      Object.values(pmSchema.nodes)
        .filter((node) => node.isBlock && node.name !== 'doc')
        .map((node) => node.name),
    );
    return protectedNodesCache;
  } finally {
    probe.destroy();
  }
}

/**
 * What undo is allowed to delete.
 *
 * Upstream's filter refuses a container that still holds content, which is what
 * keeps a co-editor's text out of our undo. It does not extend that to the
 * container's attributes: an attribute is a map entry, so it fails the test for
 * a `ContentType` and stays deletable.
 *
 * So an attribute that came in with its container is kept exactly when its
 * container is — the same question is put to upstream about the parent rather
 * than restated here, which leaves one rule in one place. An attribute the
 * step gave a container that was there before goes, as an attribute changed
 * on it comes back: a newly set table column width is taken back
 * (inner#1314). A container with no `_item` is a root type, which undo never
 * deletes.
 * @param item - The yjs item undo proposes to delete.
 * @param made - What the step being taken back made, as it is now.
 * @returns True to allow the deletion, false to keep the item.
 */
function isDeletableByUndo(item: Y.Item, made: ReadonlySet<Y.Item>): boolean {
  const nodes = protectedNodes();
  if (!defaultDeleteFilter(item, nodes)) {
    return false;
  }
  if (item.parentSub === null) {
    return true;
  }
  const container = (item.parent as { _item?: Y.Item | null } | null)?._item;
  return container == null || defaultDeleteFilter(container, nodes) || !made.has(container);
}

/** What of the body a step changed, as the step left it. */
interface LeftBody {
  /** The blocks and tables it made, and those it gave another content. */
  boxes: LeftBox[];
  /** The words it moved between blocks. */
  words: MovedWords[];
  /** The letters it wrote anew. */
  rewritten: Rewritten[];
  /** Where it took what it put down, where it is a drag; null where it is none. */
  dragged: Dragged | null;
}

/** Where a drag took what it put down. */
interface Dragged {
  /** Each place it lay in: the innermost thing around it that was still there. */
  from: Y.ID[];
  /** What taking it away wrote there, such as the empty paragraph of a cell: no part of what the drag put down. */
  wrote: UndoStep['insertions'];
}

/** What a step left of which nothing is known. */
const NOTHING_LEFT: LeftBody = { boxes: [], words: [], rewritten: [], dragged: null };

/**
 * The item an item lies in.
 * @param item - The item.
 * @returns The item, or null at the root.
 */
function parentOf(item: Y.Item): Y.Item | null {
  return (item.parent as Y.AbstractType<unknown>)._item;
}

/**
 * The name of the node an item is.
 * @param item - The item.
 * @returns The name, or undefined when it is no node.
 */
function nodeNameOf(item: Y.Item): string | undefined {
  return ((item.content as Partial<Y.ContentType>).type as Y.XmlElement | undefined)?.nodeName;
}

/**
 * Where a step took something from: the innermost thing around it that is
 * still there.
 * @param doc - The document, as the step left it.
 * @param step - The step.
 * @returns Each place.
 */
function takenFrom(doc: Y.Doc, step: UndoStep): Y.ID[] {
  const found = new Set<Y.Item>();
  for (const item of itemsIn(doc, step.deletions)) {
    let around = parentOf(item);
    while (around !== null && around.deleted) around = parentOf(around);
    if (around !== null) found.add(around);
  }
  return [...found].map(({ id }) => id);
}

/** The dispatch now reaching Yjs. */
interface Writing {
  /** Whether it is one the user made: false while a `addToHistory: false` dispatch is being written through. */
  userDriven: boolean;
  /** What it does; null when it is none of the editor's own. */
  dispatch: Dispatch | null;
  /** What Yjs makes of it. */
  tr: Y.Transaction | null;
}

/** What is written to each document, for every history of it: another one may be kept beside the Space's. */
const writings = new WeakMap<Y.Doc, Writing>();

/**
 * The undo manager of a document's body.
 *
 * What a step made stays whole once somebody else has changed it: taking it
 * back would take their change along. So every step keeps how it left the
 * blocks and tables it made, and the content it gave blocks that were there
 * (giving a block another type replaces its content).
 *
 * Moving a block deletes it and makes it anew with the same id. So where one
 * stays, wherever that is, the older one does not come back beside it; nor
 * does the content a block had before the one that stays: a block holds one,
 * and y-prosemirror deletes one that holds two, for everyone.
 */
class BodyUndoManager extends KeepingUndoManager {
  /**
   * Builds the manager.
   * @param args - What yjs takes.
   */
  constructor(...args: ConstructorParameters<typeof Y.UndoManager>) {
    super(...args);
    const writing = writings.get(this.doc);
    /**
     * The letters a step wrote anew.
     * @param step - The step, or one that goes on.
     * @returns Them.
     */
    const rewrittenIn = (step: UndoStep): Rewritten[] => {
      const { rewritten } = (step.meta.get(BodyUndoManager) ?? NOTHING_LEFT) as LeftBody;
      if (this.currStackItem !== null) return takenBack(this.doc, ((this.currStackItem.meta.get(BodyUndoManager) ?? NOTHING_LEFT) as LeftBody).rewritten, step);
      return writing?.dispatch && writing.tr ? goneOn(rewritten, rewrittenBy(this.doc, writing.dispatch, writing.tr)) : rewritten;
    };
    /**
     * Keeps how a step left what it made.
     * @param event - What yjs says of the step.
     * @param event.stackItem - The step.
     */
    const note = ({ stackItem }: { stackItem: UndoStep }): void => {
      const before = ((this.currStackItem ?? stackItem).meta.get(BodyUndoManager) ?? NOTHING_LEFT) as LeftBody;
      // A drag first takes away, and then puts down.
      const wrote = before.dragged?.wrote ?? (this.currStackItem === null && writing?.dispatch?.drags === true ? stackItem.insertions : null);
      // A block it wrote anew by the id it had moved along, as one under a line that joined another does.
      const moved = new Set(wrote === null ? [] : itemsIn(this.doc, stackItem.deletions).flatMap((item) => boxIdOf(item) ?? []));
      const there = new Set(wrote === null ? [] : itemsIn(this.doc, wrote).filter((item) => !moved.has(boxIdOf(item) ?? '')).map((item) => itemNow(this.doc, item)));
      const boxes = itemsIn(this.doc, stackItem.insertions).flatMap((item) => {
        if (item.deleted || there.has(item)) return [];
        const [made, holding] = [boxOf(item), boxHolding(item)];
        return made === null && holding === null ? [] : [leaveBox(item, (made ?? holding)!, made !== null)];
      });
      const rewritten = rewrittenIn(stackItem);
      stackItem.meta.set(BodyUndoManager, {
        boxes, rewritten,
        words: wrote !== null ? wordsPut(this.doc, stackItem) : movedWords(this.doc, stackItem, rewritten),
        dragged: wrote && { from: takenFrom(this.doc, stackItem), wrote },
      } satisfies LeftBody);
    };
    this.on('stack-item-added', note);
    this.on('stack-item-updated', note);
    this.on('stack-item-added', this.holdOpen);
    this.on('stack-item-updated', this.holdOpen);
    this.doc.on('afterTransaction', this.closeStep);
  }

  /**
   * Keeps the step open for the rest of what one event handler writes,
   * however long that takes: a drag takes away and then puts down, a paste or
   * Enter over a selection makes way and then writes, and on a long document
   * the time yjs merges by can run out in between, which would leave one undo
   * halfway. Lifted as the canvas lifts it (`runCanvasUndoBatch`).
   */
  private readonly holdOpen = (): void => {
    const timeout = this.captureTimeout;
    if (timeout === Number.POSITIVE_INFINITY) return;
    this.captureTimeout = Number.POSITIVE_INFINITY;
    queueMicrotask(() => { this.captureTimeout = timeout; });
  };

  /**
   * Ends the step being written once somebody else changes what it made, so
   * that it keeps how it was before that.
   * @param tr - Their transaction.
   */
  private readonly closeStep = (tr: Y.Transaction): void => {
    const top = this.undoStack.at(-1);
    if (tr.local || top === undefined) return;
    for (const type of tr.changed.keys()) {
      for (let item = type._item; item !== null; item = (item.parent as Y.AbstractType<unknown>)._item) {
        if (Y.isDeleted(top.insertions, item.id)) {
          this.stopCapturing();
          return;
        }
      }
    }
  };

  /** Stops keeping steps. */
  override destroy(): void {
    this.doc.off('afterTransaction', this.closeStep);
    super.destroy();
  }

  /**
   * What of a step stays.
   *
   * The blocks and tables it made, and the contents it gave blocks, that
   * somebody has changed since. Where one lies in a table that was there,
   * that table stands for it: half of what a step did to the rows and cells
   * of a table leaves some out, or without what was in them. Both blocks
   * whose words it moved, once somebody has changed those. And a block it
   * moved whose old place is gone, or does not come back.
   *
   * A drag is one place: once somebody has changed any of what it put down, or
   * what it came from is gone, all of it stays.
   * @param step - The step.
   * @param made - What the step made, as it is now.
   * @returns What stays.
   */
  protected override stays(step: UndoStep, made: ReadonlySet<Y.Item>): Staying {
    const { doc } = this;
    const left = (step.meta.get(BodyUndoManager) ?? NOTHING_LEFT) as LeftBody;
    if (left.dragged !== null && (left.dragged.from.some((id) => itemNow(doc, Y.getItem(doc.store, id)) === null) || left.boxes.some((box) => changedBox(doc, box, made) !== null) || left.words.some((words) => changedWords(doc, words)))) {
      return { kept: new Set(made), back: () => false };
    }
    const live = blocksOf(doc);
    const old = new Map(itemsIn(doc, step.deletions).flatMap((item) => {
      const id = boxIdOf(item);
      return id === undefined || Y.isDeleted(step.insertions, item.id) ? [] : [[id, item]];
    }));
    /** The ids the step took from blocks that are there, to give them others. */
    const idsBefore = new Map(itemsIn(doc, step.deletions).flatMap((item): [Y.Item, string][] => {
      const block = item.parentSub === 'id' && !Y.isDeleted(step.insertions, item.id) ? itemNow(doc, parentOf(item)!) : null;
      return block === null ? [] : [[block, item.content.getContent().at(-1) as string]];
    }));
    const ids = new Set(live.map(boxIdOf));
    /** The blocks that do not come back: somebody took the block itself away since it moved, or its words stay where they went. */
    const away = new Set(left.boxes.filter((box) => box.inside !== undefined && !ids.has(box.id)).map((box) => box.id));
    /** The blocks that are there once the step is taken back, without those it brings back. */
    let standing: ReadonlySet<string | undefined> = away;
    const kept = new Set<Y.Item>();
    /**
     * Keeps an item, or the table that was there around it.
     * @param item - The item.
     */
    const keep = (item: Y.Item): void => {
      let table = parentOf(item);
      while (table !== null && (made.has(table) || nodeNameOf(table) !== 'docTable')) table = parentOf(table);
      let around = table ?? item;
      // A block the step made that holds one that stays has to stay with it.
      for (let parent = parentOf(around); parent !== null; parent = parentOf(parent)) if (made.has(parent) && boxIdOf(parent) !== undefined) around = parent;
      kept.add(around);
    };
    /**
     * Whether the step made an item and it does not stay.
     * @param item - The item.
     * @returns True when it goes.
     */
    const goes = (item: Y.Item): boolean => made.has(item) && !liesIn(doc, item, kept);
    /**
     * Whether what an item lay in is there, or comes back.
     * @param item - The item, which was deleted.
     * @returns True when it does.
     */
    const hasPlace = (item: Y.Item): boolean => {
      const parent = parentOf(item);
      return parent === null || itemNow(doc, parent) !== null || (Y.isDeleted(step.deletions, parent.id) && returns(parent));
    };
    /**
     * Whether a block the step deleted comes back.
     * @param item - The block's item.
     * @returns True when it does.
     */
    const returns = (item: Y.Item): boolean => !liesIn(doc, item, kept) && !standing.has(boxIdOf(item)) && hasPlace(item);

    for (const box of left.boxes) {
      const changed = changedBox(doc, box, made);
      if (changed !== null) keep(changed);
    }
    // One that stays may be why another has to.
    for (let known = -1; known < kept.size + away.size;) {
      known = kept.size + away.size;
      for (const words of left.words) {
        const ends = [words.from, words.to].map((id) => Y.getItem(doc.store, id));
        // The words stay also where only the content of the block they are in does.
        if (!changedWords(doc, words) && !liesIn(doc, Y.getItem(doc.store, words.letters[0]!.id), kept) && !ends.some((end) => liesIn(doc, end, kept) || away.has(boxIdOf(end)!))) continue;
        for (const end of ends) {
          const [now, id] = [itemNow(doc, end), boxIdOf(end)];
          if (now !== null) keep(now);
          // One without an id, a list of blocks among them, names no block.
          else if (id !== undefined) away.add(id);
        }
      }
      const going = live.filter(goes);
      const renamed = live.filter((item) => !made.has(item) && made.has(idItemOf(item)!) && !liesIn(doc, item, kept));
      const changing = new Set([...going, ...renamed]);
      const others = new Set([...away, ...live.filter((item) => !changing.has(item)).map(boxIdOf)]);
      standing = new Set([...others, ...renamed.flatMap((item) => idsBefore.get(item) ?? [])]);
      renamed.filter((item) => idsBefore.has(item) && others.has(idsBefore.get(item))).forEach(keep);
      going.filter((item) => old.has(boxIdOf(item)!) && !returns(old.get(boxIdOf(item)!)!)).forEach(keep);
    }

    // A block holds one list. What the step took out of the one that was there goes back in the one that is there now.
    for (const item of itemsIn(doc, step.deletions)) {
      const block = nodeNameOf(item) === 'blockGroup' && item.redone === null && parentOf(item) && itemNow(doc, parentOf(item)!);
      const list = block && boxOf(block)?.toArray().find((part): part is Y.XmlElement => part instanceof Y.XmlElement && part.nodeName === 'blockGroup');
      if (list && list.toArray().some(({ _item: part }) => !goes(part!))) item.redone = list._item!.id;
    }

    return {
      kept,
      back: (item) => {
        if (item.redone !== null) return false;
        if (boxIdOf(item) !== undefined) return !standing.has(boxIdOf(item));
        // A block holds one content.
        const block = parentOf(item) && itemNow(doc, parentOf(item)!);
        if (!block || item.parentSub !== null || !(item.content instanceof Y.ContentType) || holdsBoxes(item.content.type)) return true;
        return (boxOf(block)?.toArray() ?? []).every(({ _item: part }) => boxHolding(part!) === null || goes(part!));
      },
    };
  }

  /**
   * Whether an undo may delete an item that does not lie in what stays.
   * @param item - The item.
   * @param made - What the step made, as it is now.
   * @returns True to allow it.
   */
  protected override mayGo(item: Y.Item, made: ReadonlySet<Y.Item>): boolean {
    return isDeletableByUndo(item, made);
  }
}

/** An undo manager and the extension that drives it. */
export interface DocumentUndo {
  /** The manager, for a caller that needs the stack itself. */
  readonly manager: Y.UndoManager;
  /** The extension, for the assembly to register. */
  readonly extension: ExtensionFactoryInstance;
}

/**
 * Builds an undo manager for a document's body, with its extension.
 *
 * The two come out together because they share one marker, and a plugin
 * writing to a marker some other manager does not read leaves undo working
 * while it keeps the wrong things.
 *
 * Tracking only the sync plugin's origin is what keeps a peer's edits off our
 * stack, and it works by IDENTITY: yjs decides membership with `Set.has`, so
 * the key imported here has to be the very one the active sync plugin
 * dispatches with. Two copies of `y-prosemirror` in the bundle and the key
 * never matches — the stack captures nothing and undo silently does nothing.
 *
 * What keeps a MACHINE's edit off the stack is the marker rather than the
 * `addToHistory` meta yjs receives. y-prosemirror carries that meta across
 * (`sync-plugin.js:147` records it, `:228` writes it onto the Yjs transaction),
 * but `:147` OVERWRITES it on every ProseMirror transaction, and one dispatch
 * here is more than one transaction: a new block needs an id, and BlockNote's
 * `uniqueID` plugin stamps one from an `appendTransaction` that carries no
 * `addToHistory` of its own (it sets a `uniqueID` meta and nothing else). Measured: one dispatch marked `addToHistory: false` reaches Yjs
 * as `addToHistory: true`, and the machine's edit lands on the user's stack.
 *
 * {@link documentUndoSelectionPlugin} answers the same upstream behaviour with
 * the same test — the first doc-changing, non-appended transaction of a
 * dispatch is the one that speaks for it.
 * @param doc - The document Space's Y.Doc.
 * @returns The manager bound to that document's body, and its extension.
 */
export function createDocumentUndo(doc: Y.Doc): DocumentUndo {
  const marker: Writing = { userDriven: true, dispatch: null, tr: null };
  writings.set(doc, marker);
  // Wrapped so `destroy()` also detaches the doc listener yjs leaks — see
  // `withDestroyListenerCleanup`; the canvas manager has the same problem and
  // the same wrapper.
  const manager: BodyUndoManager = withDestroyListenerCleanup(
    doc,
    () =>
      new BodyUndoManager(documentBodyFragment(doc), {
        trackedOrigins: new Set([ySyncPluginKey]),
        // The marker answers for a ProseMirror dispatch, and the manager's
        // own write-back is not one — it carries the content an undo took
        // out, and asking a question about somebody else's dispatch keeps
        // that content off the redo stack. Neither is the delete executor's
        // write while the Space is full (inner#1790): the dispatch it stands
        // for was refused, so the marker never saw it, and the write says
        // itself whether it is the user's — a deletion, never a comment
        // highlight, so `addToHistory` is the whole answer.
        captureTransaction: (tr) => {
          marker.tr = tr;
          if (tr.origin === manager) return true;
          if (!tr.meta.has(SPACE_DELETE_META)) return marker.userDriven;
          marker.dispatch = null;
          return tr.meta.get('addToHistory') !== false;
        },
      }),
  );
  return { manager, extension: undoExtension(manager, marker) };
}

/**
 * The plugin that records who a dispatch belongs to.
 *
 * Two kinds of transaction are passed over, and both would answer wrongly.
 *
 * The follow-ups BlockNote appends to a dispatch carry no `addToHistory` of
 * their own, so letting one of those answer turns a machine's edit back into
 * the user's — the same behaviour `documentUndoSelectionPlugin` steps around.
 *
 * A transaction the sync binding built to bring Yjs's content into this view
 * is marked `addToHistory: false` by upstream (`sync-plugin.js:385`, the `_tr` every write-back starts from), and undo
 * puts content back through exactly that path. Letting it answer leaves the
 * marker false for whatever comes next, and the redo that follows an undo is
 * refused. Upstream asks the same two questions together at `:214`.
 *
 * A third kind answers WRONGLY BY DEFAULT rather than by being let through,
 * so it is named false instead of passed over: a transaction that only moves
 * comment highlights. A comment is withdrawn from the card that holds it, so
 * Cmd+Z is not the way back from one, and the library's own `orphan` rewrites
 * are not the user's doing at all — {@link isCommentMarkWrite} carries both
 * halves of that reasoning. Passing over would not help: the marker would
 * keep the `true` their last real edit left, and the highlight write would be
 * captured anyway.
 * @param marker - The marker the manager reads.
 * @returns The ProseMirror plugin.
 */
function userDrivenPlugin(marker: Writing): Plugin {
  return new Plugin({
    key: new PluginKey('documentUndoUserDriven'),
    state: {
      /**
       * Contributes no state of its own.
       * @returns Null.
       */
      init: (): null => null,

      /**
       * Records the dispatch's own answer, passing over the two kinds above
       * and naming the comments sync false; and what the dispatch does, with
       * the follow-ups in it.
       * @param tr - The transaction being applied.
       * @returns Null.
       */
      apply: (tr): null => {
        const first = tr.getMeta('appendedTransaction') === undefined;
        if (first) marker.dispatch = fromYjs(tr) ? null : dispatched(tr);
        else if (marker.dispatch !== null) marker.dispatch = followedBy(marker.dispatch, tr);
        if (tr.docChanged && first && !fromYjs(tr)) {
          marker.userDriven =
            !isCommentMarkWrite(tr) && tr.getMeta('addToHistory') !== false;
        }
        return null;
      },
    },
  });
}

/** The events whose edits are an undo step of their own. */
const OWN_STEP_EVENTS = ['paste', 'drop'] as const;

/**
 * The plugin that closes the undo step around a paste, a drop or a marked
 * insert, so it is one step and typing on either side is another.
 *
 * A paste or a drop is closed around by its event, whichever hook writes it:
 * a capturing listener closes the step before any handler runs, and a
 * listener added after ProseMirror's own closes it once that one is done.
 * Listeners on one element in one phase run in the order they were added,
 * and the view adds its own before it builds plugin views
 * (`prosemirror-view` `initInput`, then `updatePluginViews`). A microtask
 * queued at the start would not do: a browser runs microtasks after each
 * listener of an event the user caused, before ProseMirror's.
 *
 * A marked insert is closed before the edit reaches Yjs — state apply runs
 * before the sync plugin's view update writes the edit through — and again
 * in this plugin's own view update, which runs after the sync plugin's in the
 * same dispatch, whether or not the edit came to any Yjs change.
 * @param manager - The manager whose steps are closed.
 * @returns The ProseMirror plugin.
 */
function ownStepPlugin(manager: Y.UndoManager): Plugin {
  let closeAfter = false;
  return new Plugin({
    key: new PluginKey('documentUndoOwnStep'),
    state: {
      /**
       * Contributes no state of its own.
       * @returns Null.
       */
      init: (): null => null,
      /**
       * Closes the step before a marked insert, and asks the view update to
       * close it again once the insert is written through.
       * @param tr - The transaction being applied.
       * @returns Null.
       */
      apply: (tr): null => {
        if (isOwnUndoStep(tr)) {
          manager.stopCapturing();
          closeAfter = true;
        }
        return null;
      },
    },
    view: (view) => {
      /** Closes the step a paste or a drop opens or ends. */
      const close = (): void => {
        manager.stopCapturing();
      };
      for (const event of OWN_STEP_EVENTS) {
        view.dom.addEventListener(event, close, true);
        view.dom.addEventListener(event, close);
      }
      return {
        update: () => {
          if (!closeAfter) return;
          closeAfter = false;
          manager.stopCapturing();
        },
        destroy: () => {
          for (const event of OWN_STEP_EVENTS) {
            view.dom.removeEventListener(event, close, true);
            view.dom.removeEventListener(event, close);
          }
        },
      };
    },
  });
}

/**
 * The extension that registers the undo plugin over one manager.
 * @param manager - The manager the plugins drive.
 * @param marker - The marker that manager reads.
 * @returns The extension, for the assembly to register.
 */
function undoExtension(
  manager: BodyUndoManager,
  marker: Writing,
): ExtensionFactoryInstance {
  return createExtension(() => ({
    key: 'yUndo',
    // The selection plugin sits SECOND on purpose. Both it and `yUndoPlugin`
    // subscribe `stack-item-added`, and the one that writes last is the one
    // whose selection ends up on the stack item; plugin views run in array
    // order, so this is what settles that without depending on the extension
    // sort.
    prosemirrorPlugins: [
      yUndoPlugin({ undoManager: manager }),
      documentUndoSelectionPlugin(),
      userDrivenPlugin(marker),
      ownStepPlugin(manager),
    ],
    dependsOn: ['yCursor', 'ySync'],
    // Judged against the Space's size before the manager runs (inner#1790):
    // what the step writes decides whether a full Space lets it through. The
    // keymap and `editor.undo()` / `editor.redo()` both go through these.
    undoCommand: gatedHistoryCommand(() => docNameOf(manager.doc), manager, 'undo', undoCommand),
    redoCommand: gatedHistoryCommand(() => docNameOf(manager.doc), manager, 'redo', redoCommand),
  }) as never)();
}
