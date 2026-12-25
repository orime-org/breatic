// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { NodeToolbar, type NodeToolbarProps } from '@xyflow/react';
import * as React from 'react';

import { DirectionRegion } from '@web/components/DirectionRegion';

/**
 * xyflow's `NodeToolbar` for the interface that floats on the board. The board
 * runs left to right in every language; what hangs in here (bars, panels, an
 * open sticky) runs with the interface.
 * @param props - The toolbar's props.
 * @returns The toolbar.
 */
export function InterfaceToolbar(props: NodeToolbarProps): React.JSX.Element {
  return (
    <DirectionRegion dir='interface' asChild>
      <NodeToolbar {...props} />
    </DirectionRegion>
  );
}
