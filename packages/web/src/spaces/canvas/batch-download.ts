// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The selection toolbar's batch download (inner#2226): which selected nodes
 * become files, what each is called, and handing them to the browser — one
 * file as itself, several as zips built in the browser, split at the
 * configured size as Google Drive splits a multi-file download.
 *
 * A node offers what it is showing, as its own Download does
 * (`node-download.ts`); text nodes go in as their words, one `.txt` each.
 */

import { httpRequest, t } from '@breatic/shared';
import { downloadZip } from 'client-zip';

import { corsUrl } from '@web/lib/cors-url';
import { downloadAsset, saveBlob } from '@web/lib/download';
import { toast } from '@web/lib/toast';
import { assetsApi } from '@web/data/api/assets';
import { readingOrder } from '@web/spaces/canvas/lib/reading-order';
import type { ClipboardNode } from '@web/spaces/canvas/node-clipboard';
import { downloadableAsset } from '@web/spaces/canvas/node-download';
import { modalityName } from '@web/spaces/canvas/nodes/_shared/modality';
import { bodyText } from '@web/spaces/canvas/paste-addresses';

/** One file a download hands over, before it has its final name. */
export interface DownloadEntry {
  /** The name it takes, before the extension. */
  base: string;
  /** `.png` and the like, or empty when the address shows none. */
  extension: string;
  source: { kind: 'url'; url: string } | { kind: 'text'; text: string };
}

/** Extensions by the media type a file came back as. */
const TYPE_EXTENSION: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/ogg': '.ogg',
  'audio/aac': '.aac',
  'audio/mp4': '.m4a',
  'audio/flac': '.flac',
};

/**
 * The extension an address's path ends in.
 * @param url - The address.
 * @returns `.ext` lower-cased, or empty.
 */
function extensionOfUrl(url: string): string {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return '';
  }
  const match = /\.([a-z0-9]{1,8})$/i.exec(path.slice(path.lastIndexOf('/') + 1));
  return match === null ? '' : `.${match[1].toLowerCase()}`;
}

/**
 * The extension for the media type a file came back as.
 * @param contentType - The response's `Content-Type`, or null.
 * @returns `.ext`, or empty when the type is unknown.
 */
export function extensionForType(contentType: string | null): string {
  if (contentType === null) return '';
  return TYPE_EXTENSION[contentType.split(';')[0].trim().toLowerCase()] ?? '';
}

/**
 * A name with every character a file name cannot hold taken out.
 * @param name - The name.
 * @param fallback - What to use when nothing is left.
 * @returns The safe name.
 */
export function safeFileName(name: string, fallback: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what a file name cannot hold
  const safe = name.replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, '').trim();
  return safe === '' ? fallback : safe;
}

/**
 * A file name not yet taken in this archive, numbered from (2) on a repeat;
 * names that differ only in case count as the same, as they do on macOS and
 * Windows.
 * @param taken - The lower-cased names already used; this one is added.
 * @param base - The name before the extension.
 * @param extension - The extension.
 * @returns The name to use.
 */
export function uniqueName(taken: Set<string>, base: string, extension: string): string {
  // A name copied from a file already carries its extension.
  const carried = extension !== '' && base.toLowerCase().endsWith(extension.toLowerCase());
  const stem = carried ? base.slice(0, -extension.length) : base;
  const ending = carried ? base.slice(-extension.length) : extension;
  let name = `${stem}${ending}`;
  for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${stem} (${n})${ending}`;
  taken.add(name.toLowerCase());
  return name;
}

/**
 * The zip's file name: the selected Group's name, or the Space's.
 * @param name - The Group's name, or empty for a marquee selection.
 * @param spaceName - The Space's name.
 * @returns The file name.
 */
export function zipName(name: string, spaceName: string): string {
  return `${safeFileName(name, safeFileName(spaceName, t('spaces.kind.canvas')))}.zip`;
}

/**
 * The files a selection hands over, in reading order: media showing content
 * and text with words. Groups, notes and empty nodes are left out.
 * @param nodes - The selection as captured (a Group brings its members).
 * @returns One entry per file.
 */
export function planDownload(nodes: readonly ClipboardNode[]): DownloadEntry[] {
  const entries: DownloadEntry[] = [];
  // Groups and notes hold no file, and a Group's height would make one row of all its members.
  for (const node of readingOrder(nodes.filter((n) => n.type !== 'group' && n.type !== 'annotation'))) {
    if (node.type === 'group' || node.type === 'annotation') continue;
    const name = typeof node.data['name'] === 'string' ? node.data['name'] : '';
    // A node with no name of its own is named by its type, in the interface language (inner#2384).
    const base = safeFileName(name, modalityName(node.type));
    if (node.type === 'text') {
      const text = bodyText(node.data['body']);
      if (text.replace(/\n/g, '') !== '') entries.push({ base, extension: '.txt', source: { kind: 'text', text } });
      continue;
    }
    const url = downloadableAsset(node);
    if (url !== null) entries.push({ base, extension: extensionOfUrl(url), source: { kind: 'url', url } });
  }
  return entries;
}

/**
 * Whether the next file starts a new zip: it would take the zip being built
 * past the limit, and that zip already holds something. A file larger than
 * the limit so goes into a zip of its own.
 * @param partBytes - What the zip being built holds, in bytes.
 * @param partFiles - How many files it holds.
 * @param nextBytes - The next file's size.
 * @param limit - The most bytes one zip holds (`download.archive_part_bytes`).
 * @returns True to close the zip before the next file.
 */
export function startsNewPart(partBytes: number, partFiles: number, nextBytes: number, limit: number): boolean {
  return partFiles > 0 && partBytes + nextBytes > limit;
}

/**
 * The file name of one zip of a download split in parts: the first as the
 * archive, then `-2`, `-3`.
 * @param archiveName - The archive's name, ending in `.zip`.
 * @param index - The part, from 1.
 * @returns The part's file name.
 */
export function archivePartName(archiveName: string, index: number): string {
  return index === 1 ? archiveName : `${archiveName.replace(/\.zip$/, '')}-${index}.zip`;
}

/** A file read whole, ready for a zip. */
interface ReadFile {
  name: string;
  input: Blob;
}

/**
 * Read one file whole. Read before it goes into a zip, so a file that breaks
 * off partway is left out on its own and the zip around it stays whole.
 * @param entry - The file.
 * @param taken - The names already used in this download; this one is added.
 * @returns The file, or null when it could not be read.
 */
async function readFile(entry: DownloadEntry, taken: Set<string>): Promise<ReadFile | null> {
  if (entry.source.kind === 'text') {
    return { name: uniqueName(taken, entry.base, entry.extension), input: new Blob([entry.source.text], { type: 'text/plain;charset=utf-8' }) };
  }
  try {
    // The canvas shows media without crossOrigin; `corsUrl` keeps that
    // cached response from answering this one.
    const response = await httpRequest(corsUrl(entry.source.url), { method: 'GET' }, { replaySafe: true });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const input = await response.blob();
    const extension = entry.extension !== '' ? entry.extension : extensionForType(response.headers.get('content-type'));
    return { name: uniqueName(taken, entry.base, extension), input };
  } catch {
    return null;
  }
}

/**
 * Hand a selection's files to the browser: nothing to hand over is told, one
 * file goes as itself, several go as zips that start a new one before the
 * configured size is passed (a single larger file gets a zip of its own).
 * Every way it can end is told here, so the caller only waits.
 * @param entries - The files, from {@link planDownload}.
 * @param archiveName - The zip's file name, from {@link zipName}.
 * @returns When the browser has every zip, or the failure has been told.
 */
export async function downloadEntries(entries: readonly DownloadEntry[], archiveName: string): Promise<void> {
  if (entries.length === 0) {
    toast.warning(t('canvas.download.nothing'));
    return;
  }
  if (entries.length === 1) {
    const [only] = entries;
    if (only.source.kind === 'url') downloadAsset(only.source.url);
    else saveBlob(new Blob([only.source.text], { type: 'text/plain;charset=utf-8' }), uniqueName(new Set(), only.base, only.extension));
    return;
  }
  // An older server sends no limit: everything then goes into one zip.
  const limit = (await assetsApi.fetchUploadConfig().catch(() => null))?.archivePartBytes ?? Infinity;
  const taken = new Set<string>();
  let part: ReadFile[] = [];
  let partBytes = 0;
  let saved = 0;
  let failed = 0;
  /**
   * Zip the files read so far and hand the zip to the browser; a zip that
   * cannot be built leaves its files out and the download goes on.
   */
  const savePart = async (): Promise<void> => {
    const files = part;
    part = [];
    partBytes = 0;
    try {
      const zip = await downloadZip(files).blob();
      saved += 1;
      saveBlob(zip, archivePartName(archiveName, saved));
    } catch {
      failed += files.length;
    }
  };
  for (const entry of entries) {
    const file = await readFile(entry, taken);
    if (file === null) {
      failed += 1;
      continue;
    }
    if (startsNewPart(partBytes, part.length, file.input.size, limit)) await savePart();
    part.push(file);
    partBytes += file.input.size;
  }
  if (part.length > 0) await savePart();
  if (saved === 0) {
    toast.error(t('canvas.download.failed'));
    return;
  }
  // Each zip after the first is a download of its own, which a browser may ask about.
  if (saved > 1) toast.info(t('canvas.download.parts', { count: saved }));
  if (failed > 0) toast.warning(t('canvas.download.partial', { count: failed }));
}
