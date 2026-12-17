// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(process.cwd(), 'src');

/**
 * Lists the source files under a directory, tests left out.
 * @param dir - Where to start.
 * @returns Absolute paths of the .ts and .tsx files.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

/**
 * Finds the memos whose value calls `t(` while their dependencies name `t`
 * and not the active locale.
 * @param text - A source file.
 * @returns The 1-based line of each such memo.
 */
function staleMemos(text: string): number[] {
  const lines: number[] = [];
  for (const match of text.matchAll(/useMemo\(/g)) {
    let depth = 1;
    let end = match.index + match[0].length;
    while (end < text.length && depth > 0) {
      if (text[end] === '(') depth += 1;
      if (text[end] === ')') depth -= 1;
      end += 1;
    }
    const call = text.slice(match.index + match[0].length, end - 1);
    const deps = /,\s*\[([^\]]*)\]\s*,?\s*$/.exec(call);
    if (deps === null) continue;
    const names = deps[1]!.split(',').map((name) => name.trim());
    if (names.includes('t') && !names.includes('locale') && /\bt\(/.test(call.slice(0, deps.index))) {
      lines.push(text.slice(0, match.index).split('\n').length);
    }
  }
  return lines;
}

/**
 * `useTranslation` returns the same `t` in every language, so a memo keyed on
 * `t` keeps the old language after a switch (inner#2384); such a memo also
 * names the active locale among its dependencies.
 */
describe('memos that translate', () => {
  it('list the active locale among their dependencies', () => {
    const stale = sources(SRC).flatMap((path) => staleMemos(readFileSync(path, 'utf8')).map((line) => `${relative(SRC, path)}:${line}`));
    expect(stale).toEqual([]);
  });
});
