// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * #904 验收 A3: the box a to-do carries is one we draw, sized to its row.
 *
 * BlockNote renders a bare `<input type="checkbox">` and styles only its
 * geometry, so left alone the box is whatever the browser draws — measured,
 * `appearance: auto`, 12 by 24, square corners, ticked in the operating
 * system's accent colour. `packages/web/AGENTS.md#no-native-rendered-controls`
 * rules a control whose look
 * the browser or the OS paints out of this product.
 *
 * Two things are read off the stylesheet here rather than off a browser.
 *
 * The FIRST is that the rules exist at all and name our tokens.
 *
 * The SECOND is the arithmetic, and this is the one that has bitten: the
 * holder has to come to 24, which is what BlockNote gives a bullet and a
 * number through `min-width: 24px`, or the text of a to-do starts further in
 * than the text of the list item above it. Measured in a browser at 16px wide
 * with margins of 4 and 8, that was 28 against 24. The three numbers are in
 * three declarations here, so the sum is what this reads.
 */

import { describe, it, expect } from 'vitest';

import { ruleBody, px } from '@web/spaces/document/__tests__/index-css-rules';

const TICK = '[data-content-type=\'checkListItem\'] > div > input';

describe('the box a to-do carries', () => {
  it('is drawn by us, not by the browser', () => {
    expect(ruleBody(TICK)).toContain('appearance: none');
  });

  it('takes its colours and its corner from our tokens', () => {
    const body = ruleBody(TICK);
    // The border `components/ui/checkbox.tsx` draws, for the reason its own
    // comment records: `--color-border` measures 1.26:1 in light, under SC
    // 1.4.11's 3:1 for a control's boundary, and this box is page-coloured
    // inside so its border is the whole of what says it is there.
    expect(body).toContain('var(--color-muted-foreground)');
    expect(body).toContain('var(--color-background)');
    // The corner `components/ui/checkbox.tsx` uses, through
    // `rounded-chrome-sm`. At `--radius-chrome`'s 6px a 16px box carried a
    // corner over a third of its side and read as a circle (user 2026-09-08).
    expect(body).toContain('var(--radius-chrome-sm)');
    const checked = ruleBody(
      '[data-content-type=\'checkListItem\'][data-checked=\'true\'] > div > input',
    );
    // Ticked, the box carries the same blue as every other marker in the body
    // and stays outlined, so the tick below it can be drawn in that blue too
    // (user 2026-09-08).
    expect(checked).toContain('var(--color-palette-blue)');
    expect(checked).not.toContain('background');
  });

  it('leaves the text where a bullet and a number leave theirs', () => {
    // The gutter belongs to the holder, so the text starts at 24 whatever the
    // box does inside it. It used to be the box's own margins that pushed the
    // text out, which left the box 4px from its own text where a bullet keeps
    // 12 (user 2026-09-07).
    const holder = ruleBody(
      '[data-content-type=\'checkListItem\'] > div',
    );
    // 24 is BlockNote's own `min-width` for a bullet's and a number's marker.
    expect(px(holder, 'min-width')).toBe(24);
    expect(ruleBody(TICK)).toMatch(/margin-inline:\s*0;/);
  });

  it('centres the tick on the box', () => {
    const box = ruleBody(TICK);
    const mark = ruleBody(
      '[data-content-type=\'checkListItem\'][data-checked=\'true\'] > div::after',
    );
    // The tick is placed from the HOLDER's edge while the box sits at its own
    // start margin inside it, so moving one moves the two apart.
    expect(px(mark, 'inset-inline-start')).toBe(
      px(box, 'margin-inline') + (px(box, 'width') - px(mark, 'width')) / 2,
    );
    // Vertically the two are tied by one property, and the reported defect was
    // the box moving without the tick. Read here because the sum above is
    // horizontal: it holds whatever either rule does to `top`.
    expect(box).toContain('var(--doc-tick-lift)');
    expect(mark).toContain('var(--doc-tick-lift)');
  });

  it('says a viewer cannot tick it', () => {
    // `appearance: none` takes away the grey the browser drew for a disabled
    // control, and BlockNote disables the input for a read-only editor.
    expect(ruleBody(`${TICK}:disabled`)).toContain('cursor: default');
    // The box and its tick dim together: the tick is drawn on the holder, so
    // fading only the input leaves a solid mark inside a faded box.
    const dimmed = ruleBody(
      '[data-content-type=\'checkListItem\'] > div:has(> input:disabled)',
    );
    // A fraction, so `opacity: 1` — which dims nothing — turns this red.
    expect(dimmed).toMatch(/opacity:\s*0?\.\d+/);
    // `:not(:checked)` as well: hover outranks the ticked rule on the extra
    // pseudo-class, so without it the blue a ticked box carries went out under
    // the pointer that had just put it there.
    expect(ruleBody(`${TICK}:hover:not(:disabled):not(:checked)`)).toContain(
      'var(--color-ring)',
    );
  });
});

describe('what the stylesheet says about the space below the last block', () => {
  it('says the indentation rule is not drawn', () => {
    // BlockNote paints one from `--bn-colors-side-menu`, a variable declared on
    // an element this Space does not render. Saying so is what keeps it a
    // decision rather than a substitution that happened to fail.
    expect(
      ruleBody('.bn-block-group .bn-block-outer::before'),
    ).toContain('border-inline: none');
  });
});
