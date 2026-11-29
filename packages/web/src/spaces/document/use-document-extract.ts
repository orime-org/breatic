// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The extract panel's session in a document (inner#2142 design 5.2, 6,
 * 13.2): the checks before a request, the request itself, each item's status
 * against this document's cards (again whenever the document changes), and
 * the insert. The session changes only through `reduceExtractSession`; this
 * hook carries out what it says.
 */

import * as React from 'react';
import { encodeTaskFailure, EXTRACT_EXISTING_MAX, EXTRACT_EXISTING_NAME_MAX, getLocale, newId, t, type ExtractItem, type SettingKind } from '@breatic/shared';

import { ourSentence } from '@web/data/api/server-message';
import { textToolsApi } from '@web/data/api/text-tools';
import { useDocSize } from '@web/data/yjs/doc-size';
import { useKeyFailureWords } from '@web/features/byok/key-failure-words';
import { useTranslation } from '@web/i18n/use-translation';
import { failureSentence } from '@web/spaces/canvas/failure-sentence';
import { canAdd, checkAdd, spaceRefusalMessage } from '@web/data/yjs/space-write';
import type { WriteAccess } from '@web/data/yjs/collab-socket';
import { toast } from '@web/lib/toast';
import { useDocumentSettingLandings } from '@web/stores/document-setting-landings';
import { docNameOf } from '@web/data/yjs/manager';
import type { DocumentEditorHandle } from '@web/spaces/document/document-editor-cache';
import {
  reduceExtractSession,
  type ExtractEffect,
  type ExtractRefusal,
  type ExtractSession,
  type ExtractSessionEvent,
  type ExtractTarget,
} from '@web/spaces/document/document-extract-session';
import { readSettingCards, withoutSettingCards } from '@web/spaces/document/document-setting-card';
import { landSettingCards } from '@web/spaces/document/document-setting-landing';
import { compareItem } from '@web/spaces/document/document-setting-merge';
import { blocksMarkdown } from '@web/spaces/document/document-table-markdown';
import { chosenStyle, type DocumentStyles } from '@web/spaces/document/use-document-styles';

/** What the hook needs from the document it runs in. */
export interface ExtractContext {
  readonly handle: Pick<DocumentEditorHandle, 'editor' | 'undoManager' | 'onEvict'>;
  readonly projectId: string;
  readonly spaceId: string;
  /** This document's name, for the panel and the cards' source note. */
  readonly documentName: string;
  readonly writeAccess: WriteAccess;
  readonly styles: DocumentStyles;
  /** Whether the Project holds another document Space to insert into. */
  readonly hasOtherDocument: boolean;
  /** Shows the first card an insert wrote. */
  readonly onLanded: (blockId: string) => void;
}

/** The extract session and what the panel does with it. */
export interface DocumentExtract {
  readonly session: ExtractSession | null;
  /** Whether this document is full, so the cards can only go into another one. */
  readonly herePaused: boolean;
  /** Starts extracting a kind, after the checks of design 5.2. */
  readonly open: (kind: SettingKind) => void;
  readonly dispatch: (event: ExtractSessionEvent) => void;
  /** Inserts the checked items. */
  readonly insert: (target: ExtractTarget) => void;
}

/** The text tool's budgets, asked once per page. */
let budgets: ReturnType<typeof textToolsApi.config> | null = null;

/**
 * The document as Markdown with its setting cards left out (design 5.1).
 * @param editor - The editor.
 * @returns The Markdown.
 */
function documentWithoutCards(editor: ExtractContext['handle']['editor']): string {
  return blocksMarkdown(editor as never, withoutSettingCards(editor.document as unknown as { type: string }[]) as never);
}

/**
 * The session of the extract panel in this document.
 * @param context - The document.
 * @returns The session and its actions.
 */
export function useDocumentExtract(context: ExtractContext): DocumentExtract {
  const contextRef = React.useRef(context);
  contextRef.current = context;
  const [session, setSession] = React.useState<ExtractSession | null>(null);
  const sessionRef = React.useRef<ExtractSession | null>(null);
  const requests = React.useRef(new Map<number, AbortController>());
  const dispatchRef = React.useRef<(event: ExtractSessionEvent) => void>(() => undefined);
  const name = docNameOf(context.handle.undoManager.doc);
  // Read again whenever the document's size moves, so a freed document is offered again.
  useDocSize(name ?? '');
  const herePaused = name !== null && !canAdd(name);
  const translate = useTranslation();
  const keyWords = useKeyFailureWords();
  // Why the last request failed, said the way the AI dialog says it.
  const failure = React.useRef<string | null>(null);

  /**
   * The status of an item against this document's cards now.
   * @param item - The item.
   * @param kind - Its kind.
   * @returns Its status.
   */
  const statusOf = (item: ExtractItem, kind: SettingKind): 'new' | 'changed' | 'same' =>
    compareItem(item, readSettingCards(contextRef.current.handle.editor.prosemirrorState.doc).map((entry) => entry.card), kind).status;

  /**
   * Carries out one effect.
   * @param effect - The effect.
   */
  const run = (effect: ExtractEffect): void => {
    const ctx = contextRef.current;
    switch (effect.kind) {
      case 'request': {
        const controller = new AbortController();
        requests.current.set(effect.seq, controller);
        const { editor } = ctx.handle;
        const existing = readSettingCards(editor.prosemirrorState.doc)
          .filter((entry) => entry.card.kind === effect.extract)
          .map((entry) => (entry.card.fields.name?.text ?? '').slice(0, EXTRACT_EXISTING_NAME_MAX))
          .filter((n) => n !== '')
          .slice(0, EXTRACT_EXISTING_MAX);
        const { seq } = effect;
        // The editor going away takes the request with it (E13); a hidden tab
        // keeps it (E12), so this is not tied to the component's effects.
        const stopHearing = ctx.handle.onEvict(() => controller.abort());
        void textToolsApi
          .stream(
            { tool: 'extract', project_id: ctx.projectId, kind: effect.extract, document: documentWithoutCards(editor), existing },
            {
              onEvent: (event) => {
                if (event.type === 'item') dispatchRef.current({ type: 'item', seq, item: event.item, status: statusOf(event.item, effect.extract) });
                if (event.type === 'done') dispatchRef.current({ type: 'done', seq });
                if (event.type === 'error') {
                  // A failure of the payer's own key names the key, the upstream and why (inner#1953).
                  const { keyFailure } = event;
                  failure.current = keyFailure !== undefined
                    ? failureSentence(encodeTaskFailure(keyFailure.reason, keyFailure), translate, undefined, keyWords)
                    : event.message === '' ? null : event.message;
                  dispatchRef.current({ type: 'error', seq });
                }
              },
              onError: (err) => {
                failure.current = ourSentence(err);
                dispatchRef.current({ type: 'error', seq });
              },
              signal: controller.signal,
            },
          )
          .finally(() => {
            stopHearing();
            requests.current.delete(seq);
          });
        return;
      }
      case 'abort':
        requests.current.get(effect.seq)?.abort();
        requests.current.delete(effect.seq);
        return;
      case 'toastFailure':
        toast.error(failure.current ?? t('spaces.document.extract.failed'));
        failure.current = null;
        return;
      case 'toastRefused':
        toast.warning(
          effect.refusal === 'readOnly'
            ? t('chat.documentProposal.readOnly')
            : effect.refusal === 'unavailable'
              ? t('project.space.error.notSynced')
              : (spaceRefusalMessage('add', 'full') ?? ''),
        );
        return;
      case 'write': {
        const picked = chosenStyle(ctx.styles, effect.styleId);
        const style = picked === undefined ? { name: '', text: '' } : { name: picked.name, text: picked.text };
        const heading = t(`spaces.document.settings.heading.${effect.extract}`);
        const note = t('spaces.document.settings.sourceNote', { document: ctx.documentName, date: new Date().toLocaleDateString(getLocale()) });
        if (effect.target.kind === 'other') {
          useDocumentSettingLandings.getState().add({
            id: newId(),
            spaceId: effect.target.spaceId,
            kind: effect.extract,
            items: effect.items,
            style,
            sourceSpaceId: ctx.spaceId,
            heading,
            note,
          });
          return;
        }
        const landed = landSettingCards(ctx.handle, { available: true, writeAccess: ctx.writeAccess }, 'here', effect.extract, effect.items, style, { spaceId: ctx.spaceId }, { heading, note });
        if (landed.outcome === 'written') {
          toast.success(t('spaces.document.extract.inserted', { added: landed.added, updated: landed.updated }));
          if (landed.firstId !== null) ctx.onLanded(landed.firstId);
        } else if (landed.outcome === 'nothing') {
          toast.info(t('spaces.document.extract.nothingChanged'));
        } else if (landed.outcome === 'readOnly') {
          toast.warning(t('chat.documentProposal.readOnly'));
        } else if (landed.outcome === 'refused') {
          const message = spaceRefusalMessage('add', landed.refusal.reason);
          if (message !== null) toast.warning(message);
        } else {
          toast.error(t('spaces.document.extract.insertFailed'));
        }
      }
    }
  };

  /**
   * Feeds an event to the session and carries out what it says.
   * @param event - The event.
   */
  const dispatch = (event: ExtractSessionEvent): void => {
    const step = reduceExtractSession(sessionRef.current, event);
    sessionRef.current = step.session;
    setSession(step.session);
    for (const effect of step.effects) run(effect);
  };
  dispatchRef.current = dispatch;

  // The status tags and each item's field lines follow the document (E11);
  // the checks stay as they are.
  const editor = context.handle.editor;
  const active = session !== null;
  React.useEffect(() => {
    if (!active) return undefined;
    /** Reads every item's status against the document now. */
    const recompute = (): void => {
      const current = sessionRef.current;
      if (current === null) return;
      dispatchRef.current({ type: 'statuses', statuses: current.entries.map((entry) => statusOf(entry.item, current.kind)) });
    };
    // A tab shown again subscribes afresh: what changed while it was hidden is read now.
    recompute();
    return editor.onChange(recompute);
  }, [editor, active]);

  /**
   * Starts extracting a kind, after the checks of design 5.2.
   * @param kind - What to extract.
   */
  const open = (kind: SettingKind): void => {
    const ctx = contextRef.current;
    const markdown = documentWithoutCards(ctx.handle.editor);
    if (markdown.trim() === '') {
      toast.info(t('spaces.document.extract.emptyDocument'));
      return;
    }
    // A full document with no other document to insert into is refused
    // before the request; with one, the panel offers only the other.
    if (name !== null && !canAdd(name) && !ctx.hasOtherDocument) {
      checkAdd(name);
      return;
    }
    budgets ??= textToolsApi.config();
    void budgets.then(
      (config) => {
        if (markdown.length > config.contextMaxChars) {
          toast.warning(t('spaces.document.extract.tooLong', { limit: config.contextMaxChars }));
          return;
        }
        dispatch({ type: 'open', kind, styleId: contextRef.current.styles.defaultId });
      },
      () => {
        budgets = null;
        toast.error(t('spaces.document.extract.failed'));
      },
    );
  };

  /**
   * Inserts the checked items, refused here when this document may not take them.
   * @param target - Where they go.
   */
  const insert = (target: ExtractTarget): void => {
    const ctx = contextRef.current;
    let refusal: ExtractRefusal | null = null;
    if (target.kind === 'here') {
      // The connection not yet knowing whether it may write is a wait, not a failure (E10).
      if (ctx.writeAccess === 'unknown') refusal = 'unavailable';
      else if (ctx.writeAccess === 'denied' || !ctx.handle.editor.isEditable) refusal = 'readOnly';
      else if (name !== null && !canAdd(name)) refusal = 'full';
    }
    dispatch({ type: 'insert', target, refusal });
  };

  // The panel and the rail get actions that keep their identity; each calls
  // this render's version.
  const latest = React.useRef({ open, dispatch, insert });
  latest.current = { open, dispatch, insert };
  const actions = React.useMemo(
    () => ({
      open: (kind: SettingKind) => latest.current.open(kind),
      dispatch: (event: ExtractSessionEvent) => latest.current.dispatch(event),
      insert: (target: ExtractTarget) => latest.current.insert(target),
    }),
    [],
  );
  return React.useMemo(() => ({ session, herePaused, ...actions }), [session, herePaused, actions]);
}
