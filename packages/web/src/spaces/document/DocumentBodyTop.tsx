// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What stands at the top of the body column (inner#2142 design 6, 8): the
 * rail in the right-hand gutter and the extract panel above the text, with
 * the style settings dialog they open and, in a Project, opening a file into
 * the body (inner#2351). Under the snapshot panel or a
 * full-screen table they are hidden, and the extract session carries on
 * behind them (design 13.2 E14). Setting cards another document sent here
 * are written once this document is on screen and may write.
 */

import * as React from 'react';

import type { WriteAccess } from '@web/data/yjs/collab-socket';
import { cn } from '@web/lib/utils';
import { useProjectSpaceList } from '@web/data/yjs/project-meta';
import { spaceRefusalMessage } from '@web/data/yjs/space-write';
import { useDocumentSettingLandings } from '@web/stores/document-setting-landings';
import type { DocumentEditorHandle } from '@web/spaces/document/document-editor-cache';
import { useDocumentProjectId } from '@web/spaces/document/document-project-context';
import { landSettingCards } from '@web/spaces/document/document-setting-landing';
import { OPEN_ACCEPT } from '@web/spaces/document/document-open-read';
import { DocumentExtractPanel } from '@web/spaces/document/DocumentExtractPanel';
import { DocumentOpenDialog } from '@web/spaces/document/DocumentOpenDialog';
import { DocumentRail } from '@web/spaces/document/DocumentRail';
import { DocumentStyleDialog } from '@web/spaces/document/DocumentStyleDialog';
import { useDocumentExtract } from '@web/spaces/document/use-document-extract';
import { useDocumentOpen } from '@web/spaces/document/use-document-open';
import { useDocumentStyles } from '@web/spaces/document/use-document-styles';

/** How long a card an insert wrote stays marked, as a landed proposal does. */
const LANDED_MS = 2400;

interface DocumentBodyTopProps {
  /** The document; without its undo manager (a test's bare editor) the rail offers no extracting. */
  readonly handle: Pick<DocumentEditorHandle, 'editor' | 'onEvict'> & Partial<Pick<DocumentEditorHandle, 'undoManager'>>;
  readonly readOnly: boolean;
  readonly spaceId: string | null;
  readonly writeAccess: WriteAccess;
  /** Hidden under a full-screen table or the snapshot panel; the extract session carries on. */
  readonly hidden: boolean;
  readonly commentsOpen: boolean;
  readonly onOpenComments: () => void;
  readonly unresolvedComments: number;
  readonly onOpenSnapshots: (() => void) | null;
  /** Scrolls to a block the body just wrote and outlines it for a moment. */
  readonly onShowBlock: (blockId: string) => void;
  readonly viewport: HTMLElement | null;
}

/**
 * The top of the body column.
 * @param props - The document and the entries the rail opens.
 * @returns The rail and, in a Project, the extract panel and the style dialog.
 */
export function DocumentBodyTop(props: DocumentBodyTopProps): React.JSX.Element | null {
  const projectId = useDocumentProjectId();
  const { editor, undoManager, onEvict } = props.handle;
  const handle = React.useMemo(() => (undoManager === undefined ? null : { editor, undoManager, onEvict }), [editor, undoManager, onEvict]);
  if (projectId === null || props.spaceId === null || handle === null) {
    if (props.hidden) return null;
    return (
      <DocumentRail
        onOpenDocument={null}
        openingDocument={false}
        commentsOpen={props.commentsOpen}
        onOpenComments={props.onOpenComments}
        unresolvedComments={props.unresolvedComments}
        onOpenSnapshots={props.onOpenSnapshots}
        onExtract={null}
        extracting={null}
        onOpenStyles={null}
      />
    );
  }
  return <BodyTopInProject {...props} handle={handle} projectId={projectId} spaceId={props.spaceId} />;
}

/**
 * The top of the body column in a Project.
 * @param props - The document, its Project and Space, and the entries the rail opens.
 * @returns The rail, the panel and the dialog.
 */
function BodyTopInProject(props: Omit<DocumentBodyTopProps, 'handle'> & { handle: Pick<DocumentEditorHandle, 'editor' | 'undoManager' | 'onEvict'>; projectId: string; spaceId: string }): React.JSX.Element {
  const { handle, readOnly, projectId, spaceId, writeAccess, hidden, viewport } = props;
  const styles = useDocumentStyles(projectId);
  const spaces = useProjectSpaceList(projectId);
  const documentName = spaces.find((space) => space.id === spaceId)?.name ?? '';
  const otherDocuments = React.useMemo(() => spaces.filter((space) => space.type === 'document' && space.id !== spaceId), [spaces, spaceId]);
  const [stylesOpen, setStylesOpen] = React.useState(false);

  const onLanded = React.useCallback(
    (blockId: string): void => {
      const block = handle.editor.domElement?.querySelector<HTMLElement>(`[data-id="${CSS.escape(blockId)}"]`);
      if (block === null || block === undefined) return;
      if (viewport !== null) {
        const top = block.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop;
        viewport.scrollTo({ top: Math.max(0, top - viewport.clientHeight / 3), behavior: 'smooth' });
      }
      block.dataset['cardLanded'] = '';
      window.setTimeout(() => delete block.dataset['cardLanded'], LANDED_MS);
    },
    [handle, viewport],
  );

  const extract = useDocumentExtract({
    handle,
    projectId,
    spaceId,
    documentName,
    writeAccess,
    styles,
    hasOtherDocument: otherDocuments.length > 0,
    onLanded,
  });

  const opened = useDocumentOpen({ handle, writeAccess, onLanded: props.onShowBlock });

  // Cards another document sent here (design 6.5 step 3): written once the
  // connection has said whether it may write.
  const pending = useDocumentSettingLandings((s) => s.pending);
  const waiting = React.useMemo(() => Object.values(pending).filter((landing) => landing.spaceId === spaceId), [pending, spaceId]);
  React.useEffect(() => {
    if (writeAccess === 'unknown' || waiting.length === 0) return;
    const { report } = useDocumentSettingLandings.getState();
    for (const landing of waiting) {
      const landed = landSettingCards(
        handle,
        { available: true, writeAccess },
        landing.kind,
        landing.items,
        landing.style,
        { spaceId: landing.sourceSpaceId },
        { heading: landing.heading, note: landing.note },
      );
      if (landed.outcome === 'written') {
        report(landing.id, { outcome: 'written', count: landed.added, document: documentName });
        if (landed.firstId !== null) onLanded(landed.firstId);
      } else if (landed.outcome === 'refused') {
        report(landing.id, { outcome: 'refused', message: spaceRefusalMessage('add', landed.refusal.reason) });
      } else if (landed.outcome === 'readOnly') {
        report(landing.id, { outcome: 'readOnly' });
      } else {
        report(landing.id, { outcome: 'failed' });
      }
    }
  }, [waiting, writeAccess, handle, documentName, onLanded]);

  return (
    <>
      {hidden ? null : (
        <DocumentRail
          onOpenDocument={readOnly ? null : opened.pick}
          openingDocument={opened.opening}
          commentsOpen={props.commentsOpen}
          onOpenComments={props.onOpenComments}
          unresolvedComments={props.unresolvedComments}
          onOpenSnapshots={props.onOpenSnapshots}
          onExtract={readOnly ? null : extract.open}
          extracting={extract.session?.kind ?? null}
          onOpenStyles={() => setStylesOpen(true)}
        />
      )}
      {/* Sticky at the top of the body column with no height of its own, as
          wide as the text and starting where it starts: the panel lies over
          the text rather than pushing it down (design 6.1). */}
      <div className={cn('sticky top-3 z-20 mx-auto h-0 w-full max-w-3xl', hidden && 'hidden')}>
        <DocumentExtractPanel
          extract={extract}
          styles={styles}
          documentName={documentName}
          otherDocuments={otherDocuments}
          editor={handle.editor}
          onEditStyles={() => setStylesOpen(true)}
          hidden={hidden}
        />
      </div>
      <DocumentStyleDialog open={stylesOpen} onOpenChange={setStylesOpen} styles={styles} readOnly={readOnly} />
      {readOnly ? null : (
        <input
          ref={opened.inputRef}
          type='file'
          accept={OPEN_ACCEPT}
          className='hidden'
          aria-hidden='true'
          tabIndex={-1}
          data-testid='doc-open-file-input'
          onChange={opened.onPicked}
        />
      )}
      <DocumentOpenDialog fileName={opened.waitingName} onCancel={opened.cancel} onInsert={opened.insert} onReplace={opened.replace} />
    </>
  );
}
