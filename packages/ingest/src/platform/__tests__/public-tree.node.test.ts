// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The public tree holds only the platform interface and the Cloudflare
 * implementation (inner#2181 design 4.15.1 ingest row, 4.15.3, 4.15.7 items 4
 * and 11; private-repo split test spec PS-23, PS-26, PS-38). Layer `unit`, on
 * Node, reading files.
 *
 * "The public tree" is what this repository tracks: files are listed with
 * `git ls-files` (and must still be on disk), so the private repository's
 * overlay, copied in untracked (design 4.15.2), is not part of what these
 * cases read, as the repo-lint overlay check reads the index (design 4.15.7
 * item 4).
 *
 * PS-26 is a count-and-run check; what a file read can assert is here: every
 * ingest test file of the baseline commit 6394be60b7 (design 4.15.7 item 12)
 * is still present unless design 4.15.3 moves it, and nothing of another
 * cloud is left in its place. The moved files are named one by one, by
 * digest, in repo-lint's `public-edition-only`; these cases hold the shape the
 * public package keeps. Running the suites and comparing skip counts is the
 * run's job.
 */

import { builtinModules } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { importsOf, internalTarget, isTestCode, PKG, publicSources, tracked } from "./helpers/public-tree-files.js";

/** The ingest manifest's declared packages. */
function declaredPackages(): Set<string> {
  const manifest = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  return new Set(Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }));
}

/**
 * The package an import specifier names: its scope and name, or its name.
 * @param specifier - The import specifier.
 * @returns The package name.
 */
function packageOf(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

/** Workspace aliases a source may import through besides `@ingest/`. */
const OTHER_ALIASES = ["@shared/", "@provider/"];

describe("PS-23 the public ingest tree has no other cloud's branch and no /invoke entry", () => {
  it("PS-23 no non-test source imports a platform directory other than cloudflare/", () => {
    const offending = publicSources().flatMap((path) =>
      importsOf(readFileSync(join(PKG, path), "utf8"))
        .filter((specifier) => /platform\/(?!cloudflare\/)[\w-]+\//u.test(specifier))
        .map((specifier) => `${path} -> ${specifier}`),
    );
    expect(offending).toEqual([]);
  });

  it('PS-23 no non-test source contains the string "/invoke"', () => {
    const naming = publicSources().filter((path) => readFileSync(join(PKG, path), "utf8").includes('"/invoke"'));
    expect(naming).toEqual([]);
  });

  it("PS-23 src/platform/ holds only types.ts and cloudflare/ outside __tests__", () => {
    const entries = new Set(
      tracked("src/platform")
        .map((path) => path.slice("src/platform/".length).split("/")[0]!)
        .filter((entry) => entry !== "__tests__"),
    );
    expect([...entries].sort()).toEqual(["cloudflare", "types.ts"]);
  });

  it("PS-23 the Worker has one entry, src/index.ts", () => {
    expect(tracked("src").filter((path) => /(^|[/-])entry\.ts$/u.test(path) && !isTestCode(path))).toEqual([]);
    expect(existsSync(join(PKG, "src/index.ts"))).toBe(true);
  });
});

/** The private-repo split test spec PS-38's names: the helpers only the other cloud's store has. */
const SPLIT_STORE_NAMES = ["partitionOf", "countingBusy", "storedJobBytes", "openStoredJobDatabase"] as const;

/** The two contracts both platforms run (design 4.15.3 row 4). */
const SHARED_CONTRACTS = [
  "src/platform/__tests__/contracts/outbox-contract.ts",
  "src/platform/__tests__/contracts/long-media-store-contract.ts",
] as const;

describe("PS-38 the public outbox and long-media store contracts hold no part of another cloud's store", () => {
  it.each(SHARED_CONTRACTS.map((path) => [path]))("PS-38 %s names none of that store's helpers", (path) => {
    const text = readFileSync(join(PKG, path), "utf8");
    const found = SPLIT_STORE_NAMES.filter((name) => text.toLowerCase().includes(name.toLowerCase()));
    expect(found).toEqual([]);
  });

  it.each(SHARED_CONTRACTS.map((path) => [path]))("PS-38 %s reaches the platform only through src/platform/types.ts", (path) => {
    const specifiers = importsOf(readFileSync(join(PKG, path), "utf8"));
    const platformOtherThanTypes = specifiers.filter(
      (specifier) => /(^|\/)platform\//u.test(specifier) && specifier !== "@ingest/platform/types.js",
    );
    expect(platformOtherThanTypes).toEqual([]);
    const declared = declaredPackages();
    const undeclared = specifiers.filter(
      (specifier) =>
        !specifier.startsWith(".") &&
        !specifier.startsWith("@ingest/") &&
        !OTHER_ALIASES.some((alias) => specifier.startsWith(alias)) &&
        !specifier.startsWith("node:") &&
        !builtinModules.includes(specifier) &&
        !declared.has(packageOf(specifier)),
    );
    expect(undeclared).toEqual([]);
  });
});

/** The baseline commit 6394be60b7's ingest test files that design 4.15.3 leaves in the public tree. */
const BASELINE_KEPT_TESTS = [
  "container/__tests__/analysis-detection.node.test.ts",
  "container/__tests__/analysis-entry-recipes.node.test.ts",
  "container/__tests__/analysis-frame-reader.node.test.ts",
  "container/__tests__/analysis-pipeline.node.test.ts",
  "container/__tests__/analysis-runtime.test.py",
  "container/__tests__/bria-remove-bg-sample.node.test.ts",
  "container/__tests__/dockerfile-shared-copies.node.test.ts",
  "container/__tests__/edit-stitch-chunk-reads.node.test.ts",
  "container/__tests__/edit-stitch-disk.node.test.ts",
  "container/__tests__/erase-composite-disk.node.test.ts",
  "container/__tests__/erase-expand-recipes.node.test.ts",
  "container/__tests__/frame-grid-assertion.node.test.ts",
  "container/__tests__/frame-grid-geometry-stitch.node.test.ts",
  "container/__tests__/frame-grid-recipes.node.test.ts",
  "container/__tests__/frame-grid-seek-avi-h264-12-5.node.test.ts",
  "container/__tests__/frame-grid-seek-avi-h264-bf.node.test.ts",
  "container/__tests__/frame-grid-seek-avi-xvid-bf.node.test.ts",
  "container/__tests__/frame-grid-seek-elst.node.test.ts",
  "container/__tests__/frame-grid-seek-hevc-open.node.test.ts",
  "container/__tests__/frame-grid-seek-negcts.node.test.ts",
  "container/__tests__/frame-grid-seek-opengop.node.test.ts",
  "container/__tests__/frame-grid-seek-slides.node.test.ts",
  "container/__tests__/frame-grid-seek-ts-h264.node.test.ts",
  "container/__tests__/frame-grid-seek-ts14.node.test.ts",
  "container/__tests__/frame-grid-seek-vlate.node.test.ts",
  "container/__tests__/frame-grid-seek-x50g5.node.test.ts",
  "container/__tests__/frame-grid-seek-x60g6.node.test.ts",
  "container/__tests__/frame-grid-versions.node.test.ts",
  "container/__tests__/frame-recipe.node.test.ts",
  "container/__tests__/image-shared-files.node.test.ts",
  "container/__tests__/long-media-measure.node.test.ts",
  "container/__tests__/long-media-probe.node.test.ts",
  "container/__tests__/long-media-segment.node.test.ts",
  "container/__tests__/mini-tool-run.node.test.ts",
  "container/__tests__/part-write.node.test.ts",
  "container/__tests__/plan-command.node.test.ts",
  "container/__tests__/plan-run.node.test.ts",
  "container/__tests__/presentation-probe.node.test.ts",
  "container/__tests__/presentation-recipes.node.test.ts",
  "container/__tests__/run-steps.node.test.ts",
  "container/__tests__/run-tool.node.test.ts",
  "container/__tests__/served-object-read.node.test.ts",
  "container/__tests__/shown-picture.node.test.ts",
  "container/__tests__/stitch-chunk-reads.node.test.ts",
  "container/__tests__/stream-peaks.node.test.ts",
  "container/__tests__/stream-window.node.test.ts",
  "container/__tests__/tool-source-read.node.test.ts",
  "container/__tests__/upright-probe.node.test.ts",
  "container/__tests__/web-animation-chromium-close.node.test.ts",
  "container/__tests__/web-animation-fonts.node.test.ts",
  "container/__tests__/web-animation-package.node.test.ts",
  "container/__tests__/web-animation-render.node.test.ts",
  "container/__tests__/web-animation-run.node.test.ts",
  "container/__tests__/web-animation-unpack.node.test.ts",
  "scripts/__tests__/dev-vars.node.test.ts",
  "scripts/__tests__/dev.node.test.ts",
  "scripts/__tests__/web-animation-fonts.node.test.ts",
  "scripts/__tests__/wrangler-bindings.node.test.ts",
  "src/__tests__/agent-picture-wire.node.test.ts",
  "src/__tests__/agent-picture.test.ts",
  "src/__tests__/cloudflare-import-boundary.node.test.ts",
  "src/__tests__/complete-upload.test.ts",
  "src/__tests__/completion-settings.test.ts",
  "src/__tests__/cors.test.ts",
  "src/__tests__/cover-metadata-keys.test.ts",
  "src/__tests__/durable-stub.node.test.ts",
  "src/__tests__/error-monitoring.node.test.ts",
  "src/__tests__/error-reporting.test.ts",
  "src/__tests__/fast-check-setup.test.ts",
  "src/__tests__/fetch-into-upload.test.ts",
  "src/__tests__/frame-grid-decode-key.node.test.ts",
  "src/__tests__/frame-grid-routes.test.ts",
  "src/__tests__/image-orientation.node.test.ts",
  "src/__tests__/long-media-probe-report.test.ts",
  "src/__tests__/media-metadata.test.ts",
  "src/__tests__/media-object-route.test.ts",
  "src/__tests__/media-read-deadline.node.test.ts",
  "src/__tests__/missing-config.test.ts",
  "src/__tests__/one-open-per-request.test.ts",
  "src/__tests__/open-without-secret.test.ts",
  "src/__tests__/part-layout.test.ts",
  "src/__tests__/peaks-step.node.test.ts",
  "src/__tests__/png-size.test.ts",
  "src/__tests__/presentation-container-port.node.test.ts",
  "src/__tests__/presentation-run-contract.node.test.ts",
  "src/__tests__/preview-step.node.test.ts",
  "src/__tests__/probe-command.node.test.ts",
  "src/__tests__/probe-response.test.ts",
  "src/__tests__/read-request-cancel.node.test.ts",
  "src/__tests__/read-request-routes.test.ts",
  "src/__tests__/read-request-transition.node.test.ts",
  "src/__tests__/read-stored-media.test.ts",
  "src/__tests__/required-settings-cloudflare.test.ts",
  "src/__tests__/routing.test.ts",
  "src/__tests__/seek-landing-read.node.test.ts",
  "src/__tests__/source-failed-answer.test.ts",
  "src/__tests__/start-upload.test.ts",
  "src/__tests__/store-whole-object.test.ts",
  "src/__tests__/stored-object-type.test.ts",
  "src/__tests__/stored-object.node.test.ts",
  "src/__tests__/transfer-finish.test.ts",
  "src/__tests__/upload-part.test.ts",
  "src/__tests__/upright-finish.test.ts",
  "src/__tests__/upright-run.node.test.ts",
  "src/__tests__/video-alpha-classification.node.test.ts",
  "src/__tests__/video-presentation-machine-store.test.ts",
  "src/__tests__/video-presentation-machine.node.test.ts",
  "src/__tests__/video-presentation-packed.test.ts",
  "src/__tests__/video-presentation-prepare.test.ts",
  "src/__tests__/video-presentation-readmit.test.ts",
  "src/__tests__/video-presentation-route.node.test.ts",
  "src/__tests__/video-presentation-store.test.ts",
  "src/__tests__/web-animation-font-assets.node.test.ts",
  "src/__tests__/web-animation-preview.test.ts",
  "src/__tests__/web-reader-container.node.test.ts",
  "src/__tests__/web-reader-outbound.node.test.ts",
  "src/__tests__/write-stream-as-parts.test.ts",
  "src/completions/__tests__/announcer.node.test.ts",
  "src/completions/__tests__/completion-outbox-monitoring.test.ts",
  "src/completions/__tests__/completion-outbox.test.ts",
  "src/completions/__tests__/completion-retention-alarm.test.ts",
  "src/completions/__tests__/source-announcer.node.test.ts",
  "src/jobs/__tests__/audio-op-args.node.test.ts",
  "src/jobs/__tests__/container-report.test.ts",
  "src/jobs/__tests__/harness-keys-gone.node.test.ts",
  "src/jobs/__tests__/job-object-access.test.ts",
  "src/jobs/__tests__/job-routes.test.ts",
  "src/jobs/__tests__/job-waiter.test.ts",
  "src/jobs/__tests__/join-op-args.node.test.ts",
  "src/jobs/__tests__/join-real-ffmpeg.node.test.ts",
  "src/jobs/__tests__/long-media-async-transaction.test.ts",
  "src/jobs/__tests__/long-media-attempt.node.test.ts",
  "src/jobs/__tests__/long-media-completions.test.ts",
  "src/jobs/__tests__/long-media-container.node.test.ts",
  "src/jobs/__tests__/long-media-routes.test.ts",
  "src/jobs/__tests__/long-media-segment-request.node.test.ts",
  "src/jobs/__tests__/long-media-segment.node.test.ts",
  "src/jobs/__tests__/long-media-transition.node.test.ts",
  "src/jobs/__tests__/mini-tool-audio-peaks.test.ts",
  "src/jobs/__tests__/mini-tool-container-inputs.node.test.ts",
  "src/jobs/__tests__/op-args.node.test.ts",
  "src/jobs/__tests__/plan-container.node.test.ts",
  "src/jobs/__tests__/plan-job-routes.test.ts",
  "src/jobs/__tests__/plan-run-body-cloudflare.node.test.ts",
  "src/jobs/__tests__/plan-write-claims.test.ts",
  "src/jobs/__tests__/transition-announce.node.test.ts",
  "src/jobs/__tests__/transition.test.ts",
  "src/jobs/__tests__/web-animation-announce.node.test.ts",
  "src/jobs/__tests__/web-animation-container.node.test.ts",
  "src/jobs/__tests__/web-animation-held-keys.node.test.ts",
  "src/jobs/__tests__/web-animation-model-relay.node.test.ts",
  "src/jobs/__tests__/web-animation-objects.test.ts",
  "src/jobs/__tests__/web-animation-render-announce.node.test.ts",
  "src/jobs/__tests__/web-animation-render-container.node.test.ts",
  "src/jobs/__tests__/web-animation-render-objects.test.ts",
  "src/jobs/__tests__/web-animation-render-routes.test.ts",
  "src/jobs/__tests__/web-animation-routes.test.ts",
  "src/jobs/__tests__/web-animation-transition.node.test.ts",
  "src/platform/__tests__/background-tasks.cloudflare.test.ts",
  "src/platform/__tests__/invoke-cloudflare.node.test.ts",
  "src/platform/__tests__/long-media-store.cloudflare.test.ts",
  "src/platform/__tests__/object-store.cloudflare.test.ts",
  "src/platform/__tests__/outbox.cloudflare.test.ts",
  "src/platform/__tests__/presentation-descriptor.cloudflare.test.ts",
  "src/platform/__tests__/presentation-gate.cloudflare.node.test.ts",
  "src/workflows/__tests__/complete-upload-route.test.ts",
  "src/workflows/__tests__/fetch-workflow.test.ts",
  "src/workflows/__tests__/peaks-workflow.test.ts",
  "src/workflows/__tests__/platform-workflow.test.ts",
  "src/workflows/__tests__/upload-finish-workflow.test.ts",
  "src/workflows/__tests__/workflow-retention.node.test.ts",
  "src/workflows/__tests__/workflow-routes.test.ts",
  "web-reader/src/__tests__/article.node.test.ts",
  "web-reader/src/__tests__/body-text.node.test.ts",
  "web-reader/src/__tests__/browser-launch.node.test.ts",
  "web-reader/src/__tests__/classify.node.test.ts",
  "web-reader/src/__tests__/cpu-usage.node.test.ts",
  "web-reader/src/__tests__/pdf-page.node.test.ts",
  "web-reader/src/__tests__/pdf-text.node.test.ts",
  "web-reader/src/__tests__/read-all.node.test.ts",
  "web-reader/src/__tests__/text-cap.node.test.ts",
  "web-reader/src/__tests__/to-markdown.node.test.ts",
] as const;


describe("PS-26 the public ingest tree drops exactly the files design 4.15.3 moves", () => {
  it("PS-26 every baseline test file 4.15.3 does not move is still present", () => {
    const present = new Set(tracked("."));
    expect(BASELINE_KEPT_TESTS.filter((path) => !present.has(path))).toEqual([]);
  });

  it("PS-26 every platform test is a Cloudflare test, a public-tree test or a shared contract or helper", () => {
    const platformTests = tracked("src/platform/__tests__").filter(
      (path) => !path.startsWith("src/platform/__tests__/contracts/") && !path.startsWith("src/platform/__tests__/helpers/"),
    );
    const other = platformTests.filter(
      (path) => !/[.-]cloudflare\.(?:node\.)?test\.ts$/u.test(path) && !/\/public-tree\.[\w.-]*test\.ts$/u.test(path),
    );
    expect(other).toEqual([]);
  });

  it("PS-26 every shared contract and helper of the platform tests is imported by a public test", () => {
    const shared = tracked("src/platform/__tests__").filter(
      (path) => path.startsWith("src/platform/__tests__/contracts/") || path.startsWith("src/platform/__tests__/helpers/"),
    );
    const tests = tracked(".").filter((path) => /\.test\.ts$/u.test(path));
    const imported = new Set(
      tests.flatMap((path) =>
        importsOf(readFileSync(join(PKG, path), "utf8"))
          .map((specifier) => internalTarget(path, specifier))
          .filter((target): target is string => target !== undefined),
      ),
    );
    expect(shared.filter((path) => !imported.has(path.replace(/\.ts$/u, "")))).toEqual([]);
  });

  it("PS-26 container/ and web-reader/src/ hold no /invoke entry", () => {
    const invokeEntries = [...tracked("container"), ...tracked("web-reader/src")].filter(
      (path) => !isTestCode(path) && /(^|\/)invoke[\w-]*\.ts$/u.test(path),
    );
    expect(invokeEntries).toEqual([]);
  });
});
