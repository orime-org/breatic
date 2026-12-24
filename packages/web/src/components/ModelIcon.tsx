// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

/**
 * Self-drawn, monochrome (black/white/grey via `currentColor`) marks for the
 * model picker, one per model vendor. Each EVOKES the vendor's real logo
 * rather than reproducing the trademarked artwork; where reproducing it would
 * be reproducing the trademark itself, or no vendor mark is recognisable (an
 * open model served by the gateway), the mark names what the model does
 * instead (`qwen`, `sonilo`, `vocal-isolator`, `infinitetalk`, `rife`,
 * `video-restorer`, `flashvsr`).
 * ByteDance's Seed models all carry `seedream`.
 *
 * Every model a picker offers names one of these, and every one of these is
 * named by such a model: there is deliberately NO generic "unknown model"
 * fallback (user 2026-07-09), and `ModelIcon.test.tsx` walks the yaml both
 * ways.
 */
const MARKS: Readonly<Record<string, React.JSX.Element>> = {
  // A banana crescent.
  'nano-banana': (
    <path d='M5.6 4.7C5 11 9.2 16.6 16.7 17.7 18.2 17.9 18.6 16.5 17.2 16 11.7 13.9 9 9.6 8.1 4.6 7.8 3.2 6 3.3 5.6 4.7Z' />
  ),
  // Four uneven vertical bars (equaliser-style), evoking ByteDance Seed.
  seedream: (
    <>
      <rect x='3.4' y='9' width='3' height='11' rx='1' />
      <rect x='8.5' y='4' width='3' height='16' rx='1' />
      <rect x='13.6' y='11' width='3' height='9' rx='1' />
      <rect x='18' y='6.5' width='2.6' height='13.5' rx='1' />
    </>
  ),
  // A wave: three rising bars, the shape a music model's output takes.
  minimax: (
    <>
      <rect x='3.6' y='10' width='3.2' height='10' rx='1.2' />
      <rect x='10.4' y='4' width='3.2' height='16' rx='1.2' />
      <rect x='17.2' y='7.5' width='3.2' height='12.5' rx='1.2' />
    </>
  ),
  // Two upright bars, reading as the "11" the vendor is named for.
  elevenlabs: (
    <>
      <rect x='6.2' y='3.6' width='4' height='16.8' rx='0.6' />
      <rect x='13.8' y='3.6' width='4' height='16.8' rx='0.6' />
    </>
  ),
  // Two rows of teeth, for Resemble AI's Chatterbox.
  resemble: (
    <>
      <path d='M3 9.4V7.6C3 5.1 7 3.6 12 3.6s9 1.5 9 4v1.8a1.6 1.6 0 0 1-1.6 1.6h-2.2V8.8h-1.6V11h-2.8V8.8h-1.6V11H8.4V8.8H6.8V11H4.6A1.6 1.6 0 0 1 3 9.4Z' />
      <path d='M3 14.6v1.8c0 2.5 4 4 9 4s9-1.5 9-4v-1.8a1.6 1.6 0 0 0-1.6-1.6h-2.2v2.2h-1.6V13h-2.8v2.2h-1.6V13H8.4v2.2H6.8V13H4.6A1.6 1.6 0 0 0 3 14.6Z' />
    </>
  ),
  // A microphone on its stand.
  qwen: (
    <>
      <rect x='9' y='2.6' width='6' height='10.8' rx='3' />
      <path d='M5.6 11.2A1.1 1.1 0 0 0 3.4 11.2 8.7 8.7 0 0 0 10.9 19.8V21.2A1.1 1.1 0 0 0 13.1 21.2V19.8A8.7 8.7 0 0 0 20.6 11.2 1.1 1.1 0 0 0 18.4 11.2 6.5 6.5 0 0 1 5.6 11.2Z' />
    </>
  ),
  // A sound spreading from a point: a dot with two arcs opening off it.
  sonilo: (
    <>
      <circle cx='4.5' cy='12' r='2.2' />
      <path d='M8.87 6.79A6.8 6.8 0 0 1 8.87 17.21L7.84 15.98A5.2 5.2 0 0 0 7.84 8.02Z' />
      <path d='M11.19 4.03A10.4 10.4 0 0 1 11.19 19.97L10.16 18.74A8.8 8.8 0 0 0 10.16 5.26Z' />
    </>
  ),
  // Three interlaced loops, evoking OpenAI's knot.
  openai: (
    <g fill='none' stroke='currentColor' strokeWidth='1.9'><ellipse cx='12' cy='12' rx='3.6' ry='8.4' /><ellipse cx='12' cy='12' rx='3.6' ry='8.4' transform='rotate(60 12 12)' /><ellipse cx='12' cy='12' rx='3.6' ry='8.4' transform='rotate(120 12 12)' /></g>
  ),
  // A broken X, evoking xAI's slash mark.
  xai: (
    <><path d='M3.5 4h4.2l12.8 16h-4.2Z' /><path d='M20.5 4h-3.4l-4.6 5.8 1.7 2.1Z' /><path d='M3.5 20h3.4l3.9-4.9-1.7-2.1Z' /></>
  ),
  // An infinity loop, evoking Meta's mark.
  meta: (
    <g fill='none' stroke='currentColor' strokeWidth='2.4' strokeLinejoin='round'><path d='M3.6 12c0-4.3 2.4-6.2 4.4-6.2 3.2 0 5.2 4.6 8 9.4 1 1.7 1.9 3 3.1 3 1.2 0 1.3-1.9 1.3-6.2 0-4.3-2.4-6.2-4.4-6.2-3.2 0-5.2 4.6-8 9.4-1 1.7-1.9 3-3.1 3-1.2 0-1.3-1.9-1.3-6.2Z' /></g>
  ),
  // A four-pointed spark, for Krea.
  krea: (
    <path d='M12 2.5c.7 4.6 2.9 6.8 7.5 7.5-4.6.7-6.8 2.9-7.5 7.5-.7-4.6-2.9-6.8-7.5-7.5 4.6-.7 6.8-2.9 7.5-7.5Z' />
  ),
  // A letter set in a frame: the lettering Ideogram is known for.
  ideogram: (
    <><path fill='none' stroke='currentColor' strokeWidth='2' d='M4 4h16v16H4Z' /><path d='M10.6 10.2h2.8v7h-2.8Z' /><circle cx='12' cy='7.6' r='1.5' /></>
  ),
  // A pen nib: the vector work Recraft is known for.
  recraft: (
    <><path fillRule='evenodd' d='M12 2.5 18 11 15.6 17.4H8.4L6 11ZM11.2 10.4V14.4H12.8V10.4A1.5 1.5 0 1 0 11.2 10.4Z' /><rect x='8' y='18.6' width='8' height='2.9' rx='1' /></>
  ),
  // Three flowing lines, for Sourceful's Riverflow.
  sourceful: (
    <g fill='none' stroke='currentColor' strokeWidth='2.2' strokeLinecap='round'><path d='M3 7c3-2.6 6-2.6 9 0s6 2.6 9 0' /><path d='M3 12c3-2.6 6-2.6 9 0s6 2.6 9 0' /><path d='M3 17c3-2.6 6-2.6 9 0s6 2.6 9 0' /></g>
  ),
  // A faceted crystal, for Clarity AI's Crystal upscaler.
  clarity: (
    <><path fillRule='evenodd' d='M6.2 3.5h11.6L22 9.2 12 21 2 9.2ZM7.2 5.3 5 8.4h4.1ZM12 5.3 10.2 8.4h3.6ZM16.8 5.3 14.9 8.4H19ZM5.4 10.2 10.6 16.4 8.9 10.2ZM10.8 10.2 12 17.3 13.2 10.2ZM15.1 10.2 13.4 16.4 18.6 10.2Z' /></>
  ),
  // A figure inside a dashed frame: a subject cut from its background.
  bria: (
    <><circle cx='12' cy='9' r='3.2' /><path d='M5.8 19.2c.6-3.6 3.1-5.6 6.2-5.6s5.6 2 6.2 5.6Z' /><path fill='none' stroke='currentColor' strokeWidth='1.6' strokeDasharray='2.2 2' d='M2.8 2.8h18.4v18.4H2.8Z' /></>
  ),
  // A four-point sparkle, evoking Google Gemini.
  gemini: (
    <><path d='M12 2c.8 5.6 4.4 9.2 10 10-5.6.8-9.2 4.4-10 10-.8-5.6-4.4-9.2-10-10 5.6-.8 9.2-4.4 10-10Z' /></>
  ),
  // Two beamed notes, for Mureka's songs.
  mureka: (
    <><path d='M9 4.6 20 2.6v12.9a3 3 0 1 1-2-2.8V7.4l-7 1.3v9.1a3 3 0 1 1-2-2.8Z' /></>
  ),
  // A half sun rising over a wave, for Suno's songs.
  suno: (
    <><path d='M6.5 13.4a5.5 5.5 0 0 1 11 0Z' /><path d='M2.6 17.8c1.6-1.6 3.2-1.6 4.7 0s3.1 1.6 4.7 0 3.1-1.6 4.7 0 3.1 1.6 4.7 0' fill='none' stroke='currentColor' strokeWidth='2' strokeLinecap='round' /></>
  ),
  // A point bursting outward, for Mirelo's sound effects.
  mirelo: (
    <><circle cx='12' cy='12' r='3' /><g stroke='currentColor' strokeWidth='2.2' strokeLinecap='round'><path d='M12 2.6v3M12 18.4v3M2.6 12h3M18.4 12h3M5.4 5.4l2.1 2.1M16.5 16.5l2.1 2.1M18.6 5.4l-2.1 2.1M7.5 16.5l-2.1 2.1' /></g></>
  ),
  // A two-part circle with a dot in each half, evoking Tencent Hunyuan.
  hunyuan: (
    <><path fillRule='evenodd' d='M12 2.5a9.5 9.5 0 1 1 0 19 9.5 9.5 0 0 1 0-19Zm0 1.9a7.6 7.6 0 0 0 0 15.2 3.8 3.8 0 0 1 0-7.6 3.8 3.8 0 0 0 0-7.6Zm0 10.1a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6Z' /><circle cx='12' cy='8.2' r='1.3' /></>
  ),
  // A speech bubble, for Inworld's voices.
  inworld: (
    <><path d='M4 4.2h16a1.8 1.8 0 0 1 1.8 1.8v9.6a1.8 1.8 0 0 1-1.8 1.8h-8.6L6.4 21v-3.6H4a1.8 1.8 0 0 1-1.8-1.8V6A1.8 1.8 0 0 1 4 4.2Z' /></>
  ),
  // A waveform with its middle bar drawn out: what the model does, pulling the voice.
  'vocal-isolator': (
    <><rect x='2.6' y='9.5' width='2' height='5' rx='1' /><rect x='5.8' y='6.5' width='2' height='11' rx='1' /><rect x='9' y='8.5' width='2' height='7' rx='1' /><rect x='13' y='4' width='2' height='16' rx='1' opacity='.35' /><rect x='16.2' y='7.5' width='2' height='9' rx='1' /><rect x='19.4' y='10' width='2' height='4' rx='1' /></>
  ),
  // A zigzag W, for Alibaba Wan.
  alibaba: (
    <g fill='none' stroke='currentColor' strokeWidth='2.6' strokeLinecap='round' strokeLinejoin='round'><path d='M3 6l4 12 5-9 5 9 4-12' /></g>
  ),
  // A bold rounded P, evoking PixVerse's lettermark.
  pixverse: (
    <><path fillRule='evenodd' d='M6 3h7a6 6 0 0 1 0 12h-3v6H6Zm4 4v4h3a2 2 0 0 0 0-4Z' /></>
  ),
  // A rounded triangle, evoking Kling's mark.
  kling: (
    <><path d='M6.3 3.2c-1.4-.8-3.1.2-3.1 1.8v14c0 1.6 1.7 2.6 3.1 1.8l12.1-7c1.4-.8 1.4-2.8 0-3.6Z' /></>
  ),
  // Three slanted bars, after the MAGI mark of Sand AI.
  sandai: (
    <><path d='M3 8.5 7 5.5v13l-4 3Z' /><path d='M9.5 4.5 14 1v17.5l-4.5 3.5Z' /><path d='M16.5 5.5 20.5 2.5v13l-4 3Z' /></>
  ),
  // An open triangle, evoking Black Forest Labs.
  flux: (
    <><path fillRule='evenodd' d='M12 3 22 20.5H2Zm0 5.4-5.3 9.2h10.6Z' /></>
  ),
  // A pair of lips, for Sync's lipsync.
  sync: (
    <><path d='M2.5 11.6c2.6-3.4 5.7-5.1 7.5-5.1 1 0 1.5.5 2 .5s1-.5 2-.5c1.8 0 4.9 1.7 7.5 5.1-2.4-.6-6.1-.7-9.5-.7s-7.1.1-9.5.7Z' /><path d='M2.5 12.6c2.4.5 6.1.8 9.5.8s7.1-.3 9.5-.8c-2.2 3.4-5.5 5.4-9.5 5.4s-7.3-2-9.5-5.4Z' /></>
  ),
  // An aperture, for Lightricks LTX.
  ltx: (
    <><path fillRule='evenodd' d='M12 2.5a9.5 9.5 0 1 1 0 19 9.5 9.5 0 0 1 0-19Zm0 1.9a7.6 7.6 0 1 0 0 15.2 7.6 7.6 0 0 0 0-15.2Z' /><path d='M12 5 16.2 9.5 14.6 15.4 9.4 15.4 7.8 9.5Z' /></>
  ),
  // A face with an open mouth: what the model does, a talking head.
  infinitetalk: (
    <><path fillRule='evenodd' d='M12 2.5a9.5 9.5 0 1 1 0 19 9.5 9.5 0 0 1 0-19Zm0 1.9a7.6 7.6 0 1 0 0 15.2 7.6 7.6 0 0 0 0-15.2Z' /><circle cx='9' cy='10' r='1.3' /><circle cx='15' cy='10' r='1.3' /><ellipse cx='12' cy='15.4' rx='2.6' ry='1.7' /></>
  ),
  // A faint frame between two frames: what the model does, interpolation.
  rife: (
    <><rect x='2.5' y='6' width='7' height='12' rx='1.4' /><rect x='14.5' y='6' width='7' height='12' rx='1.4' /><rect x='10.6' y='8' width='2.8' height='8' rx='1' opacity='.45' /></>
  ),
  // A film frame with a sparkle in it: what the model does, restoration.
  'video-restorer': (
    <><path fillRule='evenodd' d='M4 5h16a1.5 1.5 0 0 1 1.5 1.5v11A1.5 1.5 0 0 1 20 19H4a1.5 1.5 0 0 1-1.5-1.5v-11A1.5 1.5 0 0 1 4 5Zm.4 1.9v10.2h15.2V6.9Z' /><path d='M12 8.2 13 11l2.8 1-2.8 1-1 2.8-1-2.8-2.8-1 2.8-1Z' /></>
  ),
  // A small frame growing into a large one: what the model does, upscaling worn footage.
  flashvsr: (
    <><rect x='2.5' y='12.5' width='7' height='7' rx='1.2' /><path fillRule='evenodd' d='M5 3.5h14A1.5 1.5 0 0 1 20.5 5v14a1.5 1.5 0 0 1-1.5 1.5h-7v-1.9h6.6V5.4H6.9V10H5V5A1.5 1.5 0 0 1 5 3.5Z' /><path d='M11.5 7.5h5v5h-1.6V10.2l-3 3-1.1-1.1 3-3h-2.3Z' /></>
  ),
  // A pruned branch: the vendor's name, Pruna.
  pruna: (
    <><path d='M11 21.5V9.6L6.4 5l1.3-1.3L12 8V2.5h1.8v7.2l3.5-3.5 1.3 1.3-4.8 4.8v9.2Z' /><circle cx='6' cy='3.6' r='1.4' /><circle cx='18.4' cy='6.4' r='1.4' /></>
  ),
};

/** The icon names this registry covers — the generatable-model vendors. */
export const MODEL_ICON_NAMES: readonly string[] = Object.keys(MARKS);

interface ModelIconProps {
  /** The model's config `icon` name (may be absent on a malformed catalog entry). */
  name: string | undefined;
  /** Sizing / colour classes (the picker passes `h-4 w-4` etc.). */
  className?: string;
}

/**
 * Renders the brand mark for a model's `icon` name, or nothing when the name is
 * absent or unmapped (no fallback icon — a genuine model always has a mark; a
 * miss is a config bug to fix, not a case to paper over). The mark inherits the
 * current text colour, so the picker's `text-*` class drives its black/white/grey.
 * @param root0 - Component props.
 * @param root0.name - The model's config icon name.
 * @param root0.className - Sizing / colour classes forwarded to the svg.
 * @returns The brand mark svg, or null.
 */
export function ModelIcon({
  name,
  className,
}: ModelIconProps): React.JSX.Element | null {
  const mark = name ? MARKS[name] : undefined;
  if (!mark) return null;
  return (
    <svg
      data-testid={`model-icon-${name}`}
      viewBox='0 0 24 24'
      fill='currentColor'
      aria-hidden='true'
      className={className}
    >
      {mark}
    </svg>
  );
}
