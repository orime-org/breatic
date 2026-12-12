---
name: character-to-shots
description: "Take a character from a description or a picture to a finished design, then to five or six finished shots of that same character."
license: LicenseRef-Breatic-Source-Available-2.0
metadata:
  kind: flow
  asks: "design this character and give me some shots of them; make a character and put them in a few scenes; turn my character into a short sequence"
  templates: "character-design-from-text, character-bible, costume-sheet, expression-sheet, identity-locked-sequence, character-showcase-orbit, single-view-refs-scene"
---

# Character to shots

## How it is usually made

A sequence works only when the character looks the same in every shot, so the character usually comes first and the shots after. The character is fixed as one sheet that every later shot uses as its reference. The shots are then planned as a short list before any video is made: a list is cheap to change and a video is not. A design, a sheet or a shot list the user brings is used as it is, and what it leaves open is filled in as the work goes on.

## What only the user knows

Who the character is (their age, their role, their world), whether a picture of them already exists, and what the shots are for: a showcase, a short scene, a turn around the character.

## Parts and templates

| Part | Template | Fits when |
|---|---|---|
| The sheet | `character-bible` | there is a picture of the character, the user's own or one they picked |
| The sheet | `character-design-from-text` | the look is settled in words alone |
| A detail sheet | `costume-sheet`, `expression-sheet` | a shot needs the outfit or the face in more detail; it joins the sheet in that video's reference pool |
| The shots | `identity-locked-sequence` | continuous shots of the character |
| The shots | `character-showcase-orbit` | a turn around the character |
| The shots | `single-view-refs-scene` | there is one photo of the character and no sheet |

What each template needs and draws is in its own definition, read with get_generation_template; the shot list is written in the lengths and shots per video of the template that makes the shots.

## Where it goes wrong

- The character drifts from shot to shot when a shot is made without the sheet, or the user's one photo, as its reference.
- `character-design-from-text` draws from words, so a look still open is settled before it is used.

## Picking up

Read the canvas with request_space_content and look back over the conversation to see what is already made and what the user has settled. Carry on from there and build on it; what the user has settled is not made again.

Shots are planned with the script-to-storyboard skill and prompts written with the writing-prompts skill: picture.md's identifying features, repeated word for word, keep the character the same in every shot, and character.md keeps the reference's rendering.
