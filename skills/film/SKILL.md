---
name: film
description: "Make a short film from a story to finished shots: the outline and the scenes, the look, the characters and places, then each scene storyboarded and shot, and the score."
license: LicenseRef-Breatic-Source-Available-2.0
metadata:
  kind: flow
  asks: "make a short film; turn my story into a film; a cinematic piece with my characters"
  offer-when: "they ask for one cinematic scene from a longer story of theirs"
  templates: "character-design-from-text, character-bible, scene-plate, storyboard-to-video, cinematic-15s-arc, trailer-beat-3-shot, long-form-acts, section-mapped-score"
---

# Film

## Where to start

Start from what the user already has: a story split into scenes starts at stage 2, designed characters and places at stage 3. Stages they say they do not want are left out; when they want stages together, those with nothing left for them to pick are proposed together.

## Stages

1. **The outline.** The story in a few lines, then split into scenes, each with its place, time and what changes in it, written in the reply for the user to confirm. Checkpoint: the user confirms the scenes.
2. **The look, the characters and the places.** A character with no picture has their look settled first; once it is, `character-design-from-text` draws them and their character sheet. A character from the user's picture is kept with `character-bible`. Each place is drawn empty with `scene-plate`, in one look across the film. Checkpoint: the user confirms the look, the characters and the places.
3. **The scenes.** Each scene's shots are planned with the script-to-storyboard skill, and the confirmed scenes go on the canvas as written text nodes with the shots that use them. `storyboard-to-video` draws a scene's six-panel storyboard and then plays it; the user confirms that storyboard before its video is generated. `cinematic-15s-arc` makes one scene with its own rise; `trailer-beat-3-shot` makes a trailer beat. These take a character's sheet as their character and the scene's place in their pool. `long-form-acts` makes a longer, calm piece held together by one shared description, with no pictures wired in.
4. **The score.** When the shots carry no music of their own and the film has clearly separate parts, `section-mapped-score` makes music in sections that follow them.

## Picking up

Before continuing, read the canvas the earlier stages were placed on with request_space_content and look back over the conversation: an outline, the characters and places, or scenes already there mean that stage is done. Continue from the first stage with no result; a stage the user confirmed is not made again.

Prompts are written with the writing-prompts skill.
