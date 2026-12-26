// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2351 — reading a file the user opens into a Document: which files are
 * taken, how their words are decoded, and the clipboard-shaped transfer each
 * one is read as, the way a paste is read.
 */

import { describe, it, expect, vi } from 'vitest';

import { decodeText, fallbackEncodingFor } from '@web/lib/text-decode';
import { OPEN_ACCEPT, openKindOf, pdfParagraphsOf, readOpenFile, type OpenReaders, type PdfTextItem } from '@web/spaces/document/document-open-read';

/**
 * Readers that must not be reached.
 * @returns Spies that fail the case when called.
 */
function noReaders(): OpenReaders {
  return {
    pdfParagraphs: vi.fn(() => Promise.reject(new Error('pdf reader reached'))),
    docxHtml: vi.fn(() => Promise.reject(new Error('docx reader reached'))),
  };
}

/**
 * A file of these bytes.
 * @param bytes - Its content.
 * @param name - Its name.
 * @param type - Its MIME type.
 * @returns The file.
 */
function fileOf(bytes: Uint8Array | string, name: string, type = ''): File {
  return new File([bytes], name, { type });
}

/** "中文" in GBK, which is not valid UTF-8. */
const GBK_ZHONGWEN = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]);
/** "日本" in Shift_JIS. */
const SJIS_NIHON = new Uint8Array([0x93, 0xfa, 0x96, 0x7b]);
/** "中文" in Big5. */
const BIG5_ZHONGWEN = new Uint8Array([0xa4, 0xa4, 0xa4, 0xe5]);

describe('openKindOf', () => {
  it.each([
    ['script.pdf', '', 'pdf'],
    ['Script.PDF', '', 'pdf'],
    ['draft.docx', '', 'docx'],
    ['notes.md', '', 'markdown'],
    ['notes.markdown', '', 'markdown'],
    ['page.html', '', 'html'],
    ['page.htm', '', 'html'],
    ['log.txt', '', 'text'],
  ] as const)('reads %s (%s) as %s', (name, type, kind) => {
    expect(openKindOf(fileOf('', name, type))).toBe(kind);
  });

  it.each([['old.doc'], ['poster.jpg'], ['sheet.xlsx'], ['notes.text'], ['page.shtml'], ['noext']])('takes no %s', (name) => {
    expect(openKindOf(fileOf('', name))).toBeNull();
  });

  it('goes by the extension alone, whatever type the browser reports', () => {
    expect(openKindOf(fileOf('', 'noext', 'application/pdf'))).toBeNull();
    expect(openKindOf(fileOf('', 'notes.log', 'text/plain'))).toBeNull();
  });

  it('offers exactly the five kinds in the file picker, by extension', () => {
    expect(OPEN_ACCEPT.split(',').sort()).toEqual(['.docx', '.htm', '.html', '.markdown', '.md', '.pdf', '.txt']);
  });
});

describe('fallbackEncodingFor', () => {
  it.each([
    ['zh-CN', 'gb18030'],
    ['zh-TW', 'big5'],
    ['ja', 'shift_jis'],
    ['ko', 'euc-kr'],
    ['en', 'windows-1252'],
    ['es', 'windows-1252'],
    ['pt-BR', 'windows-1252'],
    ['de', 'windows-1252'],
    ['fr', 'windows-1252'],
    ['ar', 'windows-1256'],
    ['ru', 'windows-1251'],
    ['uk', 'windows-1251'],
    ['tr', 'windows-1254'],
    ['th', 'windows-874'],
  ] as const)('gives %s the default the HTML standard names: %s', (locale, encoding) => {
    expect(fallbackEncodingFor(locale)).toBe(encoding);
  });
});

describe('decodeText', () => {
  it('reads UTF-8', () => {
    expect(decodeText(new TextEncoder().encode('中文 text'), { fallback: 'windows-1252' })).toBe('中文 text');
  });

  it('follows a byte order mark over the fallback', () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0x2d, 0x4e, 0x87, 0x65]);
    expect(decodeText(bytes, { fallback: 'gb18030' })).toBe('中文');
  });

  it.each([
    [GBK_ZHONGWEN, 'gb18030', '中文'],
    [SJIS_NIHON, 'shift_jis', '日本'],
    [BIG5_ZHONGWEN, 'big5', '中文'],
  ] as const)('falls back to the interface language\'s encoding when the bytes are not UTF-8 (%#)', (bytes, fallback, text) => {
    expect(decodeText(bytes, { fallback })).toBe(text);
  });

  // Each as a Windows program saved it before UTF-8, which none of them is valid in.
  it.each([
    ['fr', [0x9c, 0x75, 0x76, 0x72, 0x65], 'œuvre'],
    ['ar', [0xd3, 0xe1, 0xc7, 0xe3], 'سلام'],
    ['ru', [0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2], 'Привет'],
    ['uk', [0xaf, 0xe6, 0xe0, 0xea], 'Їжак'],
    ['tr', [0xfd, 0xfe, 0xfd, 0xf0], 'ışığ'],
    ['th', [0xe4, 0xb7, 0xc2], 'ไทย'],
  ] as const)('reads a file with no stated encoding as a user of %s saved it', (locale, bytes, text) => {
    expect(decodeText(new Uint8Array(bytes), { fallback: fallbackEncodingFor(locale) })).toBe(text);
  });

  it('follows the charset an HTML file declares', () => {
    const head = new TextEncoder().encode('<html><head><meta charset="gbk"></head><body><p>');
    const tail = new TextEncoder().encode('</p></body></html>');
    const bytes = new Uint8Array([...head, ...GBK_ZHONGWEN, ...tail]);
    expect(decodeText(bytes, { fallback: 'windows-1252', html: true })).toContain('<p>中文</p>');
  });
});

describe('readOpenFile', () => {
  it('reads a text file as paragraphs split on blank lines, line breaks kept and markup escaped', async () => {
    const read = await readOpenFile(fileOf('first line\nsecond line\n\n<b>not bold</b>', 'a.txt', 'text/plain'), 'en', noReaders());

    expect(read).toMatchObject({ ok: true });
    if (!read.ok) return;
    expect(read.transfer.types).toEqual(['text/html']);
    expect(read.transfer.getData('text/html')).toBe('<p>first line<br>second line</p><p>&lt;b&gt;not bold&lt;/b&gt;</p>');
  });

  it('decodes a GBK text file under a Chinese interface', async () => {
    const read = await readOpenFile(fileOf(GBK_ZHONGWEN, 'a.txt', 'text/plain'), 'zh-CN', noReaders());

    expect(read.ok && read.transfer.getData('text/html')).toBe('<p>中文</p>');
  });

  it('hands Markdown over as Markdown', async () => {
    const read = await readOpenFile(fileOf('# Title\n\n- one', 'a.md'), 'en', noReaders());

    expect(read.ok && read.transfer.types).toEqual(['text/markdown']);
    expect(read.ok && read.transfer.getData('text/markdown')).toBe('# Title\n\n- one');
  });

  it('hands HTML over as HTML', async () => {
    const read = await readOpenFile(fileOf('<h1>Title</h1>', 'a.html', 'text/html'), 'en', noReaders());

    expect(read.ok && read.transfer.types).toEqual(['text/html']);
    expect(read.ok && read.transfer.getData('text/html')).toBe('<h1>Title</h1>');
  });

  it('hands a Word file over as the HTML its reader writes', async () => {
    const readers = noReaders();
    readers.docxHtml = vi.fn(() => Promise.resolve('<h1>Scene</h1><p><img src="data:image/png;base64,AA=="></p>'));

    const read = await readOpenFile(fileOf('PK', 'a.docx'), 'en', readers);

    expect(readers.docxHtml).toHaveBeenCalledTimes(1);
    expect(read.ok && read.transfer.getData('text/html')).toBe('<h1>Scene</h1><p><img src="data:image/png;base64,AA=="></p>');
  });

  it('hands a PDF over as one paragraph per paragraph its reader finds, escaped', async () => {
    const readers = noReaders();
    readers.pdfParagraphs = vi.fn(() => Promise.resolve(['Chapter 1', 'a < b']));

    const read = await readOpenFile(fileOf('%PDF', 'a.pdf'), 'en', readers);

    expect(read.ok && read.transfer.getData('text/html')).toBe('<p>Chapter 1</p><p>a &lt; b</p>');
  });

  // Whether what was read holds anything is judged on the blocks it reads
  // into (use-document-open), the one place a picture left out is known.
  it.each([
    ['a text file of blanks', () => fileOf('  \n\n ', 'a.txt'), noReaders()],
    ['a PDF with no words (a scan)', () => fileOf('%PDF', 'a.pdf'), { ...noReaders(), pdfParagraphs: () => Promise.resolve([]) }],
    ['a Word file with no words or pictures', () => fileOf('PK', 'a.docx'), { ...noReaders(), docxHtml: () => Promise.resolve('<p></p>') }],
  ] as const)('hands %s over for the body to judge', async (_label, make, readers) => {
    expect(await readOpenFile(make(), 'en', readers)).toMatchObject({ ok: true });
  });

  it('says a file its reader cannot open (damaged or with a password) is unreadable', async () => {
    const readers = { ...noReaders(), pdfParagraphs: () => Promise.reject(new Error('PasswordException')) };

    expect(await readOpenFile(fileOf('%PDF', 'a.pdf'), 'en', readers)).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('turns away a kind it does not read, without reading it', async () => {
    expect(await readOpenFile(fileOf('x', 'poster.jpg', 'image/jpeg'), 'en', noReaders())).toEqual({ ok: false, reason: 'unsupported' });
  });
});

describe('pdfParagraphsOf', () => {
  /**
   * A run of text as pdf.js reports it.
   * @param str - Its text.
   * @param y - Its baseline, from the bottom of the page.
   * @param hasEOL - Whether a line ends after it.
   * @returns The item.
   */
  const run = (str: string, y: number, hasEOL = true): PdfTextItem => ({ str, hasEOL, height: 10, transform: [10, 0, 0, 10, 72, y] });

  it('joins the lines of a paragraph and starts a new one after a blank line', () => {
    expect(pdfParagraphsOf([[run('The rain came', 700), run('early that year.', 688), run('', 676), run('She left.', 664)]]))
      .toEqual(['The rain came early that year.', 'She left.']);
  });

  it('starts a new paragraph where the gap between lines is wider than a line', () => {
    expect(pdfParagraphsOf([[run('Chapter 1', 700), run('It rained.', 660)]])).toEqual(['Chapter 1', 'It rained.']);
  });

  it('joins Chinese lines with no space', () => {
    expect(pdfParagraphsOf([[run('那年的雨季', 700), run('来得很早。', 688)]])).toEqual(['那年的雨季来得很早。']);
  });

  it('joins Thai lines with no space, and parts them from a Latin word as Chinese is parted (inner#2466)', () => {
    expect(pdfParagraphsOf([[run('วันนี้อากาศดีมากเราจะไปเที่ยว', 700), run('ทะเลกับเพื่อน', 688)]])).toEqual(['วันนี้อากาศดีมากเราจะไปเที่ยวทะเลกับเพื่อน']);
    // A line that ends or starts with a mark written above or below its letter.
    expect(pdfParagraphsOf([[run('เรากลับมาที่นี่', 700), run('เมื่อปีที่แล้ว', 688)]])).toEqual(['เรากลับมาที่นี่เมื่อปีที่แล้ว']);
    expect(pdfParagraphsOf([[run('เราใช้', 700), run('Breatic', 688), run('ทุกวัน', 676)]])).toEqual(['เราใช้ Breatic ทุกวัน']);
    expect(pdfParagraphsOf([[run('我们用', 700), run('Breatic', 688)]])).toEqual(['我们用 Breatic']);
  });

  it('keeps the space between Arabic lines, a script that spaces its words (inner#2466)', () => {
    expect(pdfParagraphsOf([[run('ذهبنا إلى', 700), run('البحر', 688)]])).toEqual(['ذهبنا إلى البحر']);
  });

  it('joins the runs of one line', () => {
    expect(pdfParagraphsOf([[run('Hello ', 700, false), run('world', 700)]])).toEqual(['Hello world']);
  });

  it('never carries a paragraph across pages', () => {
    expect(pdfParagraphsOf([[run('end of page one', 100)], [run('start of page two', 700)]])).toEqual(['end of page one', 'start of page two']);
  });

  it('finds no paragraph on pages with no words', () => {
    expect(pdfParagraphsOf([[], [run('  ', 700)]])).toEqual([]);
  });
});
