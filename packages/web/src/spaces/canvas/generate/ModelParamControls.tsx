// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { AUTO_LIGHT_SWATCH, getLocale, LIGHT_COLORS, lightColorOf, RELAXED_MODERATION, type ModelEntry } from '@breatic/shared';
import { ChevronDown, Plus } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';

import { Button } from '@web/components/ui/button';
import { Input } from '@web/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@web/components/ui/popover';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Textarea } from '@web/components/ui/textarea';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { useKeyPlan } from '@web/features/byok/byok-query';
import { useCanvasContext } from '@web/spaces/canvas/canvas-context';
import { useRelaxedModerationDialog } from '@web/stores/relaxed-moderation-dialog';
import { LIGHT_SPHERE } from '@web/spaces/canvas/generate/angle-spheres';
import { CameraAngleControl } from '@web/spaces/canvas/generate/CameraAngleControl';
import { SWATCH, SWATCH_DOT, Tip } from '@web/spaces/canvas/mini-tool/DrawingControls';
import { EmptyImageColorPicker } from '@web/spaces/canvas/empty-image/EmptyImageColorPicker';
import { ItemsEditor } from '@web/spaces/canvas/generate/ItemsEditor';
import { lightTintOf } from '@web/spaces/canvas/generate/light-tint';
import { useTranslation } from '@web/i18n/use-translation';
import { toast } from '@web/lib/toast';
import { useAutosizeTextarea } from '@web/lib/use-autosize-textarea';
import { cn } from '@web/lib/utils';
import { conditionHolds, modelControls, type LanguageOption, type ModelControl } from '@web/spaces/canvas/generate/model-controls';
import { languageName } from '@web/spaces/canvas/generate/audio-settings';
import { OptionList } from '@web/spaces/canvas/generate/OptionList';
import { useFollowCanvasViewport } from '@web/spaces/canvas/generate/use-follow-canvas-viewport';
import { ChoiceMenu } from '@web/spaces/canvas/generate/ChoiceMenu';
import { ParamOptionGroup, type ParamOption } from '@web/spaces/canvas/generate/ParamOptionGroup';
import { ParamSliderRow, zeroOriginOf } from '@web/spaces/canvas/generate/ParamSliderRow';
import { ParamToggleRow } from '@web/spaces/canvas/generate/ParamToggleRow';
import { useDraftBox } from '@web/spaces/canvas/generate/use-draft-box';
import { DRAFT } from '@web/spaces/canvas/generate/gateway-params';

interface ModelParamControlsProps {
  /** The active model, whose own labelled params are drawn. */
  model: ModelEntry;
  /** The mode the panel is in; a control declared only for other modes is not drawn. */
  mode: string;
  /** What the node holds for this model, by param name. */
  value: Readonly<Record<string, unknown>>;
  /** Called with the changed param only. */
  onChange: (partial: Record<string, unknown>) => void;
  /** Spacing from whatever sits above, when anything does. */
  className?: string;
  /** Which of the model's own controls to draw; all of them when absent. */
  include?: (control: ModelControl) => boolean;
  /** The first image the model is sent, which a camera-angle control puts on its card. */
  subjectUrl?: string;
  /**
   * The controls to draw, in place of the model's own: a mini-tool's panel
   * passes the params its tool lists (inner#888 §5).
   */
  controls?: readonly ModelControl[];
  /** The message keys of names a mini-tool gives its params in place of the panel's own, by param (inner#2467). */
  labelKeys?: Readonly<Record<string, string>>;
  /** Said after an Auto value's name, when something else decides it (a light reference). */
  autoNote?: string;
  /** Whether option groups share their width evenly, as a mini-tool panel lays them (inner#1304). */
  evenOptions?: boolean;
  /**
   * Params a rule holds, each with the sentence a press says (inner#1691): the
   * control stays pressable, marked `aria-disabled`, and does not change.
   */
  locked?: Readonly<Record<string, string>>;
  /** The rule a param's value breaks, said under its control (inner#1691). */
  errors?: Readonly<Record<string, string>>;
  /**
   * Each choice and whole number on one row, its name left and a menu or box
   * right, as a dialog lays its settings out in columns (inner#1691); a wider
   * control spans every column.
   */
  inline?: boolean;
  /** Whether a held choice says which rule holds it beside its name, as the video panel does (inner#2410). */
  lockNotes?: boolean;
}

/**
 * A 0–1 value as a whole percentage; rounded, so 0.55 reads 55% and not the
 * float it multiplies out to.
 * @param value - The value.
 * @returns The percentage.
 */
function asPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/**
 * A factor read as times larger.
 * @param value - The factor.
 * @returns The factor with its times sign.
 */
function asTimes(value: number): string {
  return `${String(value)}x`;
}

/**
 * The controls only this model has, drawn in a params popover after the ones
 * the panel shares (#2156, design §12). Each is named from the locales by its
 * param name; which shape each takes comes from its declaration.
 * @param root0 - Component props.
 * @param root0.model - The active model.
 * @param root0.mode - The mode the panel is in.
 * @param root0.value - What the node holds for it.
 * @param root0.onChange - Called with the changed param.
 * @param root0.className - Spacing above the block.
 * @param root0.include - Which controls to draw.
 * @param root0.subjectUrl - The first image the model is sent.
 * @param root0.controls - The controls to draw in place of the model's own.
 * @param root0.labelKeys - The message keys of names given in place of the panel's own.
 * @param root0.autoNote - Said after an Auto value's name.
 * @param root0.evenOptions - Whether option groups share their width evenly.
 * @param root0.inline - Whether choices and whole numbers sit on one row with their names.
 * @param root0.lockNotes - Whether a held choice says which rule holds it beside its name.
 * @param root0.locked - Params a rule holds, with what a press says.
 * @param root0.errors - The rule each param's value breaks.
 * @returns The controls, or null when the model has none of its own.
 */
export const ModelParamControls = React.memo(function ModelParamControls({
  model,
  mode,
  value,
  onChange,
  className,
  include,
  subjectUrl,
  controls: given,
  labelKeys,
  autoNote,
  evenOptions = false,
  locked,
  errors,
  inline = false,
  lockNotes = false,
}: ModelParamControlsProps): React.JSX.Element | null {
  const t = useTranslation();
  // Value names and switch hints read the active locale, so the list is rebuilt when it changes.
  const locale = getLocale();
  const controls = React.useMemo(() => {
    const shown = (given ?? modelControls(model, mode)).filter((control) => (include?.(control) ?? true) && conditionHolds(model, control, value));
    // A draft decides what the rest can be (a draft is 480p), so its switch comes first (inner#2410, inner#2425). Whether
    // relaxed moderation may be on is the paying account's, not the model's: it goes last, in a section of its own (inner#2376).
    const rest = shown.filter((control) => control.name !== DRAFT && control.name !== RELAXED_MODERATION);
    return [...shown.filter((control) => control.name === DRAFT), ...rest, ...shown.filter((control) => control.name === RELAXED_MODERATION)];
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the value names read the active locale
  }, [given, model, mode, include, value, locale]);
  const { light_color: lightColor, light_color_hex: lightHex, light_intensity: lightIntensity } = value;
  const tint = React.useMemo(
    () => lightTintOf({ light_color: lightColor, light_color_hex: lightHex, light_intensity: lightIntensity }),
    [lightColor, lightHex, lightIntensity],
  );
  if (controls.length === 0) return null;
  return (
    <div className={cn('flex flex-col gap-3', className)}>
      {controls.map((control, index) =>
        control.kind === 'cameraAngle' || control.kind === 'lightAngle' ? (
          <CameraAngleControl
            key={control.name}
            {...(control.kind === 'lightAngle' && { sphere: LIGHT_SPHERE, tint })}
            params={control.params}
            specs={model.params}
            value={value}
            onChange={onChange}
            subjectUrl={subjectUrl}
          />
        ) : control.name === RELAXED_MODERATION ? (
          // Its line comes from the popover's own section break when nothing of the model's sits above it.
          <div key={control.name} data-testid='generate-relaxed-moderation-section' className={index > 0 ? 'border-t border-border pt-3' : undefined}>
            <ModelControlRow
              control={control}
              label={t(labelKeys?.[control.name] ?? `canvas.generatePanel.param.${control.name}`)}
              shown={value[control.name]}
              customShown={undefined}
              onChange={onChange}
              autoNote={autoNote}
              even={evenOptions}
              lockedReason={locked?.[control.name]}
              lockedNote={lockNotes ? locked?.[control.name] : undefined}
              error={errors?.[control.name]}
              inline={inline}
            />
          </div>
        ) : (
          <ModelControlRow
            key={control.name}
            control={control}
            label={t(labelKeys?.[control.name] ?? `canvas.generatePanel.param.${control.name}`)}
            shown={value[control.name]}
            customShown={control.kind === 'swatches' && control.custom !== undefined ? value[control.custom] : undefined}
            onChange={onChange}
            autoNote={autoNote}
            even={evenOptions}
            lockedReason={locked?.[control.name]}
            lockedNote={lockNotes ? locked?.[control.name] : undefined}
            error={errors?.[control.name]}
            inline={inline}
          />
        ),
      )}
    </div>
  );
});

interface ModelControlRowProps {
  control: Exclude<ModelControl, { kind: 'cameraAngle' } | { kind: 'lightAngle' }>;
  label: string;
  shown: unknown;
  /** What a swatch row's hand-picked colour param holds. */
  customShown: unknown;
  onChange: (partial: Record<string, unknown>) => void;
  autoNote: string | undefined;
  /** Whether an option group's options share its width evenly. */
  even: boolean;
  /** What a press says while a rule holds this param. */
  lockedReason: string | undefined;
  /** The rule its value breaks. */
  error: string | undefined;
  /** Whether a choice or whole number sits on one row with its name. */
  inline: boolean;
  /** Said beside a held choice's name; undefined to say nothing there. */
  lockedNote?: string;
}

/** Controls that fit beside their name on one row. */
const INLINE_KINDS: ReadonlySet<ModelControl['kind']> = new Set(['toggle', 'choice', 'integer']);

/**
 * Say why a held control does not change.
 * @param reason - The rule's sentence.
 * @returns A press handler, or undefined when nothing holds the control.
 */
export function lockNotice(reason: string | undefined): (() => void) | undefined {
  return reason === undefined ? undefined : () => { toast.warning(reason); };
}

/**
 * One of a model's own params, in the shape its declaration calls for.
 * @param root0 - Props.
 * @param root0.control - The control this param calls for.
 * @param root0.label - Its name on screen.
 * @param root0.shown - What it is set to.
 * @param root0.customShown - What a swatch row's hand-picked colour param holds.
 * @param root0.onChange - Called with the changed param.
 * @param root0.autoNote - Said after an Auto value's name.
 * @param root0.even - Whether an option group's options share its width evenly.
 * @param root0.lockedReason - What a press says while a rule holds this param.
 * @param root0.error - The rule its value breaks.
 * @param root0.inline - Whether it sits on one row with its name.
 * @param root0.lockedNote - Said beside a held choice's name.
 * @returns The row.
 */
function ModelControlRow({ control, label, shown, customShown, onChange, autoNote, even, lockedReason, error, inline, lockedNote }: ModelControlRowProps): React.JSX.Element {
  const body = <ModelControlBody control={control} label={label} shown={shown} customShown={customShown} onChange={onChange}
    autoNote={autoNote} even={even} lockedReason={lockedReason} error={error} inline={inline} lockedNote={lockedNote} />;
  const wide = inline && !INLINE_KINDS.has(control.kind) ? 'col-span-full' : undefined;
  const row = wide === undefined ? body : <div className={wide}>{body}</div>;
  // An integer box writes on every keystroke, so it draws its own rule line:
  // wrapping it here when the rule breaks would remount the box mid-typing.
  if (error === undefined || control.kind === 'integer') return row;
  return <div className={wide}>{body}<p className='mt-1 text-xs text-status-error'>{error}</p></div>;
}

/**
 * The relaxed moderation switch (inner#2376): for a Project whose payer may not turn it on, a press says how to apply.
 * @param root0 - Props.
 * @param root0.label - Its name on screen.
 * @param root0.shown - What it is set to.
 * @param root0.onChange - Called with the changed param.
 * @returns The switch row.
 */
function RelaxedModerationRow({ label, shown, onChange }: Pick<ModelControlRowProps, 'label' | 'shown' | 'onChange'>): React.JSX.Element {
  const t = useTranslation();
  const { projectId } = useCanvasContext();
  const allowed = useKeyPlan(projectId).data?.relaxedModeration === true;
  return (
    <ParamToggleRow
      id={`generate-param-${RELAXED_MODERATION}-toggle`}
      label={label}
      checked={shown === true}
      onCheckedChange={(next) => onChange({ [RELAXED_MODERATION]: next })}
      onLocked={allowed ? undefined : () => useRelaxedModerationDialog.setState({ open: true })}
      // The same for every model, so the panel says it in the user's language; the model's English description is for the catalog.
      hint={t('canvas.generatePanel.relaxedModeration.hint')}
    />
  );
}

/**
 * The draft switch (inner#2410, inner#2425): it says a draft is 480p and for how many days its final can be made.
 * @param root0 - Props.
 * @param root0.label - Its name on screen.
 * @param root0.shown - What it is set to.
 * @param root0.onChange - Called with the changed param.
 * @returns The switch row.
 */
function DraftToggleRow({ label, shown, onChange }: Pick<ModelControlRowProps, 'label' | 'shown' | 'onChange'>): React.JSX.Element {
  const t = useTranslation();
  const days = useQuery(modelCatalogQuery()).data?.draft_valid_days;
  return (
    <ParamToggleRow
      id={`generate-param-${DRAFT}-toggle`}
      label={label}
      checked={shown === true}
      onCheckedChange={(next) => onChange({ [DRAFT]: next })}
      // The same for every model, so the panel says it in the user's language; the model's English description is for the catalog.
      hint={days === undefined ? undefined : t('canvas.generatePanel.draft.hint', { days })}
    />
  );
}

/**
 * The control itself, in the shape its declaration calls for.
 * @param root0 - Props, as {@link ModelControlRow} takes them.
 * @param root0.control - The control this param calls for.
 * @param root0.label - Its name on screen.
 * @param root0.shown - What it is set to.
 * @param root0.customShown - What a swatch row's hand-picked colour param holds.
 * @param root0.onChange - Called with the changed param.
 * @param root0.autoNote - Said after an Auto value's name.
 * @param root0.even - Whether an option group's options share its width evenly.
 * @param root0.lockedReason - What a press says while a rule holds this param.
 * @param root0.error - The rule its value breaks.
 * @param root0.inline - Whether it sits on one row with its name.
 * @param root0.lockedNote - Said beside a held choice's name.
 * @returns The control.
 */
function ModelControlBody({ control, label, shown, customShown, onChange, autoNote, even, lockedReason, error, inline, lockedNote }: ModelControlRowProps): React.JSX.Element {
  const t = useTranslation();
  const prefix = `generate-param-${control.name}`;
  switch (control.kind) {
    case 'toggle':
      if (control.name === RELAXED_MODERATION) return <RelaxedModerationRow label={label} shown={shown} onChange={onChange} />;
      if (control.name === DRAFT) return <DraftToggleRow label={label} shown={shown} onChange={onChange} />;
      return (
        <ParamToggleRow
          id={`${prefix}-toggle`}
          label={label}
          checked={shown === true}
          onCheckedChange={(next) => onChange({ [control.name]: next })}
          onLocked={lockNotice(lockedReason)}
          hint={control.hint}
        />
      );
    case 'choice':
      if (inline) {
        return (
          <InlineChoice name={control.name} label={label} options={control.options} shown={shown} onChange={onChange} lockedReason={lockedReason} />
        );
      }
      return (
        <ParamOptionGroup
          label={label}
          options={control.options}
          value={typeof shown === 'string' || typeof shown === 'number' ? shown : undefined}
          onSelect={(next) => onChange({ [control.name]: next })}
          testIdPrefix={`${prefix}-option`}
          even={even}
          stack={control.stack === true}
          columns={control.columns}
          onLocked={lockNotice(lockedReason)}
          note={lockedNote}
        />
      );
    case 'range':
      return (
        <ParamSliderRow
          name={control.name}
          label={label}
          min={control.min}
          max={control.max}
          step={control.step}
          stops={control.stops}
          value={typeof shown === 'number' ? shown : undefined}
          format={control.display === 'percent' ? asPercent : control.display === 'times' ? asTimes : String}
          origin={zeroOriginOf(control.min, control.max)}
          onChange={onChange}
          testIdPrefix='generate-param'
          className={undefined}
        />
      );
    case 'items':
      return (
        <ItemsEditor
          name={control.name}
          label={label}
          max={control.max}
          fields={control.fields}
          fieldLabel={(field) => t(`canvas.generatePanel.paramField.${field}`)}
          held={shown}
          onChange={onChange}
        />
      );
    case 'languages':
      return <LanguageChoice name={control.name} label={label} options={control.options} shown={shown} onChange={onChange} lockedReason={lockedReason} />;
    case 'swatches':
      return (
        <SwatchRow
          name={control.name}
          label={label}
          options={control.options}
          shown={shown}
          custom={control.custom}
          customShown={customShown}
          onChange={onChange}
          autoNote={autoNote}
        />
      );
    case 'text':
      return (
        <TextControl
          name={control.name}
          label={label}
          held={typeof shown === 'string' ? shown : ''}
          onChange={onChange}
          invalid={error !== undefined}
        />
      );
    case 'integer':
      return (
        <IntegerControl
          name={control.name}
          label={label}
          held={shown === undefined || shown === null ? '' : String(shown)}
          onChange={onChange}
          error={error}
          inline={inline}
        />
      );
  }
}

interface IntegerControlProps {
  name: string;
  label: string;
  held: string;
  onChange: (partial: Record<string, unknown>) => void;
  error: string | undefined;
  inline: boolean;
}

/** The width of a menu or box beside its name, so both columns line up. */
const INLINE_CONTROL = 'w-36 shrink-0';

interface InlineChoiceProps {
  name: string;
  label: string;
  options: readonly ParamOption[];
  shown: unknown;
  onChange: (partial: Record<string, unknown>) => void;
  lockedReason: string | undefined;
}

/**
 * A choice on one row: its name, then a menu of its options (inner#1691).
 * @param root0 - Props.
 * @param root0.name - The param name.
 * @param root0.label - Its name on screen.
 * @param root0.options - Its options.
 * @param root0.shown - What it is set to.
 * @param root0.onChange - Called with the changed param.
 * @param root0.lockedReason - What a press says while a rule holds it.
 * @returns The row.
 */
function InlineChoice({ name, label, options, shown, onChange, lockedReason }: InlineChoiceProps): React.JSX.Element {
  const id = React.useId();
  const prefix = `generate-param-${name}`;
  const items = React.useMemo(() => options.map((option) => ({ ...option, testId: `${prefix}-option-${String(option.value)}` })), [options, prefix]);
  const select = React.useCallback((next: string | number): void => onChange({ [name]: next }), [onChange, name]);
  const onLocked = React.useMemo(() => lockNotice(lockedReason), [lockedReason]);
  return (
    <div className='flex items-center justify-between gap-3'>
      <label htmlFor={id} className='text-xs font-medium text-muted-foreground'>{label}</label>
      <ChoiceMenu id={id} value={typeof shown === 'string' || typeof shown === 'number' ? shown : undefined} options={items} onSelect={select}
        triggerTestId={`${prefix}-menu`} triggerClassName={cn(INLINE_CONTROL, 'justify-between rounded-overlay')} onLocked={onLocked} />
    </div>
  );
}

interface LanguageChoiceProps {
  name: string;
  label: string;
  options: readonly LanguageOption[];
  shown: unknown;
  onChange: (patch: Record<string, unknown>) => void;
  lockedReason: string | undefined;
}

/**
 * A language among dozens (inner#2082): the held one names itself in the user's language, and a press opens the
 * searchable list the audio panel's language list uses, each language named the same way.
 * @param root0 - Props.
 * @param root0.name - The param name.
 * @param root0.label - Its name on screen.
 * @param root0.options - The languages, each with the tag it is named by.
 * @param root0.shown - The language held.
 * @param root0.onChange - Called with the picked language.
 * @param root0.lockedReason - What a press says while a rule holds the choice.
 * @returns The control.
 */
function LanguageChoice({ name, label, options, shown, onChange, lockedReason }: LanguageChoiceProps): React.JSX.Element {
  const t = useTranslation();
  const [open, setOpen] = React.useState(false);
  useFollowCanvasViewport(open);
  const locale = getLocale();
  const named = React.useMemo(
    () => options.map((option) => ({ value: option.value, label: (option.tag === undefined ? undefined : languageName(option.tag, locale)) ?? option.label })),
    [options, locale],
  );
  const held = typeof shown === 'string' || typeof shown === 'number' ? shown : undefined;
  const heldLabel = named.find((option) => option.value === held)?.label ?? (held === undefined ? '' : String(held));
  const change = React.useCallback((next: boolean): void => {
    if (next && lockedReason !== undefined) {
      toast.warning(lockedReason);
      return;
    }
    setOpen(next);
  }, [lockedReason]);
  const pick = React.useCallback((value: string | number): void => {
    onChange({ [name]: value });
    setOpen(false);
  }, [onChange, name]);
  return (
    <div>
      <p className='mb-1.5 text-xs font-medium text-muted-foreground'>{label}</p>
      <Popover open={open} onOpenChange={change}>
        <PopoverTrigger asChild>
          <Button type='button' variant={null} size={null} data-testid={`generate-param-${name}-menu`}
            aria-disabled={lockedReason === undefined ? undefined : true}
            className={cn('flex h-8 w-full items-center justify-between gap-1 whitespace-nowrap rounded-overlay border border-border bg-transparent px-2.5 text-xs text-foreground transition-colors hover-enabled:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
              lockedReason !== undefined && 'opacity-50')}>
            <span className='truncate'>{heldLabel}</span>
            <ChevronDown className='size-3.5 shrink-0 opacity-60' aria-hidden='true' />
          </Button>
        </PopoverTrigger>
        <PopoverContent align='start' avoidCollisions={false} className='w-[var(--radix-popover-trigger-width)] p-0 shadow-md'>
          <OptionList options={named} value={held} onPick={pick} searchPlaceholder={t('canvas.generatePanel.audioLanguageSearch')} testIdPrefix={`generate-param-${name}-option`} />
        </PopoverContent>
      </Popover>
    </div>
  );
}

/**
 * A whole number that may be left blank, which then is not sent (inner#1691).
 * Typed digits are written as a number; anything else is written as typed,
 * so the rule check names it rather than the box silently dropping it.
 * @param root0 - Props.
 * @param root0.name - The param name.
 * @param root0.label - Its name on screen.
 * @param root0.held - What the box shows.
 * @param root0.onChange - Called with each edit.
 * @param root0.error - The rule its value breaks.
 * @param root0.inline - Whether it sits on one row with its name.
 * @returns The row.
 */
function IntegerControl({ name, label, held, onChange, error, inline }: IntegerControlProps): React.JSX.Element {
  const t = useTranslation();
  const id = React.useId();
  const change = React.useCallback((event: React.ChangeEvent<HTMLInputElement>): void => {
    const text = event.target.value.trim();
    onChange({ [name]: text === '' ? null : /^-?\d+$/.test(text) ? Number(text) : event.target.value });
  }, [onChange, name]);
  const box = (
    <Input
      autoComplete='off'
      id={id}
      inputMode='numeric'
      data-testid={`generate-param-${name}-input`}
      placeholder={t('canvas.generatePanel.integerBlank')}
      value={held}
      onChange={change}
      aria-invalid={error === undefined ? undefined : true}
      className={cn('h-8 text-xs', inline && INLINE_CONTROL)}
    />
  );
  const said = error === undefined ? null : <p className='mt-1 text-xs text-status-error'>{error}</p>;
  if (inline) {
    return (
      <div>
        <div className='flex items-center justify-between gap-3'>
          <label htmlFor={id} className='text-xs font-medium text-muted-foreground'>{label}</label>
          {box}
        </div>
        {said}
      </div>
    );
  }
  return (
    <div>
      <label htmlFor={id} className='mb-1.5 block text-xs font-medium text-muted-foreground'>
        {label}
      </label>
      {box}
      {said}
    </div>
  );
}

// Auto has no colour of its own: it follows the reference, or the picture.
const AUTO_SWATCH = `conic-gradient(${[LIGHT_COLORS.warm, LIGHT_COLORS.cool, LIGHT_COLORS.green, LIGHT_COLORS.sunset, LIGHT_COLORS.warm]
  .map((term) => term?.swatch)
  .join(', ')})`;

interface SwatchRowProps {
  name: string;
  label: string;
  options: readonly { value: string | number; label: string }[];
  shown: unknown;
  /** The param a colour picked by hand is written to, drawn as the `custom` cell. */
  custom: string | undefined;
  customShown: unknown;
  onChange: (partial: Record<string, unknown>) => void;
  autoNote: string | undefined;
}

/**
 * A choice of light colours as one row of swatches spread across the width,
 * each named in a hover tip (inner#1304). The `custom` value is the last
 * cell: it opens the colour picker and shows the colour picked.
 * @param root0 - Props.
 * @param root0.name - The param name.
 * @param root0.label - Its name on screen.
 * @param root0.options - Its values, with their names.
 * @param root0.shown - What it is set to.
 * @param root0.custom - The param a colour picked by hand is written to.
 * @param root0.customShown - What that param holds.
 * @param root0.onChange - Called with the chosen value.
 * @param root0.autoNote - Said after Auto's name.
 * @returns The row.
 */
function SwatchRow({ name, label, options, shown, custom, customShown, onChange, autoNote }: SwatchRowProps): React.JSX.Element {
  const picked = lightColorOf('custom', customShown);
  const chosen = options.find((option) => option.value === shown);
  const named =
    chosen?.value === 'auto' && autoNote !== undefined
      ? `${chosen.label} · ${autoNote}`
      : chosen?.value === 'custom' && picked !== undefined
        ? picked.phrase
        : chosen?.label;
  return (
    <div>
      <div className='mb-1.5 flex items-center justify-between gap-2 text-xs font-medium'>
        <span className='text-muted-foreground'>{label}</span>
        <span data-testid={`generate-param-${name}-value`} className='truncate text-foreground'>
          {named}
        </span>
      </div>
      <div className='flex justify-between'>
        {options.map((option) =>
          option.value === 'custom' && custom !== undefined ? (
            <EmptyImageColorPicker
              key={option.value}
              value={picked?.swatch ?? AUTO_LIGHT_SWATCH}
              onChange={(hex) => onChange({ [name]: 'custom', [custom]: hex })}
              inputTestId={`generate-param-${name}-custom-input`}
              tip={option.label}
              side='bottom'
              align='end'
              trigger={
                <Button
                  type='button'
                  variant={null}
                  size={null}
                  data-testid={`generate-param-${name}-swatch-custom`}
                  data-picked={picked !== undefined}
                  aria-label={option.label}
                  aria-pressed={shown === 'custom'}
                  className={SWATCH}
                >
                  {picked !== undefined ? (
                    <span className={SWATCH_DOT} style={{ background: picked.swatch }} />
                  ) : (
                    <span className='flex h-5 w-5 items-center justify-center rounded-full border border-dashed border-muted-foreground text-muted-foreground'>
                      <Plus className='h-3 w-3' aria-hidden='true' />
                    </span>
                  )}
                </Button>
              }
            />
          ) : (
            <Tip key={option.value} tip={option.label}>
              <Button
                type='button'
                variant={null}
                size={null}
                data-testid={`generate-param-${name}-swatch-${option.value}`}
                aria-label={option.label}
                aria-pressed={shown === option.value}
                onClick={() => onChange({ [name]: option.value })}
                className={SWATCH}
              >
                <span
                  className={SWATCH_DOT}
                  style={{ background: LIGHT_COLORS[String(option.value)]?.swatch ?? AUTO_SWATCH }}
                />
              </Button>
            </Tip>
          ),
        )}
      </div>
    </div>
  );
}

interface TextControlProps {
  name: string;
  label: string;
  held: string;
  onChange: (partial: Record<string, unknown>) => void;
  /** Whether its value breaks a rule, said under it. */
  invalid?: boolean;
}

/** Four lines of the box's text and its padding, where it stops growing and scrolls. */
const TEXT_BOX_MAX_HEIGHT = 'max-h-[78px]';

/**
 * A free-text param, written to the node when the user leaves the box or
 * presses Enter; Shift+Enter starts a new line.
 *
 * One write per edit rather than per key: every write is a canvas undo entry,
 * and a word typed a letter at a time would push out everything else.
 *
 * The box grows with what is written up to four lines; past that the words
 * scroll in a `ScrollArea` around it, the way the document's comment box does.
 * @param root0 - Props.
 * @param root0.name - The param name.
 * @param root0.label - Its name on screen.
 * @param root0.held - What the node holds.
 * @param root0.onChange - Called with the committed text.
 * @param root0.invalid - Whether its value breaks a rule.
 * @returns The row.
 */
function TextControl({ name, label, held, onChange, invalid }: TextControlProps): React.JSX.Element {
  const id = React.useId();
  const commitText = React.useCallback(
    (next: string): void => onChange({ [name]: next }),
    [onChange, name],
  );
  const box = useDraftBox(held, commitText);
  const commitOnEnter = box.onKeyDown;
  const onKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
      // Shift+Enter is the new line; the Enter that confirms an IME word is neither.
      if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
      event.preventDefault();
      commitOnEnter(event);
    },
    [commitOnEnter],
  );
  const field = React.useRef<HTMLTextAreaElement>(null);
  useAutosizeTextarea(field, box.value);
  return (
    <div>
      <label htmlFor={id} className='mb-1.5 block text-xs font-medium text-muted-foreground'>
        {label}
      </label>
      {/* The frame is the scroller's, so it stays still while the words scroll. */}
      <ScrollArea
        scrollbars='vertical'
        className={cn(
          'rounded-chrome border border-border transition-colors focus-within:border-active-border',
          invalid === true && 'border-status-error-foreground focus-within:border-status-error-foreground',
        )}
        viewportClassName={TEXT_BOX_MAX_HEIGHT}
        data-testid={`generate-param-${name}-scroller`}
      >
        <Textarea
          ref={field}
          rows={1}
          autoComplete='off'
          id={id}
          data-testid={`generate-param-${name}-input`}
          {...box}
          onKeyDown={onKeyDown}
          aria-invalid={invalid === true ? true : undefined}
          // 7px above and below a 16px line makes one line 32px tall, as the h-8 number box is.
          className='min-h-0 resize-none overflow-hidden rounded-none border-0 px-3 py-[7px] text-xs focus-visible:border-0 md:text-xs'
        />
      </ScrollArea>
    </div>
  );
}
