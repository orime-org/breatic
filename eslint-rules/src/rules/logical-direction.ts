// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import type { TSESLint, TSESTree } from "@typescript-eslint/utils";
import { createRule } from "#rules/create-rule";
import { allowMarkerLines } from "#rules/source-visitors";

/** A length, fraction, keyword or arbitrary value a side class takes. */
const LENGTH = String.raw`(?:\d+(?:\.\d+)?(?:\/\d+)?|px|full|auto|\[[^\s]*\]|\([^\s]*\))`;

/** What may follow a class's side: a width, a colour, a size. */
const REST = String.raw`(?:-[^\s]+)?`;

/** The physical classes, each as what stands before the side, the side and what follows it. */
const FAMILIES: readonly RegExp[] = [
  new RegExp(`^(?<before>(?:scroll-)?[mp])(?<side>[lr])(?<after>-${LENGTH})$`),
  new RegExp(`^(?<before>)(?<side>left|right)(?<after>-${LENGTH})$`),
  /^(?<before>(?:text|float|clear)-)(?<side>left|right)(?<after>)$/,
  new RegExp(`^(?<before>border-)(?<side>[lr])(?<after>${REST})$`),
  new RegExp(`^(?<before>rounded-)(?<side>[tb]?[lr])(?<after>${REST})$`),
  new RegExp(`^(?<before>slide-(?:in-from|out-to)-)(?<side>left|right)(?<after>${REST})$`),
];

/** The logical word for each side. */
const LOGICAL: Readonly<Record<string, string>> = { l: "s", r: "e", tl: "ss", tr: "se", bl: "es", br: "ee", left: "start", right: "end" };

/** Half a step along the row, which centres an element placed at half its container. */
const HALF_STEP = /translate-x-(?:1\/2|\[-?50%\])/;

/** An element placed at half its container. */
const HALF_WAY = /^(?:left|right)-(?:1\/2|\[50%\])$/;

/** An overlay's own side, which Radix gives as a side of the screen. */
const SCREEN_SIDE = /(?:^|:)data-\[side=/;

/**
 * Where a class's own name starts, after its variants. A colon inside
 * brackets belongs to an arbitrary value or variant.
 * @param token - The class with its variants.
 * @returns The index after the last variant.
 */
function nameStart(token: string): number {
  let depth = 0;
  let start = 0;
  for (let i = 0; i < token.length; i += 1) {
    const char = token[i];
    if (char === "[" || char === "(") depth += 1;
    else if (char === "]" || char === ")") depth -= 1;
    else if (char === ":" && depth === 0) start = i + 1;
  }
  return start;
}

/**
 * The logical spelling of a class that names a physical side.
 * @param token - The class with its variants.
 * @param centred - Whether its string also steps back by half.
 * @returns The class to write instead, or null when it names no side.
 */
function logicalForm(token: string, centred: boolean): string | null {
  const start = nameStart(token);
  const variants = token.slice(0, start);
  if (/(?:^|:)(?:rtl|ltr):/.test(variants)) return null;
  const [, before = "", name = "", after = ""] = /^(!?-?)(.*?)(!?)$/.exec(token.slice(start)) ?? [];
  if (centred && HALF_WAY.test(name)) return null;
  if (SCREEN_SIDE.test(variants) && name.startsWith("slide-")) return null;
  for (const family of FAMILIES) {
    const parts = family.exec(name)?.groups;
    if (parts === undefined) continue;
    const { before: prefix = "", side = "", after: rest = "" } = parts;
    // A bare position is spelled inset-s and inset-e.
    const logical = prefix === "" ? `inset-${side === "left" ? "s" : "e"}` : `${prefix}${LOGICAL[side] ?? side}`;
    return `${variants}${before}${logical}${rest}${after}`;
  }
  return null;
}

/**
 * A class names the start or end of a line, never the left or right of the
 * screen (inner#2466).
 *
 * The interface also runs right to left, where `ml-2` puts the space on the
 * wrong side. The logical classes mean the same thing left to right and turn
 * over by themselves. A place that is a side of the screen whatever the
 * language (a picture's coordinates) carries `direction:allow` and the reason
 * on its line; a class under `rtl:` or `ltr:` states its direction itself.
 */
export const logicalDirection: TSESLint.RuleModule<"physicalSide", []> = createRule<[], "physicalSide">({
  name: "logical-direction",
  meta: {
    type: "problem",
    docs: { description: "Class names use start and end, not left and right" },
    fixable: "code",
    schema: [],
    messages: {
      physicalSide:
        "{{name}} names a side of the screen, which is wrong in a right-to-left language. Write {{logical}}, or put `direction:allow` and the reason on the line when it must stay on that side.",
    },
  },
  defaultOptions: [],
  create(context) {
    const allowed = allowMarkerLines(context.sourceCode, "direction:allow");

    /**
     * Reports every class of a string that names a side.
     * @param node - The literal or template chunk.
     */
    function check(node: TSESTree.Literal | TSESTree.TemplateElement): void {
      const source = context.sourceCode.getText(node);
      const centred = HALF_STEP.test(source);
      for (const found of source.matchAll(/[^\s"'`]+/g)) {
        const name = found[0];
        const logical = logicalForm(name, centred);
        if (logical === null) continue;
        const from = node.range[0] + found.index;
        const loc = { start: context.sourceCode.getLocFromIndex(from), end: context.sourceCode.getLocFromIndex(from + name.length) };
        if (allowed.has(loc.start.line)) continue;
        context.report({
          node,
          loc,
          messageId: "physicalSide",
          data: { name, logical },
          fix: (fixer) => fixer.replaceTextRange([from, from + name.length], logical),
        });
      }
    }

    return {
      Literal: (node: TSESTree.Literal): void => {
        if (typeof node.value === "string") check(node);
      },
      TemplateElement: check,
    };
  },
});
