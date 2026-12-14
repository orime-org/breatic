// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which clouds the public build of web installs (inner#2181 design 4.15.1,
 * first paragraph; test spec PS-01, web part).
 *
 * The design names the module but not its export, so the cloud names are read
 * from every export: a list of names counts as those names, a map counts as
 * its keys. The public build installs Cloudflare and nothing else; another
 * edition replaces the list, so this holds for the public build only (design
 * 4.15.7 #15).
 */

import { describe, expect, it } from 'vitest';

/**
 * The cloud names an editions module lists across all its exports.
 * @param mod - The module namespace.
 * @returns The names, each once, in the order first seen.
 */
function installedCloudNames(mod: Record<string, unknown>): string[] {
  const names: string[] = [];
  for (const value of Object.values(mod)) {
    let found: unknown[] = [];
    if (Array.isArray(value)) found = value;
    else if (value instanceof Map) found = [...value.keys()];
    else if (value !== null && typeof value === 'object') found = Object.keys(value);
    for (const name of found) {
      if (typeof name === 'string' && !names.includes(name)) names.push(name);
    }
  }
  return names;
}

describe('PS-01 (web) the public editions list installs only cloudflare', () => {
  it('PS-01 web src/cloud/editions.ts lists exactly ["cloudflare"]', async () => {
    const mod = (await import('@web/cloud/editions')) as Record<string, unknown>;
    expect(installedCloudNames(mod)).toEqual(['cloudflare']);
  });
});
