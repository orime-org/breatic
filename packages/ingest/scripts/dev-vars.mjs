// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which names `.dev.vars.template` lists that a developer's own `.dev.vars`
 * leaves unset. The local file is a copy taken once, so a secret added to the
 * template later is missing from it, and the Worker answers every request
 * with 500 naming it. Only names are compared; values never leave the file.
 */

const ASSIGNMENT = /^([A-Z0-9_]+)=(.*)$/;

/**
 * The names a dev-vars text assigns, with whether each value is non-empty.
 * @param {string} text - The file's text.
 * @returns {Map<string, boolean>} Name to "has a value", in file order.
 */
function assignments(text) {
  const names = new Map();
  for (const line of text.split("\n")) {
    const match = ASSIGNMENT.exec(line.trim());
    if (match === null) continue;
    const value = match[2].trim();
    names.set(match[1], value !== "" && value !== '""' && value !== "''");
  }
  return names;
}

/**
 * The template's names the local file does not set to a non-empty value.
 * @param {string} templateText - `.dev.vars.template`.
 * @param {string | null} localText - The developer's `.dev.vars`, or null when there is none.
 * @returns {string[]} Missing names in template order, each once.
 */
export function missingDevVars(templateText, localText) {
  const local = localText === null ? new Map() : assignments(localText);
  return [...assignments(templateText).keys()].filter((name) => local.get(name) !== true);
}
