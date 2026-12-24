// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from "@typescript-eslint/utils";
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
type MessageId = "physicalSide" | "oneWayStep" | "ownDirection" | "cutDirection" | "tipDirection" | "bareWords" | "bareParameter";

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

/** A class that cuts its element's words short. */
const CUTS = /^!?(?:truncate|text-ellipsis|line-clamp-(?!none!?$)[^\s]+)!?$/;

/** The functions whose words are the interface's own. */
const OWN_WORDS: ReadonlySet<string> = new Set(["t", "tRich"]);

/** The functions that write a sentence from a message, as the callers name them. */
const SENTENCES: ReadonlySet<string> = new Set([...OWN_WORDS, "translate"]);

/** Those, and what keeps each part a user wrote in one piece: enough where nothing is cut. */
const WHOLE_WORDS: ReadonlySet<string> = new Set([...SENTENCES, "withNames", "cutNames", "renderSlottedText", "valuesLine", "isolate", "bdi"]);

/** The element that holds a tooltip's words. */
const TOOLTIP: ReadonlySet<string> = new Set(["TooltipContent"]);

/** The elements that give what is in them a direction of its own: a `<bdi>`, and a menu's item, which does so itself. */
const ISOLATES: ReadonlySet<string> = new Set(["bdi", "SelectItem"]);

/** The names that hold a user's or the Agent's words, whatever they stand on. */
const USER_WORDS: ReadonlySet<string> = new Set([
  "actorName", "studioName", "projectName", "buyerName", "styleName", "spaceName", "documentName", "username", "email", "slug",
  "caption", "rationale", "modelNote", "suggestion", "suggestionBasis",
]);

/** Those, and the ones that do so only as a property: a variable `name` is as often the interface's. */
const USER_FIELDS: ReadonlySet<string> = new Set([...USER_WORDS, "name", "request"]);

/** What a sentence can take as it is: the interface's words, and what keeps a part in one piece. */
const PIECES: ReadonlySet<string> = new Set([...SENTENCES, "isolate", "slotMarker"]);

/** The places in a sentence that a user's, the Agent's or a model's words fill. */
const USER_PARAMETERS: ReadonlySet<string> = new Set([
  "email", "filename", "query", "host", "style", "basis", "scenes", "contract", "oldSlug", "newSlug", "studio", "project", "space", "spaceName",
  "document", "inviterName", "said", "request", "base",
]);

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
 * Whether an element is given a direction, whatever it is.
 * @param element - The element's opening tag.
 * @returns True when it has a `dir`.
 */
function hasDirection(element: TSESTree.JSXOpeningElement): boolean {
  return element.attributes.some((attribute) => attribute.type === AST_NODE_TYPES.JSXAttribute && attribute.name.name === "dir");
}

/**
 * Whether a function or an element is one of the named ones.
 * @param node - What is called, or the element's name.
 * @param names - The names.
 * @returns True when it is.
 */
function isNamed(node: TSESTree.Node, names: ReadonlySet<string>): boolean {
  return (node.type === AST_NODE_TYPES.Identifier || node.type === AST_NODE_TYPES.JSXIdentifier) && names.has(node.name);
}

/** The function that keeps a part of a sentence in one piece. */
const PIECE: ReadonlySet<string> = new Set(["isolate"]);

/**
 * Whether a message's parameters hold a part from outside the catalogs, which `isolate` marks.
 * @param argument - The argument.
 * @returns True when one does.
 */
function holdsPiece(argument: TSESTree.CallExpressionArgument): boolean {
  return argument.type === AST_NODE_TYPES.ObjectExpression && argument.properties.some((property) => property.type === AST_NODE_TYPES.Property
    && property.value.type === AST_NODE_TYPES.CallExpression && isNamed(property.value.callee, PIECE));
}

/**
 * Whether an expression shows only words the interface wrote, or none.
 * @param node - The expression, or an element, read through to its words.
 * @param scope - The scope it stands in.
 * @param words - The functions and elements whose words count as the interface's.
 * @param seen - The constants already being read, so that two naming each other end.
 * @returns False when it may hold a name, a title or anything else from outside the catalogs.
 */
function isOwnWords(node: TSESTree.Node, scope: TSESLint.Scope.Scope, words: ReadonlySet<string>, seen: ReadonlySet<TSESLint.Scope.Variable> = new Set()): boolean {
  /**
   * The same question about a part of it.
   * @param one - The part.
   * @returns The answer.
   */
  const own = (one: TSESTree.Node): boolean => isOwnWords(one, scope, words, seen);
  switch (node.type) {
    case AST_NODE_TYPES.Literal:
    case AST_NODE_TYPES.JSXText:
    case AST_NODE_TYPES.JSXEmptyExpression:
      return true;
    case AST_NODE_TYPES.JSXElement:
      return hasDirection(node.openingElement) || isNamed(node.openingElement.name, words) || node.children.every(own);
    case AST_NODE_TYPES.JSXFragment:
      return node.children.every(own);
    case AST_NODE_TYPES.JSXExpressionContainer:
      return own(node.expression);
    case AST_NODE_TYPES.TemplateLiteral:
      return node.expressions.every(own);
    case AST_NODE_TYPES.ConditionalExpression:
      return own(node.consequent) && own(node.alternate);
    case AST_NODE_TYPES.LogicalExpression:
      return own(node.right) && (node.operator === "&&" || own(node.left));
    case AST_NODE_TYPES.TSAsExpression:
    case AST_NODE_TYPES.TSNonNullExpression:
      return own(node.expression);
    case AST_NODE_TYPES.CallExpression:
      return isNamed(node.callee, words) && (words !== OWN_WORDS || !node.arguments.some(holdsPiece));
    case AST_NODE_TYPES.Identifier: {
      if (node.name === "undefined") return true;
      const constant = constantOf(node, scope);
      return constant !== null && !seen.has(constant.variable) && isOwnWords(constant.value, constant.variable.scope, words, new Set([...seen, constant.variable]));
    }
    default:
      return false;
  }
}

/**
 * What a name stands for, where it is a constant.
 * @param node - The name.
 * @param scope - The scope it stands in.
 * @returns The constant and its value, or null for anything else.
 */
function constantOf(node: TSESTree.Identifier, scope: TSESLint.Scope.Scope): { variable: TSESLint.Scope.Variable; value: TSESTree.Expression } | null {
  const variable = ASTUtils.findVariable(scope, node.name);
  const definition = variable?.defs[0]?.node;
  if (!variable || definition?.type !== AST_NODE_TYPES.VariableDeclarator) return null;
  if (definition.parent.kind !== "const" || definition.id.type !== AST_NODE_TYPES.Identifier || definition.init === null) return null;
  return { variable, value: definition.init };
}

/**
 * Whether an expression can show a user's or the Agent's words as they are, going by the names that hold them.
 * An element in it answers for itself.
 * @param node - The expression.
 * @param scope - The scope it stands in.
 * @param seen - The constants already being read.
 * @param named - Whether it fills a constant of such a name, which then tells what a call or a lookup gives.
 * @returns True when one of its values is such a name.
 */
function showsUserWords(node: TSESTree.Node, scope: TSESLint.Scope.Scope, seen: ReadonlySet<TSESLint.Scope.Variable> = new Set(), named = false): boolean {
  /**
   * The same question about a part of it.
   * @param one - The part.
   * @returns The answer.
   */
  const shows = (one: TSESTree.Node): boolean => showsUserWords(one, scope, seen, named);
  switch (node.type) {
    case AST_NODE_TYPES.TemplateLiteral:
      return node.expressions.some(shows);
    case AST_NODE_TYPES.ConditionalExpression:
      return shows(node.consequent) || shows(node.alternate);
    case AST_NODE_TYPES.LogicalExpression:
      return shows(node.right) || (node.operator !== "&&" && shows(node.left));
    case AST_NODE_TYPES.ChainExpression:
    case AST_NODE_TYPES.TSAsExpression:
    case AST_NODE_TYPES.TSNonNullExpression:
      return shows(node.expression);
    case AST_NODE_TYPES.MemberExpression:
      // A form's `errors.email` is what is wrong with the address.
      return (named || (!node.computed && isNamed(node.property, USER_FIELDS))) && lastName(node.object) !== "errors";
    case AST_NODE_TYPES.CallExpression:
      return named && !isOwnWords(node, scope, WHOLE_WORDS);
    case AST_NODE_TYPES.Identifier: {
      const constant = constantOf(node, scope);
      const words = node.name !== "undefined" && (named || USER_WORDS.has(node.name));
      if (constant === null) return words;
      return !seen.has(constant.variable) && showsUserWords(constant.value, constant.variable.scope, new Set([...seen, constant.variable]), words);
    }
    default:
      return false;
  }
}

/**
 * The last name of `a` or `a.b`.
 * @param node - The expression.
 * @returns The name, or an empty string for anything else.
 */
function lastName(node: TSESTree.Node): string {
  if (node.type === AST_NODE_TYPES.Identifier) return node.name;
  return node.type === AST_NODE_TYPES.MemberExpression ? lastName(node.property) : "";
}

/**
 * What stands around a node in the same function and the same part of an element.
 * @param node - The node.
 * @returns The elements, nearest first.
 */
function elementsAround(node: TSESTree.Node): TSESTree.JSXOpeningElement[] {
  const around: TSESTree.JSXOpeningElement[] = [];
  for (let at = node.parent; at && at.type !== AST_NODE_TYPES.JSXAttribute && !ASTUtils.isFunction(at); at = at.parent) {
    if (at.type === AST_NODE_TYPES.JSXElement) around.push(at.openingElement);
  }
  return around;
}

/**
 * Whether a node is in an attribute that no element shows: a name for a screen reader, or a DOM element's `alt` or `title`.
 * @param node - The node.
 * @returns True when it is.
 */
function isOffScreen(node: TSESTree.Node): boolean {
  let at = node.parent;
  while (at && at.type !== AST_NODE_TYPES.JSXAttribute) at = at.parent;
  if (!at) return false;
  const name = String(at.name.name);
  const element = at.parent.type === AST_NODE_TYPES.JSXOpeningElement ? at.parent.name : null;
  // A component's `title` is usually a heading it draws.
  return name.startsWith("aria-") || (/^(?:alt|title)$/.test(name) && element?.type === AST_NODE_TYPES.JSXIdentifier && /^[a-z]/.test(element.name));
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
 * An element that cuts words short cuts them where its own direction ends
 * them, so one that shows a name or a title takes a `dir`: without it an
 * English title loses its beginning in Arabic, and an Arabic name in English.
 * A tooltip that gives such words in full takes one too, or a path in it moves
 * its slashes.
 * Such words that stand bare, or fill a place in a sentence, are put in order
 * with what is around them: `Northwind Inc.` begins with its full stop in
 * Arabic, and `2024-summer` ends with its year. They are known by the names
 * that hold them, so a new name for them belongs in the lists above.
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
      cutDirection:
        "This element cuts words short that the interface did not write, at the wrong end where they read the other way. Give it `dir='auto'` (`dir='ltr'` for an address), or put `direction:allow` and the reason on the line when the words are always the interface's own.",
      tipDirection:
        "This tooltip shows words that the interface did not write in the interface's direction, which moves the marks at their ends. Give it `dir='auto'` (`dir='ltr'` for an address), or put `direction:allow` and the reason on the line when the words are always the interface's own.",
      bareWords:
        "A user or the Agent wrote these words, and what stands around them moves their marks and digits where they read the other way. Put them in a `<bdi>` (`<bdi dir='ltr'>` for an address), or put `direction:allow` and the reason on the line when they are always the interface's own.",
      bareParameter:
        "This sentence takes {{names}} as it is, and the words around it move its marks and digits where they read the other way. Write the sentence with `withNames`, or the value with `isolate` where only a string will do, or put `direction:allow` and the reason on the line when it must stay as it is.",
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

    /**
     * Reports an element without a `dir` that cuts short words from outside the catalogs, or a tooltip that shows them.
     * @param node - The element.
     */
    function checkCut(node: TSESTree.JSXElement): void {
      const element = node.openingElement;
      const cuts = element.attributes.some(cutsShort);
      if (hasDirection(element) || (!cuts && !isNamed(element.name, TOOLTIP))) return;
      const words = node.children.find((child) => !isOwnWords(child, context.sourceCode.getScope(child), cuts ? OWN_WORDS : WHOLE_WORDS));
      if (words === undefined) return;
      for (let line = element.loc.start.line; line <= words.loc.end.line; line += 1) if (allowed.has(line)) return;
      context.report({ node: words, messageId: cuts ? "cutDirection" : "tipDirection" });
    }

    /**
     * Whether a line of a node carries the marker.
     * @param node - The node.
     * @returns True when one does.
     */
    function isAllowed(node: TSESTree.Node): boolean {
      for (let line = node.loc.start.line; line <= node.loc.end.line; line += 1) if (allowed.has(line)) return true;
      return false;
    }

    /**
     * Reports a user's or the Agent's words that stand in an element with no direction of their own.
     * @param node - What the element shows.
     */
    function checkBare(node: TSESTree.JSXExpressionContainer): void {
      if (node.parent.type === AST_NODE_TYPES.JSXAttribute || !showsUserWords(node.expression, context.sourceCode.getScope(node)) || isAllowed(node)) return;
      // Where an element around cuts them short or is a tooltip, `checkCut` has said so.
      const settled = elementsAround(node).some((element) => hasDirection(element) || isNamed(element.name, ISOLATES)
        || isNamed(element.name, TOOLTIP) || element.attributes.some(cutsShort));
      if (!settled) context.report({ node, messageId: "bareWords" });
    }

    /**
     * Reports a sentence that takes a user's, the Agent's or a model's words as they are.
     * @param node - The call that writes it.
     */
    function checkSentence(node: TSESTree.CallExpression): void {
      const values = node.arguments[1];
      if (!isNamed(node.callee, SENTENCES) || values?.type !== AST_NODE_TYPES.ObjectExpression) return;
      const names = values.properties.flatMap((property) => {
        if (property.type !== AST_NODE_TYPES.Property || property.computed) return [];
        const name = property.key.type === AST_NODE_TYPES.Identifier ? property.key.name : property.key.type === AST_NODE_TYPES.Literal ? String(property.key.value) : "";
        return USER_PARAMETERS.has(name) && !isOwnWords(property.value, context.sourceCode.getScope(node), PIECES) ? [name] : [];
      });
      if (names.length === 0 || isAllowed(node) || isOffScreen(node)) return;
      context.report({ node, messageId: "bareParameter", data: { names: names.join(", ") } });
    }

    /**
     * Whether an attribute is a `className` with a class that cuts words short.
     * @param attribute - The attribute.
     * @returns True when it is.
     */
    function cutsShort(attribute: TSESTree.JSXAttribute | TSESTree.JSXSpreadAttribute): boolean {
      if (attribute.type !== AST_NODE_TYPES.JSXAttribute || attribute.name.name !== "className" || attribute.value === null) return false;
      return [...context.sourceCode.getText(attribute.value).matchAll(/[^\s"'`{}]+/g)].some(([token]) => CUTS.test(token.slice(variantsOf(token).start)));
    }

    return {
      JSXElement: checkCut,
      JSXExpressionContainer: checkBare,
      CallExpression: checkSentence,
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
