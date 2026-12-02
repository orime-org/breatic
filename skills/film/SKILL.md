---
name: film
description: "Make a short film from a story to finished shots: the outline and the scenes, the look, the characters and places, then each scene storyboarded and shot, and the score."
license: LicenseRef-Breatic-Source-Available-2.0
metadata:
  kind: flow
  asks: "make a short film; turn my story into a film; a cinematic piece with my characters"
  templates: "character-design-from-text, character-bible, scene-plate, storyboard-to-video, cinematic-15s-arc, trailer-beat-3-shot, long-form-acts, section-mapped-score"
---

# Film

## Where to start

Start at the first stage whose result the user has not brought. Stages they say they do not want are left out; when they want stages together, those with nothing left for them to pick are proposed together.

## Stages

1. **The outline.** The story in a few lines, then split into scenes, each with its place, time and what changes in it, written in the reply for the user to confirm. Checkpoint: the user confirms the scenes.
2. **The look, the characters and the places.** The look is settled first, in one look across the film. A character with no picture is drawn with `character-design-from-text`, a character from the user's picture is kept with `character-bible`, and the places are drawn with `scene-plate`. Checkpoint: the user confirms the look, the characters and the places.
3. **The scenes.** Each scene's shots planned with the script-to-storyboard skill, built on the confirmed characters and places; the confirmed scenes go on the canvas as written text nodes with the shots that use them. `storyboard-to-video` for a scene told from a storyboard, `cinematic-15s-arc` for one scene with its own rise, `trailer-beat-3-shot` for a trailer beat, `long-form-acts` for a longer, calm piece. Checkpoint, for `storyboard-to-video`: the user confirms the storyboard before the video is made.
4. **The score.** `section-mapped-score` for music in sections that follow the film's parts, when the shots carry no music of their own.

## Picking up

Before continuing, read the canvas the earlier stages were placed on with request_space_content and look back over the conversation: an outline, the characters and places, or scenes already there mean that stage is done. Continue from the first stage with no result; a stage the user confirmed is not made again.

Prompts are written with the writing-prompts skill.
