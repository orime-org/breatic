import '@testing-library/jest-dom/vitest';
// Register vitest-axe matchers globally (adds `toHaveNoViolations` to
// `expect`). Component tests use the matcher via the helper in
// `src/test-utils/a11y.ts`. Layer B of the a11y CI plan (layer A is the
// jsx-a11y ESLint plugin, see eslint.config.mts).
//
// NOTE: we do `expect.extend` manually instead of importing
// `vitest-axe/extend-expect`. The upstream `extend-expect.js` shipped
// in v0.1.0 is a 0-byte file (build bug), so the side-effect import
// silently does nothing and tests fail with "Invalid Chai property:
// toHaveNoViolations". Wiring the matcher by hand is the documented
// workaround until vitest-axe ships a fixed dist.
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from 'vitest';
// Namespace import: vitest-axe v0.1.0's `dist/matchers.d.ts` mis-types
// `toHaveNoViolations` as a type-only re-export (it is actually a
// runtime function), so a named import errors at tsc. Importing as a
// namespace works around the bad .d.ts.
import * as axeMatchers from 'vitest-axe/matchers';
expect.extend(axeMatchers as Parameters<typeof expect.extend>[0]);

// Augment vitest's `Assertion` interface so `.toHaveNoViolations()` is
// known to tsc throughout the test suite.
declare module 'vitest' {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors vitest-axe's own AxeMatchers shape
  interface Assertion<T = any> {
    toHaveNoViolations(): T;
  }
  interface AsymmetricMatchersContaining {
    toHaveNoViolations(): unknown;
  }
}
import { cleanup } from '@testing-library/react';
import { focusManager, onlineManager } from '@tanstack/react-query';
import { setLocale, setLocaleMessages } from '@breatic/shared';

import { canvasGraphs } from '@web/stores/canvas-graph';
import { canvasSessions } from '@web/stores/canvas-session';
import { endAllKeptEditors } from '@web/spaces/canvas/kept-editors';
import { LOCALE_CATALOGS } from '@web/test-utils/locale-catalogs';
import { jsdomPrototypes, takeBaseline } from '@web/test-utils/prototype-baseline';

// Register every locale we ship, once, so components rendered through
// `useTranslation` return real strings in tests. Default to English — suites
// that exercise localization call setLocale() themselves.
//
// Driven off LOCALE_CATALOGS rather than a list written out here, because a
// list written out here is a list that gets missed: this file named four of
// the five and never registered `ko`, so anything rendered under
// `setLocale('ko')` quietly fell back to English and passed for the wrong
// reason. The next locale we add should not need anyone to remember this file.
beforeAll(() => {
  for (const [tag, catalog] of LOCALE_CATALOGS) {
    setLocaleMessages(tag, catalog);
  }
  setLocale('en');
});

/**
 * Routes the window's animation-frame calls through a set of the handles
 * still waiting, so the end of a test can cancel what it left behind.
 *
 * @returns The handles requested and neither run nor cancelled yet.
 */
function trackAnimationFrames(): Set<number> {
  const pending = new Set<number>();
  const request = window.requestAnimationFrame;
  const cancel = window.cancelAnimationFrame;
  window.requestAnimationFrame = (callback) => {
    const handle = request((time) => {
      pending.delete(handle);
      callback(time);
    });
    pending.add(handle);
    return handle;
  };
  window.cancelAnimationFrame = (handle) => {
    pending.delete(handle);
    cancel(handle);
  };
  return pending;
}
// This file runs again for every test file while the window stays the same
// one, so the set is kept on the window and the wrapping happens only once.
const frameWindow = window as typeof window & { pendingAnimationFrames?: Set<number> };
const pendingAnimationFrames = (frameWindow.pendingAnimationFrames ??= trackAnimationFrames());

// jsdom's Blob has no stream(). Imported without one, `client-zip` puts a
// read-only stream() on the window's Blob.prototype, and every later file in
// the process that gives a File its own stream() with `Object.assign` then
// throws "Cannot assign to read only property 'stream'". A writable one, as a
// browser's is, is in place before any test file imports `client-zip`. It
// reads through arrayBuffer(): `new Response(blob)` cannot read a jsdom Blob
// and streams the text "[object File]" instead.
if (!('stream' in Blob.prototype)) {
  Object.defineProperty(Blob.prototype, 'stream', {
    value(this: Blob): ReadableStream<Uint8Array> {
      return new ReadableStream<Uint8Array>({
        start: async (controller): Promise<void> => {
          controller.enqueue(new Uint8Array(await this.arrayBuffer()));
          controller.close();
        },
      });
    },
    writable: true,
    configurable: true,
  });
}

// Auto-clean DOM after each test to prevent leakage across tests.
// Also reset locale to the default so a test that switched languages
// doesn't poison the next file in the run.
afterEach(() => {
  // The two resets come first and the hygiene sweep last, deliberately: an
  // exception in the sweep must not be able to skip them. Under one process
  // per package a skipped `cleanup()` or locale reset does not stay inside
  // the test that broke — it reaches every file that runs afterwards.
  //
  // The clock goes back first, before `cleanup()` unmounts anything. A fake
  // clock is process-wide the same way the online state below is, and it is
  // the most damaging one to leave standing: React's scheduler stops
  // advancing, so nothing flushes and every render in every later file yields
  // an empty body. The failures then land nowhere near the file that installed
  // it — CI showed 68 files failing on `Unable to find an element` while the
  // same suite was green locally, because the file order differed. Restoring
  // it here rather than in each of the files that install one means a test can
  // end any way it likes, including throwing mid-way.
  vi.useRealTimers();
  cleanup();
  // Every file shares this window, and jsdom runs all animation frames off one
  // `setInterval` that it starts on the first outstanding request and stops
  // only when none is left. A loop that never cancels keeps it running into
  // every later file; one started under a fake clock is a fake interval that
  // vanishes with the clock while jsdom still counts it as running, so no
  // frame fires again for the rest of the process. Cancelling what is left
  // brings the count to zero, which is the only thing that makes jsdom start a
  // fresh interval on the real clock. It runs after the clock is real again
  // and after the unmount has cancelled what it owns.
  for (const handle of pendingAnimationFrames) {
    window.cancelAnimationFrame(handle);
  }
  // `cleanup()` only takes back what testing-library rendered. A test that
  // attaches an element itself — mounting an editor needs one — leaves it
  // behind, and with one process per package every later FILE shares this
  // body: queries then reach into another file's leftovers and answer with
  // its content. Measured that way: a whole-document delete could not find
  // its dialog, and a Space assertion read text written three files earlier.
  // Sweeping here rather than in each file is what makes forgetting
  // impossible.
  document.body.replaceChildren();
  setLocale('en');
  // React Query's online state is a process-wide singleton, so a test that
  // goes offline to exercise a paused fetch takes every later file with it if
  // it never comes back — queries sit in `pending` forever and fail somewhere
  // with no relation to the cause. Restoring it here rather than in the file
  // that flips it means a test can end any way it likes, including failing
  // between the two calls.
  onlineManager.setOnline(true);
  // Its focus state is the same kind of singleton: once a test sets it, React
  // Query stops reading the page's visibility, and a later file that hides
  // and shows the tab sees no change. Undefined hands it back to visibility.
  focusManager.setFocused(undefined);
  // The tab's visibility is the same kind of state: a test steers it by
  // putting its own `visibilityState` and `hidden` on the one shared
  // document, and one left at hidden hands every later file a hidden tab.
  // Code that syncs only a visible tab (`chatLive`) then never syncs, and a
  // file far away fails on a stream that never opens (inner#2168). Deleting
  // them hands back jsdom's own, which reads visible.
  delete (document as { visibilityState?: unknown }).visibilityState;
  delete (document as { hidden?: unknown }).hidden;
  // jsdom has no `execCommand`; a test that gives the document a copy command
  // would hand it to every later file, where code that copies then succeeds.
  // The document itself stays out of the prototype baseline because React and
  // user-event leave markers on it that must outlive a file.
  delete (document as { execCommand?: unknown }).execCommand;
  // A canvas's render buffer, session and text editors are kept by Space id
  // for as long as the tab is open, so they outlive an unmount the way the
  // online state does: every test renders a fresh canvas, and a later one
  // using the same Space id would otherwise start on another test's nodes and
  // open panel.
  canvasGraphs.clear();
  canvasSessions.clear();
  endAllKeptEditors();
  // `localStorage` is process-wide the same way the two above are, and what it
  // holds now decides what a page renders: the project page opens on the tab
  // strip stored under the signed-in account, so a file that leaves one behind
  // hands the next file a strip instead of the landing rule. Sweeping here is
  // what keeps a test from having to remember.
  window.localStorage.clear();
  // Removing a container does not take its sheets out of
  // `document.styleSheets` in jsdom: they stay listed with
  // `document.contains(ownerNode) === false`. Re-attaching and removing is
  // what makes jsdom deregister them — removal is the only event it listens
  // for, so removing an already-detached node does nothing.
  //
  // This is memory hygiene, not correctness: measured, the a11y assertions
  // reach the same verdict with the ghost count at 134 as they do at 0.
  for (const sheet of Array.from(document.styleSheets)) {
    // `ownerNode` is `Element | ProcessingInstruction | null`; only an Element
    // can be re-attached and removed, so narrow rather than assert.
    const node = sheet.ownerNode;
    if (node instanceof Element && !document.contains(node)) {
      document.head.appendChild(node);
      node.remove();
    }
  }
});

// A note on the <style> elements vitest injects for each file's CSS imports:
// they land in the one head every file in the package shares and nothing takes
// them back out. Measured over a full one-process run, that accumulation peaks
// at three — not worth reclaiming, and reclaiming it is actively wrong: a
// library that injects its stylesheet once per process (sonner) never injects
// it again, so giving sheets back leaves every later file without CSS the
// isolated run had. An earlier commit on this branch claimed a peak of 105;
// that figure does not reproduce, and what it actually counted is not known.

// jsdom has no WebGL constructor. Libraries may check it before asking a
// canvas for a context; individual tests still own their getContext/GL mocks.
// Reapply after vitest's per-test unstub, and restore with the shared cleanup.
beforeEach(() => {
  vi.stubGlobal('WebGLRenderingContext', class {});
});

// jsdom lacks several APIs that Radix / cmdk / shadcn primitives use.
// Provide minimal polyfills so component tests focus on contracts.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver ??=
  ResizeObserverStub;

(globalThis as unknown as { IntersectionObserver?: unknown }).IntersectionObserver ??=
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  };

if (typeof Element !== 'undefined') {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.scrollTo ??= () => {};
}

// jsdom lacks layout APIs on non-Element nodes AND on Range. ProseMirror's
// coordsAtPos (reached via a focus() scrollIntoView) calls getClientRects /
// getBoundingClientRect on the node OR a text Range at the caret — once
// reference chips are flanked by real spaces (reference-mention-whitespace.ts),
// the caret can land on a text node / text range at the doc edge. jsdom
// implements these on neither Text nodes nor Range. Stub both (Element has them
// natively, so `??=` won't override) → scroll-into-view no-ops in tests, real
// browsers compute real rects.
{
  const zeroRect = (): DOMRect =>
    ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      width: 0,
      height: 0,
      toJSON: () => ({}),
    });
  const emptyRects = (): DOMRectList => [] as unknown as DOMRectList;
  const protos = [
    typeof Node !== 'undefined' ? Node.prototype : null,
    typeof Range !== 'undefined' ? Range.prototype : null,
  ];
  for (const proto of protos) {
    if (!proto) continue;
    const p = proto as unknown as {
      getClientRects?: () => DOMRectList;
      getBoundingClientRect?: () => DOMRect;
    };
    p.getClientRects ??= emptyRects;
    p.getBoundingClientRect ??= zeroRect;
  }
}

// jsdom implements no hit testing, so `document.elementFromPoint` is absent
// entirely (not "returns null" — the property does not exist). ProseMirror's
// `posAtCoords` reaches it on every call (`prosemirror-view/dist/index.js:467`
// picks the receiver with a ternary, and in jsdom both of its branches are the
// same `document`), so without this the editor throws a TypeError that surfaces
// as an unhandled error from inside a debounced plugin timer rather than as a
// failing assertion.
//
// Answering null does NOT mean `posAtCoords` answers null. Measured: it answers
// `{pos: 0, inside: -1}` for (0,0) and (1,1), null from (2,2) out. Every
// rectangle in jsdom is zero-sized at the origin, and `inRect` allows 1px of
// slack (`dist/index.js:389-391`), so points within 1px of the origin are read
// as inside the editor and resolved to a real position. Worth knowing because
// a zero-rect layout makes many callers ask about exactly that corner.
if (typeof Document !== 'undefined') {
  Document.prototype.elementFromPoint ??= () => null;
}

// jsdom implements no ClipboardEvent at all (checked against jsdom 29:
// `new ClipboardEvent('paste')` throws "ClipboardEvent is not defined").
// ProseMirror's own `view.pasteHTML(html)` constructs one when the caller does
// not supply an event, so without this the editor's real clipboard pipeline is
// unreachable from a test and paste behaviour could only be checked in a
// browser. The stub carries `clipboardData` because that is the field a paste
// event is defined by; ProseMirror does not read it on this path — the HTML
// comes in as an argument — so nothing here decides what gets pasted.
(globalThis as unknown as { ClipboardEvent?: unknown }).ClipboardEvent ??= class
  extends Event {
  readonly clipboardData: DataTransfer | null;

  constructor(
    type: string,
    init?: EventInit & { clipboardData?: DataTransfer | null },
  ) {
    super(type, init);
    this.clipboardData = init?.clipboardData ?? null;
  }
};

if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
}

// jsdom implements the layout-independent part of the DOM only, so it has no
// `elementsFromPoint`. BlockNote's side menu calls it on `editor.root` for
// every pointer move to find the block under the cursor; without it the
// exception surfaces as an unhandled error from any test that renders a
// document — 210 of them across the document suite, which leaves every test
// green and the run's exit code 1. An empty list is the honest answer in a
// tree that has no layout.
if (
  typeof document !== 'undefined' &&
  typeof document.elementsFromPoint !== 'function'
) {
  document.elementsFromPoint = () => [];
}

// A file's stubbed globals end with the file. Every file in this package runs
// in one process, and a stub left standing reaches the next file as it imports
// its modules: a test that replaced `URL` with an object made the next file's
// `new URL(...)` at import time throw "URL is not a constructor".
afterAll(() => {
  vi.unstubAllGlobals();
});

// A file's changes to the DOM prototypes end with the file, the same way: a
// method one file put on `HTMLElement.prototype` and never took back reached
// every later file's elements, and a `URL.createObjectURL` one file replaced
// answered every later file. The baseline is taken once, from the first
// file, after the polyfills above; this file runs again for every file while
// the window stays the same one, so it is kept on the window. `afterAll` hooks
// run in the reverse of the order they were registered and setup files
// register first, so this runs after a file's own `afterAll` restores.
const baselineWindow = window as typeof window & { restorePrototypes?: () => void };
const restorePrototypes = (baselineWindow.restorePrototypes ??= takeBaseline([...jsdomPrototypes(), URL]));
afterAll(() => {
  restorePrototypes();
});

// Run-once presses live in a module-level registry, outside any component.
// Imported here, after the case, so a file that mocks `sonner` has already
// put its mock in place: a static import from this file would load the toast
// wrapper first, bound to the real one.
afterEach(async () => {
  const { resetRunOnceForTests } = await import('@web/stores/task-actions-in-flight');
  resetRunOnceForTests();
});
