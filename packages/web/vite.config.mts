import { defineConfig, loadEnv } from 'vite';
import { buildInfo } from '../../scripts/release.mjs';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'fs';
import path from 'path';
import { visualizer } from 'rollup-plugin-visualizer';
import { sentryVitePlugin } from '@sentry/vite-plugin';
import { resolveDevPort } from './dev-ports.mjs';
import { resolveProxyTargets } from './proxy-targets.mjs';
import { everyLocaleMessages } from './every-locale-messages.mjs';

// need to add breatic Index to serve
// import sirv from 'sirv'
// const breaticIndex = path.resolve(__dirname, './breatic');

const LOCALES_DIR = path.resolve(__dirname, '../../locales');

/** Where to ask for another cloud's edition. */
const EDITIONS_CONTACT = 'contact@breatic.ai';

/**
 * The clouds this build installs: the keys of `installedClouds` in
 * `src/cloud/editions.ts` (inner#2181), which another edition's build
 * replaces. Read as text because the config bundler cannot follow the
 * `@web/*` imports that module makes.
 * @returns The cloud names, in the order listed.
 * @throws {Error} When the module declares no `installedClouds` object.
 */
function installedCloudNames(): string[] {
  const source = readFileSync(path.resolve(__dirname, 'src/cloud/editions.ts'), 'utf8');
  const list = /export const installedClouds\b[^=]*=\s*\{([^}]*)\}/.exec(source)?.[1];
  if (list === undefined) throw new Error('src/cloud/editions.ts declares no installedClouds object');
  return list.split(',').map((entry) => entry.replace(/:.*$/s, '').trim()).filter(Boolean);
}

export default defineConfig(({ command, mode }) => {
  // Load .env from the monorepo root (shared by backend + frontend). The third
  // arg is an empty prefix, which makes loadEnv return EVERY var rather than
  // only the VITE_-prefixed ones. Reading a var here does not ship it to the
  // client; only `define` and import.meta.env do.
  const env = loadEnv(mode, path.resolve(__dirname, '../..'), '');
  const sentryAuthToken = env.VITE_SENTRY_AUTH_TOKEN;
  // COOKIE_DOMAIN normalised as cookieDomainHost() does on the server.
  const siteDomain = (env.COOKIE_DOMAIN ?? '').trim().replace(/^\.+/, '').toLowerCase();
  // The cloud serving this build (inner#2181), the deployment's one
  // CLOUD_PROVIDER: a cloud this build does not install would ship a build
  // that asks for the visitor's country where nothing answers.
  const cloud = (env.CLOUD_PROVIDER ?? '').trim() || 'cloudflare';
  const installed = installedCloudNames();
  if (!installed.includes(cloud)) {
    throw new Error(
      `CLOUD_PROVIDER=${cloud} is not available in this edition. Supported: ${installed.join(', ')}. ` +
      `For other cloud editions, contact ${EDITIONS_CONTACT}.`,
    );
  }

  // Dev-server port + proxy targets, derived from .env so several worktrees can
  // run `pnpm dev` at once without fighting over the same ports (#1831).
  // Defaults reproduce the single-worktree setup exactly, so an .env without
  // these vars behaves as before. Shared with playwright.config.ts so the smoke
  // target can never aim at a port the dev server did not bind.
  const devPort = resolveDevPort(mode, __dirname);
  const { apiTarget: devApiTarget, wsTarget: devWsTarget } =
    resolveProxyTargets(mode, __dirname);
  // Sentry plugin only with a token AND on `build`: dev must never cut a
  // release or upload source maps.
  const useSentryPlugin = Boolean(sentryAuthToken && command === 'build');

  return {
    // Load .env from monorepo root so frontend + backend share one file
    envDir: path.resolve(__dirname, '../..'),
    define: {
      // Whether a product analytics vendor is configured (inner#1442). A
      // literal, so a build without one drops the analytics code entirely.
      '__ANALYTICS_CONFIGURED__': JSON.stringify(
        Boolean(env.VITE_AMPLITUDE_API_KEY?.trim() || env.VITE_GOOGLE_ADS_TAG_ID?.trim()),
      ),
      // The keys `tInEveryLocale` reads back in every language, which the
      // entry carries beside the one catalog a user downloads (#1374).
      '__EVERY_LOCALE_MESSAGES__': JSON.stringify(
        everyLocaleMessages(LOCALES_DIR),
      ),
      // Picks the visitor-country lookup (`consent-decision.ts`).
      '__CLOUD_PROVIDER__': JSON.stringify(cloud),
    },
    plugins: [
      react(),
      {
        name: 'breatic-build-version',
        apply: 'build',
        generateBundle() {
          const releaseVersion = env.VITE_RELEASE_VERSION || '0.0.0-dev';
          const revision = releaseVersion === '0.0.0-dev' && !/^[a-f0-9]{40}$/.test(env.VITE_APP_VERSION || '')
            ? 'unknown' : env.VITE_APP_VERSION || 'unknown';
          const info = buildInfo(releaseVersion, revision);
          this.emitFile({
            type: 'asset',
            fileName: 'app-version.json',
            source: JSON.stringify({ version: env.VITE_APP_VERSION || 'unknown', ...info }) + '\n',
          });
        },
      },
      // Tailwind 4 vite plugin — processes `@import "tailwindcss"` +
      // `@theme {}` directives in CSS and generates utility classes.
      // Replaces the v3 PostCSS plugin path. No JS config: there is no
      // `@config` directive in any CSS, so a tailwind.config.ts is never
      // loaded — every token lives in CSS `@theme` (tokens.css). The old
      // config was removed 2026-06-13 (dead: not loaded, its space/btn/
      // avatar/icon utilities had 0 usages, text-base comes from @theme).
      tailwindcss(),
      // svg-icons plugin removed by the web v14 reset (src/assets/svg/ was
      // deleted); re-add per future PR if any module needs sprite icons.
      ...(useSentryPlugin
        ? [
          sentryVitePlugin({
            org: 'orime',
            project: 'breatic_web',
            authToken: sentryAuthToken,
            release: { name: env.VITE_APP_VERSION, inject: true },
            telemetry: false,
            errorHandler: (err: Error) => {
              const msg = err.message || '';
              if (msg.includes('original location')) {
                return;
              }
              console.warn('[sentry-vite-plugin]', err);
            },
          }),
        ]
        : []),
      // Writes a bundle-size report to dist/breatic/stats.html — open it after
      // a build to see what each chunk weighs.
      visualizer({
        open: false,
        filename: path.resolve(__dirname, 'dist/breatic/stats.html'),
        gzipSize: true,
      }),
    ],
    // Served from the nginx root, identically in dev and in a build. Sub-path
    // hosting is not supported: this is hard-coded, and same-origin is a
    // requirement anyway — the frontend resolves the API and WebSocket URLs
    // from `window.location` (`data/yjs/collab-socket.tsx`).
    base: '/',
    root: path.resolve(__dirname, 'src'),
    publicDir: path.resolve(__dirname, 'public'),
    resolve: {
      alias: {
        '@web': path.resolve(__dirname, './src'),
        '@locales': LOCALES_DIR,
        // three.js as text for the code a local Agent writes (model-script.ts); the package exports no path to these files.
        '@three-build': path.resolve(__dirname, 'node_modules/three/build'),
      },
    },
    // No optimizeDeps.exclude: the only entry here was @ffmpeg/ffmpeg and
    // @ffmpeg/util, and neither is a dependency of this package nor imported
    // anywhere under src — excluding them from pre-bundling asked Vite to make
    // an exception for something it never sees.
    optimizeDeps: {
      // `hash-wasm` is reached only from `data/upload/hash-worker.ts`, which
      // the app loads as a Worker entry of its own. The startup scan crawls
      // the main module graph, so nothing under that worker is seen until the
      // worker is constructed — the first upload of the session. Vite then
      // finds a new dependency, re-bundles, and reloads the page ("optimized
      // dependencies changed. reloading"), which lands on the tab-close guard
      // while that very upload is in flight and asks the user whether to
      // leave. Naming it here has it pre-bundled at server start instead.
      include: ['hash-wasm'],
    },
    worker: {
      format: 'es', // ES module type
    },
    build: {
      target: 'esnext',
      // dist/breatic is what `Dockerfile.web` copies straight into the nginx
      // web root — renaming it breaks the image build, not just this config.
      outDir: path.resolve(__dirname, 'dist/breatic'),
      emptyOutDir: true,
      sourcemap: true, // Required — the Sentry plugin uploads these.
      rollupOptions: {
        input: path.resolve(__dirname, 'src/index.html'),
        onwarn(warning, defaultHandler) {
          // Silence Rollup's "Can't resolve original location of error"
          // sourcemap noise from third-party packages. Measured 2026-07-31:
          // a full build emits zero such warnings, most likely because
          // `sourcemapIgnoreList` below already tells Rollup to stop chasing
          // third-party maps. The filter stays anyway — unlike the `antd`
          // conditions removed alongside it, this one is not about a package
          // we deleted; any dependency can start emitting these after an
          // upgrade, and a filter that costs one string compare is cheaper
          // than rediscovering why the build output got noisy.
          const msg = String(warning.message || '');
          if (msg.includes('sourcemap') && msg.includes('original location')) {
            return;
          }
          defaultHandler(warning);
        },
        output: {
          entryFileNames: 'assets/[name]-[hash].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
          // Mark node_modules as an ignore list so Rollup stops trying to
          // resolve third-party source maps (the "Can't resolve original
          // location" warnings above).
          sourcemapIgnoreList: (sourcePath: string) => sourcePath.includes('node_modules'),
          // Every branch here is checked against a real build: a branch that
          // never fires produces no chunk, and the nine that did nothing were
          // removed on 2026-07-31 (antd, lottie-web, video.js, wavesurfer,
          // react-moveable, swiper, i18next, dompurify, ali-oss — none of them
          // reach the bundle, verified against the `sources` list in the
          // emitted sourcemaps, which names every module that got in;
          // react-moveable has since entered it and has the branch below).
          //
          // Before adding a branch, confirm the package actually lands in the
          // bundle; before trusting one, confirm its chunk is still emitted
          // AND that it holds what its name says. A stale branch is invisible
          // — it costs nothing at build time and reads as if the package were
          // still split out — and so is an over-matching one: it emits a chunk
          // of the right name full of packages nobody meant to put there.
          //
          // Match on package boundaries. Substrings collect far more than they
          // read as: pnpm writes peer dependencies into directory names
          // (`@dnd-kit+core@6.3.1_react-dom@19.2.8_react@19.2.8`), and `react/`
          // appears in every `lucide-react/`, `@ai-sdk/react/`, `@tiptap/react/`
          // and `@xyflow/react/` path. Keyed on substrings, this branch put 93
          // packages in the chunk that carries React — the AI SDK, ProseMirror,
          // @tiptap, Sentry, zod and 40 Radix primitives — and every entry
          // preloads it, so a login form downloaded the chat runtime and the
          // rich-text editor (#142).
          manualChunks(id) {
            // Vite's preload helper is imported by every chunk that holds a
            // dynamic import, `ProjectPage` included. Left to land beside the
            // loaders it would drag that 1.8 MB chunk along on every release:
            // the loaders change each time, so the filename `ProjectPage`
            // writes for the helper changes with them. It holds no page
            // filenames of its own, so its own chunk stays byte-identical.
            if (id.includes('vite/preload-helper')) {
              return 'preload-helper';
            }
            if (/[\\/]src[\\/]app[\\/]route-imports\./.test(id)) {
              return 'route-imports';
            }
            // The eager scene owner and lazy model readers share this error contract and its wording; neither module imports anything at runtime.
            if (/[\\/]src[\\/]spaces[\\/]three-d[\\/]model-import-(errors|error-text)\.ts$/.test(id)) {
              return 'model-import-errors';
            }
            // The eager scene editor and the lazy viewport both read a camera's frame ratio; the module imports nothing at runtime.
            if (/[\\/]src[\\/]spaces[\\/]three-d[\\/]viewfinder[\\/]viewfinder-ratio\.ts$/.test(id)) {
              return 'viewfinder-ratio';
            }
            // The eager appearance panel and the lazy viewport both judge part pictures against the texture budget; at runtime the two modules import only each other.
            if (/[\\/]src[\\/]spaces[\\/]three-d[\\/](look-texture-budget|texture-upload-bytes)\.ts$/.test(id)) {
              return 'look-texture-budget';
            }
            // The canvas panels and the lazy 3D inspector both keep a value stable by content; the module imports only React.
            if (/[\\/]src[\\/]lib[\\/]use-content-stable\.ts$/.test(id)) {
              return 'use-content-stable';
            }
            // Shared overlay code and icons stay independent of the route that opens them.
            if (/[\\/]src[\\/]lib[\\/]overlay-focus\.ts$/.test(id)
              || /[\\/]node_modules[\\/]lucide-react[\\/]dist[\\/]esm[\\/]icons[\\/](upload|triangle-alert|folder-open|lock)\.m?js$/.test(id)) {
              return 'overlay-shared';
            }
            // The switch is drawn by the project page and by the lazy 3D inspector alike.
            if (/[\\/]src[\\/]components[\\/]ui[\\/]switch\.tsx$/.test(id)
              || /[\\/]node_modules[\\/]@radix-ui[\\/]react-switch[\\/]/.test(id)) {
              return 'switch';
            }
            // The canvas selection frame on the project page and the lazy Timeline layer handles both draw with
            // react-moveable; these are it and the packages it pulls in.
            if (/[\\/]node_modules[\\/](react-moveable|gesto|css-styled|react-css-styled|css-to-mat|framework-utils|overlap-area|@daybrush[\\/]utils|@egjs[\\/](agent|children-differ|list-differ)|@scena[\\/](dragscroll|event-emitter|matrix))[\\/]/.test(id)) {
              return 'moveable';
            }
            // The template style words (inner#1817) download on demand, one
            // chunk per locale, English included; `verify-chunks.mjs` checks
            // they stay out of the entry closure.
            const styles = id.startsWith(LOCALES_DIR)
              ? /^[\\/]template-styles[\\/]([\w-]+)\.json$/.exec(id.slice(LOCALES_DIR.length))?.[1]
              : undefined;
            if (styles !== undefined) {
              return `template-styles-${styles}`;
            }
            // The Agent role templates (inner#2250) download on demand the
            // same way, one chunk per locale, when a role dialog opens.
            const roles = id.startsWith(LOCALES_DIR)
              ? /^[\\/]agent-roles[\\/]([\w-]+)\.json$/.exec(id.slice(LOCALES_DIR.length))?.[1]
              : undefined;
            if (roles !== undefined) {
              return `agent-roles-${roles}`;
            }
            // Each non-English catalog, with its model words, is one `import()`
            // chunk under a fixed name, which `verify-chunks.mjs` reads: Vite's JSON modules
            // leave no `sources` in the sourcemap to recognise them by.
            const locale = id.startsWith(LOCALES_DIR)
              ? /^[\\/](?:model-catalog[\\/])?([\w-]+)\.json$/.exec(id.slice(LOCALES_DIR.length))?.[1]
              : undefined;
            if (locale !== undefined && locale !== 'en') {
              return `locale-${locale}`;
            }
            if (!id.includes('node_modules')) return;
            if (
              /[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(
                id,
              )
            ) {
              return 'react-vendor';
            }
            // The canvas engine and the usage chart (Recharts) both use these three; on their own, opening the chart leaves the engine alone.
            if (/[\\/]node_modules[\\/](d3-color|d3-interpolate|use-sync-external-store)[\\/]/.test(id)) {
              return 'chart-shared';
            }
            if (/[\\/]node_modules[\\/]@xyflow[\\/]/.test(id)) {
              return 'xyflow';
            }
            // mammoth is in the bundle but deliberately NOT split out: in its
            // own chunk its internal deps blow up with `createBodyReader is
            // undefined`.
            if (/[\\/]node_modules[\\/]xlsx[\\/]/.test(id)) {
              return 'xlsx';
            }
            // Split only what a page chunk alone reaches. A group that shared
            // code also touches is pulled into every user's first load:
            // splitting @tiptap/prosemirror/@blocknote measured the login
            // page up from 1,066,370 to 2,191,307 bytes, and the AI SDK
            // pushed 68,940 of its own onto it. These three are reached from
            // ProjectPage and nowhere else, so they cache on their own while
            // a release that touches our code leaves them byte-identical.
            if (/[\\/]node_modules[\\/]katex[\\/]/.test(id)) {
              return 'katex';
            }
            if (/[\\/]node_modules[\\/](highlight\.js|lowlight)[\\/]/.test(id)) {
              return 'highlight';
            }
            if (/[\\/]node_modules[\\/](yjs|lib0|y-protocols)[\\/]/.test(id)) {
              return 'yjs-vendor';
            }
          },
        },
      },
    },
    server: {
      port: devPort,
      // The dev server is the single same-origin entry point for local and LAN
      // browsers; API and collaboration remain behind its proxies.
      host: true,
      // Fail instead of silently taking the next free port. Vite's default is
      // to hop 8000 -> 8001 when the port is busy, but playwright builds its
      // baseURL from VITE_DEV_PORT — so a silent hop points the smoke run at
      // whatever else is on 8000, which with several worktrees running is
      // another worktree's frontend (#1831). Every other collision in this
      // setup fails loudly; this was the last one that degraded quietly.
      strictPort: true,
      // Influencer sites are `<label>.partner.<COOKIE_DOMAIN>` (inner#2157).
      // Browsers refuse a session cookie scoped to `localhost`, so local
      // site-wide sign-in runs on a `.test` domain mapped to this machine,
      // whose hosts the dev server must answer.
      ...(siteDomain ? { allowedHosts: [siteDomain, `.${siteDomain}`] } : {}),
      open: '/',
      // Dev server, API and Collab run on three different ports — different
      // origins from the browser's perspective. Proxy /api and /ws
      // through Vite so frontend code can use relative URLs (same-origin)
      // in dev just like it does in prod (where nginx does the same job).
      // Dev proxy MUST target the local services spun up by `pnpm dev` /
      // `pnpm dev:collab` / `pnpm db:migrate` — never a remote deployment.
      // Pointing these at thinkai.cc / breatic.ai silently routes every
      // developer's traffic to shared infra and makes local code changes
      // untestable (see BUG-2 post-mortem).
      proxy: {
        '/api/': {
          target: devApiTarget,
          changeOrigin: true,
        },
        // Yjs client connects to `/ws` (without trailing slash), so proxy key
        // must also match `/ws` to avoid bypassing Vite proxy in dev.
        '/ws': {
          target: devWsTarget,
          ws: true,
          changeOrigin: true,
          // Explicit cookie forwarding on the WS upgrade request.
          // `http-proxy` (under the hood) forwards request headers on
          // HTTP proxies by default, but the WS-upgrade code path has
          // historically been less reliable about `Cookie` when
          // `changeOrigin: true` rewrites the Host header — issues
          // open against http-party/node-http-proxy track this. The
          // `proxyReqWs` hook is the documented way to guarantee the
          // session cookie reaches the collab process (at `devWsTarget`,
          // derived from `COLLAB_PORT`) so `onAuthenticate` can parse it
          // out of `requestHeaders.cookie` — collab looks the cookie up
          // by `sessionCookieName()`, which is deployment-scoped (#1831),
          // so nothing here may assume a literal name. Without this hook
          // the WS auth fails
          // (4401) even when the same browser session can hit /api
          // fine, because the API proxy keeps the cookie and the WS
          // proxy was silently dropping it.
          configure(proxy) {
            proxy.on('proxyReqWs', (proxyReq, req) => {
              if (req.headers.cookie) {
                proxyReq.setHeader('Cookie', req.headers.cookie);
              }
            });
          },
        },
      },
    },
  };
});
