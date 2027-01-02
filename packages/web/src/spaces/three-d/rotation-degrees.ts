// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { Euler, MathUtils, Quaternion } from 'three';
import type { SceneRotation, SceneVector } from '@breatic/shared';

/**
 * A turn given in degrees about X, Y and Z, as the inspector and a local Agent give one.
 * @param degrees - The angles.
 * @returns The stored rotation.
 */
export function rotationOf(degrees: SceneVector): SceneRotation {
  const [x, y, z] = degrees.map(MathUtils.degToRad) as SceneVector;
  return new Quaternion().setFromEuler(new Euler(x, y, z, 'XYZ')).normalize().toArray();
}

/**
 * A stored rotation as the inspector and a local Agent read it.
 * @param rotation - The stored rotation.
 * @returns The angles about X, Y and Z in degrees.
 */
export function degreesOf(rotation: readonly number[]): SceneVector {
  const { x, y, z } = new Euler().setFromQuaternion(new Quaternion().fromArray(rotation), 'XYZ');
  return [x, y, z].map(MathUtils.radToDeg) as SceneVector;
}
