---
name: web-i18n
description: Use before adding or changing UI copy or keys in the root `locales/*.json`, `locales/template-styles/*.json` or `locales/model-catalog/*.json`, writing ICU messages, naming product terms, modes, generation-panel values or the default names of new things in a translated language, or changing the language switcher, in packages/web or anywhere that renders those catalogs.
---

# Web i18n traps and details

The rule that everything on screen reads in the interface language, and the guards that enforce it, are in the web package rules ([packages/web/AGENTS.md](../../../packages/web/AGENTS.md#interface-text-reads-in-the-interface-language)). This skill holds the details behind them.

## Message format

### ICU placeholders use single braces

**A placeholder in a locale message is `{name}`.** The catalogs are rendered with `intl-messageformat` (ICU); a Handlebars-style `{{name}}` is not a placeholder there and renders literally. Double braces are legitimate only where an ICU `select` or `plural` branch opens around a placeholder (`other {{role}}`), so when porting copy from another engine, read each `{{` rather than replacing them blindly.

### Numbers follow the language

**Pass a number to `t` as a number: a plain `{seconds}` writes it the way the language writes numbers, with at most three decimals and no grouping, and `{seconds, number}` adds the grouping.** A number turned into text first (`toFixed`, a template string) keeps the English point, which a German user reads as a thousands mark. Seconds shown on their own go through `secondsText` (`lib/seconds-text.ts`), never a written-out `s`. A number box shows `formatDecimal`, reads `parseDecimal` or `parseAmount`, and keeps what is typed with its language (`lib/typed-number.ts`), so a language switch rewrites the same number.

### Locale edits need a dev restart

**After editing the root `locales/*.json`, restart the Vite dev server before checking the page.** The web package imports the catalogs through the `@locales` alias (`packages/web/src/i18n/locale-bootstrap.ts`) from outside its Vite root, and a running dev server has kept showing the old sentence after such edits while unit tests, which read the files from disk, pass. Check: the page disagrees with the locale file? See whether dev was started before the edit.

## Line breaks follow the page language

**`<html lang>` is the active locale (`activate` in `src/i18n/locale-bootstrap.ts`), so an element never sets `lang` itself to get the right line breaks.** A short line of copy that must not split a Japanese word (a failure line, a toast title, an empty state) adds `[word-break:auto-phrase]`, which Chrome applies to Japanese only; a centred line adds `text-balance`, a left-aligned one `text-pretty` (the two are values of one property).

## Right to left

`activate` sets `<html dir>` from `INTERFACE_LOCALES`, and `App.tsx` gives Radix the same direction. Arabic is the language that runs right to left.

| Writing | Do |
|---|---|
| A class or a CSS rule with a side | The logical form (`ms-`, `pe-`, `inset-s-`, `text-start`, `border-e`, `margin-inline-start`); `rtl:` for what has none, such as a `translate-x` or a shadow offset |
| An overlay on the left or right (`side='right'`) | Write it for a page that runs left to right; the primitives in `components/ui/` swap it (`useReadingSide` in `lib/reading-direction.ts`). `align` follows the direction by itself |
| A sideways scroll position | `scrollOffset` and `scrollLeftFor` in `lib/reading-direction.ts`: `scrollLeft` is 0 at the right edge and negative towards the left |
| A left or right arrow key | In a menu or a row it means next or previous and swaps; in text it follows the paragraph; on the canvas, a timeline or a picture it moves that way on the screen |
| An icon that says forward, back, next, undo or leave | `rtl:-scale-x-100`, or a ready one from `components/MirroredIcons.tsx` when it is handed on as a value. Play, clocks, checks, logos and "insert to the left" stay |
| Something with a left and a right of its own | `DirectionRegion dir='ltr'`, and `dir='interface'` around the panels and menus inside it. It sets the DOM `dir` and Radix's provider together; one without the other leaves sliders or CSS running the other way |
| What a user wrote | `dir='auto'` on the element that shows it alone; a name or an address on a line of its own among interface lines is `<bdi>` (`<bdi dir='ltr'>`) inside an element without a `dir`, since `dir` on the element also moves it to its own side; `[unicode-bidi:plaintext]` for text of several lines; `withNames` (`lib/slotted-text.tsx`) for a name, an email address or a query inside a translated sentence, and `isolate` (`@breatic/shared`) around the value where the sentence can only be a string or the message branches on the value, as on `said`: that message keeps `t()`. An address, code or key chord is `dir='ltr'`. Several names of a list go through `valuesLine` too, never `join(', ')`. Several values joined on one line go through `valuesLine` (`lib/values-line.ts`), in every language: an Arabic name in an English line moves the number after it. `logical-direction` knows these words by the names that hold them (`USER_WORDS`, `USER_FIELDS`, `USER_PARAMETERS` in the rule) and reports one shown bare or put into `t()`; a new field or placeholder for such words is added there, and a placeholder also to `USER_WORDS` in `lib/slotted-text.tsx` unless every message with it branches on it |
| Text that is cut short (`truncate`, `line-clamp-*`) | `dir` on the cutting element itself, or it loses its beginning in the other direction; a `<bdi>` inside it does not help, and `logical-direction` reports a cut element that shows words from outside the catalogs and has none. A label beside a cut value stays outside the cut element; a sentence with a name in it goes through `cutNames` (`lib/slotted-text.tsx`) in a `flex whitespace-pre` element, and anything else on that line can shrink too, or it runs over its neighbours |
| A tooltip that gives a user's words in full | `dir='auto'` on `TooltipContent` or on the element in it that holds them, `dir='ltr'` for an address; `logical-direction` reports one without |
| A reading: a signed number, `W×H`, a number with a Latin unit | `<bdi>` around it in the component; in `ar.json`, `\u200e` (written as the escape, `no-trojan-source` rejects the raw character) before a sign or `×` that starts a number, and `\u200f` after an Arabic comma between a Latin word and a number, which would otherwise change places (`catalog-grammar.ts` reports it). A range such as `0–4` needs nothing. A percentage is `formatPercent` (`lib/format-decimal.ts`): Turkish puts the sign first and German a space before it |
| A raw `<input dir='auto'>` or `<textarea dir='auto'>` with no hint | `placeholder=''`: `index.css` finds an empty box by `:placeholder-shown` and starts it from the interface's side. `Input` and `Textarea` in `components/ui/` do this themselves |
| An editor's text | `dir` on the DOM only, never as a node attribute: y-tiptap writes attributes into the shared document |

Check: is a direction stored in a user's data, or a mark added to a stored name? Then it is wrong; direction is only shown.

## Labels as long as the longest language

**A label the user chooses by is shown whole in every language: it takes a row or column of its own or wraps, and only a name a user wrote, or a choice whose button repeats it whole on hover or in its menu, is cut with `truncate`.** German, Russian and Arabic labels run to twice the English width, so a grid measured against English cuts them. Check: open the panel in German, Russian and Arabic.

## The language switcher

### Language names stay native

**The language switcher labels each language with its own native name, which never changes with the interface language.** A user who cannot read the current language must still find their own. The names are written once in `packages/web/src/features/preferences/supported-langs.ts` (`nativeName`) and are deliberate product data, not catalog entries.

## Naming things in a translated language

1. **One term, one name per language.** The glossary keys (`glossary.*`, `role.*` and the five Space type names `spaces.kind.{canvas,document,timeline,threeD,webAnimation}`; their `*Sub` descriptions are ordinary sentences) give each product noun its name; every sentence uses that word, and `GLOSSARY_SYNONYMS` in `repo-lint/src/product-noun-denylist.ts` lists the second names the guard rejects. A word that names something else (storage space, a time axis) is ordinary language and is not a glossary term. A concept outside the glossary (transfer, credits, reference, pick, send) takes the approved word `repo-lint/src/termbase.json` gives it in that language, and a key whose English names the concept must use that word, an `accepted` form of it (an inflection, never a synonym) or one of its fixed compounds (the Chinese name of the text-to-image mode keeps its one-character word for picture); the termbase also lists the words each concept may not take. A new key whose English matches a word family that lists its keys goes into one sense's `keys` or `except` (`except` is for a key whose English is another sense; `exceptIn` lists, per language, a key of this sense that language renders without the word, which lifts only the missing-word requirement and still rejects forbidden words), or the check reports it unclassified; another concept's longer word does not count as this concept's word unless the key names that concept too. A new concept, or a new sense of an English word, gets its own entry: a shared UI word whose Microsoft Terminology Collection sense matches takes Microsoft's term, a concept of the product's own keeps the catalog's word, anything else takes the same-sense word most keys use, and every word must read naturally and stand alone. A prompt's `(💡 …)` note is screen text: it gives each node and input name and each generation panel slot label as the screen shows it.
2. **A sentence that quotes a mode, a slot or a tool uses its on-screen name.** `mode-names-follow-locale.test.ts` checks every catalog sentence that quotes a mode in English quotes the panel's name in each language.
3. **A slot that now holds a translated word sits in a Chinese or Japanese sentence without spaces** (`{tier}`, `{period}`, `{role}`, `{mode}`, `{plan}`, `{toolName}`; `tier-placeholders-sit-in-cjk.test.ts`).
4. **Each catalog writes its own punctuation; the rules for the European languages, Thai and Arabic (French no-break spaces, each language's quotes, the Arabic comma and question mark, plural categories) are in `repo-lint/src/catalog-grammar.ts`, and the guard reads every value, template prompts and style paragraphs included (only a prompt's `(💡 …)` note keeps its half-width parentheses, which the proposal parser reads).** Chinese writes the comma, question and exclamation marks, colon, semicolon and parentheses full-width beside its text, the ellipsis as U+2026 and the dash as a tight doubled U+2014; Japanese writes full-width parentheses, U+2026, the tight doubled dash and ranges with U+301C; Korean keeps Latin punctuation but writes U+2026, a single spaced U+2014 and ranges with `~`; Chinese writes ranges with U+2013. Japanese screen text puts a half-width space between half-width letters or digits (a numeric placeholder included) and kana or kanji (digit, space, counter; a numeric placeholder, space, the word for seconds), except beside U+3002, U+3001 and corner brackets and in the fused words the check lists (song sections written with a Latin letter, the four-panel comic); prompt text (template prompts, style paragraphs, Agent role templates) sets them tight.
5. **What stays as written:** the brand `breatic`, model and vendor names, file formats, units, keys, words with a digit, and abbreviations and loanwords the language writes in Latin letters (AI, MV, vlog) (`KEPT_ENGLISH_WORDS` and `KEPT_ENGLISH_PHRASES` list them for the guard; `KEPT_SAME_WORDS` lists, per language in Latin letters, the words it spells as English does, and an entry no translation uses is reported), and the English a template prompt keeps for the model: camera moves and lyric sections in square brackets (`[Push in]`, `[Verse]`) and upper-case labels the picture draws. ICU placeholders and URL paths such as `/studio/{slug}` are never touched.
6. **The user manual and the READMEs name controls as the screen does.** `docs/USAGE-CN.md` quotes zh-CN control names and every `README-<LANG>.md` names the Space types and controls in its language; no check compares them with the catalogs. Check: did I change a `zh-CN.json` value? Search `docs/USAGE-CN.md` for the old one.

## Generation panel text

### Three kinds of panel text

The generation panel shows three kinds of text, each with its own source:

| Kind | Examples | Source |
|---|---|---|
| The panel's own text and mode names | Reset · On · Error · placeholder hints · Single / Dialogue · Text to Image | `locales/*.json` (mode names under `canvas.generatePanel.mode.<code>`) |
| Control names (what is being set) | Quality · Horizontal angle · Camera position | locale keys such as `canvas.generatePanel.param.<param>` |
| Value names (what was picked), model and voice descriptions, switch hints, model variants | XHigh · Front · Low angle · Pan left · Image-to-Video | written in English in the model YAML (`value_labels`, `camera_commands[].name`, `description`, `variant`), translated in `locales/model-catalog/<code>.json` |

The name of a group of values (camera movement: pan / tilt / dolly) answers "what is being set" and is a control name; each item in the group (Pan left) is a value. **Language names are the one exception**: a parameter declares them with `value_locales` (`packages/domain/src/model-catalog/param-declaration.ts`) so that `Intl` reads them out in the user's language; never write those by hand.
