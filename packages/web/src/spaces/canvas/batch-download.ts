// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The selection toolbar's batch download (inner#2226): which selected nodes
 * become files, what each is called, and handing them to the browser — one
 * file as itself, several as one zip built in the browser.
 *
 * A node offers what it is showing, as its own Download does
 * (`node-download.ts`); text nodes go in as their words, one `.txt` each.
 */

import { httpRequest, t } from '@breatic/shared';
import { downloadZip } from 'client-zip';

import { corsUrl } from '@web/lib/cors-url';
import { downloadAsset, saveBlob } from '@web/lib/download';
import { toast } from '@web/lib/toast';
import { readingOrder } from '@web/spaces/canvas/lib/reading-order';
import type { ClipboardNode } from '@web/spaces/canvas/node-clipboard';
import { downloadableAsset } from '@web/spaces/canvas/node-download';
import { bodyText } from '@web/spaces/canvas/paste-addresses';

/** One file a download hands over, before it has its final name. */
export interface DownloadEntry {
  /** The name it takes, before the extension. */
  base: string;
  /** `.png` and the like, or empty when the address shows none. */
  extension: string;
  source: { kind: 'url'; url: string } | { kind: 'text'; text: string };
}

/** The name a node takes when it has none of its own. */
const TYPE_NAME: Readonly<Record<string, string>> = { image: 'Image', video: 'Video', audio: 'Audio', text: 'Text' };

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
  return `${safeFileName(name, safeFileName(spaceName, 'Canvas'))}.zip`;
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
    const name = typeof node.data['name'] === 'string' ? node.data['name'] : '';
    const base = safeFileName(name, TYPE_NAME[node.type] ?? 'File');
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

/** A file read for the archive. */
interface ReadFile {
  name: string;
  input: Response | string;
}

/**
 * Read each file in turn, numbering repeated names, and count those that
 * could not be read.
 * @param entries - The files.
 * @param failed - Counts the files left out.
 * @param failed.count - How many so far.
 * @yields Each file read.
 */
async function* readFiles(entries: readonly DownloadEntry[], failed: { count: number }): AsyncGenerator<ReadFile> {
  const taken = new Set<string>();
  for (const entry of entries) {
    if (entry.source.kind === 'text') {
      yield { name: uniqueName(taken, entry.base, entry.extension), input: entry.source.text };
      continue;
    }
    let response: Response;
    try {
      // The canvas shows media without crossOrigin; `corsUrl` keeps that
      // cached response from answering this one.
      response = await httpRequest(corsUrl(entry.source.url), { method: 'GET' }, { replaySafe: true });
    } catch {
      failed.count += 1;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      failed.count += 1;
      continue;
    }
    const extension = entry.extension !== '' ? entry.extension : extensionForType(response.headers.get('content-type'));
    yield { name: uniqueName(taken, entry.base, extension), input: response };
  }
}

/**
 * Hand a selection's files to the browser: nothing to hand over is told, one
 * file goes as itself, several go as one zip. Every way it can end is told
 * here, so the caller only waits.
 * @param entries - The files, from {@link planDownload}.
 * @param archiveName - The zip's file name, from {@link zipName}.
 * @returns When the browser has the file, or the failure has been told.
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
  const failed = { count: 0 };
  let blob: Blob;
  try {
    blob = await downloadZip(readFiles(entries, failed)).blob();
  } catch {
    toast.error(t('canvas.download.failed'));
    return;
  }
  if (failed.count === entries.length) {
    toast.error(t('canvas.download.failed'));
    return;
  }
  saveBlob(blob, archiveName);
  if (failed.count > 0) toast.warning(t('canvas.download.partial', { count: failed.count }));
}
