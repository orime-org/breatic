// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import { breaticPlugin } from "#rules/index";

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

it("logicalDirection is the export the plugin registers", async () => {
  const module: Record<string, unknown> = await import("#rules/rules/logical-direction");
  expect(module["logicalDirection"]).toBe((breaticPlugin.rules as Record<string, unknown>)["logical-direction"]);
});
