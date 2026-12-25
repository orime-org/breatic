// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Turning a byte count into something a person reads.
 *
 * The membership panel shows one, whose ceilings arrive exactly as
 * `config/membership.yaml` holds them; the canvas tells a user how large a
 * file is against the ceiling a run will take; and the server says the same
 * ceiling when it refuses the run (inner#1305). Every one of those numbers is
 * binary, and the browser and the server must print it alike.
 */

import { isolate } from "@shared/i18n/text-direction.js";

const UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"] as const;

/**
 * Render a byte count in the largest binary unit that leaves it above one.
 *
 * Binary units and not decimal ones, because the configured values are
 * binary: `5 GiB` in the file is `5 * 1024³`, and calling that "5.4 GB" would
 * print a number nobody wrote. A whole value stays whole (`200 GiB`); a
 * measured one, which usage always is, keeps one decimal (`38.4 GiB`, in
 * German `38,4 GiB`).
 * @param bytes - A non-negative byte count.
 * @param locale - The language it is read in.
 * @returns The count with its unit, for example `200 GiB` or `38.4 GiB`.
 */
export function formatBytes(bytes: number, locale: string): string {
  let index = 0;
  let value = bytes;
  while (value >= 1024 && index < UNITS.length - 1) {
    value /= 1024;
    index += 1;
  }
  // `Number()` drops a trailing `.0`, so a whole number of GiB reads as the
  // integer somebody configured rather than as a measurement.
  let shown = Number(value.toFixed(1));
  // Rounding can push the figure up to a number its unit does not have:
  // 1048575 bytes is 1023.999 KiB, which rounds to "1024 KiB" — a reading this
  // scale never produces. Carrying it into the next unit is what the promise
  // above ("the largest unit that leaves it above one") actually says.
  if (shown >= 1024 && index < UNITS.length - 1) {
    shown = 1;
    index += 1;
  }
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false }).format(shown);
  return isolate(`${number} ${UNITS[index]}`, locale);
}
