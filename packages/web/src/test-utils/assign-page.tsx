// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { AnnotationAssignProvider } from '@web/features/annotation-assign/assign-host';
import { AnnotationPlaceProvider } from '@web/features/annotation-mentions/use-annotation-notices';
import { useConversationRuntime } from '@web/stores/conversation-runtime';

const PROJECT = 'p1';
const HOST = { projectId: PROJECT, readSpaces: async (): Promise<null> => null };
const PLACE = { projectId: PROJECT, spaceId: 's1', spaceType: 'canvas' };

/**
 * An entry under test as the Project page holds it: a Space of Project `p1`
 * that takes assignments.
 * @param root0 - The props.
 * @param root0.children - What holds the entry.
 * @returns The page.
 */
export function AssignPage({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <AnnotationAssignProvider host={HOST}>
      <AnnotationPlaceProvider place={PLACE}>{children}</AnnotationPlaceProvider>
    </AnnotationAssignProvider>
  );
}

/** Give Project `p1` one Agent, `c1` "Scout", its list read. */
export function seedAgents(): void {
  const scout = { id: 'c1', title: 'Scout', avatar: { kind: 'default' }, avatarColor: 'blue', uploadingAvatar: false, role: { template: 'general', prompt: '' } };
  useConversationRuntime.setState({ listByProject: { [PROJECT]: [scout as never] }, listHasMore: { [PROJECT]: false }, listMoreFailed: {}, openStatus: { [PROJECT]: 'ready' } });
}

/**
 * Press an entry and pick the Agent.
 * @param holder - What holds the entry; the page by default.
 */
export async function assignToScout(holder: HTMLElement = document.body): Promise<void> {
  await userEvent.click(within(holder).getByTestId('annotation-assign'));
  await userEvent.click(await screen.findByTestId('annotation-assign-agent'));
}
