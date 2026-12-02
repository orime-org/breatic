---
name: ad-film
description: "Make an ad film from a brief to the finished cut: the selling point and script, a storyboard, key frames, the shots, music and voice-over."
license: LicenseRef-Breatic-Source-Available-2.0
metadata:
  kind: flow
  asks: "make an ad for my product; a commercial; a promo video for my brand; a launch video"
  offer-when: "they ask for one picture or one clip of a product they mean to advertise"
  templates: "product-hero-still, storyboard-sheet-9, product-ad-15s, product-commercial-shotlist, launch-story-3-beat, brand-origin-film, promo-film-assembled, underscore-bgm, voice-line"
---

# Ad film

## Where to start

Start from what the user already has: a script starts at stage 2, a storyboard at stage 3, key frames at stage 4. Stages they say they do not want are left out, and stages they want together are proposed together.

## Stages

1. **The brief and the script.** The product, who it is for, where it plays and how long it runs, written into a short script: the hook, the selling point shown, the call to action, written in the reply for the user to confirm; it goes on the canvas as a written text node with the first nodes that use it. Checkpoint: the user confirms the script.
2. **The storyboard.** The script broken into shots with the script-to-storyboard skill and drawn with `storyboard-sheet-9`. Checkpoint: the user confirms the storyboard.
3. **The key frames.** The product's look fixed with `product-hero-still` from their photo, and one still per key shot. Checkpoint: the user picks the key frames.
4. **The film.** The shots made from the picked key frames, with the template that fits the ad's shape: `product-ad-15s` for a vertical 15-second ad, `product-commercial-shotlist` for a premium product film, `launch-story-3-beat` for a problem-and-reveal story, `brand-origin-film` for a brand story, `promo-film-assembled` for a 60-second film made to one score.
5. **Music and voice.** `underscore-bgm` for music under the film and `voice-line` for the voice-over, timed to the cut.

## Picking up

Before continuing, read the canvas the earlier stages were placed on with request_space_content and look back over the conversation: a script, a storyboard, key frames or shots already there mean that stage is done. Continue from the first stage with no result; a stage the user confirmed is not made again.

Prompts are written with the writing-prompts skill.
