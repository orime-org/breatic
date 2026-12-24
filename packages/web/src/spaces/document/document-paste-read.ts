// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a paste or a drop carries (inner#1351 + inner#1390 design §5.4.1,
 * §5.4.2): the body's own copy or drag as the slice it holds
 * (`document-paste-slice.ts`), anything else read into blocks. Reading looks
 * only at the clipboard or the drag; where the content goes is
 * `document-put.ts`.
 *
 * Outside HTML with media is read by markers: each medium BlockNote would
 * read is swapped for a text marker, BlockNote reads the rest as it reads
 * words, and the media go back where their markers landed. The structure is
 * BlockNote's own read of the words; nothing here predicts how it reads a
 * medium.
 */

import { audioParse, imageParse, isMarkdown, videoParse } from '@blocknote/core';
import type { Schema, Slice } from '@tiptap/pm/model';

import { MATH_BLOCK_SOURCE_ATTR, MATH_SOURCE_ATTR } from '@web/lib/formula-source';
import { formulaMarkdownToHTML } from '@web/spaces/document/document-math-markdown';
import { routeAddress } from '@web/spaces/document/document-media-address';
import { HTML_MEDIA_ELEMENTS, HTML_MEDIA_SELECTOR, isMediaBlockType, type MediaBlockType } from '@web/spaces/document/document-media-types';
import { OWN_COPY } from '@web/spaces/document/document-table-copy';
import { HAS_ALIGNMENT, markScreenLeft } from '@web/spaces/document/document-line-sides';
import { readClipboardSlice } from '@web/spaces/document/document-paste-slice';
import { QUOTED } from '@web/spaces/document/document-list-block';
import { evenPastedTables, evenTables } from '@web/spaces/document/document-table-paste';

/** A block as BlockNote's JSON writes one. */
export interface ReadBlock {
  readonly type: string;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly content?: unknown;
  readonly children?: readonly ReadBlock[];
}

/** What reads HTML into blocks and writes blocks out as HTML: the editor. */
export interface BlockReader {
  readonly pmSchema: Schema;
  tryParseHTMLToBlocks(html: string): unknown;
  blocksToFullHTML(blocks: never): string;
}

/**
 * What content is made of: the body's own slice, or blocks read or built
 * elsewhere. A slice parsed from clipboard HTML has lost each block's last line
 * break already, as ProseMirror's clipboard read drops it.
 */
export type Source =
  | { readonly kind: 'slice'; readonly slice: Slice; readonly parsed: boolean }
  | { readonly kind: 'blocks'; readonly blocks: readonly ReadBlock[] };

/** What a paste or a drop carries. */
export interface Read {
  readonly source: Source;
  /** Media left out on the way. */
  readonly lost: number;
  /** The plain text, when the clipboard holds no HTML: what a code block takes as it is. */
  readonly plain: string | null;
  /**
   * The clipboard's plain text when its HTML holds no media: what a code block
   * the paste starts in takes, as BlockNote's default paste puts it there.
   */
  readonly codeText?: string | null;
}

/** Whether a piece of HTML carries an image, a video or an audio. */
const HTML_MEDIA = new RegExp(`<(${HTML_MEDIA_ELEMENTS.join('|')})\\b`, 'i');

/** A formula as the chat's copy writes it (inner#1423). */
const FORMULA_COPY = new RegExp(`\\s(?:${MATH_SOURCE_ATTR}|${MATH_BLOCK_SOURCE_ATTR})=`);

/** Block types in HTML, as a body's own blocks carry them; another editor's slice has none. */
const BODY_BLOCKS = /\sdata-content-type=/;

/** The slice ProseMirror records in the HTML it writes; another page's blocks have none. */
const PM_SLICE = /\sdata-pm-slice=/;

/** The marker a medium stands as while BlockNote reads the words around it. */
const MARKER = /(\d+)/g;

/**
 * The marker standing for medium `index`.
 * @param index - The medium's number.
 * @returns The marker text.
 */
function marker(index: number): string {
  return `${index}`;
}

/** One image candidate of a `srcset`. */
interface Candidate {
  readonly url: string;
  readonly width?: number;
  readonly density?: number;
}

/**
 * The image candidates of a `srcset`, read the way HTML reads them ("parse a
 * srcset attribute"): an address runs to the first space, a comma that ends
 * it belongs to no address, and a comma outside parentheses ends a
 * candidate's descriptors. A candidate with descriptors HTML does not take is
 * dropped.
 * @param srcset - The attribute.
 * @returns The candidates, in order.
 */
export function srcsetCandidates(srcset: string): Candidate[] {
  const out: Candidate[] = [];
  let at = 0;
  while (at < srcset.length) {
    while (at < srcset.length && /[\s,]/.test(srcset[at]!)) at += 1;
    if (at >= srcset.length) break;
    const start = at;
    while (at < srcset.length && !/\s/.test(srcset[at]!)) at += 1;
    let url = srcset.slice(start, at);
    const descriptors: string[] = [];
    if (url.endsWith(',')) {
      while (url.endsWith(',')) url = url.slice(0, -1);
    } else {
      let token = '';
      let inParens = false;
      while (at < srcset.length) {
        const char = srcset[at]!;
        at += 1;
        if (!inParens && char === ',') break;
        if (!inParens && /\s/.test(char)) {
          if (token !== '') descriptors.push(token);
          token = '';
          continue;
        }
        if (char === '(') inParens = true;
        if (char === ')') inParens = false;
        token += char;
      }
      if (token !== '') descriptors.push(token);
    }
    const candidate = withDescriptors(url, descriptors);
    if (url !== '' && candidate !== null) out.push(candidate);
  }
  return out;
}

/** A valid non-negative floating-point number, as HTML writes one. */
const FLOAT = /^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/** A valid non-negative integer. */
const INTEGER = /^\d+$/;

/**
 * A candidate with its descriptors read the way HTML reads them, or null when
 * HTML would drop it: a width and a height are positive integers, a density
 * is a non-negative number, a candidate has a width or a density but not
 * both, and a height only beside a width.
 * @param url - Its address.
 * @param descriptors - Its descriptor tokens.
 * @returns The candidate, or null.
 */
function withDescriptors(url: string, descriptors: readonly string[]): Candidate | null {
  let width: number | undefined;
  let density: number | undefined;
  let height: number | undefined;
  for (const descriptor of descriptors) {
    const value = descriptor.slice(0, -1);
    const unit = descriptor.slice(-1);
    if (unit === 'w' && INTEGER.test(value) && Number(value) > 0 && width === undefined && density === undefined) {
      width = Number(value);
    } else if (unit === 'x' && FLOAT.test(value) && width === undefined && density === undefined) {
      density = Number(value);
    } else if (unit === 'h' && INTEGER.test(value) && Number(value) > 0 && height === undefined && density === undefined) {
      height = Number(value);
    } else {
      return null;
    }
  }
  if (height !== undefined && width === undefined) return null;
  return { url, ...(width !== undefined && { width }), ...(density !== undefined && { density }) };
}

/**
 * The address of the largest candidate of a `srcset` that can be fetched:
 * the widest, or else the densest. A browser picks by the width it shows the
 * picture at and the screen's density, neither of which a clipboard carries;
 * the largest is never worse than the one the user saw.
 * @param srcset - The attribute.
 * @returns The address, or null when no candidate can be fetched.
 */
function largestCandidate(srcset: string): string | null {
  const fetchable = srcsetCandidates(srcset).filter((candidate) => routeAddress(candidate.url) !== 'skip');
  const widths = fetchable.filter((candidate) => candidate.width !== undefined);
  const pool = widths.length > 0 ? widths : fetchable;
  /**
   * How large a candidate is: its width, else its density, else 1x.
   * @param candidate - The candidate.
   * @returns The size.
   */
  const size = (candidate: Candidate): number => candidate.width ?? candidate.density ?? 1;
  const largest = pool.reduce<Candidate | null>((best, candidate) => (best === null || size(candidate) > size(best) ? candidate : best), null);
  return largest?.url ?? null;
}

/**
 * Gives every medium an address in `src` where it has one elsewhere: a
 * picture the largest fetchable candidate of its `srcset`, a video or an
 * audio with no `src` of its own its first source that lands — a browser
 * picks a media element's source in that order (HTML's resource selection
 * algorithm), and BlockNote takes its first `<source>` whether or not that one
 * lands (`blocks/File/helpers/parse/parseMediaUrl.ts`).
 * @param root - The HTML's body.
 * @param lands - Whether a medium at an address lands.
 */
function fillAddresses(root: Element, lands: (url: string) => boolean): void {
  for (const image of Array.from(root.querySelectorAll('img[srcset]'))) {
    const url = largestCandidate(image.getAttribute('srcset') ?? '');
    if (url !== null) image.setAttribute('src', url);
  }
  for (const element of Array.from(root.querySelectorAll('video, audio'))) {
    if ((element.getAttribute('src') ?? '') !== '') continue;
    const source = Array.from(element.querySelectorAll('source[src]')).find((s) => lands(s.getAttribute('src') ?? ''));
    if (source !== undefined) element.setAttribute('src', source.getAttribute('src')!);
  }
}

/** A medium read out of HTML: its block, waiting for its marker. */
interface MarkedMedium {
  readonly type: MediaBlockType;
  readonly props: Readonly<Record<string, unknown>>;
}

/**
 * The block a medium element reads as, through BlockNote's own parse rule.
 * The rule passes over an element inside a figure (it reads the figure
 * instead), so a detached copy is read.
 * @param element - The medium.
 * @returns Its block.
 */
function mediumBlock(element: Element): MarkedMedium {
  const copy = element.cloneNode(true) as HTMLElement;
  const name = element.tagName.toLowerCase();
  const type: MediaBlockType = name === 'img' ? 'image' : name === 'video' ? 'video' : 'audio';
  const read =
    type === 'image' ? imageParse()(copy) : type === 'video' ? videoParse({})(copy) : audioParse()(copy);
  const props: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(read ?? {})) {
    if (value !== undefined && key !== 'backgroundColor') props[key] = value;
  }
  props['url'] = element.getAttribute('src') ?? '';
  return { type, props };
}

/**
 * Swaps every medium in the HTML for its marker. A medium that does not land
 * is taken out and counted, and its figure's caption stays as words; one that
 * lands is read into its block, its figure's caption becoming its caption
 * when it is the figure's only medium that lands.
 * @param root - The HTML's body.
 * @param lands - Whether a medium at an address lands.
 * @returns The media, by marker number, and how many were taken out.
 */
function markMedia(root: Element, lands: (url: string) => boolean): { media: MarkedMedium[]; lost: number } {
  // A fallback inside a video or an audio is not a medium of its own.
  const elements = Array.from(root.querySelectorAll(HTML_MEDIA_SELECTOR)).filter(
    (element) => !element.parentElement?.closest(HTML_MEDIA_SELECTOR),
  );
  let lost = 0;
  const landing: Element[] = [];
  for (const element of elements) {
    if (lands(element.getAttribute('src') ?? '')) {
      landing.push(element);
    } else {
      (element.closest('picture') ?? element).remove();
      lost += 1;
    }
  }
  const perFigure = new Map<Element, number>();
  for (const element of landing) {
    const figure = element.closest('figure');
    if (figure !== null) perFigure.set(figure, (perFigure.get(figure) ?? 0) + 1);
  }
  const media: MarkedMedium[] = [];
  for (const element of landing) {
    const block = mediumBlock(element);
    const figure = element.closest('figure');
    const caption = figure !== null && perFigure.get(figure) === 1 ? figure.querySelector('figcaption') : null;
    const props = caption === null ? block.props : { ...block.props, caption: (caption.textContent ?? '').trim() };
    caption?.remove();
    (element.closest('picture') ?? element).replaceWith(root.ownerDocument.createTextNode(marker(media.length)));
    media.push({ type: block.type, props });
  }
  return { media, lost };
}

/** Inline content as BlockNote's JSON writes it. */
export type Inline = { type: string; text?: string; content?: Inline[]; [key: string]: unknown };

/** A run of inline content, or a medium's number. */
type Piece = { readonly words: Inline[] } | { readonly medium: number };

/**
 * Splits inline content at its markers.
 * @param content - The inline content.
 * @returns The runs of words and the media between them, in order; the
 *   first and the last are runs, possibly empty.
 */
function splitAtMarkers(content: readonly Inline[]): Piece[] {
  const pieces: Piece[] = [{ words: [] }];
  /**
   * The run being filled.
   * @returns It.
   */
  const current = (): Inline[] => (pieces[pieces.length - 1] as { words: Inline[] }).words;
  for (const item of content) {
    if (item.type === 'link' && Array.isArray(item.content)) {
      const inner = splitAtMarkers(item.content);
      inner.forEach((piece, index) => {
        if ('medium' in piece) {
          pieces.push(piece, { words: [] });
        } else if (piece.words.length > 0) {
          current().push({ ...item, content: piece.words });
        } else if (index === 0 && inner.length === 1) {
          current().push(item);
        }
      });
      continue;
    }
    if (typeof item.text !== 'string') {
      current().push(item);
      continue;
    }
    let last = 0;
    for (const match of item.text.matchAll(MARKER)) {
      const before = item.text.slice(last, match.index);
      if (before !== '') current().push({ ...item, text: before });
      pieces.push({ medium: Number(match[1]) }, { words: [] });
      last = match.index! + match[0].length;
    }
    const after = item.text.slice(last);
    if (after !== '' || last === 0) current().push({ ...item, text: after });
  }
  return pieces;
}

/**
 * The plain text of inline content.
 * @param content - The content.
 * @returns Its words.
 */
function textOf(content: readonly Inline[]): string {
  return content.map((item) => (typeof item.text === 'string' ? item.text : textOf(item.content ?? []))).join('');
}

/**
 * Inline content with white space taken off one end.
 * @param content - The content.
 * @param end - Which end.
 * @param pattern - What to take off that end.
 * @returns The content.
 */
function trimEnd(content: readonly Inline[], end: 'start' | 'end', pattern: RegExp): Inline[] {
  const items = [...content];
  while (items.length > 0) {
    const index = end === 'start' ? 0 : items.length - 1;
    const item = items[index]!;
    if (typeof item.text !== 'string') {
      if (item.type !== 'link' || !Array.isArray(item.content)) break;
      const inner = trimEnd(item.content, end, pattern);
      if (inner.length === 0) {
        items.splice(index, 1);
        continue;
      }
      items[index] = { ...item, content: inner };
      break;
    }
    const text = item.text.replace(pattern, '');
    if (text === '') {
      items.splice(index, 1);
      continue;
    }
    items[index] = { ...item, text };
    break;
  }
  return items;
}

/** List item block types, whose media go under the item. */
const LIST_ITEMS = new Set(['bulletListItem', 'numberedListItem', 'checkListItem']);

/**
 * The media blocks markers stand for, each found once.
 * @param indices - The numbers.
 * @param media - The media read.
 * @param found - Collects the numbers found.
 * @param quoted - Whether the line they stood in is quoted.
 * @returns The blocks.
 */
function mediaBlocks(indices: readonly number[], media: readonly MarkedMedium[], found: Set<number>, quoted: boolean): ReadBlock[] {
  return indices.flatMap((index) => {
    const medium = media[index];
    if (medium === undefined || found.has(index)) return [];
    found.add(index);
    return [{ type: medium.type, props: quoted ? { ...medium.props, [QUOTED]: true } : medium.props }];
  });
}

/**
 * The halves of a run of words a marker cut, its cut edges cleaned: in a code
 * block one line break next to the marker goes, with the line the medium had
 * to itself; elsewhere the white space and line breaks at the cut.
 * @param words - The run.
 * @param code - Whether it is code.
 * @param after - Whether a marker is after this run.
 * @param before - Whether a marker is before this run.
 * @returns The run, cleaned.
 */
function cleanCut(words: readonly Inline[], code: boolean, after: boolean, before: boolean): Inline[] {
  let out = [...words];
  if (!code) {
    if (after) out = trimEnd(out, 'end', /\s+$/);
    if (before) out = trimEnd(out, 'start', /^\s+/);
    return out;
  }
  if (after) {
    const text = textOf(out);
    const lineBefore = text.slice(text.lastIndexOf('\n') + 1);
    out = trimEnd(out, 'end', lineBefore.trim() === '' ? /\n?[ \t]*$/ : /^$/);
  }
  if (before) {
    const text = textOf(out);
    const end = text.indexOf('\n');
    const lineAfter = end < 0 ? text : text.slice(0, end);
    out = trimEnd(out, 'start', lineAfter.trim() === '' ? /^[ \t]*\n?/ : /^$/);
  }
  return out;
}

/**
 * Blocks with their markers put back as media: a list item keeps the words
 * before its first marker and takes the media and the rest as its first
 * children; any other block of words splits at each marker, its halves
 * keeping its type.
 * @param blocks - The blocks read.
 * @param media - The media, by marker number.
 * @param found - Collects the marker numbers found.
 * @returns The blocks.
 */
function placeMarkers(blocks: readonly ReadBlock[], media: readonly MarkedMedium[], found: Set<number>): ReadBlock[] {
  return blocks.flatMap((block): ReadBlock[] => {
    const children = placeMarkers(block.children ?? [], media, found);
    if (!Array.isArray(block.content)) return [{ ...block, children }];
    const pieces = splitAtMarkers(block.content as Inline[]);
    if (pieces.length === 1) return [{ ...block, children }];
    const code = block.type === 'codeBlock';
    // A medium and a list item's later words are lines of the quote their block is in.
    const quoted = block.props?.[QUOTED] === true;
    const runs = pieces.map((piece, index) =>
      'medium' in piece ? piece : { words: cleanCut(piece.words, code, index < pieces.length - 1, index > 0) },
    );
    /**
     * Whether a piece is words that are not all white space.
     * @param piece - The piece.
     * @returns True when it has words.
     */
    const hasWords = (piece: Piece): boolean => 'words' in piece && textOf(piece.words).trim() !== '';
    if (LIST_ITEMS.has(block.type)) {
      const [front, ...rest] = runs;
      const nested = rest.flatMap((piece): ReadBlock[] =>
        'medium' in piece
          ? mediaBlocks([piece.medium], media, found, quoted)
          : hasWords(piece)
            ? [{ type: 'paragraph', props: quoted ? { [QUOTED]: true } : {}, content: piece.words }]
            : [],
      );
      return [{ ...block, content: (front as { words: Inline[] }).words, children: [...nested, ...children] }];
    }
    const out: ReadBlock[] = [];
    for (const piece of runs) {
      if ('medium' in piece) out.push(...mediaBlocks([piece.medium], media, found, quoted));
      else if (hasWords(piece)) out.push({ ...block, content: piece.words, children: [] });
    }
    if (children.length > 0) {
      const kept = out.findLastIndex((b) => !isMediaBlockType(b.type));
      if (kept >= 0) out[kept] = { ...out[kept]!, children };
      else out.push(...children);
    }
    return out;
  });
}

/**
 * Blocks without the line break that closes a line's words: a `<br>` ending
 * a block draws no line of its own, so `<p><br></p>` is an empty line, as
 * ProseMirror parses it. Code keeps every line break.
 * @param blocks - The blocks.
 * @returns The blocks.
 */
function withoutClosingBreak(blocks: readonly ReadBlock[]): ReadBlock[] {
  return blocks.map((block) => {
    const children = withoutClosingBreak(block.children ?? []);
    if (block.type === 'codeBlock' || !Array.isArray(block.content)) return { ...block, children };
    const content = [...(block.content as Inline[])];
    const last = content[content.length - 1];
    if (typeof last?.text === 'string' && last.text.endsWith('\n')) {
      if (last.text === '\n') content.pop();
      else content[content.length - 1] = { ...last, text: last.text.slice(0, -1) };
    }
    return { ...block, content, children };
  });
}

/**
 * HTML parsed in a document of its own, which has no browsing context: its
 * images do not load and their handlers never run, as ProseMirror parses a
 * paste (`detachedDoc`).
 * @param html - The HTML.
 * @returns Its body.
 */
function inertBody(html: string): HTMLElement {
  return new DOMParser().parseFromString(html, 'text/html').body;
}

/** Elements that read as blocks of their own; anything else inside a quote is part of a line. */
const BLOCK_ELEMENTS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIGURE', 'FOOTER', 'H1', 'H2', 'H3',
  'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'UL',
]);

/** Blocks that take the quote, as BlockNote reads `data-quoted` on them. */
const QUOTABLE = 'p, h1, h2, h3, h4, h5, h6, li, pre, hr, table';

/**
 * The words written straight into an element, each run between its blocks
 * put in a paragraph of its own, so a quote's loose words read as a line.
 * @param element - A quote or a table cell.
 */
function wrapLooseWords(element: Element): void {
  let run: Node[] = [];
  /**
   * Puts the run gathered so far in a paragraph, unless it is only white space.
   * @param before - The block the paragraph goes in front of, or null for the end.
   */
  const close = (before: Node | null): void => {
    if (run.some((node) => node.nodeType !== Node.TEXT_NODE || node.textContent!.trim() !== '')) {
      const line = element.ownerDocument.createElement('p');
      line.append(...run);
      element.insertBefore(line, before);
    }
    run = [];
  };
  for (const node of [...element.childNodes]) {
    if (node.nodeType === Node.ELEMENT_NODE && BLOCK_ELEMENTS.has((node as Element).tagName)) close(node);
    else run.push(node);
  }
  close(null);
}

/** Whether HTML holds a quote. */
const HAS_QUOTE = /<blockquote[\s>]/i;

/**
 * Outside HTML said the way our blocks say it. A quote here is `quoted` on
 * each block rather than a container (the `quote` block is left out of the
 * schema), so every block inside a `<blockquote>` is marked and the container
 * dropped; a quote nested in a quote is one level of quote, the only one there
 * is. A line at the left of the screen is marked so where its words read right
 * to left (`document-line-sides.ts`). The comments around the page come back with it:
 * Notion's `notionvc` one, ahead of `<html>`, is what tells BlockNote to keep
 * its line breaks.
 * @param html - The pasted HTML.
 * @returns It, its quotes and alignments as our props.
 */
function asOurProps(html: string): string {
  const page = new DOMParser().parseFromString(html, 'text/html');
  markScreenLeft(page.body);
  for (const quote of [...page.body.querySelectorAll('blockquote')].reverse()) {
    for (const cell of [quote, ...quote.querySelectorAll('td, th')]) wrapLooseWords(cell);
    for (const block of quote.querySelectorAll(QUOTABLE)) block.setAttribute('data-quoted', 'true');
    quote.replaceWith(...quote.childNodes);
  }
  return [...page.childNodes]
    .map((node) => (node instanceof Comment ? `<!--${node.data}-->` : node instanceof Element ? node.outerHTML : ''))
    .join('');
}

/**
 * Blocks read from outside HTML with the words BlockNote's own paste puts in:
 * read, written as BlockNote's HTML and read again (`pasteHTML`), the second
 * read giving each run of white space as the one space a page shows. The
 * first read keeps every space of the words (`preserveWhitespace`), and
 * Notion's line breaks come out of it as line breaks. Quotes and
 * alignments are said our way first (`asOurProps`).
 * @param reader - The editor.
 * @param html - The HTML.
 * @returns The blocks.
 */
function pastedBlocks(reader: BlockReader, html: string): ReadBlock[] {
  const read = HAS_QUOTE.test(html) || HAS_ALIGNMENT.test(html) ? asOurProps(html) : html;
  return reader.tryParseHTMLToBlocks(reader.blocksToFullHTML(reader.tryParseHTMLToBlocks(read) as never)) as ReadBlock[];
}

/**
 * Outside HTML read into blocks by markers (§5.4.2).
 * @param reader - The editor.
 * @param html - The HTML.
 * @param lands - Whether a medium at an address lands.
 * @returns The blocks and how many media were left out.
 */
function readByMarkers(reader: BlockReader, html: string, lands: (url: string) => boolean): { blocks: ReadBlock[]; lost: number } {
  const body = inertBody(html);
  evenTables(body);
  fillAddresses(body, lands);
  const { media, lost } = markMedia(body, lands);
  const found = new Set<number>();
  const blocks = placeMarkers(withoutClosingBreak(pastedBlocks(reader, body.innerHTML)), media, found);
  return { blocks, lost: lost + media.length - found.size };
}

/**
 * The language VS Code says copied code is in, or null when the data names
 * none (a copy too large to highlight writes `"mode": null`) or is broken,
 * where BlockNote's own `handleVSCodePaste` would throw.
 * @param data - The `vscode-editor-data` format's text.
 * @returns The language, or null.
 */
function editorLanguage(data: string): string | null {
  try {
    const mode = (JSON.parse(data) as { mode?: unknown } | null)?.mode;
    return typeof mode === 'string' && mode !== '' ? mode : null;
  } catch {
    return null;
  }
}

/**
 * HTML escaped as text.
 * @param text - The text.
 * @returns The HTML.
 */
export function escapeHTML(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** A clipboard or a drag, as a paste or a drop hands it. */
export type Transfer = Pick<DataTransfer, 'types' | 'getData'>;

/**
 * A transfer holding one format, for content read from somewhere other than a paste.
 * @param format - The format.
 * @param data - What it holds.
 * @returns The transfer.
 */
export function transferOf(format: string, data: string): Transfer {
  return { types: [format], getData: (asked: string) => (asked === format ? data : '') };
}

/**
 * Blocks as content.
 * @param blocks - The blocks.
 * @returns The source.
 */
function blocksOf(blocks: readonly ReadBlock[]): Source {
  return { kind: 'blocks', blocks };
}

/**
 * Reads what a paste or a drop carries (§5.4.1): the body's own copy or drag
 * as the slice it holds, an editor's code as one code block, Markdown, HTML
 * with media and plain text by markers, and any other HTML with its tables
 * evened. Where it goes is `putContent`'s to settle.
 * @param reader - The editor.
 * @param data - The clipboard or the drag.
 * @param lands - Whether a medium at an address lands.
 * @returns The content, the media left out reading it and the plain text a code block takes as it is.
 */
export function readTransfer(reader: BlockReader, data: Transfer, lands: (url: string) => boolean): Read {
  const plain = data.getData('text/plain');
  const html = data.types.includes('text/html') ? data.getData('text/html') : '';
  // A drag out of a body carries as its HTML the slice a copy of it writes as
  // `blocknote/html`: both are ProseMirror's clipboard serialisation.
  const slice = data.types.includes('blocknote/html') ? data.getData('blocknote/html') : PM_SLICE.test(html) && BODY_BLOCKS.test(html) ? html : null;
  if (slice !== null) {
    return { source: { kind: 'slice', slice: readClipboardSlice(reader.pmSchema, slice, plain), parsed: true }, lost: 0, plain: null };
  }
  const plainOnly = html === '' && plain !== '' ? plain : null;
  const mode = data.types.includes('vscode-editor-data') ? editorLanguage(data.getData('vscode-editor-data')) : null;
  if (mode !== null && plain !== '') {
    const code = `<pre><code class="language-${escapeHTML(mode)}">${escapeHTML(plain.replace(/\r\n?/g, '\n'))}</code></pre>`;
    return { source: blocksOf(reader.tryParseHTMLToBlocks(code) as ReadBlock[]), lost: 0, plain: plainOnly };
  }
  const markdown = data.types.includes('text/markdown');
  const withMedia = HTML_MEDIA.test(html);
  const codeText = !withMedia && plain !== '' ? plain : null;
  // A chat reply's copy carries its formulas as `data-math*` elements, and its
  // plain text (a block formula's `$$` lines) reads as Markdown: the HTML holds
  // the reply's structure, so it is the one read. So does our own copy's, kept
  // by a browser that drops our format, whose plain text has the words unescaped.
  if (!markdown && !withMedia && html !== '' && (html.includes(OWN_COPY) || !isMarkdown(plain) || FORMULA_COPY.test(html))) {
    return { source: blocksOf(pastedBlocks(reader, evenPastedTables(html))), lost: 0, plain: null, codeText };
  }
  if (!markdown && plain === '' && html === '') return { source: blocksOf([]), lost: 0, plain: null };
  const source = markdown ? formulaMarkdownToHTML(data.getData('text/markdown')) : withMedia ? html : formulaMarkdownToHTML(plain);
  const { blocks, lost } = readByMarkers(reader, source, lands);
  return { source: blocksOf(blocks), lost, plain: plainOnly, codeText };
}
