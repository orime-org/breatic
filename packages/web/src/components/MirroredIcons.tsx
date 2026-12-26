// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Icons that say a direction and are handed on as a value (`icon: LogOut`),
 * drawn mirrored where the interface runs right to left. An icon written in
 * place carries `rtl:-scale-x-100` itself.
 */

import { IndentDecrease, IndentIncrease, LogOut, Redo2, Undo2, type LucideIcon, type LucideProps } from 'lucide-react';
import * as React from 'react';

import { cn } from '@web/lib/utils';

/**
 * An icon that turns over where the interface runs right to left.
 * @param Icon - The icon.
 * @returns The icon to hand on.
 */
function mirrored(Icon: LucideIcon): LucideIcon {
  return React.forwardRef<SVGSVGElement, LucideProps>(function MirroredIcon({ className, ...props }, ref) {
    return <Icon ref={ref} className={cn('rtl:-scale-x-100', className)} {...props} />;
  });
}

/** Leaving a Project or the account. */
export const MirroredLogOut = mirrored(LogOut);

/** Undoing a change, or giving something back. */
export const MirroredUndo2 = mirrored(Undo2);

/** Doing an undone change again. */
export const MirroredRedo2 = mirrored(Redo2);

/** Moving a block one level in. */
export const MirroredIndentIncrease = mirrored(IndentIncrease);

/** Moving a block one level out. */
export const MirroredIndentDecrease = mirrored(IndentDecrease);
