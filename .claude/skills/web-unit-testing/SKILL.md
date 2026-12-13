---
name: web-unit-testing
description: Use before writing or fixing vitest/jsdom unit tests for packages/web (components, primitives, a11y assertions, DOM or storage stubs), and whenever you need to know whether any test in the repo really protects the code it claims to — when a test disagrees with the code, when checking coverage by deliberately breaking code (mutation), or when writing mocks and anti-drift tests.
---

# Unit tests (packages/web) and checking that a test protects anything

## The packages/web test environment

Unit tests run in jsdom (`jsdom` 29, `vitest` 4), not a browser. Where jsdom differs from a browser, the failure looks like a bug in your code.

- **Shared setup lives in `packages/web/vitest.setup.ts`; extend it instead of polyfilling per file.** It registers the `vitest-axe` matcher by hand (its `extend-expect` entry is empty), and stubs `ResizeObserver`, `IntersectionObserver`, pointer capture, `scrollIntoView` and `scrollTo` on `Element`, plus rects on `Node` and `Range`, which Radix, cmdk and ProseMirror reach for.
- **`vitest.config.mts` runs each file in a fresh fork of its own, half the machine's cores side by side (`pool: 'forks'`, `maxWorkers: '50%'`, `isolate: true`), with `unstubGlobals: true`, so every file gets fresh modules and its own jsdom document and window.** Within a file the tests share that document: the global `afterEach` in `vitest.setup.ts` sweeps `body` and resets the shared state it lists (the clock, locale, React Query online and focus state, `localStorage`, the page's `visibilityState`, `hidden` and `execCommand`), and any other shared state a test changes reaches the file's later tests, so its reset belongs in that `afterEach`. `vi.stubGlobal` is undone before every test, so never stub in `beforeAll` and expect it to last.
- **Primitive tests in `components/ui/__tests__/` follow one pattern: render without throwing, the token classes, the key ARIA, `className` overriding a default through `cn()`, and the ref or the primitive's specific behaviour.** Copy a neighbour when adding a primitive.
- **A component that reads our API (the model catalog every generation panel waits for, user names, project data) needs that call stubbed with `vi.spyOn(<api>, '<method>')`, as `GeneratePanelContainer-output-count.test.tsx` stubs `modelsApi.list`.** jsdom's page is `http://localhost:3000`, so an unstubbed call goes to `/api/v1` there: on a machine where any dev server listens on 3000 it gets a real answer and the test passes, and on CI nothing answers and it times out.
  Check: does the file still pass with `VITE_API_BASE_URL=http://127.0.0.1:9 pnpm vitest run <file>`?
- **To assert calls to `scrollTo`/`scrollIntoView` or stub any prototype method for one test, use `stubPrototype` (`src/test-utils/stub-prototype.ts`) and call the restore it returns in `afterEach`.** It saves and puts back the own descriptor, deleting the method where there was none; assigning back leaves an own copy where the method was only inherited, and the rest of the file then never sees a patch on the parent prototype.
- **`vi.spyOn(window.localStorage, ...)` never fires in jsdom; replace the whole object with `vi.stubGlobal('localStorage', { getItem, setItem, ... })`.** A spy on the instance is silently bypassed and the test passes while the behaviour it claims never happened (`use-agent-column-width.test.ts` uses the working form).
  Check: would this test go red if my implementation had no try/catch?
- **Under vitest 4, `vi.spyOn(element, 'load')` on a method the element inherits returns the spy already on the prototype when a `beforeEach` installed one (`vi.spyOn(HTMLMediaElement.prototype, 'load')`), so two elements' "spies" are one object and a call on either counts for both.** Tell elements apart by the context of each call: `expect(vi.mocked(HTMLMediaElement.prototype.load).mock.contexts).toEqual([element])` (`TimelineSpace.test.tsx`, the retry case).
  Check: is the method I am spying on an instance already a mock on its prototype?
- **A document test that starts a BlockNote block drag (`sideMenu.blockDragStart`) ends it with `blockDragEnd` in a `finally`.** BlockNote keeps the drag preview in module state, which lasts for the whole file, so a drag left running makes the file's next drag throw `NotFoundError` from `unsetDragImage`.
- **Read what a copy, a cut or a drag start writes with `written`, and give jsdom a copy command with `copyCommand`, both in `spaces/document/__tests__/paste-harness.ts`.** BlockNote's own page listener reads a drag back through `types` and `getData`, so a hand-made transfer without them throws in a later test.
- **Do not stub out the component whose wiring is under test.** `generate-tools.test.tsx` stubs `HoverPreview` as a props-dumping div, which is right for "what does the slot declare" and blind to whether Radix's `asChild` cloning reaches the button; `slot-hover-wiring.test.tsx` mounts the real component for that single question.
  Check: is the stubbed component the very thing the code under test has to connect to? If yes, write a separate file with the real one.

## a11y assertions

- **`expectNoA11yViolations` (`src/test-utils/a11y.ts`) reads only axe's `violations`; results axe declines to judge land in `incomplete` and pass silently.** With any modal open, `aria-hidden-focus` cannot fail. axe looks for that modal across the whole document, not the container you pass, and a nested `exclude` array is a cross-frame selector chain, not a list. The helper's TSDoc has the details; read it before changing the helper or excluding anything.
  Check: does this assertion actually evaluate the rule I think it does? Plant a real violation and see it go red.

## Is this test really protecting the code?

Breaking the line a web test claims to protect has two traps here:

- **Confirm the mutation reached the code that runs.** Tests that import `@breatic/shared`, `@breatic/core` or `@breatic/domain` from another package run their built `dist`, so mutating their `src` changes nothing until you build (the cross-package rule is in `AGENTS.md#testing`). If no test at all goes red, suspect the mutation first, then the test.
- **Break one branch at a time.** Rewriting a whole function to return a constant only proves the function is used; every `if/else` arm and every step of a fallback chain needs its own mutation.
  Check: did this mutation break exactly the branch I meant to check?
- **Mutate once per assertion named in the test title.** A test called "shows and accepts the pointer" needs one mutation for showing and one for accepting the pointer.
- **A mock's return value must have the same shape as the real function's return type.** `mockResolvedValue` accepts anything and typecheck only complains when you destructure a missing field, so a wrong-shaped mock lets the test assert on a shape production never produces. Open the replaced function's signature as soon as you write the mock.
- **A test written to stop two places drifting apart must import the value it pins from the code under test.** A copy typed into the test pins only the copy. Better still, assert on the real call path; an early signal is that the file's imports do not include the thing it claims to protect.
