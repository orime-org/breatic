// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The template registry: what each generate panel lists and what a template
 * writes (inner#977), and the creative goal and triggers each carries
 * (inner#1807).
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  GENERATION_TEMPLATES,
  TEMPLATE_GOALS,
  templateGoalsFor,
  templatesFor,
  type GenerationTemplate,
  type TemplateGenerateNode,
  type TemplateTextNode,
} from '@shared/canvas/generation-templates.js';
import { templateMarkTargets, templateSkeleton } from '@shared/canvas/template-expansion.js';
import { templateStyleSet } from '@shared/canvas/template-styles.js';
import { storyboardSpec } from '@shared/storyboard.js';
import type { ParamDescriptor } from '@shared/types/model-catalog.js';
import { PANEL_EDITOR_PARAM } from '@shared/types/generate-panel.js';
import { TEMPLATE_GUIDE_KEY } from '@shared/types/canvas-proposal.js';
import { setLocale, setLocaleMessages } from '@shared/i18n/index.js';
import { MAX_NODE_NAME_LEN } from '@shared/types/canvas-node.js';
import { markedSegments } from '@shared/types/canvas-proposal.js';
import { parse } from 'yaml';
import { INTERFACE_LOCALE_CODES, type InterfaceLocale } from '@shared/i18n/interface-locales.js';

const LOCALES = INTERFACE_LOCALE_CODES;

/**
 * A registered template by id.
 * @param id - The id.
 * @returns The template, or undefined.
 */
const byId = (id: string): GenerationTemplate | undefined => GENERATION_TEMPLATES.find((template) => template.id === id);

/** Each locale file as read, so a check sees what one language holds without the English fallback. */
const MESSAGES = new Map<string, Record<string, unknown>>();

beforeAll(() => {
  for (const locale of LOCALES) {
    const file = resolve(import.meta.dirname, `../../../../../locales/${locale}.json`);
    const messages = JSON.parse(readFileSync(file, 'utf-8')) as Record<string, unknown>;
    MESSAGES.set(locale, messages);
    setLocaleMessages(locale, messages);
  }
});

/**
 * A string as one locale file holds it, without falling back to English.
 * @param locale - The locale.
 * @param key - The dot-notation key.
 * @returns The string, or undefined when that file lacks it.
 */
function raw(locale: string, key: string): string | undefined {
  let at: unknown = MESSAGES.get(locale);
  for (const part of key.split('.')) {
    if (at === null || typeof at !== 'object') return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return typeof at === 'string' ? at : undefined;
}

/** The generate nodes an input feeds: the anchor when it names none. */
const feedsOf = (template: GenerationTemplate, input: GenerationTemplate['inputs'][number]): readonly string[] =>
  input.feeds ?? [template.anchor];

/** A template's generate nodes. */
const generateNodes = (template: GenerationTemplate): TemplateGenerateNode[] =>
  template.nodes.filter((node): node is TemplateGenerateNode => node.role === 'generate');

/** A template's anchor node. */
const anchorOf = (template: GenerationTemplate): TemplateGenerateNode | undefined =>
  generateNodes(template).find((node) => node.key === template.anchor);

const textKey = (template: GenerationTemplate, rest: string): string => `canvas.template.${template.id}.${rest}`;

/** A template's text nodes (inner#1824, CAP-3). */
const textNodesOf = (template: GenerationTemplate): TemplateTextNode[] =>
  template.nodes.filter((node): node is TemplateTextNode => node.role === 'written');

/**
 * Every key under a template's locale entry that holds words the user edits:
 * each generate node's prompt, shots or lines, and each text node's text.
 * @param template - The template.
 * @returns The absolute keys.
 */
const editedKeysOf = (template: GenerationTemplate): string[] => [
  ...generateNodes(template).flatMap((node) => wordKeysOf(template, node).map((rest) => textKey(template, rest))),
  ...textNodesOf(template).map((node) => textKey(template, `node.${node.key}.text`)),
];

/**
 * Where a generate node's words live under the template's locale entry: one
 * key per shot (`shot.<n>`, from 1) for a node with shots, one per line
 * (`line.<n>`, from 1) for a node with dialogue lines, else its prompt;
 * the anchor's sit at the template's top, the others under `node.<key>`.
 * @param template - The template.
 * @param node - The generate node.
 * @returns The keys under `canvas.template.<id>`, in order.
 */
const wordKeysOf = (template: GenerationTemplate, node: TemplateGenerateNode): string[] => {
  const head = node.key === template.anchor ? '' : `node.${node.key}.`;
  if (node.lines !== undefined) return node.lines.map((_, at) => `${head}line.${String(at + 1)}`);
  return node.shots === undefined ? [`${head}prompt`] : node.shots.map((_, at) => `${head}shot.${String(at + 1)}`);
};

/**
 * A generate node's words in one language as the locale file holds them,
 * every shot's in order for a node with shots, else its prompt.
 * @param locale - The locale.
 * @param template - The template.
 * @param node - The generate node.
 * @returns Its segments.
 */
const wordsOf = (locale: string, template: GenerationTemplate, node: TemplateGenerateNode): ReturnType<typeof markedSegments> =>
  wordKeysOf(template, node).flatMap((rest) => markedSegments(raw(locale, textKey(template, rest)) ?? ''));

/**
 * The kinds of marks a prompt carries, in order.
 * @param text - The prompt.
 * @returns One entry per mark.
 */
const marksOf = (text: string): string[] => markedSegments(text).flatMap((s) => (s.slot ? [s.slot.kind] : []));

/**
 * The names a generate node's reference marks may use in one language: each
 * input feeding its pool (an input with `into` goes into a slot instead) and
 * each template node wired into its pool.
 * @param locale - The locale.
 * @param template - The template.
 * @param key - The generate node.
 * @returns The names.
 */
const poolNamesOf = (locale: string, template: GenerationTemplate, key: string): Array<string | undefined> => [
  ...template.inputs
    .filter((input) => feedsOf(template, input).includes(key) && input.into === undefined)
    .map((input) => raw(locale, textKey(template, `input.${input.key}.name`))),
  ...template.edges
    .filter((edge) => edge.to === key && (edge.into ?? 'pool') === 'pool')
    .map((edge) => raw(locale, textKey(template, edge.from === template.anchor ? 'name' : `node.${edge.from}.name`))),
];

/**
 * A circle among a template's edges, walked depth first.
 * @param template - The template.
 * @returns The keys around the first circle found, back to where it starts, or undefined.
 */
function circleIn(template: GenerationTemplate): string[] | undefined {
  const done = new Set<string>();
  /**
   * Walk on from one key along the path that led to it.
   * @param path - The keys from the start to here.
   * @returns The circle, or undefined.
   */
  const walk = (path: string[]): string[] | undefined => {
    const at = path[path.length - 1] as string;
    for (const edge of template.edges.filter((one) => one.from === at)) {
      const back = path.indexOf(edge.to);
      if (back >= 0) return [...path.slice(back), edge.to];
      if (done.has(edge.to)) continue;
      const found = walk([...path, edge.to]);
      if (found) return found;
    }
    done.add(at);
    return undefined;
  };
  for (const edge of template.edges) {
    const found = done.has(edge.from) ? undefined : walk([edge.from]);
    if (found) return found;
  }
  return undefined;
}

afterEach(() => {
  setLocale('en');
});

/** The two templates that came over from the old preset shape: one anchor fed by one reference. */
const MIGRATED = ['costume-sheet', 'storyboard-grid-25'];

/** The food templates (inner#1808), in registry order. */
const FOOD = ['food-money-shot', 'recipe-process-montage', 'dish-hero-still'];

/** The food templates a video panel lists. */
const FOOD_VIDEOS = FOOD.filter((id) => id !== 'dish-hero-still');

/** The social hook templates (inner#1816), in registry order. */
const SOCIAL_HOOKS = [
  'pet-selfie-vlog',
  'phone-vlog-realism',
  'retro-found-footage',
  'time-freeze-rewind',
  'bullet-time-mishap',
  'beat-sync-outfit-change',
  'pov-continuous-shot',
  'carried-object-transition',
  'fisheye-clone-pov',
  'flash-photo-dump-grid',
  'game-ui-livestream',
  'travel-city-walk',
  'twist-comedy-skit',
  'vertical-15s-quick-tip',
];

/** The social hook templates a video panel lists. */
const SOCIAL_HOOK_VIDEOS = SOCIAL_HOOKS.filter((id) => id !== 'fisheye-clone-pov' && id !== 'flash-photo-dump-grid');

/** The poster and graphics templates (inner#1809), in registry order. */
const POSTERS = ['name-as-world-typography', 'destination-festival-poster', 'photo-paper-diorama'];

/** The comic and storyboard templates (inner#1815), after storyboard-grid-25, in registry order. */
const COMICS = ['storyboard-sheet-9', 'comic-page', 'comic-4koma', 'storyboard-to-video', 'comic-page-to-motion', 'comic-panels-to-shots'];

/** The comic and storyboard templates an image panel lists. */
const COMICS_IMAGES = ['storyboard-grid-25', 'storyboard-sheet-9', 'comic-page', 'comic-4koma'];

/** The comic and storyboard templates a video panel lists. */
const COMICS_VIDEOS = ['storyboard-to-video', 'comic-page-to-motion', 'comic-panels-to-shots'];

/** The fight and action templates (inner#1818), in registry order. */
/** The short drama templates (inner#1824), in registry order. */
const DRAMA = ['scene-plate', 'drama-single-scene', 'short-drama-reversal', 'emotional-dialogue-timeline', 'horror-suspense', 'short-drama-episode'];

/** The short drama templates anchored on a video node. */
const DRAMA_VIDEOS = DRAMA.filter((id) => id !== 'scene-plate');

/** The text nodes the templates give (inner#1824, CAP-3), by template. */
const TEXT_NODES: Record<string, string[]> = { 'song-with-lyrics': ['lyrics'], 'short-drama-episode': ['script'], 'comic-drama-episode': ['script'] };

const FIGHT = ['fight-duel-one-take', 'fight-exchange-short', 'fight-duel-locked', 'hero-orbit-reveal', 'bullet-time-moment', 'impact-frame-hit'];

/** The templates that remix videos the user already has (inner#1819), in registry order. */
const VIDEO_REMIX = ['reference-video-remix', 'seamless-bridge'];

/** The space, renovation and real estate templates (inner#1823), in registry order. */
const SPACES = ['space-tour-single-take', 'room-staging-still', 'renovation-before-after', 'day-to-night-exterior', 'before-after-reveal', 'listing-walkthrough-15s', 'property-full-tour'];

/** The space templates a video panel lists. */
const SPACES_VIDEOS = SPACES.filter((id) => id !== 'room-staging-still');

/** The promo film and brand story templates (inner#1822), in registry order. */
const PROMO = ['app-launch-promo', 'brand-origin-film', 'launch-story-3-beat', 'promo-film-assembled'];

/** The fashion lookbook templates (inner#1821), in registry order. */
const FASHION = ['fashion-lookbook', 'try-on-still', 'lookbook-multi-look'];

/** The fashion templates a video panel lists. */
const FASHION_VIDEOS = FASHION.filter((id) => id !== 'try-on-still');

/** The cinematic short and trailer templates (inner#1820), in registry order. */
const CINEMATIC = ['cinematic-15s-arc', 'landscape-3-shot', 'epic-fantasy-scifi', 'trailer-beat-3-shot', 'transformation-6-shot', 'long-form-acts'];

/** The film style templates (inner#1817), in registry order. */
const FILM_STYLES = ['film-style-still'];

/** The animated short templates (inner#1814), in registry order. */
const ANIMATION = ['cartoon-gag', '3d-cartoon-short', 'stop-motion-short', 'anime-scene', 'anime-action-climax', 'anime-opening-15s'];

/** The music video templates (inner#1826), in registry order. */
const MV = ['mv-style-sheet', 'mv-performer-sheet', 'beat-synced-music-clip', 'music-first-mv', 'song-with-lyrics', 'mv-chorus-performance', 'mv-full'];

/** The music video templates an image panel lists. */
const MV_IMAGES = ['mv-style-sheet', 'mv-performer-sheet', 'mv-full'];

/** The music video templates a video panel lists. */
const MV_VIDEOS = ['beat-synced-music-clip', 'music-first-mv', 'mv-chorus-performance'];

/** The comic drama templates (inner#2090), in registry order. */
const COMIC_DRAMA = ['comic-drama-cast-sheet', 'comic-drama-episode', 'narrated-motion-comic', 'comic-drama-voice-line'];

/** The comic drama templates a video panel lists. */
const COMIC_DRAMA_VIDEOS = COMIC_DRAMA.filter((id) => id !== 'comic-drama-cast-sheet');

/** The e-commerce ad templates (inner#1811), in registry order. */
const ECOMMERCE = [
  'product-ad-15s',
  'ugc-creator-review',
  'livestream-pitch',
  'hype-then-twist-ad',
  'product-commercial-shotlist',
  'unboxing-ad',
  'variant-carousel-ad',
];

/** The product showcase templates (inner#1812), in registry order. */
const PRODUCT_SHOWCASE = [
  'product-hero-still',
  'product-hero-motion',
  'product-turntable-360',
  'product-particle-reveal',
  'product-hero-direct-i2v',
  'product-state-change',
];

/** The product showcase video templates, in registry order. */
const PRODUCT_SHOWCASE_VIDEOS = PRODUCT_SHOWCASE.filter((id) => id !== 'product-hero-still');

/** The talking and dialogue templates (inner#1813), in registry order. */
const TALKING = ['talking-presenter', 'talking-head-pitch', 'two-speaker-talk', 'talking-own-voice'];

/** The motion and speed templates (inner#1810), in registry order. */
const SPEED = ['vehicle-speed-cutlist', 'sports-live-coverage', 'extreme-sports-run'];

/** The sound, music and voice templates (inner#1825), in registry order. */
const SOUND = [
  'ambience-sfx-bed',
  'voice-line',
  'two-voice-dialogue',
  'underscore-bgm',
  'voice-from-descriptor',
  'song-cover',
  'voice-clone-line',
  'score-for-my-video',
  'music-mood-from-image',
  'clip-ambience-foley',
  'section-mapped-score',
];

/** The sound templates an audio panel lists: all but the one anchored on its video. */
const SOUND_AUDIO = SOUND.filter((id) => id !== 'clip-ambience-foley');

/** The templates the plan's G13, G15, G17, G18 and G19 give no case for offering unasked. */
const NEVER_OFFERED_UNASKED = ['retro-found-footage', 'pov-continuous-shot', 'fisheye-clone-pov', 'flash-photo-dump-grid', 'game-ui-livestream', 'photo-paper-diorama', 'sports-live-coverage', 'extreme-sports-run', 'song-cover', 'stop-motion-short', 'epic-fantasy-scifi', 'horror-suspense'];

/**
 * The template nodes a generate node's words carry a note for, counted the
 * way the agent's check counts them (domain `notesAsked`): each generate node
 * wired into its pool, empty until it is generated, and each node wired into
 * one of its slots, which the user picks there.
 * @param template - The template.
 * @param key - The node.
 * @returns Their keys.
 */
const notedArrivals = (template: GenerationTemplate, key: string): string[] =>
  template.edges
    .filter((edge) => edge.to === key && !textNodesOf(template).some((node) => node.key === edge.from))
    .filter((edge) => (edge.into ?? 'pool') !== 'pool' || generateNodes(template).some((node) => node.key === edge.from))
    .map((edge) => edge.from);

/** The video and image models of the catalog, by name, as `config/models` declares them. */
const CATALOG = new Map(
  ['video', 'image'].flatMap((kind) => {
    const file = resolve(import.meta.dirname, `../../../../../config/models/${kind}/models.yaml`);
    const { models } = parse(readFileSync(file, 'utf-8')) as { models: Array<{ name: string; params: Record<string, ParamDescriptor> }> };
    return models.map((model): [string, Record<string, ParamDescriptor>] => [model.name, model.params]);
  }),
);

/** One catalog model as a template check reads it: the modes it runs in and its params. */
interface CatalogModel {
  mode: string | string[];
  params: Record<string, ParamDescriptor>;
  takes_prompt?: boolean;
}

/** Every model of the catalog, by name, as `config/models` declares them. */
const MODELS = new Map(
  ['video', 'image', 'audio', 'tts'].flatMap((kind) => {
    const file = resolve(import.meta.dirname, `../../../../../config/models/${kind}/models.yaml`);
    const { models } = parse(readFileSync(file, 'utf-8')) as { models: Array<CatalogModel & { name: string }> };
    return models.map((model): [string, CatalogModel] => [model.name, model]);
  }),
);

/**
 * Checks that a template has every string it needs in every language, the
 * names within the node name cap and a node with shots with no prompt.
 * @param template - The template.
 */
function expectEveryString(template: GenerationTemplate): void {
  const names = [
    'name',
    ...template.nodes.filter((node) => node.key !== template.anchor).map((node) => `node.${node.key}.name`),
    ...template.inputs.map((input) => `input.${input.key}.name`),
  ];
  const keys = [
    ...names,
    'description',
    ...generateNodes(template).flatMap((node) => wordKeysOf(template, node)),
    ...textNodesOf(template).map((node) => `node.${node.key}.text`),
    ...template.inputs.map((input) => `input.${input.key}.note`),
    ...template.steps.map((step) => `step.${step}`),
  ];
  // A model that reads no prompt draws no prompt box (inner#2090): its prompt holds only the notes on what to pick, or nothing.
  const unread = new Set(
    generateNodes(template)
      .filter((node) => MODELS.get(node.model)?.takes_prompt === false)
      .map((node) => (node.key === template.anchor ? 'prompt' : `node.${node.key}.prompt`)),
  );
  for (const locale of LOCALES) {
    for (const key of keys) {
      const text = raw(locale, textKey(template, key));
      if (unread.has(key)) {
        expect(typeof text === 'string' && /^(\(💡[^)]*\))*$/u.test(text), `${template.id} ${locale} ${key}`).toBe(true);
        continue;
      }
      expect(typeof text === 'string' && text.length > 0, `${template.id} ${locale} ${key}`).toBe(true);
    }
    for (const key of names) {
      const length = [...(raw(locale, textKey(template, key)) ?? '')].length;
      expect.soft(length, `${template.id} ${locale} ${key}`).toBeLessThanOrEqual(MAX_NODE_NAME_LEN);
    }
    // A node with shots or lines has its words in them alone.
    for (const node of generateNodes(template).filter((one) => one.shots !== undefined || one.lines !== undefined)) {
      const prompt = node.key === template.anchor ? 'prompt' : `node.${node.key}.prompt`;
      expect(raw(locale, textKey(template, prompt)), `${template.id} ${locale} ${prompt}`).toBeUndefined();
    }
  }
}

describe('generation templates', () => {
  it('lists each node type its templates in registry order, the sound ones under audio and the foley clip under video', () => {
    expect(templatesFor('image').map((t) => t.id)).toEqual([
      'costume-sheet',
      'character-bible',
      'expression-sheet',
      'character-design-from-text',
      ...COMICS_IMAGES,
      'scene-plate',
      ...MV_IMAGES,
      'product-hero-still',
      'dish-hero-still',
      'room-staging-still',
      'try-on-still',
      'fisheye-clone-pov',
      'flash-photo-dump-grid',
      ...POSTERS,
      'film-style-still',
      'comic-drama-cast-sheet',
    ]);
    expect(templatesFor('video').map((t) => t.id)).toEqual([
      'single-view-refs-scene',
      'identity-locked-sequence',
      'character-showcase-orbit',
      ...COMICS_VIDEOS,
      ...DRAMA_VIDEOS,
      ...FIGHT,
      ...ANIMATION,
      ...MV_VIDEOS,
      ...ECOMMERCE,
      ...PRODUCT_SHOWCASE_VIDEOS,
      ...PROMO,
      ...FOOD_VIDEOS,
      ...SPACES_VIDEOS,
      ...FASHION_VIDEOS,
      ...SOCIAL_HOOK_VIDEOS,
      ...TALKING,
      'era-walkthrough-montage',
      ...CINEMATIC,
      ...SPEED,
      'clip-ambience-foley',
      ...VIDEO_REMIX,
      ...COMIC_DRAMA_VIDEOS,
    ]);
    // inner#1825 changes this contract: audio had no template until the sound goal.
    expect(templatesFor('audio').map((t) => t.id)).toEqual(['song-with-lyrics', ...SOUND_AUDIO]);
  });

  it('fixes the mode, model and the params the real runs settled on', () => {
    const NANO = 'nano-banana-pro-edit-ultra';
    const MINIMAX = 'minimax-h3-reference-to-video';
    const T2V = 'seedance-2.5-text-to-video';
    const I2V = 'seedance-2.5-image-to-video';
    const GPT_T2I = 'gpt-image-2.6-sunburst-text-to-image';
    /** A 15-second widescreen H3 reference video, the music video's clip that plays the music it is given. */
    const H3_15: Pick<TemplateGenerateNode, 'type' | 'mode' | 'model' | 'params'> = { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '16:9', duration: 15 } };
    /**
     * A one-node text-to-video template's anchor, 9:16 with sound unless told otherwise.
     * @param duration - Its seconds.
     * @param aspect - Its ratio.
     * @returns The anchor's settings.
     */
    const COMIC_VOICE = 'A young man in his early twenties, low and cold, clipped and unhurried, speaking close to the microphone';
    const t2v = (duration: number, aspect = '9:16'): Record<string, Pick<TemplateGenerateNode, 'type' | 'mode' | 'model' | 'params' | 'shots'>> => ({
      result: { type: 'video', mode: 't2v', model: T2V, params: { aspect_ratio: aspect, duration, generate_audio: true } },
    });
    /**
     * A one-node Seedance 2.5 reference-to-video template's anchor, fed the pictures the user gives (inner#2192).
     * @param duration - Its seconds.
     * @param aspect - Its ratio.
     * @returns The anchor's settings.
     */
    const ref = (duration: number, aspect = '9:16'): Record<string, Pick<TemplateGenerateNode, 'type' | 'mode' | 'model' | 'params' | 'shots'>> => ({
      result: { type: 'video', mode: 'ref', model: T2V, params: { aspect_ratio: aspect, duration, generate_audio: true } },
    });
    const expected: Record<string, Record<string, Pick<TemplateGenerateNode, 'type' | 'mode' | 'model' | 'params' | 'shots'>>> = {
      'storyboard-grid-25': { result: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '1:1', resolution: '4k' } } },
      'costume-sheet': { result: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9', resolution: '4k' } } },
      'character-bible': { result: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '4:3', resolution: '4k' } } },
      'expression-sheet': { result: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9', resolution: '4k' } } },
      'character-design-from-text': {
        design: { type: 'image', mode: 't2i', model: 'gpt-image-2.6-sunburst-text-to-image', params: { aspect_ratio: '3:4' } },
        result: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '4:3', resolution: '4k' } },
      },
      'single-view-refs-scene': {
        front: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '2:3' } },
        side: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '2:3' } },
        back: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '2:3' } },
        result: {
          type: 'video',
          mode: 'ref',
          model: 'seedance-2.5-text-to-video',
          params: { aspect_ratio: '16:9', duration: 10, generate_audio: true },
        },
      },
      'identity-locked-sequence': { result: { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '16:9', duration: 8 } } },
      'character-showcase-orbit': { result: { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '16:9', duration: 6 } } },
      'food-money-shot': ref(8),
      'recipe-process-montage': ref(15),
      'dish-hero-still': { result: { type: 'image', mode: 'i2i', model: 'gpt-image-2.6-sunburst-edit', params: { aspect_ratio: '4:5' } } },
      'app-launch-promo': ref(15),
      'brand-origin-film': {
        result: { type: 'video', mode: 'ref', model: T2V, params: { aspect_ratio: '16:9', duration: 20, generate_audio: true }, shots: [{ seconds: 4 }, { seconds: 4 }, { seconds: 4 }, { seconds: 4 }, { seconds: 4 }] },
      },
      'launch-story-3-beat': {
        result: { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '16:9', duration: 12 }, shots: [{ seconds: 4 }, { seconds: 4 }, { seconds: 4 }] },
        score: { type: 'audio', mode: 't2m', model: 'mureka-v9.5-generate-bgm', params: {} },
      },
      'promo-film-assembled': {
        result: { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '16:9', duration: 15 } },
        'part-2': { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '16:9', duration: 15 } },
        'part-3': { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '16:9', duration: 15 } },
        'part-4': { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '16:9', duration: 15 } },
        score: { type: 'audio', mode: 't2m', model: 'mureka-v9.5-generate-bgm', params: {} },
      },
      'space-tour-single-take': ref(15, '16:9'),
      'room-staging-still': { result: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: 'auto' } } },
      'renovation-before-after': {
        result: { type: 'video', mode: 'first_last', model: I2V, params: { duration: 8, generate_audio: true } },
        before: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9' } },
        after: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9' } },
      },
      'day-to-night-exterior': {
        result: { type: 'video', mode: 'first_last', model: I2V, params: { duration: 6, generate_audio: true } },
        day: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9' } },
        night: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9' } },
      },
      'before-after-reveal': { result: { type: 'video', mode: 'first_last', model: I2V, params: { duration: 6, generate_audio: true } } },
      'listing-walkthrough-15s': {
        result: { type: 'video', mode: 'ref', model: T2V, params: { aspect_ratio: '16:9', duration: 15, generate_audio: true }, shots: [{ seconds: 3 }, { seconds: 3 }, { seconds: 3 }, { seconds: 3 }, { seconds: 3 }] },
      },
      'property-full-tour': {
        result: { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '16:9', duration: 10 } },
        'room-2': { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '16:9', duration: 10 } },
        'room-3': { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '16:9', duration: 10 } },
        'room-4': { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '16:9', duration: 10 } },
        score: { type: 'audio', mode: 't2m', model: 'mureka-v9.5-generate-bgm', params: {} },
      },
      'fashion-lookbook': ref(15),
      'try-on-still': { result: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '3:4' } } },
      'lookbook-multi-look': {
        result: { type: 'video', mode: 'ref', model: T2V, params: { aspect_ratio: '9:16', duration: 15, generate_audio: true } },
        'look-1': { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '9:16' } },
        'look-2': { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '9:16' } },
        'look-3': { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '9:16' } },
      },
      'pet-selfie-vlog': ref(10),
      'phone-vlog-realism': ref(15),
      'retro-found-footage': t2v(10, '4:3'),
      'time-freeze-rewind': ref(20),
      'bullet-time-mishap': t2v(8),
      'beat-sync-outfit-change': ref(12),
      'pov-continuous-shot': t2v(12),
      'carried-object-transition': {
        'scene-a': { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '9:16' } },
        'scene-b': { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '9:16' } },
        result: { type: 'video', mode: 'first_last', model: I2V, params: { duration: 5, generate_audio: true } },
      },
      'fisheye-clone-pov': { result: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '4:5' } } },
      'flash-photo-dump-grid': { result: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '3:4' } } },
      'game-ui-livestream': ref(12, '9:16'),
      'travel-city-walk': ref(24),
      'twist-comedy-skit': ref(15),
      'name-as-world-typography': { result: { type: 'image', mode: 't2i', model: 'gpt-image-2.6-sunburst-text-to-image', params: { aspect_ratio: '3:4' } } },
      'destination-festival-poster': { result: { type: 'image', mode: 't2i', model: 'seedream-v5.5-text-to-image', params: { aspect_ratio: '3:4' } } },
      'photo-paper-diorama': { result: { type: 'image', mode: 'i2i', model: 'gpt-image-2.6-sunburst-edit', params: { aspect_ratio: '3:4' } } },
      'product-ad-15s': {
        still: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '9:16' } },
        ...ref(15),
      },
      'ugc-creator-review': ref(15),
      'livestream-pitch': ref(12),
      'hype-then-twist-ad': ref(12),
      'product-commercial-shotlist': ref(12, '16:9'),
      'unboxing-ad': ref(25),
      'variant-carousel-ad': ref(20),
      'cartoon-gag': ref(5),
      '3d-cartoon-short': {
        result: { type: 'video', mode: 'ref', model: T2V, params: { aspect_ratio: '16:9', duration: 10, generate_audio: true } },
        design: { type: 'image', mode: 't2i', model: 'gpt-image-2.6-sunburst-text-to-image', params: { aspect_ratio: '1:1' } },
      },
      'stop-motion-short': ref(8, '1:1'),
      'anime-scene': {
        result: { type: 'video', mode: 'i2v', model: I2V, params: { duration: 6, generate_audio: true } },
        scene: { type: 'image', mode: 't2i', model: 'gpt-image-2.6-sunburst-text-to-image', params: { aspect_ratio: '16:9' } },
      },
      'storyboard-sheet-9': { result: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9', resolution: '4k' } } },
      'comic-page': { result: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '2:3', resolution: '4k' } } },
      'comic-4koma': { result: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '9:16', resolution: '4k' } } },
      'storyboard-to-video': {
        result: { type: 'video', mode: 'ref', model: T2V, params: { aspect_ratio: '16:9', duration: 15, generate_audio: true } },
        sheet: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9' } },
      },
      'comic-page-to-motion': ref(10, '16:9'),
      'comic-panels-to-shots': {
        result: {
          type: 'video',
          mode: 'ref',
          model: T2V,
          params: { aspect_ratio: '16:9', duration: 12, generate_audio: true },
          shots: [{ seconds: 3 }, { seconds: 3 }, { seconds: 3 }, { seconds: 3 }],
        },
      },
      'film-style-still': { result: { type: 'image', mode: 't2i', model: 'gpt-image-2.6-sunburst-text-to-image', params: { aspect_ratio: '16:9' } } },
      'era-walkthrough-montage': {
        result: { type: 'video', mode: 'ref', model: T2V, params: { aspect_ratio: '16:9', duration: 12, generate_audio: true } },
        silent: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9' } },
        widescreen: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9' } },
        nineties: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9' } },
        today: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9' } },
      },
      'anime-action-climax': ref(10, '16:9'),
      'anime-opening-15s': {
        result: {
          type: 'video',
          mode: 'ref',
          model: T2V,
          params: { aspect_ratio: '16:9', duration: 15, generate_audio: true },
          shots: [{ seconds: 3 }, { seconds: 3 }, { seconds: 3 }, { seconds: 3 }, { seconds: 3 }],
        },
      },
      'talking-presenter': {
        result: { type: 'video', mode: 'talking_head', model: 'seedance-2.5-talking-avatar', params: {} },
        portrait: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '9:16' } },
        voice: { type: 'audio', mode: 'tts', model: 'minimax-speech-2.8-hd', params: { emotion: 'neutral' } },
      },
      'talking-head-pitch': ref(10),
      'two-speaker-talk': {
        result: { type: 'video', mode: 'talking_head', model: 'infinitetalk-multi', params: { order: 'left_right' } },
        scene: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9' } },
        'left-voice': { type: 'audio', mode: 'tts', model: 'minimax-speech-2.8-hd', params: { emotion: 'neutral' } },
        'right-voice': { type: 'audio', mode: 'tts', model: 'minimax-speech-2.8-hd', params: { emotion: 'neutral' } },
      },
      'talking-own-voice': { result: { type: 'video', mode: 'talking_head', model: 'omnihuman-1.5', params: {} } },
      'product-hero-still': { result: { type: 'image', mode: 'i2i', model: 'gpt-image-2.6-sunburst-edit', params: { aspect_ratio: '1:1', resolution: '4k' } } },
      'product-hero-motion': {
        result: { type: 'video', mode: 'i2v', model: I2V, params: { duration: 5, generate_audio: false } },
        still: { type: 'image', mode: 'i2i', model: 'gpt-image-2.6-sunburst-edit', params: { aspect_ratio: '1:1' } },
      },
      'product-turntable-360': ref(10, '1:1'),
      'product-particle-reveal': {
        result: { type: 'video', mode: 'i2v', model: I2V, params: { duration: 6, generate_audio: true } },
        render: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9' } },
      },
      'product-hero-direct-i2v': { result: { type: 'video', mode: 'i2v', model: I2V, params: { duration: 5, generate_audio: false } } },
      'product-state-change': {
        result: { type: 'video', mode: 'first_last', model: I2V, params: { duration: 5, generate_audio: true } },
        before: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '1:1' } },
        after: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '1:1' } },
      },
      'fight-duel-one-take': ref(15, '16:9'),
      'fight-exchange-short': { result: { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '16:9', duration: 8 } } },
      'fight-duel-locked': {
        ...ref(15, '16:9'),
        'sheet-a': { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '4:3' } },
        'sheet-b': { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '4:3' } },
      },
      'hero-orbit-reveal': {
        result: { type: 'video', mode: 'i2v', model: I2V, params: { duration: 6, generate_audio: true } },
        keyframe: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9', resolution: '4k' } },
      },
      'bullet-time-moment': { result: { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '16:9', duration: 6 } } },
      'impact-frame-hit': ref(10, '16:9'),
      'reference-video-remix': { result: { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '9:16', duration: 10 } } },
      'seamless-bridge': ref(5, '16:9'),
      'comic-drama-cast-sheet': { result: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9' } } },
      'comic-drama-episode': {
        ...ref(15),
        'scene-2': { type: 'video', mode: 'ref', model: T2V, params: { aspect_ratio: '9:16', duration: 15, generate_audio: true } },
        'scene-3': { type: 'video', mode: 'ref', model: T2V, params: { aspect_ratio: '9:16', duration: 15, generate_audio: true } },
      },
      'narrated-motion-comic': {
        result: { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '9:16', duration: 15 } },
        panels: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '9:16' } },
        narration: { type: 'audio', mode: 'tts', model: 'minimax-speech-2.8-hd', params: { emotion: 'neutral' } },
      },
      'comic-drama-voice-line': {
        result: { type: 'video', mode: 'talking_head', model: 'omnihuman-1.5', params: {} },
        line: { type: 'audio', mode: 'voice_clone', model: 'minimax-voice-clone', params: {} },
        sample: { type: 'audio', mode: 'tts', model: 'qwen3-tts-voice-design', params: { voice_description: COMIC_VOICE } },
      },
      'cinematic-15s-arc': ref(15, '16:9'),
      'landscape-3-shot': {
        result: {
          type: 'video',
          mode: 't2v',
          model: 'gemini-omni-1.1-flash-text-to-video',
          params: { aspect_ratio: '16:9', duration: 9 },
          shots: [{ seconds: 3 }, { seconds: 3 }, { seconds: 3 }],
        },
      },
      'epic-fantasy-scifi': ref(15, '16:9'),
      'trailer-beat-3-shot': {
        result: {
          type: 'video',
          mode: 'ref',
          model: T2V,
          params: { aspect_ratio: '21:9', duration: 12, generate_audio: true },
          shots: [{ seconds: 4 }, { seconds: 4 }, { seconds: 4 }],
        },
      },
      'transformation-6-shot': {
        result: {
          type: 'video',
          mode: 'ref',
          model: T2V,
          params: { aspect_ratio: '16:9', duration: 15, generate_audio: true },
          shots: [{ seconds: 3 }, { seconds: 2 }, { seconds: 2 }, { seconds: 3 }, { seconds: 3 }, { seconds: 2 }],
        },
      },
      'long-form-acts': {
        ...t2v(30, '16:9'),
        'act-2': { type: 'video', mode: 't2v', model: T2V, params: { aspect_ratio: '16:9', duration: 30, generate_audio: true } },
        'act-3': { type: 'video', mode: 't2v', model: T2V, params: { aspect_ratio: '16:9', duration: 30, generate_audio: true } },
      },
      'vehicle-speed-cutlist': ref(12, '16:9'),
      'sports-live-coverage': ref(12, '16:9'),
      'extreme-sports-run': ref(10),
      'vertical-15s-quick-tip': {
        result: {
          type: 'video',
          mode: 'ref',
          model: T2V,
          params: { aspect_ratio: '9:16', duration: 15, generate_audio: true },
          shots: [{ seconds: 3 }, { seconds: 3 }, { seconds: 3 }, { seconds: 3 }, { seconds: 3 }],
        },
      },
      'scene-plate': { result: { type: 'image', mode: 't2i', model: 'gpt-image-2.6-sunburst-text-to-image', params: { aspect_ratio: '16:9' } } },
      'drama-single-scene': {
        ...ref(15, '16:9'),
        scene: { type: 'image', mode: 't2i', model: 'gpt-image-2.6-sunburst-text-to-image', params: { aspect_ratio: '16:9' } },
      },
      'short-drama-reversal': ref(15),
      'emotional-dialogue-timeline': {
        result: { type: 'video', mode: 'ref', model: MINIMAX, params: { aspect_ratio: '9:16', duration: 10 } },
        line: { type: 'audio', mode: 'tts', model: 'minimax-speech-2.8-hd', params: {} },
      },
      'horror-suspense': ref(15, '16:9'),
      'mv-style-sheet': { result: { type: 'image', mode: 't2i', model: GPT_T2I, params: { aspect_ratio: '16:9' } } },
      'mv-performer-sheet': {
        result: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9' } },
        style: { type: 'image', mode: 't2i', model: GPT_T2I, params: { aspect_ratio: '16:9' } },
      },
      'beat-synced-music-clip': { result: H3_15 },
      'music-first-mv': { result: H3_15, music: { type: 'audio', mode: 't2m', model: 'mureka-v9.5-generate-bgm', params: {} } },
      'song-with-lyrics': { result: { type: 'audio', mode: 't2m', model: 'mureka-v9.5-generate-song', params: {} } },
      'mv-chorus-performance': {
        result: { type: 'video', mode: 'talking_head', model: 'seedance-2.5-talking-avatar', params: {} },
        look: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9' } },
      },
      'mv-full': {
        result: { type: 'image', mode: 'i2i', model: NANO, params: { aspect_ratio: '16:9' } },
        style: { type: 'image', mode: 't2i', model: GPT_T2I, params: { aspect_ratio: '16:9' } },
        'section-1': H3_15,
        'section-2': H3_15,
        'section-3': H3_15,
        'section-4': H3_15,
      },
      'short-drama-episode': {
        ...ref(15),
        'scene-2': { type: 'video', mode: 'ref', model: T2V, params: { aspect_ratio: '9:16', duration: 15, generate_audio: true } },
        'scene-3': { type: 'video', mode: 'ref', model: T2V, params: { aspect_ratio: '9:16', duration: 15, generate_audio: true } },
      },
    };
    // The sound templates' settings are checked key by key under their own describe below.
    expect(GENERATION_TEMPLATES.map((template) => template.id).sort()).toEqual([...Object.keys(expected), ...SOUND].sort());
    for (const template of GENERATION_TEMPLATES) {
      expect(template.anchor, template.id).toBe('result');
      if (SOUND.includes(template.id)) continue;
      const nodes = Object.fromEntries(
        generateNodes(template).map(({ key, type, mode, model, params, shots }) => [key, { type, mode, model, params, ...(shots === undefined ? {} : { shots }) }]),
      );
      expect(nodes, template.id).toEqual(expected[template.id]);
    }
  });

  it('feeds the single-view input into the three views and the scene, each view wired into the scene pool', () => {
    const scene = byId('single-view-refs-scene');
    if (!scene) throw new Error('template missing');
    expect(scene.inputs).toEqual([{ key: 'reference', type: 'image', feeds: ['front', 'side', 'back', 'result'] }]);
    expect(scene.edges).toEqual([
      { from: 'front', to: 'result', into: 'pool' },
      { from: 'side', to: 'result', into: 'pool' },
      { from: 'back', to: 'result', into: 'pool' },
    ]);
    const design = byId('character-design-from-text');
    if (!design) throw new Error('template missing');
    expect(design.inputs).toEqual([]);
    expect(design.edges).toEqual([{ from: 'design', to: 'result', into: 'pool' }]);
  });

  it('names the into of every template edge, as the anchor models take a picture more than one way', () => {
    for (const template of GENERATION_TEMPLATES) {
      for (const edge of template.edges) expect(edge.into, `${template.id} ${edge.from}`).toBeDefined();
    }
  });

  it('gives every generate node words in every interface language that @ everything wired into its pool at least once, with a note for each upstream generation in its pool and each node going into its slots', () => {
    for (const template of GENERATION_TEMPLATES) {
      for (const locale of LOCALES) {
        for (const node of generateNodes(template)) {
          const words = wordsOf(locale, template, node);
          const slots = words.flatMap((s) => (s.slot ? [s.slot.kind] : []));
          const labels = new Set(words.flatMap((s) => (s.slot?.kind === 'asset' ? [s.slot.label] : [])));
          const where = `${template.id} ${locale} ${node.key}`;
          for (const name of poolNamesOf(locale, template, node.key)) expect(name !== undefined && labels.has(name), `${where} @s ${String(name)}`).toBe(true);
          expect(slots.filter((kind) => kind === 'note'), where).toHaveLength(notedArrivals(template, node.key).length);
          if (MIGRATED.includes(template.id) && node.key === template.anchor) expect(slots, where).toEqual(['asset', 'tweak']);
        }
      }
    }
  });

  it('writes the prompt in the user’s language', () => {
    const grid = byId('storyboard-grid-25');
    if (!grid) throw new Error('grid template missing');
    const anchor = anchorOf(grid);
    if (!anchor) throw new Error('grid anchor missing');
    const text = (locale: string): string =>
      wordsOf(locale, grid, anchor)
        .map((s) => s.text ?? '')
        .join('');
    expect(text('zh-CN')).toContain('5 行 5 列');
    expect(text('en')).toContain('5 rows and 5 columns');
  });

  it('migrates both templates to one anchor fed by one reference input, with no resource, edge or step', () => {
    for (const template of GENERATION_TEMPLATES.filter((one) => MIGRATED.includes(one.id))) {
      const skeleton = templateSkeleton(template);
      expect(skeleton.nodes, template.id).toEqual(new Map([[template.anchor, { role: 'generate', type: 'image' }]]));
      expect(skeleton.edges, template.id).toEqual([]);
      expect(skeleton.inputs, template.id).toEqual([{ key: 'reference', type: 'image', feeds: [template.anchor] }]);
      expect(skeleton.steps, template.id).toEqual([]);
    }
  });

  it('names the two migrated templates\' reference input after the label its mark carried', () => {
    expect(raw('en', 'canvas.template.storyboard-grid-25.input.reference.name')).toBe('Character or scene');
    expect(raw('en', 'canvas.template.costume-sheet.input.reference.name')).toBe('Character');
  });

  it('names in a generate node\'s reference marks only what is wired into its pool, by its name, in every language', () => {
    for (const template of GENERATION_TEMPLATES) {
      for (const locale of LOCALES) {
        for (const node of generateNodes(template)) {
          const labels = new Set(wordsOf(locale, template, node).flatMap((s) => (s.slot?.kind === 'asset' ? [s.slot.label] : [])));
          const names = new Set(poolNamesOf(locale, template, node.key));
          expect([...labels].sort(), `${template.id} ${locale} ${node.key}`).toEqual([...names].sort());
        }
      }
    }
  });
});

describe('creative goals and triggers', () => {
  it('lists the goals the registry uses, in panel order', () => {
    expect([...TEMPLATE_GOALS]).toEqual(['character', 'comics-storyboards', 'drama', 'fight', 'animation', 'music-video', 'ecommerce', 'product-showcase', 'promo', 'food', 'spaces', 'fashion', 'social-hooks', 'talking', 'posters', 'film-styles', 'cinematic', 'speed', 'sound', 'video-remix', 'comic-drama']);
  });

  it('gives every template a known goal and words the user asks for it with, and words for when to offer it unless it has none', () => {
    const goals: Record<string, string> = {
      ...Object.fromEntries(DRAMA.map((id) => [id, 'drama'])),
      ...Object.fromEntries(FIGHT.map((id) => [id, 'fight'])),
      ...Object.fromEntries(ANIMATION.map((id) => [id, 'animation'])),
      ...Object.fromEntries(MV.map((id) => [id, 'music-video'])),
      ...Object.fromEntries(ECOMMERCE.map((id) => [id, 'ecommerce'])),
      ...Object.fromEntries(PRODUCT_SHOWCASE.map((id) => [id, 'product-showcase'])),
      ...Object.fromEntries(TALKING.map((id) => [id, 'talking'])),
      ...Object.fromEntries(PROMO.map((id) => [id, 'promo'])),
      ...Object.fromEntries(FOOD.map((id) => [id, 'food'])),
      ...Object.fromEntries(SPACES.map((id) => [id, 'spaces'])),
      ...Object.fromEntries(FASHION.map((id) => [id, 'fashion'])),
      ...Object.fromEntries(SOCIAL_HOOKS.map((id) => [id, 'social-hooks'])),
      ...Object.fromEntries(POSTERS.map((id) => [id, 'posters'])),
      ...Object.fromEntries(FILM_STYLES.map((id) => [id, 'film-styles'])),
      ...Object.fromEntries(['era-walkthrough-montage', ...CINEMATIC].map((id) => [id, 'cinematic'])),
      ...Object.fromEntries(SPEED.map((id) => [id, 'speed'])),
      ...Object.fromEntries(SOUND.map((id) => [id, 'sound'])),
      ...Object.fromEntries(VIDEO_REMIX.map((id) => [id, 'video-remix'])),
      ...Object.fromEntries(COMIC_DRAMA.map((id) => [id, 'comic-drama'])),
      ...Object.fromEntries(['storyboard-grid-25', ...COMICS].map((id) => [id, 'comics-storyboards'])),
      'costume-sheet': 'character',
      'character-bible': 'character',
      'expression-sheet': 'character',
      'character-design-from-text': 'character',
      'single-view-refs-scene': 'character',
      'identity-locked-sequence': 'character',
      'character-showcase-orbit': 'character',
    };
    for (const template of GENERATION_TEMPLATES) {
      expect(template.goal, template.id).toBe(goals[template.id]);
      expect(template.triggers.asks.length, `${template.id} asks`).toBeGreaterThan(0);
      // The plan's G5, G13, G15, G18 and G19 write "none" for when to offer these unasked.
      expect(template.triggers.offerWhen.length === 0, `${template.id} offerWhen`).toBe(NEVER_OFFERED_UNASKED.includes(template.id));
      for (const words of [...template.triggers.asks, ...template.triggers.offerWhen]) {
        expect(words.trim().length, template.id).toBeGreaterThan(0);
      }
    }
  });

  it('uses every goal it lists, so no goal row opens on nothing', () => {
    for (const goal of TEMPLATE_GOALS) {
      expect(GENERATION_TEMPLATES.some((template) => template.goal === goal), goal).toBe(true);
    }
  });

  it('names every goal in every language', () => {
    for (const goal of TEMPLATE_GOALS) {
      for (const locale of LOCALES) {
        const name = raw(locale, `canvas.template.goal.${goal}`);
        expect(typeof name === 'string' && name.length > 0, `${goal} ${locale}`).toBe(true);
      }
    }
  });

  it('names the social hooks goal without a medium, as it holds image templates as well as video ones', () => {
    const NAMES: Record<InterfaceLocale, string> = { en: 'Social hooks', 'zh-CN': '社媒钩子', 'zh-TW': '社群鉤子', ja: 'SNS フック', ko: 'SNS 훅', ru: 'Хуки для соцсетей', uk: 'Гачки для соцмереж', th: 'ฮุกโซเชียล', es: 'Ganchos para redes sociales', 'pt-BR': 'Ganchos para redes sociais', de: 'Social-Media-Hooks', fr: 'Accroches pour les réseaux', ar: 'خطافات التواصل الاجتماعي', tr: 'Sosyal medya kancaları' };
    for (const locale of LOCALES) expect(raw(locale, 'canvas.template.goal.social-hooks'), locale).toBe(NAMES[locale]);
  });

  it('groups a node type\'s templates under their goals in goal order, leaving out goals with none', () => {
    expect(templateGoalsFor('image').map(({ goal, templates }) => [goal, templates.map((one) => one.id)])).toEqual([
      ['character', ['costume-sheet', 'character-bible', 'expression-sheet', 'character-design-from-text']],
      ['comics-storyboards', COMICS_IMAGES],
      ['drama', ['scene-plate']],
      ['music-video', MV_IMAGES],
      ['product-showcase', ['product-hero-still']],
      ['food', ['dish-hero-still']],
      ['spaces', ['room-staging-still']],
      ['fashion', ['try-on-still']],
      ['social-hooks', ['fisheye-clone-pov', 'flash-photo-dump-grid']],
      ['posters', POSTERS],
      ['film-styles', ['film-style-still']],
      ['comic-drama', ['comic-drama-cast-sheet']],
    ]);
    expect(templateGoalsFor('video').map(({ goal, templates }) => [goal, templates.map((one) => one.id)])).toEqual([
      ['character', ['single-view-refs-scene', 'identity-locked-sequence', 'character-showcase-orbit']],
      ['comics-storyboards', COMICS_VIDEOS],
      ['drama', DRAMA_VIDEOS],
      ['fight', FIGHT],
      ['animation', ANIMATION],
      ['music-video', MV_VIDEOS],
      ['ecommerce', ECOMMERCE],
      ['product-showcase', PRODUCT_SHOWCASE_VIDEOS],
      ['promo', PROMO],
      ['food', FOOD_VIDEOS],
      ['spaces', SPACES_VIDEOS],
      ['fashion', FASHION_VIDEOS],
      ['social-hooks', SOCIAL_HOOK_VIDEOS],
      ['talking', TALKING],
      ['cinematic', ['era-walkthrough-montage', ...CINEMATIC]],
      ['speed', SPEED],
      ['sound', ['clip-ambience-foley']],
      ['video-remix', VIDEO_REMIX],
      ['comic-drama', COMIC_DRAMA_VIDEOS],
    ]);
    expect(templateGoalsFor('audio').map(({ goal, templates }) => [goal, templates.map((one) => one.id)])).toEqual([
      ['music-video', ['song-with-lyrics']],
      ['sound', SOUND_AUDIO],
    ]);
  });
});

describe('generation template registry checks', () => {
  it('carries the same marks in the same order in every language, for every template prompt', () => {
    for (const template of GENERATION_TEMPLATES) {
      for (const key of editedKeysOf(template)) {
        const reference = marksOf(raw('en', key) ?? '');
        for (const locale of LOCALES) expect(marksOf(raw(locale, key) ?? ''), `${key} ${locale}`).toEqual(reference);
      }
    }
  });

  it('writes no space between a fill-in mark and the Chinese or Japanese words around it, as the user’s words take its place', () => {
    // A [📎] reference keeps its spaces: they belong to the chip's caret rules.
    const cjk = '[\\u3040-\\u30ff\\u3400-\\u9fff\\u3000-\\u303f\\uff00-\\uffef]';
    const spaced = new RegExp(`${cjk} \\{✏️|\\} ${cjk}`, 'u');
    for (const template of GENERATION_TEMPLATES) {
      for (const key of editedKeysOf(template)) {
        for (const locale of ['zh-CN', 'zh-TW', 'ja']) expect(raw(locale, key) ?? '', `${key} ${locale}`).not.toMatch(spaced);
      }
    }
  });

  it('names no frame in a template\'s agent note but the one its aspect ratio gives', () => {
    for (const template of GENERATION_TEMPLATES) {
      const anchor = template.nodes.find((node) => node.key === template.anchor);
      if (anchor?.role !== 'generate') continue;
      // With no ratio of its own, a video takes the frame of the node wired into its first frame.
      const first = anchor.type === 'video' ? template.edges.find((edge) => edge.to === anchor.key && edge.into === 'image') : undefined;
      const feeder = template.nodes.find((node) => node.key === first?.from);
      const ratio = anchor.params.aspect_ratio ?? (feeder?.role === 'generate' ? feeder.params.aspect_ratio : undefined);
      const sides = typeof ratio === 'string' ? /^(\d+):(\d+)$/.exec(ratio) : null;
      if (sides === null) continue;
      const [width, height] = [Number(sides[1]), Number(sides[2])];
      const note = template.agentNote;
      const at = `${template.id} ${String(ratio)}: ${note}`;
      for (const literal of note.match(/\b\d+:\d+\b/g) ?? []) expect.soft(literal, at).toBe(ratio);
      if (width <= height) expect.soft(note, at).not.toMatch(/landscape|horizontal|widescreen/i);
      if (height <= width) expect.soft(note, at).not.toMatch(/vertical|portrait/i);
    }
  });

  it('keeps template ids, node keys and input keys unique, and no node takes the guide key', () => {
    const ids = GENERATION_TEMPLATES.map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    for (const template of GENERATION_TEMPLATES) {
      const nodeKeys = template.nodes.map((node) => node.key);
      const inputKeys = template.inputs.map((input) => input.key);
      expect(new Set(nodeKeys).size, template.id).toBe(nodeKeys.length);
      expect(new Set(inputKeys).size, template.id).toBe(inputKeys.length);
      expect(nodeKeys, template.id).not.toContain(TEMPLATE_GUIDE_KEY);
    }
  });

  it('anchors every template on a generate node, every other node upstream of it, downstream of it or wired to nothing', () => {
    // inner#1825 replaces the rule that every node reaches the anchor: a node
    // may also follow the anchor, or stand beside it with no template edge.
    const placed = { upstream: 0, downstream: 0, standalone: 0 };
    for (const template of GENERATION_TEMPLATES) {
      expect(anchorOf(template)?.key, template.id).toBe(template.anchor);
      const upstream = new Set([template.anchor]);
      const downstream = new Set([template.anchor]);
      for (let pass = 0; pass < template.nodes.length; pass += 1) {
        for (const edge of template.edges) {
          if (upstream.has(edge.to)) upstream.add(edge.from);
          if (downstream.has(edge.from)) downstream.add(edge.to);
        }
      }
      for (const node of template.nodes) {
        if (node.key === template.anchor) continue;
        const wired = template.edges.some((edge) => edge.from === node.key || edge.to === node.key);
        const where = upstream.has(node.key) ? 'upstream' : downstream.has(node.key) ? 'downstream' : wired ? undefined : 'standalone';
        expect(where, `${template.id} ${node.key}`).toBeDefined();
        if (where) placed[where] += 1;
      }
    }
    expect(placed.downstream, 'a template has a node downstream of its anchor, so the rule runs on one').toBeGreaterThan(0);
    expect(placed.standalone, 'a template has a node with no template edge, so the rule runs on one').toBeGreaterThan(0);
  });

  it('wires its nodes with no circle, as a canvas takes no edge that closes one', () => {
    for (const template of GENERATION_TEMPLATES) {
      expect(circleIn(template), template.id).toBeUndefined();
    }
  });

  it('finds the circle in edges that run in one', () => {
    const circle = { ...(byId('costume-sheet') as GenerationTemplate), edges: [{ from: 'u', to: 'v' }, { from: 'v', to: 'u' }] };
    expect(circleIn(circle)).toEqual(['u', 'v', 'u']);
  });

  it('wires template edges between keys it has and feeds inputs only into generate nodes', () => {
    for (const template of GENERATION_TEMPLATES) {
      const keys = template.nodes.map((node) => node.key);
      for (const edge of template.edges) {
        expect(keys, `${template.id} ${edge.from}`).toContain(edge.from);
        expect(keys, `${template.id} ${edge.to}`).toContain(edge.to);
      }
      const generate = generateNodes(template).map((node) => node.key);
      for (const input of template.inputs) {
        for (const fed of feedsOf(template, input)) expect(generate, `${template.id} ${input.key}`).toContain(fed);
      }
    }
  });

  it('binds every reference mark to exactly one target of its node by name, the targets named apart, in every language', () => {
    for (const template of GENERATION_TEMPLATES) {
      for (const locale of LOCALES) {
        setLocale(locale);
        for (const node of generateNodes(template)) {
          // The same reading the panel and the agent bind marks with.
          const targets = templateMarkTargets(template, node.key);
          const contributors =
            template.inputs.filter((input) => feedsOf(template, input).includes(node.key) && input.into === undefined).length +
            template.edges.filter((edge) => edge.to === node.key && (edge.into ?? 'pool') === 'pool').length;
          const where = `${template.id} ${locale} ${node.key}`;
          expect(targets.size, `${where}: targets named apart`).toBe(contributors);
          const labels = wordsOf(locale, template, node).flatMap((s) => (s.slot?.kind === 'asset' ? [s.slot.label] : []));
          for (const label of labels) expect(targets.has(label), `${where} ${label}`).toBe(true);
        }
      }
    }
  });

  it('keeps every resource under templates/<its template id>/', () => {
    for (const template of GENERATION_TEMPLATES) {
      for (const node of template.nodes) {
        if (node.role !== 'source') continue;
        expect(node.resource, `${template.id} ${node.key}`).toMatch(
          new RegExp(`^templates/${template.id}/[A-Za-z0-9][A-Za-z0-9._-]*\\.(png|jpe?g|webp|gif|mp4|webm|mov|mp3|wav|m4a)$`),
        );
      }
    }
  });

  it('has every string in every language, the names within the node name cap', () => {
    for (const template of GENERATION_TEMPLATES) expectEveryString(template);
  });
});

describe('e-commerce ad templates (inner#1811)', () => {
  it('feeds the product and an optional person into the still and the video, and wires the still into the video pool', () => {
    const ad = byId('product-ad-15s');
    expect(ad?.inputs).toEqual([
      { key: 'product', type: 'image', feeds: ['still', 'result'] },
      { key: 'person', type: 'image', feeds: ['still', 'result'], optional: true },
    ]);
    expect(ad?.edges).toEqual([{ from: 'still', to: 'result', into: 'pool' }]);
  });

  it('feeds each of the other six its user inputs, all required', () => {
    const expected: Record<string, string[]> = {
      'ugc-creator-review': ['creator', 'product'],
      'livestream-pitch': ['host', 'product'],
      'hype-then-twist-ad': ['product'],
      'product-commercial-shotlist': ['product'],
      'unboxing-ad': ['product'],
      'variant-carousel-ad': ['variant-1', 'variant-2', 'variant-3'],
    };
    for (const [id, keys] of Object.entries(expected)) {
      expect(byId(id)?.inputs, id).toEqual(keys.map((key) => ({ key, type: 'image' })));
      expect(byId(id)?.edges, id).toEqual([]);
    }
  });

  it('tells the agent the still comes first and goes into the video pool', () => {
    expect(byId('product-ad-15s')?.agentNote).toMatch(/still .*first.*video'?s? pool/);
  });

  it('tells the agent which model kept the product in shape for the still, and which did not (inner#1811 §9)', () => {
    const note = byId('product-ad-15s')?.agentNote ?? '';
    const still = byId('product-ad-15s')?.nodes.find((node) => node.key === 'still');
    expect(still?.role === 'generate' ? still.model : undefined).toBe('nano-banana-pro-edit-ultra');
    expect(note).toMatch(/still runs on nano-banana-pro-edit-ultra, which kept the product's proportions/);
    expect(note).toContain('GPT Image 2.5 Sunburst, since retired, changed them');
  });
});

describe('optional template inputs (inner#1811, CAP-9)', () => {
  /** Every optional input, as `<template id>.<input key>`. */
  const optionalInputs = (): string[] =>
    GENERATION_TEMPLATES.flatMap((template) => template.inputs.filter((input) => input.optional === true).map((input) => `${template.id}.${input.key}`));

  it('marks the setting of the nine-panel storyboard, the person of the product ad and of the pet selfie vlog and the partner of the comic drama cast sheet optional, and no other input', () => {
    expect(optionalInputs()).toEqual(['storyboard-sheet-9.setting', 'product-ad-15s.person', 'pet-selfie-vlog.person', 'comic-drama-cast-sheet.partner']);
  });

  it('feeds the pet selfie vlog an optional person after its pet', () => {
    expect(byId('pet-selfie-vlog')?.inputs).toEqual([
      { key: 'pet', type: 'image' },
      { key: 'person', type: 'image', optional: true },
    ]);
  });

  it('@s an optional input only in a paragraph of its own, holding no other reference, in every node it feeds and every language', () => {
    for (const template of GENERATION_TEMPLATES) {
      for (const input of template.inputs.filter((one) => one.optional === true)) {
        for (const locale of LOCALES) {
          const name = raw(locale, textKey(template, `input.${input.key}.name`));
          for (const key of feedsOf(template, input)) {
            const node = generateNodes(template).find((one) => one.key === key);
            if (!node) throw new Error(`${template.id} feeds ${key}`);
            const paragraphs = wordKeysOf(template, node).flatMap((rest) => (raw(locale, textKey(template, rest)) ?? '').split('\n'));
            const holding = paragraphs.filter((paragraph) => markedSegments(paragraph).some((s) => s.slot?.kind === 'asset' && s.slot.label === name));
            const where = `${template.id} ${locale} ${key} ${input.key}`;
            expect(holding.length, where).toBeGreaterThan(0);
            for (const paragraph of holding) {
              const labels = markedSegments(paragraph).flatMap((s) => (s.slot?.kind === 'asset' ? [s.slot.label] : []));
              expect(new Set(labels), where).toEqual(new Set([name]));
            }
          }
        }
      }
    }
  });

  it('says in English that an optional input can be left empty', () => {
    for (const template of GENERATION_TEMPLATES) {
      for (const input of template.inputs.filter((one) => one.optional === true)) {
        expect(raw('en', textKey(template, `input.${input.key}.note`)), `${template.id} ${input.key}`).toMatch(/^Optional: .*leave it empty/);
      }
    }
  });

  it('never feeds an optional input into a node of dialogue lines, whose lines are never left out', () => {
    for (const template of GENERATION_TEMPLATES) {
      for (const input of template.inputs.filter((one) => one.optional === true)) {
        for (const key of feedsOf(template, input)) {
          expect(generateNodes(template).find((one) => one.key === key)?.lines, `${template.id} ${input.key} ${key}`).toBeUndefined();
        }
      }
    }
  });

  it('never puts an optional input into a slot, as only a pool reference is left out with its paragraph', () => {
    for (const template of GENERATION_TEMPLATES) {
      for (const input of template.inputs.filter((one) => one.optional === true)) expect(input.into, `${template.id} ${input.key}`).toBeUndefined();
    }
  });
});

describe('motion and speed templates (inner#1810)', () => {
  it('tells the agent the user’s vehicle photo goes straight into the video, which takes only the vehicle from it', () => {
    expect(byId('vehicle-speed-cutlist')?.agentNote).toContain(
      "the user's photo goes straight into the video's pool, which takes only the vehicle from it, so its background needs no edit first",
    );
  });
});

describe('social hook templates (inner#1816)', () => {
  it('feeds each its user inputs and wires the carried object through two scenes into the first and last frame', () => {
    const expected: Record<string, { inputs: Array<{ key: string; type: string; feeds: readonly string[] }>; edges: GenerationTemplate['edges'] }> = {
      // inner#1811 adds the optional person filming.
      'pet-selfie-vlog': { inputs: [{ key: 'pet', type: 'image', feeds: ['result'] }, { key: 'person', type: 'image', feeds: ['result'] }], edges: [] },
      'phone-vlog-realism': { inputs: [{ key: 'person', type: 'image', feeds: ['result'] }], edges: [] },
      'retro-found-footage': { inputs: [], edges: [] },
      'time-freeze-rewind': { inputs: [{ key: 'person', type: 'image', feeds: ['result'] }], edges: [] },
      'bullet-time-mishap': { inputs: [], edges: [] },
      'beat-sync-outfit-change': { inputs: [{ key: 'person', type: 'image', feeds: ['result'] }], edges: [] },
      'pov-continuous-shot': { inputs: [], edges: [] },
      'carried-object-transition': {
        inputs: [{ key: 'object', type: 'image', feeds: ['scene-a', 'scene-b'] }],
        edges: [
          { from: 'scene-a', to: 'result', into: 'image' },
          { from: 'scene-b', to: 'result', into: 'end_image' },
        ],
      },
      'fisheye-clone-pov': { inputs: [{ key: 'subject', type: 'image', feeds: ['result'] }], edges: [] },
      'flash-photo-dump-grid': { inputs: [{ key: 'person', type: 'image', feeds: ['result'] }], edges: [] },
      'game-ui-livestream': { inputs: [{ key: 'character', type: 'image', feeds: ['result'] }], edges: [] },
      'travel-city-walk': { inputs: [{ key: 'traveler', type: 'image', feeds: ['result'] }], edges: [] },
      'twist-comedy-skit': { inputs: [{ key: 'character', type: 'image', feeds: ['result'] }], edges: [] },
      'vertical-15s-quick-tip': { inputs: [{ key: 'subject', type: 'image', feeds: ['result'] }], edges: [] },
    };
    for (const id of SOCIAL_HOOKS) {
      const template = byId(id);
      expect(template, id).toBeDefined();
      if (!template) continue;
      expect(template.inputs.map((input) => ({ key: input.key, type: input.type, feeds: feedsOf(template, input) })), id).toEqual(expected[id]?.inputs);
      expect(template.edges, id).toEqual(expected[id]?.edges);
      expect(template.steps, id).toEqual([]);
    }
  });

  it('notes in the transition both scenes going into the first and last frame, and @s neither, in every language', () => {
    const template = byId('carried-object-transition');
    const anchor = template && anchorOf(template);
    if (!template || !anchor) throw new Error('carried-object-transition missing');
    for (const locale of LOCALES) {
      const kinds = wordsOf(locale, template, anchor).flatMap((s) => (s.slot ? [s.slot.kind] : []));
      expect(kinds.filter((kind) => kind === 'note'), locale).toHaveLength(2);
      expect(kinds.filter((kind) => kind === 'asset'), locale).toEqual([]);
    }
  });

  it('names the frame slot a note picks a node into the way the panel\'s button does, in every language', () => {
    // The video panel's button label for each slot, by the `into` it fills
    // (web `video-slots.ts`). `image` is the First frame button only in the
    // modes that draw it (web `video-mode-options.ts`); image animation and
    // talking head draw a character image slot there instead.
    const FIRST_FRAME_MODES = ['i2v', 'first_last'];
    const labelKeyOf = (node: TemplateGenerateNode, into: string | undefined): string | undefined => {
      if (node.type !== 'video') return undefined;
      if (into === 'end_image') return 'canvas.generatePanel.endFrame';
      if (into === 'image' && FIRST_FRAME_MODES.includes(node.mode)) return 'canvas.generatePanel.firstFrame';
      return undefined;
    };
    let checked = 0;
    for (const template of GENERATION_TEMPLATES) {
      for (const node of generateNodes(template)) {
        for (const edge of template.edges.filter((one) => one.to === node.key)) {
          const labelKey = labelKeyOf(node, edge.into);
          if (labelKey === undefined) continue;
          checked += 1;
          for (const locale of LOCALES) {
            const label = raw(locale, labelKey);
            const notes = wordsOf(locale, template, node).flatMap((s) => (s.slot?.kind === 'note' ? [s.slot.label] : []));
            const where = `${template.id} ${locale} ${node.key} <- ${edge.from} into ${String(edge.into)}`;
            expect(label, `${where}: ${labelKey}`).toBeDefined();
            expect(notes.some((note) => note.includes(label ?? '')), `${where}: a note says "${String(label)}" in ${JSON.stringify(notes)}`).toBe(true);
          }
        }
      }
    }
    expect(checked, 'a template wires a node into a frame slot, so the check runs on something').toBeGreaterThan(0);
  });

  it('gives every ✏️ tweak in the quick tip\'s shots an example, as the first shot\'s has, in every language', () => {
    const EXAMPLE: Record<InterfaceLocale, string> = { en: 'e.g.', 'zh-CN': '例如', 'zh-TW': '例如', ja: '例：', ko: '예:', ru: 'например', uk: 'наприклад', th: 'เช่น', es: 'p. ej.', 'pt-BR': 'ex.:', de: 'z.\u00a0B.', fr: 'par ex.', ar: 'مثلًا', tr: 'örn.' };
    const template = byId('vertical-15s-quick-tip');
    const anchor = template && anchorOf(template);
    if (!template || !anchor) throw new Error('vertical-15s-quick-tip missing');
    for (const locale of LOCALES) {
      for (const rest of wordKeysOf(template, anchor)) {
        const tweaks = markedSegments(raw(locale, textKey(template, rest)) ?? '').flatMap((s) => (s.slot?.kind === 'tweak' ? [s.slot.label] : []));
        for (const tweak of tweaks) expect.soft(tweak, `${locale} ${rest}`).toContain(EXAMPLE[locale]);
      }
    }
  });

  it('@s the quick tip\'s subject in every one of its five shots, in every language', () => {
    const template = byId('vertical-15s-quick-tip');
    const anchor = template && anchorOf(template);
    if (!template || !anchor) throw new Error('vertical-15s-quick-tip missing');
    expect(anchor.shots).toHaveLength(5);
    for (const locale of LOCALES) {
      const subject = raw(locale, textKey(template, 'input.subject.name'));
      for (const rest of wordKeysOf(template, anchor)) {
        const labels = markedSegments(raw(locale, textKey(template, rest)) ?? '').flatMap((s) => (s.slot?.kind === 'asset' ? [s.slot.label] : []));
        expect(labels, `${locale} ${rest}`).toContain(subject);
      }
    }
  });
});

describe('template shot lists (inner#1816, CAP-2)', () => {
  it('gives a generate node shots only where its model takes shots in its mode', () => {
    for (const template of GENERATION_TEMPLATES) {
      for (const node of generateNodes(template)) {
        if (node.shots === undefined) continue;
        const params = CATALOG.get(node.model);
        expect(params && storyboardSpec(params, node.mode), `${template.id} ${node.key}: ${node.model} takes shots in ${node.mode}`).toBeDefined();
      }
    }
  });

  it('has at least one template with a shot list, so the checks below run on something', () => {
    expect(GENERATION_TEMPLATES.flatMap((template) => generateNodes(template)).some((node) => node.shots !== undefined)).toBe(true);
  });

  it('adds the shots up to the node\'s duration, each a length its model takes, no more shots than its model takes', () => {
    for (const template of GENERATION_TEMPLATES) {
      for (const node of generateNodes(template)) {
        if (node.shots === undefined) continue;
        const where = `${template.id} ${node.key}`;
        const params = CATALOG.get(node.model);
        expect(params, `${where}: ${node.model} in the catalog`).toBeDefined();
        if (!params) continue;
        const spec = storyboardSpec(params, node.mode);
        expect(spec?.secondsField, `${where}: a shot length`).toBeDefined();
        if (!spec?.secondsField) continue;
        const lengths = params[spec.shotsParam]?.fields?.[spec.secondsField]?.values ?? [];
        expect(node.shots.reduce((sum, shot) => sum + shot.seconds, 0), where).toBe(node.params[spec.totalParam ?? 'duration']);
        for (const shot of node.shots) expect(lengths, `${where} ${String(shot.seconds)} s`).toContain(shot.seconds);
        expect(node.shots.length, where).toBeGreaterThan(0);
        expect(node.shots.length, where).toBeLessThanOrEqual(spec.maxShots);
      }
    }
  });
});

describe('character template layouts (inner#1846)', () => {
  const SHEET_LABELS = [
    'NAME', 'ROLE', 'AGE', 'PERSONALITY', 'THEME', 'COLOR PALETTE', 'MAIN VIEWS', 'FRONT', '3/4', 'SIDE', 'BACK',
    'SILHOUETTE', 'CLOSE-UP', 'EXPRESSIONS', 'MICRO-EXPRESSIONS', 'HEAD ANGLES', 'POSES', 'COSTUME DETAILS', 'HANDS',
  ];
  const EXPRESSION_LABELS = ['EXPRESSIONS', 'MICRO-EXPRESSIONS', 'HEAD ANGLES'];
  const SHEET_PROMPTS = ['canvas.template.character-bible.prompt', 'canvas.template.character-design-from-text.prompt'];
  const EXPRESSION_PROMPT = 'canvas.template.expression-sheet.prompt';

  /**
   * Whether a text gives these panel counts in this order, read as whole numbers so 48% is not an 8.
   * @param text - The prompt.
   * @param counts - The counts, in the order the rows give them.
   * @returns True when every count turns up after the one before it.
   */
  const givesInOrder = (text: string, counts: readonly number[]): boolean => {
    let next = 0;
    // A view label such as 3/4 is not a count.
    for (const n of (text.replace(/\d+\/\d+/g, '').match(/\d+/g) ?? []).map(Number)) if (n === counts[next]) next += 1;
    return next === counts.length;
  };

  it('names every section of the character sheet with its English label in every language', () => {
    for (const key of SHEET_PROMPTS) {
      for (const locale of LOCALES) {
        const text = raw(locale, key) ?? '';
        for (const label of SHEET_LABELS) expect(text, `${key} ${locale} ${label}`).toContain(label);
      }
    }
  });

  it('gives the character sheet exactly the panel counts of each row, in every language', () => {
    for (const key of SHEET_PROMPTS) {
      expect(raw('en', key), key).toMatch(/exactly 8 equal square swatches/);
      expect(raw('en', key), key).toMatch(/exactly 4 full-body figures/);
      expect(raw('en', key), key).toMatch(/Row 1, EXPRESSIONS, exactly 8 /);
      expect(raw('en', key), key).toMatch(/Row 2, exactly 9 panels/);
      expect(raw('en', key), key).toMatch(/Row 3, exactly 12 panels/);
      // Palette, main views, then the bottom rows: 8 expressions, 9 = 5 + 4, 12 = 3 + 4 + 5.
      for (const locale of LOCALES) expect(givesInOrder(raw(locale, key) ?? '', [8, 4, 8, 9, 5, 4, 12, 3, 4, 5]), `${key} ${locale}`).toBe(true);
    }
  });

  it('lays the expression sheet out as three labelled rows of 8, 5 and 4 equal panels, in every language', () => {
    const en = raw('en', EXPRESSION_PROMPT) ?? '';
    expect(en).toContain('Three full-width rows of exactly equal height');
    expect(en).toContain('the same margin on all four sides');
    expect(en).toMatch(/EXPRESSIONS, 8 panels/);
    expect(en).toMatch(/MICRO-EXPRESSIONS, 5 panels/);
    expect(en).toMatch(/HEAD ANGLES, the calm face in 4 panels/);
    for (const locale of LOCALES) {
      const text = raw(locale, EXPRESSION_PROMPT) ?? '';
      for (const label of EXPRESSION_LABELS) expect(text, `${locale} ${label}`).toContain(label);
      expect(givesInOrder(text, [8, 5, 4]), locale).toBe(true);
    }
  });

  it('locks the rendering on the sheet made from text, and leaves it to the picked style on the character bible', () => {
    expect(raw('en', 'canvas.template.character-bible.prompt')).not.toContain("reference's exact rendering");
    expect(raw('en', 'canvas.template.character-design-from-text.prompt')).toContain("Keep the reference's exact rendering");
  });

  it('tells the agent what to do when a face drifts and what to look for after an orbit', () => {
    expect(byId('identity-locked-sequence')?.agentNote).toContain('if the user says the face drifted, shorten it to 5 to 6 seconds, re-split the three timecodes to fit, and tighten the sentence that says it is the same person in all three shots');
    expect(byId('character-showcase-orbit')?.agentNote).toContain('when the user comes back with the result, check that it shows different sides of the character, not the character turning round');
  });

  it('keeps the inheritance list, the unseen-parts rule and the 180-degree orbit in every language', () => {
    // One phrase per clause in each language: the scene's inheritance list and its no-duplicates rule, the side view's unseen parts.
    const PHRASES: Record<InterfaceLocale, [string, string, string]> = {
      en: ['every garment, the shoes and every accessory', 'no duplicates of the person', 'Build the parts the reference does not show'],
      'zh-CN': ['每一件衣服、鞋和每一件饰品', '不出现分身', '参考图里看不到的部分'],
      'zh-TW': ['每一件衣服、鞋子和每一件飾品', '不出現分身', '參考圖裡看不到的部分'],
      ja: ['すべての衣服、靴とすべてのアクセサリー', '人物を複製しない', '参照に写っていない部分'],
      ko: ['모든 옷, 신발과 모든 액세서리', '인물을 복제하지 않고', '참고 이미지에 보이지 않는 부분'],
      ru: ['каждый предмет одежды, обувь и каждый аксессуар', 'человек не дублируется', 'Части, которых на референсе не видно'],
      uk: ['кожен предмет одягу, взуття й кожен аксесуар', 'без двійників людини', 'Те, чого референс не показує'],
      th: ['เสื้อผ้าทุกชิ้น รองเท้า และเครื่องประดับทุกชิ้น', 'ไม่มีคนเดียวกันซ้ำสองคน', 'ส่วนที่ภาพอ้างอิงไม่แสดง'],
      es: ['cada prenda, el calzado y cada accesorio', 'sin duplicados de la persona', 'Construye las partes que la referencia no muestra'],
      'pt-BR': ['cada peça de roupa, os sapatos e cada acessório', 'a pessoa não aparece duplicada', 'Construa as partes que a referência não mostra'],
      de: ['jedes Kleidungsstück, die Schuhe und jedes Accessoire', 'die Person kommt nie doppelt vor', 'Ergänze die Teile, die die Referenz nicht zeigt'],
      fr: ['chaque vêtement, les chaussures et chaque accessoire', 'aucun double de la personne', 'Construisez les parties que la référence ne montre pas'],
      ar: ['وكل قطعة ملابس والحذاء وكل إكسسوار', 'بلا نسخ مكررة من الشخص', 'الأجزاء التي لا يظهرها المرجع'],
      tr: ['her giysi, ayakkabılar ve her aksesuar', 'kişinin kopyası yok', 'Referansın göstermediği kısımları'],
    };
    for (const locale of LOCALES) {
      const [inherit, single, unseen] = PHRASES[locale];
      expect(raw(locale, 'canvas.template.single-view-refs-scene.prompt'), locale).toContain(inherit);
      expect(raw(locale, 'canvas.template.single-view-refs-scene.prompt'), locale).toContain(single);
      expect(raw(locale, 'canvas.template.single-view-refs-scene.node.side.prompt'), locale).toContain(unseen);
      expect(raw(locale, 'canvas.template.character-showcase-orbit.prompt'), locale).toContain('180');
    }
    // The ko orbit keeps its around-verb, so the camera circles the character rather than turning in place.
    expect(raw('ko', 'canvas.template.character-showcase-orbit.prompt')).toContain('캐릭터 주위를 180도 돌아');
  });

  it('keeps the silent scene free of speaking and the sheets to items worn, on the back or over a shoulder, in every language', () => {
    // The scene's same-face clause, and the sheets' main-views clause, in each language.
    const PHRASES: Record<InterfaceLocale, [string, string]> = {
      en: ['The same face when turning, looking down or with a hand near the face', 'wearing everything the reference shows on the body, including anything on the back or over a shoulder'],
      'zh-CN': ['转身、低头、手靠近脸时都是同一张脸', '参考图里有的，身上穿戴的、背着的、挎在肩上的都画上，参考图里没有的不添加'],
      'zh-TW': ['轉身、低頭、手靠近臉時都是同一張臉', '參考圖裡有的，身上穿戴的、背著的、掛在肩上的都畫上，參考圖裡沒有的不添加'],
      ja: ['振り向いても、うつむいても、手が顔に近づいても同じ顔にする', '参照にある身に着けている物、背負っている物、肩に掛けている物はすべて描き、参照にない物は描き足さず'],
      ko: ['돌아설 때, 고개를 숙일 때, 손이 얼굴 가까이 있을 때도 같은 얼굴', '몸에 걸치거나 메고 있는 것을 모두 갖추고'],
      ru: ['Лицо остается тем же, когда человек поворачивается, смотрит вниз или подносит руку к лицу', 'на теле все, что показано на референсе, включая то, что за спиной или на плече'],
      uk: ['Обличчя те саме під час повороту, погляду вниз або коли рука біля обличчя', 'на тілі все, що показано в референсі, зокрема те, що на спині чи через плече'],
      th: ['ใบหน้าเหมือนเดิมเมื่อหันหน้า ก้มมอง หรือมีมืออยู่ใกล้ใบหน้า', 'สวมทุกอย่างที่ภาพอ้างอิงแสดงบนร่างกาย รวมถึงสิ่งที่อยู่บนหลังหรือสะพายไหล่'],
      es: ['La misma cara al girarse, al mirar hacia abajo o con una mano cerca de la cara', 'con todo lo que la referencia muestra puesto en el cuerpo, incluido lo que lleve a la espalda o al hombro'],
      'pt-BR': ['O mesmo rosto ao virar-se, olhar para baixo ou com a mão perto do rosto', 'usando tudo o que a referência mostra no corpo, inclusive o que estiver nas costas ou no ombro'],
      de: ['Dasselbe Gesicht, auch wenn die Person sich dreht, nach unten schaut oder eine Hand nah am Gesicht hat', 'mit allem am Körper, was die Referenz zeigt, auch mit dem, was auf dem Rücken oder über der Schulter getragen wird'],
      fr: ['Le même visage quand la personne se tourne, baisse les yeux ou approche une main du visage', 'avec tout ce que la référence montre sur le corps, y compris ce qui est porté dans le dos ou à l’épaule'],
      ar: ['يبقى الوجه نفسه عند الالتفات أو النظر إلى الأسفل أو اقتراب اليد من الوجه', 'كل ما يظهره المرجع على الجسم، بما في ذلك أي شيء على الظهر أو على الكتف'],
      tr: ['Dönerken, aşağı bakarken veya bir eli yüzüne yakınken de yüz aynı kalır', 'referansın vücutta gösterdiği her şey üzerlerinde, sırttaki veya omuzdan asılan her şey dahil'],
    };
    for (const locale of LOCALES) {
      const [sameFace, carried] = PHRASES[locale];
      expect(raw(locale, 'canvas.template.single-view-refs-scene.prompt'), locale).toContain(sameFace);
      expect(raw(locale, 'canvas.template.character-bible.prompt'), locale).toContain(carried);
      expect(raw(locale, 'canvas.template.character-design-from-text.prompt'), locale).toContain(carried);
    }
  });

  it('joins the breathing note into one phrase, keeps labels to the section name and blending out of the faces, in every language', () => {
    // The breathing note, the sheets' label clause, and the scene's no-blending clause, in each language.
    const PHRASES: Record<InterfaceLocale, [string, string, string]> = {
      en: ['controlled breathing (lips slightly parted while slowly exhaling)', 'a clear English label in small sans-serif capitals at the top left of each section named in capital letters below, written exactly as that name; the top text block and the bands themselves get no label', 'no blending of features'],
      'zh-CN': ['呼吸控制（嘴唇微张着缓缓呼气）', '下文用大写写出名字的每个区块，左上角一个清晰的英文小标签（只写那个大写的区块名，无衬线大写），顶部文字块和三条通栏本身不加标签', '不把五官混在一起'],
      'zh-TW': ['呼吸控制（嘴唇微張著緩緩吐氣）', '下文用大寫寫出名字的每個區塊，左上角一個清晰的英文小標籤（只寫那個大寫的區塊名，無襯線大寫），頂部文字塊和三條通欄本身不加標籤', '不把五官混在一起'],
      ja: ['抑えた呼吸（唇を少し開いてゆっくり息を吐く）', '以下で大文字の名前を示した各セクションの左上に、その名前をそのまま書いた、小さなサンセリフ大文字のはっきりした英語ラベル。上部のテキストブロックと横帯そのものにはラベルを付けない', '顔立ちを混ぜない'],
      ko: ['절제된 호흡(입술을 살짝 벌리고 천천히 내쉼)', '이 글에서 대문자로 이름을 적은 각 섹션 왼쪽 위에, 그 이름 그대로 적은, 작은 산세리프 대문자로 된 선명한 영어 라벨. 상단 텍스트 블록과 가로 띠 자체에는 라벨을 붙이지 않는다', '이목구비를 섞지 않는다'],
      ru: ['сдержанное дыхание (губы чуть приоткрыты на медленном выдохе)', 'у каждого раздела, названного ниже заглавными буквами, в левом верхнем углу четкая подпись на английском мелкими заглавными буквами без засечек, написанная в точности как это название; у верхнего текстового блока и у самих полос подписей нет', 'черты не смешиваются'],
      uk: ['контрольоване дихання (губи трохи розтулені під час повільного видиху)', 'у лівому верхньому куті кожного розділу, назву якого нижче подано великими літерами, чіткий англійський підпис дрібними великими літерами без засічок, точно такий, як ця назва; верхній текстовий блок і самі смуги підписів не мають', 'без змішування рис'],
      th: ['คุมลมหายใจ (ริมฝีปากเผยอเล็กน้อยขณะค่อยๆ ผ่อนลมหายใจออก)', 'ที่มุมซ้ายบนของแต่ละส่วนที่ระบุชื่อเป็นตัวพิมพ์ใหญ่ด้านล่างนี้ ให้มีป้ายกำกับภาษาอังกฤษที่ชัดเจน เป็นตัวพิมพ์ใหญ่ไม่มีเชิงขนาดเล็ก เขียนตรงตามชื่อนั้นทุกตัวอักษร ส่วนบล็อกข้อความด้านบนและตัวแถบเองไม่ต้องมีป้ายกำกับ', 'เครื่องหน้าไม่ผสมกับคนอื่น'],
      es: ['respiración controlada (labios ligeramente separados mientras exhala despacio)', 'un rótulo claro en inglés, en mayúsculas pequeñas sin serifa, arriba a la izquierda de cada sección nombrada abajo en mayúsculas, escrito exactamente igual que ese nombre; el bloque de texto superior y las propias franjas no llevan rótulo', 'ni mezcla de rasgos'],
      'pt-BR': ['respiração controlada (lábios entreabertos, soltando o ar devagar)', 'uma legenda clara em inglês, em maiúsculas pequenas sem serifa, no canto superior esquerdo de cada seção que aparece abaixo com nome em maiúsculas, escrita exatamente como esse nome; o bloco de texto do alto e as próprias faixas não levam legenda', 'nem seus traços se misturam'],
      de: ['kontrollierter Atem (Lippen leicht geöffnet beim langsamen Ausatmen)', 'oben links an jedem Abschnitt, der unten in Großbuchstaben genannt ist, eine gut lesbare englische Beschriftung in kleinen serifenlosen Großbuchstaben, genau so geschrieben wie dieser Name; der Textblock oben und die Bänder selbst bekommen keine Beschriftung', 'Gesichtszüge vermischen sich nicht'],
      fr: ['respiration maîtrisée (lèvres légèrement entrouvertes, expiration lente)', 'un libellé anglais lisible en petites capitales sans empattement en haut à gauche de chaque section nommée en capitales ci-dessous, écrit exactement comme ce nom\u00a0; le bloc de texte du haut et les bandes elles-mêmes n’ont pas de libellé', 'aucun mélange de traits'],
      ar: ['تنفس مضبوط (الشفتان منفرجتان قليلًا مع زفير بطيء)', 'وتسمية إنجليزية واضحة بأحرف كبيرة صغيرة الحجم بلا زوائد في أعلى يسار كل قسم ورد اسمه أدناه بأحرف كبيرة، مكتوبة مطابقة لذلك الاسم تمامًا؛ أما كتلة النص العلوية والأشرطة نفسها فبلا تسمية', 'ولا اختلاط في الملامح'],
      tr: ['kontrollü nefes (yavaşça nefes verirken dudaklar hafif aralık)', 'aşağıda büyük harflerle adı verilen her bölümün sol üstünde küçük, serifsiz (sans-serif) büyük harflerle, tam o adla yazılmış net bir İngilizce etiket; en üstteki metin bloğuna ve bantların kendisine etiket konmaz', 'yüz hatları birbirine karışmaz'],
    };
    for (const locale of LOCALES) {
      const [breathing, label, unblended] = PHRASES[locale];
      for (const id of ['character-bible', 'expression-sheet', 'character-design-from-text']) {
        expect(raw(locale, `canvas.template.${id}.prompt`), `${locale} ${id}`).toContain(breathing);
      }
      for (const id of ['character-bible', 'character-design-from-text']) {
        expect(raw(locale, `canvas.template.${id}.prompt`), `${locale} ${id}`).toContain(label);
      }
      expect(raw(locale, 'canvas.template.single-view-refs-scene.prompt'), locale).toContain(unblended);
    }
  });

  it('writes the inheritance list, the shot and move fields and the orbit the sources ask for', () => {
    const scene = raw('en', 'canvas.template.single-view-refs-scene.prompt') ?? '';
    for (const part of ['identity', 'facial features', 'face shape', 'skin tone', 'apparent age', 'hairstyle and hair colour', 'height', 'build and body proportions', 'every garment', 'the shoes and every accessory', 'overall bearing', 'no duplicates of the person, no blending of features']) {
      expect(scene, part).toContain(part);
    }
    expect(scene).toContain('{✏️ name each garment, the shoes and each accessory}');
    for (const view of ['front', 'side', 'back']) {
      expect(raw('en', `canvas.template.single-view-refs-scene.node.${view}.prompt`), view).toContain('nothing redesigned, recoloured, added or removed');
    }
    // The side view's unseen-parts clause is checked in every language above.
    expect(raw('en', 'canvas.template.single-view-refs-scene.node.back.prompt')).toContain('Build the parts the reference does not show');
    const sequence = raw('en', 'canvas.template.identity-locked-sequence.prompt') ?? '';
    expect(sequence.match(/\{✏️ shot size and camera move/g)).toHaveLength(3);
    expect(sequence).toContain('no deformation, no drift, the face never changes');
    const orbit = raw('en', 'canvas.template.character-showcase-orbit.prompt') ?? '';
    expect(orbit).toContain("circles 180 degrees around the character's right side");
    expect(orbit).toContain('keeping the same distance, height and focal length');
    expect(orbit).toContain('The near things sweep past quickly and the far background moves slowly');
    const costume = raw('en', 'canvas.template.costume-sheet.prompt') ?? '';
    expect(costume).toContain('exactly 3 full-body figures of equal width');
    expect(costume).toContain('2 by 2 grid of exactly 4 equal close-up panels');
  });
});

describe('sound, music and voice templates (inner#1825)', () => {
  /** A generate node's settings as the design's table gives them; `params` lists only the ones it fixes. */
  type Settings = { type: string; mode: string; model: string; params?: Record<string, unknown> };
  const LYRIA = 'lyria-3-pro-music';
  /** Returns a full track of a few minutes whatever length is asked, which the user trims. */
  const MUREKA_BGM = 'mureka-v9.5-generate-bgm';
  /** Each template's anchor, as the design's section 9 gives it. */
  const ANCHORS: Record<string, Settings> = {
    'ambience-sfx-bed': { type: 'audio', mode: 'sfx', model: 'sfx-1.6-text-to-audio', params: { duration: 30 } },
    'voice-line': { type: 'audio', mode: 'tts', model: 'minimax-speech-2.8-hd' },
    'two-voice-dialogue': { type: 'audio', mode: 'tts', model: 'gemini-3.8-flash-text-to-speech' },
    'underscore-bgm': { type: 'audio', mode: 't2m', model: MUREKA_BGM },
    'voice-from-descriptor': { type: 'audio', mode: 'tts', model: 'qwen3-tts-voice-design' },
    'song-cover': { type: 'audio', mode: 'a2m', model: 'minimax-music-cover' },
    'voice-clone-line': { type: 'audio', mode: 'voice_clone', model: 'minimax-voice-clone' },
    'score-for-my-video': { type: 'audio', mode: 'a2m', model: 'sonilo-video-to-music' },
    'music-mood-from-image': { type: 'audio', mode: 't2m', model: LYRIA },
    'clip-ambience-foley': { type: 'video', mode: 't2v', model: 'seedance-2.5-text-to-video', params: { generate_audio: false } },
    'section-mapped-score': { type: 'audio', mode: 't2m', model: MUREKA_BGM },
  };
  /** Each template's inputs, as the design's section 9 gives them. */
  const INPUTS: Record<string, Array<{ key: string; type: string; into: string }>> = {
    'song-cover': [{ key: 'song', type: 'audio', into: 'audio' }],
    'voice-clone-line': [{ key: 'sample', type: 'audio', into: 'audio' }],
    'score-for-my-video': [{ key: 'video', type: 'video', into: 'video' }],
    'music-mood-from-image': [{ key: 'image', type: 'image', into: 'image' }],
  };
  /** The templates whose guide text node lists steps: trim to length, and trim then join the sections. */
  const WITH_STEPS = ['underscore-bgm', 'section-mapped-score'];

  /**
   * A sound template by id, failing the test when it is not registered.
   * @param id - The id.
   * @returns The template.
   */
  const sound = (id: string): GenerationTemplate => {
    const template = byId(id);
    if (!template) throw new Error(`template ${id} is not registered`);
    return template;
  };

  /**
   * A node's settings in the shape of the table.
   * @param node - The generate node.
   * @returns Its type, mode and model.
   */
  const settingsOf = (node: TemplateGenerateNode): Settings => ({ type: node.type, mode: node.mode, model: node.model });

  it('registers all eleven under the sound goal', () => {
    for (const id of SOUND) expect(byId(id)?.goal, id).toBe('sound');
  });

  it('anchors each on the node type, mode, model and params the design gives', () => {
    for (const id of SOUND) {
      const anchor = anchorOf(sound(id));
      const { params, ...settings } = ANCHORS[id] as Settings;
      expect(anchor && settingsOf(anchor), id).toEqual(settings);
      if (params) expect(anchor?.params, id).toMatchObject(params);
    }
  });

  it('names two distinct speakers on the dialogue and gives three lines, Ava, Leo, Ava, each words only, in every language', () => {
    const template = sound('two-voice-dialogue');
    const anchor = anchorOf(template);
    const speakers = anchor?.params.speakers as Array<{ speaker?: unknown }> | undefined;
    expect(speakers).toHaveLength(2);
    const names = (speakers ?? []).map((one) => one.speaker);
    for (const name of names) expect(typeof name === 'string' && name.trim().length > 0, String(name)).toBe(true);
    expect(new Set(names).size).toBe(2);
    expect(anchor?.lines).toEqual([{ speaker: 1 }, { speaker: 2 }, { speaker: 1 }]);
    for (const locale of LOCALES) {
      expect(raw(locale, textKey(template, 'prompt')), `${locale} prompt`).toBeUndefined();
      for (const at of [1, 2, 3]) {
        const line = raw(locale, textKey(template, `line.${String(at)}`)) ?? '';
        expect(line.trim().length, `${locale} line.${String(at)}`).toBeGreaterThan(0);
        for (const name of names) expect(line, `${locale} line.${String(at)} ${String(name)}`).not.toMatch(new RegExp(`^\\s*${String(name)}\\s*[:：]`));
      }
    }
  });

  it('asks no length for the music in the mood of a picture, in any language, and tells the agent the model keeps to none (design 9)', () => {
    const template = sound('music-mood-from-image');
    for (const locale of LOCALES) {
      const prompt = raw(locale, textKey(template, 'prompt')) ?? '';
      expect(prompt.match(/\{✏️/g)?.length, `${locale} blanks`).toBe(1);
      expect(prompt, `${locale} length example`).not.toMatch(/30/);
    }
    expect(template.agentNote).toMatch(/does not keep to a length/);
  });

  it('has the four sections joined as the trimmed clips, named as the cut names them, in every language (round 2)', () => {
    const template = sound('section-mapped-score');
    for (const locale of LOCALES) {
      // The cut's results are named in each language's own word (inner#2384 design 5).
      const cut = raw(locale, 'canvas.nodeNamePrefix.CUT');
      expect(cut, `${locale} cut prefix`).toBeTruthy();
      expect(raw(locale, textKey(template, 'step.join')), locale).toContain(`${cut ?? ''}-`);
    }
  });

  it('quotes the cut prefix the way each language names it wherever English quotes CUT- (inner#2384)', () => {
    const leaves = (node: unknown, prefix: string): string[] =>
      typeof node === 'string' ? [prefix]
        : node !== null && typeof node === 'object' ? Object.entries(node).flatMap(([k, v]) => leaves(v, `${prefix}.${k}`)) : [];
    const keys = leaves((MESSAGES.get('en') as Record<string, Record<string, unknown>>)['canvas']?.['template'], 'canvas.template')
      .filter((key) => (raw('en', key) ?? '').includes('CUT-'));
    expect(keys.length).toBeGreaterThan(1);
    for (const locale of LOCALES) {
      const cut = raw(locale, 'canvas.nodeNamePrefix.CUT') ?? '';
      expect(keys.filter((key) => !(raw(locale, key) ?? '').includes(`${cut}-`)), locale).toEqual([]);
    }
  });

  it('tells the agent the dialogue goes line by line, with no name in front of a line', () => {
    const note = sound('two-voice-dialogue').agentNote;
    expect.soft(note).not.toMatch(/starting with the speaker's name and a colon/);
    expect.soft(note).toMatch(/\bline/);
  });

  it('tells the agent the voice goes in the Voice description param, with no language asked of it (round 3)', () => {
    const note = sound('voice-from-descriptor').agentNote;
    expect(note).toMatch(/Voice description param/);
    expect(note).toMatch(/age, gender, texture, tone, pace/);
    expect(note).not.toMatch(/written in English/);
  });

  it('gives the voice-design anchor an English voice description to start from', () => {
    const description = anchorOf(sound('voice-from-descriptor'))?.params.voice_description;
    expect(typeof description === 'string' && description.trim().length > 0).toBe(true);
    expect(String(description)).toMatch(/^[\x20-\x7E]+$/);
  });

  it('feeds each user input straight into the slot the design gives, and the others take none', () => {
    for (const id of SOUND) {
      const template = sound(id);
      expect(
        template.inputs.map((input) => ({ key: input.key, type: input.type, into: input.into })),
        id,
      ).toEqual(INPUTS[id] ?? []);
    }
  });

  it('wires the foley clip\'s video into the video slot of one audio node downstream of it', () => {
    const template = sound('clip-ambience-foley');
    const others = generateNodes(template).filter((node) => node.key !== template.anchor);
    expect(others.map(settingsOf)).toEqual([{ type: 'audio', mode: 'sfx', model: 'hunyuan-video-foley' }]);
    expect(template.edges).toEqual([{ from: template.anchor, to: others[0]?.key, into: 'video' }]);
  });

  it('gives the section-mapped score three more sections as generate nodes of the same model, wired to nothing', () => {
    const template = sound('section-mapped-score');
    const others = template.nodes.filter((node) => node.key !== template.anchor);
    expect(others).toHaveLength(3);
    for (const node of others) expect(node.role, node.key).toBe('generate');
    const sections = generateNodes(template);
    expect(sections).toHaveLength(4);
    for (const node of sections) expect(settingsOf(node), node.key).toEqual({ type: 'audio', mode: 't2m', model: MUREKA_BGM });
    expect(template.edges).toEqual([]);
    expect(template.inputs).toEqual([]);
  });

  it('tells the agent the music comes back at full length for the user to trim, not at the length asked', () => {
    for (const id of WITH_STEPS) {
      const note = sound(id).agentNote;
      expect.soft(note, id).toContain('whatever length is asked');
      expect.soft(note, id).not.toContain("asked for at the video's length");
      expect.soft(note, id).toMatch(/\btrim/);
    }
  });

  it('lists follow-up steps only on the two templates that trim and join by hand', () => {
    for (const id of SOUND) {
      const steps = sound(id).steps;
      if (WITH_STEPS.includes(id)) expect(steps.length, id).toBeGreaterThan(0);
      else expect(steps, id).toEqual([]);
    }
  });

  it('has every string of each sound template in every language', () => {
    for (const id of SOUND) expectEveryString(sound(id));
  });
});

describe('template inputs that go into a slot (inner#1825, CAP-1)', () => {
  /** Every input with `into`, with its template, across the registry. */
  const slotted = (): Array<{ template: GenerationTemplate; input: GenerationTemplate['inputs'][number] }> =>
    GENERATION_TEMPLATES.flatMap((template) => template.inputs.filter((input) => input.into !== undefined).map((input) => ({ template, input })));

  it('has inputs that go into a slot, so the checks below run on something', () => {
    expect(slotted().length).toBeGreaterThan(0);
  });

  it('feeds such an input into exactly one node, into a slot that node\'s model declares in its mode for the input\'s type, filled from the canvas', () => {
    expect(slotted().length).toBeGreaterThan(0);
    for (const { template, input } of slotted()) {
      const where = `${template.id} ${input.key} into ${String(input.into)}`;
      const fed = feedsOf(template, input);
      expect(fed, where).toHaveLength(1);
      const node = generateNodes(template).find((one) => one.key === fed[0]);
      expect(node, where).toBeDefined();
      if (!node) continue;
      const model = MODELS.get(node.model);
      expect(model, `${where}: ${node.model} in the catalog`).toBeDefined();
      if (!model) continue;
      expect([model.mode].flat(), `${where}: ${node.model} runs in ${node.mode}`).toContain(node.mode);
      const slot = model.params[input.into as string];
      expect(slot, `${where}: a param of ${node.model}`).toBeDefined();
      expect(slot?.accepts, where).toBe(input.type);
      expect(slot?.fill, where).toBe('canvas');
      if (slot?.modes !== undefined) expect(slot.modes, where).toContain(node.mode);
    }
  });

  it('never @s such an input in the prompt of the node it goes into, in any language', () => {
    expect(slotted().length).toBeGreaterThan(0);
    for (const { template, input } of slotted()) {
      for (const node of generateNodes(template).filter((one) => feedsOf(template, input).includes(one.key))) {
        for (const locale of LOCALES) {
          const name = raw(locale, textKey(template, `input.${input.key}.name`));
          const labels = wordsOf(locale, template, node).flatMap((s) => (s.slot?.kind === 'asset' ? [s.slot.label] : []));
          expect(labels, `${template.id} ${locale} ${node.key} ${input.key}`).not.toContain(name);
        }
      }
    }
  });
});

describe('poster templates (inner#1809)', () => {
  it('tells the agent that the name and its annotations stay in the picture, not the name alone', () => {
    expect(byId('name-as-world-typography')?.agentNote).toContain('the name and the annotations must stay in the picture, the name spelled and shaped exactly right, and no other text appears');
  });
});

describe('template text nodes (inner#1824, CAP-3)', () => {
  it('has the text nodes the short drama and song templates give, so the checks below run on something', () => {
    const found = Object.fromEntries(GENERATION_TEMPLATES.flatMap((template) => {
      const keys = textNodesOf(template).map((node) => node.key);
      return keys.length === 0 ? [] : [[template.id, keys]];
    }));
    expect(found).toEqual(TEXT_NODES);
  });

  it('wires a text node only out, into the pool or the lyrics box of a generate node whose model has one, and never anchors on one', () => {
    for (const template of GENERATION_TEMPLATES) {
      const generate = new Map(generateNodes(template).map((node) => [node.key, node]));
      for (const text of textNodesOf(template)) {
        const where = `${template.id} ${text.key}`;
        expect(template.anchor, where).not.toBe(text.key);
        expect(template.edges.some((edge) => edge.to === text.key), `${where} is fed`).toBe(false);
        expect(template.inputs.some((input) => feedsOf(template, input).includes(text.key)), `${where} is fed an input`).toBe(false);
        const out = template.edges.filter((edge) => edge.from === text.key);
        expect(out.length, `${where} feeds nothing`).toBeGreaterThan(0);
        for (const edge of out) {
          const target = generate.get(edge.to);
          expect(target, `${where} into ${edge.to}`).toBeDefined();
          if (edge.into === 'pool') continue;
          expect(edge.into, `${where} into ${edge.to}`).toBe(PANEL_EDITOR_PARAM);
          expect(MODELS.get(target?.model ?? '')?.params[PANEL_EDITOR_PARAM]?.fill, `${where}: ${String(target?.model)} has a lyrics box`).toBe('editor');
        }
      }
    }
  });

  it('writes a text node\'s words with no reference mark and no note, in every language', () => {
    for (const template of GENERATION_TEMPLATES) {
      for (const text of textNodesOf(template)) {
        for (const locale of LOCALES) {
          const kinds = marksOf(raw(locale, textKey(template, `node.${text.key}.text`)) ?? '');
          expect(kinds.filter((kind) => kind !== 'tweak'), `${template.id} ${text.key} ${locale}`).toEqual([]);
        }
      }
    }
  });
});

describe('short drama templates (inner#1824)', () => {
  /**
   * A short drama template by id, failing the test when it is not registered.
   * @param id - The id.
   * @returns The template.
   */
  const drama = (id: string): GenerationTemplate => {
    const template = byId(id);
    if (!template) throw new Error(`template ${id} is not registered`);
    return template;
  };

  it('sets the episode script out as a setup block and one block per scene, a blank line before each, in every language', () => {
    const scenes = drama('short-drama-episode').nodes.filter((node) => node.role === 'generate' && node.type === 'video').length;
    for (const locale of LOCALES) {
      const blocks = (raw(locale, 'canvas.template.short-drama-episode.node.script.text') ?? '').split('\n\n');
      expect(blocks.length, locale).toBe(1 + scenes);
      expect(blocks.every((block) => block.trim().length > 0), locale).toBe(true);
    }
  });

  /** Edges in one order, to compare as a set. */
  const sorted = (edges: readonly GenerationTemplate['edges'][number][]): GenerationTemplate['edges'][number][] =>
    [...edges].sort((a, b) => `${a.from}>${a.to}`.localeCompare(`${b.from}>${b.to}`));

  it('names the drama goal in every language', () => {
    const NAMES: Record<InterfaceLocale, string> = {
      en: 'Short dramas & story scenes',
      'zh-CN': '短剧与故事场景',
      'zh-TW': '短劇與故事場景',
      ja: 'ショートドラマと物語のシーン',
      ko: '숏드라마와 이야기 장면',
      ru: 'Микродрамы и сцены из историй',
      uk: 'Короткі драми й сюжетні сцени',
      th: 'ละครสั้นและฉากเล่าเรื่อง',
      es: 'Microdramas y escenas de historias',
      'pt-BR': 'Microdramas e cenas de história',
      de: 'Kurzdramen und Szenen aus Geschichten',
      fr: 'Micro-dramas et scènes d’histoire',
      ar: 'الدراما القصيرة ومشاهد القصص',
      tr: 'Kısa diziler ve hikaye sahneleri',
    };
    for (const locale of LOCALES) expect(raw(locale, 'canvas.template.goal.drama'), locale).toBe(NAMES[locale]);
  });

  it('wires the episode\'s script and the main character\'s picture into every scene\'s pool and each scene into the next', () => {
    const episode = drama('short-drama-episode');
    expect(episode.nodes.find((node) => node.key === 'script')).toEqual({ key: 'script', role: 'written', type: 'text' });
    const scenes = ['result', 'scene-2', 'scene-3'];
    expect(sorted(episode.edges)).toEqual(
      sorted([
        ...scenes.map((to) => ({ from: 'script', to, into: 'pool' })),
        { from: 'result', to: 'scene-2', into: 'pool' },
        { from: 'scene-2', to: 'scene-3', into: 'pool' },
      ]),
    );
    expect(episode.inputs).toEqual([{ key: 'character', type: 'image', feeds: scenes }]);
    expect(episode.steps).toEqual(['more', 'join']);
  });

  it('feeds the single scene and the reversal two characters, the dialogue scene and the horror scene one', () => {
    expect(drama('scene-plate').inputs).toEqual([]);
    expect(drama('drama-single-scene').inputs).toEqual([{ key: 'character-a', type: 'image' }, { key: 'character-b', type: 'image' }]);
    expect(drama('drama-single-scene').edges).toEqual([{ from: 'scene', to: 'result', into: 'pool' }]);
    expect(drama('short-drama-reversal').inputs).toEqual([{ key: 'character-a', type: 'image' }, { key: 'character-b', type: 'image' }]);
    expect(drama('emotional-dialogue-timeline').inputs).toEqual([{ key: 'character', type: 'image' }]);
    expect(drama('emotional-dialogue-timeline').edges).toEqual([{ from: 'line', to: 'result', into: 'pool' }]);
    expect(drama('horror-suspense').inputs).toEqual([{ key: 'character', type: 'image' }]);
  });
});

describe('music video templates (inner#1826)', () => {
  /**
   * A music video template by id, failing the test when it is not registered.
   * @param id - The id.
   * @returns The template.
   */
  const mv = (id: string): GenerationTemplate => {
    const template = byId(id);
    if (!template) throw new Error(`template ${id} is not registered`);
    return template;
  };

  it('names the music video goal in every language', () => {
    const NAMES: Record<InterfaceLocale, string> = { en: 'Music videos', 'zh-CN': '音乐 MV', 'zh-TW': '音樂 MV', ja: 'ミュージックビデオ', ko: '뮤직비디오', ru: 'Музыкальные клипы', uk: 'Музичні кліпи', th: 'มิวสิกวิดีโอ', es: 'Vídeos musicales', 'pt-BR': 'Videoclipes', de: 'Musikvideos', fr: 'Clips musicaux', ar: 'الفيديوهات الموسيقية', tr: 'Müzik klipleri' };
    for (const locale of LOCALES) expect(raw(locale, 'canvas.template.goal.music-video'), locale).toBe(NAMES[locale]);
  });

  it('feeds the user\'s song clip into the beat-synced clip\'s pool and leaves the generated music unwired, to be cut and @\'d', () => {
    expect(mv('beat-synced-music-clip').inputs).toEqual([{ key: 'song', type: 'audio' }, { key: 'performer', type: 'image' }]);
    expect(mv('music-first-mv').edges).toEqual([]);
    expect(mv('music-first-mv').steps).toEqual(['trim']);
  });

  it('wires the lyrics node into the song\'s lyrics box', () => {
    expect(mv('song-with-lyrics').edges).toEqual([{ from: 'lyrics', to: 'result', into: 'lyrics' }]);
  });

  it('puts the performance still in the character slot and the chorus in the driving audio slot', () => {
    const chorus = mv('mv-chorus-performance');
    expect(chorus.edges).toEqual([{ from: 'look', to: 'result', into: 'image' }]);
    expect(chorus.inputs).toEqual([{ key: 'performer', type: 'image', feeds: ['look'] }, { key: 'chorus', type: 'audio', into: 'audio' }]);
  });

  it('keeps every generated video taken into an H3 pool at 14 seconds or less, as H3 runs a little over its duration and takes a reference video of at most 15', () => {
    for (const template of GENERATION_TEMPLATES) {
      const nodes = new Map(generateNodes(template).map((node) => [node.key, node]));
      for (const edge of template.edges) {
        const from = nodes.get(edge.from);
        if (edge.into !== 'pool' || from?.type !== 'video' || nodes.get(edge.to)?.model !== 'minimax-h3-reference-to-video') continue;
        expect(from.params.duration, `${template.id} ${edge.from} > ${edge.to}`).toBeLessThanOrEqual(14);
      }
    }
  });

  it('anchors the full video on the performer sheet and wires it and the style board into every section, no section into another', () => {
    const full = mv('mv-full');
    const sections = ['section-1', 'section-2', 'section-3', 'section-4'];
    const key = (edge: GenerationTemplate['edges'][number]): string => `${edge.from}>${edge.to}>${String(edge.into)}`;
    expect(full.edges.map(key).sort()).toEqual(
      [
        { from: 'style', to: 'result', into: 'pool' },
        ...sections.map((to) => ({ from: 'style', to, into: 'pool' })),
        ...sections.map((to) => ({ from: 'result', to, into: 'pool' })),
      ].map(key).sort(),
    );
    expect(full.inputs).toEqual([{ key: 'performer', type: 'image' }]);
    expect(full.steps).toEqual(['trim', 'more', 'join']);
  });
});

describe('comic drama templates (inner#2090)', () => {
  /**
   * A comic drama template by id, failing the test when it is not registered.
   * @param id - The id.
   * @returns The template.
   */
  const comic = (id: string): GenerationTemplate => {
    const template = byId(id);
    if (!template) throw new Error(`template ${id} is not registered`);
    return template;
  };

  it('names the comic drama goal in every language', () => {
    const NAMES: Record<InterfaceLocale, string> = { en: 'Comic dramas', 'zh-CN': '漫剧', 'zh-TW': '漫劇', ja: 'マンガドラマ', ko: '만화 드라마', ru: 'Комикс-драмы', uk: 'Комікс-драми', th: 'ละครคอมิก', es: 'Dramas de cómic', 'pt-BR': 'Dramas em quadrinhos', de: 'Comicdramen', fr: 'Dramas animés', ar: 'الدراما المصورة', tr: 'Çizgi roman dizileri' };
    for (const locale of LOCALES) expect(raw(locale, 'canvas.template.goal.comic-drama'), locale).toBe(NAMES[locale]);
  });

  it('feeds the series\' cast sheet into every scene of an episode and into the motion comic\'s panels', () => {
    expect(comic('comic-drama-episode').inputs).toEqual([{ key: 'cast', type: 'image', feeds: ['result', 'scene-2', 'scene-3'] }]);
    expect(comic('comic-drama-episode').steps).toEqual(['more', 'join']);
    expect(comic('narrated-motion-comic').inputs).toEqual([{ key: 'cast', type: 'image', feeds: ['panels'] }]);
  });

  it('gives the motion comic\'s H3 video the panels and the narration and no reference video, so the narration plays as its sound', () => {
    const motion = comic('narrated-motion-comic');
    expect(motion.edges).toEqual([
      { from: 'panels', to: 'result', into: 'pool' },
      { from: 'narration', to: 'result', into: 'pool' },
    ]);
  });

  it('clones the designed voice sample into the line and drives the character\'s picture with the line', () => {
    const voice = comic('comic-drama-voice-line');
    expect(voice.edges).toEqual([
      { from: 'sample', to: 'line', into: 'audio' },
      { from: 'line', to: 'result', into: 'audio' },
    ]);
    expect(voice.inputs).toEqual([{ key: 'character', type: 'image', into: 'image' }]);
  });
});

describe('film styles are for text to image only (inner#2274)', () => {
  it('makes the film style still from the prompt alone, with no picture of the user to redraw', () => {
    const still = byId('film-style-still');
    expect(still?.inputs).toEqual([]);
    expect(still?.edges).toEqual([]);
    expect(still?.nodes).toEqual([
      { key: 'result', role: 'generate', type: 'image', mode: 't2i', model: 'gpt-image-2.6-sunburst-text-to-image', params: { aspect_ratio: '16:9' }, styleWords: 'still' },
    ]);
  });

  it('gives every film style a picture\'s words and a setting card\'s subject, and no shot or sound words', () => {
    // `subject` is a document setting card's words (inner#2142), which no template node takes.
    expect(templateStyleSet('film-styles').parts).toEqual(['still', 'subject']);
  });

  it('lets only text-to-image nodes take film style words', () => {
    const takers = GENERATION_TEMPLATES.flatMap((template) =>
      template.nodes.flatMap((node) => (node.role === 'generate' && node.styleWords !== undefined && template.styles === 'film-styles' ? [`${template.id}.${node.key} ${node.type} ${node.mode}`] : [])),
    );
    expect(takers).toEqual(['film-style-still.result image t2i']);
  });
});
