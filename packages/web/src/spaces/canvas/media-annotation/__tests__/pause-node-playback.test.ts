// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it, vi } from 'vitest';

import { pauseNodePlayback } from '@web/spaces/canvas/media-annotation/pause-node-playback';

describe('pauseNodePlayback', () => {
  it('pauses the node\'s presented video and every media element drawn in the node', () => {
    const node = document.createElement('div');
    const audio = document.createElement('audio');
    const video = document.createElement('video');
    node.append(audio, video);
    // An own stub: a spy on the element would land on the shared prototype and count other files' calls.
    const pauseAudio = vi.fn();
    audio.pause = pauseAudio;
    const pauseVideo = vi.fn();
    video.pause = pauseVideo;
    const binding = { pause: vi.fn() };
    pauseNodePlayback(node, binding);
    expect(binding.pause).toHaveBeenCalledOnce();
    expect(pauseAudio).toHaveBeenCalledOnce();
    expect(pauseVideo).toHaveBeenCalledOnce();
  });

  it('does nothing for a node that is not drawn and has no presented video', () => {
    expect(() => pauseNodePlayback(null, null)).not.toThrow();
  });
});
