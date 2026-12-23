// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from "@typescript-eslint/utils";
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

/** What the rule reports. */
type MessageId = "physicalSide" | "oneWayStep" | "ownDirection";

/** Half a step along the row, which centres an element placed at half its container. */
const HALF_STEP = /translate-x-(?:1\/2|\[-?50%\])/;

/** A step along the row, save half of one and none. */
const STEP = new RegExp(String.raw`^!?-?translate-x-(?!(?:0|1\/2|\[-?50%\])!?$)${LENGTH}!?$`);

/** The inline style keys that name a side, with what to write instead. */
const STYLE_KEYS: Readonly<Record<string, string>> = {
  marginLeft: "marginInlineStart",
  marginRight: "marginInlineEnd",
  paddingLeft: "paddingInlineStart",
  paddingRight: "paddingInlineEnd",
};

/** An element placed at half its container. */
const HALF_WAY = /^(?:left|right)-(?:1\/2|\[50%\])$/;

/** A class whose side is the start or the end of a line. */
const LINE_SIDE = new RegExp(
  String.raw`^!?-?(?:(?:scroll-)?[mp][se]-${LENGTH}|inset-[se]-${LENGTH}|border-[se]${REST}|rounded-(?:[se]|ss|se|es|ee)${REST}|text-(?:start|end))!?$`,
);

/** An overlay's own side, which Radix gives as a side of the screen. */
const SCREEN_SIDE = /(?:^|:)data-\[side=/;

/**
 * A class's variants and its own name. A colon inside brackets belongs to an
 * arbitrary value or variant.
 * @param token - The class with its variants.
 * @returns The variants without their colons, and the index the name starts at.
 */
function variantsOf(token: string): { variants: string[]; start: number } {
  const variants: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < token.length; i += 1) {
    const char = token[i];
    if (char === "[" || char === "(") depth += 1;
    else if (char === "]" || char === ")") depth -= 1;
    else if (char === ":" && depth === 0) {
      variants.push(token.slice(start, i));
      start = i + 1;
    }
  }
  return { variants, start };
}

/**
 * The state a class stands for, whichever direction and order it is written in.
 * @param variants - Its variants.
 * @returns The other variants, in one order.
 */
function stateOf(variants: readonly string[]): string {
  return variants.filter((variant) => variant !== "rtl").sort().join(":");
}

/**
 * Whether a class steps along the row with no step for right to left beside it.
 * @param token - The class with its variants.
 * @param mirrored - The states the string gives a right-to-left step for.
 * @returns True when the step goes the wrong way there.
 */
function stepsOneWay(token: string, mirrored: ReadonlySet<string>): boolean {
  const { variants, start } = variantsOf(token);
  return STEP.test(token.slice(start))
    && !variants.some((variant) => variant === "rtl" || variant === "ltr" || variant.startsWith("data-[side="))
    && !mirrored.has(stateOf(variants));
}

/**
 * The logical spelling of a class that names a physical side.
 * @param token - The class with its variants.
 * @param centred - Whether its string also steps back by half.
 * @returns The class to write instead, or null when it names no side.
 */
function logicalForm(token: string, centred: boolean): string | null {
  const { start } = variantsOf(token);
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
 * Whether an element is given one direction of its own.
 * @param element - The element's opening tag.
 * @returns True for `dir='auto'`, `'ltr'` or `'rtl'`, in quotes or braces.
 */
function hasOwnDirection(element: TSESTree.JSXOpeningElement): boolean {
  return element.attributes.some((attribute) => {
    if (attribute.type !== AST_NODE_TYPES.JSXAttribute || attribute.name.name !== "dir") return false;
    const value = attribute.value?.type === AST_NODE_TYPES.JSXExpressionContainer ? attribute.value.expression : attribute.value;
    return value?.type === AST_NODE_TYPES.Literal && /^(?:auto|ltr|rtl)$/.test(String(value.value));
  });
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
 * A step along the row (`translate-x-4`) has no logical class, so it stands
 * beside its own `rtl:` step; an inline style's `marginLeft` has one.
 * On an element with a `dir` of its own the start is that element's, not its
 * row's: a gap or a line meant for the row goes on an element around it.
 */
export const logicalDirection: TSESLint.RuleModule<MessageId, []> = createRule<[], MessageId>({
  name: "logical-direction",
  meta: {
    type: "problem",
    docs: { description: "Class names use start and end, not left and right" },
    fixable: "code",
    schema: [],
    messages: {
      physicalSide:
        "{{name}} names a side of the screen, which is wrong in a right-to-left language. Write {{logical}}, or put `direction:allow` and the reason on the line when it must stay on that side.",
      oneWayStep:
        "{{name}} moves the wrong way in a right-to-left language. Put the opposite step beside it under `rtl:`, or put `direction:allow` and the reason on the line when it must move that way.",
      ownDirection:
        "{{name}} follows this element's own `dir`, not the row it stands in. Put it on an element around this one, or put `direction:allow` and the reason on the line when it belongs to the words.",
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
      const tokens = [...source.matchAll(/[^\s"'`]+/g)];
      const mirrored = new Set(tokens.flatMap(([token]) => {
        const { variants, start } = variantsOf(token);
        return variants.includes("rtl") && /^!?-?translate-x-/.test(token.slice(start)) ? [stateOf(variants)] : [];
      }));
      for (const found of tokens) {
        const name = found[0];
        const logical = logicalForm(name, centred);
        if (logical === null && !stepsOneWay(name, mirrored)) continue;
        const from = node.range[0] + found.index;
        const loc = { start: context.sourceCode.getLocFromIndex(from), end: context.sourceCode.getLocFromIndex(from + name.length) };
        if (allowed.has(loc.start.line)) continue;
        if (logical === null) {
          context.report({ node, loc, messageId: "oneWayStep", data: { name } });
          continue;
        }
        context.report({
          node,
          loc,
          messageId: "physicalSide",
          data: { name, logical },
          fix: (fixer) => fixer.replaceTextRange([from, from + name.length], logical),
        });
      }
    }

    /**
     * Reports the classes of an element's own `className` that name a side of its own direction.
     * @param node - The literal or template chunk.
     */
    function checkOwn(node: TSESTree.Literal | TSESTree.TemplateElement): void {
      let at: TSESTree.Node | undefined = node.parent;
      while (at && at.type !== AST_NODE_TYPES.JSXAttribute) at = at.parent;
      if (!at || at.name.name !== "className" || at.parent.type !== AST_NODE_TYPES.JSXOpeningElement || !hasOwnDirection(at.parent)) return;
      for (const found of context.sourceCode.getText(node).matchAll(/[^\s"'`]+/g)) {
        const name = found[0];
        const { variants, start } = variantsOf(name);
        if (!LINE_SIDE.test(name.slice(start)) || variants.includes("rtl") || variants.includes("ltr")) continue;
        const from = node.range[0] + found.index;
        const loc = { start: context.sourceCode.getLocFromIndex(from), end: context.sourceCode.getLocFromIndex(from + name.length) };
        if (!allowed.has(loc.start.line)) context.report({ node, loc, messageId: "ownDirection", data: { name } });
      }
    }

    return {
      Literal: (node: TSESTree.Literal): void => {
        if (typeof node.value !== "string") return;
        check(node);
        checkOwn(node);
      },
      TemplateElement: (node: TSESTree.TemplateElement): void => {
        check(node);
        checkOwn(node);
      },
      "JSXAttribute[name.name='style'] > JSXExpressionContainer > ObjectExpression > Property": (node: TSESTree.Property): void => {
        const name = node.key.type === AST_NODE_TYPES.Identifier && !node.computed ? node.key.name : node.key.type === AST_NODE_TYPES.Literal ? String(node.key.value) : "";
        const logical = STYLE_KEYS[name];
        if (logical === undefined || allowed.has(node.loc.start.line)) return;
        context.report({ node: node.key, messageId: "physicalSide", data: { name, logical } });
      },
    };
  },
});
