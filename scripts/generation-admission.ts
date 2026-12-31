// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Pause new generation before a deployment switch, see what still runs, and resume it (inner#2522). Prints one JSON
 * line per call. A production image has no scripts/; a deployment calls `generationAdmissionControl` from
 * `@breatic/domain` the same way.
 *
 * Usage, from the repository root:
 *   pnpm ops:generation-admission pause --operator <id>
 *   pnpm ops:generation-admission status
 *   pnpm ops:generation-admission resume --operator <id>
 */
import { findRoot, loadEnv } from "./load-env.js";
import { parseGenerationAdmissionOptions } from "./generation-admission-options.js";

const options = parseGenerationAdmissionOptions(process.argv.slice(2));
if (options.help) {
  console.log("Usage: pnpm ops:generation-admission <pause|resume> --operator <id> | status");
} else {
  loadEnv(findRoot());
  const loadedCore: unknown = await import(new URL("../packages/core/dist/index.js", import.meta.url).href);
  const core = loadedCore as typeof import("../packages/core/src/index.js");
  const loadedDomain: unknown = await import(new URL("../packages/domain/dist/index.js", import.meta.url).href);
  const domain = loadedDomain as typeof import("../packages/domain/src/index.js");
  core.initCore(process.env);
  core.initLogger("generation-admission");
  try {
    const control = domain.generationAdmissionControl;
    if (options.action === "resume") {
      const { announceError, ...answer } = await control.resume(options.operator);
      if (announceError !== undefined) {
        core.logger.error({ err: announceError, ctx: { action: options.action, unannouncedReads: answer.unannouncedReads } }, "generation_admission_announce_failed");
      }
      console.log(JSON.stringify(answer));
    } else {
      console.log(JSON.stringify(options.action === "status" ? await control.status() : await control.pause(options.operator)));
    }
  } catch (err) {
    core.logger.error({ err, ctx: { action: options.action } }, "Generation admission operation failed");
    throw err;
  } finally {
    await core.closeDb();
    await core.closeRedis();
    await core.closeStreamRedis();
  }
}
