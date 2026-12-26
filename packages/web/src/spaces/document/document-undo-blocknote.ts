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
import { docNameOf } from '@web/data/yjs/manager';
import { withDestroyListenerCleanup } from '@web/data/yjs/undo-manager-cleanup';
import { SPACE_DELETE_META } from '@web/features/collab-editor/space-delete-executor';
import { gatedHistoryCommand } from '@web/features/collab-editor/space-size-gate';
import { boxHolding, boxOf, changedBox, itemsIn, leaveBox, type LeftBox, type UndoStep } from '@web/spaces/document/block-state';
import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { isOwnUndoStep } from '@web/spaces/document/document-undo-step';
import { isCommentMarkWrite } from '@web/spaces/document/document-comment-undo-filter';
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
 * @param popping - The steps on the stack being taken back.
 * @returns True to allow the deletion, false to keep the item.
 */
function isDeletableByUndo(item: Y.Item, popping: readonly UndoStep[]): boolean {
  const nodes = protectedNodes();
  if (!defaultDeleteFilter(item, nodes)) {
    return false;
  }
  if (item.parentSub === null) {
    return true;
  }
  const container = (item.parent as { _item?: Y.Item | null } | null)?._item;
  if (container == null || defaultDeleteFilter(container, nodes)) {
    return true;
  }
  const step = popping.find((candidate) => Y.isDeleted(candidate.insertions, item.id));
  return step !== undefined && !Y.isDeleted(step.insertions, container.id);
}

/**
 * The content item of a block, as opposed to the blocks nested in it.
 * @param item - The item.
 * @returns True when it is one.
 */
function isBlockContent(item: Y.Item): boolean {
  return item.parentSub === null && (item.parent as Partial<Y.XmlElement>).nodeName === 'blockContainer'
    && item.content instanceof Y.ContentType && (item.content.type as Partial<Y.XmlElement>).nodeName !== 'blockGroup';
}

/**
 * What a block holds beside the blocks nested in it: one item, or two while
 * an undo is putting an older one back.
 * @param block - The block.
 * @returns The items.
 */
function contentsOf(block: Y.XmlElement): Y.Item[] {
  return block.toArray().map((part) => part._item!).filter(isBlockContent);
}

/**
 * The undo manager of a document's body, with its delete filter: while it
 * takes a step back it tells the filter which steps are on the stack, since
 * yjs only says which step it took once the step is done (`UndoManager.js`
 * `popStackItem`).
 *
 * What a step made stays whole once somebody else has changed it: taking it
 * back would take their change along. So every step keeps how it left the
 * blocks and tables it made, and the content it gave blocks that were there
 * (giving a block another type replaces its content). Where such a content
 * stays, the one it replaced does not come back: a block holds one, and
 * y-prosemirror deletes one that holds two, for everyone.
 */
class BodyUndoManager extends Y.UndoManager {
  /** The steps on the stack being taken back, while an undo or a redo runs. */
  popping: readonly UndoStep[] = [];

  /** What stays whole of each of them. */
  private kept: readonly ReadonlySet<Y.Item>[] = [];

  /**
   * Builds the manager.
   * @param args - What yjs takes.
   */
  constructor(...args: ConstructorParameters<typeof Y.UndoManager>) {
    super(...args);
    /**
     * Keeps how a step left what it made.
     * @param event - What yjs says of the step.
     * @param event.stackItem - The step.
     */
    const note = ({ stackItem }: { stackItem: UndoStep }): void => {
      stackItem.meta.set(BodyUndoManager, itemsIn(this.doc, stackItem.insertions).flatMap((item) => {
        if (item.deleted) return [];
        const [made, holding] = [boxOf(item), boxHolding(item)];
        return made === null && holding === null ? [] : [leaveBox(item, (made ?? holding)!, made !== null)];
      }));
    };
    this.on('stack-item-added', note);
    this.on('stack-item-updated', note);
    this.doc.on('afterTransaction', this.closeStep);
  }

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
   * What an undo may delete, by this manager's own stack.
   * @param item - The yjs item undo proposes to delete.
   * @returns True to allow the deletion.
   */
  override deleteFilter = (item: Y.Item): boolean => !this.staysWhole(item) && isDeletableByUndo(item, this.popping);

  /**
   * Whether an item lies in something of the step being taken back that stays.
   * @param item - The yjs item undo proposes to delete.
   * @returns True when it does.
   */
  private staysWhole(item: Y.Item): boolean {
    // yjs takes the step off its stack first, and goes on to the one before when it changes nothing.
    const kept = this.kept[(this.undoing ? this.undoStack : this.redoStack).length];
    for (let one: Y.Item | null = item; one !== null; one = (one.parent as Y.AbstractType<unknown>)._item) {
      if (kept?.has(one)) return true;
    }
    return false;
  }

  /**
   * Leaves each block one content: what the step brought back goes again
   * where the content that was there stayed.
   * @param tr - The transaction of the undo or redo.
   */
  override afterStep = (tr: Y.Transaction): void => {
    for (const type of [...tr.changed.keys()] as unknown[]) {
      if (!(type instanceof Y.XmlElement) || type.nodeName !== 'blockContainer') continue;
      const contents = contentsOf(type);
      const back = contents.filter(({ id }) => id.clock >= (tr.beforeState.get(id.client) ?? 0));
      if (back.length < contents.length) back.forEach((content) => { content.delete(tr); });
    }
  };

  /**
   * Takes back the last step of a stack.
   * @param stack - The stack.
   * @param pop - What takes it back.
   * @returns The step, or null.
   */
  private take(stack: readonly UndoStep[], pop: () => UndoStep | null): UndoStep | null {
    this.popping = [...stack];
    // Read before anything is written: yjs puts back what a step deleted ahead of asking what may go.
    this.kept = this.popping.map((step) => new Set((step.meta.get(BodyUndoManager) as LeftBox[] | undefined)?.map((left) => changedBox(this.doc, left)).filter((item) => item !== null)));
    try {
      return pop();
    } finally {
      this.popping = [];
      this.kept = [];
    }
  }

  /**
   * Undoes the last step.
   * @returns The step, or null.
   */
  override undo(): UndoStep | null {
    return this.take(this.undoStack, () => super.undo());
  }

  /**
   * Redoes the last undone step.
   * @returns The step, or null.
   */
  override redo(): UndoStep | null {
    return this.take(this.redoStack, () => super.redo());
  }
}

/** Whether the dispatch now reaching Yjs is one the user made. */
interface UserDrivenMarker {
  /** False while a `addToHistory: false` dispatch is being written through. */
  userDriven: boolean;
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
  const marker: UserDrivenMarker = { userDriven: true };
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
        captureTransaction: (tr) => tr.origin === manager
          || (tr.meta.has(SPACE_DELETE_META) ? tr.meta.get('addToHistory') !== false : marker.userDriven),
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
function userDrivenPlugin(marker: UserDrivenMarker): Plugin {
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
       * and naming the comments sync false.
       * @param tr - The transaction being applied.
       * @returns Null.
       */
      apply: (tr): null => {
        if (
          tr.docChanged &&
          tr.getMeta('appendedTransaction') === undefined &&
          !fromYjs(tr)
        ) {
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
  manager: Y.UndoManager,
  marker: UserDrivenMarker,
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
