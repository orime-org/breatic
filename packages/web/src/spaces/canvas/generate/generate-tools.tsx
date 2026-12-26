// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The pieces every Generate panel's tool row is built from.
 *
 * The panels' tool rows are made of the same two things: a toggle that
 * enters a canvas pick, and a slot that holds a picked source. They differ
 * only in WHICH tools they show — reference is on every row, the video and
 * audio panels add the source slots their mode needs, and the image and video
 * panels add the style area for a model that takes style images — so the
 * tools themselves live here and each panel's row just arranges them.
 */

import { Plus, X, type LucideIcon } from 'lucide-react';
import * as React from 'react';

import { Button } from '@web/components/ui/button';
import { Separator } from '@web/components/ui/separator';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@web/components/ui/tooltip';
import { useTranslation } from '@web/i18n/use-translation';
import { suppressTooltipFocusOpen } from '@web/lib/overlay-focus';
import { STYLE_SLOT } from '@web/spaces/canvas/generate/style-slot';
import { HoverPreview } from '@web/spaces/canvas/nodes/_shared/HoverPreview';
import { useCanvasContext } from '@web/spaces/canvas/canvas-context';
import type { HoverPreviewKind } from '@web/spaces/canvas/nodes/_shared/HoverPreview';
import { PreviewImg } from '@web/components/PreviewImg';

/**
 * The params pill every Generate panel draws in its footer (image, video,
 * audio): one look and one width cap, so the three read as the same control.
 * In a full footer it gives way only once the mode pill has: the settings it
 * summarises (duration, resolution) show nowhere else, and the run button
 * still has to stay inside a narrow panel. Flex shrinks every shrinkable item
 * in proportion; the mode pill's factor is a million times this one, so this
 * pill's share stays under a layout unit (no ellipsis) until the mode pill
 * reaches its minimum and stops, and then this one takes the rest.
 */
export const PARAMS_PILL_CLASS =
  'flex h-8 min-w-0 max-w-[150px] items-center gap-1 rounded-full border border-border bg-background ' +
  'px-2.5 text-xs text-foreground transition-colors hover:bg-accent ' +
  'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

// Shared layout / disabled classes; color + hover applied per-state. The tools
// pass `size={null}` and lay themselves out here (icon over label, two lines) —
// the Button size ladder has no entry for that footprint, and an explicit null
// keeps cva from imposing one.
const TOOL_BASE =
  'flex flex-col items-center gap-1 rounded-overlay border border-border ' +
  'px-2 py-1.5 text-xs ' +
  'transition-colors focus-visible:outline-none focus-visible:ring-1 ' +
  'focus-visible:ring-ring disabled:opacity-50 disabled:cursor-not-allowed';
const TOOL_INACTIVE =
  ' text-muted-foreground enabled:hover:bg-accent enabled:hover:text-accent-foreground';
// Active toggle = the minimap's white fill (ViewportToolbar VtButton), a solid
// `bg-foreground text-background` with NO accent hover — every toggle in the
// panel must read identically (I4, user 2026-07-12). No hover pair is needed
// because no variant is in play: `variant={null}` leaves this fill as the whole
// appearance, so nothing can flip an active toggle to grey mid-hover.
const TOOL_ACTIVE = ' bg-foreground text-background';

/**
 * The line between a tool row's entries and its slots.
 *
 * An entry collects into the reference rail below the row; a slot collects onto
 * itself. Evenly spaced buttons of the same shape read as one set, so the row
 * says where one group ends. All three rows draw it, from here, so the height
 * and the margins cannot drift apart.
 * @param root0 - Component props.
 * @param root0.testId - Stable test id.
 * @returns The divider.
 */
export function ToolRowDivider({ testId }: { testId: string }): React.JSX.Element {
  return (
    <Separator
      orientation='vertical'
      // Not decorative: the two sides are meant to be announced apart, which is
      // the case the component's own docstring names for this flag.
      decorative={false}
      data-testid={testId}
      // Shorter than the buttons, so it reads as a divider between them rather
      // than a further thing standing in the row.
      className='mx-1 h-8'
    />
  );
}

interface ToggleToolProps {
  testId: string;
  label: string;
  /** Hover tooltip describing what the tool does. */
  tip: string;
  Icon: LucideIcon;
  onClick: () => void;
  active: boolean;
}

/**
 * A live toggle tool button (Reference): enters a canvas pick mode and
 * highlights (white fill) while its pick runs, so it reads as a toggle.
 *
 * It takes no disabled flag, and that is a decision about ENTRIES rather than
 * an omission: a toggle only COLLECTS something, and what the active mode
 * cannot use is refused on the row it produced, where the refusal can say why
 * this mode has no use for it (#1952 / #1986). A dark entry cannot say even
 * that — a natively disabled button dispatches no click at all.
 * {@link SlotTool} does take one, on a different axis: a slot HOLDS a value,
 * and the model's declared capability decides whether it can hold one at all.
 * @param root0 - Component props.
 * @param root0.testId - Stable test id.
 * @param root0.label - Visible + a11y label.
 * @param root0.tip - Hover tooltip describing what the tool does.
 * @param root0.Icon - Lucide icon.
 * @param root0.onClick - Enter / exit the pick.
 * @param root0.active - Whether this tool's pick is running (highlighted).
 * @returns The toggle tool button.
 */
export function ToggleTool({
  testId,
  label,
  tip,
  Icon,
  onClick,
  active,
}: ToggleToolProps): React.JSX.Element {
  return (
    <ToolTip tip={tip}>
      <Button
        type='button'
        // Styled by hand (TOOL_BASE plus the active / inactive pair) rather
        // than through a Button variant: `variant={null}` opts out of the cva
        // defaults entirely, so these classes are the whole appearance.
        variant={null}
        size={null}
        data-testid={testId}
        onClick={onClick}
        onFocusCapture={suppressTooltipFocusOpen}
        aria-pressed={active}
        className={TOOL_BASE + (active ? TOOL_ACTIVE : TOOL_INACTIVE)}
      >
        <Icon className='h-4 w-4' aria-hidden='true' />
        {label}
      </Button>
    </ToolTip>
  );
}

/**
 * Wraps a tool button in a hover tooltip carrying its one-line description
 * (user 2026-07-17): the toolbar buttons are icon + short label, so the tip
 * spells out what each pick does. Deliberately NO nested TooltipProvider —
 * the app mounts one provider (App.tsx) whose delayDuration is the
 * calibrated timing every chrome tooltip shares; nesting another here put
 * these tips on their own schedule (user 2026-07-17).
 *
 * One hover surface per element: nothing that carries a hover preview also
 * carries a tip. A slot used to have both and needed a mechanism to keep them
 * from colliding — see the note on SlotTool's preview for why that mechanism
 * could not hold (#1946).
 * @param root0 - Component props.
 * @param root0.tip - The tooltip text.
 * @param root0.dir - `auto` when it is a name or begins with one.
 * @param root0.children - The button the tooltip describes.
 * @returns The tooltip-wrapped button.
 */
export function ToolTip({
  tip,
  dir,
  children,
}: {
  tip: string;
  dir?: 'auto';
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side='top' dir={dir}>{tip}</TooltipContent>
    </Tooltip>
  );
}

/**
 * What a slot holds, or `undefined` when it holds nothing.
 *
 * One object rather than a `filled` flag beside a `thumbnail`: those two could
 * disagree (a thumbnail with nothing filled), and the filled state needs all
 * three facts together — the form decides what the preview renders, the asset
 * is what the preview plays, and the thumbnail is what the button paints.
 */
export interface SlotPick {
  /** Which form of asset the slot holds — the form the hover preview renders. */
  kind: HoverPreviewKind;
  /** The asset itself — what the hover preview plays or shows. */
  url: string;
  /**
   * The picture to paint over the button, when this asset has one. Audio never
   * does, and a video only does once it has a cover (#1821), which is why the
   * button cannot read fullness off this field.
   */
  thumbnail?: string;
}

interface SlotToolProps {
  /** Stable test id for the slot button. */
  testId: string;
  /** Stable test id for the thumbnail image. */
  thumbnailTestId: string;
  /** Stable test id for the ✕ clear badge. */
  clearTestId: string;
  /** The icon shown while the slot is empty — what the slot WANTS. */
  Icon: LucideIcon;
  /** Enter the pick (empty slot), or re-enter to REPLACE (filled slot). */
  onPick: () => void;
  /** Whether this slot's pick is running — highlights the button. */
  active: boolean;
  /** What the slot holds, or undefined when it holds nothing. */
  pick?: SlotPick;
  /** Clear the picked image (the ✕ badge). */
  onClear: () => void;
  /** Disable picking — the active model / mode takes no such source. */
  disabled: boolean;
  /** Localized ✕ aria-label. */
  clearLabel: string;
  /** Localized tool label ("First frame"). */
  label: string;
  /** One line saying what to go pick — the hover card's hint while empty. */
  tip: string;
}

/**
 * A slot tool (#1896 first frame, #1918 driving video): an icon +
 * label button while empty (click enters the pick); once the slot holds a pick
 * WITH A PICTURE, that picture COVERS the button as an absolute overlay while
 * the original icon + label keep laying out invisibly underneath — so the
 * button footprint is IDENTICAL in both states, in every locale, and picking
 * never shifts the toolbar (user 2026-07-16).
 *
 * A pick with no picture (audio by nature, a video before it has a cover)
 * covers nothing: the button keeps its own icon and label and turns its border
 * to the active colour. What was there before was the asset NODE's icon
 * standing in for the missing picture (#1946), and it cost more than it paid —
 * that icon follows the pick's form, the form is what the slot `accepts`, so
 * every slot on a row accepting audio drew the same note over the one word
 * that told them apart (user 2026-09-06).
 *
 * Clicking a filled one-file slot re-enters the pick (the next selection
 * REPLACES the copy); in a slot holding several, clicking starts a pick in
 * which each canvas click adds one more (or ends a running one), and starts
 * nothing once the slot is full. A ✕ badge at the top end corner clears it; the ✕ is a SIBLING button
 * positioned over the corner — never nested inside the main button
 * (button-in-button reparents silently). The ✕ stays active even when picking
 * is gated off, so a stale copy can always be removed. The filled button keeps
 * its accessible name via aria-label (the covered label is hidden from the a11y
 * tree), and a running pick shows as a foreground ring (the white-fill active
 * style would hide behind the image).
 *
 * A slot hovers into the shared `HoverPreview` (#1622) the reference rail, the
 * prompt chips, the history rows and the activity feed already use — ONE hover
 * surface, whatever the slot holds. Filled, it plays the audio or video and
 * shows the image large. Empty, the same card carries `tip` as its hint, which
 * is what says WHAT to pick. Focus never opens it: a slot is a pick trigger and
 * the canvas hands focus back to it when a pick ends (#1946).
 * @param root0 - Component props.
 * @param root0.testId - Stable test id for the slot button.
 * @param root0.thumbnailTestId - Stable test id for the thumbnail image.
 * @param root0.clearTestId - Stable test id for the ✕ clear badge.
 * @param root0.Icon - The icon shown while the slot is empty — what it WANTS.
 * @param root0.onPick - Enter / exit the pick.
 * @param root0.active - Whether this slot's pick is running.
 * @param root0.pick - What the slot holds, or undefined when it holds nothing.
 * @param root0.onClear - Clear the pick.
 * @param root0.disabled - Whether picking is unavailable.
 * @param root0.clearLabel - Localized ✕ aria-label.
 * @param root0.label - Localized tool label.
 * @param root0.tip - One line saying what to go pick (the empty state's hint).
 * @returns The slot tool.
 */
export function SlotTool({
  testId,
  thumbnailTestId,
  clearTestId,
  Icon,
  onPick,
  active,
  pick,
  onClear,
  disabled,
  clearLabel,
  label,
  tip,
}: SlotToolProps): React.JSX.Element {
  // The picture to paint over the button, when the pick has one. Audio never
  // does and a coverless video does not either, and what covers the button has
  // to carry more than the label it covers: a stand-in icon for the node's form
  // says only what the slot's own `accepts` already said, so three audio slots
  // side by side all became the same note and lost the one word telling them
  // apart (measured 2026-09-06). With none, the button keeps its name and says
  // it is full through its border.
  const painting = pick?.thumbnail;
  // A disabled button dispatches no pointerenter and takes no focus, so both of
  // the HoverCard's open paths are dead — declaring anything to show there
  // promises something the user can never get (a slot the active model or
  // mode takes no source for).
  const hoverable = !disabled;
  const { projectId } = useCanvasContext();
  const button = (
    <Button
      type='button'
      // Hand-styled like ToggleTool, and for the same reason.
      variant={null}
      size={null}
      data-testid={testId}
      aria-label={label}
      onClick={onPick}
      // A slot is a pick TRIGGER, and ending a pick hands focus back to it by
      // testId (CanvasSpace `onExitPick` over PICK_PURPOSE_UI) — from Escape
      // and from the banner's Exit button. Radix HoverCard opens on focus and
      // closes only on pointer-leave or blur, so without this the card would
      // sit over the canvas after every exit with the pointer nowhere near it.
      // The card is a pointer affordance; `aria-label` is what carries this
      // button's meaning to a screen reader.
      onFocusCapture={suppressTooltipFocusOpen}
      disabled={disabled}
      aria-pressed={active}
      className={
        'relative overflow-hidden ' +
        TOOL_BASE +
        (active ? TOOL_ACTIVE : TOOL_INACTIVE) +
        // Full but with nothing painted over it: the border is what says so,
        // the one the input boxes light up with.
        (pick && painting === undefined ? ' border-active-border' : '') +
        (active && pick ? ' ring-1 ring-foreground' : '')
      }
    >
      {/* The icon + label always lay out (invisible when covered) so the
          button's intrinsic size never changes between states. */}
      <Icon
        className={'h-4 w-4' + (painting === undefined ? '' : ' invisible')}
        aria-hidden='true'
      />
      <bdi className={painting === undefined ? undefined : 'invisible'}>
        {label}
      </bdi>
      {painting === undefined ? null : (
        <PreviewImg
          src={painting}
          alt=''
          data-testid={thumbnailTestId}
          className='absolute inset-0 h-full w-full object-cover'
        />
      )}
    </Button>
  );
  return (
    <div className='relative'>
      {/* ONE hover surface, whatever the slot holds — the shape the reference
          rail and the prompt chips already have. A slot briefly had two, a
          preview for the filled state and a tooltip for the empty one, which
          left this element hosting two overlays that had to take turns. Both
          ways of arranging that turn-taking failed: swapping the components
          remounts the button and drops keyboard focus to <body>, and keeping
          both mounted while forcing the tooltip shut let Radix write an open
          state the tooltip could no longer clear, so clearing the slot popped
          a tip onto the canvas with the pointer nowhere near it (#1946). */}
      <HoverPreview
        // `kind` is inert without a `src`, which is what the empty state
        // passes — it shows the hint below instead.
        kind={pick?.kind ?? 'image'}
        src={hoverable ? pick?.url : undefined}
        // A poster is a still, so only a video has use for one; an image's
        // thumbnail IS its asset and audio has neither.
        poster={hoverable && pick?.kind === 'video' ? pick.thumbnail : undefined}
        projectId={projectId}
        // What an empty slot needs said is which asset to go pick. It travels
        // as the card's hint, the same prop the rail uses to say what an empty
        // reference is waiting for.
        emptyHint={hoverable && pick === undefined ? tip : undefined}
        followCanvas
      >
        {button}
      </HoverPreview>
      {pick ? (
        <Button
          type='button'
          variant={null}
          size={null}
          data-testid={clearTestId}
          aria-label={clearLabel}
          onClick={onClear}
          // The badge draws 16px; the pseudo-element widens what takes clicks
          // to 24x24, the minimum target size (WCAG 2.2 SC 2.5.8). Its inset
          // counts from inside the 1px border: 14 + 2 * 5 = 24. The badge sits
          // inside its own tile's corner, so that area ends inside the row gap
          // and never takes a click meant for the tile beside it.
          className='absolute inset-e-0.5 top-0.5 z-10 flex h-4 w-4 after:absolute after:-inset-[5px] items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
        >
          <X className='h-2.5 w-2.5' aria-hidden='true' />
        </Button>
      ) : null}
    </div>
  );
}

/** What the style area draws and how it reports back. */
export interface StyleAreaProps {
  /** Test id of the divider in front of the area; each row names its own. */
  dividerTestId: string;
  /** How many style images the model takes, or undefined when it takes none. */
  cap: number | undefined;
  /** The node's style images, in pick order; the first `cap` are drawn. */
  images: readonly string[];
  /** Enter / exit the style pick, which adds one image per click. */
  onPick: () => void;
  /** Whether the style pick is running. */
  active: boolean;
  /** Take one style image out. */
  onRemove: (url: string) => void;
}

/**
 * The handler the add place's ✕ gets: it holds nothing to clear.
 */
const NOTHING = (): void => {};

/**
 * The style area of a Generate tool row (inner#826, inner#828): a divider,
 * one thumbnail per held image with its own ✕, and while there is room an
 * add place — a palette over "Style" while empty, a plus over n/cap once one
 * is held. Nothing at all for a model that takes no style images.
 * @param root0 - Component props.
 * @param root0.dividerTestId - Test id of the divider.
 * @param root0.cap - How many style images the model takes.
 * @param root0.images - The node's style images, in pick order.
 * @param root0.onPick - Enter / exit the style pick.
 * @param root0.active - Whether the style pick is running.
 * @param root0.onRemove - Take one style image out.
 * @returns The area, or null when the model takes no style images.
 */
export function StyleArea({
  dividerTestId,
  cap,
  images,
  onPick,
  active,
  onRemove,
}: StyleAreaProps): React.JSX.Element | null {
  const t = useTranslation();
  if (cap === undefined) return null;
  const spec = STYLE_SLOT;
  const shown = images.slice(0, cap);
  return (
    <>
      <ToolRowDivider testId={dividerTestId} />
      {shown.map((url, i) => (
        <SlotTool
          key={url}
          testId={`${spec.testId}-item-${i}`}
          thumbnailTestId={`${spec.thumbnailTestId}-${i}`}
          clearTestId={`${spec.clearTestId}-${i}`}
          Icon={spec.Icon}
          onPick={onPick}
          // A running pick adds an image and replaces none, so only the
          // extra place shows it.
          active={false}
          pick={{ kind: 'image', url, thumbnail: url }}
          onClear={() => onRemove(url)}
          disabled={false}
          clearLabel={t(spec.clearLabelKey)}
          label={t(spec.labelKey)}
          tip={t(spec.tipKey)}
        />
      ))}
      {shown.length < cap && (
        <SlotTool
          testId={spec.testId}
          thumbnailTestId={spec.thumbnailTestId}
          clearTestId={spec.clearTestId}
          Icon={shown.length === 0 ? spec.Icon : Plus}
          onPick={onPick}
          active={active}
          pick={undefined}
          onClear={NOTHING}
          disabled={false}
          clearLabel={t(spec.clearLabelKey)}
          label={shown.length === 0 ? t(spec.labelKey) : `${shown.length}/${cap}`}
          tip={t(spec.tipKey)}
        />
      )}
    </>
  );
}
