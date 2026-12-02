---
name: character-to-shots
description: "Take a character from a description or a picture to a finished design, then to five or six finished shots of that same character."
license: LicenseRef-Breatic-Source-Available-2.0
metadata:
  kind: flow
  asks: "design this character and give me some shots of them; make a character and put them in a few scenes; turn my character into a short sequence"
  offer-when: "they ask for one picture of a character they mean to use again"
  templates: "character-design-from-text, character-bible, costume-sheet, expression-sheet, storyboard-sheet-9, identity-locked-sequence, character-showcase-orbit, single-view-refs-scene"
---

# Character to shots

## Where to start

Start from what the user already has. A picture of the character starts at stage 2; a finished character sheet starts at stage 3; a storyboard of their own starts at stage 4. Stages they say they do not want are left out, and stages they want together are proposed together.

## Stages

1. **The character.** With only a description, the look is settled first; once it is, `character-design-from-text` draws the character as one full-body picture. Checkpoint: the user has the look they want before anything else is built on it.
2. **The design.** `character-bible` turns the picked picture into one sheet of views, palette, expressions and poses; `costume-sheet` and `expression-sheet` add the outfit and the face when the shots need them. Checkpoint: the user confirms the sheet; it is the reference every later stage uses.
3. **The shots planned.** The five or six shots are written as a shot list with the script-to-storyboard skill, and drawn with `storyboard-sheet-9` when the user wants to see them first. Checkpoint: the user confirms the shot list.
4. **The shots made.** Each shot is a video from the sheet: `identity-locked-sequence` for continuous shots of the character, `character-showcase-orbit` for a turn around them, `single-view-refs-scene` when the user's photo is the only reference. Every shot is wired to the sheet from stage 2.

## Picking up

Before continuing, read the canvas the earlier stages were placed on with request_space_content and look back over the conversation: a picked look, a sheet, a shot list or shots already there mean that stage is done. Continue from the first stage with no result, and build on what is there; a stage the user confirmed is not made again.

Prompts are written with the writing-prompts skill; its character reference keeps the character the same in every shot.
