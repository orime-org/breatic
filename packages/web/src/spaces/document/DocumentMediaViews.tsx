// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Every media block of one editor, rendered into the container its node view
 * made (inner#1127, `document-media-views.ts`).
 */

import * as React from 'react';
import { createPortal } from 'react-dom';

import { useEditRightLost } from '@web/lib/edit-right';
import { captionDraftsFor } from '@web/spaces/document/document-caption-drafts';
import { useTranslation } from '@web/i18n/use-translation';
import { DocumentMediaBlock, type MediaCommentActions } from '@web/spaces/document/DocumentMediaBlock';
import { commentsOn } from '@web/spaces/document/document-comment-extension';
import { openMediaCommentDraft } from '@web/spaces/document/document-comment-entries';
import { selectThreads } from '@web/spaces/document/document-comment-selection';
import { useDocumentProjectId } from '@web/spaces/document/document-project-context';
import { mediaItem } from '@web/spaces/document/document-to-agent';
import type { ToolEditor } from '@web/spaces/document/document-tool-button';
import { useMediaComments } from '@web/spaces/document/use-media-comments';
import { useTableFullscreen } from '@web/spaces/document/use-table-fullscreen';
import { attachToChat } from '@web/stores/attach-to-chat';
import { mediaBarShown, setHoveredMedia, useDocumentBars } from '@web/spaces/document/document-bars';
import { pendingUploadId } from '@web/spaces/document/document-media-types';
import { DocumentPendingMediaBlock } from '@web/spaces/document/document-pending-uploads';
import {
  mediaViewKey,
  mediaViewsOf,
  onMediaViewsChange,
} from '@web/spaces/document/document-media-views';

interface DocumentMediaViewsProps {
  /** The editor whose media blocks these are. */
  editor: object & { readonly focus: () => void };
  /** Current project edit permission. */
  readOnly?: boolean;
  /** Whether the user may comment; a Commenter may on a read-only body (inner#2291). Defaults to `!readOnly`. */
  mayComment?: boolean;
  /** The document's vertical viewport, owned by its ScrollArea. */
  viewport?: HTMLElement | null;
}

/**
 * The portals, one per media block.
 * @param props - See {@link DocumentMediaViewsProps}.
 * @param props.editor - The editor.
 * @param props.readOnly - Current project edit permission.
 * @param props.mayComment - Whether the user may comment.
 * @param props.viewport - The document's own scroll boundary.
 * @returns The portals.
 */
export function DocumentMediaViews({ editor, readOnly = false, mayComment = !readOnly, viewport = null }: DocumentMediaViewsProps): React.JSX.Element {
  const subscribe = React.useCallback(
    (listener: () => void) => onMediaViewsChange(editor, listener),
    [editor],
  );
  const views = React.useSyncExternalStore(subscribe, () => mediaViewsOf(editor));
  const bars = useDocumentBars(editor);
  const t = useTranslation();
  const drafts = captionDraftsFor(editor);
  const subscribeDrafts = React.useCallback((listener: () => void): (() => void) => drafts.subscribe(listener), [drafts]);
  const saved = React.useSyncExternalStore(subscribeDrafts, () => drafts.all());
  // A loss marks open drafts read-only before the sync below reads the right, so a loss this hidden Space slept
  // through still drops them once it shows with the right back (inner#2291 design 7.2).
  const right = useEditRightLost(() => {
    let held = false;
    for (const draft of drafts.all()) {
      if (draft.phase === 'closed') continue;
      held ||= draft.dirty;
      drafts.event(draft.blockId, { type: 'sync', caption: draft.shared, readOnly: true, exists: draft.exists });
    }
    return held;
  });
  const shut = readOnly || right === false;
  React.useLayoutEffect(() => {
    const present = new Set(views.map(([, entry]) => entry.blockId));
    for (const [, entry] of views) drafts.event(entry.blockId, { type: 'sync', caption: entry.props.caption, readOnly: shut, exists: true });
    for (const draft of drafts.all()) {
      if (draft.exists && !present.has(draft.blockId)) drafts.event(draft.blockId, { type: 'sync', caption: draft.shared, readOnly: shut, exists: false });
    }
  }, [views, drafts, shut]);
  // The document editor, which every caller hands in; typed loosely above
  // for the media views it shares with the editor's own extensions.
  const documentEditor = editor as unknown as ToolEditor;
  const projectId = useDocumentProjectId();
  const fullscreen = useTableFullscreen(documentEditor).table !== null;
  const mediaComments = useMediaComments(documentEditor);
  const openComments = React.useRef(mediaComments.open);
  openComments.current = mediaComments.open;
  const hasComments = commentsOn(documentEditor) !== undefined;
  const commentActions = React.useMemo(
    (): MediaCommentActions => ({
      comment: hasComments && mayComment
        ? (blockId) => {
          openMediaCommentDraft(documentEditor, blockId);
        }
        : null,
      read: (blockId) => {
        selectThreads(documentEditor, openComments.current.get(blockId) ?? []);
      },
      addToAgent: projectId === null
        ? null
        : (blockId) => {
          void attachToChat(projectId, [mediaItem(documentEditor, blockId)]);
        },
    }),
    [documentEditor, hasComments, mayComment, projectId],
  );
  const onHover = React.useCallback(
    (host: HTMLElement, on: boolean): void => {
      setHoveredMedia(editor, host, on);
    },
    [editor],
  );
  return (
    <>
      {views.map(([host, entry]) =>
        createPortal(
          pendingUploadId(entry.props) !== null ? (
            <DocumentPendingMediaBlock props={entry.props} actions={entry.actions} />
          ) : (
            <DocumentMediaBlock
              editor={editor}
              blockId={entry.blockId}
              readOnly={readOnly}
              viewport={viewport}
              type={entry.type}
              props={entry.props}
              selected={entry.selected}
              hovered={bars.hoveredMedia === host}
              toolbarShown={mediaBarShown(bars, host, entry.selected)}
              host={host}
              onHover={onHover}
              actions={entry.actions}
              commentActions={commentActions}
              commentCount={mediaComments.open.get(entry.blockId)?.length ?? 0}
              commentReading={mediaComments.reading.has(entry.blockId)}
              tableFullscreen={fullscreen}
            />
          ),
          host,
          mediaViewKey(host),
        ),
      )}
      {saved.filter((draft) => draft.phase === 'retained').map((draft) => (
        <div key={draft.blockId} data-testid='doc-media-caption-retained' className='m-2 rounded-content-sm border border-border p-2 text-sm'>
          <p className='text-muted-foreground'>{t('spaces.document.media.captionRetained')}</p>
          <input dir='auto' autoComplete='off' readOnly value={draft.value} className='w-full bg-transparent text-foreground'
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.preventDefault(); event.stopPropagation(); editor.focus();
              drafts.event(draft.blockId, { type: 'cancel', session: draft.session, caption: draft.shared });
            }}
          />
        </div>
      ))}
    </>
  );
}
