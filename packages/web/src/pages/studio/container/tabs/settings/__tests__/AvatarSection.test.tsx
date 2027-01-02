// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

// The crop itself needs a canvas; what is asked here is when its dialog is there.
vi.mock('@web/pages/studio/container/dialogs/ImageCropDialog', () => ({
  ImageCropDialog: ({ file, onConfirm }: { file: File | null; onConfirm: (image: Blob) => void }) =>
    file === null ? null : <button type='button' onClick={() => onConfirm(new Blob(['x']))}>Crop</button>,
}));

import { AvatarSection } from '@web/pages/studio/container/tabs/settings/AvatarSection';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, ...new Array<number>(64).fill(0)]);

it('keeps the crop until its upload succeeds, so one refused for a full storage can be sent again', async () => {
  const onUpload = vi.fn<(image: Blob, options?: { onSuccess?: () => void }) => void>();
  render(<AvatarSection studio={{ id: 's1', name: 'S', type: 'team', avatarUrl: null } as never} canEdit uploading={false} error={null} onUpload={onUpload} removing={false} onRemove={vi.fn()} onDismissError={vi.fn()} />);
  fireEvent.change(screen.getByTestId('avatar-file-input'), { target: { files: [new File([JPEG], 'a.jpg', { type: 'image/jpeg' })] } });
  fireEvent.click(await screen.findByRole('button', { name: 'Crop' }));
  expect(onUpload).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Crop' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Crop' }));
  onUpload.mock.calls[1]![1]!.onSuccess!();
  await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Crop' })).toBeNull());
});
