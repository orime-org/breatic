// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type * as React from 'react';
import { Plus } from 'lucide-react';

import { Button } from '@web/components/ui/button';
import { RailIcon } from '@web/pages/studio/rail/RailIcon';
import {
  RAIL_LIST,
  RAIL_ROW_IDLE,
  RAIL_ROW_TOP,
} from '@web/pages/studio/rail/rail-row';

interface RailCreateActionsProps {
  /** Label for the create-project action (resolved i18n). */
  createProjectLabel: string;
  /** Opens the create-project dialog (with its studio selector, slice §7). */
  onCreateProject: () => void;
}

/**
 * Rail create actions (spec §4.1 segment ①): create project, which opens the
 * dialog.
 *
 * Create-studio used to sit here behind a rule of its own. It creates a
 * Studio rather than something inside the Studio you are already in, so it
 * moved to `RailFooter`, where that difference is what the layout says instead
 * of a rule mid-list leaving the user to guess.
 * @param props the action label and the create handler.
 * @param props.createProjectLabel the create-project label.
 * @param props.onCreateProject opens the create-project dialog.
 * @returns the rail's create-action segment.
 */
export function RailCreateActions({
  createProjectLabel,
  onCreateProject,
}: RailCreateActionsProps): React.JSX.Element {
  return (
    <div className={RAIL_LIST}>
      <Button
        type='button'
        variant={null}
        size={null}
        onClick={onCreateProject}
        data-testid='rail-create-project'
        className={`${RAIL_ROW_TOP} ${RAIL_ROW_IDLE}`}
      >
        <RailIcon icon={Plus} />
        {createProjectLabel}
      </Button>
    </div>
  );
}
