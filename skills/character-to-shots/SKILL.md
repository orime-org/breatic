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

Start from what the user already has: a finished character sheet starts at stage 2, a shot list of their own at stage 3. Stages they say they do not want are left out; when they want stages together, those with nothing left for them to pick are proposed together.

## Stages

1. **The character sheet.** With only a description, the look is settled first; once it is, `character-design-from-text` draws the character as one full-body picture and then a full character sheet from it. From a picture of the user's, `character-bible` draws the sheet. `costume-sheet` and `expression-sheet` add the outfit and the face when the shots need more than the sheet shows. Checkpoint: the user confirms the sheet; it is the reference every later stage uses.
2. **The shots planned.** The five or six shots are written as a shot list with the script-to-storyboard skill, and drawn with `storyboard-sheet-9`, the sheet as its character, when the user wants to see them first. Checkpoint: the user confirms the shot list.
3. **The shots made.** `identity-locked-sequence` makes three continuous shots in one video of about 8 seconds, so the shot list goes to it three shots at a time; `character-showcase-orbit` turns around the character. Both take the sheet as their reference. When the user skipped the sheet and has one photo of the character, `single-view-refs-scene` makes a scene from that photo.

## Picking up

Before continuing, read the canvas the earlier stages were placed on with request_space_content and look back over the conversation: a picked look, a sheet, a shot list or shots already there mean that stage is done. Continue from the first stage with no result, and build on what is there; a stage the user confirmed is not made again.

Prompts are written with the writing-prompts skill; its character reference keeps the character the same in every shot.
