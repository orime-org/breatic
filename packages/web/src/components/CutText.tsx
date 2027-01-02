// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';

/**
 * Text cut short with an ellipsis that shows in full on hover, only when it is cut (as the Document outline's headings do).
 * @param props - The text and its classes.
 * @param props.children - The whole text.
 * @param props.className - Classes of the span, including `truncate` or `line-clamp-*`.
 * @param props.dir - Its direction: its own words', or `ltr` for a path.
 * @returns The span.
 */
export function CutText({ children, className, dir }: { children: React.ReactNode; className: string; dir: 'auto' | 'ltr' }): React.JSX.Element {
  const ref = React.useRef<HTMLSpanElement>(null);
  const [tip, setTip] = React.useState(false);
  const openTip = React.useCallback((open: boolean) => {
    const element = ref.current;
    // Glyphs taller than their line reach a pixel past the box without being cut.
    setTip(open && element !== null && (element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight + 1));
  }, []);
  return (
    <Tooltip open={tip} onOpenChange={openTip}>
      <TooltipTrigger asChild>
        <span ref={ref} dir={dir} className={className}>
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent dir={dir} className='max-w-sm break-words'>{children}</TooltipContent>
    </Tooltip>
  );
}
