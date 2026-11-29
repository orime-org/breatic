// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether the web offers a way to make a Motion Space (inner#2246). Motion is being built in the desktop client, so for
 * now no web entry makes one: not the type picker of New Project and New Space, not Timeline's Make in Motion, not Open
 * in Motion in a Project with no Motion Space. A Motion Space that already exists still opens and works. Return true
 * again once the web offers Motion.
 * @returns Whether the web offers making a Motion Space.
 * @throws {never} Never.
 */
export function isMotionOffered(): boolean {
  return false;
}
