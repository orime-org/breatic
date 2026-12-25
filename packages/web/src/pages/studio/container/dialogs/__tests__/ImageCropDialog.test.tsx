// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The crop dialog's failure and lifecycle behaviour.
 *
 * Every case here is a hole an adversarial review found in the shipped code,
 * kept so the same hole cannot reopen. The crop geometry itself is covered by
 * `crop-box.test.ts` and by a real-browser run — jsdom reports every size
 * as zero, so it can say nothing about where the selection lands.
 */

import * as React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

import { ImageCropDialog } from '@web/pages/studio/container/dialogs/ImageCropDialog';
import { directionAt, turnPageRightToLeft } from '@web/test-utils/right-to-left';

vi.mock('@breatic/shared', async (importOriginal) =>
  (await import('@web/test-utils/right-to-left')).withPageDirection(await importOriginal()));

vi.mock('@web/i18n/use-translation', () => ({
  useTranslation: () => (key: string) => key,
}));

const objectUrls: string[] = [];
const revoked: string[] = [];

beforeEach(() => {
  objectUrls.length = 0;
  revoked.length = 0;
  // A subclass keeps `new URL(...)` working for every module loaded while the stub stands.
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => {
        const u = `blob:mock/${objectUrls.length}`;
        objectUrls.push(u);
        return u;
      }),
      revokeObjectURL: vi.fn((u: string) => revoked.push(u)),
    }),
  );
});

/**
 * A picked file. Contents do not matter — nothing here decodes it.
 * @param name - The file name.
 * @returns The file.
 */
function pickedFile(name = 'a.png'): File {
  return new File(['x'], name, { type: 'image/png' });
}

describe('ImageCropDialog — an image the browser cannot decode', () => {
  it('says so instead of leaving an empty frame and a dead Confirm button', async () => {
    // A HEIC off a phone, a truncated JPEG, a .txt renamed to .png: the
    // element never fires `load`, so the box is never measured, the selection
    // never appears and Confirm can never enable. Without an error the user
    // sees a blank grey box with no explanation and only Cancel to press.
    render(
      <ImageCropDialog
        variant='avatar'
        file={pickedFile('broken.png')}
        uploading={false}
        error={null}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    fireEvent.error(document.querySelector('img')!);

    await waitFor(() => {
      expect(screen.getByTestId('image-crop-error')).toHaveTextContent(
        'studio.container.imageError.not_an_image',
      );
    });
  });

  it('clears that error when a different file is picked', async () => {
    const { rerender } = render(
      <ImageCropDialog
        variant='avatar'
        file={pickedFile('broken.png')}
        uploading={false}
        error={null}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    fireEvent.error(document.querySelector('img')!);
    await waitFor(() =>
      expect(screen.queryByTestId('image-crop-error')).toBeInTheDocument(),
    );

    rerender(
      <ImageCropDialog
        variant='avatar'
        file={pickedFile('good.png')}
        uploading={false}
        error={null}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(screen.queryByTestId('image-crop-error')).not.toBeInTheDocument(),
    );
  });
});

describe('ImageCropDialog — closing while an upload is in flight', () => {
  it('refuses to close, since nothing would be listening for the result', () => {
    const onCancel = vi.fn();
    render(
      <ImageCropDialog
        variant='avatar'
        file={pickedFile()}
        uploading={true}
        error={null}
        onCancel={onCancel}
        onConfirm={vi.fn()}
      />,
    );

    fireEvent.keyDown(document.body, { key: 'Escape' });

    expect(onCancel).not.toHaveBeenCalled();
  });

  it('closes normally when idle', async () => {
    const onCancel = vi.fn();
    render(
      <ImageCropDialog
        variant='avatar'
        file={pickedFile()}
        uploading={false}
        error={null}
        onCancel={onCancel}
        onConfirm={vi.fn()}
      />,
    );

    fireEvent.keyDown(document.body, { key: 'Escape' });

    await waitFor(() => expect(onCancel).toHaveBeenCalled());
  });
});

describe('ImageCropDialog — the confirm button while uploading', () => {
  it('is busy with the uploading label while the upload is out, and not once it answers', () => {
    const props = {
      variant: 'avatar' as const,
      file: pickedFile(),
      onCancel: vi.fn(),
      onConfirm: vi.fn(),
    };
    const { rerender } = render(
      <ImageCropDialog {...props} uploading={true} error={null} />,
    );
    const confirm = screen.getByTestId('image-crop-confirm');
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    expect(confirm).toHaveTextContent('studio.container.settings.avatarUploading');

    // A failed upload leaves the dialog open with the error.
    rerender(<ImageCropDialog {...props} uploading={false} error='upload exploded' />);
    expect(confirm).not.toHaveAttribute('aria-busy');

    rerender(<ImageCropDialog {...props} uploading={true} error={null} />);
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    // A finished one.
    rerender(<ImageCropDialog {...props} uploading={false} error={null} />);
    expect(confirm).not.toHaveAttribute('aria-busy');
  });
});

describe('ImageCropDialog — upload failure', () => {
  it('keeps the dialog open and shows why, so the crop is not lost', () => {
    render(
      <ImageCropDialog
        variant='avatar'
        file={pickedFile()}
        uploading={false}
        error='upload exploded'
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByTestId('image-crop-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('image-crop-error')).toHaveTextContent(
      'upload exploded',
    );
  });
});

describe('ImageCropDialog — object URL lifetime', () => {
  it('revokes the previous file\'s URL when another is picked', async () => {
    const { rerender } = render(
      <ImageCropDialog
        variant='avatar'
        file={pickedFile('one.png')}
        uploading={false}
        error={null}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    const first = objectUrls[0]!;

    rerender(
      <ImageCropDialog
        variant='avatar'
        file={pickedFile('two.png')}
        uploading={false}
        error={null}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    await waitFor(() => expect(revoked).toContain(first));
  });

  it('still shows a URL that has not been revoked, under StrictMode', async () => {
    // StrictMode is the only condition that separates the two ways of doing
    // this, and counting is not enough to tell them apart: BOTH mint two URLs
    // and revoke one (measured, not assumed). What differs is WHICH one.
    //
    // Minting during render: pass one creates A, pass two creates B and React
    // keeps B, so A is stranded — and the effect, keyed on B, revokes B on
    // StrictMode's simulated unmount. The image is then pointed at a URL that
    // has been released, with A never freed.
    //
    // Minting inside the effect: A is created and released by its own cleanup,
    // B is created on the remount and is the one displayed.
    //
    // So the assertion is about the URL actually in use, not about counts.
    render(
      <React.StrictMode>
        <ImageCropDialog
          variant='avatar'
          file={pickedFile('strict.png')}
          uploading={false}
          error={null}
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />
      </React.StrictMode>,
    );

    await waitFor(() => expect(document.querySelector('img')).not.toBeNull());
    const shown = document.querySelector('img')!.getAttribute('src');
    expect(shown).not.toBeNull();
    expect(revoked).not.toContain(shown);
  });
});

describe('ImageCropDialog — with the picture laid out', () => {
  /**
   * Give the image and its frame real layout boxes. jsdom reports every
   * element as 0x0, and the dialog deliberately refuses to draw a selection it
   * cannot measure — so without this there is nothing to drag.
   * @param img - The image element.
   */
  function giveLayout(img: HTMLElement): void {
    // Deliberately not square: the selection is the largest square that fits,
    // so a square image gives a selection with nowhere to move — every drag
    // clamps back to the same place and the test passes whatever the code
    // does. A 200x100 image leaves 100px of travel.
    for (const [prop, value] of [
      ['offsetWidth', 200],
      ['offsetHeight', 100],
      ['offsetLeft', 0],
      ['offsetTop', 0],
    ] as const) {
      Object.defineProperty(img, prop, { configurable: true, value });
    }
    const frame = img.parentElement!;
    Object.defineProperty(frame, 'clientWidth', {
      configurable: true,
      value: 200,
    });
    Object.defineProperty(frame, 'clientHeight', {
      configurable: true,
      value: 100,
    });
  }

  // The selection, its corners and the dimming around it are placed from the picture's left edge.
  it('keeps the picture and its selection left to right in a right-to-left dialog', async () => {
    turnPageRightToLeft();
    render(<ImageCropDialog variant='avatar' file={pickedFile()} uploading={false} error={null} onCancel={vi.fn()} onConfirm={vi.fn()} />);
    const img = document.querySelector('img')!;
    giveLayout(img);
    fireEvent.load(img);
    const selection = await screen.findByTestId('image-crop-selection');
    expect({
      picture: directionAt(img),
      selection: directionAt(selection),
      title: directionAt(screen.getByRole('heading')),
      buttons: directionAt(screen.getByTestId('image-crop-confirm')),
    }).toEqual({ picture: 'ltr', selection: 'ltr', title: 'rtl', buttons: 'rtl' });
  });

  it('does not resume a gesture the dialog closed on, on the next image', async () => {
    // Closing mid-drag unmounts the element holding pointer capture, so the
    // pointerup never reaches its handler and the gesture cannot end itself.
    // Carried into the next file, merely moving the pointer would drag the
    // selection with no button held.
    const { rerender } = render(
      <ImageCropDialog
        variant='avatar'
        file={pickedFile('one.png')}
        uploading={false}
        error={null}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    const img = document.querySelector('img')!;
    giveLayout(img);
    fireEvent.load(img);

    const selection = await screen.findByTestId('image-crop-selection');
    selection.setPointerCapture = vi.fn();
    fireEvent.pointerDown(selection, { clientX: 50, clientY: 50, pointerId: 1 });

    // The dialog closes with the pointer still down, then a new file arrives.
    rerender(
      <ImageCropDialog
        variant='avatar'
        file={pickedFile('two.png')}
        uploading={false}
        error={null}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    const nextImg = document.querySelector('img')!;
    giveLayout(nextImg);
    fireEvent.load(nextImg);

    const next = await screen.findByTestId('image-crop-selection');
    const before = next.style.left;
    fireEvent.pointerMove(next.parentElement!, { clientX: 150, clientY: 150 });

    expect(next.style.left).toBe(before);
  });
});

describe('ImageCropDialog — the cover variant', () => {
  it('asks for a cover crop in the cover wording', () => {
    render(
      <ImageCropDialog
        variant='cover'
        file={pickedFile()}
        uploading={false}
        error={null}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByText('studio.container.cover.cropTitle')).toBeInTheDocument();
    expect(screen.getByTestId('image-crop-confirm')).toHaveTextContent(
      'studio.container.cover.upload',
    );
  });
});
