// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';

import { panelsOnNodeClick, type NodeClickFacts } from '@web/spaces/canvas/panels-on-select';

/** A plain click on an image node, the generation switch on, nothing open: the default case. */
const BASE: NodeClickFacts = {
  type: 'image',
  readOnly: false,
  withModifier: false,
  panelOnNode: false,
  generatePanelOnSelect: true,
};

describe('panelsOnNodeClick (inner#2253)', () => {
  it('opens the generation panel and claims the tools bar for a plain click on an image', () => {
    expect(panelsOnNodeClick(BASE)).toEqual({ openGenerate: true, claimToolsBar: true });
  });

  it('leaves the generation panel shut with its switch off and still claims the tools bar', () => {
    expect(panelsOnNodeClick({ ...BASE, generatePanelOnSelect: false })).toEqual({ openGenerate: false, claimToolsBar: true });
  });

  it.each(['image', 'video', 'audio'] as const)('opens the generation panel on a %s node', (type) => {
    expect(panelsOnNodeClick({ ...BASE, type }).openGenerate).toBe(true);
  });

  it.each(['text', 'group', 'annotation'] as const)('opens no generation panel on a %s node', (type) => {
    expect(panelsOnNodeClick({ ...BASE, type }).openGenerate).toBe(false);
  });

  it.each([
    ['a read-only member', { readOnly: true }],
    ['a click with Cmd, Ctrl or Shift held, which builds a selection', { withModifier: true }],
  ] as const)('does nothing for %s', (_label, patch) => {
    expect(panelsOnNodeClick({ ...BASE, ...patch })).toEqual({ openGenerate: false, claimToolsBar: false });
  });

  it('keeps a panel already open on the node instead of opening the generation panel over it', () => {
    expect(panelsOnNodeClick({ ...BASE, panelOnNode: true })).toEqual({ openGenerate: false, claimToolsBar: true });
  });
});
