// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Cutting a long document into the sections the extract tool reads one call
 * at a time, and what a later section carries from the ones before it
 * (inner#2142 design 17.6). The document is the Markdown the extract request
 * sends, so headings are lines that start with `#`.
 */

/** A Markdown heading line, its level in the first group. */
const HEADING = /^(#{1,6}) .*$/gm;

/**
 * The document's lines, each with its line break.
 * @param text - Some text.
 * @returns Its lines; joined they are the text.
 */
function linesOf(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/**
 * A heading's part that is longer than the limit, cut between whole lines,
 * and a line longer than the limit cut at the limit.
 * @param text - The part.
 * @param max - The longest a section may be.
 * @returns Its pieces, in order.
 */
function splitLines(text: string, max: number): string[] {
  const pieces: string[] = [];
  let current = "";
  for (const line of linesOf(text)) {
    if (current !== "" && current.length + line.length > max) {
      pieces.push(current);
      current = "";
    }
    if (line.length <= max) {
      current += line;
      continue;
    }
    for (let at = 0; at < line.length; at += max) pieces.push(line.slice(at, at + max));
  }
  if (current !== "") pieces.push(current);
  return pieces;
}

/**
 * The sections of a document: whole heading parts gathered up to the limit,
 * a part longer than the limit cut between its lines.
 * @param document - The document's Markdown.
 * @param max - The longest a section may be, `extract_section_chars`.
 * @returns The sections, in order; joined they are the document.
 */
export function splitSections(document: string, max: number): string[] {
  const sections: string[] = [];
  let current = "";
  for (const part of document.split(/(?=^#{1,6} )/m)) {
    if (current !== "" && current.length + part.length > max) {
      sections.push(current);
      current = "";
    }
    if (part.length <= max) {
      current += part;
      continue;
    }
    sections.push(...splitLines(part, max));
  }
  if (current !== "" || sections.length === 0) sections.push(current);
  return sections;
}

/**
 * What a later section carries from the ones before it.
 * @param sections - The document's sections.
 * @param index - Which section.
 * @param maxTail - The longest the previous section's end may be, `extract_context_chars`.
 * @returns The headings in effect where the section starts, none when it
 *   starts with one, and the previous section's end from its last heading,
 *   kept to whole lines within the limit.
 */
export function sectionContext(sections: readonly string[], index: number, maxTail: number): { headings: string[]; tail: string } {
  if (index === 0) return { headings: [], tail: "" };
  const levels: string[] = [];
  if (!/^#{1,6} /.test(sections[index] ?? "")) {
    for (const match of sections.slice(0, index).join("").matchAll(HEADING)) {
      const level = match[1]!.length;
      levels.length = level - 1;
      levels[level - 1] = match[0];
    }
  }
  const previous = sections[index - 1] ?? "";
  const last = [...previous.matchAll(HEADING)].at(-1)?.index ?? 0;
  let tail = previous.slice(last);
  if (tail.length > maxTail) {
    const kept: string[] = [];
    let length = 0;
    for (const line of linesOf(tail).reverse()) {
      if (length + line.length > maxTail) break;
      kept.unshift(line);
      length += line.length;
    }
    tail = kept.length > 0 ? kept.join("") : tail.slice(-maxTail);
  }
  return { headings: levels.filter((heading) => heading !== undefined), tail };
}

/**
 * The highest scene number an item's scenes name.
 * @param scenes - Its scenes, such as "1, 3, 5".
 * @returns The highest number, 0 when it names none.
 */
export function highestScene(scenes: string): number {
  return Math.max(0, ...[...scenes.matchAll(/\d+/g)].map((match) => Number(match[0])));
}
