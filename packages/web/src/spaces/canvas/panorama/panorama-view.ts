// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where someone looks inside a panorama, apart from three.js so the canvas can ask whether a picture is one without
 * loading it (inner#1696).
 */

/** A direction and how much of the scene is in view, all in degrees. */
export interface PanoramaView {
  /** Turned to the right of the picture's middle. */
  yaw: number;
  /** Up from the horizon. */
  pitch: number;
  /** The angle the width of the view covers. */
  fov: number;
}

/** What a panorama opens on: the middle of the picture. */
export const START_VIEW: PanoramaView = { yaw: 0, pitch: 0, fov: 90 };

const CLOSEST_FOV = 40;
const WIDEST_FOV = 110;
/** Short of straight up and down, where turning would only spin the picture. */
const MAX_PITCH = 85;
const DEGREES_PER_WHEEL_PIXEL = 0.05;
/** Each picture of the four all around is wider than its quarter, so neighbours overlap. */
const AROUND = { count: 4, fov: 115 };

/** The pixel size of a saved view. */
export const SAVED_VIEW = { width: 1920, height: 1080 } as const;

/**
 * Whether a picture is a panorama: twice as wide as high, within one percent.
 * @param width - Its pixel width, when known.
 * @param height - Its pixel height, when known.
 * @returns True for one.
 */
export function isPanorama(width: number | null | undefined, height: number | null | undefined): boolean {
  return typeof width === 'number' && typeof height === 'number' && height > 0 && Math.abs(width - 2 * height) <= 0.02 * height;
}

/**
 * The view after the pointer pulled the scene along.
 * @param view - The view before.
 * @param dx - Pixels to the right.
 * @param dy - Pixels down.
 * @param width - The view's width in pixels.
 * @returns The view after.
 */
export function dragged(view: PanoramaView, dx: number, dy: number, width: number): PanoramaView {
  const perPixel = view.fov / width;
  return { ...view, yaw: view.yaw - dx * perPixel, pitch: Math.min(MAX_PITCH, Math.max(-MAX_PITCH, view.pitch + dy * perPixel)) };
}

/**
 * The view after the wheel moved.
 * @param view - The view before.
 * @param pixels - How far it moved, down positive: further out.
 * @returns The view after.
 */
export function zoomed(view: PanoramaView, pixels: number): PanoramaView {
  return { ...view, fov: Math.min(WIDEST_FOV, Math.max(CLOSEST_FOV, view.fov + pixels * DEGREES_PER_WHEEL_PIXEL)) };
}

/**
 * The views of the four pictures all around, the first in the current direction.
 * @param view - The current view.
 * @returns The four, turning right, level.
 */
export function aroundViews(view: PanoramaView): PanoramaView[] {
  return Array.from({ length: AROUND.count }, (_, i) => ({ yaw: view.yaw + (i * 360) / AROUND.count, pitch: 0, fov: AROUND.fov }));
}

/**
 * The point a view looks at, from the middle of the scene: ahead is -z, right is +x, up is +y.
 * @param view - The view.
 * @returns The point, one unit away.
 */
export function lookingAt(view: PanoramaView): { x: number; y: number; z: number } {
  const yaw = (view.yaw * Math.PI) / 180;
  const pitch = (view.pitch * Math.PI) / 180;
  return { x: Math.cos(pitch) * Math.sin(yaw), y: Math.sin(pitch), z: -Math.cos(pitch) * Math.cos(yaw) };
}

/**
 * The angle the height covers when the width covers `fov`.
 * @param fov - The width's angle, in degrees.
 * @param aspect - Width over height.
 * @returns The height's, in degrees.
 */
export function verticalFov(fov: number, aspect: number): number {
  return (2 * Math.atan(Math.tan((fov * Math.PI) / 360) / aspect) * 180) / Math.PI;
}
