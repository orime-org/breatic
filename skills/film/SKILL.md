---
name: film
description: "Make a short film from a story to finished shots: the outline and the scenes, the look, the characters and places, then each scene storyboarded and shot, and the score."
license: LicenseRef-Breatic-Source-Available-2.0
metadata:
  kind: flow
  asks: "make a short film; turn my story into a film; a cinematic piece with my characters"
  templates: "character-design-from-text, character-bible, scene-plate, storyboard-to-video, cinematic-15s-arc, trailer-beat-3-shot, section-mapped-score"
---

# Film

## Where to start

Start at the first stage on the route whose result the user has not brought. When they want stages together, those with nothing left for them to pick are proposed together. A result the user brings stands as they wrote it: it is not written again or put to them to confirm, and what it leaves open is filled in by the stage that uses it next.

## Stages

1. **The outline and the look.** The story in a few lines, then split into scenes, each with its place, time and what changes in it, written in the reply. In the same step the look is settled on key frames of the scenes, one look across the film. Checkpoint: the scenes and the key frames are put to the user in the same reply, which says the scenes go on as written unless the user changes them; the user's answer picks the look and confirms the scenes with any change it carries.
2. **The characters and the places.** Built on the confirmed scenes and the picked look. A character from a picture, the user's own or the one they pick while their look is settled, is kept with `character-bible`; one settled in words alone is drawn with `character-design-from-text`; the places are drawn with `scene-plate`. Checkpoint: the user confirms the characters and the places.
3. **The scenes.** Built on the confirmed scenes, characters and places: each scene's shots planned with the script-to-storyboard skill; the confirmed scenes go on the canvas as written text nodes with the shots that use them. `storyboard-to-video` for a scene told from a storyboard, `cinematic-15s-arc` for one scene with its own rise, `trailer-beat-3-shot` for a trailer beat. Checkpoint, for `storyboard-to-video`: the user confirms the storyboard before the video is made.
4. **The score.** Built on the scenes made, or on the film's length and parts as the user gives them: `section-mapped-score` for music in sections that follow the film's parts, when the shots carry no music of their own.

## Picking up

Before continuing, read the canvas the earlier stages were placed on with request_space_content and look back over the conversation: an outline, the characters and places, or scenes already there show how far each stage has come. Continue from the first piece on the route laid out earlier still missing; a stage the user confirmed is not made again.

Prompts are written with the writing-prompts skill.
