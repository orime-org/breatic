// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The reset a single-process vitest config (`scripts/vitest-file-isolation.mjs`)
 * does after each test file. The
 * module runner keeps a `vi.mock` factory in the metadata of the module it
 * replaces and reads it from there before the current file's mocks, so the
 * reset has to leave no module carrying one; otherwise a later file that
 * mocks the same module its own way gets the earlier file's factory result.
 * The order-dependent failure itself needs two files and is not reproduced
 * here.
 */
import { expect, it, vi } from 'vitest';

import { resetModulesBetweenFiles } from '../../../../../scripts/vitest-file-isolation.mjs';

/**
 * The ids of the modules whose metadata carries a mock.
 * @returns The ids.
 */
function modulesCarryingAMock(): string[] {
  const state = (globalThis as { __vitest_worker__?: { evaluatedModules: { idToModuleMap: Map<string, { meta?: object }> } } }).__vitest_worker__;
  return [...state!.evaluatedModules.idToModuleMap]
    .filter(([, node]) => node.meta !== undefined && 'mockedModule' in node.meta)
    .map(([id]) => id);
}

it('leaves no module carrying a factory mock once the file is over', async () => {
  vi.doMock('@web/test-utils/__tests__/fixtures/two-functions', () => ({ first: vi.fn(), second: vi.fn() }));
  await import('@web/test-utils/__tests__/fixtures/two-functions');
  expect(modulesCarryingAMock().some((id) => id.endsWith('two-functions.ts'))).toBe(true);
  resetModulesBetweenFiles();
  expect(modulesCarryingAMock()).toEqual([]);
  vi.doUnmock('@web/test-utils/__tests__/fixtures/two-functions');
});
