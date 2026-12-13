// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The annotation rule pages render controls from. It lives in
 * `@breatic/shared` because collab enforces the same answer on every
 * annotation write (inner#2291): may post = Commenter or above, rewrite = the
 * author, remove = the author or the owner.
 */
export {
  annotationRights,
  canComment as canPostAnnotations,
  type AnnotationRights,
  type RightsInput,
} from '@breatic/shared';
