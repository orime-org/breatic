// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reading a file the user opens into a Document (inner#2351 design §4): in the
 * user's own browser, the way the canvas reads a dropped file
 * (`spaces/canvas/text-extract.ts`), into the clipboard-shaped transfer a
 * paste is read from, so `readTransfer` turns it into blocks by the paste's
 * own rules. A PDF gives its words in paragraphs; a Word file the HTML mammoth
 * writes, its pictures inside it; Markdown and HTML go as they are; a text
 * file goes as paragraphs, so it is never read as Markdown.
 */

import { decodeText, fallbackEncodingFor } from '@web/lib/text-decode';
import { loadPdf } from '@web/spaces/canvas/text-extract';
import { escapeHTML, type Transfer } from '@web/spaces/document/document-paste-read';

/** The kinds of file a Document opens. */
export type OpenKind = 'pdf' | 'docx' | 'markdown' | 'html' | 'text';

/** Office Open XML Word document MIME (.docx). */
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** Each kind by file extension. */
const BY_EXTENSION: Readonly<Record<string, OpenKind>> = {
  pdf: 'pdf',
  docx: 'docx',
  md: 'markdown',
  markdown: 'markdown',
  html: 'html',
  htm: 'html',
  txt: 'text',
};

/** Each kind by MIME type, for a file whose name has no extension. */
const BY_MIME: Readonly<Record<string, OpenKind>> = {
  'application/pdf': 'pdf',
  [DOCX_MIME]: 'docx',
  'text/markdown': 'markdown',
  'text/x-markdown': 'markdown',
  'text/html': 'html',
  'text/plain': 'text',
};

/** What the file picker offers. */
export const OPEN_ACCEPT = [...Object.keys(BY_EXTENSION).map((ext) => `.${ext}`), ...Object.keys(BY_MIME)].join(',');

/**
 * Which kind of file this is, by its extension first and its MIME type after.
 * @param file - The file's name and type.
 * @returns The kind, or null for a file a Document does not open.
 */
export function openKindOf(file: Pick<File, 'name' | 'type'>): OpenKind | null {
  const dot = file.name.lastIndexOf('.');
  if (dot > 0) return BY_EXTENSION[file.name.slice(dot + 1).toLowerCase()] ?? null;
  return BY_MIME[file.type] ?? null;
}

/** A run of text as pdf.js's `getTextContent` reports it. */
export interface PdfTextItem {
  readonly str: string;
  readonly hasEOL: boolean;
  readonly height: number;
  readonly transform: readonly number[];
}

/** A character of the scripts written without spaces between words. */
const UNSPACED = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uff00-\uffef]/;

/**
 * Two lines of one paragraph joined: with no space between characters of
 * scripts written without spaces, with one space otherwise.
 * @param before - The text so far.
 * @param after - The next line.
 * @returns The joined text.
 */
function joinLines(before: string, after: string): string {
  if (before === '') return after;
  return UNSPACED.test(before.slice(-1)) && UNSPACED.test(after.charAt(0)) ? `${before}${after}` : `${before} ${after}`;
}

/** How much wider than a line the gap between two lines must be to part paragraphs. */
const PARAGRAPH_GAP = 1.6;

/**
 * The paragraphs of a PDF's pages: a paragraph ends at a blank line, where the
 * gap down to the next line is wider than a line, and at the end of a page.
 * @param pages - Each page's text runs.
 * @returns The paragraphs, in reading order.
 */
export function pdfParagraphsOf(pages: readonly (readonly PdfTextItem[])[]): string[] {
  const paragraphs: string[] = [];
  for (const items of pages) {
    let paragraph = '';
    let line = '';
    let lastY: number | null = null;
    let lastHeight = 0;
    /** Ends the paragraph being gathered. */
    const end = (): void => {
      if (paragraph !== '') paragraphs.push(paragraph);
      paragraph = '';
    };
    for (const item of items) {
      const y = item.transform[5] ?? 0;
      if (line === '' && lastY !== null && Math.abs(lastY - y) > lastHeight * PARAGRAPH_GAP) end();
      line += item.str;
      if (!item.hasEOL) continue;
      const words = line.trim();
      if (words === '') end();
      else paragraph = joinLines(paragraph, words);
      line = '';
      lastY = y;
      lastHeight = item.height > 0 ? item.height : lastHeight;
    }
    if (line.trim() !== '') paragraph = joinLines(paragraph, line.trim());
    end();
  }
  return paragraphs;
}

/** The parsers behind the two binary kinds, injected so tests need no real libraries. */
export interface OpenReaders {
  /** A PDF's paragraphs. */
  pdfParagraphs(buffer: ArrayBuffer): Promise<string[]>;
  /** A Word file as HTML, its pictures inside it as `data:` addresses. */
  docxHtml(buffer: ArrayBuffer): Promise<string>;
}

/**
 * A PDF's paragraphs, read with pdf.js.
 * @param buffer - The PDF file bytes.
 * @returns The paragraphs.
 * @throws {Error} When pdf.js cannot open it.
 */
async function readPdfParagraphs(buffer: ArrayBuffer): Promise<string[]> {
  const doc = await loadPdf(buffer);
  const pages: PdfTextItem[][] = [];
  for (let i = 1; i <= doc.numPages; i += 1) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(content.items.filter((item): item is typeof item & PdfTextItem => 'str' in item));
  }
  return pdfParagraphsOf(pages);
}

/**
 * A Word file as HTML, with mammoth, which writes its pictures as `data:` addresses.
 * @param buffer - The .docx file bytes.
 * @returns The HTML.
 * @throws {Error} When mammoth cannot read it.
 */
async function readDocxHtml(buffer: ArrayBuffer): Promise<string> {
  const mammoth = await import('mammoth');
  return (await mammoth.convertToHtml({ arrayBuffer: buffer })).value;
}

/** The real parsers, each loading its library on demand. */
export const defaultOpenReaders: OpenReaders = { pdfParagraphs: readPdfParagraphs, docxHtml: readDocxHtml };

/** What reading a file came to. */
export type OpenRead =
  | { readonly ok: true; readonly transfer: Transfer }
  | { readonly ok: false; readonly reason: 'unsupported' | 'empty' | 'unreadable' };

/**
 * A transfer holding one format.
 * @param format - The format.
 * @param data - What it holds.
 * @returns The transfer.
 */
function transferOf(format: string, data: string): Transfer {
  return { types: [format], getData: (asked: string) => (asked === format ? data : '') };
}

/**
 * Paragraphs as HTML.
 * @param paragraphs - Each paragraph's lines.
 * @returns One `<p>` per paragraph, its lines parted by `<br>`.
 */
function paragraphsHtml(paragraphs: readonly (readonly string[])[]): string {
  return paragraphs.map((lines) => `<p>${lines.map(escapeHTML).join('<br>')}</p>`).join('');
}

/**
 * Whether HTML holds any words or a picture.
 * @param html - The HTML.
 * @returns Whether it holds something.
 */
function htmlHoldsSomething(html: string): boolean {
  return /<img\b/i.test(html) || html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim() !== '';
}

/**
 * The words and pictures a file holds, as a transfer a paste is read from.
 * @param file - The file the user picked.
 * @param locale - The interface language, whose usual encoding reads text not written in UTF-8.
 * @param readers - The PDF and Word parsers.
 * @returns The transfer, or why there is none.
 */
export async function readOpenFile(file: File, locale: string, readers: OpenReaders = defaultOpenReaders): Promise<OpenRead> {
  const kind = openKindOf(file);
  if (kind === null) return { ok: false, reason: 'unsupported' };
  try {
    const buffer = await file.arrayBuffer();
    const fallback = fallbackEncodingFor(locale);
    if (kind === 'pdf') {
      const paragraphs = (await readers.pdfParagraphs(buffer)).filter((paragraph) => paragraph.trim() !== '');
      if (paragraphs.length === 0) return { ok: false, reason: 'empty' };
      return { ok: true, transfer: transferOf('text/html', paragraphsHtml(paragraphs.map((paragraph) => [paragraph]))) };
    }
    if (kind === 'docx' || kind === 'html') {
      const html = kind === 'docx' ? await readers.docxHtml(buffer) : decodeText(new Uint8Array(buffer), { fallback, html: true });
      return htmlHoldsSomething(html) ? { ok: true, transfer: transferOf('text/html', html) } : { ok: false, reason: 'empty' };
    }
    const text = decodeText(new Uint8Array(buffer), { fallback }).replace(/\r\n?/g, '\n');
    if (text.trim() === '') return { ok: false, reason: 'empty' };
    if (kind === 'markdown') return { ok: true, transfer: transferOf('text/markdown', text) };
    const paragraphs = text.split(/\n[ \t]*\n/).map((paragraph) => paragraph.replace(/^\n+|\n+$/g, '')).filter((paragraph) => paragraph.trim() !== '');
    return { ok: true, transfer: transferOf('text/html', paragraphsHtml(paragraphs.map((paragraph) => paragraph.split('\n')))) };
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
}
