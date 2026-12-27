// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The filters every transparent picture is built with, whichever tool writes it (inner#1615): the colour a transparent
 * pixel holds is nobody's, so a filter that mixes neighbours weighs each by its opacity.
 */

/** Back to 8 bits by rounding: FFmpeg's default dither puts some values 3 codes off. The format's name follows. */
export const ROUNDED = "scale=sws_dither=none,format=";

/**
 * A filter that reads a pixel's neighbours, run on a transparent picture so that each weighs as much as it is opaque, as
 * the adjust's preview does: whatever colour the transparent ones hold stays out of the edge (inner#1615). The range is
 * full for the weighing, since `premultiply` clips the codes under 16 of a limited one.
 * @param filter - The filter; it takes 4:4:4 at 16 bits, premultiplied.
 * @returns The filters, to 16-bit 4:4:4.
 */
export function weighed(filter: string): string {
  return `format=yuva444p16le,setparams=range=pc,premultiply=inplace=1,${filter},unpremultiply=inplace=1,setparams=range=tv`;
}

/**
 * The way out of a transparent chain: the 4:2:0 frame a WebM holds, each halved chroma value weighed by the opacity of the
 * four pixels it stands for, with an optional blur of the whole layer, its alpha included, on the way: the luma at the
 * frame's size and the chroma at half of it, as an opaque frame's are. An odd side gets one transparent line for the
 * halving. Primaries and transfer do not come through `mergeplanes`.
 * @param blur - The `gblur` filter, null for none.
 * @returns The filter graph, one input and one output.
 */
export function halved(blur: string | null = null): string {
  const down = `pad=ceil(iw/2)*2:ceil(ih/2)*2:color=black@0,scale=iw/2:ih/2:flags=area${blur === null ? "" : `,${blur}`}`;
  return `scale=flags=neighbor:sws_dither=none,format=yuva444p16le,split[near][far];[near]${blur === null ? "" : `${weighed(blur)},`}${ROUNDED}yuva444p[luma];[far]${weighed(down)},${ROUNDED}yuva444p[chroma];` +
    "[luma][chroma]mergeplanes=0x00111203:yuva420p";
}
