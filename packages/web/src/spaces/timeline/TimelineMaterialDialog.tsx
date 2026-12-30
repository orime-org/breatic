// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { TIMELINE_MAIN_TRACK_ID, type ProjectRegisteredAsset, type TimelineDocumentV1 } from '@breatic/shared';
import { timelineClipSource } from '@web/data/yjs/timeline-arrangement';
import { timelineInsertionIndex, type TimelineEditPlacement } from '@web/data/yjs/timeline-edit';
import { orderedTimelineClips } from '@web/data/yjs/timeline-order';
import { parseTimelineFrame } from '@web/data/yjs/timeline-time';
import { Film, Music, Upload } from 'lucide-react';

import { Button } from '@web/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@web/components/ui/dialog';
import { Input } from '@web/components/ui/input';
import { Label } from '@web/components/ui/label';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@web/components/ui/select';
import { Tabs, TabsList, TabsTrigger } from '@web/components/ui/tabs';
import { timelineApi, timelineMediaQueryKey } from '@web/data/api/timeline';
import { withTierRoom } from '@web/data/tier-limit/tier-room';
import { useTranslation } from '@web/i18n/use-translation';
import { useReturnFocus } from '@web/lib/overlay-focus';
import { withNames } from '@web/lib/slotted-text';
import { cn } from '@web/lib/utils';
import { timelineVideoName } from '@web/spaces/timeline/prepare-media-placement';
import { timelineClipName } from '@web/spaces/timeline/timeline-clip-name';
import type { TimelineMediaDraft } from '@web/spaces/timeline/timeline-media-draft';
import type { TimelineUploadKind } from '@web/spaces/timeline/timeline-uploads';
import { useTimelineTrackLabels } from '@web/spaces/timeline/timeline-track-labels';

/** The 64 by 40 place every row's picture or kind icon takes, so names start in one column. */
const TILE = 'h-10 w-16 shrink-0 rounded-content-xs object-cover';

/** A visible view of the document-owned material workflow. */
interface TimelineMaterialDialogProps {
  projectId: string;
  spaceId: string;
  draft: TimelineMediaDraft;
  canWrite: boolean;
  archived: boolean;
  document: TimelineDocumentV1;
  placement: TimelineEditPlacement;
  onClose: () => void;
}

const KINDS: readonly TimelineUploadKind[] = ['video', 'image', 'audio'];
const ACCEPT: Readonly<Record<TimelineUploadKind, string>> = { video: 'video/*', image: 'image/*', audio: 'audio/*' };

/** A registered media choice whose metadata is verified again on acceptance. */
interface ProjectVideoChoiceProps { asset: ProjectRegisteredAsset; selected: boolean; disabled: boolean; onSelect: (asset: ProjectRegisteredAsset) => void }

/**
 * Present one canonical Project video, picture or sound and its current selection (inner#1709): a picture
 * by its thumbnail and size, a sound by its icon and length.
 * @param props - The registered asset and material draft selection.
 * @param props.asset - The canonical registered asset metadata.
 * @param props.selected - Whether the current form selects this asset.
 * @param props.disabled - Whether a material confirmation is in progress.
 * @param props.onSelect - The draft's explicit selection action.
 * @returns The existing Button primitive with media information.
 * @throws {never} Never.
 */
function ProjectVideoChoice({ asset, selected, disabled, onSelect }: ProjectVideoChoiceProps): React.JSX.Element {
  const t = useTranslation();
  const choose = React.useCallback((): void => onSelect(asset), [onSelect, asset]);
  return <Button type='button' data-testid={`timeline-project-video-${asset.assetId}`} variant={null} size={null} disabled={disabled} onClick={choose} aria-pressed={selected}
    className={cn('flex w-full min-w-0 justify-start gap-3 rounded-chrome border border-border p-3 text-start hover-enabled:bg-accent', selected && 'border-active-border')}>
    {asset.kind === 'image' ? <img src={asset.fileUrl} alt='' className={TILE} />
      : asset.kind === 'video' && asset.coverUrl !== null ? <img src={asset.coverUrl} alt='' className={TILE} />
        : <span className={cn(TILE, 'flex items-center justify-center bg-muted text-muted-foreground')}>{asset.kind === 'audio' ? <Music className='size-4' /> : <Film className='size-4' />}</span>}
    <span className='flex min-w-0 flex-1 flex-col gap-1'>
      <span dir='auto' className='min-w-0 truncate leading-normal'>{timelineVideoName(asset) ?? t('timeline.video', { kind: asset.kind })}</span>
      {asset.kind === 'image'
        ? asset.width !== null && asset.height !== null && <span className='text-xs tabular-nums text-muted-foreground'><bdi>{t('timeline.material.size', { width: asset.width, height: asset.height })}</bdi></span>
        : <span className='text-xs text-muted-foreground'>{asset.durationSeconds === null ? t('timeline.material.durationPending') : t('timeline.material.duration', { seconds: asset.durationSeconds })}</span>}
    </span>
  </Button>;
}

/**
 * Display the document-owned material form and its explicit user actions.
 * @param props - The current Project and document-scoped material workflow.
 * @param props.projectId - The Project whose media are listed.
 * @param props.spaceId - The target Space tab's stable identity.
 * @param props.draft - The document-owned material state and actions.
 * @param props.canWrite - The current Project role's permission.
 * @param props.archived - The Project is archived, which is then the reason nothing can be added.
 * @param props.document - The current Timeline, for target tracks and the main-track insertion hint.
 * @param props.placement - The editing user's magnet and linkage switches.
 * @param props.onClose - The explicit cancel and overlay-release action.
 * @returns The Project picker, local file picker and placement confirmation.
 * @throws {never} Never.
 */
export function TimelineMaterialDialog({ projectId, spaceId, draft, canWrite, archived, document, placement, onClose }: TimelineMaterialDialogProps): React.JSX.Element {
  const t = useTranslation();
  const state = React.useSyncExternalStore(draft.subscribe, draft.getSnapshot);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const returnFocus = useReturnFocus(true);
  const { kind } = state;
  const listKey = React.useMemo(() => timelineMediaQueryKey(projectId, kind), [projectId, kind]);
  const queryFn = React.useCallback(({ pageParam, signal }: { pageParam: string | undefined; signal: AbortSignal }) => timelineApi.listVideos(projectId, pageParam, signal, kind), [projectId, kind]);
  const list = useInfiniteQuery({ queryKey: listKey, queryFn, initialPageParam: undefined as string | undefined, getNextPageParam: (page) => page.nextCursor ?? undefined, enabled: state.mode === 'project' });
  const { refetch, fetchNextPage } = list;
  const videos = React.useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data]);
  const changeOpen = React.useCallback((open: boolean): void => { if (!open) onClose(); }, [onClose]);
  const chooseProject = React.useCallback((): void => draft.setMode('project'), [draft]);
  const chooseLocal = React.useCallback((): void => draft.setMode('local'), [draft]);
  const chooseKind = React.useCallback((value: string): void => draft.setKind(value as TimelineUploadKind), [draft]);
  const chooseFile = React.useCallback((): void => {
    void withTierRoom({ limit: 'storage', projectId }, () => fileInput.current?.click());
  }, [projectId]);
  const changeFile = React.useCallback((event: React.ChangeEvent<HTMLInputElement>): void => draft.setFile(event.target.files?.[0] ?? null), [draft]);
  // A start frame is whole and never negative: the plain field keeps digits only, with no native spinner.
  const changeFrame = React.useCallback((event: React.ChangeEvent<HTMLInputElement>): void => draft.setStartFrame(event.target.value.replace(/[^0-9]/g, '')), [draft]);
  const retryList = React.useCallback((): void => { void refetch(); }, [refetch]);
  const moreVideos = React.useCallback((): void => { void fetchNextPage(); }, [fetchNextPage]);
  const confirm = React.useCallback((event: React.FormEvent): void => { event.preventDefault(); void draft.confirm(placement); }, [draft, placement]);
  const labels = useTimelineTrackLabels(document);
  const changeTrack = React.useCallback((value: string): void => draft.setTrack(value), [draft]);
  const startFrame = parseTimelineFrame(state.startFrame);
  const mainClips = React.useMemo(() => orderedTimelineClips(document.clips, TIMELINE_MAIN_TRACK_ID), [document.clips]);
  const showsHint = placement.magnet && state.trackId === TIMELINE_MAIN_TRACK_ID && Number.isSafeInteger(startFrame) && startFrame >= 0;
  const before = showsHint ? mainClips[timelineInsertionIndex(mainClips, startFrame) - 1] : undefined;
  const beforeName = before === undefined ? '' : timelineClipName(before, { assetName: timelineClipSource(document.sources, before)?.name ?? null, webTitle: null }, t);
  const trackKnown = state.trackId === 'new' || document.tracks[state.trackId] !== undefined;
  return <Dialog open onOpenChange={changeOpen}>
    <DialogContent onCloseAutoFocus={returnFocus} className='flex h-[min(36rem,85vh)] flex-col gap-0 p-0'>
      <DialogHeader className='shrink-0 border-b border-border p-4'><DialogTitle>{t('timeline.addMedia')}</DialogTitle><DialogDescription>{t('timeline.material.description')}</DialogDescription></DialogHeader>
      <form noValidate onSubmit={confirm} className='flex min-h-0 flex-1 flex-col'>
        <div className='flex shrink-0 items-center gap-2 px-4 pt-4'>
          <Button data-testid='timeline-material-project' type='button' variant='outline' onClick={chooseProject} disabled={state.busy} aria-pressed={state.mode === 'project'} className={state.mode === 'project' ? 'border-active-border' : undefined}>{t('timeline.material.project')}</Button>
          <Button data-testid='timeline-material-local' type='button' variant='outline' onClick={chooseLocal} disabled={state.busy} aria-pressed={state.mode === 'local'} className={state.mode === 'local' ? 'border-active-border' : undefined}>{t('timeline.material.local')}</Button>
          <Tabs value={kind} onValueChange={chooseKind} className='ms-auto'>
            <TabsList>
              {KINDS.map((item) => <TabsTrigger key={item} data-testid={`timeline-material-kind-${item}`} value={item} disabled={state.busy} className='px-3'>{t('timeline.video', { kind: item })}</TabsTrigger>)}
            </TabsList>
          </Tabs>
        </div>
        <ScrollArea className='min-h-0 flex-1' viewportClassName='p-4'>
          {state.mode === 'project' ? <div className='flex flex-col gap-2'>
            {list.isPending && <p className='py-6 text-sm text-muted-foreground'>{t('timeline.material.loading', { kind })}</p>}
            {list.isError && <div data-testid='timeline-material-error' className='flex flex-col items-start gap-3 py-4 text-sm'><p>{t('timeline.material.listError', { kind })}</p><Button type='button' data-testid='timeline-material-retry' variant='outline' onClick={retryList} loading={list.isFetching}>{t('timeline.retry')}</Button></div>}
            {!list.isPending && !list.isError && videos.length === 0 && <p className='py-6 text-sm text-muted-foreground'>{t('timeline.material.empty', { kind })}</p>}
            {videos.map((asset) => <ProjectVideoChoice key={asset.assetId} asset={asset} selected={state.selected?.assetId === asset.assetId} disabled={state.busy} onSelect={draft.select} />)}
            {list.hasNextPage && <Button type='button' variant='outline' onClick={moreVideos} loading={list.isFetching}>{t('timeline.material.more')}</Button>}
          </div> : <div className='flex flex-col items-start gap-3 py-4'>
            {/* One input per kind: a kind change clears the chosen file, so choosing that file again is read. */}
            <Input key={kind} ref={fileInput} data-testid='timeline-file-input' type='file' accept={ACCEPT[kind]} onChange={changeFile} disabled={state.busy} className='hidden' />
            <Button type='button' variant='outline' onClick={chooseFile} disabled={state.busy} icon={<Upload className='me-2 size-4' />}>{t('timeline.material.chooseFile', { kind })}</Button>
            <p className='max-w-full break-words text-sm text-muted-foreground'>{state.file ? <bdi>{state.file.name}</bdi> : t('timeline.material.fileEmpty', { kind })}</p>
          </div>}
        </ScrollArea>
        <div className='flex shrink-0 flex-col gap-3 border-t border-border p-4'>
          {/* One label column as wide as the longer label, so both fields start at the same x in every language. */}
          <div data-material-fields='' className='grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-3'>
            <Label htmlFor={`timeline-track-${spaceId}`}>{t('timeline.edit.track')}</Label>
            <Select value={trackKnown ? state.trackId : ''} onValueChange={changeTrack} disabled={state.busy}>
              <SelectTrigger id={`timeline-track-${spaceId}`} data-testid='timeline-material-track' className='min-w-0'><SelectValue placeholder={t('timeline.edit.trackRemoved')} /></SelectTrigger>
              <SelectContent>{labels.visual.map((track) => <SelectItem key={track.id} value={track.id}>{track.label}</SelectItem>)}<SelectItem value='new'>{t('timeline.edit.newTrack')}</SelectItem></SelectContent>
            </Select>
            <Label htmlFor={`timeline-start-${spaceId}`}>{t('timeline.startFrame')}</Label><Input id={`timeline-start-${spaceId}`} data-testid='timeline-start-frame' type='text' inputMode='numeric' autoComplete='off' value={state.startFrame} onChange={changeFrame} disabled={state.busy} />
          </div>
          {showsHint && <p data-testid='timeline-material-insert-hint' className='text-xs text-muted-foreground'>{before === undefined ? t('timeline.material.insertFirst') : withNames(t, 'timeline.material.insertAfter', { name: beforeName })}</p>}
          {canWrite && state.errorKey !== null && <p data-testid='timeline-material-error' className='text-sm text-status-error-foreground'>{t(`timeline.errors.${state.errorKey}`, { kind })}</p>}
          {!canWrite && <p className='text-sm text-muted-foreground'>{t(archived ? 'project.archived.banner' : 'timeline.errors.readonly')}</p>}
        </div>
        <DialogFooter className='shrink-0 border-t border-border p-4'><Button type='button' variant='outline' onClick={onClose}>{t('timeline.cancel')}</Button><Button type='submit' data-testid='timeline-confirm-material' loading={state.busy} disabled={!canWrite}>{t('timeline.material.confirm')}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
