// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The people and animals of a pose image (inner#1827): what an image node drawn in the pose panel keeps beside its
 * picture, so the panel opens on them again and the prompts that name the picture can say what it shows. It travels
 * with the upload of the picture and lands on the node with it, as a draft's info does.
 */

import { z } from "zod";

/** The most figures one picture holds; it bounds how long the words sent with the picture grow. */
export const POSE_MAX_FIGURES = 20;
/** The shortest and longest side of the picture, in pixels. */
export const POSE_SIDE = { min: 16, max: 4096 } as const;
/** A person's height, in centimetres. */
export const POSE_HEIGHT = { min: 80, max: 210 } as const;
/** How heavy a figure is, 1 being ordinary. */
export const POSE_BUILD = { min: 0.7, max: 1.7 } as const;
/** How large a figure is drawn, 1 being a 170 cm person at four fifths of the picture. */
export const POSE_SIZE = { min: 0.15, max: 4 } as const;

/** Upper arm, forearm, thigh and shin on the figure's own right and left. */
export const PERSON_BONES = ["torso", "head", "rUA", "rFA", "lUA", "lFA", "rT", "rS", "lT", "lS"] as const;
/** Upper and lower front and hind legs on the figure's own right and left. */
export const ANIMAL_BONES = ["body", "neck", "head", "tail", "rF1", "rF2", "lF1", "lF2", "rH1", "rH2", "lH1", "lH2"] as const;

/**
 * A number inside a range.
 * @param range - Its bounds.
 * @param range.min - The least it may be.
 * @param range.max - The most it may be.
 * @returns The schema.
 */
function within(range: { min: number; max: number }): z.ZodNumber {
  return z.number().min(range.min).max(range.max);
}

/** Its angle in degrees (0 points down, 90 to the right of the picture), and the share of its length that shows. */
const boneSchema = z.tuple([z.number().min(-360).max(360), z.number().min(0).max(1)]);
const placed = {
  id: z.number().int().min(1),
  facing: z.enum(["front", "back", "left", "right"]),
  /** Whether its pose is held with right and left swapped. */
  mirrored: z.boolean().optional(),
  build: within(POSE_BUILD),
  size: within(POSE_SIZE),
  /** Where the hips were put, as a share of the picture; it may lie outside, and the figure is then drawn held inside. */
  x: z.number().min(-10).max(10),
  y: z.number().min(-10).max(10),
};
const animalBones = z.record(z.enum(ANIMAL_BONES), boneSchema);

/** One person or animal. */
export const poseFigureSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...placed,
    kind: z.literal("person"),
    preset: z.enum(["stand", "sit", "walk", "run", "squat", "kneel", "lie", "wave"]),
    gender: z.enum(["female", "male"]),
    age: z.enum(["child", "teen", "adult", "elder"]),
    height: within(POSE_HEIGHT),
    bones: z.record(z.enum(PERSON_BONES), boneSchema),
  }),
  z.strictObject({ ...placed, kind: z.enum(["dog", "cat"]), preset: z.enum(["stand", "sit", "walk", "run", "lie"]), bones: animalBones }),
  z.strictObject({ ...placed, kind: z.literal("horse"), preset: z.enum(["stand", "walk", "run", "rear", "lie"]), bones: animalBones }),
]);

/** The whole picture: its size in pixels and its figures from the back to the front. */
export const poseSceneSchema = z.strictObject({
  v: z.literal(1),
  w: within(POSE_SIDE).int(),
  h: within(POSE_SIDE).int(),
  figures: z.array(poseFigureSchema).min(1).max(POSE_MAX_FIGURES),
});

/** One person or animal. */
export type PoseFigure = z.infer<typeof poseFigureSchema>;
/** The figures of a pose image. */
export type PoseScene = z.infer<typeof poseSceneSchema>;

/**
 * A stored pose, or nothing when what is stored is not one: the panel then opens on its first pose, and the picture
 * is an ordinary one to the prompts that name it.
 * @param value - What the node, a history row or an event holds.
 * @returns The stored value itself, so a node's data keeps its identity for the memos that read it.
 */
export function poseSceneOf(value: unknown): PoseScene | undefined {
  return poseSceneSchema.safeParse(value).success ? (value as PoseScene) : undefined;
}
