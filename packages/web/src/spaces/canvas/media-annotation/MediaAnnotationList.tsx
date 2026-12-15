// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The right side of a media annotation dialog (inner#2222 design §4): Open and All, the threads on
 * the picture shown now in time order, the selected thread's card, and the box the next annotation
 * is written in with where it points.
 */

import type { ThreadData } from '@blocknote/core/comments';
import type { ThreadStore } from '@blocknote/core/comments';
import * as React from 'react';
import type { AnnotationTarget, MediaAnnotationAnchor, ProjectRole } from '@breatic/shared';

import { FilterButton } from '@web/components/FilterButton';
import { Button } from '@web/components/ui/button';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { useUserProfiles } from '@web/data/use-user-profiles';
import { useTranslation } from '@web/i18n/use-translation';
import { threadSummary } from '@web/lib/comment-body-text';
import { revealWithin } from '@web/lib/reveal-within';
import { cn } from '@web/lib/utils';
import type { DraftAnchor } from '@web/spaces/canvas/media-annotation/media-annotation-draft';
import { formatAnnotationTime, openOnly, type ListedMediaAnnotation } from '@web/spaces/canvas/media-annotation/media-annotation-list';
import { DocumentCommentWriteBox } from '@web/spaces/document/DocumentCommentWriteBox';
import { ThreadStoreCard } from '@web/spaces/document/ThreadStoreCard';
import { textBoxAt } from '@web/lib/is-editable-target';
import { AnnotationSendEntries } from '@web/features/annotation-send/AnnotationSendEntries';
import { useQueuedAnnotations, type QueuedAnnotation } from '@web/stores/annotation-send-queue';
import { useCurrentUserStore } from '@web/stores/current-user';

/**
 * Where an anchor points in time, as the list and the card say it.
 * @param time - The anchor's time.
 * @returns The point or range, or null for the whole media.
 * @throws {never} Never.
 */
export function timeLabel(time: MediaAnnotationAnchor['time']): string | null {
  if (time === null) return null;
  return time.start === time.end ? formatAnnotationTime(time.start) : `${formatAnnotationTime(time.start)} – ${formatAnnotationTime(time.end)}`;
}

/**
 * What leads a sent note's row: where it points, as a written one's row says it.
 * @param entry - The sent note.
 * @returns Its time, or nothing.
 * @throws {never} Never.
 */
function sendLead(entry: QueuedAnnotation): React.ReactNode {
  return entry.label === undefined || entry.label === '' ? null : <span className='tabular-nums text-muted-foreground'>{entry.label}</span>;
}

/** One listed thread. */
interface ItemProps {
  item: ListedMediaAnnotation<ThreadData>;
  /** Its number, as its pin shows it. */
  label: string;
  author: string | null;
  active: boolean;
  /** Whether the medium has time, so a note without one reads as whole. */
  timed: boolean;
  onOpen: (threadId: string) => void;
}

/**
 * One thread: its number, where it points, its first comment, who wrote it and how many replies. The open thread's
 * card right under it shows its words, author and replies, so its row keeps only where it points.
 * @param props - The thread.
 * @returns The item.
 */
const Item = React.memo(function Item({ item, label, author, active, timed, onOpen }: ItemProps): React.JSX.Element {
  const t = useTranslation();
  const comments = item.thread.comments.filter((comment) => comment.deletedAt === undefined);
  const when = timeLabel(item.anchor.time) ?? (timed ? t('canvas.mediaAnnotation.whole') : null);
  const details = [
    active ? null : author,
    !active && comments.length > 1 ? t('canvas.mediaAnnotation.replies', { count: comments.length - 1 }) : null,
    item.anchor.pin !== null ? t('canvas.mediaAnnotation.hasPin') : null,
    item.anchor.marks.length > 0 ? t('canvas.mediaAnnotation.hasDrawing') : null,
  ].filter((part): part is string => part !== null).join(' · ');
  // Recessive text one step stronger on the hovered or chosen fill, where muted-foreground falls under 4.5:1.
  const secondary = active ? 'text-row-foreground-muted' : 'text-muted-foreground group-hover/row:text-row-foreground-muted';
  return (
    <Button
      type='button'
      variant={null}
      size={null}
      data-testid={`media-annotation-item-${item.id}`}
      aria-current={active ? 'true' : undefined}
      onClick={() => onOpen(item.id)}
      className={cn('group/row flex w-full gap-2 whitespace-normal px-3 py-2 text-left hover-enabled:bg-accent', active && 'bg-accent-strong hover-enabled:bg-accent-strong')}
    >
      <span className={cn('mt-0.5 w-4 shrink-0 text-2xs tabular-nums', secondary)}>{label}</span>
      <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
        {when !== null ? <span className={cn('text-2xs tabular-nums', secondary)}>{when}</span> : null}
        {active ? null : (
          <span className={cn('line-clamp-2 text-xs', item.thread.resolved && cn('line-through', secondary))}>
            {threadSummary(item.thread)}
          </span>
        )}
        {details !== '' ? <span className={cn('truncate text-2xs', secondary)}>{details}</span> : null}
      </span>
    </Button>
  );
});

interface MediaAnnotationListProps {
  /** The threads on the picture shown now, in order, resolved ones included. */
  listed: readonly ListedMediaAnnotation<ThreadData>[];
  /** Those the filter shows. */
  shown: readonly ListedMediaAnnotation<ThreadData>[];
  /** Each listed thread's number. */
  labels: ReadonlyMap<string, string>;
  hideResolved: boolean;
  onHideResolved: (hide: boolean) => void;
  selectedId: string | null;
  onSelect: (threadId: string) => void;
  store: ThreadStore | null;
  myRole: ProjectRole;
  viewerId: string | undefined;
  /** Whether this person may write annotations here now. */
  canWrite: boolean;
  /** Whether the medium has time. */
  timed: boolean;
  /** The annotation being written: where it points and its words; null while nothing is. */
  draft: { anchor: DraftAnchor; text: string } | null;
  /** The playhead, which a whole-media note goes back to when its time is put back. */
  playhead: number;
  onStart: () => void;
  onType: (text: string) => void;
  onSend: () => void;
  onCancel: () => void;
  /** Takes the time off, or puts the playhead's back. */
  onToggleTime: () => void;
  /** Where a notice about a thread opens it (inner#2342). */
  noticeTarget: (threadId: string) => AnnotationTarget;
  /** Where this picture's sent notes wait for collab (inner#2291 design 7.1). */
  sendGroup: string;
  /** Assigns a thread to the picked Agent (inner#2413). */
  onAssign?: (thread: ThreadData, quote: string, conversationId: string, nameOf: (userId: string) => string) => void;
}

/**
 * The list side of the dialog.
 * @param props - The threads, the selection and the box.
 * @returns The side.
 */
export const MediaAnnotationList = React.memo(function MediaAnnotationList(props: MediaAnnotationListProps): React.JSX.Element {
  // A sent note reads like the written row it becomes: its author on the line under the words (inner#2291 design 7.1).
  const myName = useCurrentUserStore((s) => s.user?.name);
  const { listed, shown, labels, hideResolved, onHideResolved, selectedId, onSelect, store, myRole, viewerId, canWrite, timed, draft } = props;
  const t = useTranslation();
  const openCount = React.useMemo(() => openOnly(listed).length, [listed]);
  const authorIds = React.useMemo(() => listed.map((item) => item.thread.comments[0]?.userId ?? '').filter(Boolean), [listed]);
  const profiles = useUserProfiles(authorIds);
  const selected = listed.find((item) => item.id === selectedId);
  const selectedQuote = selected === undefined ? '' : timeLabel(selected.anchor.time) ?? (timed ? t('canvas.mediaAnnotation.whole') : '');
  const { onAssign } = props;
  const selectedThread = selected?.thread;
  const assignSelected = React.useMemo(
    () => (onAssign === undefined || selectedThread === undefined ? undefined : (conversationId: string, nameOf: (userId: string) => string): void => {
      onAssign(selectedThread, selectedQuote, conversationId, nameOf);
    }),
    [onAssign, selectedThread, selectedQuote],
  );
  // Unsent replies by thread, kept while the dialog is open so a card that closes gets its words back.
  const [replies, setReplies] = React.useState<ReadonlyMap<string, string>>(() => new Map());
  const onDraftReply = React.useCallback((threadId: string, body: string): void => setReplies((held) => {
    const next = new Map(held);
    if (body === '') next.delete(threadId);
    else next.set(threadId, body);
    return next;
  }), []);
  const draftTime = draft === null ? null : timeLabel(draft.anchor.time);
  // A note on its way is in the list too, so the list is not empty while one waits (inner#2291 design 7.1).
  const queued = useQueuedAnnotations(props.sendGroup);
  // A note selected anywhere (its pin, its mark, a send) is brought into the list with its card (inner#2222 DD §7.2).
  const viewport = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const scroller = viewport.current;
    if (selectedId === null || scroller === null) return;
    const entry = [...scroller.querySelectorAll<HTMLElement>('[data-media-annotation-id]')].find((element) => element.dataset.mediaAnnotationId === selectedId);
    if (entry !== undefined) revealWithin(scroller, entry);
  }, [selectedId]);
  return (
    <aside data-testid='media-annotation-list' className='flex min-h-0 w-80 shrink-0 flex-col border-l border-border bg-card'>
      <div className='flex h-9 shrink-0 items-center gap-0.5 border-b border-border px-2'>
        <FilterButton testId='media-annotation-filter-open' on={hideResolved} label={t('canvas.mediaAnnotation.filterOpen')} count={openCount} onPress={() => onHideResolved(true)} />
        <FilterButton testId='media-annotation-filter-all' on={!hideResolved} label={t('canvas.mediaAnnotation.filterAll')} count={listed.length} onPress={() => onHideResolved(false)} />
      </div>
      <ScrollArea className='min-h-0 flex-1' viewportRef={viewport}>
        {shown.length === 0 && queued.length === 0 ? (
          <p className='p-6 text-center text-xs text-muted-foreground'>
            {t(hideResolved && listed.length > 0 ? 'canvas.mediaAnnotation.noneOpen' : 'canvas.mediaAnnotation.none')}
          </p>
        ) : (
          shown.map((item) => (
            <div key={item.id} data-media-annotation-id={item.id}>
              <Item
                item={item}
                label={labels.get(item.id) ?? ''}
                author={profiles.get(item.thread.comments[0]?.userId ?? '')?.name ?? null}
                active={item.id === selectedId}
                timed={timed}
                onOpen={onSelect}
              />
              {selected !== undefined && item.id === selected.id && store !== null ? (
                <div data-testid='media-annotation-card' className='px-2 pb-2'>
                  <ThreadStoreCard
                    thread={selected.thread}
                    quote={selectedQuote}
                    store={store}
                    myRole={myRole}
                    viewerId={viewerId}
                    canWrite={canWrite}
                    draft={replies.get(selected.id) ?? ''}
                    onDraft={onDraftReply}
                    failedMessage={t('canvas.mediaAnnotation.failed')}
                    editable
                    noticeTarget={props.noticeTarget}
                    onAssign={assignSelected}
                  />
                </div>
              ) : null}
            </div>
          ))
        )}
        {/* Sent and not yet written: after the written ones, unnumbered (inner#2291 design 7.1). */}
        <AnnotationSendEntries group={props.sendGroup} lead={sendLead} byline={myName} className='px-3 py-2 pl-9' textClassName='line-clamp-2 text-xs' />
      </ScrollArea>
      {canWrite ? (
        // Pressing into the text starts a note; focus alone does not (a window coming back, a press on Cancel or the time).
        <div data-testid='media-annotation-write' className='shrink-0 border-t border-border p-2'
          onPointerDown={(event) => { if (textBoxAt(event.target) !== null) props.onStart(); }}>
          {draft !== null && (timed || draft.anchor.pin !== null || draft.anchor.marks.length > 0) ? (
            <div className='mb-1.5 flex flex-wrap gap-1 text-2xs'>
              {timed ? (
                <Button
                  type='button'
                  variant={null}
                  size={null}
                  data-testid='media-annotation-time-chip'
                  aria-pressed={draftTime !== null}
                  onClick={props.onToggleTime}
                  className={cn('rounded-chrome-sm bg-muted px-1.5 tabular-nums', draftTime === null && 'text-muted-foreground line-through')}
                >
                  {draftTime ?? formatAnnotationTime(props.playhead)}
                </Button>
              ) : null}
              {draft.anchor.pin !== null ? <span className='rounded-chrome-sm bg-muted px-1.5'>{t('canvas.mediaAnnotation.hasPin')}</span> : null}
              {draft.anchor.marks.length > 0 ? <span className='rounded-chrome-sm bg-muted px-1.5'>{t('canvas.mediaAnnotation.hasDrawing')}</span> : null}
            </div>
          ) : null}
          <DocumentCommentWriteBox
            name='media-annotation'
            value={draft?.text ?? ''}
            placeholder={t('canvas.mediaAnnotation.placeholder')}
            onChange={props.onType}
            onSave={props.onSend}
            onCancel={props.onCancel}
          />
        </div>
      ) : null}
    </aside>
  );
});
