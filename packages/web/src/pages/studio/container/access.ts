// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Pure studio access rules (DD §5.2), kept free of React so they can be
 * exhaustively matrix-tested.
 */

import type { StudioRole } from '@web/pages/studio/shared/studio-types';

/**
 * Whether the viewer may create projects in a studio (spec §0.2 / §8.2): only
 * an `admin` or `maintainer` may — a plain `guest` role and a non-member
 * (`null` studio role) may not. Gates the create entry in the rail (§4.1) and the Projects tab
 * (§7.1); the server re-checks the same rule on create (`requireStudioCreate
 * Access`), so this is a UX gate, not the security boundary.
 * @param studioRole the viewer's studio-level role, or `null` for a non-member.
 * @returns whether the viewer may create in the studio.
 */
export function canCreateInStudio(studioRole: StudioRole | null): boolean {
  return studioRole === 'admin' || studioRole === 'maintainer';
}
