// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the Project page hands every annotation entry so it can assign the
 * annotation to an Agent (inner#2413): the project, and how the user's Spaces
 * are read for the message, as a send from the Agent box reads them.
 */
import * as React from 'react';
import type { ChatSpaceContext } from '@breatic/shared';

import { spaceNameOf } from '@web/data/yjs/project-meta';
import { annotationChip, type AnnotationSource } from '@web/features/annotation-assign/annotation-chip';
import { assignToAgent } from '@web/features/annotation-assign/assign-to-agent';
import { useAnnotationPlace } from '@web/features/annotation-mentions/use-annotation-notices';

/** The page's side of an assignment. */
export interface AnnotationAssignHost {
  projectId: string;
  /** The user's Spaces cut to the server's limits; null when the limits could not be read. */
  readSpaces: () => Promise<ChatSpaceContext | null>;
}

const AssignHostContext = React.createContext<AnnotationAssignHost | null>(null);

/**
 * Lets every annotation entry below it assign to an Agent.
 * @param root0 - The props.
 * @param root0.host - The page's side.
 * @param root0.children - What it wraps.
 * @returns The provider.
 */
export function AnnotationAssignProvider({ host, children }: { host: AnnotationAssignHost; children: React.ReactNode }): React.JSX.Element {
  return <AssignHostContext.Provider value={host}>{children}</AssignHostContext.Provider>;
}

/**
 * The project assignments go to, or null where none can be made.
 * @returns The project id, or null.
 */
export function useAssignProject(): string | null {
  return React.useContext(AssignHostContext)?.projectId ?? null;
}

/** An annotation as an entry knows it; the Space it is in comes from the page. */
export type AnnotationHere = AnnotationSource extends infer S ? (S extends AnnotationSource ? Omit<S, 'spaceId' | 'spaceName'> : never) : never;

/** Assigns an annotation, read at the press (null when it is gone), to the picked Agent. */
export type AssignAnnotation = (conversationId: string, read: () => AnnotationHere | null) => void;

/**
 * The function that assigns an annotation in this Space; a press outside a
 * page that takes assignments does nothing. Whether an entry shows is the
 * user's role (design 3.7), which each surface reads.
 * @returns It.
 */
export function useAssignAnnotation(): AssignAnnotation {
  const host = React.useContext(AssignHostContext);
  const place = useAnnotationPlace();
  return React.useCallback<AssignAnnotation>(
    (conversationId, read) => {
      if (host === null || place === null) return;
      const here = read();
      if (here === null) return;
      const chip = annotationChip({ ...here, spaceId: place.spaceId, spaceName: spaceNameOf(place.projectId, place.spaceId) } as AnnotationSource);
      void assignToAgent({ projectId: host.projectId, conversationId, chip, readSpaces: host.readSpaces });
    },
    [host, place],
  );
}
