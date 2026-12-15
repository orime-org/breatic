// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What web needs from the cloud that serves a build (inner#2181).
 *
 * Each cloud this build installs is listed in `@web/cloud/editions` under its
 * name; the build-time `CLOUD_PROVIDER` (`__CLOUD_PROVIDER__`) picks one.
 */

/** One cloud's part of web. */
export interface WebCloud {
  /** The same-origin path the edge answers with the visitor's country. */
  readonly countryPath: string;
  /**
   * The visitor's country from the answer to `countryPath`.
   * @param response - The successful answer.
   * @returns The two-letter code, or null when the answer has none.
   */
  countryFrom(response: Response): Promise<string | null>;
}
