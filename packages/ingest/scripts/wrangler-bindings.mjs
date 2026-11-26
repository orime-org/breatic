// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which bindings the template declares that a developer's own `wrangler.toml`
 * lacks. The local file is a copy taken once, so a binding added to the
 * template later is missing from it, and wrangler starts anyway: every route
 * that reaches the binding then answers 500.
 */

/**
 * The top-level binding names of a wrangler config, in file order.
 * @param {string} text - The config's text.
 * @returns {string[]} The `name` of each `[[durable_objects.bindings]]` block
 *   and the `binding` of every other `[[...]]` block, outside `[env.*]`.
 */
function topLevelBindings(text) {
  const top = (text.split(/^\[env\./m)[0] ?? "")
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
  const names = [];
  for (const block of top.split(/^(?=\[\[)/m)) {
    const header = /^\[\[([^\]]+)\]\]/.exec(block);
    if (header === null) continue;
    const key = header[1] === "durable_objects.bindings" ? "name" : "binding";
    const body = block.slice(header[0].length).split(/^\[/m)[0] ?? "";
    const value = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, "m").exec(body);
    if (value !== null) names.push(value[1]);
  }
  return names;
}

/**
 * The template's top-level bindings the local config does not declare.
 * @param {string} templateText - `wrangler.toml.template`.
 * @param {string} localText - The developer's `wrangler.toml`.
 * @returns {string[]} Missing names in template order, each once.
 */
export function missingBindings(templateText, localText) {
  const local = new Set(topLevelBindings(localText));
  return [...new Set(topLevelBindings(templateText))].filter((name) => !local.has(name));
}
