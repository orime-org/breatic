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

## How an ad is usually made

An ad stands on one selling point the viewer can see, so it usually starts from the brief (the product, who it is for, where it runs and for how long) and a short script: the hook in the first seconds, the selling point shown, the call to action. The look is settled close to the script, since it has to fit what the ad says. The script goes on the canvas as a written text node with the first nodes that use it, where picking up finds it later. The script is broken into a timed storyboard in the parts and length of the film's template, and the film is made from the storyboard and a hero picture of the product. Music and voice are usually fitted to the cut last; `launch-story-3-beat` and `promo-film-assembled` are cut to a score made first, which the film plays as its soundtrack. A script, a storyboard or a picture the user brings is used as written, and what it leaves open is filled in as the work goes on.

## What only the user knows

The product's facts (what it does, its specs, its colours), who the ad is for, the platform and the length, and whether photos of the product exist.

## Parts and templates

| Part | Template | Fits when |
|---|---|---|
| The hero picture | `product-hero-still` | from the user's photo of the product, or from the picture they picked once the product's look is worked out |
| The film | `product-ad-15s` | a vertical 15-second ad |
| The film | `product-commercial-shotlist` | a premium product film |
| The film | `launch-story-3-beat` | a problem-and-reveal story |
| The film | `brand-origin-film` | a brand story, from a picture of the maker and one of the product |
| The film | `promo-film-assembled` | a 60-second film made to one score |
| Music | `underscore-bgm` | music under a film that has none of its own |
| Voice | `voice-line` | a voice-over the film does not already speak |

What each template needs and draws is in its own definition, read with get_generation_template; the film's template sets the parts and lengths the storyboard is written in.

## Where it goes wrong

- A selling point stands only on a fact the user has given. A spec, a feature or a claim the user has not stated is never written into the script.
- The product drifts from shot to shot when the shots are not made from the same hero picture or photo.

## Picking up

Read the canvas with request_space_content and look back over the conversation to see what is already made and what the user has settled. Carry on from there and build on it; what the user has settled is not made again.

The storyboard is written with the script-to-storyboard skill and prompts with the writing-prompts skill.
