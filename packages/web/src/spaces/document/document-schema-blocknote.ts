// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The BlockNote schema this Space runs on.
 *
 * Three groups have to be spread explicitly: `BlockNoteSchema.create` is three
 * `??`, so handing it one group without its defaults drops the other two.
 * Dropping `inlineContentSpecs` takes `link` with it, and #903's address
 * ruling hangs off that node.
 *
 * `quoted` sits on EVERY block because a quote coexists with each of the eight
 * content rows the menu offers — quote is the ninth row itself —
 * modelling it as a container would make it exclusive again, which is what the
 * built-in `quote` type does and why that one is removed here. A block whose
 * type never declares the prop drops it in silence: `updateBlock` filters
 * anything the target type does not list.
 *
 * `numbered` and `number` sit on `heading` because an ordered list and a
 * heading coexist, and on `numberedListItem` because a user-set number pins
 * that item. `number` is `undefined` for every block this version can
 * produce — the entry that writes it is #944.
 */

import {
  BlockNoteSchema,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultStyleSpecs,
} from '@blocknote/core';
import {
  createCodeBlockSpec,
  createHeadingBlockSpec,
} from '@blocknote/core/blocks';

import { BODY_HEADING_LEVELS } from '@web/spaces/document/document-block-type';
import { buildListItemSpecs } from '@web/spaces/document/document-list-block';
import { mathBlockSpec, mathInlineSpec } from '@web/spaces/document/document-math';
import { withMediaView } from '@web/spaces/document/document-media-blocknote';
import { legacyTableSpec } from '@web/spaces/document/document-table-legacy';
import { docColumnSpecs } from '@web/spaces/document/document-column-nodes';
import { docTableSpecs } from '@web/spaces/document/document-table-nodes';
import {
  unsupportedBlockSpec,
  unsupportedInlineSpec,
} from '@web/spaces/document/document-unsupported-blocknote';

/** A prop declaration in BlockNote's shape. */
type PropDecl = Readonly<Record<string, unknown>>;

/** The shape `defaultBlockSpecs` entries share, narrowed to what we extend. */
interface SpecWithProps {
  readonly config: { readonly propSchema: Record<string, PropDecl> };
}

/** What a block spec draws, narrowed to the element its text goes in. */
interface DrawnSpec {
  readonly config: { readonly content: string };
  readonly implementation: {
    readonly render?: (this: unknown, ...args: never[]) => { readonly contentDOM?: HTMLElement };
  };
}

/** Marks a block as sitting inside a quote. */
const QUOTED_PROP: Record<string, PropDecl> = {
  quoted: { default: false },
};

/** Lets a heading carry an ordered-list number. */
const NUMBERED_PROPS: Record<string, PropDecl> = {
  numbered: { default: false },
  number: { default: undefined, type: 'number' },
};

/**
 * The pixel size of the picture or the video, as the server read it off the
 * stored file (inner#1127 A23, inner#1367): the block keeps the media's place
 * at its final size while it loads.
 */
const MEDIA_SIZE_PROPS: Record<string, PropDecl> = {
  mediaWidth: { default: undefined, type: 'number' },
  mediaHeight: { default: undefined, type: 'number' },
};

/**
 * The id of the upload a media block waits for (inner#1351 design §5.5): set
 * while the block is pending (its `url` empty), cleared when the address is
 * written.
 */
const UPLOAD_ID_PROP: Record<string, PropDecl> = {
  uploadId: { default: '' },
  // breatic#1574: the Document the upload belongs to, written with the block; and what collab writes back.
  uploadHome: { default: '' },
  uploadState: { default: '' },
  uploadFailure: { default: '' },
  uploadRetryable: { default: undefined, type: 'boolean' },
};

/** Lets a list item pin a user-set number. */
const NUMBER_PROP: Record<string, PropDecl> = {
  number: { default: undefined, type: 'number' },
};

/**
 * Copies a block spec with extra props merged into its propSchema.
 * @param spec - The spec to extend.
 * @param extra - Props to add.
 * @returns A new spec; the original is untouched.
 */
function withProps<T extends SpecWithProps>(
  spec: T,
  extra: Record<string, PropDecl>,
): T {
  return {
    ...spec,
    config: {
      ...spec.config,
      propSchema: { ...spec.config.propSchema, ...extra },
    },
  };
}

/**
 * Has a block's text read the way its own words do, whatever the page's
 * direction, and code left to right. The direction is an attribute of the
 * element the text is drawn in and never of the stored block: BlockNote's
 * `domAttributes.inlineContent` reaches its own table only (0.58
 * `defaultBlockHelpers.ts`).
 * @param spec - The spec.
 * @returns The spec, drawing its text so; one that holds no text is unchanged.
 */
function readingItsOwnWay<T>(spec: T): T {
  const { config, implementation } = spec as DrawnSpec;
  const { render } = implementation;
  if (render === undefined || (config.content !== 'inline' && config.content !== 'plain')) return spec;
  return {
    ...spec,
    implementation: {
      ...implementation,
      render(this: unknown, ...args: never[]) {
        const drawn = render.apply(this, args);
        drawn.contentDOM?.setAttribute('dir', config.content === 'plain' ? 'ltr' : 'auto');
        return drawn;
      },
    },
  };
}

/**
 * Builds the schema: thirteen block types, five added props, the rest turned off.
 * @returns The schema to hand `BlockNoteEditor.create`.
 * @throws {Error} Whatever BlockNote throws while validating the specs.
 */
export function buildDocumentSchema(): ReturnType<typeof BlockNoteSchema.create> {
  const {
    // Turned off this version — they reach the fallback path instead of the
    // menu, which could not name them. `quote` goes with them because
    // `quoted` is the model now, and two representations of one thing would
    // make the coexistence rule false for whichever came in as a container.
    quote: _quote,
    toggleListItem: _toggleListItem,
    // Uploads admit images, videos and audio only (inner#1127 A5), so nothing
    // this Space does can produce a generic file block.
    file: _file,
    ...enabled
  } = defaultBlockSpecs;

  const lists = buildListItemSpecs();
  const blockSpecs = {
    paragraph: withProps(enabled.paragraph, QUOTED_PROP),
    // Three levels, not the six BlockNote ships: `h3` is already 17px against
    // a 15px paragraph and a fourth has nowhere to sit. `levels` is the one
    // place that says so — it feeds the `level` prop's permitted values, the
    // markdown input rules and the `Mod-Alt-N` shortcuts alike, so a level
    // left out cannot be reached by typing `#### `, by a shortcut, or by a
    // block written straight into the document.
    heading: withProps(createHeadingBlockSpec({ levels: BODY_HEADING_LEVELS }), {
      ...QUOTED_PROP,
      ...NUMBERED_PROPS,
    }),
    // Tab moves a block one level in, whatever kind of block it is (§3.3).
    // The code block's own Tab types two spaces instead, which is right for a
    // code editor and wrong for this Space's one rule.
    codeBlock: withProps(
      createCodeBlockSpec({ indentLineWithTab: false }),
      QUOTED_PROP,
    ),
    bulletListItem: withProps(lists.bulletListItem, QUOTED_PROP),
    numberedListItem: withProps(lists.numberedListItem, {
      ...QUOTED_PROP,
      ...NUMBER_PROP,
    }),
    checkListItem: withProps(lists.checkListItem, QUOTED_PROP),
    // The library's own `---` rule is dropped: its wrapper always ends by
    // putting the caret at the start of the new block, which for a block with
    // no text is a node selection the user cannot type into
    // (`ExtensionManager/index.ts:565-583`). `documentDividerInputExtension`
    // places the divider and the caret in one transaction instead.
    divider: { ...withProps(enabled.divider, QUOTED_PROP), extensions: [] },
    // Stored tables from before cells held blocks, kept as stored
    // (inner#1619).
    table: legacyTableSpec(),
    ...docTableSpecs(),
    // Column groups (inner#1314).
    ...docColumnSpecs(),
    // The library's own props: image and video carry a width and an
    // alignment, audio neither (inner#1127 A8, A9).
    image: withMediaView(
      withProps(enabled.image, { ...QUOTED_PROP, ...MEDIA_SIZE_PROPS, ...UPLOAD_ID_PROP }),
    ),
    video: withMediaView(
      withProps(enabled.video, { ...QUOTED_PROP, ...MEDIA_SIZE_PROPS, ...UPLOAD_ID_PROP }),
    ),
    audio: withMediaView(withProps(enabled.audio, { ...QUOTED_PROP, ...UPLOAD_ID_PROP })),
    // A formula on a line of its own (inner#1423).
    mathBlock: mathBlockSpec(),
    unsupportedBlock: unsupportedBlockSpec,
  };

  return BlockNoteSchema.create({
    blockSpecs: Object.fromEntries(Object.entries(blockSpecs).map(([type, spec]) => [type, readingItsOwnWay(spec)])),
    inlineContentSpecs: {
      ...defaultInlineContentSpecs,
      // A formula inside a line (inner#1423).
      math: mathInlineSpec(),
      unsupportedInline: unsupportedInlineSpec,
    },
    styleSpecs: { ...defaultStyleSpecs },
  } as never);
}
