// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";

import { ANIMAL_BONES, PERSON_BONES, POSE_MAX_FIGURES, poseSceneOf, type PoseFigure } from "../pose.js";

/** Every bone of a list pointing down at its full length. */
function bones(names: readonly string[]): Record<string, [number, number]> {
  return Object.fromEntries(names.map((name) => [name, [0, 1]]));
}
const person = { id: 1, kind: "person", facing: "front", preset: "stand", gender: "female", age: "adult", height: 172, build: 1, size: 1, x: 0.5, y: 0.5, bones: bones(PERSON_BONES) };
const horse = { id: 2, kind: "horse", facing: "left", preset: "rear", build: 1, size: 0.56, x: 0.5, y: 0.5, bones: bones(ANIMAL_BONES) };
/** A scene holding the given figures. */
function scene(...figures: unknown[]): unknown {
  return { v: 1, w: 1024, h: 768, figures };
}

describe("poseSceneOf", () => {
  it("reads a scene of a person and a horse as it is stored", () => {
    expect(poseSceneOf(scene(person, horse))).toEqual(scene(person, horse));
    expect(poseSceneOf(scene({ ...person, mirrored: true }))).toEqual(scene({ ...person, mirrored: true }));
  });

  it.each([
    ["nothing", undefined],
    ["no figure", scene()],
    ["more figures than a picture holds", scene(...Array.from({ length: POSE_MAX_FIGURES + 1 }, () => person))],
    ["a later format", { ...(scene(person) as object), v: 2 }],
    ["a side out of range", { ...(scene(person) as object), w: 5000 }],
    ["a missing bone", scene({ ...person, bones: bones(PERSON_BONES.slice(1)) })],
    ["a bone the figure does not have", scene({ ...person, bones: { ...bones(PERSON_BONES), tail: [0, 1] } })],
    ["a person's bones on a horse", scene({ ...horse, bones: bones(PERSON_BONES) })],
    ["a pose the animal has not", scene({ ...horse, kind: "dog" })],
    ["a number that is not finite", scene({ ...person, x: Number.NaN })],
    ["a height out of range", scene({ ...person, height: 300 })],
    ["an animal with a gender", scene({ ...horse, gender: "male" })],
  ])("reads %s as no pose", (_name, value) => {
    expect(poseSceneOf(value)).toBeUndefined();
  });

  it("tells a person's figure from an animal's by its kind", () => {
    const read = poseSceneOf(scene(person));
    const figure: PoseFigure | undefined = read?.figures[0];
    expect(figure?.kind === "person" ? figure.height : null).toBe(172);
  });
});
