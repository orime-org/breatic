// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Decoding the words of a text file the user picked, the way a browser
 * decodes a page that does not say how it is encoded (WHATWG HTML,
 * "determining the character encoding"): a byte order mark first, then the
 * charset an HTML file declares, then UTF-8 when the bytes are valid UTF-8,
 * and otherwise the encoding the interface language's users most often wrote
 * their files in.
 */

/** The fallback encoding the HTML standard suggests for each interface language. */
const FALLBACK_BY_LOCALE: Readonly<Record<string, string>> = {
  'zh-CN': 'gb18030',
  'zh-TW': 'big5',
  ja: 'shift_jis',
  ko: 'euc-kr',
  ar: 'windows-1256',
  ru: 'windows-1251',
  uk: 'windows-1251',
  tr: 'windows-1254',
  th: 'windows-874',
};

/** What an HTML file declares as its charset, in the bytes before its body. */
const META_CHARSET = /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i;

/** How far into an HTML file its charset is looked for, as a browser's prescan does. */
const PRESCAN_BYTES = 1024;

/**
 * The encoding a file without a stated encoding is read in under an interface language.
 * @param locale - The interface language.
 * @returns The encoding label.
 */
export function fallbackEncodingFor(locale: string): string {
  return FALLBACK_BY_LOCALE[locale] ?? 'windows-1252';
}

/**
 * The encoding a byte order mark names.
 * @param bytes - The file.
 * @returns The encoding, or null without a mark.
 */
function bomEncoding(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return null;
}

/**
 * A decoder for a label, or null when the label names no encoding the browser knows.
 * @param label - The label.
 * @returns The decoder.
 */
function decoderFor(label: string): TextDecoder | null {
  try {
    return new TextDecoder(label);
  } catch {
    return null;
  }
}

/**
 * The words of a text file.
 * @param bytes - The file.
 * @param options - How to read it.
 * @param options.fallback - The encoding for bytes that are not UTF-8 and say nothing of their encoding.
 * @param options.html - Whether the file is HTML, whose own charset declaration is then honoured.
 * @returns The words.
 */
export function decodeText(bytes: Uint8Array, options: { fallback: string; html?: boolean }): string {
  const bom = bomEncoding(bytes);
  if (bom !== null) return new TextDecoder(bom).decode(bytes);
  if (options.html === true) {
    const head = new TextDecoder('windows-1252').decode(bytes.subarray(0, PRESCAN_BYTES));
    const declared = META_CHARSET.exec(head)?.[1];
    const decoder = declared === undefined ? null : decoderFor(declared);
    if (decoder !== null) return decoder.decode(bytes);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return (decoderFor(options.fallback) ?? new TextDecoder('windows-1252')).decode(bytes);
  }
}
