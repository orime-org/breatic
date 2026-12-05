// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import type { AudioNodeView } from '@web/data/yjs/node-view';
import { ContentNodeFrame } from '@web/spaces/canvas/nodes/_shared/ContentNodeFrame';
import { NodeContent } from '@web/spaces/canvas/nodes/_shared/NodeContent';
import { NodePlaceholder } from '@web/spaces/canvas/nodes/_shared/NodePlaceholder';
import { MediaPlayer, type MediaPlayerHandle } from '@web/spaces/canvas/nodes/_shared/MediaPlayer';
import { usePauseWhenAnnotated } from '@web/spaces/canvas/nodes/_shared/use-pause-when-annotated';

interface AudioNodeProps {
  data: AudioNodeView;
  selected?: boolean;
  locked?: boolean;
  onActivate?: () => void;
  onRename?: (name: string) => void;
}

/**
 * Audio node — renders the unified {@link MediaPlayer} (native `<audio>` +
 * a decorative waveform that doubles as the scrubber + transport controls,
 * zero third-party player dependency).
 * @param root0 - Audio node props.
 * @param root0.data - Audio node payload (asset URL).
 * @param root0.selected - Whether the node is selected, driving the selection ring.
 * @param root0.locked - Whether the node is locked, showing the lock indicator.
 * @param root0.onActivate - Called from the empty-state placeholder to open the generate/load popover.
 * @param root0.onRename - Commit a rename of this node's name (pre-bound to the node id by the canvas).
 * @returns The audio node element (placeholder or native audio player).
 */
export const AudioNode = React.memo(function AudioNode({
  data,
  selected,
  locked,
  onActivate,
  onRename,
}: AudioNodeProps): React.JSX.Element {
  const hasContent = Boolean(data.content);
  const player = React.useRef<MediaPlayerHandle>(null);
  usePauseWhenAnnotated(player);
  return (
    <ContentNodeFrame
      modality='audio'
      name={data.name}
      selected={selected}
      locked={locked}
      onRename={onRename}
      testId='audio-node'
    >
      <NodeContent
        hasContent={hasContent}
        placeholder={
          <NodePlaceholder modality='audio' onActivate={onActivate} />
        }
        content={
          <div className='p-3'>
            <MediaPlayer
              ref={player}
              modality='audio'
              src={data.content ?? ''}
              duration={data.duration}
            />
          </div>
        }
      />
    </ContentNodeFrame>
  );
});
