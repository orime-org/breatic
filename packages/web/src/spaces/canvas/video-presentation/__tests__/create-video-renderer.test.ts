// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVideoRenderer, MAX_LIVE_ALPHA_RENDERERS } from '../create-video-renderer';
import type { VideoPresentationSource, VideoRendererCallbacks } from '../types';
import { PRESENTED, presentedBundle, presentedDisplay } from '@web/test-utils/video-presentation';

const vap = vi.hoisted(() => vi.fn());
vi.mock('video-animation-player', () => ({ default: vap }));
// §97 D10-2 (design §3.5 alpha manifest row 「VAP adapter只把自有字段映射为暂态配置」, §7.8): the source carries the selected
// bundle and, for alpha-packed, its manifest; VAP plays `manifest.packed.url` with the manifest's two logical rectangles as
// rgbFrame and aFrame. The earlier descriptor (`state`, `alpha.manifestURL`) and manifest (`packedURL`) are gone (4.4.5).
const H = PRESENTED.fingerprint;
const CANONICAL = 'https://assets.test.invalid/video/fixture/original.webm';
const packed = { storageKey: 'video/fixture/original.webm.packed.mp4', url: 'https://assets.test.invalid/video/fixture/original.webm.packed.mp4', etag: '"packed"', size: 8192, sha256: '9'.repeat(64), contentType: 'video/mp4' };
const display = presentedDisplay(96, 64, 25);
const alphaBundle = presentedBundle(CANONICAL, { display, playback: { kind: 'alpha-packed', carrier: packed,
  manifest: { ...packed, storageKey: 'video/fixture/original.webm.manifest.json', url: 'https://assets.test.invalid/video/fixture/original.webm.manifest.json', contentType: 'application/json' } } });
const manifest = { schemaVersion: 1 as const,
  packed, packedWidth: 196, packedHeight: 64, colorRect: { x: 0, y: 0, width: 96, height: 64 }, alphaRect: { x: 100, y: 0, width: 96, height: 64 } };
const source = { canonicalURL: CANONICAL, sourceFingerprint: H, presentation: alphaBundle, manifest } as unknown as VideoPresentationSource;
const carrierURL = 'https://assets.test.invalid/video/fixture/original.webm.carrier.mp4';
const nativeSource = { canonicalURL: CANONICAL, sourceFingerprint: H, manifest: null,
  presentation: presentedBundle(CANONICAL, { display, playback: { kind: 'native', carrier: { ...packed, url: carrierURL }, displayRect: null } }) } as unknown as VideoPresentationSource;
let host: HTMLDivElement;
let callbacks: VideoRendererCallbacks;
let player: FakeVap;
let nativePlay: ReturnType<typeof vi.spyOn>;

// This fake models only the fixed public VAP API used by the adapter. Pixel and
// actual rVFC behavior are separately checked with the real production module.
class FakeVap {
  video!: HTMLVideoElement;
  options: { container: HTMLElement; src: string; config: unknown } | null = null;
  canvas: HTMLCanvasElement | null = null;
  initialized = false;
  destroyed = 0;
  draws = 0;
  play(options: { container: HTMLElement; src: string; config: unknown }): this {
    this.options = options;
    this.video.src = options.src;
    document.body.append(this.video);
    void Promise.resolve().then(() => {
      this.initWebGL();
      this.initialized = true;
      void this.video.play();
    });
    return this;
  }
  lost = 0;
  initWebGL(): WebGLRenderingContext {
    this.canvas = document.createElement('canvas');
    this.options!.container.append(this.canvas);
    return { getExtension: (name: string) => (name === 'WEBGL_lose_context' ? { loseContext: () => { this.lost++; } } : null) } as unknown as WebGLRenderingContext;
  }
  initTexture(): void {}
  initVideoTexture(): void {}
  animId = 0;
  canceled: number[] = [];
  // Every draw waits on a new frame, and a cancel drops the one waited on.
  drawFrame(_now: number, _info: unknown): void { this.animId = 100 + this.draws++; }
  cancelRequestAnimation(): void { if (this.animId !== 0) this.canceled.push(this.animId); this.animId = 0; }
  destroy(): void { this.destroyed++; this.canvas?.remove(); this.video.remove(); }
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  callbacks = { ready: vi.fn(), frame: vi.fn(), getSeekEpoch: () => 0, error: vi.fn(), contextLost: vi.fn(), contextRestored: vi.fn() };
  vap.mockReset().mockImplementation(() => { player = new FakeVap(); return player; });
  nativePlay = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
});
afterEach(() => { host.remove(); vi.restoreAllMocks(); });
async function settle(): Promise<void> { await vi.dynamicImportSettled(); for (let i = 0; i < 12; i++) await Promise.resolve(); }

describe('approved native and VAP rendering boundary', () => {
  it('adapts only the owned packed geometry, keeps canonical identity and initializes paused', async () => {
    const resource = createVideoRenderer(host, source, callbacks);
    await settle();
    expect(vap).toHaveBeenCalledTimes(1);
    expect(nativePlay).toHaveBeenCalledTimes(0);
    expect(player.options?.src).toBe(manifest.packed.url);
    expect(player.options?.config).toMatchObject({ info: { w: 96, h: 64, videoW: 196, videoH: 64, rgbFrame: [0, 0, 96, 64], aFrame: [100, 0, 96, 64] } });
    expect(source.canonicalURL).toBe(CANONICAL);
    player.drawFrame(0, { mediaTime: 0.125 });
    expect(player.draws).toBe(1);
    expect(callbacks.ready).toHaveBeenCalledWith(player.video, player.canvas);
    expect(callbacks.frame).toHaveBeenCalledWith(0.125, 0);
    resource.dispose();
    expect(player.destroyed).toBe(1);
    expect(host.querySelectorAll('canvas,video')).toHaveLength(0);
    expect(document.body.querySelectorAll('video')).toHaveLength(0);
  });

  it('maps exactly the manifest fields into the VAP config, from no other field', async () => {
    const moved = { ...manifest, packed: { ...packed, url: 'https://assets.test.invalid/video/fixture/moved.packed.mp4' }, packedWidth: 196, colorRect: { x: 0, y: 0, width: 96, height: 64 }, alphaRect: { x: 100, y: 0, width: 96, height: 64 } };
    const resource = createVideoRenderer(host, { ...source, presentation: { ...alphaBundle, playback: { ...alphaBundle.playback, carrier: moved.packed } }, manifest: moved }, callbacks);
    await settle();
    expect(player.options?.src).toBe(moved.packed.url);
    expect(player.options?.config).toMatchObject({ info: { videoW: moved.packedWidth, videoH: moved.packedHeight, rgbFrame: [0, 0, 96, 64], aFrame: [100, 0, 96, 64] } });
    resource.dispose();
  });

  it('draws a carrier scaled to the 1080 short side at the 3840x2160 display size (§8.2)', async () => {
    const uhdBundle = { ...alphaBundle, display: presentedDisplay(3840, 2160, 25) };
    const scaled = { ...manifest, packedWidth: 3844, packedHeight: 1080, colorRect: { x: 0, y: 0, width: 1920, height: 1080 }, alphaRect: { x: 1924, y: 0, width: 1920, height: 1080 } };
    const resource = createVideoRenderer(host, { ...source, presentation: uhdBundle, manifest: scaled }, callbacks);
    await settle();
    expect(callbacks.error).toHaveBeenCalledTimes(0);
    expect(player.options?.config).toMatchObject({ info: { w: 3840, h: 2160, videoW: 3844, videoH: 1080, rgbFrame: [0, 0, 1920, 1080], aFrame: [1924, 0, 1920, 1080] } });
    resource.dispose();
  });

  it('releases initialization that finishes after disposal without publishing a binding', async () => {
    const resource = createVideoRenderer(host, source, callbacks);
    resource.dispose();
    await settle();
    expect(callbacks.ready).toHaveBeenCalledTimes(0);
    expect(host.querySelectorAll('canvas,video')).toHaveLength(0);
    expect(document.body.querySelectorAll('video')).toHaveLength(0);
  });

  it('refuses a manifest of another packed object or of the wrong size without mounting VAP', async () => {
    for (const other of [{ ...manifest, packed: { ...packed, sha256: 'b'.repeat(64) } }, { ...manifest, colorRect: { x: 0, y: 0, width: 48, height: 32 }, alphaRect: { x: 96, y: 0, width: 48, height: 32 } }]) {
      const resource = createVideoRenderer(host, { ...source, manifest: other }, callbacks);
      await settle();
      resource.dispose();
    }
    expect(vap).toHaveBeenCalledTimes(0);
    expect(callbacks.error).toHaveBeenCalledTimes(2);
  });

  it('ends quietly when the draw after a seek fails without frame callbacks and its failure releases the player', async () => {
    const thrown = vi.fn((event: ErrorEvent) => { event.preventDefault(); });
    window.addEventListener('error', thrown);
    const resource = createVideoRenderer(host, source, callbacks);
    vi.mocked(callbacks.error).mockImplementation(() => { resource.dispose(); });
    vi.spyOn(FakeVap.prototype, 'drawFrame').mockImplementation(() => { throw new Error('no draw'); });
    await settle();
    Object.defineProperty(player.video, 'readyState', { value: HTMLMediaElement.HAVE_CURRENT_DATA });
    player.video.dispatchEvent(new Event('seeked'));
    window.removeEventListener('error', thrown);
    expect(thrown).not.toHaveBeenCalled();
    expect(vi.mocked(callbacks.error).mock.calls).toEqual([['media-render-failed']]);
    expect(player.destroyed).toBe(1);
  });

  it('binds native from the selected native bundle and plays its carrier', () => {
    const resource = createVideoRenderer(host, nativeSource, callbacks);
    const element = host.querySelector('video')!;
    expect(element.src).toBe(carrierURL);
    expect(element.controls).toBe(false);
    element.dispatchEvent(new Event('loadeddata'));
    expect(callbacks.ready).toHaveBeenCalledWith(element, element);
    expect(vap).toHaveBeenCalledTimes(0);
    resource.dispose();
    expect(element.hasAttribute('src')).toBe(false);
    expect(host.querySelector('video')).toBeNull();
  });
});

// W9: Chromium keeps at most 16 live WebGL contexts per page and evicts the oldest; a context leaves that count only when
// it is lost or garbage-collected, so every alpha renderer loses its own and the page keeps a bounded pool of them.
describe('WebGL contexts of alpha renderers', () => {
  it('loses the WebGL context VAP created once it is disposed', async () => {
    const resource = createVideoRenderer(host, source, callbacks);
    await settle();
    const owned = player;
    expect(owned.lost).toBe(0);
    resource.dispose();
    expect(owned.destroyed).toBe(1);
    expect(owned.lost).toBe(1);
  });

  it('keeps at most the pool size alive, releasing the least recently used one, which loses its context and is told', async () => {
    const made: { resource: { dispose: () => void }; player: FakeVap; evicted: ReturnType<typeof vi.fn> }[] = [];
    const open = async (): Promise<(typeof made)[number]> => {
      const evicted = vi.fn();
      const resource = createVideoRenderer(host, source, { ...callbacks, evicted });
      await settle();
      const entry = { resource, player, evicted };
      made.push(entry);
      return entry;
    };
    for (let i = 0; i < MAX_LIVE_ALPHA_RENDERERS; i++) await open();
    expect(made.every((entry) => entry.evicted.mock.calls.length === 0)).toBe(true);
    // The first one is used again, so the second is now the least recently used.
    made[0]!.player.video.dispatchEvent(new Event('play'));
    await open();
    expect(made[1]!.evicted).toHaveBeenCalledOnce();
    expect(made[1]!.player.destroyed).toBe(1);
    expect(made[1]!.player.lost).toBe(1);
    expect(made.filter((entry) => entry.evicted.mock.calls.length > 0)).toHaveLength(1);
    for (const entry of made) entry.resource.dispose();
  });

  it('tells an owner without an eviction handler that its context is gone', async () => {
    const made: { dispose: () => void }[] = [];
    const first = { ...callbacks, contextLost: vi.fn() };
    made.push(createVideoRenderer(host, source, first));
    await settle();
    for (let i = 0; i < MAX_LIVE_ALPHA_RENDERERS; i++) { made.push(createVideoRenderer(host, source, callbacks)); await settle(); }
    expect(first.contextLost).toHaveBeenCalledOnce();
    for (const resource of made) resource.dispose();
  });
});

/** The platform's frame callbacks: what is asked for, delivered by hand. */
function installFrameCallbacks(): { deliver: (mediaTime: number) => void; restore: () => void } {
  let next = 0;
  const waiting = new Map<number, VideoFrameRequestCallback>();
  const proto = HTMLVideoElement.prototype;
  Object.assign(proto, {
    requestVideoFrameCallback: (callback: VideoFrameRequestCallback) => { waiting.set(++next, callback); return next; },
    cancelVideoFrameCallback: (handle: number) => { waiting.delete(handle); },
  });
  return {
    deliver: (mediaTime) => {
      const due = [...waiting.values()];
      waiting.clear();
      for (const callback of due) callback(0, { mediaTime } as VideoFrameCallbackMetadata);
    },
    restore: () => {
      Reflect.deleteProperty(proto, 'requestVideoFrameCallback');
      Reflect.deleteProperty(proto, 'cancelVideoFrameCallback');
    },
  };
}

// inner#1615: a frame drawn after the next seek began is still the picture on screen, so whoever paints over it is told;
// it carries the seek it was asked for under, and the clock refuses it as the current frame.
describe('frames drawn across a seek', () => {
  let frames: ReturnType<typeof installFrameCallbacks>;
  let seekEpoch = 0;
  beforeEach(() => { frames = installFrameCallbacks(); seekEpoch = 0; callbacks = { ...callbacks, getSeekEpoch: () => seekEpoch }; });
  afterEach(() => frames.restore());

  it('reports a native frame asked for before the seek with the seek it was asked for under', () => {
    const resource = createVideoRenderer(host, nativeSource, callbacks);
    seekEpoch = 1;
    frames.deliver(0.25);
    expect(callbacks.frame).toHaveBeenLastCalledWith(0.25, 0);
    frames.deliver(0.5);
    expect(callbacks.frame).toHaveBeenLastCalledWith(0.5, 1);
    resource.dispose();
  });

  it('draws and reports a transparent frame asked for before the seek', async () => {
    const resource = createVideoRenderer(host, source, callbacks);
    await settle();
    player.video.requestVideoFrameCallback((now, info) => player.drawFrame(now, info));
    seekEpoch = 1;
    frames.deliver(0.25);
    expect(player.draws).toBe(1);
    expect(callbacks.ready).toHaveBeenCalledWith(player.video, player.canvas);
    expect(callbacks.frame).toHaveBeenLastCalledWith(0.25, 0);
    resource.dispose();
  });

  it('puts a transparent picture back into its cleared buffer without reporting a new frame or losing the one waited for', async () => {
    const resource = createVideoRenderer(host, source, callbacks);
    await settle();
    player.animId = 7;
    resource.repaint?.();
    expect(player.canceled).toEqual([100]);
    expect(player.animId).toBe(7);
    expect(player.draws).toBe(1);
    expect(callbacks.frame).not.toHaveBeenCalled();
    resource.dispose();
    resource.repaint?.();
    expect(player.draws).toBe(1);
  });

  it('ends quietly when a repaint fails and its failure releases the player', async () => {
    const resource = createVideoRenderer(host, source, callbacks);
    vi.mocked(callbacks.error).mockImplementation(() => { resource.dispose(); });
    vi.spyOn(FakeVap.prototype, 'drawFrame').mockImplementation(() => { throw new Error('no draw'); });
    await settle();
    expect(() => resource.repaint?.()).not.toThrow();
    expect(vi.mocked(callbacks.error).mock.calls).toEqual([['media-render-failed']]);
    expect(player.destroyed).toBe(1);
  });
});
