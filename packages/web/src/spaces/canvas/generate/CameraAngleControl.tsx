// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { RotateCcw } from 'lucide-react';
import * as React from 'react';

import {
  getLocale,
  nearestCameraAngle,
  stepCameraAngle,
  type CameraAngle,
  type CameraAngleAxis,
  type ParamDescriptor,
} from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { useTranslation } from '@web/i18n/use-translation';
import { corsUrl } from '@web/lib/cors-url';
import { cn } from '@web/lib/utils';
import { CAMERA_SPHERE, type AngleParams, type AngleSphere } from '@web/spaces/canvas/generate/angle-spheres';
import type { CameraAngleSphereProps, LightTint } from '@web/spaces/canvas/generate/camera-angle-sphere-props';
import { cameraAngleNames, optionLabel, rangeStops } from '@web/spaces/canvas/generate/model-controls';
import { ParamSliderRow, type SliderStop, zeroOriginOf } from '@web/spaces/canvas/generate/ParamSliderRow';
import { useSphereColors } from '@web/spaces/canvas/generate/use-sphere-colors';

/** How far one wheel gesture has to scroll before the distance moves a step. */
const WHEEL_STEP_DELTA = 40;

/** How long the wheel has to stay still before a gesture counts as over, in ms. */
const WHEEL_SETTLE_MS = 150;

/** The azimuths named under the slider; the other four are named in the title. */
const NAMED_AZIMUTHS: readonly number[] = [0, 90, 180, 270];

/** The keys that move the camera, and the axis and direction each steps. */
const KEY_STEPS: Readonly<Record<string, readonly [CameraAngleAxis, 1 | -1]>> = {
  ArrowRight: ['azimuth', 1],
  ArrowLeft: ['azimuth', -1],
  ArrowUp: ['elevation', 1],
  ArrowDown: ['elevation', -1],
  '+': ['distance', -1],
  '=': ['distance', -1],
  '-': ['distance', 1],
};

/**
 * The one gesture in progress and the pose it shows, or null between
 * gestures. One value, so two gestures cannot be in progress at once; a new
 * input takes over from whichever is (design §6).
 */
type Gesture = { kind: 'drag' | 'key' | 'slider'; pose: CameraAngle } | null;


/**
 * Says the 3D view could not load, in the sphere's place.
 * @returns The notice.
 */
function SphereUnavailable(): React.JSX.Element {
  const t = useTranslation();
  return (
    <div
      data-testid='generate-camera-angle-unavailable'
      className='flex h-full w-full items-center justify-center p-3 text-center text-xs text-muted-foreground'
    >
      {t('canvas.generatePanel.cameraAngle.loadFailed')}
    </div>
  );
}

// The sphere carries three.js, so it is fetched only when this control first
// draws. A chunk that cannot be fetched (a tab left open across a deploy) says
// so in the sphere's place; nothing reloads the tab.
const LazySphere = React.lazy(
  (): Promise<{ default: React.ComponentType<CameraAngleSphereProps> }> =>
    import('@web/spaces/canvas/generate/CameraAngleSphere').catch(() => ({ default: SphereUnavailable })),
);

interface CameraAngleControlProps {
  /** Which sphere this is: its grid, axes, reset pose and name. The camera's when absent. */
  sphere?: AngleSphere;
  /** The params the pose is written to, one per axis the sphere sets. */
  params: AngleParams;
  /** The model's params, whose `value_labels` name each step. */
  specs: Readonly<Record<string, ParamDescriptor>>;
  /** What the node holds, by param name. */
  value: Readonly<Record<string, unknown>>;
  /** Called with every param of the pose at once, once per gesture. */
  onChange: (partial: Record<string, unknown>) => void;
  /** The first image the model is sent, which sits on the card; absent for a plain card. */
  subjectUrl: string | undefined;
  /** The light a light sphere shines in (inner#1304). */
  tint?: LightTint;
}

/**
 * The pose the node holds, read off its params.
 * @param sphere - The sphere.
 * @param params - The param names.
 * @param value - What the node holds.
 * @returns The pose, each axis falling back to the sphere's reset pose when unset.
 */
function storedPose(sphere: AngleSphere, params: AngleParams, value: Readonly<Record<string, unknown>>): CameraAngle {
  /**
   * One axis's number, or the reset pose's.
   * @param axis - The axis.
   * @returns The value.
   */
  const read = (axis: CameraAngleAxis): number => {
    const name = params[axis];
    const v = name === undefined ? undefined : value[name];
    return typeof v === 'number' ? v : sphere.reset[axis];
  };
  return nearestCameraAngle({ azimuth: read('azimuth'), elevation: read('elevation'), distance: read('distance') }, sphere.grid);
}

/**
 * Whether two poses are the same.
 * @param a - One pose.
 * @param b - The other.
 * @returns True when every axis matches.
 */
function samePose(a: CameraAngle, b: CameraAngle): boolean {
  return a.azimuth === b.azimuth && a.elevation === b.elevation && a.distance === b.distance;
}

/**
 * Whether the user asked for less motion.
 * @returns True under prefers-reduced-motion.
 */
function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

/**
 * One camera pose — azimuth, elevation and distance — set on a 3D sphere or
 * on three sliders under it (inner#830, design §5.2).
 *
 * One gesture is in progress at a time (a sphere drag, a held key or a
 * dragged slider) and the pose it shows is the pose on screen; otherwise the
 * stored pose is. Every change ends in one `commit`, which writes all three
 * params from the pose on screen plus the change, and nothing when that is
 * what the node already holds. A new gesture starts from the pose on screen.
 * A wheel step is written as it is taken, or, during a gesture, folded into
 * it and written when it ends; the rest of that wheel gesture moves nothing
 * until the wheel has been still for a moment (design §6).
 * @param root0 - Props.
 * @param root0.sphere - Which sphere: the camera's when absent.
 * @param root0.params - The param names, one per axis the sphere sets.
 * @param root0.specs - The model's params.
 * @param root0.value - What the node holds.
 * @param root0.onChange - Called with every param of the pose.
 * @param root0.subjectUrl - The picture on the card.
 * @param root0.tint - The light a light sphere shines in.
 * @returns The control.
 */
export function CameraAngleControl({
  sphere = CAMERA_SPHERE,
  params,
  specs,
  value,
  onChange,
  subjectUrl,
  tint,
}: CameraAngleControlProps): React.JSX.Element {
  const t = useTranslation();
  const colors = useSphereColors();
  const { grid, axes } = sphere;
  const hasDistance = axes.includes('distance');
  const stored = storedPose(sphere, params, value);
  const [gesture, setGesture] = React.useState<Gesture>(null);
  const [unavailable, setUnavailable] = React.useState(false);
  const groupRef = React.useRef<HTMLDivElement>(null);

  // Read inside callbacks that outlive the render they were made in. The
  // gesture is kept here as it changes, so an event that lands before the last
  // one has rendered still starts from the pose on screen.
  const live = React.useRef({ stored, gesture: null as Gesture });
  live.current.stored = stored;
  const wheel = React.useRef<{ sum: number; moved: boolean; timer: ReturnType<typeof setTimeout> | undefined }>({
    sum: 0,
    moved: false,
    timer: undefined,
  });

  React.useEffect(() => {
    const steps = wheel.current;
    return () => clearTimeout(steps.timer);
  }, []);

  /**
   * Begin, move or end the gesture in progress.
   * @param next - The gesture now in progress, or null for none.
   */
  const track = React.useCallback((next: Gesture): void => {
    live.current.gesture = next;
    setGesture(next);
  }, []);

  /**
   * The pose on screen: the gesture's, else the stored one.
   * @returns The pose.
   */
  const onScreen = React.useCallback(
    (): CameraAngle => live.current.gesture?.pose ?? live.current.stored,
    [],
  );

  const commit = React.useCallback(
    (change: Partial<CameraAngle>): void => {
      const next = nearestCameraAngle({ ...onScreen(), ...change }, grid);
      track(null);
      if (samePose(next, live.current.stored)) return;
      // The written pose is the one on screen from here on; the next render
      // replaces it with what the node holds. Another input handled in this
      // same event (a blur flush, then a slider press) starts from it.
      live.current.stored = next;
      onChange(Object.fromEntries(axes.map((axis) => [params[axis], next[axis]])));
    },
    [onChange, params, onScreen, track, grid, axes],
  );

  const onDragStart = React.useCallback((): void => {
    track({ kind: 'drag', pose: onScreen() });
  }, [onScreen, track]);
  const onDrag = React.useCallback(
    (pose: CameraAngle): void => {
      const current = live.current.gesture;
      if (current?.kind !== 'drag') return;
      // Straight overhead every azimuth meets in one point, so the light keeps the side it came from.
      const overhead = nearestCameraAngle(pose, grid).elevation >= 90;
      const azimuth = overhead ? current.pose.azimuth : pose.azimuth;
      track({ ...current, pose: { ...current.pose, azimuth, elevation: pose.elevation } });
    },
    [track, grid],
  );
  const onDragEnd = React.useCallback((): void => {
    if (live.current.gesture?.kind === 'drag') commit({});
  }, [commit]);
  const onUnavailable = React.useCallback((): void => setUnavailable(true), []);

  React.useEffect(() => {
    const el = groupRef.current;
    if (!el || !hasDistance) return;
    /**
     * One wheel event: the page never scrolls or zooms under the sphere, and a
     * gesture moves the distance at most one step.
     * @param event - The wheel event.
     */
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const steps = wheel.current;
      clearTimeout(steps.timer);
      if (!steps.moved) {
        steps.sum += event.deltaY;
        if (Math.abs(steps.sum) >= WHEEL_STEP_DELTA) {
          steps.moved = true;
          const next = stepCameraAngle(onScreen(), 'distance', steps.sum > 0 ? 1 : -1, grid);
          const current = live.current.gesture;
          // A gesture in progress carries the step and writes it when it ends.
          if (current) track({ ...current, pose: next });
          else commit({ distance: next.distance });
        }
      }
      // The rest of this wheel gesture, a trackpad's momentum included, moves
      // nothing more until the wheel has been still for a moment. Only this
      // listener and its timer touch this record.
      steps.timer = setTimeout(() => {
        steps.sum = 0;
        steps.moved = false;
        steps.timer = undefined;
      }, WHEEL_SETTLE_MS);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [commit, onScreen, track, hasDistance, grid]);

  // A press writes one step; each repeat of a held key moves the picture, and
  // letting go of a camera key (or the sphere losing focus) writes where the
  // repeats reached, as a held slider key does.
  const endHeldKey = React.useCallback((): void => {
    if (live.current.gesture?.kind === 'key') commit({});
  }, [commit]);
  const onKeyDown = React.useCallback(
    (event: React.KeyboardEvent): void => {
      if (event.target !== event.currentTarget) return;
      // A chord with Cmd, Ctrl or Alt is the browser's or the system's (zoom,
      // history); Shift stays, since '+' needs it. A hold ends here first:
      // macOS sends no keyup for a key let go while Cmd is down.
      if (event.metaKey || event.ctrlKey || event.altKey) {
        endHeldKey();
        return;
      }
      const hit = KEY_STEPS[event.key];
      if (!hit || !axes.includes(hit[0])) return;
      event.preventDefault();
      if (live.current.gesture?.kind === 'drag') return;
      const next = stepCameraAngle(onScreen(), hit[0], hit[1], grid);
      if (event.repeat) track({ kind: 'key', pose: next });
      else commit(next);
    },
    [commit, endHeldKey, onScreen, track, axes, grid],
  );
  const onKeyUp = React.useCallback(
    (event: React.KeyboardEvent): void => {
      if (KEY_STEPS[event.key]) endHeldKey();
    },
    [endHeldKey],
  );

  const onSlider = React.useCallback(
    (partial: Record<string, number>): void => {
      const [[name, v] = []] = Object.entries(partial);
      if (name === undefined || v === undefined) return;
      const axis = axes.find((a) => params[a] === name);
      if (!axis) return;
      // A slider's late write (a held key flushed on blur) belongs to a
      // gesture the sphere drag has already taken over from.
      if (live.current.gesture?.kind === 'drag') return;
      commit({ [axis]: v });
    },
    [commit, params, axes],
  );
  /**
   * A slider moved without writing: the picture follows that axis.
   * @param axis - The slider's axis.
   * @param v - Where its thumb is.
   */
  const onSliderDraft = React.useCallback(
    (axis: CameraAngleAxis, v: number): void => {
      if (live.current.gesture?.kind === 'drag') return;
      track({ kind: 'slider', pose: { ...onScreen(), [axis]: v } });
    },
    [onScreen, track],
  );
  const onAzimuthDraft = React.useCallback((v: number) => onSliderDraft('azimuth', v), [onSliderDraft]);
  const onElevationDraft = React.useCallback((v: number) => onSliderDraft('elevation', v), [onSliderDraft]);
  const onDistanceDraft = React.useCallback((v: number) => onSliderDraft('distance', v), [onSliderDraft]);
  // A slider gesture that wrote nothing of its own (dragged back to where it
  // began) still writes what was folded into it, such as a wheel step.
  const onSliderDraftEnd = React.useCallback((): void => {
    if (live.current.gesture?.kind === 'slider') commit({});
  }, [commit]);

  const shown: CameraAngle = gesture?.pose ?? stored;
  const { azimuth: shownAzimuth, elevation: shownElevation, distance: shownDistance } = shown;
  const spherePose = React.useMemo(
    () => ({ azimuth: shownAzimuth, elevation: shownElevation, distance: shownDistance }),
    [shownAzimuth, shownElevation, shownDistance],
  );
  const named = nearestCameraAngle(spherePose, grid);
  const poseWords = cameraAngleNames(specs, params, named, grid);
  // The sliders show the pose on screen; a dragged slider's own thumb wins
  // inside ParamSliderRow.
  const shownOnSliders = gesture ? named : undefined;

  // Value names read the active locale, so both memos are rebuilt when it changes.
  const locale = getLocale();
  // The named steps under each slider: four sides for the azimuth, every step otherwise.
  const stops = React.useMemo(
    (): Record<CameraAngleAxis, SliderStop[]> => ({
      azimuth: rangeStops(specs[params.azimuth] ?? {}).filter((s) => NAMED_AZIMUTHS.includes(s.value)),
      elevation: rangeStops(specs[params.elevation] ?? {}),
      distance: params.distance === undefined ? [] : rangeStops(specs[params.distance] ?? {}),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the value names read the active locale, so the list is rebuilt when it changes
    [specs, params, locale],
  );
  const onReset = React.useCallback((): void => commit(sphere.reset), [commit, sphere]);
  // How each slider's value reads beside its name: an angle by degrees and the step's name, the distance by name.
  const formats = React.useMemo(
    (): Record<CameraAngleAxis, (v: number) => React.ReactNode> => ({
      azimuth: (v) => <><bdi>{`${v}°`}</bdi> {optionLabel(specs[params.azimuth] ?? {}, v)}</>,
      elevation: (v) => <><bdi>{`${v}°`}</bdi> {optionLabel(specs[params.elevation] ?? {}, v)}</>,
      distance: (v) => (params.distance === undefined ? String(v) : optionLabel(specs[params.distance] ?? {}, v)),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the value names read the active locale, so the list is rebuilt when it changes
    [specs, params, locale],
  );
  const drafts: Record<CameraAngleAxis, (v: number) => void> = {
    azimuth: onAzimuthDraft,
    elevation: onElevationDraft,
    distance: onDistanceDraft,
  };

  // The camera's sphere sits beside its three sliders; the light's sits above
  // its two, in the relight panel's first column (inner#1304).
  const beside = sphere.marker === 'camera';
  const heading = (
    <div className='mb-1.5 flex items-center justify-between gap-2 text-xs font-medium'>
      <span className='shrink-0 whitespace-nowrap text-muted-foreground'>{t(sphere.titleKey)}</span>
      <span data-testid='generate-camera-angle-pose' className='text-end text-foreground'>
        {poseWords.map((word, index) => (
          // A long pose breaks between its words, never inside one (inner#2466).
          <React.Fragment key={word}>
            {index > 0 && ' · '}
            <span className='whitespace-nowrap'>{word}</span>
          </React.Fragment>
        ))}
      </span>
    </div>
  );
  const pictured = (
    <>
      {/* `application` is the ARIA role for a widget that draws itself and
          takes the keyboard over, as this one does: the arrow keys and +/-
          move the camera. There is no standard role for a pose picked on a
          sphere, and the lint rules' allow-lists cover only the built-in
          interactive roles; the same reasoning as the crop region in
          `ImageCropDialog.tsx`. It is focusable, labelled, keyboard-operable
          and shows a focus ring. */}
      {/* eslint-disable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex */}
      <div
        ref={groupRef}
        role='application'
        tabIndex={0}
        aria-label={t(sphere.titleKey)}
        data-testid='generate-camera-angle'
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        onBlur={endHeldKey}
        className={cn(
          'relative w-full touch-none overflow-hidden rounded-chrome border border-border bg-muted outline-none',
          // Beside its sliders the sphere fills their height; above them it keeps 4:3.
          beside ? 'min-h-0 flex-1' : 'aspect-[4/3]',
          'focus-visible:ring-1 focus-visible:ring-ring',
        )}
      >
        {unavailable ? (
          <SphereUnavailable />
        ) : (
          <React.Suspense fallback={null}>
            <LazySphere
              pose={spherePose}
              grid={grid}
              marker={sphere.marker}
              subjectUrl={subjectUrl === undefined ? undefined : corsUrl(subjectUrl)}
              colors={colors}
              {...(tint !== undefined && { tint })}
              animate={!prefersReducedMotion()}
              onDragStart={onDragStart}
              onDrag={onDrag}
              onDragEnd={onDragEnd}
              onUnavailable={onUnavailable}
            />
          </React.Suspense>
        )}
        <Button
          type='button'
          variant='outline'
          size='compact'
          data-testid='generate-camera-angle-reset'
          onClick={onReset}
          className='absolute inset-e-1.5 top-1.5 gap-1 text-2xs'
        >
          <RotateCcw className='h-3 w-3' aria-hidden='true' />
          {t('canvas.generatePanel.cameraAngle.reset')}
        </Button>
      </div>
      {/* eslint-enable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex */}
    </>
  );
  const sliders = (
    <>
      {axes.map((axis) => {
        const name = params[axis];
        if (name === undefined) return null;
        const steps = grid[axis];
        return (
          <ParamSliderRow
            key={axis}
            name={name}
            label={t(`canvas.generatePanel.param.${name}`)}
            min={steps[0] ?? 0}
            max={steps[steps.length - 1] ?? 0}
            step={(steps[1] ?? 1) - (steps[0] ?? 0)}
            stops={stops[axis]}
            origin={zeroOriginOf(steps[0] ?? 0, steps[steps.length - 1] ?? 0)}
            value={stored[axis]}
            draft={shownOnSliders?.[axis]}
            onDraft={drafts[axis]}
            onDraftEnd={onSliderDraftEnd}
            format={formats[axis]}
            onChange={onSlider}
            testIdPrefix='generate-param'
            className={undefined}
          />
        );
      })}
    </>
  );
  // Beside, the pose line spans both columns so it reads whole, and the
  // sliders take a little more than half so their step names stay apart.
  return beside ? (
    <div data-testid='generate-camera-angle-control' data-layout='beside'>
      {heading}
      <div className='grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] gap-5'>
        <div className='flex flex-col'>{pictured}</div>
        <div className='flex flex-col justify-between gap-3'>{sliders}</div>
      </div>
    </div>
  ) : (
    <div data-testid='generate-camera-angle-control' data-layout='stack' className='flex flex-col gap-3'>
      <div>
        {heading}
        {pictured}
      </div>
      {/* Each row's 24px step words already leave room under them. */}
      <div className='flex flex-col'>{sliders}</div>
    </div>
  );
}
