// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 execution design §12.6 payer-key price row: `ownKeyCredit` takes which sentence it explains, `describing`
 * (the generation panel, unchanged) or `processing` (the planned video tools and the tracking estimate). Processing says
 * the model runs on the key while processing the video takes credits as well (`canvas.generatePanel.uses{Own,Studio}KeyProcessing`),
 * and the credits behind the star are the caller's figure (`formatCreditAmount(credits)`).
 *
 * The fourth argument carrying that figure is the shape this test chose.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { setLocale, t } from '@breatic/shared';
import { ownKeyCredit } from '@web/features/byok/byok-query';

beforeEach(() => { setLocale('en'); });

describe('ownKeyCredit for processing (execution design §12.6)', () => {
  it('names the viewer\'s own key, the Processing sentence and the given credits', () => {
    expect(ownKeyCredit('self', t, 'processing', '12')).toEqual({
      text: t('canvas.generatePanel.ownKeyLabel'),
      detail: t('canvas.generatePanel.usesOwnKeyProcessing'),
      also: '12',
    });
  });

  it('names the Studio key and its Processing sentence for a member', () => {
    expect(ownKeyCredit('admin', t, 'processing', '0.5')).toEqual({
      text: t('canvas.generatePanel.studioKeyLabel'),
      detail: t('canvas.generatePanel.usesStudioKeyProcessing'),
      also: '0.5',
    });
  });

  it('has its own sentence in the catalog, apart from the describing one', () => {
    const own = ownKeyCredit('self', t, 'processing', '1').detail;
    expect(own).not.toBe('canvas.generatePanel.usesOwnKeyProcessing');
    expect(own).not.toBe(t('canvas.generatePanel.usesOwnKeyDescribing'));
    expect(own).not.toBe(t('canvas.generatePanel.usesOwnKey'));
  });

  it('keeps the generation panel\'s describing sentence', () => {
    expect(ownKeyCredit('self', t, 'describing')).toEqual({
      text: t('canvas.generatePanel.ownKeyLabel'),
      detail: t('canvas.generatePanel.usesOwnKeyDescribing'),
      also: t('canvas.generatePanel.alsoCredits'),
    });
  });
});
