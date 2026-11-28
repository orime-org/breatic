// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a setting card shows around its fields (inner#2142 design 4.2): the
 * header (kind, source, how many fields are missing, delete), each field's
 * name and marks, the AI's suggestion for an empty field, and the style and
 * generation prompt below. None of it is editable text: the table and cell
 * frames hold empty containers outside their content (`document-table-nodes`)
 * and this layer draws into them from the editor's own React tree, which
 * holds the tooltips, the translations and the Project's Spaces.
 */

import { blockToNode } from '@blocknote/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import { Copy } from 'lucide-react';
import * as React from 'react';
import { createPortal } from 'react-dom';
import type { SettingKind } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import { useProjectSpaceList } from '@web/data/yjs/project-meta';
import { useTranslation } from '@web/i18n/use-translation';
import { toast } from '@web/lib/toast';
import { cn } from '@web/lib/utils';
import { useDocumentProjectId } from '@web/spaces/document/document-project-context';
import { fieldValue, readSettingCards, type DocumentCard } from '@web/spaces/document/document-setting-card';
import type { CardField, CardFieldKey } from '@web/spaces/document/document-setting-merge';
import { settingPrompt } from '@web/spaces/document/document-setting-prompt';
import { cellDepthOf, settingCardAround } from '@web/spaces/document/document-table-nodes';
import { useEditorSnapshot } from '@web/spaces/document/use-editor-snapshot';

/** The editor, as far as the cards' chrome reads and writes it. */
interface CardsEditor {
  readonly prosemirrorView: EditorView | undefined;
  readonly prosemirrorState: EditorView['state'];
  readonly domElement: HTMLElement | undefined;
  readonly removeBlocks: (blocks: readonly string[]) => unknown;
}

/** The colour of each kind's tag. */
const KIND_TAG: Readonly<Record<SettingKind, string>> = {
  character: 'bg-status-info-bg text-status-info-foreground',
  scene: 'bg-status-success-bg text-status-success-foreground',
  prop: 'bg-status-selected-bg text-status-selected-foreground',
};

/** One key per container, for the life of the container. */
const slotKeys = new WeakMap<HTMLElement, string>();
let lastKey = 0;

/**
 * The portal key of a container.
 * @param slot - The container.
 * @returns Its key.
 */
function slotKey(slot: HTMLElement): string {
  let key = slotKeys.get(slot);
  if (key === undefined) {
    lastKey += 1;
    key = `card-slot-${lastKey}`;
    slotKeys.set(slot, key);
  }
  return key;
}

/**
 * Every card container in the editor, in document order.
 * @param root - The editor's element.
 * @returns The containers.
 */
function slotsIn(root: HTMLElement | undefined): HTMLElement[] {
  return root === undefined ? [] : [...root.querySelectorAll<HTMLElement>('[data-card-slot]')];
}

/**
 * The cell a field container stands in.
 * @param view - The view.
 * @param slot - The container, inside the cell's element.
 * @returns The cell and the position before it, or null.
 */
function cellOf(view: EditorView, slot: HTMLElement): { node: PMNode; pos: number } | null {
  const content = slot.parentElement?.querySelector<HTMLElement>('.doc-card-field-content');
  if (content === null || content === undefined) return null;
  const $pos = view.state.doc.resolve(view.posAtDOM(content, 0));
  const depth = cellDepthOf($pos);
  return depth < 0 ? null : { node: $pos.node(depth), pos: $pos.before(depth) };
}

/**
 * A field of a cell, read from the cell itself.
 * @param cell - The cell.
 * @returns The field.
 */
function fieldOf(cell: PMNode): CardField {
  return {
    text: fieldValue(cell),
    ai: cell.attrs['aiValue'] as string,
    revised: cell.attrs['revised'] === true,
    revisedFrom: cell.attrs['revisedFrom'] as string,
    suggestion: cell.attrs['suggestion'] as string,
    suggestionBasis: cell.attrs['suggestionBasis'] as string,
  };
}

/**
 * A small tag.
 * @param props - The tag.
 * @param props.className - Its colours.
 * @param props.children - Its words.
 * @returns The tag.
 */
function Tag({ className, children }: { className: string; children: React.ReactNode }): React.JSX.Element {
  return <span className={cn('whitespace-nowrap rounded-chrome-sm px-1.5 py-0.5 text-xs', className)}>{children}</span>;
}

/**
 * A tag that says more on hover.
 * @param props - The tag.
 * @param props.className - Its colours.
 * @param props.hint - What hovering shows.
 * @param props.children - Its words.
 * @returns The tag.
 */
function HintTag({ className, hint, children }: { className: string; hint: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn('whitespace-nowrap rounded-chrome-sm px-1 text-xs', className)}>{children}</span>
      </TooltipTrigger>
      <TooltipContent className='max-w-xs'>{hint}</TooltipContent>
    </Tooltip>
  );
}

interface DocumentSettingCardsProps {
  /** The document editor. */
  readonly editor: CardsEditor;
  /** Whether the user may only read. */
  readonly readOnly: boolean;
}

/** A Space's id and current name. */
type SpaceNames = ReadonlyMap<string, string>;

const NO_NAMES: SpaceNames = new Map();

/**
 * Draws every setting card's chrome into the containers its frames hold.
 * @param props - The editor and whether it is read-only.
 * @returns The portals.
 */
export function DocumentSettingCards(props: DocumentSettingCardsProps): React.JSX.Element {
  const projectId = useDocumentProjectId();
  return projectId === null ? <CardsLayer {...props} names={NO_NAMES} /> : <CardsInProject {...props} projectId={projectId} />;
}

/**
 * The layer, with the names of the Project's Spaces for each card's source.
 * @param props - The layer's props and the Project.
 * @param props.projectId - The Project.
 * @returns The layer.
 */
function CardsInProject({ projectId, ...props }: DocumentSettingCardsProps & { projectId: string }): React.JSX.Element {
  const spaces = useProjectSpaceList(projectId);
  const names = React.useMemo<SpaceNames>(() => new Map(spaces.map((space) => [space.id, space.name])), [spaces]);
  return <CardsLayer {...props} names={names} />;
}

/**
 * The portals.
 * @param props - The editor, whether it is read-only, and the Spaces' names.
 * @param props.editor - The document editor.
 * @param props.readOnly - Whether the user may only read.
 * @param props.names - The Project's Spaces' names, by id.
 * @returns The portals.
 */
function CardsLayer({ editor, readOnly, names }: DocumentSettingCardsProps & { names: SpaceNames }): React.JSX.Element {
  const readDoc = React.useCallback((current: CardsEditor) => current.prosemirrorState.doc, []);
  const doc = useEditorSnapshot<PMNode>(editor as never, readDoc as never);
  const [slots, setSlots] = React.useState<HTMLElement[]>([]);
  // The frames draw their containers as the document is drawn; they are read
  // after each change, once the view has drawn it.
  React.useLayoutEffect(() => {
    const found = slotsIn(editor.domElement);
    setSlots((before) => (before.length === found.length && before.every((slot, at) => slot === found[at]) ? before : found));
  }, [editor, doc]);
  const cards = React.useMemo(() => readSettingCards(doc), [doc]);
  const view = editor.prosemirrorView;
  if (view === undefined) return <></>;
  return (
    <>
      {slots.map((slot) => {
        if (!slot.isConnected) return null;
        const part = slot.dataset['cardSlot'];
        if (part === 'card-head' || part === 'card-foot') {
          const table = settingCardAround(view.state.doc.resolve(Math.min(view.posAtDOM(slot, 0), view.state.doc.content.size)));
          const card = table === null ? undefined : cards.find((entry) => entry.pos === table.pos);
          if (card === undefined) return null;
          return createPortal(
            part === 'card-head'
              ? <CardHead card={card} editor={editor} readOnly={readOnly} source={names.get(card.card.sourceSpaceId)} />
              : <CardFoot card={card} />,
            slot,
            slotKey(slot),
          );
        }
        const cell = cellOf(view, slot);
        if (cell === null) return null;
        const field = cell.node.attrs['field'] as CardFieldKey;
        return createPortal(
          part === 'cell-head'
            ? <FieldHead field={field} value={fieldOf(cell.node)} />
            : <FieldFoot field={fieldOf(cell.node)} cellPos={cell.pos} view={view} readOnly={readOnly} name={field === 'name'} />,
          slot,
          slotKey(slot),
        );
      })}
    </>
  );
}

/**
 * A card's header: its kind, where it came from, how many fields are
 * missing, and delete on hover.
 * @param props - The card.
 * @param props.card - The card.
 * @param props.editor - The editor, for delete.
 * @param props.readOnly - Whether the user may only read.
 * @param props.source - The current name of the Space it was extracted from, undefined once that is gone.
 * @returns The header.
 */
function CardHead({ card, editor, readOnly, source }: { card: DocumentCard; editor: CardsEditor; readOnly: boolean; source: string | undefined }): React.JSX.Element {
  const t = useTranslation();
  const { kind, fields, scenes } = card.card;
  const missing = Object.entries(fields).filter(([key, field]) => key !== 'name' && field.text.trim() === '').length;
  return (
    <div className='doc-card-head flex items-center gap-2 pb-1 text-xs text-muted-foreground' data-testid='doc-card-head'>
      <Tag className={KIND_TAG[kind]}>{t(`spaces.document.settings.kind.${kind}`)}</Tag>
      {scenes === '' && source === undefined ? null : (
        <span>
          {source === undefined
            ? t('spaces.document.settings.scenesOnly', { scenes })
            : t('spaces.document.settings.source', { space: source, scenes })}
        </span>
      )}
      {missing > 0 ? (
        <Tag className='bg-status-warning-bg text-status-warning-foreground'>{t('spaces.document.settings.missingCount', { count: missing })}</Tag>
      ) : null}
      {readOnly ? null : (
        <Button
          variant='ghost'
          size='sm'
          className='doc-card-delete ml-auto h-6 px-1.5 text-xs text-muted-foreground'
          data-testid='doc-card-delete'
          onClick={() => editor.removeBlocks([card.id])}
        >
          {t('spaces.document.settings.delete')}
        </Button>
      )}
    </div>
  );
}

/**
 * A card's style and generation prompt.
 * @param props - The card.
 * @param props.card - The card.
 * @returns The bottom part.
 */
function CardFoot({ card }: { card: DocumentCard }): React.JSX.Element {
  const t = useTranslation();
  const { kind, fields, styleName, styleText } = card.card;
  const values = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.text]));
  const prompt = settingPrompt(kind, values, styleText, t('spaces.document.settings.separator'));
  /** Puts the prompt on the clipboard and says so. */
  const copy = (): void => {
    void navigator.clipboard
      .writeText(prompt.copy)
      .then(() => toast.success(t('spaces.document.settings.copied')))
      .catch(() => toast.error(t('spaces.document.table.copyFailed')));
  };
  return (
    <div className='doc-card-foot space-y-2 pt-2 text-xs' data-testid='doc-card-foot'>
      <div className='flex items-center gap-2'>
        <span className='w-14 shrink-0 text-muted-foreground'>{t('spaces.document.settings.style')}</span>
        {styleName === '' ? (
          <span className='text-muted-foreground'>{t('spaces.document.settings.noStyle')}</span>
        ) : (
          <>
            <HintTag className='bg-status-selected-bg py-0.5 text-status-selected-foreground' hint={styleText}>{styleName}</HintTag>
            <span className='text-muted-foreground'>{t('spaces.document.settings.styleNote')}</span>
          </>
        )}
      </div>
      <div className='rounded-content-sm border border-border bg-muted/40 p-2'>
        <div className='mb-1 flex items-center gap-2 text-muted-foreground'>
          <span>{t('spaces.document.settings.prompt')}</span>
          {styleName === '' ? null : (
            <Tag className='bg-status-selected-bg text-status-selected-foreground'>{t('spaces.document.settings.promptStyle', { style: styleName })}</Tag>
          )}
          <Button variant='ghost' size='sm' className='ml-auto h-6 gap-1 px-1.5 text-xs' data-testid='doc-card-copy' onClick={copy}>
            <Copy className='size-3.5' />
            {t('spaces.document.settings.copy')}
          </Button>
        </div>
        <p className='text-sm leading-relaxed text-foreground' data-testid='doc-card-prompt'>
          {prompt.parts.map((part, at) => (
            <React.Fragment key={part.field}>
              {at > 0 ? t('spaces.document.settings.separator') : null}
              {part.text === '' ? (
                <span className='rounded-chrome-sm bg-status-warning-bg px-0.5 text-status-warning-foreground'>
                  {t('spaces.document.settings.placeholder', { field: t(`spaces.document.settings.field.${part.field}`) })}
                </span>
              ) : (
                part.text
              )}
            </React.Fragment>
          ))}
          {prompt.style === '' ? null : <><br />{prompt.style}</>}
        </p>
      </div>
    </div>
  );
}

/**
 * A field's name and marks.
 * @param props - The field.
 * @param props.field - Which field.
 * @param props.value - What it holds.
 * @returns The line above its content.
 */
function FieldHead({ field, value }: { field: CardFieldKey; value: CardField }): React.JSX.Element | null {
  const t = useTranslation();
  if (field === 'name') return null;
  const missing = value.text.trim() === '';
  const edited = value.text !== value.ai;
  const revised = value.revised && !edited;
  return (
    <div className='flex items-center gap-1 text-xs text-muted-foreground' data-testid='doc-card-field-head'>
      <span>{t(`spaces.document.settings.field.${field}`)}</span>
      {missing ? <Tag className='bg-status-warning-bg px-1 py-0 text-status-warning-foreground'>{t('spaces.document.settings.missing')}</Tag> : null}
      {edited ? (
        <HintTag className='bg-status-info-bg text-status-info-foreground' hint={t('spaces.document.settings.editedHint')}>
          {t('spaces.document.settings.edited')}
        </HintTag>
      ) : null}
      {revised ? (
        <HintTag className='bg-status-success-bg text-status-success-foreground' hint={t('spaces.document.settings.revisedHint', { before: value.revisedFrom })}>
          {t('spaces.document.settings.revised')}
        </HintTag>
      ) : null}
    </div>
  );
}

/**
 * An empty field's suggestion, and taking it.
 * @param props - The field.
 * @param props.field - What it holds.
 * @param props.cellPos - The position before its cell.
 * @param props.view - The view, for taking the suggestion.
 * @param props.readOnly - Whether the user may only read.
 * @param props.name - Whether it is the card's name, which takes none.
 * @returns The line below its content, or nothing when it is filled.
 */
function FieldFoot({ field, cellPos, view, readOnly, name }: { field: CardField; cellPos: number; view: EditorView; readOnly: boolean; name: boolean }): React.JSX.Element | null {
  const t = useTranslation();
  if (name || field.text.trim() !== '') return null;
  /** Writes the suggestion as the field's value, one undo step. */
  const adopt = (): void => {
    const cell = view.state.doc.nodeAt(cellPos);
    if (cell === null) return;
    const paragraph = blockToNode({ type: 'paragraph', content: field.suggestion } as never, view.state.schema);
    view.dispatch(view.state.tr.replaceWith(cellPos + 1, cellPos + cell.nodeSize - 1, paragraph));
  };
  return (
    <div className='mt-1 text-xs text-status-warning-foreground' data-testid='doc-card-field-foot'>
      {field.suggestion === '' ? (
        <span>{t('spaces.document.settings.noSuggestion')}</span>
      ) : (
        <span>
          {t('spaces.document.settings.suggestion', { value: field.suggestion })}
          {field.suggestionBasis === '' ? null : <span className='opacity-80'>{t('spaces.document.settings.basis', { basis: field.suggestionBasis })}</span>}
          {readOnly ? null : (
            <Button variant='outline' size='sm' className='ml-1 h-5 px-1.5 text-xs' data-testid='doc-card-adopt' onClick={adopt}>
              {t('spaces.document.settings.adopt')}
            </Button>
          )}
        </span>
      )}
    </div>
  );
}
