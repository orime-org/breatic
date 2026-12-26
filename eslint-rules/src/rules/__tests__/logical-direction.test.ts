// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { RuleTester } from "@typescript-eslint/rule-tester";
import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import { breaticPlugin } from "#rules/index";
import { logicalDirection } from "#rules/rules/logical-direction";

/**
 * The interface also runs right to left (inner#2466, design 5.1 and 8), so a
 * class that names a physical side is reported and its logical form passes.
 *
 * Run through the plugin under the rule's registered name, as the lint
 * configuration runs it, and through ESLint's own `Linter` rather than
 * `RuleTester`: the promise is what a developer reads in the message, not
 * which message id or data field carries it.
 */
const RULE = "breatic/logical-direction";

/**
 * Lint one file with this rule alone.
 * @param code The file's source.
 * @returns The messages the rule reported.
 */
function reportsOn(code: string): string[] {
  const messages = new Linter().verify(code, {
    plugins: { breatic: breaticPlugin as never },
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: { [RULE]: "error" },
  });
  const foreign = messages.filter((message) => message.ruleId !== RULE);
  if (foreign.length > 0) throw new Error(`not this rule's: ${JSON.stringify(foreign)}`);
  return messages.map((message) => message.message);
}

/**
 * Lint one string literal.
 * @param text What the string says.
 * @returns The messages the rule reported.
 */
function reportsOnString(text: string): string[] {
  return reportsOn(`export const c = ${JSON.stringify(text)};`);
}

describe("breatic/logical-direction reports a physical side", () => {
  it.each([
    // Margins and padding.
    "ml-2", "mr-2", "pl-2", "pr-2", "ml-auto", "mr-px", "pl-1.5", "pr-0",
    // Positions.
    "left-0", "right-0", "left-auto", "right-full", "left-px", "right-2.5",
    // Text.
    "text-left", "text-right",
    // Borders: the bare side, then its width, colour and style.
    "border-l", "border-r", "border-l-2", "border-r-0", "border-r-border",
    "border-l-transparent", "border-l-foreground/20", "border-r-dashed",
    // Corners, bare and sized.
    "rounded-l", "rounded-r", "rounded-tl", "rounded-tr", "rounded-bl", "rounded-br",
    "rounded-l-md", "rounded-r-full", "rounded-tl-chrome", "rounded-tr-lg", "rounded-bl-none", "rounded-br-sm",
    // Floats.
    "float-left", "float-right", "clear-left", "clear-right",
    // Scroll margins and padding.
    "scroll-ml-2", "scroll-mr-2", "scroll-pl-4", "scroll-pr-4",
    // Slides, bare and with a distance.
    "slide-in-from-left", "slide-in-from-right", "slide-out-to-left", "slide-out-to-right",
    "slide-in-from-left-2", "slide-in-from-right-full", "slide-out-to-left-1/2", "slide-out-to-right-[48%]",
  ])("%s", (name) => {
    expect(reportsOnString(name)).toHaveLength(1);
  });

  it.each([
    // An arbitrary value, and Tailwind 4's shorthand for a variable.
    "ml-[2px]", "pr-[var(--doc-body-gutter)]", "left-[calc(var(--handle-zone)*-1)]", "pl-(--gap)",
    "border-l-[3px]", "rounded-bl-[2px]", "scroll-ml-[3px]",
    // A leading minus.
    "-ml-1", "-mr-3", "-left-9", "-right-0.5", "-right-[5px]", "-ml-[calc((var(--btn-compact)-0.875rem)/2)]", "-scroll-ml-2",
    // An important mark, on either end.
    "!ml-2", "ml-2!", "!text-left", "left-0!", "!-ml-1", "-ml-1!",
    // Variants.
    "hover:ml-2", "md:pr-4", "sm:text-left", "group-hover:left-0", "group-hover/row:border-l", "before:left-0",
    "data-[state=open]:pl-2", "data-[state=closed]:slide-out-to-left", "[&_svg]:mr-2", "[&>div>button:first-child]:rounded-l-chrome",
    "[&_.is-editor-empty::before]:float-left", "last:rounded-br",
    // All at once.
    "md:hover:!ml-2", "hover:-ml-1", "group-hover:ml-2!", "data-[state=open]:-right-[5px]",
  ])("%s, whatever it is written with", (name) => {
    expect(reportsOnString(name)).toHaveLength(1);
  });

  it.each([
    ["among other classes", 'export const c = "flex items-center gap-2 pl-2 text-xs";'],
    ["after a line break", "export const c = `flex\n  pl-2\n  text-xs`;"],
    ["in a class attribute", 'export const A = () => <div className="flex mr-2" />;'],
    ["in a cn() call", 'export const c = cn("flex", open && "left-0", className);'],
    ["in the first chunk of a template", "export const c = `pl-2 ${tone}`;"],
    ["in the last chunk of a template", "export const c = `${tone} pr-2 text-xs`;"],
  ])("%s", (_where, code) => {
    expect(reportsOn(code)).toHaveLength(1);
  });

  it.each([
    ["ml-2", "ms-"],
    ["mr-auto", "me-"],
    ["pl-4", "ps-"],
    ["pr-4", "pe-"],
    ["left-0", "inset-s-"],
    ["right-0", "inset-e-"],
    ["text-left", "text-start"],
    ["text-right", "text-end"],
    ["border-l", "border-s"],
    ["border-r", "border-e"],
    ["rounded-l-md", "rounded-s"],
    ["rounded-r-md", "rounded-e"],
    ["rounded-tl-md", "rounded-ss"],
    ["rounded-tr-md", "rounded-se"],
    ["rounded-bl-md", "rounded-es"],
    ["rounded-br-md", "rounded-ee"],
  ])("names %s and what to write instead, %s", (name, logical) => {
    const [message] = reportsOnString(`flex ${name} gap-2`);
    expect(message).toContain(name);
    expect(message).toContain(logical);
  });
});

describe("breatic/logical-direction leaves alone", () => {
  it.each([
    "ms-2", "me-auto", "ps-1.5", "pe-0", "-ms-1", "hover:me-2", "ps-[2px]",
    "inset-s-0", "inset-e-full", "-inset-e-1", "text-start", "text-end",
    "border-s", "border-e", "border-s-2", "border-e-border",
    "rounded-s", "rounded-e", "rounded-s-md", "rounded-ss", "rounded-se", "rounded-es", "rounded-ee", "rounded-ss-chrome",
    "float-start", "float-end", "clear-start", "clear-end",
    "scroll-ms-2", "scroll-me-2", "scroll-ps-4", "scroll-pe-4",
    "slide-in-from-start", "slide-in-from-end-2", "slide-out-to-start", "slide-out-to-end",
  ])("the logical %s", (name) => {
    expect(reportsOnString(name)).toEqual([]);
  });

  it.each([
    "mx-2", "px-2", "-mx-1", "inset-x-0", "inset-0", "border-x", "border-x-2", "scroll-mx-2",
    "mt-2", "pb-4", "top-0", "bottom-full", "border-t", "border-b-border", "rounded-t", "rounded-b-md", "rounded-t-chrome",
    "slide-in-from-top-2", "slide-out-to-bottom", "text-center",
  ])("%s, which has no left or right", (name) => {
    expect(reportsOnString(name)).toEqual([]);
  });

  it.each([
    // `border-l`, `rounded-l`, `rounded-r` and `text-l` only start these words.
    "border-lime-500", "border-red-500", "border-ring", "border-line", "rounded-lg", "rounded-row", "text-lg",
    // The side is inside a value or a variant, not the class's own.
    "data-[side=left]:ps-2", "group-data-[side=right]:border-s", "w-[calc(100%-var(--sidebar-left-width))]", "shadow-[var(--left-0)]",
  ])("%s, whose letters only look like a side", (name) => {
    expect(reportsOnString(name)).toEqual([]);
  });

  it.each([
    "absolute left-1/2 top-1/2 size-3 -translate-x-1/2 -translate-y-1/2",
    "fixed left-[50%] top-[50%] z-50 translate-x-[-50%] translate-y-[-50%]",
    // The other half's spelling, and the other order.
    "-translate-x-[50%] absolute left-1/2",
    "absolute right-1/2 translate-x-1/2",
    "absolute right-[50%] translate-x-[50%]",
    // Centred only in one state.
    "md:left-1/2 md:-translate-x-1/2",
  ])("the centring pair in '%s'", (classes) => {
    expect(reportsOnString(classes)).toEqual([]);
  });

  it.each([
    "rtl:ml-2", "ltr:left-0", "rtl:-right-1", "rtl:text-right", "ltr:rounded-tl-md",
    "rtl:hover:pr-2", "hover:rtl:pr-2", "rtl:data-[state=open]:slide-in-from-right", "md:rtl:!ml-2",
  ])("%s, which states its direction on purpose", (name) => {
    expect(reportsOnString(name)).toEqual([]);
  });

  it.each([
    // Values, icons and names.
    "left", "right", "arrow-left", "align-left", "panel-right-close",
    "agent-panel-left", "left-floating-menu", "left-menu-divider", "right-floating",
    // A placement and a language tag, both in the code today.
    "left-start", "pl-PL",
    // Files and addresses.
    "@web/pages/project/chrome/left-floating-menu/LeftFloatingMenu", "./icons/arrow-left.svg", "https://cdn/left-behind.png",
    // Sentences.
    "3 left - hurry", "3 left", "turn right, then left", "the right-click menu", "fills left-to-right", "a left-aligned, bold heading",
    // CSS variables.
    "--sidebar-left-width", "var(--sidebar-left-width)", "--left-0",
  ])("'%s', which is not a class", (text) => {
    expect(reportsOnString(text)).toEqual([]);
  });

  it("a test id in an attribute, and still reports the class beside it", () => {
    expect(reportsOn('export const A = () => <div data-testid="agent-panel-left" className="ps-2" />;')).toEqual([]);
    expect(reportsOn('export const A = () => <div data-testid="agent-panel-left" className="pl-2" />;')).toHaveLength(1);
  });

  it("a comment that names a class", () => {
    expect(reportsOn("// ml-2 and left-0 are physical\nexport const c = 'ms-2';")).toEqual([]);
  });
});

describe("breatic/logical-direction excuses only what it says", () => {
  it.each([
    ["half the width with no half step back", "absolute left-1/2 top-1/2", "left-1/2"],
    ["half the width with a half step back on the other axis", "left-1/2 -translate-y-1/2", "left-1/2"],
    ["a position that is not half the width", "left-0 -translate-x-1/2", "left-0"],
    ["another side beside the centring pair", "left-1/2 -translate-x-1/2 pl-2", "pl-2"],
    ["another side beside a stated direction", "rtl:rotate-180 ml-2", "ml-2"],
    ["the same side without its stated direction", "rtl:left-0 right-0", "right-0"],
  ])("reports %s", (_what, classes, named) => {
    const messages = reportsOnString(classes);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(named);
  });
});

describe("breatic/logical-direction and its direction:allow marker", () => {
  it.each([
    ["after the string, with a reason", 'export const c = "left-0"; // direction:allow — picture coordinates'],
    ["in a block comment on the line", 'export const c = "left-0"; /* direction:allow: picture coordinates */'],
    ["in markup", 'export const A = () => (<b>\n<i className="left-0" />{/* direction:allow — picture coordinates */}\n</b>);'],
    // As the other rules' markers: the shared helper looks for the marker only
    // and leaves asking for a reason to review.
    ["with no reason", 'export const c = "left-0"; // direction:allow'],
  ])("excuses its line %s", (_where, code) => {
    expect(reportsOn(code)).toEqual([]);
  });

  it.each([
    ["the line below it", '// direction:allow — picture coordinates\nexport const c = "left-0";'],
    ["the line above it", 'export const c = "left-0";\n// direction:allow — picture coordinates'],
    ["another marker's line", 'export const c = "left-0"; // design-value: allow — picture coordinates'],
  ])("does not excuse %s", (_where, code) => {
    expect(reportsOn(code)).toHaveLength(1);
  });

  it("excuses one line of a file and still reports the next", () => {
    const messages = reportsOn('export const a = "left-0"; // direction:allow — picture coordinates\nexport const b = "pr-2";');
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("pr-2");
  });
});

/** What ESLint's own fixer makes of a file under this rule. */
const fixed = (code: string): string => new Linter().verifyAndFix(code, {
  plugins: { breatic: breaticPlugin as never },
  languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
  rules: { [RULE]: "error" },
}).output;

describe("breatic/logical-direction reports a sideways step with no right-to-left one", () => {
  it.each([
    "translate-x-4", "-translate-x-24", "translate-x-0.5", "translate-x-[3px]", "-translate-x-[3px]", "translate-x-[-3px]", "translate-x-[calc(100%+2px)]",
    "!translate-x-4", "hover:translate-x-1", "data-[state=checked]:translate-x-4", "md:hover:-translate-x-2",
  ])("%s", (name) => {
    const messages = reportsOnString(`flex ${name} gap-2`);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(name);
    expect(messages[0]).toContain("rtl:");
  });

  it.each([
    ["the right-to-left step of another state", "data-[state=checked]:translate-x-4 rtl:-translate-x-4", "data-[state=checked]:translate-x-4"],
    ["the right-to-left step of the plain class alone", "translate-x-2 hover:translate-x-4 rtl:-translate-x-2", "hover:translate-x-4"],
    ["a right-to-left step on the other axis", "translate-x-4 rtl:translate-y-4", "translate-x-4"],
    ["another right-to-left class", "translate-x-4 rtl:rotate-180", "translate-x-4"],
  ])("beside %s", (_what, classes, named) => {
    const messages = reportsOnString(classes);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(named);
  });

  it("each one of a string, and once each", () => {
    expect(reportsOnString("translate-x-4 hover:-translate-x-2")).toHaveLength(2);
  });

  it("without rewriting it: which way it goes right to left is the developer's to say", () => {
    const code = 'export const c = "translate-x-4 -translate-x-[3px]";';
    expect(fixed(code)).toBe(code);
  });
});

describe("breatic/logical-direction leaves a sideways step alone", () => {
  it.each([
    // Its right-to-left step is beside it, in either order and either order of variants.
    "translate-x-4 rtl:-translate-x-4", "rtl:translate-x-24 -translate-x-24",
    "data-[state=checked]:translate-x-4 rtl:data-[state=checked]:-translate-x-4",
    "data-[state=checked]:translate-x-4 data-[state=checked]:rtl:-translate-x-4",
    "translate-x-2 hover:translate-x-4 rtl:-translate-x-2 rtl:hover:-translate-x-4",
    // Half a step, which centres, and no step.
    "-translate-x-1/2", "translate-x-1/2", "translate-x-[-50%]", "translate-x-[50%]", "-translate-x-[50%]", "hover:-translate-x-1/2",
    "translate-x-0", "data-[state=unchecked]:translate-x-0", "-translate-x-0",
    // An overlay's own side of the screen.
    "data-[side=left]:-translate-x-1", "data-[side=right]:translate-x-1",
    // One direction, stated.
    "rtl:translate-x-4", "ltr:-translate-x-4", "hover:rtl:translate-x-4",
    // The other axis, and words.
    "translate-y-4", "-translate-y-[3px]", "translate-x", "translate-xy-4",
  ])("in '%s'", (classes) => {
    expect(reportsOnString(classes)).toEqual([]);
  });

  it("on a direction:allow line, and only there", () => {
    expect(reportsOn('export const c = "translate-x-4"; // direction:allow — picture coordinates')).toEqual([]);
    expect(reportsOn('// direction:allow — picture coordinates\nexport const c = "translate-x-4";')).toHaveLength(1);
  });
});

describe("breatic/logical-direction reports a side in an inline style", () => {
  const PAIRS = [
    ["marginLeft", "marginInlineStart"], ["marginRight", "marginInlineEnd"],
    ["paddingLeft", "paddingInlineStart"], ["paddingRight", "paddingInlineEnd"],
  ] as const;

  it.each(PAIRS)("names %s and what to write instead, %s", (name, logical) => {
    const messages = reportsOn(`export const A = () => <div style={{ width: 4, ${name}: 4 }} />;`);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(name);
    expect(messages[0]).toContain(logical);
  });

  it.each([
    ["in quotes", 'export const A = () => <div style={{ "marginLeft": 4 }} />;'],
    ["by its name alone", "export const A = ({ marginLeft }) => <div style={{ marginLeft }} />;"],
    ["on a component", "export const A = () => <Row style={{ marginLeft: 4 }} />;"],
    ["computed", "export const A = ({ x }) => <div style={{ marginLeft: `${x}px` }} />;"],
    ["on a line of its own", "export const A = () => (<div\n  style={{\n    width: 4,\n    marginLeft: 4,\n  }}\n/>);"],
  ])("written %s", (_how, code) => {
    expect(reportsOn(code)).toHaveLength(1);
  });

  it("both sides, one message each", () => {
    expect(reportsOn("export const A = () => <div style={{ marginLeft: 4, paddingRight: 2 }} />;")).toHaveLength(2);
  });

  it("without rewriting it", () => {
    const code = "export const A = () => <div style={{ marginLeft: 4 }} />;";
    expect(fixed(code)).toBe(code);
  });

  it.each([
    ["a side of the line", "export const A = () => <div style={{ marginInlineStart: 4, paddingInlineEnd: 2 }} />;"],
    ["both sides at once", "export const A = () => <div style={{ marginInline: 4, padding: 2, marginTop: 1 }} />;"],
    ["an object that is no style", "export const box = { marginLeft: 4, paddingRight: 2 };"],
    ["another attribute's object", "export const A = () => <Chart margin={{ marginLeft: 4 }} />;"],
    ["a value that reads one", "export const A = ({ box }) => <div style={{ width: box.marginLeft }} />;"],
    ["a direction:allow line", "export const A = () => (<div\n  style={{\n    marginLeft: 4, // direction:allow — picture coordinates\n  }}\n/>);"],
  ])("but not %s", (_what, code) => {
    expect(reportsOn(code)).toEqual([]);
  });
});

/**
 * Lint one file for sides on an element with a direction of its own.
 * @param code The file's source.
 * @returns What each such message says.
 */
function ownDirectionReports(code: string): string[] {
  const messages = new Linter().verify(code, {
    plugins: { breatic: breaticPlugin as never },
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: { [RULE]: "error" },
  });
  if (messages.some((message) => message.fatal)) throw new Error(`cannot be read: ${code}`);
  return messages.filter((message) => message.messageId === "ownDirection").map((message) => message.message);
}

describe("breatic/logical-direction reports a side on an element with its own direction", () => {
  it.each([
    "ms-2", "me-auto", "ps-1.5", "pe-0", "ms-[2px]", "pe-(--gap)",
    "border-s", "border-e", "border-s-2", "border-e-border",
    "rounded-s", "rounded-e", "rounded-s-md", "rounded-e-chrome", "rounded-ss", "rounded-ee-md",
    "inset-s-0", "inset-e-full", "text-start", "text-end",
    "-ms-1", "-inset-e-1", "!ms-2", "ms-2!", "!-me-1", "hover:me-2", "data-[state=open]:ps-2", "group-hover/row:border-s", "md:hover:!text-end",
  ])("%s", (name) => {
    const messages = ownDirectionReports(`export const A = () => <span dir='auto' className='truncate ${name} text-xs' />;`);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(name);
  });

  it.each([
    ["dir='auto'", "<span dir='auto' className='ms-2' />"],
    ['dir="ltr"', '<span dir="ltr" className="ms-2" />'],
    ["dir={'rtl'}", "<span dir={'rtl'} className='ms-2' />"],
    ["the class first", "<span className='ms-2' dir='auto' />"],
    ["a class in braces", "<span dir='auto' className={'ms-2'} />"],
    ["a template", "<span dir='auto' className={`ms-2 ${tone}`} />"],
    ["a cn() call", "<span dir='auto' className={cn('flex', 'ms-2', className)} />"],
    ["a condition in a cn() call", "<span dir='auto' className={cn('flex', open && 'ms-2')} />"],
    ["a choice", "<span dir='auto' className={open ? 'ms-2' : 'mx-2'} />"],
    ["a component", "<DirectionRegion dir='ltr' className='ms-2' />"],
    ["lines of their own", "<span\n  dir='auto'\n  className='ms-2'\n/>"],
  ])("written with %s", (_how, element) => {
    const messages = ownDirectionReports(`export const A = ({ open, tone, className }) => (${element});`);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("ms-2");
  });

  it("and says a left or a right there once, as a side of the screen", () => {
    const code = "export const A = () => <span dir='auto' className='ml-2' />;";
    expect(reportsOn(code)).toHaveLength(1);
    expect(ownDirectionReports(code)).toEqual([]);
  });
});

describe("breatic/logical-direction leaves alone, beside a direction", () => {
  it.each([
    "border-solid", "border-separate", "border-spacing-2", "border-emerald-500", "border-slate-500", "border-sky-500", "border-sidebar", "border-error",
    "inset-shadow-sm", "inset-0", "inset-x-0", "rounded-sm", "rounded-md", "rounded-t", "mx-2", "px-2", "mt-2", "text-center", "text-sm", "text-emerald-500", "truncate",
  ])("%s, which has no side", (name) => {
    expect(reportsOn(`export const A = () => <span dir='auto' className='${name}' />;`)).toEqual([]);
  });

  it.each([
    ["no direction of its own", "<span className='ms-2' />"],
    ["a direction the code works out", "<span dir={x} className='ms-2' />"],
    ["a child's class", "<div dir='ltr'><p className='ms-2' /></div>"],
    ["the class of the element around it", "<p className='ms-2'><bdi dir='auto'>a</bdi></p>"],
    ["another attribute's words", "<span dir='auto' title='ms-2' className='flex' />"],
    ["a component handed over in another attribute", "<Row dir='ltr' icon={<i className='ms-2' />} className='flex' />"],
    ["a direction:allow line", "<span dir='auto' className='ms-2' />/* direction:allow: follows the words */"],
  ])("%s", (_what, element) => {
    expect(reportsOn(`export const A = ({ x }) => (${element});`)).toEqual([]);
  });

  it("but only on the direction:allow line", () => {
    const code = "export const A = () => (<span\n  dir='auto' // direction:allow: follows the words\n  className='ms-2'\n/>);";
    expect(ownDirectionReports(code)).toHaveLength(1);
  });
});

/**
 * Lint one file for one kind of message.
 * @param code The file's source.
 * @param messageId The kind.
 * @returns What each such message says.
 */
function reportsOf(code: string, messageId: string): string[] {
  const messages = new Linter().verify(code, {
    plugins: { breatic: breaticPlugin as never },
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: { [RULE]: "error" },
  });
  if (messages.some((message) => message.fatal)) throw new Error(`cannot be read: ${code}`);
  return messages.filter((message) => message.messageId === messageId).map((message) => message.message);
}

/**
 * Lint one file for words cut short with no direction of their own.
 * @param code The file's source.
 * @returns What each such message says.
 */
function cutReports(code: string): string[] {
  return reportsOf(code, "cutDirection");
}

/**
 * Lint one child of an element that cuts its words short.
 * @param child The braces and what is in them.
 * @param before Statements of the component before it returns.
 * @param around Statements around the component.
 * @returns What each such message says.
 */
function cutChild(child: string, before = "", around = ""): string[] {
  return cutReports(`${around}\nexport function A({ name, member, open, t }) {\n${before}\nreturn <span className='truncate'>${child}</span>;\n}`);
}

describe("breatic/logical-direction reports words cut short with no direction of their own", () => {
  it.each([
    "truncate", "line-clamp-1", "line-clamp-2", "line-clamp-[7]", "line-clamp-(--lines)", "text-ellipsis",
    "hover:truncate", "md:line-clamp-3", "data-[state=open]:truncate", "group-hover/row:text-ellipsis",
  ])("with the class %s", (name) => {
    const messages = cutReports(`export const A = ({ name }) => <span className='block ${name} text-xs'>{name}</span>;`);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/\bdir\b/);
  });

  it.each([
    ["double quotes", '<span className="truncate">{name}</span>'],
    ["braces", "<span className={'truncate'}>{name}</span>"],
    ["a template", "<span className={`${tone} truncate`}>{name}</span>"],
    ["a cn() call", "<span className={cn('flex', 'min-w-0 truncate', tone)}>{name}</span>"],
    ["a condition in a cn() call", "<span className={cn('flex', open && 'truncate')}>{name}</span>"],
    ["a choice", "<span className={open ? 'line-clamp-2' : 'block'}>{name}</span>"],
    ["a component", "<DialogTitle className='truncate'>{name}</DialogTitle>"],
    ["a direction around it only", "<p dir='auto'><span className='truncate'>{name}</span></p>"],
    ["a direction inside it only", "<span className='truncate'>{name}<bdi dir='auto'>x</bdi></span>"],
    ["words of the interface before it", "<span className='truncate'>{t('a')} · {name}</span>"],
    ["an element before it", "<span className='truncate'><Icon />{name}</span>"],
    ["lines of their own", "<span\n  className='truncate'\n>\n  {name}\n</span>"],
  ])("written with %s", (_how, element) => {
    expect(cutReports(`export const A = ({ name, tone, open }) => (${element});`)).toHaveLength(1);
  });

  it("once per element, however many of its words are another's", () => {
    expect(cutReports("export const A = ({ a, b }) => <span className='truncate line-clamp-1'>{a} · {b}</span>;")).toHaveLength(1);
    expect(cutReports("export const A = ({ a, b }) => <p><b className='truncate'>{a}</b><i className='truncate'>{b}</i></p>;")).toHaveLength(2);
    expect(cutReports("export const A = ({ a, b }) => <p className='truncate'>{a}<i className='truncate'>{b}</i></p>;")).toHaveLength(2);
  });

  it.each([
    ["a prop", "{name}"],
    ["a field", "{member.email}"],
    ["a call that is none of the interface's", "{nameOf(member)}"],
    ["a list", "{member.tags.map((tag) => tag.name)}"],
    ["a template", "{`${t('a')} · ${name}`}"],
    ["one branch of a choice", "{open ? t('a') : name}"],
    ["the other branch", "{open ? name : t('a')}"],
    ["a branch of a branch", "{open ? (member ? t('a') : name) : t('b')}"],
    ["what a condition shows", "{open && name}"],
    ["what may be missing", "{name ?? t('a')}"],
    ["what may be empty", "{name || t('a')}"],
    ["what stands in", "{t('a') || name}"],
    ["words joined", "{t('a') + name}"],
  ])("given %s", (_what, child) => {
    expect(cutChild(child)).toHaveLength(1);
  });

  it.each([
    ["a const of a prop", "{label}", "const label = member.email;"],
    ["a const of a mix", "{label}", "const label = open ? t('a') : name;"],
    ["a const of such a const", "{label}", "const first = member.name; const label = open ? first : t('a');"],
    ["a const taken apart", "{label}", "const { label } = member;"],
    ["a let", "{label}", "let label = t('a');"],
    ["a let that changes", "{label}", "let label = t('a'); if (open) label = name;"],
    ["a function's own result", "{label()}", "const label = () => t('a');"],
    ["what a hook keeps", "{label}", "const label = useMemo(() => t('a'), [t]);"],
    ["consts that name each other", "{label}", "const label = open ? t('a') : other; const other = open ? t('b') : label;"],
  ])("given %s", (_what, child, before) => {
    expect(cutChild(child, before)).toHaveLength(1);
  });

  // The element is cut where its own direction ends it, whatever the words inside it are wrapped in.
  it.each([
    ["a bdi", "<bdi>{name}</bdi>"],
    ["an element inside it", "<span>{name}</span>"],
    ["an element inside an element", "<span><b>{name}</b></span>"],
    ["a fragment", "<>{name}</>"],
    ["an element in braces", "{<b>{name}</b>}"],
    ["a fragment in braces", "{<>{name}</>}"],
    ["an element in a choice", "{open ? (member ? t('a') : 'b') : <b>{name}</b>}"],
    ["withNames()", "{withNames(t, 'a', { name })}"],
    ["withNames() or nothing", "{name ? withNames(t, 'a', { name }) : null}"],
    ["renderSlottedText()", "{renderSlottedText(t('a'), { name })}"],
    ["valuesLine()", "{valuesLine([name, member.email])}"],
    ["t() with a word set apart", "{t('a', { count: 2, name: isolate(name) })}"],
    ["translate() with a word set apart", "{translate('a', { name: isolate(name, locale) })}"],
  ])("given %s", (_what, child) => {
    expect(cutChild(child)).toHaveLength(1);
  });

  it("given a parameter that hides a const of the same name", () => {
    expect(cutChild("{label}", "", "const name = t('a');\nconst label = name;")).toEqual([]);
    expect(cutChild("{name}", "", "const name = t('a');")).toHaveLength(1);
  });

  it("given a name from another file", () => {
    expect(cutChild("{label}", "", "import { label } from '@web/lib/label';")).toHaveLength(1);
  });

  it("beside a side of the screen, each said for itself", () => {
    const code = "export const A = ({ name }) => <span className='truncate ml-2'>{name}</span>;";
    expect(reportsOn(code)).toHaveLength(2);
    expect(cutReports(code)).toHaveLength(1);
  });
});

describe("breatic/logical-direction leaves alone, where words are cut short", () => {
  it.each([
    ["dir='auto'", "<span dir='auto' className='truncate'>{name}</span>"],
    ["dir='ltr'", "<span className='truncate' dir='ltr'>{name}</span>"],
    ["a direction the code works out", "<span dir={directionOf(name)} className='truncate'>{name}</span>"],
  ])("%s on the element", (_what, element) => {
    expect(cutReports(`export const A = ({ name }) => (${element});`)).toEqual([]);
  });

  it.each([
    "line-clamp-none", "md:line-clamp-none", "text-clip", "overflow-hidden", "whitespace-nowrap", "truncated", "untruncate", "text-ellipsis-off",
  ])("the class %s, which cuts nothing", (name) => {
    expect(cutReports(`export const A = ({ name }) => <span className='${name}'>{name}</span>;`)).toEqual([]);
  });

  it.each([
    ["no className", "<span>{name}</span>"],
    ["the class of a child", "<p>{name}<i className='truncate'>x</i></p>"],
    ["another attribute's words", "<span title='truncate' data-kind='line-clamp-2' className='flex'>{name}</span>"],
    ["a class handed over in another attribute", "<Row icon={<i className='truncate' />} className='flex'>{name}</Row>"],
    ["an element that closes itself", "<Name className='truncate' value={name} />"],
    ["an element with nothing in it", "<span className='truncate'></span>"],
    ["written words", "<span className='truncate'>Breatic</span>"],
    ["a comment", "<span className='truncate'>{/* the name */}Breatic</span>"],
  ])("%s", (_what, element) => {
    expect(cutReports(`export const A = ({ name }) => (${element});`)).toEqual([]);
  });

  it.each([
    ["t()", "{t('a')}"],
    ["translate()", "{translate('a')}"],
    ["t() with words filled in", "{t('a', { name })}"],
    ["tRich()", "{tRich('a', { name }, tags)}"],
    ["an element with a direction inside it", "<b dir='auto'>{name}</b>"],
    ["an element whose direction the code works out", "<bdi dir={directionOf(name)}>{name}</bdi>"],
    ["an element inside it with the interface's words", "<b>{t('a')}</b>"],
    ["a component with nothing inside it", "<Name value={name} />"],
    ["a string", "{'Breatic'}"],
    ["a space", "{' '}"],
    ["a template with no expression", "{`Breatic`}"],
    ["a template of them", "{`${t('a')} · ${t('b')}`}"],
    ["null", "{null}"],
    ["undefined", "{undefined}"],
    ["a boolean", "{false}"],
    ["a choice of them", "{open ? t('a') : t('b')}"],
    ["a choice of one and nothing", "{name ? t('a', { name }) : null}"],
    ["a choice inside a choice", "{open ? (member ? t('a') : 'b') : <b dir='auto'>{name}</b>}"],
    ["one on a condition", "{open && t('a')}"],
    ["one on a condition of words", "{name && t('a')}"],
    ["one or the other", "{t('a') || t('b')}"],
    ["one in place of nothing", "{t('a') ?? 'b'}"],
    ["several", "{t('a')}{' '}{open && <Icon />}"],
  ])("%s", (_what, child) => {
    expect(cutChild(child)).toEqual([]);
  });

  it.each([
    ["a const of one", "{label}", "const label = t('a');", ""],
    ["a const of a choice", "{label}", "const label = open ? t('a') : null;", ""],
    ["a const of a const of one", "{label}", "const first = t('a'); const second = first; const label = open ? second : 'b';", ""],
    ["a const of the file", "{TITLE}", "", "const TITLE = 'Breatic';"],
    ["a const of the file, through one of the component", "{label}", "const label = TITLE;", "const TITLE = 'Breatic';"],
    ["a const in a template", "{`${label} · ${t('b')}`}", "const label = t('a');", ""],
    ["a const of an element", "{icon}", "const icon = <Icon name={name} />;", ""],
  ])("%s", (_what, child, before, around) => {
    expect(cutChild(child, before, around)).toEqual([]);
  });

  it("a const that hides a parameter of the same name", () => {
    expect(cutReports("export const A = ({ label, t }) => { if (label) { const label = t('a'); return <b className='truncate'>{label}</b>; } return null; };")).toEqual([]);
  });

  it.each([
    ["on the opening tag's line", "<span // direction:allow: a code, always left to right\n  className='truncate'\n>\n  {name}\n</span>"],
    ["on the class's line", "<span\n  className='truncate' // direction:allow: a code\n>\n  {name}\n</span>"],
    ["on the words' line", "<span\n  className='truncate'\n>\n  {name}{/* direction:allow: a code */}\n</span>"],
    ["on a line between them", "<span className='truncate'>\n  {/* direction:allow: a code */}\n  {name}\n</span>"],
    ["on the only line", "<span className='truncate'>{name}</span> /* direction:allow: a code */"],
  ])("a direction:allow marker %s", (_where, element) => {
    expect(cutReports(`export const A = ({ name }) => (\n${element}\n);`)).toEqual([]);
  });
});

describe("breatic/logical-direction does not excuse, for words cut short, a direction:allow marker", () => {
  it.each([
    ["on the line above the element", "/* direction:allow: a code */\n<span className='truncate'>\n  {name}\n</span>"],
    ["on the line below the words", "<span className='truncate'>\n  {name}\n  {/* direction:allow: a code */}\n</span>"],
    ["on the element beside it", "<p>\n<i className='truncate'>{t('a')}</i>{/* direction:allow: a code */}\n<span className='truncate'>{name}</span>\n</p>"],
  ])("%s", (_where, element) => {
    expect(cutReports(`export const A = ({ name }) => (\n${element}\n);`)).toHaveLength(1);
  });
});

/**
 * Lint one tooltip for words with no direction of their own.
 * @param tip The tooltip's content.
 * @returns What each such message says.
 */
function tipReports(tip: string): string[] {
  return reportsOf(`export function A({ name, member, open, t }) {\nreturn (\n${tip}\n);\n}`, "tipDirection");
}

describe("breatic/logical-direction reports a tooltip whose words have no direction of their own", () => {
  it.each([
    ["a name", "<TooltipContent>{name}</TooltipContent>"],
    ["a name or the interface's words", "<TooltipContent portal className='max-w-sm'>{name ?? t('a')}</TooltipContent>"],
    ["a name in an element", "<TooltipContent><span>{name}</span><span>{t('a')}</span></TooltipContent>"],
    ["a name in an element in a choice", "<TooltipContent>{open ? <p><b>{name}</b></p> : t('a')}</TooltipContent>"],
  ])("%s", (_what, tip) => {
    const messages = tipReports(tip);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/\bdir\b/);
  });
});

describe("breatic/logical-direction leaves alone a tooltip", () => {
  it.each([
    ["with a direction", "<TooltipContent dir='auto'>{name}</TooltipContent>"],
    ["with a direction the code works out", "<TooltipContent dir={dir}>{name}</TooltipContent>"],
    ["with the interface's words", "<TooltipContent>{t('a', { name })}</TooltipContent>"],
    ["with tRich()", "<TooltipContent>{tRich('a', { name }, tags)}</TooltipContent>"],
    ["with withNames()", "<TooltipContent>{withNames(t, 'a', { name })}</TooltipContent>"],
    ["with renderSlottedText()", "<TooltipContent>{renderSlottedText(t('a'), { name })}</TooltipContent>"],
    ["with valuesLine()", "<TooltipContent>{valuesLine([name, member.email])}</TooltipContent>"],
    ["with a bdi", "<TooltipContent><bdi>{name}</bdi></TooltipContent>"],
    ["with a direction on the name's own element", "<TooltipContent><p dir='auto'>{name}</p>{t('a')}</TooltipContent>"],
    ["with a direction:allow marker on its opening tag", "<TooltipContent> {/* direction:allow: a code */}\n<span>\n{name}\n</span>\n</TooltipContent>"],
    ["with a direction:allow marker on the way to the words", "<TooltipContent>\n<span> {/* direction:allow: a code */}\n{name}\n</span>\n</TooltipContent>"],
    ["with a direction:allow marker on the words", "<TooltipContent>\n<span>\n{name} {/* direction:allow: a code */}\n</span>\n</TooltipContent>"],
  ])("%s", (_what, tip) => {
    expect(tipReports(tip)).toEqual([]);
  });
});

/**
 * Lint one element for a user's words that stand bare in it.
 * @param element The element or fragment a component returns.
 * @returns What each such message says.
 */
function bareReports(element: string): string[] {
  return reportsOf(inComponent(element), "bareWords");
}

/**
 * Put one element in a component that has what the cases below name.
 * @param element The element or fragment it returns.
 * @param before Statements of the component before it returns.
 * @returns The file's source.
 */
function inComponent(element: string, before = ""): string {
  return `export function A({ member, members, row, studio, errors, open, name, request, email, caption, t }) {\n${before}\nreturn (\n${element}\n);\n}`;
}

/**
 * Lint one element that shows a const of the component it is in.
 * @param declaration The const.
 * @param element The element it returns.
 * @returns What each message about words that stand bare says.
 */
function constReports(declaration: string, element: string): string[] {
  return reportsOf(`export function A({ id, names, row, open, t }) {\n${declaration}\nreturn ${element};\n}`, "bareWords");
}

/** The names that hold a user's words as a bare identifier too. */
const USER_WORDS = [
  "actorName", "studioName", "projectName", "buyerName", "styleName", "spaceName", "documentName", "username", "email", "slug",
  "caption", "rationale", "modelNote", "suggestion", "suggestionBasis",
];

describe("breatic/logical-direction reports a user's words that stand bare", () => {
  it.each(["name", "request", ...USER_WORDS])("the property %s", (property) => {
    for (const element of [`<p>{row.${property}}</p>`, `<p>{row?.${property}}</p>`, `<p>{row.of.${property}}</p>`]) {
      const messages = bareReports(element);
      expect(messages, element).toHaveLength(1);
      expect(messages[0]).toMatch(/\b(?:dir|bdi|withNames)\b/);
    }
  });

  it.each(USER_WORDS)("the variable %s", (variable) => {
    expect(reportsOf(`export const A = ({ ${variable} }) => <div>{${variable}}</div>;`, "bareWords")).toHaveLength(1);
  });

  it.each([
    ["what may be missing", "<td>{row.actorName ?? '—'}</td>"],
    ["what stands in", "<td>{row.label ?? row.actorName}</td>"],
    ["what may be empty", "<td>{member.name || t('a')}</td>"],
    ["what a condition shows", "<p>{open && member.name}</p>"],
    ["one side of a choice", "<p>{open ? member.name : t('a')}</p>"],
    ["the other side", "<p>{open ? t('a') : member.name}</p>"],
    ["a side of a side", "<p>{open ? (row ? t('a') : member.name) : null}</p>"],
    ["a template", "<b>{`@${studio.slug}`}</b>"],
    ["a template in a choice", "<b>{open ? `${t('a')} · ${studio.slug}` : null}</b>"],
    ["parentheses", "<p>{(member.name)}</p>"],
    ["a fragment", "<>{studio.studioName}</>"],
    ["a component", "<DialogTitle>{studio.name}</DialogTitle>"],
    ["an element among others", "<p><Icon />{t('a')} {member.name}</p>"],
    ["an element in a choice", "<p>{open ? <b>{member.name}</b> : t('a')}</p>"],
    ["an element handed over in an attribute", "<Row icon={<b>{member.name}</b>} />"],
    ["an element beside one with a direction", "<p><bdi>{row.label}</bdi>{member.name}</p>"],
    ["an element around one with a direction", "<p>{member.name}<b dir='auto'>x</b></p>"],
    ["a list in an element with a direction, which is the list's", "<ul dir='auto'>{members.map((member) => <li>{member.name}</li>)}</ul>"],
  ])("in %s", (_where, element) => {
    expect(bareReports(element)).toHaveLength(1);
  });

  it.each([
    ["a call", "const email = useStore((s) => s.user?.email ?? '');", "email"],
    ["a lookup", "const studioName = names.get(id) ?? '';", "studioName"],
    ["another property", "const studioName = row.title;", "studioName"],
  ])("in a const filled by %s", (_what, declaration, name) => {
    expect(constReports(declaration, `<p>{${name}}</p>`)).toHaveLength(1);
  });

  it("once for each expression, however many of its words are a user's", () => {
    expect(bareReports("<p>{open ? member.name : member.email}</p>")).toHaveLength(1);
    expect(bareReports("<p>{member.name} · {member.email}</p>")).toHaveLength(2);
  });
});

// Neither `as` nor `!` is JavaScript, which is all the helpers above read.
new RuleTester({ languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } } }).run("logical-direction, a user's words in TypeScript", logicalDirection, {
  valid: [
    "const A = ({ member }: P) => <bdi>{member.name!}</bdi>;",
    "const A = ({ member }: P) => <p>{member.label as string}</p>;",
  ],
  invalid: [
    "const A = ({ member }: P) => <p>{member.name!}</p>;",
    "const A = ({ member }: P) => <p>{member.name as string}</p>;",
    "const A = ({ member }: P) => <p>{member!.name}</p>;",
    "const A = ({ member }: P) => <p>{(member.name as string | null) ?? '—'}</p>;",
  ].map((code) => ({ code, errors: [{ messageId: "bareWords" as never }] })),
});

describe("breatic/logical-direction leaves alone, where a user's words stand", () => {
  it.each([
    ["in a bdi", "<bdi>{row.actorName}</bdi>"],
    ["in a bdi with a direction", "<bdi dir='ltr'>{studio.slug}</bdi>"],
    ["in an element with a direction", "<p dir='auto'>{member.name}</p>"],
    ["in one whose direction the code works out", "<p dir={member.dir}>{member.name}</p>"],
    ["inside an element with a direction", "<p dir='auto'><b>{member.name}</b></p>"],
    ["further inside one", "<p dir='auto'><b><i>{member.name}</i></b></p>"],
    ["inside a bdi", "<bdi><b>{member.name}</b></bdi>"],
    ["in a fragment inside one", "<bdi><>{member.name}</></bdi>"],
    ["in an element in a choice inside one", "<bdi>{open ? <b>{member.name}</b> : null}</bdi>"],
    ["in a bdi in a choice", "<p>{member.name ? <bdi>{member.name}</bdi> : '—'}</p>"],
    ["in a menu's item, which brings its own", "<SelectItem value='a'>{studio.name}</SelectItem>"],
    ["inside a menu's item", "<SelectItem value='a'><b>{studio.name}</b></SelectItem>"],
    ["in an attribute", "<Row title={member.name} aria-label={`@${studio.slug}`} />"],
    ["in a function call", "<p>{initials(member.name)}</p>"],
    ["in a function call in a template", "<p>{`${initials(member.name)} · ${t('a')}`}</p>"],
    ["in withNames()", "<p>{withNames(t, 'a', { name: member.name })}</p>"],
    ["only in a condition", "<p>{member.name && t('a')}</p>"],
    ["only in a choice's question", "<p>{member.name ? t('a') : t('b')}</p>"],
    ["only as the way to something else", "<p>{member.name.length}</p>"],
    ["only as the key of something else", "<p>{row[email]}</p>"],
  ])("%s", (_where, element) => {
    expect(bareReports(element)).toEqual([]);
  });

  it.each([
    ["a form's message", "<p>{errors.email}</p>"],
    ["a form's message that may be missing", "<p>{errors?.email}</p>"],
    ["a form's message in a condition", "<p>{open && errors.username}</p>"],
    ["a variable called name, which is often the interface's", "<li>{name}</li>"],
    ["a variable called request", "<li>{request}</li>"],
    ["another property", "<p>{row.label}</p>"],
    ["a property that only starts like one", "<p>{row.nameCount} {row.emailed} {row.captions}</p>"],
    ["the interface's words", "<p>{t('a')}</p>"],
    ["written words", "<p>name, email and slug</p>"],
  ])("%s", (_what, element) => {
    expect(bareReports(element)).toEqual([]);
  });

  it.each([
    ["an element", "const caption = <Label>{row.label}</Label>;", "<p>{caption}</p>"],
    ["the interface's words", "const caption = t('a');", "<p>{caption}</p>"],
    ["the interface's words, from the translator by its other name", "const caption = translate('a');", "<p>{caption}</p>"],
    ["a sentence with its names cut", "const caption = cutNames(t, 'x', {});", "<p>{caption}</p>"],
    ["a bdi", "const email = <bdi>{row.email}</bdi>;", "<p>{email}</p>"],
    ["the interface's words or nothing", "const caption = open ? t('a') : undefined;", "<p>{caption}</p>"],
    ["an isolate()", "const email = isolate(row.email, locale);", "<p>{email}</p>"],
    ["a choice of them", "const caption = open ? <Label>{row.label}</Label> : t('a');", "<p>{caption}</p>"],
    ["a call, shown in a bdi", "const email = useStore((s) => s.user?.email ?? '');", "<p><bdi>{email}</bdi></p>"],
  ])("in a const of %s", (_what, declaration, element) => {
    expect(constReports(declaration, element)).toEqual([]);
  });

  it("outside an element", () => {
    expect(reportsOf("export const label = (member, t) => member.name ?? t('a');", "bareWords")).toEqual([]);
  });
});

describe("breatic/logical-direction and a direction:allow marker for a user's words", () => {
  it.each([
    ["on the only line", "<p>{member.name}</p> /* direction:allow: a code */"],
    ["on the words' line", "<p>\n{member.name}{/* direction:allow: a code */}\n</p>"],
    ["on the first line of the expression", "<p>\n{open // direction:allow: a code\n? member.name\n: t('a')}\n</p>"],
    ["on a line inside the expression", "<p>\n{open\n? member.name // direction:allow: a code\n: t('a')}\n</p>"],
    ["on the last line of the expression", "<p>\n{open\n? member.name\n: t('a') /* direction:allow: a code */}\n</p>"],
  ])("is excused by one %s", (_where, element) => {
    expect(bareReports(element)).toEqual([]);
  });

  it.each([
    ["on the line above the words", "<p>\n{/* direction:allow: a code */}\n{member.name}\n</p>"],
    ["on the line below the words", "<p>\n{member.name}\n{/* direction:allow: a code */}\n</p>"],
    ["on the element beside it", "<p>\n<b>{t('a')}</b>{/* direction:allow: a code */}\n<b>{member.name}</b>\n</p>"],
  ])("is not excused by one %s", (_where, element) => {
    expect(bareReports(element)).toHaveLength(1);
  });
});

/**
 * Lint one sentence for a user's words filled in bare.
 * @param call The call that writes the sentence.
 * @param before Statements before it.
 * @returns What each such message says.
 */
function parameterReports(call: string, before = ""): string[] {
  return reportsOf(`export function sentence({ member, file, held, open, email, locale, params, t }) {\n${before}\nreturn ${call};\n}`, "bareParameter");
}

describe("breatic/logical-direction reports a sentence filled in with a user's words", () => {
  it.each([
    "email", "filename", "query", "host", "style", "basis", "scenes", "contract", "oldSlug", "newSlug", "studio", "project", "space", "spaceName",
    "document", "inviterName", "said", "request", "base",
  ])("as its %s", (parameter) => {
    const messages = parameterReports(`t('a', { ${parameter}: member.value })`);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("withNames");
    // A message that branches on the placeholder would branch on withNames()'s marker.
    expect(messages[0]).toContain("isolate");
    expect(messages[0]).toContain("branches on it");
  });

  it.each([
    ["by its name alone", "t('a', { email })"],
    ["among others", "t('a', { count: 2, filename: file.name, name: 'b' })"],
    ["with the name in quotes", "t('a', { 'email': member.email })"],
    ["with a key the code works out", "t(`a.${member.kind}`, { email })"],
    ["with tRich()", "tRich('a', { email }, tags)"],
    ["as what may be missing", "t('a', { said: held.said ?? 'none' })"],
    ["as what stands in", "t('a', { said: 'b' ?? held.said })"],
    ["as one side of a choice", "t('a', { said: open ? held.said : 'none' })"],
    ["as the other side", "t('a', { said: open ? isolate(held.said, locale) : held.said })"],
    ["in a template", "t('a', { document: `${t('b')} · ${file.name}` })"],
    ["through another function", "t('a', { email: shorten(email) })"],
    ["in a call inside another", "toast.success(t('a', { email }))"],
    ["in a sentence inside a sentence", "t('a', { line: t('b', { email }) })"],
    ["beside one kept in one piece", "t('a', { oldSlug: isolate(held.slug, locale), newSlug: file.slug })"],
  ])("%s", (_how, call) => {
    expect(parameterReports(call)).toHaveLength(1);
  });

  it.each([
    ["a const of a user's words", "const who = member.email;"],
    ["a const of a mix", "const who = open ? t('b') : member.email;"],
    ["a const taken apart", "const { who } = member;"],
    ["a let", "let who = isolate(email, locale); if (open) who = email;"],
  ])("through %s", (_what, before) => {
    expect(parameterReports("t('a', { email: who })", before)).toHaveLength(1);
  });

  it.each([
    ["an element", "<p>{t('a', { email })}</p>"],
    ["an attribute that is shown as it stands", "<Row subtitle={t('a', { email })} />"],
    ["an element beside a named attribute", "<p aria-label={t('b')}>{t('a', { email })}</p>"],
  ])("in %s", (_where, element) => {
    expect(reportsOf(inComponent(element), "bareParameter")).toHaveLength(1);
  });

  it("once for each sentence, however many of its words are a user's", () => {
    expect(parameterReports("t('a', { oldSlug: held.slug, newSlug: file.slug })")).toHaveLength(1);
    expect(parameterReports("[t('a', { email }), t('b', { email })]")).toHaveLength(2);
  });
});

describe("breatic/logical-direction leaves alone a sentence", () => {
  it.each([
    ["written with withNames()", "withNames(t, 'a', { email })"],
    ["written with another function", "fill('a', { email })"],
    ["with nothing filled in", "t('a')"],
    ["with a number filled in", "t('a', { count })"],
    ["with another name filled in from the same words", "t('a', { line: email })"],
    ["whose words are handed over whole", "t('a', params)"],
    ["whose words are spread", "t('a', { ...params, count: 2 })"],
    ["with isolate()", "t('a', { email: isolate(email, locale) })"],
    ["with slotMarker()", "renderSlottedText(t('a', { email: slotMarker('email') }), { email })"],
    ["with t()", "t('a', { document: t('b') })"],
    ["with a string", "t('a', { said: 'none' })"],
    ["with a literal number", "t('a', { scenes: 3 })"],
    ["with a choice of a string and isolate()", "t('a', { said: held.said === undefined ? 'none' : isolate(held.said, locale) })"],
    ["with t() or a string in its place", "t('a', { document: t('b') ?? 'none' })"],
    ["with a template of them", "t('a', { document: `${isolate(file.name, locale)} · ${t('b')}` })"],
    ["with a template with no expression", "t('a', { document: `none` })"],
  ])("%s", (_how, call) => {
    expect(parameterReports(call)).toEqual([]);
  });

  it.each([
    ["isolate()", "const who = isolate(email, locale);"],
    ["t()", "const who = t('b');"],
    ["slotMarker()", "const who = slotMarker('email');"],
    ["a string", "const who = 'none';"],
    ["a choice of them", "const who = open ? isolate(email, locale) : 'none';"],
    ["a const of one", "const first = isolate(email, locale); const who = first;"],
  ])("with a const of %s", (_what, before) => {
    expect(parameterReports("t('a', { email: who })", before)).toEqual([]);
  });

  it.each([
    ["aria-label", "<p aria-label={t('a', { email })} />"],
    ["aria-description", "<p aria-description={t('a', { email })} />"],
    ["alt", "<img alt={t('a', { email })} />"],
    ["title", "<p title={t('a', { email })} />"],
    ["a choice in one", "<p title={open ? t('a', { email }) : undefined} />"],
    ["a template in one", "<p aria-label={`${t('b')} ${t('a', { email })}`} />"],
  ])("that no element shows: %s", (_what, element) => {
    expect(reportsOf(inComponent(element), "bareParameter")).toEqual([]);
  });
});

describe("breatic/logical-direction and a direction:allow marker for a sentence", () => {
  it.each([
    ["on the only line", "t('a', { email }) /* direction:allow: copied as it stands */"],
    ["on the parameter's line", "t('a', {\nemail, // direction:allow: copied as it stands\n})"],
  ])("is excused by one %s", (_where, call) => {
    expect(parameterReports(call)).toEqual([]);
  });

  it.each([
    ["on the line above", "[ // direction:allow: copied as it stands\nt('a', { email })]"],
    ["on the line below", "[t('a', { email }),\n// direction:allow: copied as it stands\n]"],
  ])("is not excused by one %s", (_where, call) => {
    expect(parameterReports(call)).toHaveLength(1);
  });
});

describe("breatic/logical-direction says one thing once", () => {
  it.each([
    ["words cut short", "<span className='truncate'>{member.name}</span>", "cutDirection"],
    ["words cut short in an element inside", "<span className='truncate'><b>{member.name}</b></span>", "cutDirection"],
    ["words cut short in a bdi", "<bdi className='truncate'>{member.name}</bdi>", "cutDirection"],
    ["a tooltip's words", "<TooltipContent>{member.name}</TooltipContent>", "tipDirection"],
    ["a tooltip's words in an element inside", "<TooltipContent><p>{member.name ?? t('a')}</p></TooltipContent>", "tipDirection"],
    ["words that stand bare", "<p>{member.name}</p>", "bareWords"],
    ["a sentence", "<p>{t('a', { email })}</p>", "bareParameter"],
    ["a sentence cut short", "<span className='truncate'>{t('a', { email })}</span>", "bareParameter"],
    ["a sentence with a piece cut short", "<span className='truncate'>{t('a', { email: isolate(email) })}</span>", "cutDirection"],
  ])("about %s", (_what, element, messageId) => {
    expect(reportsOn(inComponent(element))).toHaveLength(1);
    expect(reportsOf(inComponent(element), messageId)).toHaveLength(1);
  });

  it("about each of two different words", () => {
    const code = inComponent("<p>{member.email}<b className='truncate'>{member.name}</b></p>");
    expect(reportsOn(code)).toHaveLength(2);
    expect(reportsOf(code, "bareWords")).toHaveLength(1);
    expect(reportsOf(code, "cutDirection")).toHaveLength(1);
  });

  it("and nothing about words the marker excuses", () => {
    expect(reportsOn(inComponent("<span className='truncate'>{member.name}</span> /* direction:allow: a code */"))).toEqual([]);
    expect(reportsOn(inComponent("<TooltipContent>{member.name}</TooltipContent> /* direction:allow: a code */"))).toEqual([]);
  });
});

it("logicalDirection is the export the plugin registers", async () => {
  const module: Record<string, unknown> = await import("#rules/rules/logical-direction");
  expect(module["logicalDirection"]).toBe((breaticPlugin.rules as Record<string, unknown>)["logical-direction"]);
});
