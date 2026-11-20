// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Focus-crop orchestration tests (#1782, breatic#1532 design 4.6a): export →
 * wrap as File → upload naming where the crop lands → the backend writes the
 * pool. The page writes no Yjs: it hears when its bytes are handed over (the
 * Space's operation is released then) and when the upload is stored (the
 * placeholder rules take over), and both failure exits stay as they were.
 */

import { describe, it, expect, vi } from 'vitest';

import {
  runFocusCrop,
  focusCropFilename,
  focusFailureMessageKey,
  type FocusCropDeps,
} from '@web/spaces/canvas/focus/run-focus-crop';

const CROP = { x: 10, y: 20, width: 640, height: 360 };

/** The generate panel's node, whose pool the crop lands in. */
const PANEL = 'panel-node-1';

/**
 * Build a full happy-path dependency set; individual tests override the
 * failing piece. The upload hands its bytes over, then resolves with the
 * stored address.
 * @returns The deps plus the spies for assertions.
 */
function makeDeps(): FocusCropDeps & {
  onStored: ReturnType<typeof vi.fn>;
  onHandedOver: ReturnType<typeof vi.fn>;
  onFailure: ReturnType<typeof vi.fn>;
  } {
  return {
    exportCrop: vi.fn().mockResolvedValue(new Blob(['x'], { type: 'image/png' })),
    uploadFile: vi.fn(async (_file: File, _focus: unknown, onHandedOver: () => void) => {
      onHandedOver();
      return 'https://cdn/crop-final.png';
    }),
    onHandedOver: vi.fn(),
    onStored: vi.fn(),
    onFailure: vi.fn(),
    makeId: () => 'focus-uuid-1',
  };
}

/**
 * The params of one confirmed marquee.
 * @param over - Fields to change.
 * @returns The params.
 */
function params(over: Partial<Parameters<typeof runFocusCrop>[0]> = {}): Parameters<typeof runFocusCrop>[0] {
  return {
    sourceUrl: 'https://cdn/source.png',
    sourceName: 'Image Node 26',
    sourceTimeSeconds: null,
    crop: CROP,
    projectId: 'p1',
    nodeId: PANEL,
    ...over,
  };
}

describe('runFocusCrop', () => {
  it('happy path: exports, uploads naming where the crop lands, then says it is stored', async () => {
    const deps = makeDeps();
    await runFocusCrop(params(), deps);
    // Exact, deliberately (#1987 §7.2): this is the boundary that used to
    // drop a field silently, so it names the whole source descriptor.
    expect(deps.exportCrop).toHaveBeenCalledWith(
      { url: 'https://cdn/source.png', timeSeconds: null },
      CROP,
    );
    // The uploaded file is a PNG named from the source snapshot, and the
    // ticket names the panel node's pool and the crop's own id and size.
    const uploadCall = vi.mocked(deps.uploadFile).mock.calls[0]!;
    const file = uploadCall[0];
    expect(file.name).toBe(focusCropFilename('Image Node 26'));
    expect(file.type).toBe('image/png');
    expect(uploadCall[1]).toEqual({
      nodeId: PANEL,
      id: 'focus-uuid-1',
      name: 'Image Node 26',
      width: 640,
      height: 360,
    });
    expect(deps.onStored).toHaveBeenCalledWith({
      id: 'focus-uuid-1',
      url: 'https://cdn/crop-final.png',
      name: 'Image Node 26',
      width: 640,
      height: 360,
    });
    expect(deps.onFailure).not.toHaveBeenCalled();
  });

  // The Space's operation registry holds a tab open only while the browser
  // still has bytes to hand over; after that the backend lands the crop
  // whether or not this page stays.
  it('says the bytes are handed over as soon as the upload does, before it is stored', async () => {
    const deps = makeDeps();
    let store: (url: string) => void = () => {};
    deps.uploadFile = vi.fn(
      (_file: File, _focus: unknown, onHandedOver: () => void) =>
        new Promise<string>((resolve) => {
          onHandedOver();
          store = resolve;
        }),
    );

    const run = runFocusCrop(params(), deps);
    await vi.waitFor(() => expect(deps.onHandedOver).toHaveBeenCalledTimes(1));
    expect(deps.onStored).not.toHaveBeenCalled();

    store('https://cdn/crop-final.png');
    await run;
    expect(deps.onStored).toHaveBeenCalledTimes(1);
    expect(deps.onHandedOver).toHaveBeenCalledTimes(1);
  });

  it('says nothing was handed over when the upload fails before its bytes go out', async () => {
    const deps = makeDeps();
    deps.uploadFile = vi.fn(async () => {
      throw new Error('hash');
    });

    await runFocusCrop(params(), deps);

    expect(deps.onHandedOver).not.toHaveBeenCalled();
    expect(deps.onFailure).toHaveBeenCalledWith('hash');
  });

  it('says a crop the studio already held is stored, with nothing handed over', async () => {
    const deps = makeDeps();
    deps.uploadFile = vi.fn(async () => 'https://cdn/held.png');

    await runFocusCrop(params(), deps);

    expect(deps.onStored).toHaveBeenCalledWith(expect.objectContaining({ id: 'focus-uuid-1', url: 'https://cdn/held.png' }));
  });

  it('export failure: reports "export", never uploads or says anything is stored', async () => {
    const deps = makeDeps();
    vi.mocked(deps.exportCrop).mockRejectedValue(new Error('taint'));
    await runFocusCrop(params({ sourceUrl: 'u', sourceName: 'n' }), deps);
    expect(deps.onFailure).toHaveBeenCalledWith('export');
    expect(deps.uploadFile).not.toHaveBeenCalled();
    expect(deps.onStored).not.toHaveBeenCalled();
  });

  // Every refusal the upload pipeline can tell apart has its own remedy, and
  // the crop lane carries the verdict out rather than deciding again. A reason
  // it does not recognise reads as an ordinary transient failure, so a list
  // typed out here goes stale the moment the pipeline learns a new one.
  it.each(['hash', 'storage', 'unsupportedType'] as const)(
    'carries out the %s verdict the pipeline reached',
    async (reason) => {
      const deps = makeDeps();
      deps.uploadFile = vi.fn(async () => {
        throw new Error(reason);
      });

      await runFocusCrop(params(), deps);

      expect(deps.onFailure).toHaveBeenCalledWith(reason);
    },
  );

  it('upload failure: reports "upload", says nothing is stored', async () => {
    const deps = makeDeps();
    vi.mocked(deps.uploadFile).mockRejectedValue(new Error('net'));
    await runFocusCrop(params({ sourceUrl: 'u', sourceName: 'n' }), deps);
    expect(deps.onFailure).toHaveBeenCalledWith('upload');
    expect(deps.onStored).not.toHaveBeenCalled();
  });

  it('storage refusal: reports "storage", not the retryable wording', async () => {
    // 上传管线把它认得出来的每一种拒绝都打上标记，这里要把标记原样带出去。
    // 折成 'upload' 的话，用户读到的是「请重试」—— 而账号满了的时候，重试
    // 要的那点空间没有人会在这几秒里腾出来。
    const deps = makeDeps();
    vi.mocked(deps.uploadFile).mockRejectedValue(new Error('storage'));
    await runFocusCrop(params({ sourceUrl: 'u', sourceName: 'n' }), deps);
    expect(deps.onFailure).toHaveBeenCalledWith('storage');
    expect(deps.onStored).not.toHaveBeenCalled();
  });

  it('视频源：时间点原样传给取源那一步，一位小数都不改（#1987 A9）', async () => {
    const deps = makeDeps();
    await runFocusCrop(
      params({
        sourceUrl: 'https://cdn/clip.mp4',
        sourceName: 'Video Node 3',
        // A frame the user parked on by dragging — not a round number, on
        // purpose: rounding to whole seconds is a different frame.
        sourceTimeSeconds: 4.375,
      }),
      deps,
    );
    expect(deps.exportCrop).toHaveBeenCalledWith(
      { url: 'https://cdn/clip.mp4', timeSeconds: 4.375 },
      CROP,
    );
  });
});

describe('focusCropFilename', () => {
  it('builds a .png name from the source snapshot', () => {
    expect(focusCropFilename('Image Node 26')).toBe('focus-Image Node 26.png');
  });

  it('strips path separators and control chars (presign filename rules)', () => {
    expect(focusCropFilename('a/b\\c\u0001d')).toBe('focus-abcd.png');
  });

  it('falls back to "crop" for an empty-after-sanitize name and trims long names', () => {
    expect(focusCropFilename('//\\\\')).toBe('focus-crop.png');
    const long = 'x'.repeat(300);
    expect(focusCropFilename(long).length).toBeLessThanOrEqual(255);
  });
});

describe('focusFailureMessageKey', () => {
  it('says what went wrong for every reason a crop can end in', () => {
    expect(focusFailureMessageKey('export')).toBe('canvas.generatePanel.focusExportFailed');
    expect(focusFailureMessageKey('upload')).toBe('canvas.generatePanel.focusUploadFailed');
    expect(focusFailureMessageKey('transfer')).toBe('canvas.generatePanel.focusUploadFailed');
    expect(focusFailureMessageKey('hash')).toBe('canvas.upload.hashUnavailable');
    expect(focusFailureMessageKey('storage')).toBe('canvas.upload.storageFull');
    expect(focusFailureMessageKey('rateLimited')).toBe('canvas.upload.rateLimited');
    expect(focusFailureMessageKey('unsupportedType')).toBe('canvas.upload.unsupportedType');
  });
});
