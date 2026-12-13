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

## How a short film is usually made

A film usually starts from its story: a few lines, then split into scenes, each with its place, its time and what changes in it. The outline and the scenes go on the canvas as written text nodes with the first nodes that use them, where picking up finds them later. One look is settled for the whole film, close to the story, so every scene shares it. The characters and the places are drawn in that look before the scenes, because every scene uses them as references. Each scene is then broken into shots and made, and the score is fitted to the film's parts last. A story, scenes or pictures the user brings are used as they are, and what they leave open is filled in as the work goes on.

## What only the user knows

The story, its length, the feel they want, and any characters or places they already have pictures of.

## Parts and templates

| Part | Template | Fits when |
|---|---|---|
| A character | `character-bible` | there is a picture of the character, the user's own or one they picked |
| A character | `character-design-from-text` | the look is settled in words alone |
| A place | `scene-plate` | a place the scenes return to |
| A scene | `storyboard-to-video` | a scene told from its storyboard |
| A scene | `cinematic-15s-arc` | one scene with its own rise |
| A trailer | `trailer-beat-3-shot` | a 21:9 trailer that promotes the film, under its own trailer score |
| The score | `section-mapped-score` | music in sections that follow the film's parts, when the shots carry no music of their own |

What each template needs and draws is in its own definition, read with get_generation_template; a scene's shot list is written in the shots and lengths of the template that makes it.

## Where it goes wrong

- A character drifts from scene to scene when a scene is made without that character's picture.
- A video costs far more than a storyboard, so the storyboard is the cheap place to change a scene before `storyboard-to-video` makes it.

## Picking up

Read the canvas with request_space_content and look back over the conversation to see what is already made and what the user has settled. Carry on from there and build on it; what the user has settled is not made again.

Each scene's shots are planned with the script-to-storyboard skill and prompts written with the writing-prompts skill.
