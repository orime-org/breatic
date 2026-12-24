// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Three projects: two split by which runtime a test needs, and the page
 * reader's service, which runs on Node in its own image
 * (`web-reader/vitest.config.ts`).
 *
 * Almost everything here runs inside workerd, the runtime this Worker is
 * deployed to, because the things worth testing have no Node equivalent to
 * stand in for them: R2 multipart uploads and `crypto.DigestStream`. A mock of
 * either would be a mock of what we believe the platform does.
 *
 * A test that reaches for neither belongs on Node, and says so by ending in
 * `.node.test.ts`. What sends it there is that starting an isolate costs time
 * the pool schedules rather than the test spends: `media-read-deadline` waits
 * on a 20ms timer, and under the pool its file was measured at 95ms, 5850ms
 * and 35788ms on three green CI runs of main. A budget cannot be written
 * against a quantity that moves by two orders of magnitude between runs, so
 * the tests whose subject is a duration are read off Node's clock.
 */

import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { configDefaults, defineConfig } from "vitest/config";
import { resolve } from "node:path";

/** Where both projects find this package's and shared's sources. */
const alias = {
  "@ingest/container": resolve(__dirname, "./container"),
  "@ingest": resolve(__dirname, "./src"),
  "@shared": resolve(__dirname, "../shared/src"),
};

/**
 * Tests named for Node, which the workers project leaves alone. The media
 * container's own tests are among them: it runs on Node, not workerd.
 */
const NODE_TESTS = "{src,container,scripts}/**/__tests__/**/*.node.test.ts";

/**
 * The tests that run real FFmpeg and read how it decodes or encodes. `INGEST_MEDIA_TESTS=image` leaves them out of
 * this run, as CI's package job does: they run in the production image with its FFmpeg build instead
 * (`scripts/test-container-in-image.sh`, the same paths).
 */
const MEDIA_TESTS = ["container/__tests__/**/*.node.test.ts", "src/__tests__/seek-landing-read.node.test.ts"];
const mediaTestsElsewhere = process.env.INGEST_MEDIA_TESTS === "image";

/**
 * The `--exclude` globs on the command line. vitest applies them to a run's
 * root config only, never to the projects below it, so each project here adds
 * them to its own `exclude` (another edition's check excludes the
 * `*.public-edition.*` files this way, inner#2181).
 */
const CLI_EXCLUDE: string[] = process.argv.flatMap((arg, i, argv) =>
  arg === "--exclude" && argv[i + 1] !== undefined ? [argv[i + 1]!] : arg.startsWith("--exclude=") ? [arg.slice("--exclude=".length)] : [],
);

const workers = defineConfig({
  plugins: [
    cloudflareTest({
      // The Worker's entry plus the Workflow only the tests bind
      // (workflows/__tests__/helpers/test-entry.ts).
      main: "./src/workflows/__tests__/helpers/test-entry.ts",
      // Everything the Worker runs against is declared here rather than read
      // from `wrangler.toml`: that file is one developer's own copy and is
      // not committed, so a test that needed it would only run on the machine
      // that happened to have one. The names are the code's own —
      // `env.BUCKET` — so a rename that misses this file turns the suite red
      // immediately.
      miniflare: {
        compatibilityDate: "2026-03-10",
        // The Sentry SDK needs `AsyncLocalStorage`, and the web-animation
        // model relay (`jobs/web-animation-model-relay.ts`) needs the request's
        // signal to see its container leave; wrangler.toml.template carries
        // the same flags for `wrangler dev` and deploys.
        compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
        r2Buckets: ["BUCKET"],
        // Bound, and deliberately with no image behind it. Declaring one
        // would make every run of this suite need Docker and a built image
        // for the sake of a step that is best-effort by design — while
        // leaving the binding out would let a finish that never reaches a
        // container pass for the ordinary case. What the tests exercise is
        // therefore the degraded one: the container refuses to construct
        // without an image, the read is written down and answers as nothing
        // found, and the upload still stands. That the container itself
        // works is measured against the real image.
        durableObjects: {
          MEDIA: { className: "MediaContainer", useSQLite: true },
          MINI_TOOL_STD1: { className: "MiniToolContainerStd1", useSQLite: true },
          MINI_TOOL_STD4: { className: "MiniToolContainerStd4", useSQLite: true },
          PRESENTATION_STATE_TEST: { className: "PresentationStateTestObject", useSQLite: true },
          PLAN_WRITE_TEST: { className: "PlanWriteTestObject", useSQLite: true },
          LONG_MEDIA: { className: "LongMediaJobTestObject", useSQLite: true },
          WEB_READER: { className: "WebReaderContainer", useSQLite: true },
          COMPLETIONS: { className: "CompletionOutbox", useSQLite: true },
        },
        // The Workflows and a test probe. The Workflows' routes and runs are
        // tested against stand-in bindings (workflows/__tests__/helpers/fake-workflow.ts);
        // these real ones make every other test's environment complete, and
        // with the probe they show what the platform does with the calls the
        // routes make (workflows/__tests__/platform-workflow.test.ts).
        workflows: {
          UPLOAD_FINISH_WORKFLOW: { name: "upload-finish", className: "UploadFinishWorkflow" },
          FETCH_WORKFLOW: { name: "fetch", className: "FetchWorkflow" },
          PEAKS_WORKFLOW: { name: "peaks", className: "PeaksWorkflow" },
          MEDIA_MEASURE_WORKFLOW: { name: "media-measure", className: "MediaMeasureWorkflow" },
          PROBE_WORKFLOW: { name: "probe", className: "ProbeWorkflow" },
        },
        // Values, kept apart from what any deployment holds: an assertion
        // written against a deployment's ports or domain turns every
        // configuration change into a red test about nothing.
        bindings: {
          // The secret wrangler holds in production. Tests sign their own
          // tickets with it, so what they hand the Worker is the same shape
          // our server mints rather than a fixture that only looks like one.
          INGEST_SHARED_SECRET: "test-ingest-secret",
          ALLOWED_ORIGINS: "https://app.test.example",
          // Read by ../../scripts/vitest-fast-check.mjs through process.env, which workerd fills from these bindings: the
          // machine running the tests says whether this is CI.
          CI: process.env.CI ?? "",
        },
      },
    }),
  ],
  test: {
    setupFiles: ["../../scripts/vitest-fast-check.mjs"],
    name: "workers",
    // The page reader's service runs on Node in its own image: its project is
    // web-reader/vitest.config.ts.
    exclude: ["**/node_modules/**", NODE_TESTS, "web-reader/**", ...CLI_EXCLUDE],
    // vitest's default is 5s, and one case here deliberately waits two real
    // seconds to tell a re-issued token's window from a carried-forward one.
    // Two seconds of head-room is not enough on a machine running the other
    // eight packages' suites beside this one; every other package in the repo
    // raises this for the same reason.
    testTimeout: 30_000,
    // workerd starts only after the two Node projects have finished. Started
    // beside them on CI, it dropped the pool's first connection to its runner
    // in about two runs of three (#1448), and miniflare 4.20260310.0 had no
    // listener for that error, so vitest exited 1 before the workers project
    // ran a file. The miniflare this pool brings handles it; the order stays,
    // as it costs nothing.
    sequence: { groupOrder: 1 },
  },
  resolve: { alias },
});

const node = defineConfig({
  test: {
    setupFiles: ["../../scripts/vitest-fast-check.mjs"],
    name: "node",
    include: [NODE_TESTS],
    exclude: [...configDefaults.exclude, ...(mediaTestsElsewhere ? MEDIA_TESTS : []), ...CLI_EXCLUDE],
    // The media container's tests run real ffmpeg jobs of several seconds, and CI runs these beside the other
    // packages' suites, as it does the workers project above. Hooks do such work too: the font set's
    // `beforeAll` runs its build script, about five seconds on an idle machine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
  resolve: { alias },
});

export default defineConfig({ test: { projects: [workers, node, "./web-reader/vitest.config.ts"] } });
