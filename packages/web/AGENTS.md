# packages/web

`@breatic/web` is the React front end and runs in the browser. It includes the Canvas, Document, 3D, Timeline and Motion editors; `spaces/three-d/` renders the scene and `data/yjs/` owns its document commands and document-scoped editing session. These rules cover everything under `packages/web`; repo-wide rules are in the [root AGENTS.md](../../AGENTS.md). Read [docs/ARCHITECTURE.md#frontend](../../docs/ARCHITECTURE.md#frontend) when you need the implementation detail behind a rule here (node model, token bridge, scroll and overlay contracts).

## Package boundary
**Imports flow one way: `app → pages → spaces → features → stores → data → ui`, and `components`, `theme`, `i18n`, `lib`, `cloud` form one bottom group whose members may import each other.** The `web-layer-*` rules of `lint:dependency-cruiser` fail CI on an upward import; read [docs/ARCHITECTURE.md#layered-architecture](../../docs/ARCHITECTURE.md#layered-architecture) before moving code between layers.

**The only workspace packages web source imports are `@breatic/shared` and `@breatic/provider/pricing`, the browser-safe estimate ([packages/provider/AGENTS.md#four-entry-points](../provider/AGENTS.md#four-entry-points)); inside the package every import uses the `@web/*` alias.** Core, domain, server, worker and collab are Node code and cannot run in a browser.

**Configuration comes from `import.meta.env` (typed by `src/vite-env.d.ts`).** There is no `process.env` in the browser.

**`components/ui/` holds the shadcn vendor files; our own shared components live in the root of `components/` (e.g. `LoadingScreen.tsx`).** Vendor files carry no Orime header and `no-cjk` skips them. A file whose main export is a React component is named after it in PascalCase, hook files `use-foo-bar.ts` export `useFooBar`, every other file (a set of parts, a context, an editor node) and directory is kebab-case; tests sit in a sibling `__tests__/`. Read [docs/ARCHITECTURE.md#naming-conventions](../../docs/ARCHITECTURE.md#naming-conventions) when you create a file.

**A Space is a type (a template), not a route: one Project page hosts many Space instances.** Spaces open inside `/project/:projectId/*`; a Space type never gets a route of its own.

**The agent chat panel is per-user and never bound to Yjs; only a GenerativeNode's prompt is collaborative.** Chat history belongs to one user.

**Nobody sees `pages/agent-host/`, the page a local Agent works a Project through: a toast or dialog there reaches no one, so what goes wrong is thrown as a `ToolRefusal`, whose message its program reads.** It writes Spaces with the same functions as the user's own page.

## Production standards
**Scene object commands use `planSceneCommand` and `applySceneCommand` (`applySceneCommands` for several as one step) in `data/yjs/scene-document.ts`; each object record stores plain current values, edits overwrite fields and deletes remove the record.** Writing anywhere else bypasses the format version, lock and permission checks. The record format and personal-history origin are described in [docs/ARCHITECTURE.md#scene-document-format-and-commands](../../docs/ARCHITECTURE.md#scene-document-format-and-commands).

**Critical paths and invariants (StrictMode-safe resource hooks, Yjs collaboration, optimistic-update races) have 100% tests; markup is semantic, every action works with the mouse and focus is visible wherever the keyboard reaches; all copy is ICU in every interface language, never hard-coded; colours come from semantic tokens.** Raw brand colours are for the logo only; repo-lint `no-brand-usage` scans `src` `.ts/.tsx/.css` with comments stripped.

**A web change is done only after a real-browser pass in light and dark themes (plus collaboration and the auth flow when touched), the main flow walked with the mouse, and no bundle regression (`pnpm build && pnpm --filter @breatic/web verify:chunks`).** Unit tests do not see themes, focus order or chunk splits.

## Space writes go through the size gate
**Every local write to a Space document outside the ProseMirror editors runs inside `writeSpaceDoc(name, { kind, notify }, write)` (`data/yjs/space-write.ts`) or `runCanvasUndoBatch` (`data/yjs/canvas-space.ts`), with the kind of what it writes in Yjs (`add`, `edit`, `compound`, `delete`, `remove`), never a size estimate; ESLint `breatic/space-doc-write-gateway` enforces it, and editor transactions are judged by the filter in `features/collab-editor/space-size-gate.ts`.** A write with the wrong kind slips past the gate and is refused by collab, which rebuilds the user's document and loses the change. Read [docs/ARCHITECTURE.md#space-document-writes-and-the-size-cap](../../docs/ARCHITECTURE.md#space-document-writes-and-the-size-cap) before adding a write.

## Memoize what children receive
**`React.memo`, `useMemo` and `useCallback` are applied wherever a value or callback built during render reaches a child prop or a dependency array, even where no speed-up is measurable.** Every prop of a memoized component must be stable or the memo never bails, which is a defect; in high-frequency lists (canvas nodes) reuse the previous object for unchanged items. Check: is it rebuilt every render and passed down or into deps?

## Accessibility scope
**Screen-reader support and keyboard routes that do not make creating faster are out of scope; mouse operation, contrast, errors, semantic HTML and visible focus on what the keyboard reaches are in scope, as [the root rules](../../AGENTS.md#product-scope) define.** Answer screen-reader and keyboard-reach findings with that policy.

## Never render user HTML
**No user-controlled content reaches the DOM as markup; rendering user HTML needs an agreed protection design first.** Nothing on the chat path sanitizes, so markup would be live XSS. Check, both questions: am I putting user content in via `dangerouslySetInnerHTML`/`innerHTML`/`insertAdjacentHTML`/`document.write`? Am I handing it to a renderer that renders embedded HTML (e.g. `react-markdown` with `rehype-raw`)? `MarkdownMessage.tsx` is safe only while `rehype-raw` is in no `package.json`.

## Reuse components ui first
**Before writing any UI, of any kind (overlays, form controls, skeletons, badges, separators, avatars, empty states), grep `src/components/ui/` and use what is there.** Reuse the component itself, not its class names: copying `skeleton-shimmer` forks `Skeleton`'s implementation. When nothing exists, build it with the sizes, spacing, radii and colours the repo's siblings already use; count them first. Never hand-write an overlay or a `fixed inset-0` backdrop (inside the ReactFlow transform it positions against the transformed ancestor). Ask before adding a new shared primitive to `components/ui/`; one-off feature components need no approval.

## Vendor primitives
**When a vendor primitive's default styling conflicts with the design mock, change the vendor file in `components/ui/`; token names come from `src/theme/tokens.css`.** Do not run `shadcn init`: `components.json` and the token bridge are hand-written and `shadcn init` would overwrite them. Invoke `/radix-shadcn` ([skill](../../.claude/skills/radix-shadcn/SKILL.md)) before changing a primitive or an overlay.

**A third-party UI library is a candidate only if every visible part of it can take our styles and it composes with Radix and shadcn.** A library whose look we cannot fully replace does not enter the comparison at all.

## No native rendered controls
**Any interactive control whose look the browser or OS paints is forbidden; draw it ourselves.** Engines draw the same native control differently, and pixel consistency across engines is a product requirement. Check: does the browser or OS paint how this looks? Yes → self-draw.

| Native (forbidden) | Use |
|---|---|
| `<input type=color>` | react-colorful in a Radix Popover (`EmptyImageColorPicker`) |
| `<input type=range>` | `Slider` (`components/ui/slider`) |
| `<input type=date/time/…>` | a self-drawn picker, built in `components/ui/` first |
| bare `<select>` | `Select` (`components/ui/select`) |
| `<audio>`/`<video controls>` | `MediaPlayer` (`spaces/canvas/nodes/_shared/MediaPlayer.tsx`) |
| native scrollbar | `ScrollArea` (see the next rule) |
| browser autofill history dropdown | `autoComplete` on every text `<input>`/`<Input>`: `off`, or the matching token (`email`, `current-password`) |

ESLint `breatic/no-native-rendered-ui` enforces the JSX-detectable subset; a justified exception carries `native-ui:allow` plus the reason on the same line. `title=` used as a tooltip and native form-validation bubbles are also forbidden but have no guard.

## Every scroller is a ScrollArea
**Every visible scroll container, vertical or horizontal, is `components/ui/scroll-area.tsx` (`scrollbars` picks the axes); bare `overflow-auto/-scroll` scrollers and per-component scrollbar styles are forbidden.** The scroll behaviour contract is built into that component; ESLint `breatic/no-inline-scrollbar` enforces it. A scroller with a hidden bar uses `[scrollbar-width:none]`. Layout traps (centering inside the viewport, `flex-1` under `max-height`) are in `/web-layout-measure` ([skill](../../.claude/skills/web-layout-measure/SKILL.md)).

**Dialog height has two layers: the `dialog.tsx`/`alert-dialog.tsx` overlay scrolls and sets no `max-height`; a dialog whose length follows data pins its own height and scrolls inside a `ScrollArea`.** That keeps every dialog reachable in any viewport while headers and footers stay on screen. Check: does this dialog grow with data? Yes → own height plus inner scroller; no → set nothing.

**To scroll a container, compute against that container and call `scroller.scrollTo` (see `scrollTabToEdge` in `SpaceTabBar.tsx`); never call DOM `scrollIntoView`.** `scrollIntoView` moves every scrolling ancestor up to the document. Get the scroller from `ScrollArea`'s `viewportRef`. Check: which scroller am I moving? The details and the one exemption are in `/web-layout-measure`.

## Overlays
**An element carries at most one hover overlay; a tooltip and a `HoverPreview` never share a trigger.** Alternating them remounts the trigger or strands Radix state; put the empty-state text in `HoverPreview`'s `emptyHint`. Check: does this element already have a hover overlay? Yes → merge the content into it.

**A dropdown, popover or tooltip leaves a fixed visible gap from the surface it opens from, measured from the visible edge.** `sideOffset` measures from the trigger, so add any wrapping padding and border, or make a short trigger as tall as its row. Read the overlay-gap entry in [docs/ARCHITECTURE.md#key-conventions](../../docs/ARCHITECTURE.md#key-conventions) when setting an offset.

## Disabled controls
**Pick the disabled form by what a click should say.** Truly unavailable: HTML `disabled` with `cursor-not-allowed`, never mixed with `pointer-events:none`. Exists but a condition is unmet: `aria-disabled`, dimmed, normal cursor, and a click shows a toast saying why (HTML `disabled` fires no click or hover). Not built yet: `aria-disabled`, dimmed, `cursor-not-allowed`, no click handler, reason in a tooltip and the accessible name. Check: does a click have something to say? Is it "not now, because…" or "not built yet"?

## Every button is Button
**No hand-written `<button>` or `createElement('button')` in `packages/web`; use `Button` from `components/ui/button`.** One spelling lets every check see every button. `Button` passes through all button attributes, and `asChild` hands the element to the primitive that owns the trigger.

**Converting a raw `<button>` changes its spelling, not its look: keep `className` byte for byte and pass `variant={null} size={null}`.** cva applies defaults only for `undefined`. A button that already is a `Button` and whose look equals an existing variant uses that variant. Check: am I converting (→ `null`) or choosing a variant for a `Button` (→ the variant)? How to prove "equals" is in `/radix-shadcn`.

**`Button` hover styles use `hover-enabled:` (defined in `index.css`), in variants and at call sites.** It skips `:disabled` and `aria-disabled="true"`, so loading and disabled buttons do not react; `components/ui/__tests__/button.test.tsx` pins it.

ESLint `breatic/no-raw-button` scans `src/**/*.{ts,tsx}` and exempts only `components/ui/button.tsx`, `pages/_dev/` and tests. `components/ui/` as a whole is not exempt; `password-input` there is ours.

## Waiting buttons show loading
**A button whose press waits for the server uses the `loading` prop of `Button` (or `AlertDialogAction`) from press until the result is on screen; give its icon to `icon`.** A press with no visible wait invites a second press. Set the flag before the request and clear it on success and failure; wait only for the read that shows the result (see `absorb` in `use-studio-settings.ts`, `invalidateProjectListings` in `data/api/projects.ts`); track several buttons in one list per object (`mutationKey` + `useMutationState`, `lib/use-pending-keys.ts`); a confirm dialog stays open while waiting, closes on success, stays on failure. Check: does this press wait for the server? Yes → `loading`.

**Presses that create something or spend money (generate, understand, transcribe, mini-tool run, new conversation, membership checkout or tier change, new project, credit checkout, referral code binding, promoter application, web animation execution) run once: the wait lives in `runOnce` (`stores/task-actions-in-flight.ts`), the request carries an `Idempotency-Key` reused on resend, and the button reads `useRunning(intentId)`.** Reopening a panel must not allow a second run. **A request that charges as it is sent (an auto-renewing membership change) passes `resend: false`: it goes out once per press, and an unanswered one ends as "outcome unknown" with the state read again**, because a later resend would charge a buyer who has moved on.

## Button borders
**A standalone text button gets `variant='outline'`, including a dialog's Cancel; when the surrounding menu row, card or tab strip already draws the frame, it draws none.** A borderless word does not read as a button. This is judged on screen and has no lint rule, because the container lives in another file. Check: standalone text? → `outline`; unsure → `outline`.

## Lines are one pixel
**Every border and focus ring is 1px and `ring-offset` is never used.** Thicker lines make the chrome noisy. A 2px line needs explicit approval for that one place; having a reason is not approval. ESLint `breatic/one-px-border` enforces it. Check: am I writing a border or ring wider than 1px? Then it is wrong.

## Neutral active borders
**A neutral (black/white/grey) border that marks selected, focused or active state is always `border-active-border` (`--color-active-border`), tab underlines included.** One token keeps every active state identical. Coloured semantic borders (`border-status-*`, palette colours) and the vendor files are outside this rule. ESLint `breatic/active-border` catches static class combinations; runtime-built ones rely on this rule. Check: is a neutral border saying "this is selected"? → `border-active-border`.

## Links in content
**A link inside content uses `color: var(--color-content-link)` plus an underline.** Rich text also has an underline mark, so colour separates links from text and the underline keeps colour from being the only signal. `src/theme/__tests__/content-link-contrast.test.ts` measures its contrast. Chrome links (navigation, breadcrumbs, button-like links) stay neutral. Check: is this link inside running text and must it read as clickable? → content-link plus underline.

## Locked colours and motion
**`--color-palette-red` and every `--color-status-error*` token are locked.** Only this red is locked; every other colour may be tuned. It measures 4.00:1 (light) and 3.87:1 (dark) on menu surfaces, below AA, because raising it to 4.5:1 turns the dark-theme red pink. Its contrast is not a defect: a review that measures it judges the finding not a problem, citing this rule, and proposes nothing.

**No component adds a `prefers-reduced-motion` fallback.** Motion is part of the product; semantics and contrast still apply.

## Scope rules sit in a layer
**Every scope rule in `index.css` (`.scope el { … }`) is inside an `@layer`.** Unlayered rules beat every layered rule, including all Tailwind utilities, so utilities on elements inside the scope silently stop working. A property both the scope and its elements' utilities set belongs on the element. `chat-markdown-css.test.ts` guards only `.chat-markdown` and `document-body-layer-css.test.ts` only `.doc-body`'s layering; any other scope is unguarded. Check: is it in `@layer`? Does any property overlap with element utilities?

## Sizes follow content
**Widths and heights follow their content (`whitespace-nowrap` items in a content-sized container); a fixed value is used only when it is a product spec, such as the 288px canvas node.** A size fixed at the widest locale leaves gaps in the others. Verify in the interface languages with the longest words (German, Russian), in Arabic (right to left) and in both themes.

## Right to left
**The interface mirrors in a right-to-left language (Arabic): classes and CSS name the start and end of a line, never left and right, and what has a left and right whatever the language (canvas coordinates, media controls, timelines, the 3D view, picture crops) sits in a `DirectionRegion dir='ltr'`, with the panels floating over it in `dir='interface'`.** ESLint `breatic/logical-direction` reports a physical class, an element that cuts a user's words short, or a tooltip that shows them, without a `dir`, and a user's or the Agent's words shown bare or put into `t()` as they are; a justified one carries `direction:allow` plus the reason. What a user writes takes its own direction (`dir='auto'`). Invoke `/web-i18n` ([skill](../../.claude/skills/web-i18n/SKILL.md#right-to-left)) before placing an overlay, computing a sideways position, drawing a directional icon or showing a user's name in a sentence. Check: would this be wrong in a mirror?

## Demo decides structure, tokens decide values
**An approved demo decides function and geometry; every concrete value comes from our existing tokens.**

| Decided by the demo | Decided by the product |
|---|---|
| logic, structure, which element sits on which row, which cell is empty, which states exist and how each looks | colours, semantic tokens, type steps, spacing scale, radii, control sizes |

Invoke `/ui-demo-fidelity` ([skill](../../.claude/skills/ui-demo-fidelity/SKILL.md)) when implementing from a demo and when checking a change against its demo in the real app.

## UI copy informs
**Interface text tells the user the current situation, briefly, with a clear action; it does not explain why.** "Currently unavailable" is short enough; reasons go in code comments, never in locale files. Existing long strings do not comply, so never copy them as a template. Check: does this sentence state what is happening, or explain why? Explaining → delete.

## Interface text reads in the interface language
**Everything on screen reads in the interface language: product nouns, roles, `Slug`, mode names, value names, model descriptions and the default names of new things; only the brand `breatic`, model and vendor names, file formats, keys, units, words with a digit, and abbreviations and loanwords the language writes in Latin letters (AI, MV, vlog) stay as written, and so does the English a template prompt keeps for the model (bracketed camera moves and lyric sections, upper-case labels the picture draws).** English left in a Chinese screen reads as unfinished. One thing has one name per language: the glossary is the `glossary.*` and `role.*` keys and the five Space type names `spaces.kind.{canvas,document,timeline,threeD,webAnimation}`, and every other concept takes its word from `repo-lint/src/termbase.json`. repo-lint `translated-catalog-reads-in-its-language` fails a translated catalog that leaves English in, gives a glossary term a second name (`GLOSSARY_SYNONYMS` in `repo-lint/src/product-noun-denylist.ts`) or writes Chinese, Japanese or Korean punctuation or spacing the English way, and `translated-catalog-uses-the-termbase` fails one that names a concept without the termbase's word or with a word it forbids, and checks the termbase itself. ICU placeholders (`{studio}`) and URLs never change. Invoke `/web-i18n` ([skill](../../.claude/skills/web-i18n/SKILL.md)) before writing copy.

**Mode names are `canvas.generatePanel.mode.<code>`; value names, model and voice descriptions, switch hints and model variants are written in English in the model yaml and translated in `locales/model-catalog/<code>.json`.** `src/spaces/canvas/generate/__tests__/model-values-follow-locale.test.ts` fails when a new one has no translation. Check: does a new yaml word reach the screen? Add it to every file in `locales/model-catalog/`.

**A new node, group, Space or file is named in its creator's interface language from a catalog key (`canvas.defaultName.*`, `canvas.nodeNamePrefix.*`, `spaces.kind.*`) and the name is stored; source never writes an English display word.** `src/spaces/canvas/__tests__/source-names-follow-locale.test.ts` fails on a name prefix that skips `nodeNamePrefix`, an English type word used as a name, or an English `label`, `title` or `placeholder`.

## Keyboard shortcuts on both platforms
**Every shortcut works on macOS (`Cmd`) and Windows (`Ctrl`): match `event.metaKey || event.ctrlKey` and test both paths.** Platform habits differ: redo is `Cmd+Shift+Z` on macOS and `Ctrl+Y` plus `Ctrl+Shift+Z` on Windows. References: `spaces/canvas/format-shortcut.ts` for labels, `matchDuplicateShortcut` for matching.

## Toasts have one entry
**Every toast comes from `import { toast } from '@web/lib/toast'`; never import from `sonner`.** The wrapper exposes only `error`, `warning`, `success`, `info` (plus `loading`, `promise`, `dismiss`, `custom`), so every toast has a type that the Toaster colours by `data-type`, and it de-duplicates by `type:message`; pass `opts.id` for a fixed id (node-gate toasts use `warnNodeGate`). A real failure is `error`; a guard blocking an action is `warning`. ESLint `breatic/single-toast-entry` enforces it outside `lib/toast.ts`, `components/ui/sonner.tsx`, `pages/_dev/` and tests.

**A reached plan ceiling is the exception: `data/api/request.ts` opens the one prompt `TierLimitHost` draws, and a caller that catches the refusal checks `isTierLimitRefusal` and shows nothing of its own.** A second message would repeat the prompt without its Upgrade button. Check: does an entry open a form, or a file picker whose files are all stored, for something a plan limits? → `withTierRoom`. Is an answer worked out from a plan? → cache it under `PLAN_QUERY_ROOT`. How it works: [docs/ARCHITECTURE.md#a-reached-ceiling-at-an-entry](../../docs/ARCHITECTURE.md#a-reached-ceiling-at-an-entry).

## One TooltipProvider
**The only `TooltipProvider` is the one in `App.tsx` (`delayDuration={100}`); use `Tooltip`/`TooltipTrigger`/`TooltipContent` directly.** A nested provider changes timing for its subtree and splits Radix skip-delay grouping. TipTap NodeViews render through a portal and inherit it. ESLint `breatic/single-tooltip-provider` enforces it.

## Canvas overlays follow the viewport
**Any Radix overlay anchored to a canvas node (picker, tooltip, dropdown in generation or mini-tool panels) follows pan and zoom with `useFollowCanvasViewport(open)` (`spaces/canvas/generate/use-follow-canvas-viewport.ts`) plus `avoidCollisions={false}`; caret-anchored `@` overlays use floating-ui `autoUpdate({ animationFrame: true })`.** Radix repositions on scroll and resize but not on ancestor transforms, and ReactFlow pans by transform. References: `RatioResolutionPicker`, `ModelPicker`, `ImageModeToggle`, `HoverPreview` (`followCanvas`). Check: does this overlay open on the canvas anchored to a node or caret?

## Writes that must land skip frame scheduling
**Withdrawals, cleanup and leave notices are written immediately (`awareness.setLocalState`, `sendBeacon`, `fetch` with `keepalive`), never through `requestAnimationFrame`.** Hidden documents get no frames, and a throttler's "already scheduled" gate then swallows every later write. `spaces/canvas/use-publish-presence.ts` writes directly on `blur` and unmount, and `publish-throttle.ts` carries only droppable writes; `blur` alone covers app, window and tab switches. Check: must this write arrive? → write it now.

## Node state gating
**Every mutation entry of a canvas node (delete, upload, generate, edit content, move, rename) goes through `evaluateNodeGate` in `spaces/canvas/node-gate.ts` for the lock, keyed on state, never on node type; the delete block for a node with a task in flight, and for an annotation someone else wrote, is decided in `spaces/canvas/group-membership.ts`.** A new modality inherits the gate by routing its entries through it.

| Operation | Node locked (`data.locked`) | Task in flight |
|---|---|---|
| move, rename, edit, upload, generate | blocked | allowed |
| delete | blocked | blocked |

**A blocked command entry (keyboard or menu delete, upload picker, panel run, double-click to edit, dragging a locked node or group) shows `toast.warning` through `NODE_GATE_TOAST_KEY`; it never silently does nothing.** The generation panel still opens on a locked node and only the run is blocked. Check: does this change a node's content, position or existence? → `evaluateNodeGate`. Canvas details are in `/canvas-reactflow` ([skill](../../.claude/skills/canvas-reactflow/SKILL.md)).

## Group lock scope
**A Group lock freezes only geometry, structure (reparent-in, paste-into, ungroup, member removal) and the group's own identity; member content follows each member's own `data.locked`, and edges are never lock-gated.** The source of truth is the TSDoc at the top of `spaces/canvas/group-membership.ts`.

## Selection is the range
**In the document space a command acts on exactly the selected range: no trimming, no word expansion; spaces are content and vote on whether a mark is present; typing at the end of a formatted region continues it.** Toggle commands: all marked → shows on → click removes all; partly marked → shows off → click adds all. Cross-block selection is handled separately. Check: am I deciding the range from content? Early signals: `trim()`, `/^\s*/`, "all whitespace so it doesn't count" branches.

## Inputs send what they show
**What an input box displays is exactly what is sent; the program never performs an invisible action the user did not ask for.** The user cannot see the difference.

## Lists render from data
**Lists always render from data and show an empty state when empty; never hide a section because it is empty today.** Later data then needs no display change. Check: is this branch a special case for "no data today"? → delete it.

**The collab connection state is always visible (`ConnectionBanner`), and loading, error state, banner and toast stay four distinct notification forms.** Each tells the user something different.

**Client/server version drift is answered by a reload the user presses, never an automatic one: while the page still works, a new release opens a dialog the user can postpone (`ProjectUpdateNotice`); once a request is refused with `error.reason: 'request_shape'` and a newer build is live, `StaleReleaseDialog` offers only Update.** Both reload through `reloadForUpdate`; what the user has not sent to the Agent is kept whenever the browser unloads the page, a payment and back included (`keepAcrossReload` in `stores/reload-for-update.ts`). **A page whose account another window changed sends nothing more and is covered by `AccountSwitchDialog`: every channel to our backend checks the account gate in `data/session/account-switch.ts` before it sends and, if it stays open, closes on `onAccountLeft`: `request.ts`, `sse.ts` and the Agent run reader in `stores/chat-sessions.ts` wait on `accountGateOpen`; `collab-socket.tsx` creates sockets with `autoConnect: false` once `readAccountState()` is not `matching`.** A channel that skips them keeps sending with the cookie of another account.

## Product guide follows the UI
**A change to how users operate the canvas, document space, project page or chat panel updates `packages/domain/src/agent/tools/product-guide.ts` in the same PR.** The Agent answers "how do I…" from that guide alone. Check: which sentence in the guide becomes false? Is each quoted name shown on screen as text? Invoke `/product-guide-sync` ([skill](../../.claude/skills/product-guide-sync/SKILL.md)) for how the guide is split into sections, what it may quote and which tests cover it.

## Tests and smoke
**`test:smoke` and `test:visual` exist only in `packages/web`: run `pnpm --filter @breatic/web test:smoke` (or `test:visual`).** From the repo root either fails with exit code 254 ("command not found"), which is not a test failure.

**E2E specs import from `playwright/test` (no `@`).** `@playwright/test` is not installed and fails with `Cannot find module`.

## Skills
| Invoke | Before |
|---|---|
| [`/tailwind-tokens`](../../.claude/skills/tailwind-tokens/SKILL.md) | writing Tailwind classes, tokens, colours, shadows, radii or `index.css`/`tokens.css` rules |
| [`/radix-shadcn`](../../.claude/skills/radix-shadcn/SKILL.md) | building or changing Radix/shadcn overlays, tooltips, popovers, dropdowns, sonner toasts or focus behaviour |
| [`/canvas-reactflow`](../../.claude/skills/canvas-reactflow/SKILL.md) | changing canvas nodes, handles and edges, canvas Yjs data, gating and locks, or panels on the canvas |
| [`/tiptap-prosemirror`](../../.claude/skills/tiptap-prosemirror/SKILL.md) | changing the prompt editor, reference chips, `@` suggestions, the document body, IME handling or y-prosemirror |
| [`/react-state-traps`](../../.claude/skills/react-state-traps/SKILL.md) | writing hooks, memoized values, React Query gates or mutations, Zustand stores, WS/SSE hooks or API helpers |
| [`/web-layout-measure`](../../.claude/skills/web-layout-measure/SKILL.md) | writing flex, truncation or scroll layouts, measuring geometry, or scrolling programmatically |
| [`/smoke-e2e`](../../.claude/skills/smoke-e2e/SKILL.md) | writing or running smoke/E2E specs or browser probes |
| [`/web-unit-testing`](../../.claude/skills/web-unit-testing/SKILL.md) | writing vitest/jsdom tests, a11y assertions or DOM and storage stubs |
| [`/web-i18n`](../../.claude/skills/web-i18n/SKILL.md) | adding or changing UI copy, locale keys, product nouns or generation-panel labels |
| [`/ui-demo-fidelity`](../../.claude/skills/ui-demo-fidelity/SKILL.md) | implementing UI from an approved demo or checking it against one |
| [`/product-guide-sync`](../../.claude/skills/product-guide-sync/SKILL.md) | changing how users operate the canvas, document space, project page or chat panel |
