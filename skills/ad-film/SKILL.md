---
name: ad-film
description: "Make an ad film from a brief to the finished cut: the selling point and script, a storyboard, the hero picture, the film, music and voice-over."
license: LicenseRef-Breatic-Source-Available-2.0
metadata:
  kind: flow
  asks: "make an ad for my product; a commercial; a promo video for my brand; a launch video"
  templates: "product-hero-still, product-ad-15s, product-commercial-shotlist, launch-story-3-beat, brand-origin-film, promo-film-assembled, underscore-bgm, voice-line"
---

# Ad film

## Where to start

Start at the first stage on the route whose result the user has not brought. When they want stages together, those with nothing left for them to pick are proposed together. A result the user brings stands as they wrote it: it is not written again or put to them to confirm, and what it leaves open is filled in by the stage that uses it next.

## Stages

1. **The brief, the script and the look.** Built on the facts the user gives about the product (what it does, its specs), the selling point shown standing on one of them: the product, who it is for, where it plays and how long it runs, written into a short script: the hook, the selling point shown, the call to action, written in the reply; it goes on the canvas as a written text node with the first nodes that use it. In the same step the look is settled on key frames of the script. Checkpoint: the script and the key frames are put to the user in the same reply, which says the script goes on as written unless the user changes it; the user's answer picks the look and confirms the script with any change it carries.
2. **The storyboard.** Built on the confirmed script and the picked look: the script broken into a timed shot list with the script-to-storyboard skill, in the parts and length of the film's template. Checkpoint: the user confirms the storyboard.
3. **The hero picture.** Made from the user's photo with `product-hero-still`, in the picked look. Checkpoint: the user picks the hero picture.
4. **The film.** Built on the confirmed script, storyboard and hero picture, with the template that fits the ad's shape: `product-ad-15s` for a vertical 15-second ad, `product-commercial-shotlist` for a premium product film, `launch-story-3-beat` for a problem-and-reveal story, `brand-origin-film` for a brand story, `promo-film-assembled` for a 60-second film made to one score.
5. **Music and voice.** Built on the film, or on its length and parts as the user gives them: `underscore-bgm` for music under a film that has none of its own, and `voice-line` for a voice-over the film does not already speak.

## Picking up

Before continuing, read the canvas the earlier stages were placed on with request_space_content and look back over the conversation: a script, a storyboard, a hero picture or the film already there show how far each stage has come. Continue from the first piece on the route laid out earlier still missing; a stage the user confirmed is not made again.

Prompts are written with the writing-prompts skill.
