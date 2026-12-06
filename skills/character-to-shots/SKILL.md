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

## Where to start

Start at the first stage on the route whose result the user has not brought. When they want stages together, those with nothing left for them to pick are proposed together. A result the user brings stands as they wrote it: it is not written again or put to them to confirm, and what it leaves open is filled in by the stage that uses it next.

## Stages

1. **The character sheet.** With only a description, the look is settled first. From a picture, the user's own or the one they pick while the look is settled, the sheet is made with `character-bible`; from a look settled in words alone, with `character-design-from-text`. Checkpoint: the user confirms the sheet; every later stage is built on it.
2. **The shots planned.** Built on the confirmed sheet, or on the user's one photo when they skip the sheet: the shots the user wants, five or six for a sequence, written as a shot list with the script-to-storyboard skill, in the lengths and shots per video of the next stage's templates. Checkpoint: the user confirms the shot list.
3. **The shots made.** `identity-locked-sequence` for continuous shots of the character, built on the confirmed shot list and sheet; `character-showcase-orbit` for a turn around them, built on the sheet alone; `single-view-refs-scene` when the user skipped the sheet, built on the shot list and their one photo. When the shots are built on the sheet, a shot on the confirmed list that needs the outfit or the face in more detail gets a `costume-sheet` or `expression-sheet` built on the confirmed sheet, which joins the confirmed sheet in the pool of the video that shot is in; the confirmed sheet stays that video's reference.

## Picking up

Before continuing, read the canvas the earlier stages were placed on with request_space_content and look back over the conversation: a confirmed sheet, a shot list or shots already there show how far each stage has come. Continue from the first piece on the route laid out earlier still missing, and build on what is there; a stage the user confirmed is not made again.

Prompts are written with the writing-prompts skill; its character reference keeps the character the same in every shot.
