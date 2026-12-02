---
name: short-drama
description: "Make a vertical short drama from an idea to finished episodes: the premise and the reversal, the script, the cast and the set, then the scenes with dialogue."
license: LicenseRef-Breatic-Source-Available-2.0
metadata:
  kind: flow
  asks: "make a short drama; a vertical drama episode; write and shoot a mini series"
  templates: "character-design-from-text, scene-plate, short-drama-episode, short-drama-reversal, drama-single-scene, emotional-dialogue-timeline, two-voice-dialogue"
---

# Short drama

## Where to start

Start at the first stage whose result the user has not brought. Stages they say they do not want are left out; when they want stages together, those with nothing left for them to pick are proposed together.

## Stages

1. **The premise.** Who the characters are, what they want, the hook in the first seconds and the reversal that ends the episode, written in the reply for the user to confirm. Checkpoint: the user confirms the premise and the reversal.
2. **The script.** Each episode as scenes of about 15 seconds, every line written as it is said, in the reply. Checkpoint: the user confirms the script.
3. **The cast and the set.** Each character with no picture has their look settled first, then is drawn with `character-design-from-text`; a character from the user's picture keeps that picture. The places are drawn with `scene-plate`. Checkpoint: the user confirms the cast and the set.
4. **The scenes.** Built on the confirmed script, cast and set, in the episode's vertical 9:16; the confirmed script goes on the canvas as written text nodes with the scenes that use it. `short-drama-episode` for a whole episode of three scenes, `short-drama-reversal` for the hook scene, `drama-single-scene` for one scene between two characters, `emotional-dialogue-timeline` for one line said close up.
5. **Dialogue on its own.** `two-voice-dialogue` when the lines are wanted as sound alone, to place under scenes.

## Picking up

Before continuing, read the canvas the earlier stages were placed on with request_space_content and look back over the conversation: a premise, a script, the cast and set or scenes already there mean that stage is done. Continue from the first stage with no result; a stage the user confirmed is not made again.

Scenes are planned with the script-to-storyboard skill and their prompts written with the writing-prompts skill.
