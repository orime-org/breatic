// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A panorama drawn with three.js: the picture on the inside of a sphere, seen from its middle (inner#1696). Its own
 * lazy chunk, loaded when a panorama is first opened.
 */

import * as THREE from 'three';

import { SAVED_VIEW, lookingAt, verticalFov, type PanoramaView } from '@web/spaces/canvas/panorama/panorama-view';

/** What a scene is made from. */
interface PanoramaSceneOptions {
  /** The picture, at an address whose pixels may be read back. */
  url: string;
  /** Called once the picture can be drawn. */
  onReady: () => void;
  /** Called when the picture cannot be read, or the browser took the drawing away. */
  onFailed: () => void;
}

/** A panorama on a canvas. */
export interface PanoramaScene {
  /** Draws a view. */
  draw: (view: PanoramaView) => void;
  /** Takes a picture of each view as it is now; throws when the browser can no longer draw. */
  shoot: (views: readonly PanoramaView[]) => Promise<Blob>[];
  /** Frees everything it holds. */
  dispose: () => void;
}

/**
 * Encode a drawn picture.
 * @param canvas - The picture.
 * @returns The PNG.
 * @throws {Error} When the browser makes none.
 */
function encode(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob === null ? reject(new Error('the browser made no picture')) : resolve(blob)), 'image/png');
  });
}

/**
 * Draw a panorama into a canvas, kept at the canvas's own size.
 * @param canvas - The canvas.
 * @param options - The picture and who hears how it went.
 * @param options.url - The picture's address.
 * @param options.onReady - Called once it can be drawn.
 * @param options.onFailed - Called when it cannot.
 * @returns The scene.
 * @throws {Error} When the browser cannot create a WebGL context.
 */
export function createPanoramaScene(canvas: HTMLCanvasElement, { url, onReady, onFailed }: PanoramaSceneOptions): PanoramaScene {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  const camera = new THREE.PerspectiveCamera();
  const scene = new THREE.Scene();
  const material = new THREE.MeshBasicMaterial();
  const sphere = new THREE.SphereGeometry(10, 96, 48);
  // Turned inside out, with the picture's middle ahead of a camera that looks along -z.
  sphere.scale(-1, 1, 1);
  sphere.rotateY(-Math.PI / 2);
  scene.add(new THREE.Mesh(sphere, material));
  let shown: PanoramaView | undefined;
  let disposed = false;

  /**
   * Draw a view at a size.
   * @param view - The view.
   * @param width - Pixels.
   * @param height - Pixels.
   */
  const render = (view: PanoramaView, width: number, height: number): void => {
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.fov = verticalFov(view.fov, camera.aspect);
    camera.updateProjectionMatrix();
    const at = lookingAt(view);
    camera.lookAt(at.x, at.y, at.z);
    renderer.render(scene, camera);
  };
  /** Draw the view on screen again. */
  const redraw = (): void => {
    const { clientWidth, clientHeight } = canvas;
    if (shown === undefined || material.map === null || clientWidth === 0 || clientHeight === 0) return;
    renderer.setPixelRatio(window.devicePixelRatio);
    render(shown, clientWidth, clientHeight);
  };

  const resize = new ResizeObserver(redraw);
  resize.observe(canvas);
  canvas.addEventListener('webglcontextlost', onFailed);
  new THREE.TextureLoader().load(
    url,
    (texture) => {
      if (disposed) {
        texture.dispose();
        return;
      }
      texture.colorSpace = THREE.SRGBColorSpace;
      // The two ends meet behind the viewer: blended across, no line shows there.
      texture.wrapS = THREE.RepeatWrapping;
      material.map = texture;
      material.needsUpdate = true;
      onReady();
    },
    undefined,
    () => {
      if (!disposed) onFailed();
    },
  );

  return {
    draw: (view) => {
      shown = view;
      redraw();
    },
    shoot: (views) => {
      if (renderer.getContext().isContextLost()) throw new Error('the browser took the drawing away');
      renderer.setPixelRatio(1);
      try {
        // Drawn on the canvas on screen and copied off before the browser shows it, so nothing flickers.
        const pictures = views.map((view) => {
          render(view, SAVED_VIEW.width, SAVED_VIEW.height);
          const copy = document.createElement('canvas');
          copy.width = SAVED_VIEW.width;
          copy.height = SAVED_VIEW.height;
          const context = copy.getContext('2d');
          if (context === null) throw new Error('the browser gave no canvas');
          context.drawImage(canvas, 0, 0);
          return copy;
        });
        return pictures.map(encode);
      } finally {
        redraw();
      }
    },
    dispose: () => {
      disposed = true;
      resize.disconnect();
      canvas.removeEventListener('webglcontextlost', onFailed);
      material.map?.dispose();
      material.dispose();
      sphere.dispose();
      renderer.dispose();
    },
  };
}
