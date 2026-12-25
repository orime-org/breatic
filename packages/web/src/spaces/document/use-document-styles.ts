// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Project's style settings as a document reads them (inner#2142 design
 * 9): the stored entries from the meta document, read the one way collab
 * reads them (`readDocumentStyles`), each film style's name and subject text
 * in the user's interface language, and the four requests that change them,
 * sent to collab through the Project page.
 */

import * as React from 'react';
import * as Y from 'yjs';
import {
  META_DOCUMENT_STYLES,
  META_DOCUMENT_STYLES_DEFAULT,
  getLocale,
  readDocumentStyles,
  t as translate,
  templateStyleKey,
  type DocumentStyle,
  type SpaceRpcRequest,
} from '@breatic/shared';

import { docName, getDoc } from '@web/data/yjs/manager';
import { useProjectRpc } from '@web/data/yjs/project-rpc-context';
import { useTranslation } from '@web/i18n/use-translation';
import { ensureTemplateStyleMessages } from '@web/spaces/canvas/generate/template-style-messages';
import type { CardStyle } from '@web/spaces/document/document-setting-model';

/** A style as the dialog and the panel show it. */
export interface ShownStyle {
  readonly stored: DocumentStyle;
  /** The name shown: the stored one, or the film style's in the interface language. */
  readonly name: string;
  /** The text shown and written into cards. */
  readonly text: string;
}

/**
 * The style an extraction applies: the chosen one, or the default once the
 * chosen one is gone (design 6.2); none when the user chose none.
 * @param styles - The Project's styles.
 * @param id - The chosen style's id, null for no style.
 * @returns The style, undefined for none.
 */
export function chosenStyle(styles: Pick<DocumentStyles, 'styles' | 'defaultId'>, id: string | null): ShownStyle | undefined {
  if (id === null) return undefined;
  return styles.styles.find((style) => style.stored.id === id) ?? styles.styles.find((style) => style.stored.id === styles.defaultId);
}

/** Whether the film styles' words of the interface language are in. */
export type StyleWordsState = 'loading' | 'ready' | 'failed';

/** A setting card written with no style. */
export const NO_CARD_STYLE: CardStyle = Object.freeze({ name: '', text: '' });

/** The style a setting card is written with, or, for a film style, that its words are not in yet or failed. */
export type CardStyleState = CardStyle | 'loading' | 'failed';

/**
 * The style a setting card is written with, for an extract insert and an
 * Agent's card alike: a film style's words come from the language pack, so
 * the card waits while they load and cannot be written when they failed
 * (design 6.2).
 * @param styles - The Project's styles and whether the film styles' words are in.
 * @param id - The chosen style's id, null for no style.
 * @returns The name and text to write, both empty for no style; or where a film style's words are.
 */
export function cardStyleFor(styles: Pick<DocumentStyles, 'styles' | 'defaultId' | 'words'>, id: string | null): CardStyleState {
  const style = chosenStyle(styles, id);
  if (style === undefined) return NO_CARD_STYLE;
  if (style.stored.presetId !== null && styles.words !== 'ready') return styles.words;
  return { name: style.name, text: style.text };
}

/** The Project's styles and the requests that change them. */
export interface DocumentStyles {
  /** The styles, the default first. */
  readonly styles: readonly ShownStyle[];
  readonly defaultId: string | null;
  readonly words: StyleWordsState;
  /** Sends one request; resolves on success, rejects after the page has told the user. Null outside a Project page. */
  readonly send: ((request: Omit<SpaceRpcRequest, 'id'>) => Promise<void>) | null;
}

/**
 * The stored styles of a meta document, read.
 * @param doc - The meta document.
 * @returns The styles and the default id.
 */
function readMeta(doc: Y.Doc): ReturnType<typeof readDocumentStyles> {
  const list = doc.getArray<unknown>(META_DOCUMENT_STYLES).toArray();
  return readDocumentStyles(
    list.map((entry) => (entry instanceof Y.Map ? entry.toJSON() : entry)),
    doc.getMap<unknown>(META_DOCUMENT_STYLES_DEFAULT).get('id'),
  );
}

/**
 * Stored styles as they are shown.
 * @param stored - The stored entries.
 * @param words - Whether the film styles' words of the interface language are in.
 * @param t - Translates.
 * @returns Each style with its name and text.
 */
function shownStyles(stored: readonly DocumentStyle[], words: StyleWordsState, t: (key: string) => string): ShownStyle[] {
  return stored.map((style) => {
    const preset = style.presetId;
    /**
     * One of the film style's own words, in the interface language.
     * @param part - Its name or its subject text.
     * @returns The words, empty for a style the user wrote or before they load.
     */
    const own = (part: 'name' | 'subject'): string =>
      preset === null || words !== 'ready' ? '' : t(templateStyleKey('film-styles', preset, part));
    return { stored: style, name: style.name ?? own('name'), text: style.text ?? own('subject') };
  });
}

/**
 * The style a setting card is written with now, for a caller with no
 * component: the Project's default, its words loaded first.
 * @param doc - The Project's meta document.
 * @returns It, or null when a film style's words could not be loaded.
 */
export async function defaultCardStyle(doc: Y.Doc): Promise<CardStyle | null> {
  const words: StyleWordsState = (await ensureTemplateStyleMessages(getLocale())) ? 'ready' : 'failed';
  const { styles, defaultId } = readMeta(doc);
  const style = cardStyleFor({ styles: shownStyles(styles, words, translate), defaultId, words }, defaultId);
  return typeof style === 'string' ? null : style;
}

/**
 * The Project's style settings, kept current.
 * @param projectId - The Project.
 * @returns The styles and the requests that change them.
 */
export function useDocumentStyles(projectId: string): DocumentStyles {
  const t = useTranslation();
  const rpc = useProjectRpc();
  const doc = React.useMemo(() => getDoc(docName.projectMeta(projectId)), [projectId]);
  const [read, setRead] = React.useState(() => readMeta(doc));
  React.useEffect(() => {
    const list = doc.getArray(META_DOCUMENT_STYLES);
    const defaults = doc.getMap(META_DOCUMENT_STYLES_DEFAULT);
    /**
     * Reads the styles again after any change to them.
     * @returns Nothing.
     */
    const update = (): void => setRead(readMeta(doc));
    list.observeDeep(update);
    defaults.observe(update);
    update();
    return () => {
      list.unobserveDeep(update);
      defaults.unobserve(update);
    };
  }, [doc]);

  const locale = getLocale();
  const [loaded, setLoaded] = React.useState<Readonly<Record<string, boolean>>>({});
  React.useEffect(() => {
    let live = true;
    void ensureTemplateStyleMessages(locale).then((ok) => {
      if (live) setLoaded((before) => ({ ...before, [locale]: ok }));
    });
    return () => {
      live = false;
    };
  }, [locale]);
  const known = loaded[locale];
  const words: StyleWordsState = known === undefined ? 'loading' : known ? 'ready' : 'failed';

  const styles = React.useMemo<readonly ShownStyle[]>(() => shownStyles(read.styles, words, t), [read.styles, words, t]);

  const send = React.useMemo(
    () =>
      rpc === null
        ? null
        : async (request: Omit<SpaceRpcRequest, 'id'>): Promise<void> => {
          await rpc(request, 'spaces.document.styles.changeFailed');
        },
    [rpc],
  );
  return { styles, defaultId: read.defaultId, words, send };
}
