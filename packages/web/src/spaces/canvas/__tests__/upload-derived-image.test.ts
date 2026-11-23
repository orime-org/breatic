// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';

const upload = vi.hoisted(() => ({ uploadMedia: vi.fn() }));
vi.mock('@web/data/upload/media-upload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/upload/media-upload')>()),
  uploadMedia: upload.uploadMedia,
}));

import { uploadDerivedImage } from '@web/spaces/canvas/upload-derived-image';

const WHERE = { projectId: 'p1', spaceId: 's1' };
const FILE = new File(['x'], 'a.png', { type: 'image/png' });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('uploadDerivedImage', () => {
  it('uploads as a byproduct with no node and answers where it is kept', async () => {
    upload.uploadMedia.mockResolvedValue({ fileUrl: 'https://cdn/a.png' });
    await expect(uploadDerivedImage(FILE, WHERE)).resolves.toBe('https://cdn/a.png');
    expect(upload.uploadMedia).toHaveBeenCalledWith(FILE, { projectId: 'p1', spaceId: 's1', derived: true }, undefined, undefined, undefined);
  });

  it('hands a focus crop its pool and the hand-over callback', async () => {
    upload.uploadMedia.mockResolvedValue({ fileUrl: 'https://cdn/b.png' });
    const focus = { nodeId: 'n1', id: 'crop-1', name: 'a.png', width: 64, height: 48 };
    const onHandedOver = vi.fn();
    await expect(uploadDerivedImage(FILE, { ...WHERE, focus }, onHandedOver)).resolves.toBe('https://cdn/b.png');
    expect(upload.uploadMedia).toHaveBeenCalledWith(FILE, { projectId: 'p1', spaceId: 's1', derived: true, focus }, undefined, undefined, onHandedOver);
  });
});
