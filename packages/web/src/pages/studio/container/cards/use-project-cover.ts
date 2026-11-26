// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { invalidateProjectListings } from '@web/data/api/projects';
import { useTranslation } from '@web/i18n/use-translation';
import {
  pictureErrorMessage,
  uploadPicture,
} from '@web/pages/studio/shared/upload-picture';

/** What the cover crop dialog needs from an upload in progress. */
export interface ProjectCoverUpload {
  /** Upload the cropped cover; the backend points the project at it. */
  upload: (cover: Blob) => void;
  uploading: boolean;
  /** Why the last attempt failed, shown inside the crop dialog. */
  error: string | null;
  /** True once the last attempt succeeded, which closes the dialog. */
  done: boolean;
  /** Forget the last attempt, when the dialog is dismissed. */
  reset: () => void;
}

/**
 * Replace a project's cover: upload the crop as an asset. The backend points
 * the project at it in the transaction that registers the upload (breatic#1532
 * design 4.6a), so once the upload is complete every listing that shows the
 * cover is read again, and the dialog stays busy until the live list lands.
 * The picture it replaces stays in the studio's assets.
 * @param projectId - The project whose cover this is.
 * @returns The upload action and its state.
 */
export function useProjectCover(projectId: string): ProjectCoverUpload {
  const t = useTranslation();
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationFn: async (cover: Blob): Promise<void> => {
      await uploadPicture(cover, {
        projectId,
        purpose: 'project_cover',
      });
    },
    onSuccess: () => invalidateProjectListings(queryClient, projectId),
  });

  const { mutate, reset, isPending, isSuccess, error } = mutation;

  const message = React.useMemo((): string | null => {
    if (error === null) return null;
    return pictureErrorMessage(error, t, {
      storage: 'studio.container.cover.error.storage',
      upload: 'studio.container.cover.error.upload',
    });
  }, [error, t]);

  const upload = React.useCallback((cover: Blob): void => mutate(cover), [mutate]);

  return React.useMemo(
    () => ({ upload, uploading: isPending, error: message, done: isSuccess, reset }),
    [upload, isPending, message, isSuccess, reset],
  );
}
