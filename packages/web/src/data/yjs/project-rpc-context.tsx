// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Project page's way of sending a request to collab over the meta
 * connection, for the Spaces it hosts: the page owns the connection and says
 * what went wrong in one place (a toast for no connection, no answer, or a
 * refusal), so a Space that writes meta through collab (a document's style
 * settings, inner#2142) asks the page rather than holding a connection of its own.
 */

import * as React from 'react';
import type { SpaceRpcRequest, SpaceRpcResponse } from '@breatic/shared';

/** Sends one request; throws after telling the user, with `errorToastKey` as the toast's title. */
export type ProjectRpc = (request: Omit<SpaceRpcRequest, 'id'>, errorToastKey: string) => Promise<SpaceRpcResponse>;

const ProjectRpcContext = React.createContext<ProjectRpc | null>(null);

/**
 * Hands the page's request function to the Spaces under it.
 * @param props - The function and the Spaces.
 * @param props.send - Sends one request.
 * @param props.children - The Spaces.
 * @returns The provider.
 */
export function ProjectRpcProvider({ send, children }: { send: ProjectRpc; children: React.ReactNode }): React.JSX.Element {
  return <ProjectRpcContext.Provider value={send}>{children}</ProjectRpcContext.Provider>;
}

/**
 * The page's request function.
 * @returns It, or null outside a Project page.
 */
export function useProjectRpc(): ProjectRpc | null {
  return React.useContext(ProjectRpcContext);
}
