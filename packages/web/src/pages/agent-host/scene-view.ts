// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Pictures of a 3D scene nobody has open (inner#2488): the editor's own
 * viewport, off screen for as long as the picture takes. Loaded only when a
 * local Agent looks at a scene.
 */

import { isSceneModelFile, type SceneCameraObject, type SceneControlsConfig } from '@breatic/shared';

import type { SceneDocumentSnapshot } from '@web/data/yjs/scene-document';
import { pageLookPictureAccess } from '@web/spaces/three-d/look-picture-size';
import { encodeCapturePng } from '@web/spaces/three-d/viewfinder/encode-capture';
import { captureSize } from '@web/spaces/three-d/viewfinder/viewfinder-geometry';
import { cameraFrameRatio } from '@web/spaces/three-d/viewfinder/viewfinder-ratio';
import { pageLookTextureCache } from '@web/spaces/three-d/viewport/look-texture-cache';
import type { SceneFrameCapture, SceneView, SceneViewportRuntimeProps } from '@web/spaces/three-d/viewport/scene-viewport-props';
import { SceneViewportRuntime } from '@web/spaces/three-d/viewport/scene-viewport-runtime';

/** Where a scene is looked at from: one of its cameras, or a point and what it looks at. */
export type SceneLookout = { camera: SceneCameraObject } | { view: SceneView };

/** What came of looking at a scene. */
export interface SceneDrawn {
  /** A PNG for each size asked for. */
  pictures: Blob[];
  /** What the pictures lack, in words. */
  missing: string[];
}

/** The size the viewport has off screen, in pixels; pictures are drawn at their own. */
const HOST = { width: 320, height: 180 };

/** Ends with the picture being drawn: a second view would hold every model of its scene once more. */
let drawing: Promise<unknown> = Promise.resolve();

/**
 * Draw a scene once its models and pictures have loaded.
 * @param scene - The scene.
 * @param from - Where to look from; null looks at all of it.
 * @param longEdges - The long edge of each picture, in pixels.
 * @param controls - The Project's scene parameters.
 * @param signal - Gives the picture up.
 * @returns The pictures, and what they lack.
 * @throws {Error} When this computer cannot draw it, or the picture was given up.
 */
export function drawScene(scene: SceneDocumentSnapshot, from: SceneLookout | null, longEdges: readonly number[], controls: SceneControlsConfig, signal: AbortSignal): Promise<SceneDrawn> {
  const drawn = drawing.then(() => draw(scene, from, longEdges, controls, signal));
  drawing = drawn.catch(() => undefined);
  return drawn;
}

/**
 * Draw a scene; only one at a time.
 * @param scene - The scene.
 * @param from - Where to look from; null looks at all of it.
 * @param longEdges - The long edge of each picture, in pixels.
 * @param controls - The Project's scene parameters.
 * @param signal - Gives the picture up.
 * @returns The pictures, and what they lack.
 * @throws {Error} When this computer cannot draw it, or the picture was given up.
 */
async function draw(scene: SceneDocumentSnapshot, from: SceneLookout | null, longEdges: readonly number[], controls: SceneControlsConfig, signal: AbortSignal): Promise<SceneDrawn> {
  signal.throwIfAborted();
  const names = new Map(scene.objects.map(({ id, name }) => [id, JSON.stringify(name)]));
  const models = scene.objects.filter(({ model }) => isSceneModelFile(model)).map(({ id }) => id);
  const loading = new Set(models);
  const failed = new Map<string, string>();
  const pictures = new Map<string, string>();
  const picturesLoading = new Set<string>();
  let capture: SceneFrameCapture | null = null;
  const settled = Promise.withResolvers<void>();
  /** Go on once nothing is loading any more. */
  const check = (): void => {
    if (loading.size === 0 && picturesLoading.size === 0) settled.resolve();
  };
  /**
   * Nobody acts in this view.
   * @returns Nothing.
   */
  const nothing = (): void => undefined;
  const props: SceneViewportRuntimeProps = {
    // What is framed when all of the scene is asked for: a light far off would make everything else small.
    objects: scene.objects, selectedIds: models, environment: scene.environment, director: controls.director, importLimits: controls.import,
    view: from !== null && 'view' in from ? from.view : { position: [5, 4, 7], target: [0, 1, 0] },
    cameraView: from !== null && 'camera' in from ? { kind: 'live', id: from.camera.id, canPilot: false } : null,
    mode: 'translate', readOnly: true, focusRevision: 0, cancelRevision: 0, remotePeers: [], scaleSensitivity: controls.scaleSensitivity,
    jointMode: false, selectedJoint: null, lookTextures: pageLookTextureCache(pageLookPictureAccess()),
    onJointSelect: nothing, onSkeletonState: nothing, onSelect: nothing, onGestureStart: () => false, onGestureChange: nothing, onGestureEnd: nothing, onViewChange: nothing,
    onError: settled.reject,
    onCapture: (given) => { capture = given; },
    onModelStateChange: (id, state, error) => {
      if (state === 'loading') return;
      if (state === 'failed') failed.set(id, `${names.get(id)} is not drawn, its model could not be loaded: ${error?.message ?? ''}`);
      loading.delete(id);
      check();
    },
    onLookPictures: (id, shown) => {
      if (shown?.loading) picturesLoading.add(id); else picturesLoading.delete(id);
      if (shown !== null && (shown.retry || shown.over)) pictures.set(id, `${names.get(id)} lacks a picture of its look: ${shown.over ? 'its pictures are too large together' : 'it could not be loaded'}`);
      else pictures.delete(id);
      check();
    },
  };
  const host = document.createElement('div');
  Object.assign(host.style, { position: 'fixed', insetInlineStart: '0', top: '0', width: `${HOST.width}px`, height: `${HOST.height}px`, visibility: 'hidden' });
  document.body.append(host);
  /**
   * The program no longer waits for the picture.
   * @returns Nothing.
   */
  const giveUp = (): void => settled.reject(signal.reason);
  signal.addEventListener('abort', giveUp);
  let runtime: SceneViewportRuntime | undefined;
  let context: WebGLRenderingContext | WebGL2RenderingContext | null | undefined;
  try {
    runtime = new SceneViewportRuntime(host, props);
    context = host.querySelector('canvas')?.getContext('webgl2');
    check();
    await settled.promise;
    if (from === null) runtime.update({ ...props, focusRevision: 1 });
    const frame = { x: 0, y: 0, ...HOST };
    const shape = from !== null && 'camera' in from ? { ...frame, width: cameraFrameRatio(from.camera), height: 1 } : frame;
    const drawn: Blob[] = [];
    for (const longEdge of longEdges) drawn.push(await encodeCapturePng(await capture!(frame, captureSize(shape, longEdge))));
    signal.throwIfAborted();
    return { pictures: drawn, missing: [...failed.values(), ...pictures.values()] };
  } finally {
    signal.removeEventListener('abort', giveUp);
    runtime?.dispose();
    // The browser keeps few contexts, and a canvas that is gone holds its own until it is collected.
    context?.getExtension('WEBGL_lose_context')?.loseContext();
    host.remove();
  }
}
