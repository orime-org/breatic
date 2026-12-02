---
name: short-drama
description: "Make a vertical short drama from an idea to finished episodes: the premise and the reversal, the script, the cast and the set, then the scenes with dialogue."
license: LicenseRef-Breatic-Source-Available-2.0
metadata:
  kind: flow
  asks: "make a short drama; a vertical drama episode; write and shoot a mini series"
  offer-when: "they ask for one dramatic scene between their characters"
  templates: "character-design-from-text, costume-sheet, scene-plate, short-drama-reversal, short-drama-episode, drama-single-scene, emotional-dialogue-timeline, two-voice-dialogue"
---

# Short drama

## Where to start

Start from what the user already has: a script starts at stage 3, designed characters and the set at stage 4. Stages they say they do not want are left out; when they want stages together, those with nothing left for them to pick are proposed together.

## Stages

1. **The premise.** Who the characters are, what they want, the hook in the first seconds and the reversal that ends the episode, written in the reply for the user to confirm. Checkpoint: the user confirms the premise and the reversal.
2. **The script.** Each episode as scenes of about 15 seconds, every line written as it is said, in the reply. Checkpoint: the user confirms the script.
3. **The cast and the set.** A character with no picture has their look settled first; once it is, `character-design-from-text` draws them and their character sheet. A character from the user's picture is kept the same from every side with `costume-sheet`. Each place is drawn empty with `scene-plate`. Checkpoint: the user confirms the cast and the set.
4. **The scenes.** The confirmed script goes on the canvas as written text nodes with the scenes that use it. `short-drama-episode` plays a whole episode of three scenes from the script; `short-drama-reversal` makes the hook scene; `drama-single-scene` makes one scene between two characters, in the episode's 9:16 rather than its own 16:9; `emotional-dialogue-timeline` makes one line said close up. Every scene is wired to the cast and the set from stage 3.
5. **Dialogue on its own.** `two-voice-dialogue` when the lines are wanted as sound alone, to place under scenes.

## Picking up

Before continuing, read the canvas the earlier stages were placed on with request_space_content and look back over the conversation: a premise, a script, the cast and set or scenes already there mean that stage is done. Continue from the first stage with no result; a stage the user confirmed is not made again.

Scenes are planned with the script-to-storyboard skill and their prompts written with the writing-prompts skill.
