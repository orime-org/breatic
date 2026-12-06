// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import type { ProjectSpace } from '@web/data/yjs/project-meta';

/** What a proposal card needs from the Project page around the chat (inner#2193). */
export interface ProposalSurroundings {
  projectId: string;
  /** The Project's Spaces, for the canvas menu. */
  spaces: readonly ProjectSpace[];
  /** The Space in front, if any. */
  activeSpaceId: string | null;
}

/** Given by the chat panel, read by each proposal card in the conversation. */
export const ProposalSurroundingsContext = React.createContext<ProposalSurroundings>({ projectId: '', spaces: [], activeSpaceId: null });
