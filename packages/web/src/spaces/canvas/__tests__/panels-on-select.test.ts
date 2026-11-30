// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';

import { panelsOnNodeClick, type NodeClickFacts } from '@web/spaces/canvas/panels-on-select';

/** An image node with content, both switches on, nothing open: the default case. */
const BASE: NodeClickFacts = {
  type: 'image',
  readOnly: false,
  picking: false,
  withModifier: false,
  panelOnNode: false,
  generatePanelOnSelect: true,
  toolsOnSelect: true,
  hasContent: true,
  toolCount: 6,
};

describe('panelsOnNodeClick (inner#2253)', () => {
  it('opens the generation panel and shows the tools for a clicked image with both switches on', () => {
    expect(panelsOnNodeClick(BASE)).toEqual({ openGenerate: true, showTools: true });
  });

  it('follows each switch on its own', () => {
    expect(panelsOnNodeClick({ ...BASE, generatePanelOnSelect: false })).toEqual({ openGenerate: false, showTools: true });
    expect(panelsOnNodeClick({ ...BASE, toolsOnSelect: false })).toEqual({ openGenerate: true, showTools: false });
    expect(panelsOnNodeClick({ ...BASE, generatePanelOnSelect: false, toolsOnSelect: false })).toEqual({
      openGenerate: false,
      showTools: false,
    });
  });

  it.each(['image', 'video', 'audio'] as const)('opens the generation panel on a %s node', (type) => {
    expect(panelsOnNodeClick({ ...BASE, type }).openGenerate).toBe(true);
  });

  it('opens no generation panel on a node that does not generate', () => {
    expect(panelsOnNodeClick({ ...BASE, type: 'text' }).openGenerate).toBe(false);
  });

  it('shows no tools when the node has no content yet or no tool to offer', () => {
    expect(panelsOnNodeClick({ ...BASE, hasContent: false }).showTools).toBe(false);
    expect(panelsOnNodeClick({ ...BASE, toolCount: 0 }).showTools).toBe(false);
  });

  it.each([
    ['a read-only member', { readOnly: true }],
    ['a reference pick in progress', { picking: true }],
    ['a group', { type: 'group' }],
    ['a sticky note', { type: 'annotation' }],
    ['a click with Cmd, Ctrl or Shift held, which builds a selection', { withModifier: true }],
  ] as const)('does nothing for %s', (_label, patch) => {
    expect(panelsOnNodeClick({ ...BASE, ...patch })).toEqual({ openGenerate: false, showTools: false });
  });

  it('keeps a panel already open on the node instead of opening the generation panel over it', () => {
    expect(panelsOnNodeClick({ ...BASE, panelOnNode: true })).toEqual({ openGenerate: false, showTools: true });
  });
});
