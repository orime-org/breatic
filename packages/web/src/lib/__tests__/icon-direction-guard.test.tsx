// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An icon that means forward, back, next or "opens that way" points the other
 * way on a page laid out right to left: it is drawn with `rtl:-scale-x-100`.
 * One that shows a side of the screen, a shape or a turn is drawn as it is.
 *
 * Every lucide icon whose name says a direction is taken to mean the former
 * until it is listed below, so a new one has to be decided on. An icon turned
 * a quarter to point down (`rotate-90`) turns the other way once mirrored, or
 * it points up. One handed on as a value (`icon: LogOut`) shows no class here,
 * so it is wrapped in a component that draws it mirrored.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

import { cleanup, render } from '@testing-library/react';
import postcss from 'postcss';
import { compile } from 'tailwindcss';
import * as ts from 'typescript';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import * as MirroredIcons from '@web/components/MirroredIcons';
import { Accordion, AccordionItem, AccordionTrigger } from '@web/components/ui/accordion';

const SRC = resolve(import.meta.dirname, '../..');

const MIRRORED = 'rtl:-scale-x-100';

/** A lucide name that says a direction along the line. */
const DIRECTIONAL = /Left|Right|Forward|Backward|Undo|Redo|Indent|Outdent|LogIn|LogOut|Reply|Next|Previous|Skip|Rewind|TextAlign(?:Start|End)/;

/** Icons that show a side of the screen or a shape, wherever they are used. */
const PHYSICAL: ReadonlySet<string> = new Set([
  // A picture floated to a side, and text set against one.
  'AlignLeft', 'AlignRight', 'TextAlignStart', 'TextAlignEnd',
  // A column put on a side, a clip snapped to one, and a table's first column.
  'ArrowLeftToLine', 'ArrowRightToLine', 'PanelLeft',
  // Both ways at once.
  'ArrowLeftRight',
  // The arrow shape tool, and "opens elsewhere".
  'ArrowUpRight',
]);

/** Icons drawn as they are in one file, for what they mean there. */
const AS_DRAWN: Readonly<Record<string, readonly string[]>> = {
  // Points at the side of the screen the second panel was measured to fit on.
  'spaces/canvas/generate/second-panel.tsx': ['ChevronLeft', 'ChevronRight'],
  // The two ends of a video, which plays left to right in every language.
  'spaces/canvas/NodeContextMenu.tsx': ['SkipBack', 'SkipForward'],
};

/** An icon drawn the wrong way: where, which, and what is wrong. */
interface Finding {
  readonly at: string;
  readonly icon: string;
  readonly wrong: 'not mirrored' | 'handed on unmirrored' | 'points up once mirrored' | 'mirrored';
}

/**
 * The lucide icons a source file draws the wrong way.
 * @param file - Its path under `src`.
 * @param text - Its source.
 * @returns What is wrong, in the order of the file.
 */
function findingsIn(file: string, text: string): Finding[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  /** Local name to lucide name, for the icons that say a direction. */
  const icons = new Map<string, string>();
  const found: Finding[] = [];
  const add = (node: ts.Node, icon: string, wrong: Finding['wrong']): void => {
    found.push({ at: `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`, icon, wrong });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const named = node.importClause?.namedBindings;
      if ((node.moduleSpecifier as ts.StringLiteral).text === 'lucide-react' && named && ts.isNamedImports(named)) {
        for (const one of named.elements) {
          const icon = (one.propertyName ?? one.name).text;
          if (DIRECTIONAL.test(icon)) icons.set(one.name.text, icon);
        }
      }
      return;
    }
    const icon = ts.isIdentifier(node) ? icons.get(node.text) : undefined;
    const isName = ts.isPropertyAssignment(node.parent ?? node) && (node.parent as ts.PropertyAssignment).name === node;
    if (icon !== undefined && !isName && !ts.isJsxClosingElement(node.parent)) {
      const asDrawn = PHYSICAL.has(icon) || AS_DRAWN[file]?.includes(icon) === true;
      if (ts.isJsxOpeningLikeElement(node.parent)) {
        const className = node.parent.attributes.properties
          .find((one) => ts.isJsxAttribute(one) && one.name.getText() === 'className')?.getText() ?? '';
        const mirrored = className.includes(MIRRORED);
        if (mirrored && asDrawn) add(node, icon, 'mirrored');
        if (!mirrored && !asDrawn) add(node, icon, 'not mirrored');
        if (mirrored && /(?<![\w-])rotate-90/.test(className) && !className.includes('rtl:-rotate-90')) add(node, icon, 'points up once mirrored');
      } else if (!asDrawn && !(ts.isCallExpression(node.parent) && node.parent.expression.getText() === 'mirrored')) {
        add(node, icon, 'handed on unmirrored');
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * What is wrong in every source file, tests left out.
 * @returns The findings.
 */
function findings(): Finding[] {
  return readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => /\.tsx?$/.test(path) && !path.includes('__tests__/') && !path.startsWith('test-utils/'))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(SRC, path), 'utf8') }))
    .filter(({ text }) => text.includes('lucide-react'))
    .flatMap(({ path, text }) => findingsIn(path, text));
}

describe('icons that say a direction', () => {
  const found = findings();

  it('point the other way right to left when they mean forward, back, next or expand', () => {
    expect(found.filter((one) => one.wrong !== 'mirrored')).toEqual([]);
  });

  it('stay as drawn when they show a side of the screen', () => {
    expect(found.filter((one) => one.wrong === 'mirrored')).toEqual([]);
  });

  it.each([
    ['a bare icon', '<ArrowLeft className="size-4" />', 'not mirrored'],
    ['a renamed one', '<Back />', 'not mirrored'],
    ['one handed on as a value', '({ icon: ArrowLeft })', 'handed on unmirrored'],
    ['one handed on through the factory in `MirroredIcons`', 'mirrored(ArrowLeft)', undefined],
    ['one turned to point down', '<ArrowLeft className={cn("rtl:-scale-x-100", open && "rotate-90")} />', 'points up once mirrored'],
    ['a physical one that is mirrored', '<AlignLeft className="rtl:-scale-x-100" />', 'mirrored'],
    ['a mirrored one', '<ArrowLeft className="size-4 rtl:-scale-x-100" />', undefined],
    ['a physical one', '<AlignLeft />', undefined],
    ['one that says no direction', '<Check />', undefined],
  ])('the check reads %s', (_, use, wrong) => {
    const read = findingsIn('a.tsx', `import { AlignLeft, ArrowLeft, Check, ChevronRight as Back } from 'lucide-react';\nconst a = ${use};`);
    expect(read.map((one) => one.wrong)).toEqual(wrong === undefined ? [] : [wrong]);
  });
});

describe('the icons `MirroredIcons` hands on', () => {
  it.each(Object.entries(MirroredIcons))('%s turns over, with classes of its own or without', (_, Icon) => {
    const { container } = render(<><Icon /><Icon className='size-4' /></>);
    for (const icon of container.querySelectorAll('svg')) expect(icon.classList).toContain(MIRRORED);
    cleanup();
  });
});

describe('what the mirroring classes do on the page', () => {
  /**
   * A class name as plain letters: jsdom does not match one that holds an
   * escaped `>`, so the page and the rules are both read through this.
   * @param name - The class name.
   * @returns The same name, spelled in hex.
   */
  const plain = (name: string): string => `c${Buffer.from(name).toString('hex')}`;

  /** The rules that mirror or turn what is drawn here, as Tailwind writes them from the app's own entry sheet. */
  const rules: { selector: string; rule: postcss.Rule }[] = [];

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const loadStylesheet = async (id: string, base: string): Promise<{ path: string; base: string; content: string }> => {
      const path = id.startsWith('.') ? resolve(base, id)
        : id === 'tailwindcss' ? require.resolve('tailwindcss/index.css')
          : id === 'tw-animate-css' ? resolve(SRC, '../node_modules/tw-animate-css/dist/tw-animate.css')
            : require.resolve(id);
      return { path, base: dirname(path), content: readFileSync(path, 'utf8') };
    };
    const { build } = await compile(readFileSync(join(SRC, 'index.css'), 'utf8'), { base: SRC, loadStylesheet });
    render(<Accordion type='single' defaultValue='a'><AccordionItem value='a'><AccordionTrigger>Section</AccordionTrigger></AccordionItem></Accordion>);
    const used = [...document.querySelectorAll('[class]')].flatMap((one) => [...one.classList]);
    cleanup();
    postcss.parse(build([MIRRORED, ...used])).walkRules((rule) => {
      if (rule.some((one) => one.type === 'decl' && (one.prop === 'scale' || one.prop === 'rotate'))) {
        const selector = rule.selector.replace(/\.((?:\\.|[\w-])+)/g, (_, name: string) => `.${plain(name.replace(/\\(.)/g, '$1'))}`);
        rules.push({ selector, rule });
      }
    });
  });

  afterEach(() => {
    document.documentElement.removeAttribute('dir');
  });

  /**
   * Which way each icon on the page, drawn pointing right, ends up pointing.
   * The browser applies `scale` first and `rotate` after it.
   * @returns The way each points, in page order.
   */
  function pointing(): ('left' | 'right' | 'up' | 'down')[] {
    for (const one of document.querySelectorAll('[class]')) one.setAttribute('class', [...one.classList].map(plain).join(' '));
    return [...document.querySelectorAll('svg')].map(wayOf);
  }

  /**
   * Which way one icon points.
   * @param icon - The icon, its page's classes already spelled plain.
   * @returns The way it points.
   */
  function wayOf(icon: Element): 'left' | 'right' | 'up' | 'down' {
    const last = (prop: string): string | undefined => rules.filter((one) => icon.matches(one.selector))
      .flatMap(({ rule }) => rule.nodes.flatMap((one) => (one.type === 'decl' && one.prop === prop ? [one.value] : []))).at(-1);
    // Tailwind writes a negative turn as `calc(90deg * -1)`.
    const rotate = last('rotate') ?? '0deg';
    const degrees = Number(/-?\d+(?=deg)/.exec(rotate)?.[0]) * (rotate.includes('* -1') ? -1 : 1);
    const turn = degrees + (last('scale') === undefined ? 0 : 180);
    return (['right', 'down', 'left', 'up'] as const)[((turn % 360) + 360) % 360 / 90]!;
  }

  it.each([
    ['rtl', 'ltr', 'right'],
    ['ltr', 'rtl', 'left'],
  ] as const)('on an %s page, a mirrored icon in an %s region points %s', (page, region, way) => {
    document.documentElement.dir = page;
    document.body.innerHTML = `<div dir="${region}"><svg class="${MIRRORED}"></svg></div>`;
    expect(pointing()).toEqual([way]);
  });

  it('a section’s chevron points to the end of the line while shut and down while open, right to left', () => {
    document.documentElement.dir = 'rtl';
    render(
      <Accordion type='multiple' defaultValue={['open']}>
        <AccordionItem value='shut'><AccordionTrigger>Shut</AccordionTrigger></AccordionItem>
        <AccordionItem value='open'><AccordionTrigger>Open</AccordionTrigger></AccordionItem>
      </Accordion>,
    );
    expect(pointing()).toEqual(['left', 'down']);
  });
});
