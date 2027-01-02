// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { getLocale, SceneObjectValuesSchema } from '@breatic/shared';
import { Box, Check, ChevronRight, FolderOpen, Loader2, Lock, TriangleAlert, Upload } from 'lucide-react';
import { Button } from '@web/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@web/components/ui/dialog';
import { Input } from '@web/components/ui/input';
import { Label } from '@web/components/ui/label';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@web/components/ui/select';
import { useTranslation } from '@web/i18n/use-translation';
import { useReturnFocus } from '@web/lib/overlay-focus';
import { withNames } from '@web/lib/slotted-text';
import { cn } from '@web/lib/utils';
import { ModelImportPreview } from '@web/spaces/three-d/ModelImportPreview';
import type { ModelImportController } from '@web/spaces/three-d/model-import-controller';
import { ModelImportError } from '@web/spaces/three-d/model-import-errors';
import { withTierRoom } from '@web/data/tier-limit/tier-room';
import { budgetText, importErrorKey } from '@web/spaces/three-d/model-import-error-text';
import { sourcesFromDrop, sourcesFromFiles, supplementSources } from '@web/spaces/three-d/model-source';

interface SceneModelImportDialogProps {
  /** The Project whose storage the model goes to. */
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  controller: ModelImportController;
  canEdit: boolean;
  /** The Project is archived, which is then why nothing can be imported. */
  archived?: boolean;
  maxInputBytes: number;
  /** Told the new task row once the upload has one. */
  onStarted?: (taskId: string) => void;
}

const NAME_MAX_LENGTH = SceneObjectValuesSchema.shape.name.maxLength ?? undefined;
const uploadIcon = <Upload className='me-2 size-4' />;
const folderIcon = <FolderOpen className='me-2 size-4' />;

/**
 * Let the drop zone receive dropped files.
 * @param event - Drag over the drop zone.
 * @throws {never} Never.
 */
function allowDrop(event: React.DragEvent<HTMLDivElement>): void {
  event.preventDefault();
}

/**
 * Show one document-owned import without taking ownership of its operation.
 * @param props - Controlled dialog and live import bindings.
 * @param props.projectId - The Project whose storage the model goes to.
 * @param props.open - Whether this active Space shows the import dialog.
 * @param props.onOpenChange - Hides or reopens the view without cancelling work.
 * @param props.controller - Import owner retained while the Space is open.
 * @param props.canEdit - Current scene write permission.
 * @param props.archived - The Project is archived.
 * @param props.maxInputBytes - Configured input-byte budget shown before selection.
 * @param props.onStarted - Told the new task row once the upload has one.
 * @returns The approved file, preview and model-information dialog.
 * @throws {never} Import failures remain visible in the controller snapshot.
 */
export const SceneModelImportDialog = React.memo(function SceneModelImportDialog({ projectId, open, onOpenChange, controller, canEdit, archived = false, maxInputBytes, onStarted }: SceneModelImportDialogProps): React.JSX.Element {
  const snapshot = React.useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const t = useTranslation();
  const id = React.useId();
  const readOnlyHint = t(archived ? 'project.archived.banner' : 'spaces.threeD.importModel.readOnlyHint');
  const fileInput = React.useRef<HTMLInputElement>(null);
  const folderInput = React.useRef<HTMLInputElement>(null);
  const appendFiles = React.useRef(false);
  const [details, setDetails] = React.useState(false);
  const returnFocus = useReturnFocus(open);
  // Starting holds the dialog: the file is being fingerprinted and its upload asked for.
  const busy = snapshot.phase === 'starting';
  const checking = snapshot.phase === 'checking';
  const prepared = snapshot.prepared;
  const failedUpload = snapshot.phase === 'failed' && prepared !== null;
  const hasInput = snapshot.phase !== 'idle';
  const error = snapshot.error;
  const uploadFailure = failedUpload ? snapshot.uploadFailure : null;
  const errorText = error instanceof ModelImportError ? t(importErrorKey(error.code))
    : uploadFailure ? withNames(t, uploadFailure.key, uploadFailure.params) : t('spaces.threeD.importModel.errorLoad');
  const retryable = failedUpload && (uploadFailure?.retryable ?? true);
  // A check that failed outside the model content can succeed on the same retained collection.
  const retryCheck = snapshot.phase === 'failed' && prepared === null && error !== null && !(error instanceof ModelImportError) && snapshot.files.length > 0;
  // The control that started a check stays mounted and focusable while that check runs; any later select publishes a new snapshot.
  const [started, setStarted] = React.useState<{ snapshot: typeof snapshot; control: 'retry' | 'supplement' } | null>(null);
  const checkRetrying = checking && started?.snapshot === snapshot && started.control === 'retry';
  const supplementing = checking && started?.snapshot === snapshot && started.control === 'supplement';
  const confirmDisabled = !prepared || !['ready', 'failed', 'starting'].includes(snapshot.phase) || (failedUpload && !retryable) || !canEdit || !snapshot.name.trim();
  const primaryUnavailable = !retryCheck && !checkRetrying && !busy && confirmDisabled;
  const primaryButton = React.useRef<HTMLButtonElement>(null);
  const chooseFilesButton = React.useRef<HTMLButtonElement>(null);
  const addResourcesButton = React.useRef<HTMLButtonElement>(null);
  const content = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    // A focused button that turns natively disabled drops keyboard focus to the body, and one that unmounts drops it to the dialog;
    // hand it to the next step: the primary footer button (Import or Retry) when it is available, otherwise the control that remedies the refusal.
    const active = document.activeElement;
    if (checking || (active !== document.body && active !== content.current && !(primaryUnavailable && active === primaryButton.current))) return;
    (primaryUnavailable ? addResourcesButton.current ?? chooseFilesButton.current : primaryButton.current)?.focus();
  }, [primaryUnavailable, checking]);

  /**
   * Open one of the hidden pickers, or say the storage is full.
   * @param input - The picker.
   * @param append - Whether its files join the current model.
   * @throws {never} Never.
   */
  const choose = React.useCallback((input: React.RefObject<HTMLInputElement | null>, append: boolean): void => {
    void withTierRoom({ limit: 'storage', projectId }, () => {
      appendFiles.current = append;
      input.current?.click();
    });
  }, [projectId]);
  /**
   * Ask for a fresh source collection through the browser's hidden file input.
   * @throws {never} Never directly.
   */
  const chooseFiles = React.useCallback((): void => choose(fileInput, false), [choose]);
  /**
   * Ask for a directory while preserving its relative source paths.
   * @throws {never} Never directly.
   */
  const chooseFolder = React.useCallback((): void => choose(folderInput, false), [choose]);
  /**
   * Add missing resources to the same selected entry and original collection.
   * @throws {never} Never directly.
   */
  const supplement = React.useCallback((): void => choose(fileInput, true), [choose]);
  /**
   * Send original File objects to the document's inspection operation.
   * @param event - Hidden picker result.
   * @throws {never} Inspection failures are represented by controller state.
   */
  const selectedFiles = React.useCallback((event: React.ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (!files.length) return;
    const current = controller.getSnapshot();
    const append = appendFiles.current;
    appendFiles.current = false;
    setDetails(false);
    void (append ? controller.supplement(supplementSources(files, current.missing)) : controller.select(sourcesFromFiles(files)));
    if (append) setStarted({ snapshot: controller.getSnapshot(), control: 'supplement' });
  }, [controller]);
  /**
   * Read a dropped file collection through the same inspection entry point.
   * @param event - Drop on the finite input surface.
   * @throws {never} Inspection failures are represented by controller state.
   */
  const dropFiles = React.useCallback((event: React.DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    if (!canEdit || busy) return;
    // A drag that carries no files (selected text, a link) is not a selection.
    if (!event.dataTransfer.files.length) return;
    setDetails(false);
    // An unreadable drop is inspected as dropped, so the read failure shows as the selection's own error.
    const dropped = sourcesFromFiles(Array.from(event.dataTransfer.files));
    void controller.selectWhenRead(sourcesFromDrop(event.dataTransfer).catch(() => dropped));
  }, [canEdit, busy, controller]);
  /**
   * Reinspect the same resource collection around an explicitly selected entry.
   * @param entry - User-selected normalized model path.
   * @throws {never} Inspection failures are represented by controller state.
   */
  const changeEntry = React.useCallback((entry: string): void => {
    setDetails(false);
    void controller.select(controller.getSnapshot().files, entry);
  }, [controller]);
  /**
   * Forward the exact visible object-name draft.
   * @param event - Name input change.
   * @throws {never} Never directly.
   */
  const changeName = React.useCallback((event: React.ChangeEvent<HTMLInputElement>): void => {
    controller.setName(event.currentTarget.value);
  }, [controller]);
  const handedOff = React.useRef(false);
  /**
   * Start the upload; once it has a task row the dialog closes and the row is handed up.
   * @throws {never} Controller state retains any refusal.
   */
  const confirm = React.useCallback((): void => {
    void controller.confirm().then((taskId) => {
      if (taskId === null) return;
      handedOff.current = true;
      onOpenChange(false);
      onStarted?.(taskId);
    });
  }, [controller, onOpenChange, onStarted]);
  /**
   * Check the retained collection and main file again.
   * @throws {never} Never directly.
   */
  const checkAgain = React.useCallback((): void => {
    void controller.select(snapshot.files, snapshot.entry);
    setStarted({ snapshot: controller.getSnapshot(), control: 'retry' });
  }, [controller, snapshot.files, snapshot.entry]);
  /**
   * Hide this view while the document retains its checked input.
   * @throws {never} Never directly.
   */
  const hide = React.useCallback((): void => onOpenChange(false), [onOpenChange]);
  /**
   * Return focus to the opener, except when the dialog closed because an upload started: the new row has it then.
   * @param event - Radix's close auto-focus event.
   * @throws {never} Never directly.
   */
  const closeFocus = React.useCallback((event: Event): void => {
    if (!handedOff.current) { returnFocus(event); return; }
    handedOff.current = false;
    event.preventDefault();
  }, [returnFocus]);
  /**
   * Close on every request except while the upload is starting, so its answer has a dialog to show in.
   * @param next - The requested open state.
   * @throws {never} Never directly.
   */
  const changeOpen = React.useCallback((next: boolean): void => {
    if (!next && controller.getSnapshot().phase === 'starting') return;
    onOpenChange(next);
  }, [controller, onOpenChange]);
  /**
   * Show or hide the selected collection's file list.
   * @throws {never} Never.
   */
  const toggleDetails = React.useCallback((): void => setDetails((value) => !value), []);
  const detailsIcon = React.useMemo(() => <ChevronRight className={details ? 'me-1 size-3 rotate-90 rtl:-rotate-90 rtl:-scale-x-100' : 'me-1 size-3 rtl:-scale-x-100'} />, [details]);

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogContent ref={content} className='max-w-[760px]' onCloseAutoFocus={closeFocus} data-testid='model-import-dialog'>
      <DialogHeader><DialogTitle>{t('spaces.threeD.importModel.title')}</DialogTitle><DialogDescription>{t('spaces.threeD.importModel.description')}</DialogDescription></DialogHeader>
      <ScrollArea viewportClassName='max-h-[calc(100dvh-200px)] p-4'>
        <div className='space-y-4'>
          <div className='flex items-center gap-2'>
            <Button ref={chooseFilesButton} variant='outline' icon={uploadIcon} onClick={chooseFiles} disabled={busy || !canEdit}>{t('spaces.threeD.importModel.chooseFiles')}</Button>
            <Button variant='outline' icon={folderIcon} onClick={chooseFolder} disabled={busy || !canEdit}>{t('spaces.threeD.importModel.chooseFolder')}</Button>
            <span className='ms-auto shrink-0 text-xs text-muted-foreground'>{t('spaces.threeD.importModel.inputLimit', { size: Math.floor(maxInputBytes / 1024 / 1024) })}</span>
            <input ref={fileInput} type='file' multiple hidden onChange={selectedFiles} />
            <input ref={folderInput} type='file' multiple hidden {...{ webkitdirectory: '' }} onChange={selectedFiles} />
          </div>
          {!hasInput ? <div className={cn('grid h-[300px] place-items-center rounded-chrome border border-border bg-muted/30 p-4', canEdit && 'border-dashed')} onDragOver={allowDrop} onDrop={dropFiles} data-testid='model-import-dropzone'>
            <div className='space-y-3 text-center'>
              {canEdit ? <Upload className='mx-auto size-7 text-muted-foreground' /> : <Lock className='mx-auto size-6 text-muted-foreground' />}
              <p>{canEdit ? t('spaces.threeD.importModel.dropFiles') : t('spaces.threeD.importModel.readOnly')}</p>
              <p className='max-w-[340px] text-sm text-muted-foreground'>{canEdit ? t('spaces.threeD.importModel.resourceHint') : readOnlyHint}</p>
            </div>
          </div> : <div className='grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-4'>
            <div className='h-[300px] min-w-0 overflow-hidden rounded-chrome border border-border bg-muted/30'>
              {prepared?.preview ? <ModelImportPreview root={prepared.preview} /> : <div className='grid h-full place-items-center p-4 text-center text-sm text-muted-foreground'><div className='space-y-2'>
                {checking ? <Loader2 className='mx-auto size-6 animate-spin' /> : <Box className='mx-auto size-8' />}
                <p>{checking ? t('spaces.threeD.importModel.checking') : t('spaces.threeD.importModel.preview')}</p>
              </div></div>}
            </div>
            <div className='flex min-w-0 flex-col gap-4'>
              {snapshot.entries.length > 1 && <div className='min-w-0 space-y-2'><Label htmlFor={`${id}:entry`}>{t('spaces.threeD.importModel.entry')}</Label><Select value={snapshot.entry ?? ''} onValueChange={changeEntry} disabled={busy || !canEdit}><SelectTrigger id={`${id}:entry`}><SelectValue placeholder={t('spaces.threeD.importModel.chooseEntry')} /></SelectTrigger><SelectContent>{snapshot.entries.map((entry) => <SelectItem key={entry} value={entry}><bdi dir='ltr' className='break-all'>{entry}</bdi></SelectItem>)}</SelectContent></Select></div>}
              <div className='space-y-2'><Label htmlFor={`${id}:name`}>{t('spaces.threeD.importModel.name')}</Label><Input id={`${id}:name`} value={snapshot.name} autoComplete='off' maxLength={NAME_MAX_LENGTH} onChange={changeName} disabled={busy || checking || !canEdit} /></div>
              <div className='space-y-2 text-xs text-muted-foreground'>
                {snapshot.entry && <p className='break-all'><bdi dir='ltr'>{snapshot.entry}</bdi></p>}
                {snapshot.paths.length > 0 && <p>{t('spaces.threeD.importModel.fileCount', { count: snapshot.paths.length })}{prepared?.meshCount !== undefined && <> · {t('spaces.threeD.importModel.meshCount', { count: prepared.meshCount })}</>}{prepared?.skinned && <> · {t('spaces.threeD.importModel.skinned')}</>}</p>}
              </div>
              {checking ? <p className='flex items-center gap-2 text-sm text-muted-foreground'><Loader2 className='size-4 shrink-0 animate-spin' />{t('spaces.threeD.importModel.checkingResources')}</p>
                : error instanceof ModelImportError && error.code === 'entry' ? <p className='text-sm text-muted-foreground'>{errorText}</p>
                  : error ? <div className='space-y-2'><p className='flex items-start gap-2 text-sm text-status-error'><TriangleAlert className='mt-0.5 size-4 shrink-0' /><span>{errorText}</span></p>{error instanceof ModelImportError && error.budget && <p className='ps-6 text-xs text-muted-foreground'>{budgetText(t, error.budget, getLocale())}</p>}{error instanceof ModelImportError && error.detail && <p className='break-all ps-6 text-xs text-muted-foreground'><bdi dir='ltr'>{error.detail}</bdi></p>}{snapshot.missing.length > 0 && <ScrollArea viewportClassName='max-h-24'><div className='space-y-1 ps-6 text-xs text-muted-foreground'>{snapshot.missing.map((path) => <p className='break-all' key={path}><bdi dir='ltr'>{path}</bdi></p>)}</div></ScrollArea>}</div>
                    : <p className='flex items-center gap-2 text-sm'><Check className='size-4 shrink-0 text-status-success' />{t('spaces.threeD.importModel.ready')}</p>}
              {!canEdit && <p className='text-sm text-muted-foreground'>{readOnlyHint}</p>}
              {(snapshot.missing.length > 0 || supplementing) && <Button ref={addResourcesButton} variant='outline' className='w-fit' loading={supplementing} onClick={supplement} disabled={busy || !canEdit}>{t('spaces.threeD.importModel.addResources')}</Button>}
              {prepared?.warnings?.length ? <div className='space-y-1 text-xs text-muted-foreground'><p>{t('spaces.threeD.importModel.optionalExtensions')}</p>{prepared.warnings.map((warning) => <p key={warning} className='break-all'>{warning}</p>)}</div> : null}
              {snapshot.paths.length > 0 && <Button variant='ghost' size='compact' className='w-fit text-xs text-muted-foreground' icon={detailsIcon} onClick={toggleDetails}>{details ? t('spaces.threeD.importModel.hideFiles') : t('spaces.threeD.importModel.showFiles')}</Button>}
              {details && <ScrollArea className='h-[70px]' viewportClassName='space-y-1'><div className='space-y-1 text-xs text-muted-foreground'>{snapshot.paths.map((path) => <p key={path} className='break-all'><bdi dir='ltr'>{path}</bdi></p>)}</div></ScrollArea>}
            </div>
          </div>}
        </div>
      </ScrollArea>
      <DialogFooter><Button variant='outline' onClick={hide} disabled={busy}>{checking ? t('spaces.threeD.importModel.hide') : t('common.cancel')}</Button>{retryCheck || checkRetrying ? <Button ref={primaryButton} loading={checkRetrying} onClick={checkAgain} disabled={!canEdit}>{t('spaces.threeD.importModel.retry')}</Button>
        : <Button ref={primaryButton} loading={busy} onClick={confirm} disabled={confirmDisabled}>{retryable ? t('spaces.threeD.importModel.retry') : t('spaces.threeD.importModel.confirm')}</Button>}</DialogFooter>
    </DialogContent>
  </Dialog>;
});
