// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What an Agent's code may import; that it runs shut off is tested in the client itself (packages/desktop/e2e). */

import { describe, expect, it } from 'vitest';

import { withModules } from '@web/pages/agent-host/model-script';

describe('withModules', () => {
  const addresses = { three: 'blob:t', 'three/addons/utils/BufferGeometryUtils.js': 'blob:u' };

  it('points the imports of three at our copy, and nothing else that reads alike', () => {
    expect(withModules([
      'import * as THREE from \'three\';',
      'import { Mesh } from "three"',
      'import{Group}from\'three\'',
      'import { mergeGeometries } from \'three/addons/utils/BufferGeometryUtils.js\';',
      'const late = await import(\'three\');',
      'mesh.name = \'three\'; import x from \'./three\';',
    ].join('\n'), addresses)).toBe([
      'import * as THREE from \'blob:t\';',
      'import { Mesh } from "blob:t"',
      'import{Group}from\'blob:t\'',
      'import { mergeGeometries } from \'blob:u\';',
      'const late = await import(\'blob:t\');',
      'mesh.name = \'three\'; import x from \'./three\';',
    ].join('\n'));
  });
});
