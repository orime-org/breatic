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

## How a short drama is usually made

A vertical short drama holds its viewer with a hook in the first seconds and a reversal at the end of each episode, so the premise usually comes first: who the characters are, what they want, the hook and the reversal. The script follows it: each episode as scenes of about 15 seconds, every line written as it is said. The premise and the script go on the canvas as written text nodes with the first nodes that use them, where picking up finds them later; `short-drama-episode` wires its script into every scene. The look is settled early, so the cast and the places are drawn in it. Each character then gets one picture that every scene uses, the places are drawn, and the scenes are made in vertical 9:16. A premise or a script the user brings is used as written, and what it leaves open is filled in as the work goes on.

## What only the user knows

The story they want to tell, its genre and tone, how many episodes, and any characters they already have pictures of.

## Parts and templates

A character with no picture has their look settled, and the picture the user picks becomes that character's picture; a character from the user's own picture keeps it.

| Part | Template | Fits when |
|---|---|---|
| The places | `scene-plate` | a place the scenes return to |
| A whole episode | `short-drama-episode` | an episode that plays straight on in one place, from one script, three scenes or more (more by copying the last scene) |
| An opening hook | `short-drama-reversal` | an opening between two characters, from a picture of each: the premise, rising tension and one reversal in one 15-second shot |
| One line close up | `emotional-dialogue-timeline` | a line said close up, with its feeling |
| Dialogue as sound | `two-voice-dialogue` | the lines alone as sound, for scenes that do not already speak them |

What each template needs and draws is in its own definition, read with get_generation_template; each scene and its shot list are written in the shots and length of the template that plays it. When an episode moves to another place, that scene has no template: it is made from its characters' pictures and that place's picture.

## Where it goes wrong

- The main character drifts from episode to episode when an episode is made without that character's picture; every scene of every episode uses the same picture.
- An episode added later has its own script, and its new characters and places get their pictures before its scenes are made.

## Picking up

Read the canvas with request_space_content and look back over the conversation to see what is already made and what the user has settled. Carry on from there and build on it; what the user has settled is not made again.

Scenes are planned with the script-to-storyboard skill and their prompts written with the writing-prompts skill.
