// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { withTierRoom } from '@web/data/tier-limit/tier-room';
import { useTranslation } from '@web/i18n/use-translation';
import { toast } from '@web/lib/toast';
import { checkPickedFile, PICKED_FORMATS } from '@web/pages/studio/container/dialogs/crop-image';
import { ImageCropDialog } from '@web/pages/studio/container/dialogs/ImageCropDialog';

/** What the owner of the picker can do with it. */
export interface AvatarFilePickerHandle {
  /** Ask the user for a picture, or say the storage is full. */
  open: () => void;
}

interface AvatarFilePickerProps {
  ref: React.Ref<AvatarFilePickerHandle>;
  /** The Project whose storage the picture goes to. */
  projectId: string;
  /** Called with the picture once it is cropped square. */
  onCropped: (picture: Blob) => void;
}

/**
 * Pick a picture and crop it square before it becomes an Agent's avatar
 * (inner#2250), through the crop dialog a Studio avatar uses.
 *
 * Lives beside the popover that asks for it rather than inside it: the
 * popover closes as the file dialog opens, and the input and the crop must
 * outlive it. The input is `hidden`, so the button that drives it is the
 * only thing the user sees, as `AvatarSection` does.
 * @param root0 - The component props.
 * @param root0.ref - Takes the handle that opens the file dialog.
 * @param root0.projectId - The Project whose storage the picture goes to.
 * @param root0.onCropped - Called with the square picture.
 * @returns The hidden input and the crop dialog.
 */
export function AvatarFilePicker({ ref, projectId, onCropped }: AvatarFilePickerProps): React.JSX.Element {
  const t = useTranslation();
  const input = React.useRef<HTMLInputElement>(null);
  const [picked, setPicked] = React.useState<File | null>(null);
  React.useImperativeHandle(ref, () => ({
    open: () => void withTierRoom({ limit: 'storage', projectId }, () => input.current?.click()),
  }), [projectId]);

  const pick = React.useCallback(
    (event: React.ChangeEvent<HTMLInputElement>): void => {
      const file = event.target.files?.[0] ?? null;
      // Reset so picking the same file twice in a row still fires a change.
      event.target.value = '';
      if (file === null) return;
      // The format is the crop dialog's to judge: it says when a file does
      // not decode, and what it hands back is always encoded afresh.
      const problem = checkPickedFile(file);
      if (problem !== null) {
        toast.warning(t(`studio.container.imageError.${problem}`));
        return;
      }
      setPicked(file);
    },
    [t],
  );
  const cancel = React.useCallback((): void => setPicked(null), []);
  const confirm = React.useCallback(
    (picture: Blob): void => {
      setPicked(null);
      onCropped(picture);
    },
    [onCropped],
  );

  return (
    <>
      <input ref={input} type='file' accept={PICKED_FORMATS} hidden onChange={pick} data-testid='avatar-file-input' />
      <ImageCropDialog variant='avatar' file={picked} uploading={false} error={null} onCancel={cancel} onConfirm={confirm} />
    </>
  );
}
