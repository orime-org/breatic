import { defineConfig } from 'vitest/config';
import path from 'path';
import { everyLocaleMessages } from './every-locale-messages.mjs';

const LOCALES_DIR = path.resolve(__dirname, '../../locales');

export default defineConfig({
  test: {
    environment: 'jsdom',
    setupFiles: ['../../scripts/vitest-fast-check.mjs', './vitest.setup.ts'],
    globals: true,
    css: true,
    // tests/smoke/, tests/visual/ and tests/consent/ are Playwright suites
    // (`pnpm test:smoke` / `pnpm test:visual` / `pnpm test:consent`); exclude
    // them from vitest so the two runners do not clash on `test()` globals.
    exclude: ['node_modules', 'dist', 'tests/smoke/**', 'tests/visual/**', 'tests/consent/**'],
    // 15s rather than vitest's 5s default: under turbo's cross-package
    // parallelism a test gets well under one core, and the 5s default was
    // failing @breatic/server's bcrypt invariant that passes in ~0.5s alone
    // (b35ae386). Raised everywhere so one package's contention does not
    // decide another's limit.
    testTimeout: 15_000,
    // Undo `vi.stubGlobal` before every test (vitest runs it from
    // `onBeforeTryTask`). A stubbed global otherwise stays for the rest of
    // the file: a crop-dialog test replaced `URL` with an object that cannot be
    // constructed, and the file's next test threw. Safe here because no
    // suite stubs in `beforeAll` and expects the stub to outlive a test.
    unstubGlobals: true,
    // A fresh fork per file: one shared fork kept every earlier file's module
    // copies and its one jsdom document, so the heap ran out on a full run and
    // a file could see what an earlier file left in the document (inner#2293).
    // Half the machine's cores run files side by side; CI also splits the
    // files into shards.
    pool: 'forks',
    maxWorkers: '50%',
    isolate: true,
    // Node's default heap is about 4 GB. The 10 MiB body timing cases alone
    // need close to that (measured: pass at 4096, fail at 3584).
    execArgv: ['--max-old-space-size=8192'],
  },
  resolve: {
    alias: {
      '@web': path.resolve(__dirname, './src'),
      // Mirror vite.config.mts so vitest can resolve `@locales/*.json`
      // imports from src/i18n/locale-bootstrap.ts (and any test that
      // transitively imports it, e.g. via TopBar → LangSwitcher).
      '@locales': LOCALES_DIR,
      '@three-build': path.resolve(__dirname, 'node_modules/three/build'),
    },
  },
  // Same define as vite.config.mts, so tests run the code the build ships.
  define: {
    '__EVERY_LOCALE_MESSAGES__': JSON.stringify(everyLocaleMessages(LOCALES_DIR)),
  },
  esbuild: {
    jsx: 'automatic',
  },
});
