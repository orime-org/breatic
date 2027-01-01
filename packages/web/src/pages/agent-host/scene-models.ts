// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a local Agent's scene tools need three.js for (inner#2488): the facts
 * of a model, and turns given in degrees. Loaded only when one is called.
 */

import { WebGLRenderer } from 'three';
import type { SceneImportLimits, SceneModelFile, SceneObject, SceneVector } from '@breatic/shared';

import { lookReportOf, type SceneLookPartReport } from '@web/spaces/three-d/viewport/scene-look-runtime';
import { disposeModelTemplate, loadSceneModel, modelBox } from '@web/spaces/three-d/viewport/model-resources';
import { poseRigOf } from '@web/spaces/three-d/viewport/pose-rig';

export { degreesOf, rotationOf } from '@web/spaces/three-d/rotation-degrees';
export { lookRotation } from '@web/spaces/three-d/viewfinder/camera-from-frame';
export { POSE_PRESETS } from '@web/spaces/three-d/viewport/pose-presets';

/** What can be known of a model only from its file. */
export interface ModelFacts {
  parts: SceneLookPartReport[];
  /** Upload bytes of its own textures. */
  ownBytes: number;
  /** Extra bytes per part when its own picture is tiled another way. */
  clampBytes: Record<string, number>;
  /** The keys its joints are posed by; none when it has no bones. */
  joints: string[];
  /** Whether those are a person's, which every preset pose fits. */
  humanoid: boolean;
  /** The corners of the box around it: where the object stands, or at rest at the origin when no object was given. */
  box: { min: SceneVector; max: SceneVector };
}

/** The colour the built-in models load with here, which nobody sees: theirs follows the viewer's theme. */
const BUILTIN_COLOR = 'gray';

/**
 * Load a model and read its facts.
 * @param model - The model.
 * @param limits - The Project's import budgets.
 * @param signal - Stops the download.
 * @param object - The object whose place and pose the box is measured with.
 * @returns The facts.
 * @throws {Error} When the model cannot be loaded.
 */
export async function modelFacts(model: SceneModelFile, limits: SceneImportLimits, signal: AbortSignal, object?: SceneObject): Promise<ModelFacts> {
  // A file may hold textures only a renderer can say how to decode; the built-in ones have none.
  const renderer = model.kind === 'asset' ? new WebGLRenderer() : undefined;
  try {
    const root = await loadSceneModel(model, signal, BUILTIN_COLOR, limits, renderer);
    try {
      const rig = poseRigOf(root);
      if (object !== undefined) {
        rig?.apply(object.pose ?? {});
        root.position.fromArray(object.position);
        root.quaternion.fromArray(object.rotation);
        root.scale.fromArray(object.scale);
      }
      const box = modelBox(root);
      const report = lookReportOf(root, limits.maxTextureEdge, BUILTIN_COLOR);
      return {
        parts: report?.parts ?? [],
        ownBytes: report?.ownBytes ?? 0,
        clampBytes: report?.clampBytes ?? {},
        joints: rig?.joints.map(({ key }) => key) ?? [],
        humanoid: rig?.kind === 'humanoid',
        box: { min: box.min.toArray(), max: box.max.toArray() },
      };
    } finally {
      disposeModelTemplate(root);
    }
  } finally {
    renderer?.dispose();
    renderer?.forceContextLoss();
  }
}
