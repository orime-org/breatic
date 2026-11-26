// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';

import { projectsApi } from '@web/data/api/projects';
import { studiosApi } from '@web/data/api/studios';

// A cover or an avatar is an uploaded asset, and the backend points the
// project or the studio at it when the upload registers (breatic#1532): the
// browser neither sends the bytes nor sets the pointer.
describe('pointing at an uploaded picture', () => {
  it('no longer sets a project cover or a studio avatar from the browser', () => {
    expect('setCover' in projectsApi).toBe(false);
    expect('setAvatar' in studiosApi).toBe(false);
  });

  it('no longer uploads avatar bytes directly', () => {
    expect('uploadAvatar' in studiosApi).toBe(false);
  });
});
