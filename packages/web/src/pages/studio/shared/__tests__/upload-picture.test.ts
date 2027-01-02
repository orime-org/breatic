// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi } from 'vitest';

import { ApiException } from '@web/data/api/types';
import { UploadFailedError, type uploadMedia } from '@web/data/upload/media-upload';
import {
  pictureErrorMessage,
  uploadPicture,
} from '@web/pages/studio/shared/upload-picture';

type Upload = typeof uploadMedia;

/**
 * A stand-in for the upload that ends the way the test says.
 * @param end - What the upload resolves with, or the error it rejects with.
 * @returns The stub, recording the calls it received.
 */
function upload(
  end: Awaited<ReturnType<Upload>> | UploadFailedError,
): Upload & { mock: { calls: Parameters<Upload>[] } } {
  return vi.fn(async () => {
    if (end instanceof UploadFailedError) throw end;
    return end;
  }) as unknown as Upload & { mock: { calls: Parameters<Upload>[] } };
}

const blob = new Blob(['x'], { type: 'image/jpeg' });

describe('uploadPicture', () => {
  it('uploads the picture as a file of its own type and resolves the ledger row', async () => {
    const run = upload({ fileUrl: 'u', assetId: 'asset-1', kind: 'image', width: null, height: null,
      coverUrl: null, durationSeconds: null, mimeType: 'image/jpeg', sizeBytes: 1024 });

    await uploadPicture(
      blob,
      { projectId: 'p1', purpose: 'project_cover' },
      run,
    );

    const [file, context] = run.mock.calls[0]!;
    expect(file.type).toBe('image/jpeg');
    expect(file.name).toBe('picture.jpg');
    expect(context).toEqual({ projectId: 'p1', purpose: 'project_cover' });
  });

  it('fails with the upload\'s reason, so the caller can say why', async () => {
    const run = upload(new UploadFailedError('storage'));

    const failure = await uploadPicture(blob, { studioId: 's1', purpose: 'studio_avatar' }, run)
      .catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(UploadFailedError);
    expect((failure as UploadFailedError).reason).toBe('storage');
  });
});

describe('the upload target', () => {
  it('pairs a studio with its avatar and a project with its cover, at compile time', () => {
    const run = upload({ fileUrl: 'u', assetId: 'a', kind: 'image', width: null, height: null,
      coverUrl: null, durationSeconds: null, mimeType: 'image/jpeg', sizeBytes: 1024 });
    // @ts-expect-error a studio uploads nothing but its avatar
    void uploadPicture(blob, { studioId: 's1', purpose: 'project_cover' }, run);
    // @ts-expect-error a studio upload must say it is the avatar
    void uploadPicture(blob, { studioId: 's1' }, run);
    // @ts-expect-error a project does not upload a studio's avatar
    void uploadPicture(blob, { projectId: 'p1', purpose: 'studio_avatar' }, run);
    expect(run).toHaveBeenCalledTimes(3);
  });
});

describe('pictureErrorMessage', () => {
  const t = (key: string): string => key;

  it('tells the person to reload when the file could not be fingerprinted', () => {
    expect(pictureErrorMessage(new UploadFailedError('hash'), t, 'k.upload')).toBe(
      'studio.container.imageError.hash_unavailable',
    );
  });

  it('tells the person they are uploading too often', () => {
    expect(pictureErrorMessage(new UploadFailedError('rateLimited'), t, 'k.upload')).toBe(
      'studio.container.imageError.rate_limited',
    );
  });

  it('tells the person the file is over the upload size limit when the server refused it as too large', () => {
    expect(pictureErrorMessage(new UploadFailedError('tooLarge'), t, 'k.upload')).toBe('server.error.upload_too_large');
  });

  it('names a refused format with the shared sentence', () => {
    expect(pictureErrorMessage(new UploadFailedError('unsupportedType'), t, 'k.upload')).toBe(
      'studio.container.imageError.unsupported_type',
    );
  });

  it('leaves a full account to the plan prompt over the dialog', () => {
    expect(pictureErrorMessage(new UploadFailedError('storage'), t, 'k.upload')).toBeNull();
  });

  it('reads a transfer that broke off in the caller\'s own sentence', () => {
    expect(pictureErrorMessage(new UploadFailedError('transfer'), t, 'k.upload')).toBe('k.upload');
  });

  // The ticket was refused with the server's own sentence, e.g. the Project was
  // archived after the crop dialog opened: the user reads why, as written.
  it('shows the server\'s sentence an upload failure carries, as written', () => {
    const archived = new UploadFailedError('upload', 'This Project is archived');
    expect(pictureErrorMessage(archived, t, 'k.upload')).toBe('This Project is archived');
  });

  // inner#2072 design 4.6a: the cover registered but its Project was archived
  // first; the dialog says so in the same sentence the ticket refusal uses.
  it('tells the person the Project is archived when the cover registered but did not land', () => {
    expect(pictureErrorMessage(new UploadFailedError('projectArchived'), t, 'k.upload')).toBe('server.project.archived');
  });

  it('keeps an upload failure with no server sentence to the caller\'s retry sentence', () => {
    expect(pictureErrorMessage(new UploadFailedError('upload'), t, 'k.upload')).toBe('k.upload');
  });

  it('falls back to the caller\'s retry sentence for anything that is not an upload failure', () => {
    const dropped = new ApiException({ status: 0, message: 'Network Error', fromServer: false });
    expect(pictureErrorMessage(dropped, t, 'k.upload')).toBe('k.upload');
  });
});
