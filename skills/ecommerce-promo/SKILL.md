---
name: ecommerce-promo
description: "Make an e-commerce promotion for a product: the selling points and the hero picture, then the short videos a shop or a feed runs and the detail pictures for its product page."
license: LicenseRef-Breatic-Source-Available-2.0
metadata:
  kind: flow
  asks: "make product videos for my shop; e-commerce content for this product; promote my product on social; product page pictures for my listing"
  templates: "product-hero-still, product-ad-15s, product-turntable-360, variant-carousel-ad, ugc-creator-review, unboxing-ad, livestream-pitch"
---

# E-commerce promotion

## Where to start

Start at the first stage on the route whose result the user has not brought. When they want stages together, those with nothing left for them to pick are proposed together. A result the user brings stands as they wrote it: it is not written again or put to them to confirm, and what it leaves open is filled in by the stage that uses it next.

## Stages

1. **The selling points and the hero picture.** Built on the facts the user gives about the product (what it does, its specs), each selling point standing on one of them: the product, the platform it sells on and its two or three selling points, written in the reply and placed as a written text node with the first nodes that use them. In the same step the hero picture is made with `product-hero-still` from the user's photo or, with no photo, from the picture the user picks while the product's look is settled first. Checkpoint: the selling points and the hero picture are put to the user in the same reply, which says the selling points go on as written unless the user changes them; the user's answer picks the hero picture and confirms the selling points with any change it carries.
2. **The videos.** The ones that fit the platform. `product-ad-15s` for a vertical ad, `ugc-creator-review` for a creator talking about it, `unboxing-ad` for an unboxing and `livestream-pitch` for a live selling clip are built on the confirmed selling points and the picked hero picture, with the user's own photos where a video needs more of the product; `product-turntable-360` for a turn around the product and `variant-carousel-ad` for its colours or styles are built on the user's own photos of its sides or of each colour.
3. **The detail pictures.** Built on the confirmed selling points and the picked hero picture: the pictures for the product page, each showing one selling point (a feature up close, the product in use, its size, what comes in the box), made as pictures from the hero picture and the user's photos so the product stays the same in each. Checkpoint: the user confirms which pictures the page gets and what each shows.

## Picking up

Before continuing, read the canvas the earlier stages were placed on with request_space_content and look back over the conversation: selling points, a hero picture, videos or detail pictures already there show how far each stage has come. Continue from the first piece on the route laid out earlier still missing; a stage the user confirmed is not made again.

Prompts are written with the writing-prompts skill.
