---
name: ecommerce-promo
description: "Make an e-commerce promotion for a product: the selling points and the hero picture, then the short videos a shop or a feed runs."
license: LicenseRef-Breatic-Source-Available-2.0
metadata:
  kind: flow
  asks: "make product videos for my shop; e-commerce content for this product; promote my product on social"
  offer-when: "they ask for one product picture for a shop listing"
  templates: "product-hero-still, product-turntable-360, variant-carousel-ad, product-ad-15s, ugc-creator-review, unboxing-ad, livestream-pitch"
---

# E-commerce promotion

## Where to start

Start from what the user already has: a hero picture they are happy with starts at stage 2. Stages they say they do not want are left out; when they want stages together, those with nothing left for them to pick are proposed together.

## Stages

1. **The selling points and the hero picture.** The product, the platform it sells on and its two or three selling points, written in the reply for the user to confirm and placed as a written text node with the first nodes that use them; the hero picture made from their photo with `product-hero-still`. Checkpoint: the user confirms the selling points and picks the hero picture.
2. **The videos.** The ones that fit the platform, each from the picked hero picture or the user's photos: `product-ad-15s` for a vertical ad, `product-turntable-360` for a turn around the product, `variant-carousel-ad` for its colours or styles, `ugc-creator-review` for a creator talking about it, `unboxing-ad` for an unboxing, `livestream-pitch` for a live selling clip.

## Picking up

Before continuing, read the canvas the earlier stages were placed on with request_space_content and look back over the conversation: selling points, a hero picture or videos already there mean that stage is done. Continue from the first stage with no result; a stage the user confirmed is not made again.

Prompts are written with the writing-prompts skill.
