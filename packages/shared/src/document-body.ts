// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The layout of a Space's content Yjs document, and the encoder that gives a
 * fresh one its initial state.
 *
 * This lives in shared because both ends consume it. The backend writes the
 * initial state when a Space is created; the editor in the browser binds to
 * the same fragment under the same key. Two copies of that agreement would
 * drift silently — the backend would keep writing to a key nobody reads, and
 * every new document would open blank with nothing to report.
 *
 * ## The shape of a document Space's content
 *
 * ```
 * content
 *   └─ blockGroup           exactly one at the top
 *        └─ blockContainer  one per block, carrying its id
 *             └─ …content   the block's own node: paragraph, heading, …
 * ```
 *
 * There is no title block. The document's only name is the Space's name on
 * its tab, held in the project's meta document — one name, one home. A user
 * who wants a visual heading writes one.
 *
 * A fresh document is seeded with one empty paragraph rather than left empty.
 * Both hazards here were measured. Under a schema that demanded content and
 * an empty fragment (2026-08-16), two clients opening the same fresh document
 * each papered over the gap locally and one keystroke on each side merged
 * into two paragraphs nobody wrote together. Leaving the fragment empty under
 * this schema (2026-09-02) reproduces it a level up: each client fills the
 * top-level group itself, the merge yields two of them where the schema
 * allows one, and the next client to connect deletes one and broadcasts that
 * deletion as its own edit. Seeding one block leaves nothing for either side
 * to invent, so what merges is only what users actually did.
 *
 */

import { v4 as uuidv4 } from "uuid";
import * as Y from "yjs";

import type { SpaceType } from "@shared/types/space.js";
import type { TimelineSettings } from "@shared/timeline/schema.js";
import { initializeTimelineDocument } from "@shared/timeline/document.js";
import { initializeSceneDocument } from "@shared/scene-version.js";

/**
 * Top-level key holding a document Space's body.
 *
 * Not exported past this module: everyone reaches the fragment through
 * {@link documentBodyFragment}, which is the point — a second place naming the
 * key is a second place that can drift from it.
 */
const DOCUMENT_BODY_KEY = "content";

/**
 * Get a document Space's body fragment — what the editor binds to.
 * @param doc - The document Space's Y.Doc.
 * @returns The body fragment, created on first access.
 */
export function documentBodyFragment(doc: Y.Doc): Y.XmlFragment {
  return doc.getXmlFragment(DOCUMENT_BODY_KEY);
}

/**
 * Read an existing body without manufacturing a root in an empty document.
 * @param doc - The loaded or captured content document.
 * @returns Its typed body, or undefined for an absent or unknown root type.
 * @throws {never} Never.
 */
export function existingDocumentBodyFragment(doc: Y.Doc): Y.XmlFragment | undefined {
  const held = doc.share.get(DOCUMENT_BODY_KEY);
  if (held === undefined || (held.constructor !== Y.XmlFragment && held.constructor !== Y.AbstractType)) return undefined;
  return documentBodyFragment(doc);
}

/**
 * Top-level key holding a document Space's comment threads.
 *
 * Beside the body in the same doc, for the same reason the body's key is not
 * exported past this module.
 */
const DOCUMENT_COMMENTS_KEY = "comments";

/**
 * Get a document Space's comment threads — what the thread store reads and
 * writes.
 *
 * One doc carries both this and the body, so a thread cannot arrive without
 * the text it points at, and one connection is enough for both.
 * @param doc - The document Space's Y.Doc.
 * @returns The threads map, created on first access.
 */
export function documentCommentThreads(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap(DOCUMENT_COMMENTS_KEY);
}

/** The root that says which stored forms a document Space's body already uses. */
const DOCUMENT_FORMAT_KEY = "format";

/**
 * Which stored forms a document Space's body already uses. `lineAlignment` is
 * true once `left` and `right` name the side a line starts and ends at rather
 * than a side of the screen (inner#2466).
 * @param doc - The document Space's Y.Doc.
 * @returns The map, created on first access.
 */
export function documentFormat(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap(DOCUMENT_FORMAT_KEY);
}

/** The root of a Motion Space document that holds its annotation threads (#1490). */
const WEB_ANIMATION_ANNOTATIONS_KEY = "webAnimationAnnotationThreads";

/**
 * Where a Motion Space keeps its annotation threads, in the same thread shape as Document comments.
 * @param doc - The Motion Space's Y.Doc.
 * @returns The threads map, created on first access.
 */
export function webAnimationAnnotationThreads(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap(WEB_ANIMATION_ANNOTATIONS_KEY);
}

/**
 * Build the one block a fresh document Space starts with.
 *
 * Node names are camelCase because that is what the editor registers them as.
 * `Y.XmlElement.toString()` lowercases them when printing, so a shape copied
 * out of a probe's output would arrive as an element name the schema does not
 * know — and the failure is silent: the first client to connect deletes what
 * it cannot recognise and broadcasts that deletion as its own edit.
 *
 * The paragraph carries every attribute the editor's paragraph declares a
 * default for. Writing them here keeps the first client from filling them in
 * itself, and an attribute left out is supplied from the schema's default the
 * first time anyone edits — a write carried to every peer that says nothing
 * about what the user did. `backend-seed-contract.test.ts` compares this
 * list against the schema, so a new attribute turns red here.
 * @returns The `blockGroup` element, ready to insert into a fragment.
 */
function buildInitialDocumentBlock(): Y.XmlElement {
  const group = new Y.XmlElement("blockGroup");
  const container = new Y.XmlElement("blockContainer");
  container.setAttribute("id", uuidv4());

  const paragraph = new Y.XmlElement("paragraph");
  paragraph.setAttribute("backgroundColor", "default");
  paragraph.setAttribute("textColor", "default");
  paragraph.setAttribute("textAlignment", "left");
  paragraph.setAttribute("quoted", false as never);

  container.insert(0, [paragraph]);
  group.insert(0, [container]);
  return group;
}

/**
 * Encode the initial state for a fresh Space's content document.
 *
 * A document starts with one empty paragraph. Canvas and timeline start with
 * nothing — their editors build their own structure on first bind.
 *
 * The document seed exists because an empty fragment is not a safe starting
 * point under the editor's schema: two clients each binding to it fill the
 * gap locally and merge into two top-level groups, which the next client to
 * connect repairs by deleting one and broadcasting that deletion. Seeding one
 * block means what merges is only what users actually did.
 *
 * The `kind` parameter is what keeps this function the single home for the
 * initial-content policy: a future kind that needs a seed changes one switch
 * here, not a call site somewhere else.
 * @param kind - The kind of Space this content document belongs to.
 * @param timelineSettings - Service-configured creation settings for a Timeline.
 * @returns The encoded Yjs update, ready to persist as the initial state.
 * @throws {Error} When Timeline settings are absent or invalid.
 */
export function encodeInitialSpaceContent(kind: SpaceType, timelineSettings?: TimelineSettings): Uint8Array {
  const doc = new Y.Doc();
  // Returning from inside each branch keeps the switch exhaustive: TypeScript
  // reports a missing return path when another kind is added, which is the
  // point — a new kind must state its initial content on purpose.
  try {
    switch (kind) {
      case "document":
        documentBodyFragment(doc).insert(0, [buildInitialDocumentBlock()]);
        documentFormat(doc).set("lineAlignment", true);
        return Y.encodeStateAsUpdate(doc);
      case "timeline":
        if (timelineSettings === undefined) throw new Error("Timeline creation settings are required");
        initializeTimelineDocument(doc, timelineSettings);
        return Y.encodeStateAsUpdate(doc);
      case "3d":
        initializeSceneDocument(doc);
        return Y.encodeStateAsUpdate(doc);
      case "canvas":
      case "web_animation":
        return Y.encodeStateAsUpdate(doc);
    }
  } finally {
    doc.destroy();
  }
}
