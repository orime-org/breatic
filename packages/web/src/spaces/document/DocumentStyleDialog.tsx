// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Project's style settings (inner#2142 design 9.3): up to four styles,
 * each a film style or one the user wrote, its name and description editable,
 * one of them the default. Every change goes to collab, which writes meta;
 * the dialog shows meta. A box being edited when a collaborator deletes its
 * style keeps what the user typed and offers to add it again (design 13.6).
 */

import { X } from 'lucide-react';
import * as React from 'react';
import { DOCUMENT_STYLES_MAX, DOCUMENT_STYLE_NAME_MAX, DOCUMENT_STYLE_TEXT_MAX, newId } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@web/components/ui/dialog';
import { Input } from '@web/components/ui/input';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Textarea } from '@web/components/ui/textarea';
import { TemplateStylePicker } from '@web/features/template-styles/TemplateStylePicker';
import { useTranslation } from '@web/i18n/use-translation';
import { reduceStyleField, type StyleField, type StyleFieldEmpty, type StyleFieldEvent } from '@web/spaces/document/document-style-field';
import type { DocumentStyles, ShownStyle } from '@web/spaces/document/use-document-styles';


interface DocumentStyleDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly styles: DocumentStyles;
  readonly readOnly: boolean;
}

/**
 * The dialog.
 * @param props - The Project's styles, whether it is open, and whether the user may only read.
 * @returns The dialog.
 */
export function DocumentStyleDialog(props: DocumentStyleDialogProps): React.JSX.Element {
  const { open, onOpenChange, styles, readOnly } = props;
  const t = useTranslation();
  const [picking, setPicking] = React.useState(false);
  // Each button waits for its own request only (design 9.3).
  const [pending, setPending] = React.useState<ReadonlySet<string>>(new Set());
  // The style the user just wrote, whose description takes the caret.
  const [justWritten, setJustWritten] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!open) setJustWritten(null);
  }, [open]);
  // Styles whose boxes hold the user's words. One that goes, not by this
  // page's own delete, takes the words with it and the dialog says so
  // (design 11, item 5), as a canvas note does (AnnotationSticky).
  const drafting = React.useRef(new Set<string>());
  const removedHere = React.useRef(new Set<string>());
  const [deletedNotice, setDeletedNotice] = React.useState(false);
  React.useEffect(() => {
    const present = new Set(styles.styles.map((style) => style.stored.id));
    let lost = false;
    for (const id of [...drafting.current]) {
      if (present.has(id)) continue;
      drafting.current.delete(id);
      if (!removedHere.current.has(id)) lost = true;
    }
    if (lost) setDeletedNotice(true);
  }, [styles.styles]);
  React.useEffect(() => {
    if (open) return;
    drafting.current.clear();
    setDeletedNotice(false);
  }, [open]);
  const full = styles.styles.length >= DOCUMENT_STYLES_MAX;
  const added = React.useMemo(() => new Set(styles.styles.flatMap((style) => (style.stored.presetId === null ? [] : [style.stored.presetId]))), [styles.styles]);
  const send = styles.send;
  const disabled = readOnly || send === null;

  /**
   * Runs one request with its button waiting until the answer is in.
   * @param key - Which button waits.
   * @param request - The request.
   * @returns When it settles.
   */
  const run = async (key: string, request: Parameters<NonNullable<typeof send>>[0]): Promise<boolean> => {
    if (send === null || pending.has(key)) return false;
    if (request.type === 'documentStyle:remove' && 'id' in request.payload) removedHere.current.add(request.payload.id);
    setPending((before) => new Set(before).add(key));
    try {
      await send(request);
      return true;
    } catch {
      // The page has told the user. A delete that failed leaves a style a collaborator may still delete.
      if (request.type === 'documentStyle:remove' && 'id' in request.payload) removedHere.current.delete(request.payload.id);
      return false;
    } finally {
      setPending((before) => {
        const next = new Set(before);
        next.delete(key);
        return next;
      });
    }
  };

  const hold = React.useCallback((id: string, holding: boolean): void => {
    if (holding) drafting.current.add(id);
    else drafting.current.delete(id);
  }, []);

  /** Adds a style the user writes, named in order. */
  const writeOwn = (): void => {
    const n = styles.styles.filter((style) => style.stored.presetId === null).length + 1;
    const id = newId();
    void run('own', { type: 'documentStyle:add', payload: { id, presetId: null, name: t('spaces.document.styles.customName', { n }), text: '' } }).then((ok) => {
      if (!ok) return;
      setJustWritten(id);
      setPicking(false);
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='flex max-h-[min(720px,85vh)] w-[440px] max-w-[calc(100vw-2rem)] flex-col p-0' data-testid='doc-style-dialog'>
        <DialogHeader>
          <DialogTitle>{t('spaces.document.styles.title')}</DialogTitle>
          <DialogDescription>{t('spaces.document.styles.intro')}</DialogDescription>
        </DialogHeader>
        <ScrollArea className='min-h-0 flex-1'>
          <DialogBody>
            {styles.words === 'failed' ? <p className='text-xs text-status-error-foreground'>{t('spaces.document.styles.failed')}</p> : null}
            {deletedNotice ? (
              <div className='flex items-center gap-1 rounded-content-sm bg-muted px-2 py-1' data-testid='doc-style-deleted-notice'>
                <p className='min-w-0 flex-1 text-xs text-muted-foreground'>{t('spaces.document.styles.deleted')}</p>
                <Button variant='ghost' size='compact' className='w-6 shrink-0 px-0' onClick={() => setDeletedNotice(false)} data-testid='doc-style-deleted-dismiss'>
                  <X className='h-3 w-3' />
                </Button>
              </div>
            ) : null}
            {styles.styles.map((style) => (
              <StyleRow
                key={style.stored.id}
                style={style}
                isDefault={style.stored.id === styles.defaultId}
                disabled={disabled}
                pending={pending}
                loading={styles.words === 'loading' && style.stored.presetId !== null}
                open={open}
                focusText={style.stored.id === justWritten}
                run={run}
                hold={hold}
              />
            ))}
            {full ? (
              <p className='text-xs text-muted-foreground'>{t('spaces.document.styles.full', { max: DOCUMENT_STYLES_MAX })}</p>
            ) : (
              <Button variant='outline' className='w-full border-dashed' disabled={disabled} onClick={() => setPicking(true)} data-testid='doc-style-add'>
                {t('spaces.document.styles.add', { count: styles.styles.length, max: DOCUMENT_STYLES_MAX })}
              </Button>
            )}
          </DialogBody>
        </ScrollArea>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} data-testid='doc-style-done'>{t('spaces.document.styles.done')}</Button>
        </DialogFooter>
        <TemplateStylePicker
          open={picking}
          onOpenChange={setPicking}
          words={styles.words}
          added={added}
          pending={pending}
          onPick={(presetId) => {
            void run(presetId, { type: 'documentStyle:add', payload: { id: newId(), presetId, name: null, text: null } }).then((ok) => {
              if (ok) setPicking(false);
            });
          }}
          onWriteOwn={disabled ? null : writeOwn}
        />
      </DialogContent>
    </Dialog>
  );
}

interface StyleRowProps {
  readonly style: ShownStyle;
  readonly isDefault: boolean;
  readonly disabled: boolean;
  /** The buttons waiting for their requests. */
  readonly pending: ReadonlySet<string>;
  /** Whether its film style's words are still loading. */
  readonly loading: boolean;
  /** Whether the dialog is open; closing it saves what is being typed (design 13.6). */
  readonly open: boolean;
  /** Whether its description takes the caret, for a style the user just wrote. */
  readonly focusText: boolean;
  readonly run: (key: string, request: Parameters<NonNullable<DocumentStyles['send']>>[0]) => Promise<boolean>;
  /** Says whether any of its boxes holds the user's words. */
  readonly hold: (id: string, holding: boolean) => void;
}

/**
 * One style.
 * @param props - The style and what its buttons do.
 * @returns The row.
 */
function StyleRow(props: StyleRowProps): React.JSX.Element {
  const { style, isDefault, disabled, pending, loading, open, focusText, run, hold } = props;
  const t = useTranslation();
  const { id, presetId } = style.stored;
  const [drafts, setDrafts] = React.useState<{ name: boolean; text: boolean }>({ name: false, text: false });
  const holding = drafts.name || drafts.text;
  React.useEffect(() => {
    hold(id, holding);
  }, [hold, id, holding]);
  const onNameDraft = React.useCallback((draft: boolean): void => {
    setDrafts((before) => (before.name === draft ? before : { ...before, name: draft }));
  }, []);
  const onTextDraft = React.useCallback((draft: boolean): void => {
    setDrafts((before) => (before.text === draft ? before : { ...before, text: draft }));
  }, []);
  return (
    <div className='flex gap-3 rounded-content-sm border border-border p-2' data-testid='doc-style-row' data-style-id={id}>
      {presetId === null ? (
        <span className='flex size-14 shrink-0 items-center justify-center rounded-chrome bg-muted text-center text-xs text-muted-foreground'>
          {t('spaces.document.styles.custom')}
        </span>
      ) : (
        <img src={`/template-styles/film-styles/${presetId}.webp`} alt='' className='size-14 shrink-0 rounded-chrome object-cover' draggable={false} />
      )}
      <div className='flex min-w-0 flex-1 flex-col gap-1.5'>
        <StyleBox
          label={t('spaces.document.styles.name')}
          stored={style.stored.name}
          shown={loading ? t('spaces.document.styles.loading') : style.name}
          empty='restore'
          max={DOCUMENT_STYLE_NAME_MAX}
          open={open}
          disabled={disabled || loading}
          onDraft={onNameDraft}
          send={(value) => run(`name:${id}`, { type: 'documentStyle:update', payload: { id, name: value } })}
        />
        <StyleBox
          label={t('spaces.document.styles.text')}
          stored={style.stored.text}
          shown={loading ? t('spaces.document.styles.loading') : style.text}
          empty={presetId === null ? 'keep' : 'null'}
          max={DOCUMENT_STYLE_TEXT_MAX}
          multiline
          open={open}
          focus={focusText}
          disabled={disabled || loading}
          onDraft={onTextDraft}
          send={(value) => run(`text:${id}`, { type: 'documentStyle:update', payload: { id, text: value } })}
        />
        <div className='flex items-center gap-1'>
          <>
            {isDefault ? (
              <span className='rounded-chrome-sm bg-status-selected-bg px-1.5 py-0.5 text-xs text-status-selected-foreground'>{t('spaces.document.styles.default')}</span>
            ) : (
              <Button
                variant='ghost'
                size='sm'
                disabled={disabled}
                loading={pending.has(`default:${id}`)}
                onClick={() => void run(`default:${id}`, { type: 'documentStyle:makeDefault', payload: { id } })}
              >
                {t('spaces.document.styles.makeDefault')}
              </Button>
            )}
            <Button
              variant='ghost'
              size='sm'
              className='ml-auto text-muted-foreground'
              disabled={disabled}
              loading={pending.has(`remove:${id}`)}
              onClick={() => void run(`remove:${id}`, { type: 'documentStyle:remove', payload: { id } })}
              data-testid='doc-style-remove'
            >
              {t('spaces.document.styles.remove')}
            </Button>
          </>
        </div>
      </div>
    </div>
  );
}

interface StyleBoxProps {
  readonly label: string;
  /** The stored value; null for a film style's own words. */
  readonly stored: string | null;
  /** What the box shows while the user is not editing it. */
  readonly shown: string;
  readonly empty: StyleFieldEmpty;
  readonly max: number;
  readonly multiline?: boolean;
  /** Whether the dialog is open. */
  readonly open: boolean;
  /** Whether the box takes the caret when it appears. */
  readonly focus?: boolean;
  readonly disabled: boolean;
  /** Says whether the box holds the user's words. */
  readonly onDraft: (draft: boolean) => void;
  /** Saves a value; resolves whether it was saved. */
  readonly send: (value: string | null) => Promise<boolean>;
}

/**
 * One box, its state as design 13.6 has it.
 * @param props - The box.
 * @returns The input.
 */
function StyleBox(props: StyleBoxProps): React.JSX.Element {
  const { label, stored, shown, empty, max, multiline = false, open, focus = false, disabled, onDraft, send } = props;
  const [field, setField] = React.useState<StyleField>({ state: 'shown' });
  const fieldRef = React.useRef(field);
  fieldRef.current = field;

  /**
   * Feeds an event to the box and carries out what it says.
   * @param event - The event.
   */
  const dispatch = React.useCallback(
    (event: StyleFieldEvent): void => {
      const step = reduceStyleField(fieldRef.current, event);
      fieldRef.current = step.field;
      setField(step.field);
      for (const effect of step.effects) {
        void send(effect.value).then((ok) => dispatch({ type: 'reply', ok }));
      }
    },
    [send],
  );

  const storedRef = React.useRef(stored);
  React.useEffect(() => {
    if (storedRef.current !== stored) dispatch({ type: 'remoteChanged' });
    storedRef.current = stored;
  }, [stored, dispatch]);

  const editing = field.state === 'typing' || field.state === 'saving';
  const value = editing ? field.draft : shown;
  // An unchanged box compares with what it shows; an emptied one with what
  // is stored, so a film style's own words emptied again send nothing.
  const against = editing && field.draft === shown ? shown : stored;
  const againstRef = React.useRef(against);
  againstRef.current = against;
  React.useEffect(() => {
    if (!open) dispatch({ type: 'close', stored: againstRef.current, empty });
  }, [open, dispatch, empty]);
  const box = React.useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  React.useEffect(() => {
    if (focus) box.current?.focus();
  }, [focus]);
  React.useEffect(() => {
    onDraft(editing);
  }, [onDraft, editing]);

  const boxProps = {
    'aria-label': label,
    value,
    maxLength: max,
    disabled,
    autoComplete: 'off',
    className: 'text-sm',
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => dispatch({ type: 'type', draft: event.target.value }),
    onBlur: () => dispatch({ type: 'commit', stored: against, empty }),
  };
  return multiline ? (
    <Textarea {...boxProps} ref={box} rows={3} />
  ) : (
    <Input
      {...boxProps}
      ref={box}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );
}
