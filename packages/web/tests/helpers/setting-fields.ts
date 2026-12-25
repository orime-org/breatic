// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A setting card's fields as the extract list and the Agent's card show them,
 * measured in the browser: each field's name with its value beside it
 * (inner#2466).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { SETTING_FIELDS, type SettingKind } from '@breatic/shared';
import type { Locator } from 'playwright/test';

/**
 * Two items of a kind: one with every field filled, one with none and a
 * suggestion for each.
 * @param kind - The kind.
 * @param value - What each field holds, or is suggested.
 * @returns The items.
 */
export function filledAndEmpty(kind: SettingKind, value = 'worn brass'): Record<string, unknown>[] {
  const fields: readonly string[] = SETTING_FIELDS[kind];
  return [
    { name: 'Filled', scenes: '1', fields: Object.fromEntries(fields.map((field) => [field, value])), suggestions: [] },
    {
      name: 'Empty',
      scenes: '1',
      fields: Object.fromEntries(fields.map((field) => [field, ''])),
      suggestions: fields.map((field) => ({ field, value, basis: 'scene 1' })),
    },
  ];
}

/** What a card's fields look like. */
export interface FieldsShown {
  /** Each name broken in two or running into its value, and the word furthest out of each cell. */
  wrong: string[];
  /** How far each value starts from where its name starts. */
  valueStarts: number[];
  /** Each column of fields, by where its names start: where each of its values starts, as the page shows it. */
  columns: number[][];
}

/**
 * Measure the fields of one card.
 * @param card - The card.
 * @param language - The interface language.
 * @param kind - The card's kind.
 * @returns What is wrong and where the values start.
 */
export async function fieldsShown(card: Locator, language: string, kind: SettingKind): Promise<FieldsShown> {
  const catalog = JSON.parse(readFileSync(resolve(__dirname, `../../../../locales/${language}.json`), 'utf8')) as {
    spaces: { document: { settings: { field: Record<string, string> } } };
  };
  const names = SETTING_FIELDS[kind].map((field) => catalog.spaces.document.settings.field[field]!);
  return card.evaluate((el, labels) => {
    const wordsIn = (root: Node): { word: string; boxes: DOMRect[] }[] => {
      const words: { word: string; boxes: DOMRect[] }[] = [];
      const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let text = texts.nextNode(); text !== null; text = texts.nextNode()) {
        for (const word of (text.textContent ?? '').matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(text, word.index);
          range.setEnd(text, word.index + word[0].length);
          words.push({ word: word[0], boxes: [...range.getClientRects()] });
        }
      }
      return words;
    };
    // How far a box stands out of a frame at the sides; a line's own box is often taller than its row.
    const out = (box: DOMRect, frame: DOMRect): number => Math.max(frame.left - box.left, box.right - frame.right);
    const rtl = getComputedStyle(el).direction === 'rtl';
    const wrong: string[] = [];
    const columns = new Map<number, number[]>();
    const valueStarts = labels.map((name) => {
      const label = [...el.querySelectorAll('*')].find((one) => one.childElementCount === 0 && one.textContent === name && one.nextElementSibling !== null);
      if (label === undefined) throw new Error(`no field called "${name}" on the card`);
      const value = label.nextElementSibling!;
      const row = label.parentElement!.getBoundingClientRect();
      const cell = row.width > 0 ? row : el.getBoundingClientRect();
      const [labelWords, valueWords] = [wordsIn(label), wordsIn(value)];
      if (valueWords.length === 0) throw new Error(`"${name}" shows no value`);
      const furthest = [...labelWords, ...valueWords]
        .map(({ word, boxes }) => ({ word, by: Math.max(...boxes.map((box) => out(box, cell))) }))
        .reduce((most, one) => (one.by > most.by ? one : most));
      if (furthest.by > 1) wrong.push(`${name}: "${furthest.word}" leaves its cell by ${furthest.by.toFixed(1)} px`);
      for (const { word, boxes } of labelWords) {
        const over = Math.max(0, ...boxes.flatMap((box) => valueWords.flatMap((one) => one.boxes.map((beside) =>
          Math.min(box.bottom, beside.bottom) - Math.max(box.top, beside.top) > 4 ? Math.min(box.right, beside.right) - Math.max(box.left, beside.left) : 0))));
        if (over > 0.5) wrong.push(`${name}: "${word}" covers ${over.toFixed(1)} px of the value beside it`);
        // Chinese, Japanese, Korean and Thai break inside what has no space in it.
        if (/^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Arabic}’]+$/u.test(word) && new Set(boxes.map((box) => Math.round(box.top))).size > 1) wrong.push(`${name}: "${word}" is broken in two`);
      }
      const [from, to] = [label.getBoundingClientRect(), value.getBoundingClientRect()];
      const column = Math.round(rtl ? from.right : from.left);
      columns.set(column, [...(columns.get(column) ?? []), Math.round(rtl ? to.right : to.left)]);
      return Math.round(rtl ? from.right - to.right : to.left - from.left);
    });
    return { wrong, valueStarts, columns: [...columns.values()] };
  }, names);
}
