---
name: web-i18n
description: Use before adding or changing UI copy or keys in the root `locales/*.json`, `locales/template-styles/*.json` or `locales/model-catalog/*.json`, writing ICU messages, naming product terms, modes, generation-panel values or the default names of new things in a translated language, or changing the language switcher, in packages/web or anywhere that renders those catalogs.
---

# Web i18n traps and details

The rule that everything on screen reads in the interface language, and the guards that enforce it, are in the web package rules ([packages/web/AGENTS.md](../../../packages/web/AGENTS.md#interface-text-reads-in-the-interface-language)). This skill holds the details behind them.

## Message format

### ICU placeholders use single braces

**A placeholder in a locale message is `{name}`.** The catalogs are rendered with `intl-messageformat` (ICU); a Handlebars-style `{{name}}` is not a placeholder there and renders literally. Double braces are legitimate only where an ICU `select` or `plural` branch opens around a placeholder (`other {{role}}`), so when porting copy from another engine, read each `{{` rather than replacing them blindly.

### Locale edits need a dev restart

**After editing the root `locales/*.json`, restart the Vite dev server before checking the page.** The web package imports the catalogs through the `@locales` alias (`packages/web/src/i18n/locale-bootstrap.ts`) from outside its Vite root, and a running dev server has kept showing the old sentence after such edits while unit tests, which read the files from disk, pass. Check: the page disagrees with the locale file? See whether dev was started before the edit.

## Line breaks follow the page language

**`<html lang>` is the active locale (`activate` in `src/i18n/locale-bootstrap.ts`), so an element never sets `lang` itself to get the right line breaks.** A short line of copy that must not split a Japanese word (a failure line, a toast title, an empty state) adds `[word-break:auto-phrase]`, which Chrome applies to Japanese only; a centred line adds `text-balance`, a left-aligned one `text-pretty` (the two are values of one property).

## The language switcher

### Language names stay native

**The language switcher labels each language with its own native name, which never changes with the interface language.** A user who cannot read the current language must still find their own. The names are written once in `packages/web/src/features/preferences/supported-langs.ts` (`nativeName`) and are deliberate product data, not catalog entries.

## Naming things in a translated language

1. **One term, one name per language.** The glossary keys (`glossary.*`, `role.*` and the five Space type names `spaces.kind.{canvas,document,timeline,threeD,webAnimation}`; their `*Sub` descriptions are ordinary sentences) give each product noun its name; every sentence uses that word, and `GLOSSARY_SYNONYMS` in `repo-lint/src/product-noun-denylist.ts` lists the second names the guard rejects. A word that names something else (storage space, a time axis) is ordinary language and is not a glossary term. A concept outside the glossary (transfer, credits, reference, pick, send) takes the approved word `repo-lint/src/termbase.json` gives it in that language, and a key whose English names the concept must use that word, an `accepted` form of it (an inflection, never a synonym) or one of its fixed compounds (the Chinese name of the text-to-image mode keeps its one-character word for picture); the termbase also lists the words each concept may not take. A new key whose English matches a word family that lists its keys goes into one sense's `keys` or `except` (`except` is for a key whose English is another sense; `exceptIn` lists, per language, a key of this sense that language renders without the word, which lifts only the missing-word requirement and still rejects forbidden words), or the check reports it unclassified; another concept's longer word does not count as this concept's word unless the key names that concept too. A new concept, or a new sense of an English word, gets its own entry: a shared UI word whose Microsoft Terminology Collection sense matches takes Microsoft's term, a concept of the product's own keeps the catalog's word, anything else takes the same-sense word most keys use, and every word must read naturally and stand alone. A prompt's `(💡 …)` note is screen text: it gives each node and input name and each generation panel slot label as the screen shows it.
2. **A sentence that quotes a mode, a slot or a tool uses its on-screen name.** `mode-names-follow-locale.test.ts` checks every catalog sentence that quotes a mode in English quotes the panel's name in each language.
3. **A slot that now holds a translated word sits in a Chinese or Japanese sentence without spaces** (`{tier}`, `{period}`, `{role}`, `{mode}`, `{plan}`, `{toolName}`; `tier-placeholders-sit-in-cjk.test.ts`).
4. **Each CJK catalog writes its own punctuation, and the guard reads it in every value, template prompts and style paragraphs included (only a prompt's `(💡 …)` note keeps its half-width parentheses, which the proposal parser reads).** Chinese writes the comma, question and exclamation marks, colon, semicolon and parentheses full-width beside its text, the ellipsis as U+2026 and the dash as a tight doubled U+2014; Japanese writes full-width parentheses, U+2026, the tight doubled dash and ranges with U+301C; Korean keeps Latin punctuation but writes U+2026, a single spaced U+2014 and ranges with `~`; Chinese writes ranges with U+2013. Japanese screen text puts a half-width space between half-width letters or digits (a numeric placeholder included) and kana or kanji (digit, space, counter; a numeric placeholder, space, the word for seconds), except beside U+3002, U+3001 and corner brackets and in the fused words the check lists (song sections written with a Latin letter, the four-panel comic); prompt text (template prompts, style paragraphs, Agent role templates) sets them tight.
5. **What stays as written:** the brand `breatic`, model and vendor names, file formats, units, keys, words with a digit, and abbreviations and loanwords the language writes in Latin letters (AI, MV, vlog) (`KEPT_ENGLISH_WORDS` and `KEPT_ENGLISH_PHRASES` list them for the guard), and the English a template prompt keeps for the model: camera moves and lyric sections in square brackets (`[Push in]`, `[Verse]`) and upper-case labels the picture draws. ICU placeholders and URL paths such as `/studio/{slug}` are never touched.
6. **The user manual and the READMEs name controls as the screen does.** `docs/USAGE-CN.md` quotes zh-CN control names and `README-{CN,TW,JA,KO}.md` name the Space types in their language; no check compares them with the catalogs. Check: did I change a `zh-CN.json` value? Search `docs/USAGE-CN.md` for the old one.

## Generation panel text

### Three kinds of panel text

The generation panel shows three kinds of text, each with its own source:

| Kind | Examples | Source |
|---|---|---|
| The panel's own text and mode names | Reset · On · Error · placeholder hints · Single / Dialogue · Text to Image | `locales/*.json` (mode names under `canvas.generatePanel.mode.<code>`) |
| Control names (what is being set) | Quality · Horizontal angle · Camera position | locale keys such as `canvas.generatePanel.param.<param>` |
| Value names (what was picked), model and voice descriptions, switch hints, model variants | XHigh · Front · Low angle · Pan left · Image-to-Video | written in English in the model YAML (`value_labels`, `camera_commands[].name`, `description`, `variant`), translated in `locales/model-catalog/<code>.json` |

The name of a group of values (camera movement: pan / tilt / dolly) answers "what is being set" and is a control name; each item in the group (Pan left) is a value. **Language names are the one exception**: a parameter declares them with `value_locales` (`packages/domain/src/model-catalog/param-declaration.ts`) so that `Intl` reads them out in the user's language; never write those by hand.
