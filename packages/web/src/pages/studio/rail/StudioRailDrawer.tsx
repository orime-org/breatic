// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Menu } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';

import { Button } from '@web/components/ui/button';
import { ScrollArea } from '@web/components/ui/scroll-area';
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from '@web/components/ui/sheet';
import { useTranslation } from '@web/i18n/use-translation';
import { RailFooter } from '@web/pages/studio/rail/RailFooter';
import { RAIL_SCROLLER } from '@web/pages/studio/rail/rail-row';
import { StudioRailContent } from '@web/pages/studio/rail/StudioRailContent';
import type { StudioSummary } from '@web/pages/studio/shared/studio-types';
import { BrandMark } from '@web/ui/BrandMark';

interface StudioRailDrawerProps {
  /** The viewer's own studios (from `GET /studios`), each with `myStudioRole`. */
  studios: readonly StudioSummary[];
  /** The active studio slug, or `null` when on the cross-studio Recent view. */
  activeSlug: string | null;
  /** Opens the create-project dialog (rail segment ①). */
  onCreateProject: () => void;
  /** Opens the create-team-studio dialog (rail footer). */
  onCreateStudio: () => void;
}

/**
 * Narrow-screen studio rail drawer — the hamburger button (shown only below
 * `md`, in the top bar's leading slot) opening a left Sheet with the same
 * `StudioRailContent` as the persistent desktop rail. Closes automatically on
 * navigation (route change) so tapping a rail link doesn't leave the drawer
 * covering the routed content (standard mobile-web drawer behavior).
 *
 * Laid out as the same three-part column as the rail — brand, scrolling
 * content, pinned create-studio — so the two hosts read alike and the footer
 * survives a long studio list here too.
 * @param props the viewer's studios, active slug and create handlers.
 * @param props.studios the viewer's studios.
 * @param props.activeSlug the active studio slug, or null on Recent.
 * @param props.onCreateProject opens the create-project dialog.
 * @param props.onCreateStudio opens the create-team-studio dialog.
 * @returns the hamburger button + rail drawer (hidden at `md` and up).
 */
export function StudioRailDrawer({
  studios,
  activeSlug,
  onCreateProject,
  onCreateStudio,
}: StudioRailDrawerProps): React.JSX.Element {
  const t = useTranslation();
  const [open, setOpen] = React.useState(false);
  const location = useLocation();

  // Close the drawer on navigation so tapping a rail link doesn't leave the
  // sheet covering the content.
  React.useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          type='button'
          aria-label={t('studio.rail.openNav')}
          variant='chrome-ghost'
          size={null}
          className='h-7 w-7 md:hidden'
        >
          <Menu className='h-[18px] w-[18px]' />
        </Button>
      </SheetTrigger>
      <SheetContent
        side='left'
        aria-describedby={undefined}
        className='flex w-64 flex-col p-0'
        data-testid='studio-rail-drawer'
      >
        <SheetTitle className='sr-only'>{t('studio.rail.navLabel')}</SheetTitle>
        {/* Drawer header — brand at the start; the vendor Sheet close (X,
            absolute inset-e-3 top-3) lands in the pe-10 gap at the end, so it
            gets its own row instead of overlapping the first rail item.
            Its ps-3.5 places the brand mark and is not the rail's nested
            indent — the two happen to be the same number and are free to
            diverge.

            The 8px offset is a margin, not padding: this row is a fixed h-9,
            so padding would take those 8 out of the content box and lift the
            vertically centred brand by four, while the close button — absolute
            against the drawer, not against this row — would stay where it is.
            A margin moves the whole box and the two keep lining up. */}
        <div className='mt-2 flex h-9 shrink-0 items-center ps-3.5 pe-10'>
          <Link
            to='/studio'
            aria-label={t('studio.topBar.home')}
            className='flex items-center gap-[7px]'
          >
            <BrandMark size={24} />
            <span className='text-sm font-semibold text-foreground'>
              Breatic
            </span>
          </Link>
        </div>
        {/* ScrollArea (#1773): overlay scrollbar — appears only while
            scrolling, no layout space, hover changes color only. */}
        <ScrollArea className={RAIL_SCROLLER}>
          <StudioRailContent
            studios={studios}
            activeSlug={activeSlug}
            onCreateProject={onCreateProject}
          />
        </ScrollArea>
        <RailFooter onCreateStudio={onCreateStudio} />
      </SheetContent>
    </Sheet>
  );
}
