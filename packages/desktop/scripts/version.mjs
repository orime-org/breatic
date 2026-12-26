// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The version a build of the client carries (inner#2164). A release build,
 * ours or a partner pipeline's, takes it from the tag it runs on; every other
 * build keeps package.json's 0.0.0-dev.
 */

/** X.Y.Z only: electron-builder names a prerelease's manifest after its suffix, and installed clients read latest*.yml. */
const RELEASE_TAG = /^desktop-v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;

/**
 * The version a release tag names.
 * @param {string} tag - The tag, `desktop-v{version}`.
 * @returns {string} The version.
 * @throws {Error} when the tag is not `desktop-v` and an X.Y.Z version.
 */
export function tagVersion(tag) {
  const match = RELEASE_TAG.exec(tag);
  if (!match) throw new Error(`a release needs a desktop-vX.Y.Z tag, not ${JSON.stringify(tag)}`);
  return match[1];
}

/**
 * The version a build carries.
 * @param {Record<string, string | undefined>} env - The environment: BREATIC_RELEASE_BUILD, and GITHUB_REF_NAME for the tag.
 * @param {string} packageVersion - packages/desktop/package.json's version.
 * @returns {string} The version.
 * @throws {Error} when a release build does not run on a release tag.
 */
export function appVersion(env, packageVersion) {
  return env.BREATIC_RELEASE_BUILD === "1" ? tagVersion(env.GITHUB_REF_NAME ?? "") : packageVersion;
}
