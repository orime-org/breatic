// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';

import {
  clickPicksNode,
  NODE_DRAG_THRESHOLD,
  panelsOnNodeClick,
  type NodeClickFacts,
} from '@web/spaces/canvas/panels-on-select';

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

describe('clickPicksNode (inner#2253)', () => {
  /** A node wrapper holding a picture, a player bar with a slider, and a handle. */
  function node(): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = [
      '<img data-part="picture">',
      '<div data-part="strip"><span data-part="strip-text"></span>',
      '<div class="nodrag"><button data-part="play"></button>',
      '<span data-slot="slider"><span data-part="track"></span></span></div></div>',
      '<div class="react-flow__handle nodrag" data-part="handle"></div>',
    ].join('');
    return wrapper;
  }
  /** The element of a node marked with `data-part`. */
  function part(wrapper: HTMLElement, name: string): Element {
    const el = wrapper.querySelector(`[data-part="${name}"]`);
    if (!el) throw new Error(`no ${name}`);
    return el;
  }

  it.each(['picture', 'strip', 'strip-text'])('picks the node for a click on its %s', (name) => {
    const wrapper = node();
    expect(clickPicksNode({ target: part(wrapper, name), currentTarget: wrapper, travelled: 0 })).toBe(true);
  });

  it.each(['play', 'track', 'handle'])('leaves the node unpicked for a click on its %s control', (name) => {
    const wrapper = node();
    expect(clickPicksNode({ target: part(wrapper, name), currentTarget: wrapper, travelled: 0 })).toBe(false);
  });

  it('leaves the node unpicked for a click in a layer it portals out', () => {
    const popover = document.createElement('div');
    expect(clickPicksNode({ target: popover, currentTarget: node(), travelled: 0 })).toBe(false);
  });

  it('picks the node for a press that slid no further than a click may', () => {
    const wrapper = node();
    const target = part(wrapper, 'picture');
    expect(clickPicksNode({ target, currentTarget: wrapper, travelled: NODE_DRAG_THRESHOLD })).toBe(true);
  });

  it('leaves the node unpicked for a press that travelled further, a drag', () => {
    const wrapper = node();
    const target = part(wrapper, 'picture');
    expect(clickPicksNode({ target, currentTarget: wrapper, travelled: NODE_DRAG_THRESHOLD + 1 })).toBe(false);
  });
});
