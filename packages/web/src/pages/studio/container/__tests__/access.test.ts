// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';

import { canCreateInStudio } from '@web/pages/studio/container/access';
import type { StudioRole } from '@web/pages/studio/shared/studio-types';

describe('studio access — canCreateInStudio (spec §0.2/§8.2 create gate)', () => {
  const MATRIX: ReadonlyArray<[StudioRole | null, boolean]> = [
    ['admin', true],
    ['maintainer', true],
    ['guest', false],
    [null, false],
  ];
  it.each(MATRIX)('role=%s → canCreate=%s', (role, expected) => {
    expect(canCreateInStudio(role)).toBe(expected);
  });
});
