// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { AnnotationNoticeRequest } from '@breatic/shared';

import { apiPost } from '@web/data/api/request';

export const annotationNoticesApi = {
  /**
   * `POST /projects/:pid/annotation-notices` — ask for the notices an annotation write calls for (inner#2342).
   * @param projectId - The Project the annotation is in.
   * @param request - Whom it mentions, whom its reply concerns, and where it is.
   * @returns How many people were told.
   * @throws {ApiException} When the request fails or the server returns an error envelope.
   */
  send(projectId: string, request: AnnotationNoticeRequest): Promise<{ told: number }> {
    return apiPost<{ told: number }, AnnotationNoticeRequest>(`/projects/${projectId}/annotation-notices`, request);
  },
};
