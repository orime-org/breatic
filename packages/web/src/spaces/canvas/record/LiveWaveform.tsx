// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import WaveSurfer from 'wavesurfer.js';
import RecordPlugin from 'wavesurfer.js/dist/plugins/record.esm.js';

import { cn } from '@web/lib/utils';
import { useDocumentTheme } from '@web/spaces/canvas/mini-tool/AudioWaveform';

/** The seconds of sound the wave shows, the newest at the right. */
const WINDOW_SECONDS = 5;

interface LiveWaveformProps {
  /** The open microphone. */
  stream: MediaStream;
  /** Whether recording is paused: the wave stands still, faded. */
  dimmed: boolean;
}

/**
 * What the microphone hears, as a wave running to the left (inner#1697 design
 * §3). Drawn by wavesurfer.js's record plugin, which only listens here; the
 * recorder is `recorder.ts`.
 * @param root0 - Props.
 * @param root0.stream - The open microphone.
 * @param root0.dimmed - Whether the wave stands still, faded.
 * @returns The wave's box, filling its parent.
 */
export const LiveWaveform = React.memo(function LiveWaveform({ stream, dimmed }: LiveWaveformProps): React.JSX.Element {
  const boxRef = React.useRef<HTMLDivElement>(null);
  const [plugin, setPlugin] = React.useState<RecordPlugin | null>(null);
  const theme = useDocumentTheme();

  React.useEffect(() => {
    const box = boxRef.current;
    if (box === null) return;
    const color = getComputedStyle(box).color;
    const surfer = WaveSurfer.create({ container: box, height: 'auto', waveColor: color, progressColor: color, cursorWidth: 0, interact: false, barWidth: 2, barGap: 1 });
    setPlugin(surfer.registerPlugin(RecordPlugin.create({ scrollingWaveform: true, scrollingWaveformWindow: WINDOW_SECONDS })));
    return () => surfer.destroy();
  }, [theme]);

  React.useEffect(() => {
    if (plugin === null || dimmed) return;
    return plugin.renderMicStream(stream).onDestroy;
  }, [plugin, stream, dimmed]);

  return <div ref={boxRef} className={cn('absolute inset-x-2 inset-y-1 isolate text-muted-foreground transition-opacity', dimmed && 'opacity-35')} />;
});
