// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { NODE_NAME_PREFIXES } from '@breatic/shared/mini-tools';

const ROOT = resolve(process.cwd(), '../..');

/**
 * The non-test source files of the packages that name things on screen.
 * @returns Repository-relative paths.
 */
function sourceFiles(): string[] {
  const out = execFileSync('git', ['ls-files', 'packages/web/src', 'packages/shared/src', 'packages/core/src', 'packages/collab/src', 'packages/worker/src'], { cwd: ROOT, encoding: 'utf8' });
  return out.split('\n').filter((path) => /\.tsx?$/.test(path) && !path.includes('/__tests__/') && !path.includes('/test-utils/'));
}

/** Files that hold a prefix's English spelling for a reason other than naming a node on screen. */
const PREFIX_SPELLED_ELSEWHERE: Readonly<Record<string, string>> = {
  'packages/shared/src/mini-tools/tools.ts': 'declares each tool output prefix, the key nodeNamePrefix reads',
  'packages/shared/src/mini-tools/words.ts': 'lists the prefixes the catalogs name',
  'packages/shared/src/i18n/value-names.ts': 'HDR there is a value name, kept as written',
  'packages/worker/src/handlers/mini-tool/run-video-tool.ts': 'names the uploaded file, never a node',
};

/** Files that keep an English default name for a reason other than showing it to the user. */
const ENGLISH_NAME_ELSEWHERE: Readonly<Record<string, string>> = {
  'packages/core/src/db/yjs-bootstrap.ts': 'names the first Space of a Project created before its name was stored',
  'packages/web/src/pages/_dev/PrimitivesGallery.tsx': 'a developer-only gallery page',
};

/** Web files whose English display words are read only by screen readers or build a catalog key. */
const DISPLAY_WORD_ELSEWHERE: Readonly<Record<string, string>> = {
  'packages/web/src/spaces/canvas/nodes/WebNode.tsx': 'an iframe\'s title, read only by screen readers',
  'packages/web/src/features/byok/byok-query.ts': 'Studio and Own are parts of a catalog key',
  'packages/web/src/spaces/three-d/viewfinder/camera-from-frame.ts': 'compares against the Free ratio code, shown through common.freeRatio',
};

/** An English word given to a visible label, title or placeholder, or chosen by a ternary as the text to show; the brand stays as written. */
const DISPLAY_WORD_LITERAL = /(?<![-\w])(label|title|placeholder)\s*[:=]\s*['"][A-Z][^'".]*[a-z][^'".]*['"]|\? ['"](?!Breatic['"])[A-Z][a-z]{2,}['"]/;

const PREFIX_LITERAL = new RegExp(`['"\`](${NODE_NAME_PREFIXES.map((p) => p.replace(/-/g, '\\-')).join('|')})['"\`-]`);
const ENGLISH_NAME_LITERAL = /['"](Image|Video|Audio|Text|File|Group|Note|Batch|Untitled|Canvas|Document|Timeline)['"]/;

/**
 * Lines of a file that are code, comments dropped.
 * @param path - Repository-relative path.
 * @returns The code lines.
 */
function codeLines(path: string): string[] {
  return readFileSync(resolve(ROOT, path), 'utf8').split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line));
}

/** Names a new node, file or Space gets read in the creator's language, never written in English in source (inner#2384). */
describe('source names follow the interface language', () => {
  const files = sourceFiles();

  it('passes every node name prefix through nodeNamePrefix', () => {
    const offenders = files.filter((path) => {
      if (path in PREFIX_SPELLED_ELSEWHERE) return false;
      const lines = codeLines(path);
      return lines.some((line) => PREFIX_LITERAL.test(line)) && !lines.some((line) => line.includes('nodeNamePrefix('));
    });
    expect(offenders).toEqual([]);
  });

  it('names nothing with a hard-coded English type word', () => {
    const offenders = files.filter((path) => !(path in ENGLISH_NAME_ELSEWHERE) && codeLines(path).some((line) => ENGLISH_NAME_LITERAL.test(line)));
    expect(offenders).toEqual([]);
  });

  it('shows no English word written into web source as display text', () => {
    const offenders = files
      .filter((path) => path.startsWith('packages/web/src/') && !path.includes('/components/ui/') && !path.includes('/pages/_dev/') && !(path in DISPLAY_WORD_ELSEWHERE))
      .flatMap((path) => codeLines(path).filter((line) => !line.includes('aria-label') && DISPLAY_WORD_LITERAL.test(line)).map((line) => `${path}: ${line.trim()}`));
    expect(offenders).toEqual([]);
  });
});
