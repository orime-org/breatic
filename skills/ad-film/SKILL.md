---
name: ad-film
description: "Make an ad film from a brief to the finished cut: the selling point and script, a storyboard, the hero picture, the film, music and voice-over."
license: LicenseRef-Breatic-Source-Available-2.0
metadata:
  kind: flow
  asks: "make an ad for my product; a commercial; a promo video for my brand; a launch video"
  offer-when: "they ask for one picture or one clip of a product they mean to advertise"
  templates: "product-hero-still, storyboard-sheet-9, product-ad-15s, product-commercial-shotlist, launch-story-3-beat, brand-origin-film, promo-film-assembled, underscore-bgm, voice-line"
---

# Ad film

## Where to start

Start from what the user already has: a script starts at stage 2, a storyboard at stage 3, a hero picture they are happy with at stage 4. Stages they say they do not want are left out; when they want stages together, those with nothing left for them to pick are proposed together.

## Stages

1. **The brief and the script.** The product, who it is for, where it plays and how long it runs, written into a short script: the hook, the selling point shown, the call to action, written in the reply for the user to confirm; it goes on the canvas as a written text node with the first nodes that use it. Checkpoint: the user confirms the script.
2. **The storyboard.** The script broken into shots with the script-to-storyboard skill. When the ad has a person in it, the shots are drawn with `storyboard-sheet-9`, that person as its character; for an ad of the product alone, the confirmed shot list is the storyboard. Checkpoint: the user confirms the storyboard.
3. **The hero picture.** `product-hero-still` makes it from their photo and fixes the product's look. Checkpoint: the user picks the hero picture.
4. **The film.** Made with the template that fits the ad's shape, the picked hero picture going in as its product (or brand) picture: `product-ad-15s` for a vertical 15-second ad, `product-commercial-shotlist` for a premium product film, `launch-story-3-beat` for a problem-and-reveal story, `brand-origin-film` for a brand story, `promo-film-assembled` for a 60-second film made to one score.
5. **Music and voice.** When the film's template made no music of its own (`launch-story-3-beat` and `promo-film-assembled` make their score), `underscore-bgm` makes music under it; `voice-line` reads a voice-over the film does not already speak, timed to the cut.

## Picking up

Before continuing, read the canvas the earlier stages were placed on with request_space_content and look back over the conversation: a script, a storyboard, a hero picture or the film already there mean that stage is done. Continue from the first stage with no result; a stage the user confirmed is not made again.

Prompts are written with the writing-prompts skill.
