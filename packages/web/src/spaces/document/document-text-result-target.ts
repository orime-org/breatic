// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { DocumentScope } from '@web/data/api/documents';
import type { TextResultDocumentAdapter } from '@web/features/text-results/text-results-context';
import type { ViewedEditor } from '@web/spaces/document/document-editor-view';
import { viewOf } from '@web/spaces/document/document-editor-view';
import { aiCapture } from '@web/spaces/document/document-ai-launch';
import { aiRangeIn, blockAround, DOCUMENT_AI_RANGE } from '@web/spaces/document/document-ai-range';
import { aiAnswer, insertAiAnswer, replaceAiAnswer } from '@web/spaces/document/document-ai-text';
import { mediaUrlsOf, ourMediaPrefixReady, withMediaUrls } from '@web/spaces/document/document-external-media';
import { withShotListWidths } from '@web/spaces/document/document-ai-shot-list';
import { canvasApi } from '@web/data/api/canvas';
import { toast } from '@web/lib/toast';
import { t, type TextToolRunDetail } from '@breatic/shared';

/**
 * Adapt the current writable Document to an explicitly chosen recovery target.
 * @param editor - The current live editor.
 * @param scope - Its current Project and Document identities.
 * @param allowed - Current write admission, read again immediately before a write.
 * @param beforeBind - Release any transient AI session before taking the recovery range.
 * @returns The Document-owned target adapter.
 */
export function createTextResultDocumentAdapter(editor: ViewedEditor, scope: DocumentScope, allowed: () => boolean, beforeBind?: (run: TextToolRunDetail) => void): TextResultDocumentAdapter {
  let target: { kind: 'cursor' | 'range'; insertBlockId: string } | null = null;
  /**
   * Read a mounted editor only; a stale adapter cannot revive its old view.
   * @returns Its live view or null.
   */
  const view = (): ReturnType<typeof viewOf> => { try { return viewOf(editor); } catch { return null; } };
  /**
   * Current permission and editability are checked again at the actual write.
   * @returns Whether this exact Document can currently be changed.
   */
  const canWrite = (): boolean => allowed() && view() !== null && editor.isEditable;
  /** Release current coordinates while preserving the independent saved result. */
  const clear = (): void => {
    const held = target;
    target = null;
    const current = view();
    if (held?.kind === 'range' && current !== null && aiRangeIn(current.state) !== null) current.dispatch(current.state.tr.setMeta(DOCUMENT_AI_RANGE, null));
  };
  return {
    spaceId: scope.spaceId,
    canWrite,
    clear,
    /**
     * Read the target that remains after the editor's range handling.
     * @returns Its current kind or null when unbound.
     */
    targetKind(): 'cursor' | 'range' | null { return target?.kind ?? null; },
    /**
     * Bind only the selection or cursor the person explicitly chose now.
     * @param run - The saved run the person explicitly chose.
     * @returns The bound target kind, or null when there is no writable target.
     */
    bind(run): 'cursor' | 'range' | null {
      beforeBind?.(run);
      clear();
      const current = view();
      if (!canWrite() || current === null) return null;
      const captured = aiCapture(current.state);
      if (captured !== null) {
        current.dispatch(current.state.tr.setMeta(DOCUMENT_AI_RANGE, captured));
        target = { kind: 'range', insertBlockId: captured.insertId };
      } else {
        if (!current.state.selection.empty) return null;
        const at = blockAround(current.state.selection.$from, current.state.selection.$from);
        const id = at === null ? null : current.state.doc.nodeAt(at)?.attrs['id'];
        if (typeof id !== 'string') return null;
        target = { kind: 'cursor', insertBlockId: id };
      }
      return target.kind;
    },
    /**
     * Apply the known terminal output through the existing one-undo write primitives.
     * @param run - The saved run the person explicitly chose.
     * @param how - Insert below the target or replace the current tracked range.
     * @returns Whether the existing write primitive accepted the application.
     */
    async apply(run, how): Promise<boolean> {
      const held = target;
      if (held === null || !canWrite() || (how === 'replace' && held.kind !== 'range') || run.status === 'running' || run.status === 'failed' || run.result.trim() === '') return false;
      try {
        const prefix = await ourMediaPrefixReady();
        if (target !== held || !canWrite()) return false;
        const parsed = aiAnswer(editor, editor.prosemirrorState, run.result, prefix, held.insertBlockId);
        const urls = [...new Set(mediaUrlsOf(parsed.preview))];
        const map = urls.length === 0 ? {} : (await canvasApi.paste({ project_id: scope.projectId, urls, pairs: [], history: [] })).map;
        if (target !== held || !canWrite()) return false;
        const read = { ...parsed, preview: withMediaUrls(parsed.preview, map) };
        const answer = run.tool === 'storyboard' ? withShotListWidths(read) : read;
        const outcome = how === 'insert'
          ? insertAiAnswer({ editor }, held.insertBlockId, answer, () => ({ available: true, writeAccess: canWrite() ? 'granted' : 'denied' }))
          : replaceAiAnswer({ editor }, answer, () => ({ available: true, writeAccess: canWrite() ? 'granted' : 'denied' }));
        if (outcome.outcome !== 'written' && outcome.outcome !== 'nothingWritten') {
          clear();
          toast.warning(t(outcome.outcome === 'targetGone' ? 'spaces.document.ai.blockGone' : 'spaces.document.ai.notWritable'));
          return false;
        }
        if ((outcome.leftOut ?? 0) > 0) toast.warning(t('chat.documentProposal.mediaLeftOut', { count: outcome.leftOut ?? 0 }));
        return true;
      } catch {
        toast.error(t('canvas.paste.failed'));
        return false;
      }
    },
  };
}
