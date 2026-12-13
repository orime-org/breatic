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

## How a product promotion is usually made

A shop's promotion rests on two or three selling points and one hero picture of the product; the short videos and the detail pictures for the product page are made from them, so the product looks the same everywhere. The selling points come from the product's facts. The hero picture comes from the user's photo or, with no photo, from a picture the user picks once the product's look is worked out. The selling points go on the canvas as a written text node with the first nodes that use them, where picking up finds them later. Which videos are made depends on the platform it sells on. Selling points or pictures the user brings are used as they are.

## What only the user knows

The product's facts (what it does, its specs, its colours), the platform it sells on, and the photos of it that exist: its sides, each colour.

## Parts and templates

| Part | Template | Fits when |
|---|---|---|
| The hero picture | `product-hero-still` | from the user's photo, or from the picture they picked |
| A video | `product-ad-15s` | a vertical ad |
| A video | `ugc-creator-review` | a creator talking about the product, from a photo of the creator and one of the product |
| A video | `unboxing-ad` | an unboxing |
| A video | `livestream-pitch` | a live selling clip, from a photo of the host and one of the product |
| A video | `product-turntable-360` | a turn around the product, from the user's front, side and back photos |
| A video | `variant-carousel-ad` | three of its colours or styles, from the user's photo of each |

The detail pictures for the product page each show one selling point (a feature up close, the product in use, its size, what comes in the box) and are made as pictures from the hero picture and the user's photos. What each template needs and draws is in its own definition, read with get_generation_template.

## Where it goes wrong

- Each selling point stands only on a fact the user has given. A spec, a feature or a claim the user has not stated is never written in.
- `product-turntable-360` and `variant-carousel-ad` show sides and colours that only the user's own photos can show truly.
- The product drifts from picture to picture when they are not made from the hero picture.

## Picking up

Read the canvas with request_space_content and look back over the conversation to see what is already made and what the user has settled. Carry on from there and build on it; what the user has settled is not made again.

Prompts are written with the writing-prompts skill.
