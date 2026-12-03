// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The row of category buttons a style set with categories shows on top of its
 * styles, All first, and the styles a pick leaves: one row for the canvas
 * style list and the Document style picker alike (inner#2274).
 */

import * as React from 'react';
import type { TemplateStyle, TemplateStyleSet } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';

interface StyleCategoryButtonsProps {
  readonly set: TemplateStyleSet;
  /** The picked category; null for All. */
  readonly value: string | null;
  readonly onChange: (category: string | null) => void;
  /** Each button's test id is this, a hyphen and the category (`all` for All). */
  readonly testIdPrefix: string;
  /** Whether the set's words are in; until then a category reads as its id. */
  readonly namesReady?: boolean;
  /** Classes of the row. */
  readonly className?: string;
}

/**
 * The category buttons, or nothing for a set without categories.
 * @param props - The set, the picked category and what a pick does.
 * @returns The row.
 */
export const StyleCategoryButtons = React.memo(function StyleCategoryButtons({
  set,
  value,
  onChange,
  testIdPrefix,
  namesReady = true,
  className,
}: StyleCategoryButtonsProps): React.JSX.Element | null {
  const t = useTranslation();
  if (set.categories === undefined) return null;
  return (
    <div className={cn('flex gap-1', className)}>
      {[null, ...set.categories].map((id) => (
        <Button
          key={id ?? 'all'}
          type='button'
          size='sm'
          variant={value === id ? 'default' : 'outline'}
          aria-pressed={value === id}
          data-testid={`${testIdPrefix}-${id ?? 'all'}`}
          // The picked button keeps the 1px border the others draw, so a pick moves none of them.
          className={cn('shrink-0 px-2 text-xs', value === id && 'border border-transparent')}
          onClick={() => onChange(id)}
        >
          {id === null ? t('spaces.document.styles.picker.all') : namesReady ? t(`canvas.template.styleSet.${set.id}.category.${id}`) : id}
        </Button>
      ))}
    </div>
  );
});

/**
 * The styles of a set a category pick leaves, in the set's order.
 * @param set - The set.
 * @param category - The picked category; null for All.
 * @returns The styles.
 */
export function stylesInCategory(set: TemplateStyleSet, category: string | null): readonly TemplateStyle[] {
  return category === null ? set.styles : set.styles.filter((style) => style.category === category);
}
