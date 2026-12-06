---
name: short-drama
description: "Make a vertical short drama from an idea to finished episodes: the premise and the reversal, the script, the cast and the set, then the scenes with dialogue."
license: LicenseRef-Breatic-Source-Available-2.0
metadata:
  kind: flow
  asks: "make a short drama; a vertical drama episode; write and shoot a mini series"
  templates: "scene-plate, short-drama-episode, short-drama-reversal, emotional-dialogue-timeline, two-voice-dialogue"
---

# Short drama

## Where to start

Start at the first stage on the route whose result the user has not brought. When they want stages together, those with nothing left for them to pick are proposed together. A result the user brings stands as they wrote it: it is not written again or put to them to confirm, and what it leaves open is filled in by the stage that uses it next.

## Stages

1. **The premise and the look.** Who the characters are, what they want, the hook in the first seconds and the reversal that ends each episode the user wants, written in the reply. In the same step the look is settled on key frames of the premise. Checkpoint: the premise and the key frames are put to the user in the same reply, which says the premise goes on as written unless the user changes it; the user's answer picks the look and confirms the premise with any change it carries.
2. **The script.** Built on the confirmed premise: each episode the user wants as scenes of about 15 seconds, every line written as it is said, in the reply. Checkpoint: the user confirms the script.
3. **The cast and the set.** Built on the confirmed script and the picked look: each character in it with no picture has their look settled first, and the picture the user picks is that character's picture; a character from the user's own picture keeps it. The places in it are drawn with `scene-plate`. Checkpoint: the user confirms the cast and the set.
4. **The scenes.** Built on the confirmed script, cast and set, in the episode's vertical 9:16; the confirmed script goes on the canvas as written text nodes with the scenes that use it. `short-drama-episode` for a whole episode of three scenes, `short-drama-reversal` for the hook scene, `emotional-dialogue-timeline` for one line said close up. Every episode's `short-drama-episode` is given the main character's confirmed picture from the cast and the set, so every episode shows them the same. An episode the user adds after the route was laid out is a route of its own: its script is written and confirmed first, and new characters and places go through the cast and the set.
5. **Dialogue on its own.** Built on the confirmed script: `two-voice-dialogue` when the lines are wanted as sound alone, to place under scenes.

## Picking up

Before continuing, read the canvas the earlier stages were placed on with request_space_content and look back over the conversation: a premise, a script, the cast and set or scenes already there show how far each stage has come. Continue from the first piece on the route laid out earlier still missing; a stage the user confirmed is not made again.

Scenes are planned with the script-to-storyboard skill and their prompts written with the writing-prompts skill.
