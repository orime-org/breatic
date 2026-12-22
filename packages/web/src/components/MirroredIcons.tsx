// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Icons that say a direction and are handed on as a value (`icon: LogOut`),
 * drawn mirrored where the interface runs right to left. An icon written in
 * place carries `rtl:-scale-x-100` itself.
 */

import { IndentDecrease, IndentIncrease, LogOut, Undo2, type LucideProps } from 'lucide-react';
import * as React from 'react';

import { cn } from '@web/lib/utils';

/** Leaving a Project or the account. */
export const MirroredLogOut = React.forwardRef<SVGSVGElement, LucideProps>(function MirroredLogOut({ className, ...props }, ref) {
  return <LogOut ref={ref} className={cn('rtl:-scale-x-100', className)} {...props} />;
});

/** Giving something back. */
export const MirroredUndo2 = React.forwardRef<SVGSVGElement, LucideProps>(function MirroredUndo2({ className, ...props }, ref) {
  return <Undo2 ref={ref} className={cn('rtl:-scale-x-100', className)} {...props} />;
});

/** Moving a block one level in. */
export const MirroredIndentIncrease = React.forwardRef<SVGSVGElement, LucideProps>(function MirroredIndentIncrease({ className, ...props }, ref) {
  return <IndentIncrease ref={ref} className={cn('rtl:-scale-x-100', className)} {...props} />;
});

/** Moving a block one level out. */
export const MirroredIndentDecrease = React.forwardRef<SVGSVGElement, LucideProps>(function MirroredIndentDecrease({ className, ...props }, ref) {
  return <IndentDecrease ref={ref} className={cn('rtl:-scale-x-100', className)} {...props} />;
});
