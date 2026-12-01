// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2226 — a batch download handed to the browser: split into zips at
 * the configured size, a file that breaks off left out on its own, and how
 * the download ended told once.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const httpRequest = vi.hoisted(() => vi.fn());
vi.mock('@breatic/shared', async (readActual) => ({ ...(await readActual<Record<string, unknown>>()), httpRequest }));

const zipped = vi.hoisted(() => [] as string[][]);
const zipFails = vi.hoisted(() => ({ part: 0 }));
vi.mock('client-zip', () => ({
  downloadZip: (files: Array<{ name: string }>) => {
    zipped.push(files.map((file) => file.name));
    const failing = zipped.length === zipFails.part;
    return { blob: async () => (failing ? Promise.reject(new Error('quota')) : new Blob(['zip'])) };
  },
}));

const saveBlob = vi.hoisted(() => vi.fn());
const downloadAsset = vi.hoisted(() => vi.fn());
vi.mock('@web/lib/download', () => ({ saveBlob, downloadAsset }));

const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast }));

const fetchUploadConfig = vi.hoisted(() => vi.fn());
vi.mock('@web/data/api/assets', () => ({ assetsApi: { fetchUploadConfig } }));

const { downloadEntries } = await import('@web/spaces/canvas/batch-download');
type Entry = Parameters<typeof downloadEntries>[0][number];

/**
 * A media entry at an address.
 * @param base - Its name.
 * @param url - Its address.
 * @returns The entry.
 */
function media(base: string, url: string): Entry {
  return { base, extension: '.png', source: { kind: 'url', url } };
}

/**
 * A response whose body reads as this many bytes.
 * @param bytes - The size.
 * @returns The response.
 */
function bodyOf(bytes: number): Response {
  return new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-type': 'image/png' } });
}

beforeEach(() => {
  zipped.length = 0;
  httpRequest.mockReset();
  saveBlob.mockReset();
  toast.warning.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
  zipFails.part = 0;
  fetchUploadConfig.mockResolvedValue({ archivePartBytes: 1000 });
});

describe('downloadEntries', () => {
  it('saves one zip per part, the first named as the archive and the rest -2, -3', async () => {
    httpRequest.mockImplementation(async (url: string) => bodyOf(url.includes('/big') ? 900 : 300));

    await downloadEntries([media('A', 'https://cdn.example/a'), media('B', 'https://cdn.example/big'), media('C', 'https://cdn.example/c')], 'Scene.zip');

    expect(zipped).toEqual([['A.png'], ['B.png'], ['C.png']]);
    expect(saveBlob.mock.calls.map((call) => call[1])).toEqual(['Scene.zip', 'Scene-2.zip', 'Scene-3.zip']);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith('Downloading as 3 zip files. If your browser asks, allow multiple downloads.');
  });

  it('keeps going past a zip that could not be built and counts its files as left out', async () => {
    zipFails.part = 2;
    httpRequest.mockImplementation(async (url: string) => bodyOf(url.includes('/big') ? 900 : 300));

    await downloadEntries([media('A', 'https://cdn.example/a'), media('B', 'https://cdn.example/big'), media('C', 'https://cdn.example/c')], 'Scene.zip');

    expect(saveBlob.mock.calls.map((call) => call[1])).toEqual(['Scene.zip', 'Scene-2.zip']);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith('1 file could not be downloaded.');
  });

  it('leaves out a file whose body breaks off, keeps the rest and says how many were left out', async () => {
    const broken = bodyOf(10);
    vi.spyOn(broken, 'blob').mockRejectedValue(new TypeError('network error'));
    httpRequest.mockImplementation(async (url: string) => (url.includes('/broken') ? broken : bodyOf(100)));

    await downloadEntries([media('A', 'https://cdn.example/a'), media('B', 'https://cdn.example/broken'), media('C', 'https://cdn.example/c')], 'Scene.zip');

    expect(zipped).toEqual([['A.png', 'C.png']]);
    expect(saveBlob).toHaveBeenCalledTimes(1);
    expect(toast.warning).toHaveBeenCalledWith('1 file could not be downloaded.');
  });

  it('says there is nothing to download, and saves and fetches nothing, when the selection holds no file', async () => {
    await downloadEntries([], 'Scene.zip');

    expect(toast.warning).toHaveBeenCalledWith('Nothing in the selection can be downloaded.');
    expect(httpRequest).not.toHaveBeenCalled();
    expect(saveBlob).not.toHaveBeenCalled();
  });

  it('saves nothing and says the download failed when no file could be read', async () => {
    httpRequest.mockResolvedValue(new Response(null, { status: 404 }));

    await downloadEntries([media('A', 'https://cdn.example/a'), media('B', 'https://cdn.example/b')], 'Scene.zip');

    expect(saveBlob).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Download failed.');
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('says only that the download failed when every file was read but its zip could not be built', async () => {
    zipFails.part = 1;
    httpRequest.mockImplementation(async () => bodyOf(100));

    await downloadEntries([media('A', 'https://cdn.example/a'), media('B', 'https://cdn.example/b')], 'Scene.zip');

    expect(saveBlob).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Download failed.');
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('puts everything in one zip when the server sends no limit', async () => {
    fetchUploadConfig.mockResolvedValue({});
    httpRequest.mockImplementation(async () => bodyOf(5000));

    await downloadEntries([media('A', 'https://cdn.example/a'), media('B', 'https://cdn.example/b')], 'Scene.zip');

    expect(zipped).toEqual([['A.png', 'B.png']]);
  });
});
