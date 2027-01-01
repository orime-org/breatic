// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { useBoxSize } from '@web/lib/use-box-size';
import { useAudioPeaks } from '@web/spaces/canvas/mini-tool/use-audio-peaks';
import { barsFromPeaks, fixedWaveformBars, WAVEFORM_BAR_COUNT, waveformBarCount } from '@web/spaces/canvas/nodes/_shared/waveform-bars';

interface WaveformProps {
  /** The audio's address; its peaks file beside it gives the shape (inner#2060). */
  src: string;
  /** Played fraction, 0..1 — fills the bars left-to-right. */
  progress: number;
}

/**
 * Audio waveform: the audio's own shape, drawn from the peaks file beside it (each bar the loudest peak of its stretch,
 * the loudest bar at the top, one 3px bar per 4px of its width), or a fixed shape while that file is being read, is not there yet, is not a peaks file or the address names
 * no stored object; it switches as soon as the peaks arrive. Bars fill with a mid-grey `muted-foreground`
 * left-to-right as `progress` grows (the playback indicator). It is a visual progress display only — it does NOT seek
 * and carries no `nodrag`, so dragging it moves the node (the seek lives in the control row below). Bars are DOM
 * elements so they stay sharp at any canvas zoom. Played / unplayed both stay in the neutral `muted-foreground` family
 * so the fill is never the harsh `foreground` extreme in either colour mode.
 * @param root0 - Component props.
 * @param root0.src - The audio's address.
 * @param root0.progress - Played fraction 0..1.
 * @returns The waveform element.
 */
export function Waveform({ src, progress }: WaveformProps): React.JSX.Element {
  const [box, setBox] = React.useState<HTMLDivElement | null>(null);
  const size = useBoxSize(box);
  const count = size === null ? WAVEFORM_BAR_COUNT : waveformBarCount(size.width);
  const peaks = useAudioPeaks(src);
  const bars = React.useMemo(
    () => (peaks.kind === 'ready' ? barsFromPeaks(peaks.peaks, count) : fixedWaveformBars(count)),
    [peaks, count],
  );
  return (
    <div ref={setBox} data-testid='waveform' className='flex h-12 items-center gap-px'>
      {bars.map((h, i) => (
        <span
          key={i}
          data-testid='waveform-bar'
          className={`min-h-[2px] flex-1 rounded-full ${
            i / count < progress
              ? 'bg-muted-foreground'
              : 'bg-muted-foreground/30'
          }`}
          style={{ height: `${Math.round(h * 100)}%` }}
        />
      ))}
    </div>
  );
}
