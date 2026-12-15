// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The web build and the cloud it is served by (inner#2181 design 4.15.1 web
 * row and 4.15.7 #2; test spec PS-20).
 *
 * PS-20 calls the config function `vite build` runs, with `command: 'build'`,
 * instead of a real build: no web test runs a real build. `loadEnv` is
 * replaced so the case decides `CLOUD_PROVIDER` and the runtime `.env` is not
 * read. The public build's refusals and the absence of another cloud's
 * country lookup are in `vite-config-cloud.public-edition.test.ts`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

const env: Record<string, string> = {};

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

describe('PS-20 the build accepts the installed cloud', () => {
  it('PS-20 unset and cloudflare build with __CLOUD_PROVIDER__ "cloudflare"', async () => {
    const unset = await buildWith(undefined);
    expect(unset.error).toBeUndefined();
    expect(unset.define?.__CLOUD_PROVIDER__).toBe(JSON.stringify('cloudflare'));

    const cloudflare = await buildWith('cloudflare');
    expect(cloudflare.error).toBeUndefined();
    expect(cloudflare.define?.__CLOUD_PROVIDER__).toBe(JSON.stringify('cloudflare'));
  });
});
