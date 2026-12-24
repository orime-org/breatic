// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The record panel (inner#1697): opened from an audio node's menu, it records
 * the microphone, plays the recording back and puts it into the node when the
 * user presses Use. What it does is `recording-controller.ts`, which goes on while this
 * panel is not drawn; here is what each state looks like.
 */

import { Loader2, Mic, MicOff, Pause, Play, RotateCcw, Square } from 'lucide-react';
import * as React from 'react';
import { useStore } from 'zustand';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@web/components/ui/alert-dialog';
import { Button } from '@web/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@web/components/ui/select';
import { Slider } from '@web/components/ui/slider';
import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { useTranslation } from '@web/i18n/use-translation';
import { getDesktopBridge } from '@web/lib/desktop-bridge';
import { cn } from '@web/lib/utils';
import { CanvasPanel } from '@web/spaces/canvas/_shared/CanvasPanel';
import { NodePanelMount } from '@web/spaces/canvas/_shared/NodePanelMount';
import { useCanvasContext, useCanvasSession, useCanvasSessionStore } from '@web/spaces/canvas/canvas-context';
import { ParamToggleRow } from '@web/spaces/canvas/generate/ParamToggleRow';
import { useFollowCanvasViewport } from '@web/spaces/canvas/generate/use-follow-canvas-viewport';
import { formatSeconds } from '@web/spaces/canvas/lib/duration';
import { AudioWaveform } from '@web/spaces/canvas/mini-tool/AudioWaveform';
import { useMediaPlayer } from '@web/spaces/canvas/nodes/_shared/use-media-player';
import { LiveWaveform } from '@web/spaces/canvas/record/LiveWaveform';
import type { Microphone } from '@web/spaces/canvas/record/recorder';
import { recordingControllerOf, type RecordingController } from '@web/spaces/canvas/record/recording-controller';
import type { RecordingFailure } from '@web/spaces/canvas/record/recording-machine';
import type { RecordingTake } from '@web/spaces/canvas/record/wav-take';
import { useEscapeOnPanel } from '@web/spaces/canvas/use-escape-in-space';
import { useCurrentUserStore } from '@web/stores/current-user';

type Translate = ReturnType<typeof useTranslation>;

/** The box the wave, the countdown and the wait share, so the panel keeps its height between them. */
const WAVE_BOX = 'relative h-14 overflow-hidden rounded-content-sm bg-muted';
const FOOTER_BUTTON = 'px-3 text-xs';

/**
 * Keep the second click of a double click from the button that has taken the
 * pressed one's place: Use stands where Stop was.
 * @param event - The click.
 */
function ignoreSecondClick(event: React.MouseEvent): void {
  if (event.detail > 1) event.stopPropagation();
}

/**
 * How to let this app use the microphone, where the user is.
 * @param t - The translator.
 * @returns The instructions.
 */
function deniedBody(t: Translate): string {
  const bridge = getDesktopBridge();
  if (bridge === null) return t('canvas.record.deniedWeb');
  const product = bridge.productName ?? 'Breatic';
  if (bridge.platform === 'darwin') return t('canvas.record.deniedMac', { product });
  return bridge.platform === 'win32' ? t('canvas.record.deniedWindows') : t('canvas.record.deniedLinux', { product });
}

/**
 * Why recording is not possible now, and what to do about it.
 * @param root0 - Component props.
 * @param root0.reason - Why.
 * @returns The block.
 */
function Blocked({ reason }: { reason: RecordingFailure }): React.JSX.Element {
  const t = useTranslation();
  return (
    <div className='flex gap-2.5 rounded-content-sm bg-muted p-3'>
      <MicOff className='mt-0.5 size-4 shrink-0 text-muted-foreground' aria-hidden='true' />
      <div className='min-w-0'>
        <p className='text-sm font-medium'>{t(`canvas.record.${reason}Title`)}</p>
        <p className='mt-1 text-xs text-muted-foreground [word-break:auto-phrase]'>{reason === 'denied' ? deniedBody(t) : t(`canvas.record.${reason}Body`)}</p>
      </div>
    </div>
  );
}

interface MicrophonePickerProps {
  microphones: readonly Microphone[];
  value: string | null;
  /** What the browser calls the open one, whose entry may by now name another; empty when it does not say. */
  openName: string;
  disabled: boolean;
  onPick: (micId: string) => void;
}

/**
 * The microphone in use, and the others to pick from.
 * @param root0 - Component props.
 * @param root0.microphones - The microphones there are.
 * @param root0.value - The one in use, or the one asked for while none is open.
 * @param root0.openName - The open one's own name.
 * @param root0.disabled - Whether it cannot be changed now.
 * @param root0.onPick - Use another one.
 * @returns The picker.
 */
const MicrophonePicker = React.memo(function MicrophonePicker({ microphones, value, openName, disabled, onPick }: MicrophonePickerProps): React.JSX.Element {
  const t = useTranslation();
  const [open, setOpen] = React.useState(false);
  useFollowCanvasViewport(open);
  /**
   * A microphone's name; one the browser does not name is numbered.
   * @param at - Its place in the list.
   * @returns The name.
   */
  const nameOf = (at: number): string => microphones[at]?.label || t('canvas.record.microphoneNumber', { number: at + 1 });
  const current = microphones.findIndex((microphone) => microphone.id === value);
  return (
    <Select value={microphones[current]?.id ?? ''} disabled={disabled} onValueChange={onPick} onOpenChange={setOpen}>
      <SelectTrigger data-testid='record-microphone' aria-label={t('canvas.record.microphone')} className='h-8 gap-2 px-2 text-start text-xs data-[placeholder]:text-muted-foreground'>
        <Mic className='size-3.5 shrink-0 text-muted-foreground' aria-hidden='true' />
        <span dir='auto' className='min-w-0 flex-1 truncate'>
          <SelectValue placeholder={t('canvas.record.microphone')}>{openName || (current < 0 ? undefined : nameOf(current))}</SelectValue>
        </span>
      </SelectTrigger>
      <SelectContent avoidCollisions={false}>
        {microphones.map((microphone, at) => (
          <SelectItem
            key={microphone.id}
            value={microphone.id}
            className='text-xs'
            // The list reports only a change, yet a click on the one in use, which may stand in for the user's choice, chooses it. Radix cancels the release of the press that opened the list.
            onPointerUp={(event) => { if (microphone.id === value && !event.defaultPrevented) onPick(microphone.id); }}
          >
            <bdi>{nameOf(at)}</bdi>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
});

interface TakePlayerProps {
  take: RecordingTake;
  url: string;
  /** Whether it is going into the node, when nothing here takes a press. */
  disabled: boolean;
}

/**
 * The finished recording, to be heard before it is used.
 * @param root0 - Component props.
 * @param root0.take - The recording.
 * @param root0.url - Where it plays from.
 * @param root0.disabled - Whether nothing takes a press.
 * @returns The wave and the transport.
 */
const TakePlayer = React.memo(function TakePlayer({ take, url, disabled }: TakePlayerProps): React.JSX.Element {
  const t = useTranslation();
  const ref = React.useRef<HTMLAudioElement>(null);
  const player = useMediaPlayer(ref, take.duration);
  React.useEffect(() => {
    if (disabled) ref.current?.pause();
  }, [disabled]);
  return (
    // A recording runs left to right in every language, as media controls do.
    <DirectionRegion dir='ltr' className='flex flex-col gap-2.5'>
      {/* eslint-disable-next-line jsx-a11y/media-has-caption -- the user's own recording, just made. */}
      <audio ref={ref} src={url} preload='metadata' data-testid='media-element' className='sr-only' />
      <div className={WAVE_BOX}>
        <div className='absolute inset-x-2 inset-y-0'>
          <AudioWaveform src={url} peaks={take.peaks} duration={take.duration} asRecorded />
          {/* What is still to be played is faded. */}
          <div className='absolute inset-y-0 end-0 bg-muted/65' style={{ left: `${player.progress * 100}%` }} />
        </div>
      </div>
      <div className='flex items-center gap-2.5'>
        <Button
          type='button'
          variant='outline'
          size='icon'
          className='size-7 shrink-0 rounded-full'
          aria-label={t(player.playing ? 'canvas.record.pause' : 'canvas.record.play')}
          disabled={disabled}
          onClick={player.togglePlay}
        >
          {player.playing ? <Pause className='size-3.5' aria-hidden='true' /> : <Play className='size-3.5' aria-hidden='true' />}
        </Button>
        <Slider min={0} max={100} step={0.1} value={[player.progress * 100]} disabled={disabled} onValueChange={([at = 0]) => player.seekFraction(at / 100)} className='nokey min-w-0 flex-1' />
        <span className='shrink-0 text-xs tabular-nums text-muted-foreground'>{formatSeconds(player.currentTime)} / {formatSeconds(player.duration)}</span>
      </div>
    </DirectionRegion>
  );
});

/** The question before a recording is thrown away. */
const DiscardDialog = React.memo(function DiscardDialog(): React.JSX.Element {
  const t = useTranslation();
  const asked = useCanvasSession((s) => s.recordingAsk !== null);
  const keep = useCanvasSession((s) => s.keepRecording);
  const discard = useCanvasSession((s) => s.discardRecording);
  return (
    <AlertDialog open={asked} onOpenChange={keep}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('canvas.record.discardTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t('canvas.record.discardBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('canvas.record.keep')}</AlertDialogCancel>
          <AlertDialogAction variant='destructive' onClick={discard}>{t('canvas.record.discard')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
});

interface OpenRecordPanelProps {
  nodeId: string;
  /** Whether the node holds something the recording would replace. */
  filled: boolean;
}

/**
 * The panel while it is open on one node.
 * @param root0 - Component props.
 * @param root0.nodeId - The node recorded into.
 * @param root0.filled - Whether the node holds something.
 * @returns The mounted panel.
 */
function OpenRecordPanel({ nodeId, filled }: OpenRecordPanelProps): React.JSX.Element {
  const t = useTranslation();
  const { projectId, spaceId } = useCanvasContext();
  const userId = useCurrentUserStore((s) => s.user?.id);
  const session = useCanvasSessionStore();
  const [controller] = React.useState<RecordingController>(() => recordingControllerOf(session, { projectId, spaceId, nodeId, userId }));
  const { recording, stream, microphones, chosen, maxSeconds, take, url } = useStore(controller.store);
  // With none open, the one asked for: the user's choice while it is there, else the last one, else what Chrome lists as the system's default.
  const asked = stream === null ? [chosen, recording.micId, 'default'].find((wanted) => microphones.some(({ id, label }) => id === wanted && (id !== 'default' || label !== ''))) : undefined;
  const micId = asked ?? recording.micId;
  const { phase, reason, note } = recording;
  const closeActivePanel = useCanvasSession((s) => s.closeActivePanel);
  useEscapeOnPanel(true, closeActivePanel);
  React.useEffect(() => controller.start(), [controller]);

  const live = phase === 'recording' || phase === 'paused';
  const setup = phase === 'requesting' || phase === 'ready' || phase === 'countdown';
  const listening = phase === 'review' || phase === 'using';
  const using = phase === 'using';
  const minutes = maxSeconds === null ? null : maxSeconds / 60;

  return (
    <NodePanelMount nodeId={nodeId}>
      <CanvasPanel
        title={<span className='text-sm font-semibold'>{t('canvas.record.title')}</span>}
        closeLabel={t('canvas.miniTool.panel.close')}
        closeDisabled={using}
        onClose={closeActivePanel}
        testId='record-panel'
      >
        <div className='flex flex-col gap-2.5 px-3 pb-2.5'>
          {/* Another microphone may open where this one does not. */}
          {setup || live || (reason === 'unavailable' && microphones.length > 0) ? (
            <MicrophonePicker microphones={microphones} value={micId} openName={stream?.getAudioTracks()[0]?.label ?? ''} disabled={phase !== 'ready' && phase !== 'blocked'} onPick={controller.setMicrophone} />
          ) : null}
          {phase === 'blocked' && reason !== null ? <Blocked reason={reason} /> : null}
          {setup || live ? (
            <div className={cn(WAVE_BOX, 'flex items-center justify-center')}>
              {phase === 'requesting' ? <span className='flex items-center gap-1.5 text-xs text-muted-foreground'><Loader2 className='size-3.5 animate-spin' aria-hidden='true' />{t('canvas.record.opening')}</span> : null}
              {phase === 'countdown' ? <span data-testid='record-count' className='text-3xl font-semibold tabular-nums'>{recording.count}</span> : null}
              {stream !== null && (phase === 'ready' || live) ? <LiveWaveform stream={stream} dimmed={phase === 'paused'} /> : null}
            </div>
          ) : null}
          {/* Gone from the first press on, so the panel does not change height as the user begins to speak. */}
          {phase === 'requesting' || phase === 'ready' ? (
            <ParamToggleRow
              id='record-denoise'
              label={t('canvas.record.denoise')}
              checked={recording.denoise}
              disabled={phase !== 'ready'}
              onCheckedChange={controller.setDenoise}
              hint={t(recording.denoise ? 'canvas.record.denoiseOn' : 'canvas.record.denoiseOff')}
            />
          ) : null}
          {listening && take !== null && url !== null ? <TakePlayer take={take} url={url} disabled={using} /> : null}
          {listening && take === null ? <div className={cn(WAVE_BOX, 'flex items-center justify-center')}><Loader2 className='size-3.5 animate-spin text-muted-foreground' aria-hidden='true' /></div> : null}
          {listening && note === 'limit' && minutes !== null ? <p className='text-xs text-muted-foreground'>{t('canvas.record.limitReached', { minutes })}</p> : null}
          {listening && note === 'unplugged' ? <p className='text-xs text-muted-foreground'>{t('canvas.record.unplugged')}</p> : null}
        </div>
        <div className='flex min-h-12 items-center justify-between gap-2 border-t border-border px-3 py-2'>
          <span className='flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground'>
            {live ? (
              <>
                <span className={cn('size-2 shrink-0 rounded-full', phase === 'recording' ? 'animate-pulse bg-status-error' : 'bg-muted-foreground')} />
                <span dir='ltr' className='flex items-center gap-1.5'>
                  <span data-testid='record-time' className='text-sm font-medium tabular-nums text-foreground'>{formatSeconds(recording.elapsed)}</span>
                  {maxSeconds === null ? null : <span className='tabular-nums'>/ {formatSeconds(maxSeconds)}</span>}
                </span>
              </>
            ) : null}
            {setup && minutes !== null ? t('canvas.record.maxLength', { minutes }) : null}
            {listening && filled ? <span className='[word-break:auto-phrase]'>{t('canvas.record.replaces')}</span> : null}
          </span>
          <span className='flex shrink-0 gap-2' onClickCapture={ignoreSecondClick}>
            {phase === 'blocked' && reason !== 'unloaded' ? <Button type='button' className={FOOTER_BUTTON} onClick={controller.retry}>{t('canvas.record.retry')}</Button> : null}
            {reason === 'unloaded' ? <Button type='button' className={FOOTER_BUTTON} onClick={() => window.location.reload()}>{t('applicationError.reload')}</Button> : null}
            {phase === 'requesting' || phase === 'ready' ? <Button type='button' className={FOOTER_BUTTON} disabled={phase !== 'ready'} icon={<Mic className='size-3.5' aria-hidden='true' />} onClick={controller.record}>{t('canvas.record.start')}</Button> : null}
            {phase === 'countdown' ? <Button type='button' variant='outline' className={FOOTER_BUTTON} onClick={controller.cancel}>{t('canvas.record.cancel')}</Button> : null}
            {phase === 'recording' ? <Button type='button' variant='outline' className={FOOTER_BUTTON} icon={<Pause className='size-3.5' aria-hidden='true' />} onClick={controller.pause}>{t('canvas.record.pause')}</Button> : null}
            {phase === 'paused' ? <Button type='button' variant='outline' className={FOOTER_BUTTON} icon={<Mic className='size-3.5' aria-hidden='true' />} onClick={controller.resume}>{t('canvas.record.resume')}</Button> : null}
            {live ? <Button type='button' className={FOOTER_BUTTON} icon={<Square className='size-3' fill='currentColor' aria-hidden='true' />} onClick={controller.stop}>{t('canvas.record.stop')}</Button> : null}
            {listening ? (
              <>
                <Button type='button' variant='outline' className={FOOTER_BUTTON} disabled={using} icon={<RotateCcw className='size-3.5' aria-hidden='true' />} onClick={controller.redo}>{t('canvas.record.redo')}</Button>
                <Button type='button' className={FOOTER_BUTTON} disabled={take === null} loading={using} onClick={controller.use}>{t('canvas.record.use')}</Button>
              </>
            ) : null}
          </span>
        </div>
      </CanvasPanel>
      <DiscardDialog />
    </NodePanelMount>
  );
}

export interface RecordPanelContainerProps {
  nodes: readonly CanvasNodeView[];
}

/**
 * The open record panel, or nothing while another panel or none is open.
 * @param root0 - Component props.
 * @param root0.nodes - The canvas's node views.
 * @returns The panel hung under its node, or null.
 */
export function RecordPanelContainer({ nodes }: RecordPanelContainerProps): React.JSX.Element | null {
  const kind = useCanvasSession((s) => s.panelKind);
  const host = useCanvasSession((s) => s.panelHostId);
  const opening = useCanvasSession((s) => s.panelSession);
  const node = kind === 'record' ? nodes.find((n) => n.id === host) : undefined;
  if (node === undefined) return null;
  const { content } = node.data as { content?: unknown };
  return <OpenRecordPanel key={opening} nodeId={node.id} filled={typeof content === 'string' && content !== ''} />;
}
