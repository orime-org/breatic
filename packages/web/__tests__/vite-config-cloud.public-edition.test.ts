// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What only the public web build holds (inner#2181 design 4.15.1 web row,
 * 4.15.3 and 4.15.7 #1, #2, #15; test spec PS-20, PS-21): it installs
 * Cloudflare alone, so another cloud is refused, and its source carries no
 * other cloud's country lookup.
 *
 * PS-20 calls the config function `vite build` runs, with `command: 'build'`,
 * instead of a real build: no web test runs a real build. `loadEnv` is
 * replaced so the case decides `CLOUD_PROVIDER` and the runtime `.env` is not
 * read. A real `vite build` still has to show the third build exits non-zero.
 *
 * PS-21 searches the web source the bundle is built from, tests excluded, for
 * any country lookup other than Cloudflare's trace: a text file fetched for it,
 * or a country request header. The search of `packages/web/dist` after a real
 * build is still owed.
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const env: Record<string, string> = {};

/** The address the edition error names (design 4.15.7 #1), held apart as `SALES_EMAIL` is. */
const CONTACT = 'contact@breatic.ai';

// Only the two names the config and `dev-ports.mts` import, and plugins that
// play no part in `define`: the real modules load esbuild, which refuses to
// start under jsdom.
vi.mock('vite', () => ({
  defineConfig: <T>(config: T): T => config,
  loadEnv: (): Record<string, string> => ({ ...env }),
}));
vi.mock('@vitejs/plugin-react', () => ({ default: () => ({ name: 'react' }) }));
vi.mock('@tailwindcss/vite', () => ({ default: () => ({ name: 'tailwindcss' }) }));
vi.mock('rollup-plugin-visualizer', () => ({ visualizer: () => ({ name: 'visualizer' }) }));
vi.mock('@sentry/vite-plugin', () => ({ sentryVitePlugin: () => ({ name: 'sentry' }) }));

/** The define block and the error, if any, of one build's config. */
type BuildOutcome = { define?: Record<string, unknown>; error?: Error };

/**
 * Resolve the build config with one `CLOUD_PROVIDER`.
 * @param cloud - The value, or undefined to leave it unset.
 * @returns The define block, or the error the config threw.
 */
async function buildWith(cloud: string | undefined): Promise<BuildOutcome> {
  for (const key of Object.keys(env)) delete env[key];
  if (cloud !== undefined) env.CLOUD_PROVIDER = cloud;
  vi.resetModules();
  const configFn = (await import('../vite.config.mts')).default as unknown as (
    configEnv: { command: 'build'; mode: string; isSsrBuild: boolean; isPreview: boolean },
  ) => { define?: Record<string, unknown> };
  try {
    return { define: configFn({ command: 'build', mode: 'production', isSsrBuild: false, isPreview: false }).define };
  } catch (error) {
    return { error: error as Error };
  }
}

afterEach(() => {
  for (const key of Object.keys(env)) delete env[key];
});

describe('PS-20 the public build accepts only the installed cloud', () => {
  it('PS-20 a cloud this build does not install is refused naming cloudflare', async () => {
    const other = await buildWith('examplecloud');
    expect(other.error).toBeInstanceOf(Error);
    expect(other.error?.message).not.toMatch(/CLOUD_PROVIDER must be cloudflare or /);
    expect(other.error?.message).toContain(
      `CLOUD_PROVIDER=examplecloud is not available in this edition. Supported: cloudflare. For other cloud editions, contact ${CONTACT}.`,
    );
  });
});

/**
 * Every non-test source file under a directory.
 * @param dir - The directory.
 * @returns Absolute paths.
 */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => !file.split(path.sep).includes('__tests__') && !/\.test\.[cm]?[jt]sx?$/.test(file));
}

describe('PS-21 the public bundle carries no other cloud country lookup', () => {
  it('PS-21 no web source that goes into the build fetches a text file or names a country header', () => {
    // A text file fetched for the country, or a header named like one (`X-…-Country`, `CF-IPCountry`).
    const lookups = [/\/[\w-]+\.txt['"`]/g, /['"`](?:x|cf)-[\w-]*country['"`]/gi];
    const hits = sourceFiles(path.resolve(__dirname, '../src')).flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      return lookups
        .flatMap((pattern) => [...text.matchAll(pattern)].map((match) => match[0]))
        .map((needle) => `${path.relative(path.resolve(__dirname, '..'), file)}: ${needle}`);
    });
    expect(hits).toEqual([]);
  });
});
