---
name: film
description: "Make a short film from a story to finished shots: the outline and the scenes, the look, the characters and places, a storyboard, then the shots and the score."
license: LicenseRef-Breatic-Source-Available-2.0
metadata:
  kind: flow
  asks: "make a short film; turn my story into a film; a cinematic piece with my characters"
  offer-when: "they ask for one cinematic scene from a longer story of theirs"
  templates: "character-bible, scene-plate, storyboard-grid-25, storyboard-to-video, cinematic-15s-arc, trailer-beat-3-shot, long-form-acts, section-mapped-score"
---

# Film

## Where to start

Start from what the user already has: a story split into scenes starts at stage 2, designed characters and places at stage 3, a storyboard at stage 4. Stages they say they do not want are left out, and stages they want together are proposed together.

## Stages

1. **The outline.** The story in a few lines, then split into scenes, each with its place, time and what changes in it, written in the reply for the user to confirm. Checkpoint: the user confirms the scenes.
2. **The look, the characters and the places.** Each character kept with `character-bible`, each place drawn empty with `scene-plate`, in one look across the film. Checkpoint: the user confirms the look, the characters and the places.
3. **The storyboard.** The scenes broken into shots with the script-to-storyboard skill and drawn with `storyboard-grid-25`. Checkpoint: the user confirms the storyboard.
4. **The shots.** The confirmed scenes go on the canvas as written text nodes with the shots that use them. `storyboard-to-video` tells a scene from its storyboard; `cinematic-15s-arc` makes one scene with its own rise; `trailer-beat-3-shot` makes a trailer beat; `long-form-acts` makes a longer piece in three acts. Every shot is wired to the characters and places from stage 2.
5. **The score.** `section-mapped-score` makes music in sections that follow the film's parts.

## Picking up

Before continuing, read the canvas the earlier stages were placed on with request_space_content and look back over the conversation: an outline, the characters and places, a storyboard or shots already there mean that stage is done. Continue from the first stage with no result; a stage the user confirmed is not made again.

Prompts are written with the writing-prompts skill.
