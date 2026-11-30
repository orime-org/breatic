// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import type { HocuspocusProvider } from '@hocuspocus/provider';
import { TEXT_TOOL_RUN_CHANGED_SIGNAL, type TextToolRunSummary } from '@breatic/shared';
import { Button } from '@web/components/ui/button';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@web/components/ui/sheet';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@web/components/ui/select';
import { textToolsApi } from '@web/data/api/text-tools';
import { ApiException } from '@web/data/api/types';
import { useExclusiveOverlay } from '@web/features/exclusive-overlay/use-exclusive-overlay';
import { TextResultsContext, type TextResultDocumentAdapter, type TextResultsContextValue } from '@web/features/text-results/text-results-context';
import { useTranslation } from '@web/i18n/use-translation';
import { getLocale } from '@breatic/shared';
import { toast } from '@web/lib/toast';
import { reduceAiSession, commandOfTextToolRun } from '@web/spaces/document/document-ai-session';
import { INITIAL_TEXT_LISTING, INITIAL_TEXT_READING, reduceTextResultListing, reduceTextResultReading, type TextResultListing, type TextResultReading, type TextResultScope } from '@web/pages/project/text-result-state';

const DocumentAiResultPreview = React.lazy(() => import('@web/spaces/document/DocumentAiDialog').then((module) => ({ default: module.DocumentAiResultPreview })));
const statusKeys = { running: 'spaces.document.records.running', completed: 'spaces.document.records.completed', failed: 'spaces.document.records.failed', aborted: 'spaces.document.records.aborted' } as const;

/**
 * Read the existing command's visible name without exposing an internal tool identifier.
 * @param tool - The stored tool.
 * @param translate - The current UI translator.
 * @returns Its visible title.
 */
function toolTitle(tool: string, translate: (key: string) => string): string {
  const names: Record<string, string> = {
    polish: 'spaces.document.commands.ai_refine', expand: 'spaces.document.commands.ai_expand',
    shorten: 'spaces.document.commands.ai_shorten', storyboard: 'spaces.document.commands.ai_storyboard',
    translate: 'spaces.document.commands.ai_translate', rewrite: 'spaces.document.commands.ai_tone', custom: 'spaces.document.commands.ai_custom',
  };
  return translate(names[tool] ?? 'spaces.document.records.otherTool');
}

/** The shell supplies current context; reading never requires a mounted Document. */
interface ProjectTextResultsProps {
  readonly projectId: string;
  readonly userId: string | undefined;
  readonly currentDocumentId: string | null;
  readonly readable: boolean;
  readonly spaces: readonly { readonly id: string; readonly name: string }[];
  readonly provider: Pick<HocuspocusProvider, 'on' | 'off'> | null | undefined;
  readonly children: React.ReactNode;
}

/**
 * Whether a read refusal means protected content must immediately disappear.
 * @param error - The normalized request error.
 * @returns Whether the current read is no longer authorized.
 */
function unavailable(error: unknown): boolean { return error instanceof ApiException && [401, 403, 404].includes(error.status); }

/**
 * Own the one private record list and detail for the lifetime of one Project.
 * @param props - The Project, current identity, document and meta provider.
 * @param props.projectId - The Project owning this controller.
 * @param props.userId - The current authenticated actor, absent on sign-out.
 * @param props.currentDocumentId - The Document currently on screen, if any.
 * @param props.readable - Whether the current identity may keep protected results visible.
 * @param props.spaces - The Project current Space names, used only for labels.
 * @param props.provider - The current Project meta provider.
 * @param props.children - The Project content whose entrances share this controller.
 * @returns Its provider and record surface.
 */
export function ProjectTextResults({ projectId, userId, currentDocumentId, readable, spaces, provider, children }: ProjectTextResultsProps): React.JSX.Element {
  const t = useTranslation();
  const [opened, setOpened] = useExclusiveOverlay('project-text-results');
  const [listing, setListing] = React.useState<TextResultListing>(INITIAL_TEXT_LISTING);
  const listingRef = React.useRef(listing);
  const [reading, setReading] = React.useState<TextResultReading>(INITIAL_TEXT_READING);
  const readingRef = React.useRef(reading);
  const adapter = React.useRef<TextResultDocumentAdapter | null>(null);
  const [, refreshDocument] = React.useReducer((value: number): number => value + 1, 0);
  const [target, setTarget] = React.useState<'none' | 'cursor' | 'range'>('none');
  const [writing, setWriting] = React.useState(false);
  const alive = React.useRef(true);
  const readableRef = React.useRef(readable);
  readableRef.current = readable;
  const currentDocument = React.useRef(currentDocumentId);
  currentDocument.current = currentDocumentId;
  const loadFailed = t('spaces.document.records.readFailed');
  const targetRequired = t('spaces.document.records.targetRequired');

  /** Clear coordinates through the current adapter, leaving the saved result untouched. */
  const clearTarget = React.useCallback((): void => { adapter.current?.clear(); setTarget('none'); }, []);
  /** Apply one list transition synchronously so two requests get distinct sequence numbers. */
  const listEvent = React.useCallback((event: Parameters<typeof reduceTextResultListing>[1]): TextResultListing => {
    const next = reduceTextResultListing(listingRef.current, event);
    listingRef.current = next;
    setListing(next);
    return next;
  }, []);
  /** Apply one detail transition before asynchronous callbacks can observe it. */
  const readEvent = React.useCallback((event: Parameters<typeof reduceTextResultReading>[1]): TextResultReading => {
    const next = reduceTextResultReading(readingRef.current, event);
    readingRef.current = next;
    setReading(next);
    return next;
  }, []);
  /** Remove protected facts after identity or Project permission is lost. */
  const hideProtected = React.useCallback((): void => {
    listEvent({ type: 'unavailable' }); readEvent({ type: 'unavailable' }); clearTarget();
  }, [listEvent, readEvent, clearTarget]);

  /**
   * Read one bounded metadata page; this path only sends GET.
   * @param scope - The Project or current Document scope.
   * @param cursor - A page cursor supplied by the original server response.
   */
  const loadList = React.useCallback((scope: TextResultScope, cursor?: string): void => {
    if (!readableRef.current) { hideProtected(); return; }
    const { seq } = listEvent({ type: 'load', scope });
    void textToolsApi.listRuns(projectId, scope.kind === 'document' ? scope.spaceId : undefined, cursor).then((page) => {
      if (alive.current) listEvent({ type: 'received', seq, page });
    }, (error: unknown) => {
      if (!alive.current || listingRef.current.seq !== seq) return;
      if (unavailable(error)) hideProtected(); else listEvent({ type: 'error', seq });
      toast.error(loadFailed);
    });
  }, [projectId, listEvent, hideProtected, loadFailed]);

  /**
   * Read the chosen result using current identity without its original admitted epoch.
   * @param runId - The chosen metadata row.
   */
  const readRun = React.useCallback((runId: string): void => {
    if (!readableRef.current) { hideProtected(); return; }
    if (readingRef.current.runId !== runId) clearTarget();
    const { seq } = readEvent({ type: 'read', runId });
    void textToolsApi.getRun(projectId, runId).then((run) => {
      if (alive.current) readEvent({ type: 'received', seq, run });
    }, (error: unknown) => {
      if (!alive.current || readingRef.current.seq !== seq) return;
      if (unavailable(error)) hideProtected(); else readEvent({ type: 'error', seq });
      toast.error(loadFailed);
    });
  }, [projectId, readEvent, clearTarget, hideProtected, loadFailed]);

  const open = React.useCallback((scope: TextResultScope): void => {
    clearTarget(); setOpened(true); loadList(scope);
  }, [clearTarget, setOpened, loadList]);
  const registerDocument = React.useCallback((next: TextResultDocumentAdapter): (() => void) => {
    adapter.current?.clear(); adapter.current = next; setTarget('none'); refreshDocument();
    return (): void => {
      if (adapter.current !== next) return;
      next.clear(); adapter.current = null; setTarget('none'); refreshDocument();
    };
  }, []);
  const context = React.useMemo<TextResultsContextValue>(() => ({ open, registerDocument, clearTarget }), [open, registerDocument, clearTarget]);

  React.useEffect(() => {
    alive.current = true;
    return (): void => { alive.current = false; adapter.current?.clear(); };
  }, []);
  React.useEffect(() => {
    listEvent({ type: 'close' }); readEvent({ type: 'close' }); clearTarget(); setOpened(false);
  }, [userId, projectId, listEvent, readEvent, clearTarget, setOpened]);
  React.useEffect(() => {
    if (!readable) hideProtected();
  }, [readable, hideProtected]);
  React.useEffect(() => {
    clearTarget();
    const scope = listingRef.current.scope;
    if (listingRef.current.phase !== 'closed' && scope.kind === 'document' && scope.spaceId !== currentDocumentId) loadList({ kind: 'project' });
  }, [currentDocumentId, clearTarget, loadList]);
  React.useEffect(() => {
    if (opened) return;
    listEvent({ type: 'close' }); readEvent({ type: 'close' }); clearTarget();
  }, [opened, listEvent, readEvent, clearTarget]);
  React.useEffect(() => {
    if (!provider) return;
    /**
     * Refresh only on the person's result signal; Project pages add no timer.
     * @param root0 - The stateless message wrapper.
     * @param root0.payload - The original meta message.
     */
    const changed = ({ payload }: { payload: string }): void => {
      let value: unknown;
      try { value = JSON.parse(payload); } catch { return; }
      if (typeof value !== 'object' || value === null || !('t' in value) || value.t !== TEXT_TOOL_RUN_CHANGED_SIGNAL || !('runId' in value) || typeof value.runId !== 'string') return;
      if (listingRef.current.phase === 'closed' || !readableRef.current) return;
      loadList(listingRef.current.scope);
      if (readingRef.current.runId === value.runId) readRun(value.runId);
    };
    provider.on('stateless', changed);
    return (): void => { provider.off('stateless', changed); };
  }, [provider, loadList, readRun]);

  const onOpenChange = React.useCallback((next: boolean): void => { setOpened(next); }, [setOpened]);
  const changeScope = React.useCallback((value: string): void => {
    loadList(value === 'document' && currentDocument.current !== null ? { kind: 'document', spaceId: currentDocument.current } : { kind: 'project' });
  }, [loadList]);
  const refreshList = React.useCallback((): void => { loadList(listingRef.current.scope); }, [loadList]);
  const nextPage = React.useCallback((): void => {
    const next = listingRef.current.page?.nextCursor;
    if (next) loadList(listingRef.current.scope, next);
  }, [loadList]);
  const refreshRun = React.useCallback((): void => { const id = readingRef.current.runId; if (id !== null) readRun(id); }, [readRun]);
  const closeRun = React.useCallback((): void => { readEvent({ type: 'close' }); clearTarget(); }, [readEvent, clearTarget]);
  const bindTarget = React.useCallback((): void => {
    const current = adapter.current;
    if (current === null || current.spaceId !== currentDocument.current || !current.canWrite()) { clearTarget(); toast.warning(targetRequired); return; }
    const run = readingRef.current.known;
    if (run === null) return;
    const bound = current.bind(run);
    setTarget(bound ?? 'none');
    if (bound === null) toast.warning(targetRequired);
  }, [clearTarget, targetRequired]);
  /**
   * Apply only the current adapter's explicitly chosen target; the reducer issues no request.
   * @param how - The user's insert or replace press.
   */
  const apply = React.useCallback(async (how: 'insert' | 'replace'): Promise<void> => {
    const run = readingRef.current.known;
    const current = adapter.current;
    if (run === null || run.status === 'running' || run.status === 'failed' || run.result.trim() === '') return;
    if (current === null || current.spaceId !== currentDocument.current || !current.canWrite() || target === 'none' || (how === 'replace' && target !== 'range')) { clearTarget(); toast.warning(targetRequired); return; }
    setWriting(true);
    try {
      if (await current.apply(run, how)) { readEvent({ type: 'close' }); clearTarget(); }
      else setTarget(current.targetKind() ?? 'none');
    } finally { setWriting(false); }
  }, [target, clearTarget, targetRequired, readEvent]);
  const insert = React.useCallback((): void => { void apply('insert'); }, [apply]);
  const replace = React.useCallback((): void => { void apply('replace'); }, [apply]);
  const keepDocumentInteractive = React.useCallback((event: Event): void => { event.preventDefault(); }, []);

  const known = reading.known;
  const restored = known === null || known.status === 'running' ? null : reduceAiSession(null, { type: 'restoreResult', runId: known.id, command: commandOfTextToolRun(known), terminal: known.status, result: known.result }).session;
  const applicable = restored !== null && (restored.state === 'done' || restored.state === 'stopped') && restored.result.trim() !== '' && readable;
  const currentWritable = currentDocumentId !== null && adapter.current?.spaceId === currentDocumentId && adapter.current.canWrite();
  const chosenSource = known === null ? null : spaces.find((space) => space.id === known.spaceId)?.name;

  return <TextResultsContext.Provider value={context}>
    {children}
    <Sheet open={opened} onOpenChange={onOpenChange}>
      <SheetContent side='right-floating' className='flex w-3/4 flex-col gap-4 sm:max-w-xl' onInteractOutside={keepDocumentInteractive} data-testid='project-text-record-panel'>
        <SheetHeader className='shrink-0 pr-8'><SheetTitle>{t('spaces.document.records.projectEntry')}</SheetTitle></SheetHeader>
        <div className='flex shrink-0 items-center gap-2'>
          <Select value={listing.scope.kind} onValueChange={changeScope}><SelectTrigger className='flex-1' data-testid='text-record-scope'><SelectValue /></SelectTrigger><SelectContent>
            <SelectItem value='project'>{t('spaces.document.records.projectScope')}</SelectItem>
            <SelectItem value='document' disabled={currentDocumentId === null}>{t('spaces.document.records.documentScope')}</SelectItem>
          </SelectContent></Select>
          <Button variant='outline' loading={listing.phase === 'loading'} onClick={refreshList}>{t('spaces.document.records.refresh')}</Button>
        </div>
        <ScrollArea className='min-h-0 flex-1' viewportClassName='space-y-4 pr-2'>
          {listing.phase === 'unavailable' && <p role='alert' className='text-sm text-muted-foreground'>{t('spaces.document.records.unavailable')}</p>}
          {listing.phase === 'error' && <p role='alert' className='text-sm text-status-error-foreground'>{loadFailed}</p>}
          {listing.phase === 'empty' && <p className='text-sm text-muted-foreground'>{t('spaces.document.records.empty')}</p>}
          <div className='space-y-2'>{listing.page?.runs.map((run) => <TextRecordRow key={run.id} run={run} source={spaces.find((space) => space.id === run.spaceId)?.name ?? null} onRead={readRun} selected={reading.runId === run.id} loading={reading.runId === run.id && reading.phase === 'reading'} />)}</div>
          {listing.page?.hasMore && <Button variant='outline' loading={listing.phase === 'loading'} onClick={nextPage}>{t('spaces.document.records.next')}</Button>}
          {reading.phase !== 'closed' && <section className='space-y-3 border-t border-border pt-4' data-testid='text-record-detail'>
            <div className='flex items-center justify-between gap-2'><h3 className='text-sm font-medium'>{t('spaces.document.records.result')}</h3><Button variant='outline' size='sm' onClick={closeRun}>{t('spaces.document.ai.close')}</Button></div>
            {reading.phase === 'reading' && <p className='text-sm text-muted-foreground'>{t('spaces.document.records.reading')}</p>}
            {reading.phase === 'unavailable' && <p role='alert' className='text-sm text-muted-foreground'>{t('spaces.document.records.unavailable')}</p>}
            {reading.phase === 'read_error' && <p role='alert' className='text-sm text-status-error-foreground'>{known === null ? loadFailed : t('spaces.document.records.knownReadFailed')}</p>}
            {known !== null && <>
              <p className='text-sm'>{t(statusKeys[known.status])}</p>
              <p className='text-xs text-muted-foreground'>{chosenSource ?? t('spaces.document.records.sourceMissing')} · {new Date(known.createdAt).toLocaleString(getLocale())}</p>
              {known.status !== 'running' && known.status !== 'failed' && <React.Suspense fallback={<p className='text-sm text-muted-foreground'>{t('spaces.document.records.reading')}</p>}><DocumentAiResultPreview text={restored?.result ?? known.result} tool={known.tool} /></React.Suspense>}
              <p className='text-xs text-muted-foreground'>{t('spaces.document.records.billing')}</p>
            </>}
            <div className='flex flex-wrap gap-2'>
              <Button variant='outline' loading={reading.phase === 'reading'} onClick={refreshRun}>{t('spaces.document.records.refresh')}</Button>
              <Button variant='outline' disabled={!applicable || !currentWritable || writing} onClick={bindTarget}>{t('spaces.document.records.bind')}</Button>
              <Button variant='outline' loading={writing} disabled={!applicable || !currentWritable || target === 'none'} onClick={insert}>{t('spaces.document.records.insert')}</Button>
              <Button variant='outline' loading={writing} disabled={!applicable || !currentWritable || target !== 'range'} onClick={replace}>{t('spaces.document.records.replace')}</Button>
            </div>
            <p className='text-xs text-muted-foreground'>{!currentWritable ? t('spaces.document.records.needDocument') : target === 'none' ? targetRequired : target === 'cursor' ? t('spaces.document.records.cursorTarget') : t('spaces.document.records.rangeTarget')}</p>
          </section>}
        </ScrollArea>
      </SheetContent>
    </Sheet>
  </TextResultsContext.Provider>;
}

/**
 * One metadata row in the shared list.
 * @param props - Its current metadata and stable selection callback.
 * @returns The mouse-selectable row.
 */
const TextRecordRow = React.memo(function TextRecordRow({ run, source, selected, loading, onRead }: { run: TextToolRunSummary; source: string | null; selected: boolean; loading: boolean; onRead: (id: string) => void }): React.JSX.Element {
  const t = useTranslation();
  const read = React.useCallback((): void => { onRead(run.id); }, [run.id, onRead]);
  return <Button variant='outline' loading={loading} onClick={read} className={`h-auto w-full justify-start whitespace-normal text-left ${selected ? 'border-active-border' : ''}`} data-testid='text-record-row'>
    <span className='min-w-0 break-words'>{toolTitle(run.tool, t)} · {source ?? t('spaces.document.records.sourceMissing')} · {new Date(run.createdAt).toLocaleString(getLocale())} · {t(statusKeys[run.status])}</span>
  </Button>;
});
