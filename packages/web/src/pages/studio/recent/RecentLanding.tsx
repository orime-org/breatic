// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type * as React from 'react';
import { Clock } from 'lucide-react';

import { useTranslation } from '@web/i18n/use-translation';
import { RecentCard } from '@web/pages/studio/recent/RecentCard';
import type { RecentItem } from '@web/pages/studio/recent/recent-types';
import { EmptyState } from '@web/pages/studio/shared/EmptyState';

interface RecentLandingProps {
  projects: RecentItem[];
}

/**
 * "Recent" landing — the login-default, cross-studio home (`/studio`,
 * spec §2.1): a "Recent" header + the cross-studio recent projects, centered
 * in the 1100px column. When the viewer has nothing recent yet, it shows the
 * shared `EmptyState` (clock + copy) — neutral mock §recent-empty. The empty
 * state is passive (no create CTA): creating a project is always one click
 * away in the left rail, so the landing does not duplicate that entry.
 * @param root0 - component props
 * @param root0.projects - recent projects across all studios (newest first)
 * @returns the recent landing (header + content or empty state).
 */
export function RecentLanding({
  projects,
}: RecentLandingProps): React.JSX.Element {
  const t = useTranslation();
  return (
    <div className='mx-auto w-full max-w-[1100px] px-7 pb-12'>
      <div className='pt-6'>
        <h1 className='text-lg font-bold tracking-tight text-foreground'>
          {t('studio.recent.title')}
        </h1>
        <p className='mt-1 text-xs text-muted-foreground'>
          {t('studio.recent.subtitle')}
        </p>
      </div>
      {projects.length === 0 ? (
        <EmptyState
          icon={Clock}
          title={t('studio.recent.emptyTitle')}
          hint={t('studio.recent.emptyHint')}
        />
      ) : (
        <section className='mb-8 pt-[18px]'>
          <h2 className='mb-3 text-sm font-semibold text-foreground'>
            {t('studio.recent.projectsTitle')}
          </h2>
          <div className='grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-3'>
            {projects.map((item) => (
              <RecentCard key={item.id} item={item} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
