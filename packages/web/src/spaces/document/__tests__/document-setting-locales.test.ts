// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The setting-card copy in all five catalogs after the change of inner#2142
 * design 17: shots have their kind, heading, seven field names and empty
 * line; the rail's comments and shot extraction buttons have names; the
 * extraction rule, the "not extracted" list, the rail's long hover hints and
 * the shot list command are gone; and no empty line counts scenes.
 */

import { describe, it, expect } from 'vitest';

import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

/** Keys every catalog carries. */
const PRESENT = [
  'spaces.document.settings.kind.shot',
  'spaces.document.settings.heading.shot',
  'spaces.document.settings.field.shotSize',
  'spaces.document.settings.field.angle',
  'spaces.document.settings.field.movement',
  'spaces.document.settings.field.picture',
  'spaces.document.settings.field.sound',
  'spaces.document.settings.field.duration',
  'spaces.document.settings.field.notes',
  'spaces.document.extract.empty.shot',
  'spaces.document.rail.comments',
  'spaces.document.rail.extract.shot',
] as const;

/** Keys no catalog carries any more. */
const GONE = [
  'spaces.document.extract.rule',
  'spaces.document.extract.ruleText',
  'spaces.document.extract.skipped',
  'spaces.document.extract.skippedItem',
  'spaces.document.rail.extractHint',
  'spaces.document.rail.stylesHint',
  'spaces.document.commands.ai_storyboard',
] as const;

describe('the setting-card copy', () => {
  LOCALE_CATALOGS.forEach(([tag, catalog]) => {
    PRESENT.forEach((key) => {
      it(`${tag} carries ${key}`, () => {
        const value = readPath(catalog, key);
        expect(typeof value).toBe('string');
        expect(value).not.toBe('');
      });
    });

    GONE.forEach((key) => {
      it(`${tag} no longer carries ${key}`, () => {
        expect(readPath(catalog, key)).toBeUndefined();
      });
    });

    it(`${tag} says nothing about how many scenes in any empty line`, () => {
      for (const kind of ['character', 'scene', 'prop', 'shot']) {
        const value = readPath(catalog, `spaces.document.extract.empty.${kind}`);
        expect(typeof value).toBe('string');
        expect(value as string).not.toMatch(/2|two|more/i);
      }
    });
  });
});
