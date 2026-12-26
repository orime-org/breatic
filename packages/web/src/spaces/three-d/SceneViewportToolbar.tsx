// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Clapperboard, Layers, MoreHorizontal, PictureInPicture2, Redo2, SlidersHorizontal, Undo2 } from 'lucide-react';
import { Badge } from '@web/components/ui/badge';
import { SceneIconButton } from '@web/spaces/three-d/SceneIconButton';
import { useTranslation } from '@web/i18n/use-translation';
export type ScenePanel = 'properties' | 'objects' | 'tasks' | 'director';

/** The largest running count the Tasks button spells out; more reads as `99+`. */
const COUNT_CAP = 99;

const icons = {
  undo: <Undo2 className='size-3.5 rtl:-scale-x-100' />, redo: <Redo2 className='size-3.5 rtl:-scale-x-100' />,
  properties: <SlidersHorizontal className='size-4' />, objects: <Layers className='size-4' />,
  tasks: <MoreHorizontal className='size-4' />, director: <Clapperboard className='size-4' />, minimap: <PictureInPicture2 className='size-3.5' />,
};

/**
 * Keep personal history, scene panels, the viewfinder and the overview switch in the approved order.
 * @param root0 - Scene controls and their current owner bindings.
 * @param root0.undo - Whether personal history can undo a shared edit.
 * @param root0.redo - Whether personal history can redo a shared edit.
 * @param root0.onHistory - Runs a personal history step.
 * @param root0.hasSelection - Whether properties can be opened.
 * @param root0.onPanel - Opens or toggles the requested right panel.
 * @param root0.minimap - Whether the native overview is visible.
 * @param root0.minimapDisabled - Whether the minimap cannot be toggled now, as while the viewfinder is open.
 * @param root0.onMinimap - Toggles the native overview allocation.
 * @param root0.viewfinderHost - Receives the place the viewfinder renders its button into.
 * @param root0.runningTasks - How many of the Space's task rows run, shown on the Tasks button; 0 shows nothing.
 * @param root0.openPanel - The right panel on screen, whose button shows selected; null while the panel is closed.
 * @returns The floating action controls.
 * @throws {never} Actions delegate to the existing scene owner.
 */
export const SceneViewportToolbar = React.memo(function SceneViewportToolbar({ undo, redo, onHistory, hasSelection, onPanel, minimap, minimapDisabled = false, onMinimap, viewfinderHost, runningTasks, openPanel }: {
  undo: boolean; redo: boolean; onHistory: (step: 'undo' | 'redo') => void; hasSelection: boolean;
  onPanel: (panel: ScenePanel) => void; minimap: boolean; minimapDisabled?: boolean; onMinimap: () => void;
  viewfinderHost: (host: HTMLDivElement | null) => void; runningTasks: number; openPanel: ScenePanel | null;
}): React.JSX.Element {
  const t = useTranslation();
  /**
   * Undo the current personal command.
   * @throws {never} Delegates to the session.
   */
  const undoStep = React.useCallback((): void => onHistory('undo'), [onHistory]);
  /**
   * Redo the current personal command.
   * @throws {never} Delegates to the session.
   */
  const redoStep = React.useCallback((): void => onHistory('redo'), [onHistory]);
  /**
   * Toggle selected-object properties.
   * @throws {never} Delegates to the host.
   */
  const showProperties = React.useCallback((): void => onPanel('properties'), [onPanel]);
  /**
   * Toggle the scene object list.
   * @throws {never} Delegates to the host.
   */
  const showObjects = React.useCallback((): void => onPanel('objects'), [onPanel]);
  /**
   * Toggle the generation task list.
   * @throws {never} Delegates to the host.
   */
  const showTasks = React.useCallback((): void => onPanel('tasks'), [onPanel]);
  /**
   * Toggle the director console.
   * @throws {never} Delegates to the host.
   */
  const showDirector = React.useCallback((): void => onPanel('director'), [onPanel]);
  return <div className='flex rounded-md border border-border bg-popover py-1 shadow' data-testid='scene-viewport-toolbar'>
    <div className='flex items-center gap-0.5 border-e border-border px-1'><SceneIconButton label={t('spaces.threeD.undo')} disabled={!undo} onClick={undoStep}>{icons.undo}</SceneIconButton><SceneIconButton label={t('spaces.threeD.redo')} disabled={!redo} onClick={redoStep}>{icons.redo}</SceneIconButton></div>
    <div className='flex items-center gap-0.5 border-e border-border px-1'>
      <SceneIconButton data-testid='scene-properties-trigger' label={t('spaces.threeD.properties')} active={openPanel === 'properties'} disabled={!hasSelection} onClick={showProperties}>{icons.properties}</SceneIconButton>
      <SceneIconButton data-testid='scene-objects-trigger' label={t('spaces.threeD.objects')} active={openPanel === 'objects'} onClick={showObjects}>{icons.objects}</SceneIconButton>
      {/* The count sits beside the button, since a div cannot sit inside one, and lets the pointer through to it. */}
      <div className='relative inline-flex'>
        <SceneIconButton data-testid='scene-tasks-trigger' label={t('spaces.threeD.tasks')} active={openPanel === 'tasks'} onClick={showTasks}>{icons.tasks}</SceneIconButton>
        {runningTasks > 0 ? <Badge data-testid='scene-tasks-count' className='pointer-events-none absolute -inset-e-1 -top-1 h-4 min-w-4 justify-center rounded-full border-popover bg-foreground px-1 py-0 text-2xs font-semibold tabular-nums leading-none text-background shadow-none'>
          {runningTasks > COUNT_CAP ? `${COUNT_CAP}+` : runningTasks}
        </Badge> : null}
      </div>
      <SceneIconButton data-testid='scene-director-trigger' label={t('spaces.threeD.director.open')} active={openPanel === 'director'} onClick={showDirector}>{icons.director}</SceneIconButton>
    </div><div className='flex items-center gap-0.5 px-1'><div ref={viewfinderHost} className='contents' /><SceneIconButton label={t('spaces.threeD.minimap')} active={minimap && !minimapDisabled} disabled={minimapDisabled} onClick={onMinimap}>{icons.minimap}</SceneIconButton></div>
  </div>;
});
