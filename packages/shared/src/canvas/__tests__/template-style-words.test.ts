// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The words of every template style set (inner#1817) in
 * `locales/template-styles/<locale>.json`: one file per locale the main
 * catalogs have, holding exactly the keys the sets ask for, in plain text,
 * naming no person, work, publication, company, brand or trademark, and the
 * subject-keeps-colour sentence in exactly the black-and-white and sepia
 * film styles.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { TEMPLATE_STYLE_SETS } from '@shared/canvas/template-styles.js';
import { INTERFACE_LOCALE_CODES, type InterfaceLocale } from '@shared/i18n/interface-locales.js';

import { FORBIDDEN_LATIN, FORBIDDEN_BY_LOCALE } from './template-style-forbidden-words.js';

const LOCALES_DIR = resolve(import.meta.dirname, '../../../../../locales');
const STYLES_DIR = resolve(LOCALES_DIR, 'template-styles');

/**
 * The locales a directory holds catalogs for.
 * @param dir - The directory.
 * @returns Their codes, sorted.
 */
function localesIn(dir: string): string[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.slice(0, -'.json'.length))
    .sort();
}

const LOCALES = INTERFACE_LOCALE_CODES;

/**
 * Every leaf of a nested catalog, by dotted key.
 * @param node - A catalog or part of one.
 * @param prefix - The key so far.
 * @returns Each leaf's key and text.
 */
function leaves(node: unknown, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  if (typeof node === 'string') {
    out.set(prefix, node);
    return out;
  }
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    for (const [leaf, text] of leaves(value, prefix === '' ? key : `${prefix}.${key}`)) out.set(leaf, text);
  }
  return out;
}

/**
 * One locale's style words, by dotted key.
 * @param locale - The locale.
 * @returns Its leaves.
 */
function styleWords(locale: string): Map<string, string> {
  return leaves(JSON.parse(readFileSync(resolve(STYLES_DIR, `${locale}.json`), 'utf-8')));
}

/** The keys the style sets ask for. */
const EXPECTED = TEMPLATE_STYLE_SETS.flatMap((set) => [
  ...(set.categories ?? []).map((category) => `canvas.template.styleSet.${set.id}.category.${category}`),
  ...set.styles.flatMap((style) => ['name', ...set.parts].map((part) => `canvas.template.styleSet.${set.id}.style.${style.id}.${part}`)),
]).sort();

/** The film styles that keep the subject in colour (OP `dim` black-and-white or sepia, plus the hand-tinted photograph). */
const SUBJECT_KEEPS_COLOUR = [
  'expressionist-woodcut',
  'sepia-albumen',
  'rubber-hose',
  'letterpress-engraving',
  'gothic-charcoal',
  'studio-glamour-bw',
  'typewriter-art',
  'halftone-spread',
  'graphite-magazine',
  'one-line-caricature',
  'kinescope-tv',
  'cut-paper-titles',
  'bw-colour-accent',
  'silent-film-bw',
  'daguerreotype',
  'hand-tinted-photo',
];

/**
 * Words, in each locale, that hold a whole picture to one colour scheme, and the word for the subject: in a style
 * that keeps the subject in colour, a sentence using the first must name the second, or it overrules the subject.
 * Thai marks no end of a sentence, so it is read phrase by phrase, and there "the rest" leaves the subject out too;
 * so it does in Turkish, whose sentence about the subject ends before the rest is named.
 */
const WHOLE_PICTURE_COLOUR: Record<InterfaceLocale, { absolute: RegExp; subject: RegExp }> = {
  en: { absolute: /sepia only|other colours|only warm colour|colour leaks|black[- ]and[- ]white|greyscale|grayscale|monochrome/iu, subject: /subject/u },
  'zh-CN': { absolute: /只用棕褐色|其他颜色|唯一的暖色|黑白|灰阶/u, subject: /主体/u },
  'zh-TW': { absolute: /只用棕褐色|其他顏色|唯一的暖色|黑白|灰階/u, subject: /主體/u },
  ja: { absolute: /セピアだけ|ほかの色|唯一の暖色|白黒|グレースケール|モノクロ/u, subject: /主体/u },
  ko: { absolute: /세피아뿐|다른 색|유일한 따뜻한 색|색 번짐|흑백|회색조/u, subject: /주체/u },
  ru: { absolute: /только сепи|других цветов|единственный теплый цвет|черно-бел|только черное и белое|черный и белый|шкал[аеы] серого|монохром/iu, subject: /объект/iu },
  uk: { absolute: /лише сепія|інших кольорів|єдиний теплий колір|чорно-біл|лише чорне й біле|чорний і білий|відтінк\p{L}* сірого|монохром/iu, subject: /об’єкт/iu },
  th: { absolute: /เฉพาะซีเปีย|สีอื่น|สีโทนอุ่นสีเดียว|ขาวดำ|ระดับสีเทา|โมโนโครม/u, subject: /ตัวแบบ|ส่วนที่เหลือ|ส่วนอื่น/u },
  es: { absolute: /solo sepia|otros colores|único color cálido|blanco y negro|negro y blanco|escala de grises|monocrom|color que se escapa/iu, subject: /sujeto/iu },
  'pt-BR': { absolute: /só sépia|outras cores|única cor quente|preto e branco|branco e preto|escala de cinza|monocrom|cor vazando(?! para os cinzas)/iu, subject: /assunto/iu },
  de: { absolute: /nur sepia|andere farben|einzige warme farbe|schwarz[- ](und |)weiß|grauskala|graustufen|monochrom|farbe, die [^,;.]*austritt/iu, subject: /motiv/iu },
  fr: { absolute: /uniquement du sépia|autres couleurs|seule couleur chaude|noir et blanc|blanc et noir|niveaux de gris|gris de miroir|monochrom|couleur qui déborde(?! dans les gris)/iu, subject: /sujet/iu },
  ar: { absolute: /سيبيا فقط|ألوان أخرى|اللون الدافئ الوحيد|أبيض\S* و(ال)?أسود|أسود\S* و(ال)?أبيض|رماديات هذا النمط|تدرج\S* الرمادي|أحادي\S* اللون|تسرب اللون(?! إلى الرماديات)/u, subject: /(ال|لل)موضوع/u },
  tr: { absolute: /yalnızca sepya|başka renk|diğer renk|tek sıcak renk|siyah[- ](ve )?beyaz|gri tonlama|gri tonlar|gri skala|monokrom|renk (sızması|taşması)/iu, subject: /(?<!\p{L})konu(?!m)|geri kalan(ı(?!\p{L})| her şey)/iu },
};

/**
 * How each locale gives a colour a share of the frame: such a sentence covers the subject unless it names it, or
 * unless it is about the background, the setting, a grid of cells or a width, which are not the subject's colour.
 * Thai has none: the phrase that leaves the subject out opens a run of phrases giving shares, and nothing marks its end.
 */
const COLOUR_SHARE: Record<InterfaceLocale, { share: RegExp; colour: RegExp; exempt: RegExp } | null> = {
  en: { share: /\bof the (frame|page)\b|\b(a|one|two) (third|half|quarter|fifth)s?\b|\bmost of the rest\b|\d\s*%|\bpercent\b/iu, colour: /\b(grey|greys|gray|black|blacks|white|whites|sepia|brown|silver|cream|ink)\b/iu, exempt: /\b(backgrounds?|setting|cells?|width)\b/iu },
  'zh-CN': { share: /[一二三四五六七八九两]成|占(画面|版面)|画面约|画面[^宽，；。]*(分之|%)|其余大半|\d\s*%/u, colour: /灰|黑|白|棕|褐|奶油|墨/u, exempt: /背景|环境|格子|宽/u },
  'zh-TW': { share: /[一二三四五六七八九兩]成|[占佔](畫面|版面)|畫面約|畫面[^寬，；。]*(分之|%)|其餘大半|\d\s*%/u, colour: /灰|黑|白|棕|褐|奶油|墨/u, exempt: /背景|環境|格子|寬/u },
  ja: { share: /[一二三四五六七八九]割(?!れ)|(画面|紙面)[^幅。、]*(分の|大半)|残りの大半|\d\s*%/u, colour: /グレー|灰|黒|白|セピア|茶|クリーム|インク/u, exempt: /背景|マス|幅/u },
  ko: { share: /(화면|지면)[^폭.]*(분의|대부분)|\d\s*%/u, colour: /회색|검|흰|흑|세피아|갈색|은색|크림|잉크/u, exempt: /배경|칸|폭/u },
  ru: { share: /\d\s*%|процент|(половин|трет[ьи]|четверт|пят[аоу]|большую часть)\p{L}*[^.;]*(кадр|страниц|остальн)/iu, colour: /сер(ы|о|а)|черн|бел(ы|о|а|и)|сепи|коричнев|серебрист|кремов|тушь|чернил/iu, exempt: /фон|обстановк|клет[ок]|ширин/iu },
  uk: { share: /\d\s*%|відсотк|(половин|третин|чверт|п’ят|більшу частину)\p{L}*[^.;]*(кадр|сторінк|решт)/iu, colour: /сір(и|о|а|і)|чорн|біл(и|о|а|і)|сепі|коричнев|сріблист|кремов|туш|чорнил/iu, exempt: /тл[оаі]|фон|оточенн|клітин|ширин/iu },
  th: null,
  es: { share: /(del|de la|en el) (encuadre|página)|(?<!\p{L})(un|dos) (tercio|cuarto|quinto)s?(?!\p{L})|mitad|(tercera|cuarta|quinta) parte|mayor parte del resto|\d\s*%|por ciento/iu, colour: /gris|negr[oa]|blanc[oa]|sepia|marr[óo]n|platead|plata|crema|tinta/iu, exempt: /fondo|escenario|celdas?|ancho/iu },
  'pt-BR': { share: /(do|da|no) (quadro|página)|(?<!\p{L})(um|dois) (terço|quarto|quinto)s?(?!\p{L})|metade|(terça|quarta|quinta) parte|maior parte do resto|\d\s*%|por cento/iu, colour: /cinza|pret[oa]|branc[oa]|sépia|marrom|pratead|prata|creme|tinta/iu, exempt: /(?<!pro)fundo|cenário|ambiente|células?|largura/iu },
  de: { share: /des bildes|(?<!auf )der seite(?!\p{L})|drittel|viertel|fünftel|hälfte|größten teil des rests|\d\s*%|prozent/iu, colour: /grau|schwarz|weiß|sepia|braun|silber|creme|tusche|tinte|farbe(?!n)/iu, exempt: /hintergr[uü]nd|schauplatz|zelle|breite/iu },
  fr: { share: /(?<!en travers )de (l’image|la page)|(?<!\p{L})(un|deux) (tiers|quart|cinquième)s?|moitié|presque (tout le reste|toute l’image)|majeure partie|\d\s*%|pour cent/iu, colour: /gris|noir|blanc|sépia|brun|marron|argent|crème|encre/iu, exempt: /(?<!pro)fond(?! perdu)|décor|cellules?|largeur/iu },
  ar: { share: /من (الإطار|الصفحة)|(نصف|ثلث|ربع|خمس|معظم) (الإطار|الصفحة|الباقي)|نحو (النصف|الثلث|الربع|الخمس)|\d\s*[%٪]|بالمئة|بالمائة/u, colour: /رمادي|أسود|سوداء|أبيض|بيضاء|سيبيا|(?<!م)بني|فضي|كريمي|حبر/u, exempt: /خلفي|المكان|الخلايا|عرض الإطار/u },
  tr: { share: /(karenin|sayfanın|görselin)[^.;]*(yarısı|üçte|dörtte|beşte|çoğu|yüzde)|geri kalanın çoğu|%\s*\d|yüzde \d/iu, colour: /gri|siyah|beyaz|sepya|kahverengi|gümüş|krem|mürekkep/iu, exempt: /arka plan|ortam|hücre|genişli/iu },
};

/**
 * Ways, in each locale, a still that keeps the subject in colour would print the subject in a single colour or only
 * where black would go, which takes back the colours the subject keeps.
 */
const SUBJECT_COLOUR_LIMIT: Record<InterfaceLocale, RegExp> = {
  en: /\b(one|a single) (flat )?colou?r\b|\bspot plate\b|\bown plate\b|where black would go|single colou?r accent/iu,
  'zh-CN': /一块[^，；。]*色版|专色版|取代原本的黑块/u,
  'zh-TW': /一塊[^，；。]*色版|特別色版|取代原本的黑塊/u,
  ja: /一枚の[^、。]*色版|(自分|専用)の(特)?色版|黒ベタの代わり|唯一の色/u,
  ko: /한 장의[^,.]*색판|자기(만의)?\s*(별색\s*)?(색)?판|검정 면 대신|유일한 색/u,
  ru: /(?<!\p{L})одн(им|ой|ого) (плоск\p{L}* |ровн\p{L}* )?(цвет|краск)|(собственн|отдельн)\p{L}* цветн\p{L}* форм|вместо черн/iu,
  uk: /(?<!\p{L})одн(им|ією|ого) (пласк\p{L}* |рівн\p{L}* )?(кольор|фарб)|(власн|окрем)\p{L}* кольоров\p{L}* форм|замість чорн/iu,
  th: /(?<!นอก)(?<!นอกจาก)ตัวแบบ\S*สีเดียว|เพลตเดียว|แทน(ที่)?สีดำ/u,
  es: /(?<!\p{L})un (solo|único) (color|tono|acento de color)|(?<!\p{L})una (sola|única) (tinta|plancha)|plancha (propia|única)|(?<!\p{L})su plancha|(en lugar|en vez) del? negro|donde iría el negro/iu,
  'pt-BR': /(?<!\p{L})uma (só|única) (cor|chapa|tinta)|(?<!\p{L})um único (tom|acento de cor)|chapa (própria|única)(?!\p{L})|sua própria chapa|(no|em) lugar do preto|onde (iria|entraria) o preto/iu,
  de: /(?<!\p{L})(eine[rn]?|einzige[rn]?) (einzige[rn]? |einzelne[rn]? )?(flache[rn]? |glatte[rn]? )?(farbe|farbplatte|druckplatte)(?!\p{L})|eigene[rn]? (farb|druck|sonderfarb)platte(?!n)|(statt|anstelle von|anstatt) schwarz|wo schwarz/iu,
  fr: /(?<!\p{L})une (seule|unique|même) (couleur|encre|plaque)|(sa propre|leur propre) plaque|plaque unique|à la place du noir|au lieu du noir|là où (irait|serait) le noir/iu,
  ar: /بلون (مسطح )?واحد|(?<!لكل )لونًا واحدًا|لوح\S* (واحد|خاص)|(مكان|محل|بدل) (اللون )?الأسود|بدلًا من (اللون )?الأسود/u,
  tr: /tek (bir )?(düz )?renk(?!li)|kendi (spot |renk )?kalı[bp]|tek (bir )?(spot )?kalı[bp]|siyahın? yerin/iu,
};

/**
 * Places and scene elements a still or shot can name in English. The user writes the scene in the template, so a
 * style names one only where it is conditional on the scene ("where the scene shows sky"); the other locales say the
 * same as English.
 */
const PLACE_WORDS = /\b(sky|skies|sea|seas|ocean|water|waves|hills?|landscape|interior|indoors?|outdoors?|rooms?|street|horizon|slopes?|shore|harbou?r|moon|forest|trees?|branches|foliage|mountains?|city|floor|garden|river|clouds?|plains|panorama|stage)\b/giu;

/** Words that make an English clause conditional on the scene. */
const ON_THE_SCENE = /\b(where|wherever|if|when|any)\b/iu;

/** Places that are the medium itself in a style, where the user's scene is shown inside them. */
const FRAME_PLACES: Record<string, RegExp> = {
  'kinescope-tv': /^room$/u,
  'toy-theatre': /^(stage|room)$/u,
  'rococo-silhouette': /^stage$/u,
  'red-black-stage': /^(stage|floor)$/u,
  'pop-up-book': /^room$/u,
  'roman-mosaic': /^floor$/u,
  'stained-glass': /^floor$/u,
  'street-stencil': /^street$/u,
  'rubber-hose': /^stage$/u,
  'pixel-16bit': /^stage$/u,
  'cyanotype-blueprint': /^(water|clouds)$/u,
};

/** How each locale opens the avoid list at the end of a still. */
const AVOID_LABEL: Record<InterfaceLocale, string> = { en: 'Avoid:', 'zh-CN': '避免：', 'zh-TW': '避免：', ja: '避けるもの：', ko: '피할 것:', ru: 'Избегать:', uk: 'Уникати:', th: 'หลีกเลี่ยง:', es: 'Evita:', 'pt-BR': 'Evitar:', de: 'Vermeide:', fr: 'À éviter\u00a0:', ar: 'تجنب:', tr: 'Kaçınılacaklar:' };

/** What English still words ask for when they put lettering in the picture. */
const ASKS_FOR_LETTERING = /\b(lettering|fonts?|(?<!plain )banners?|captions?|headlines?|mottos?|balloons?|inscriptions?|legends?|labels|notes|title cards?)\b/iu;

/** How each locale says lettering is written in the language of the prompt. */
const PROMPT_LANGUAGE: Record<InterfaceLocale, string> = {
  en: 'in the language of this prompt',
  'zh-CN': '这段提示词的语言',
  'zh-TW': '這段提示詞的語言',
  ja: 'このプロンプトの言語',
  ko: '이 프롬프트의 언어',
  ru: 'на языке этого промпта',
  uk: 'мовою цього промпту',
  th: 'ภาษาเดียวกับพรอมต์นี้',
  es: 'en el idioma de este prompt',
  'pt-BR': 'no idioma deste prompt',
  de: 'in der Sprache dieses Prompts',
  fr: 'dans la langue de ce prompt',
  ar: 'بلغة هذا الموجه',
  // Without its first word, "this", which opens a sentence in one style and is a capital there.
  tr: 'istemin dilinde',
};

/** The sentence, in each locale, that keeps the subject in colour. */
const SUBJECT_COLOUR_SENTENCE: Record<InterfaceLocale, string> = {
  en: 'Only the subject keeps its own colours',
  'zh-CN': '只有主体保留它原本的颜色',
  'zh-TW': '只有主體保留它原本的顏色',
  ja: '主体だけが本来の色を保ち',
  ko: '주체만 원래의 색을 지니고',
  ru: 'Только объект сохраняет собственные цвета',
  uk: 'Лише об’єкт зберігає власні кольори',
  th: 'เฉพาะตัวแบบเท่านั้นที่คงสีของตัวเอง',
  es: 'Solo el sujeto conserva sus propios colores',
  'pt-BR': 'Só o assunto mantém as suas próprias cores',
  de: 'Nur das Motiv behält seine eigenen Farben',
  fr: 'Seul le sujet garde ses propres couleurs',
  ar: 'يحتفظ الموضوع وحده بألوانه',
  // The verb, "korur", closes the sentence, after what some styles add about the colours.
  tr: 'Yalnızca konu kendi renklerini',
};

/**
 * What a sentence looks like where a value it named was cut out and the words around it were left: a
 * preposition or hedge with nothing after it, a bracket holding only a hedge, a doubled conjunction.
 */
const LEFTOVERS_IN_EVERY_LOCALE: RegExp[] = [/[（(]\s*(约|約|前後|안팎|about|near|около|близько|ราว|ประมาณ)?\s*[）)]/u];

/** The same, in the words of one locale. */
const LEFTOVERS: Record<InterfaceLocale, RegExp[]> = {
  en: [/[a-z]\.[A-Z][a-z]/u, /\b(?<!to )(near|reach|from)\s*[,;.:]/u, /\bfrom (to|through)\b/u, /\bthrough to\s*[,;.]/u, /\band and\b/u, /\bnear (cover|the rest|with)\b/u],
  'zh-CN': [/、(和|与)|从到|从经|经到|约[）)；，。]|接近[，；。]|亮到[；。]|暗部。/u],
  'zh-TW': [/、(和|與)|從到|從經|經到|約[）)；，。]|接近[，；。]|亮到[；。]|暗部。/u],
  ja: [/からを|から(を経て)?まで|^まで|[はの]前後|は近く|は。|は(まで|から)/u],
  ko: [/[가-힣]\.[가-힣]/u, /에서(을|까지)|^에서|[은는]안팎|[은는]가까이|[은는]이다|\(\s*안팎/u],
  ru: [/[а-яё]\.[А-ЯЁ]/u, /(?<!\p{L})(около|до|от|через|из|между|примерно)\s*[,;.:]/iu, /(?<!\p{L})(от (до|через)|и и)(?!\p{L})/iu],
  uk: [/[а-яіїєґ]\.[А-ЯІЇЄҐ]/u, /(?<!\p{L})(близько|до|від|через|із|між|приблизно)\s*[,;.:]/iu, /(?<!\p{L})(від (до|через)|(і|й|та) (і|й|та))(?!\p{L})/iu],
  th: [/จากถึง|และและ|(ประมาณ|จาก|จนถึง)(\s|[,;:)]|$)/u],
  es: [/[a-záéíóúüñ]\.[A-ZÁÉÍÓÚÑ]/u, /(?<!\p{L})(cerca de|desde|hasta|hacia|entre|de|del|con)\s*[,;.:]|(?<!\p{L})y\s*[;.:]/iu, /(?<!\p{L})(de a|desde (a|hasta)|y y)(?!\p{L})/iu],
  'pt-BR': [/[a-záâãéêíóôõúç]\.[A-ZÁÂÉÊÍÓÔÚ]/u, /(?<!\p{L})(perto de|cerca de|desde|até|entre|de|do|da|com)\s*[,;.:]|(?<!\p{L})e\s*[;.:]/iu, /(?<!\p{L})(de (a|até)|desde até|e e)(?!\p{L})/iu],
  de: [/[a-zäöüß]\.[A-ZÄÖÜ]/u, /(?<!\p{L})(etwa|rund|von|bis|bis zu|zwischen|nahe an)\s*[,;.:]|(?<!\p{L})und\s*[;.:]/iu, /(?<!\p{L})(von bis|bis bis|und und)(?!\p{L})/iu],
  fr: [/[a-zàâçéèêëîïôûùœ]\.[A-ZÀÂÇÉÈÊÎÔ]/u, /(?<!\p{L})(depuis|jusqu’à|entre|vers|de|du|avec)\s*[,;.:]|(?<!\p{L})et\s*[;.:]/iu, /(?<!\p{L})(de (à|jusqu’à)|depuis jusqu’à|et et)(?!\p{L})/iu],
  ar: [/(?<!\p{L})(نحو|قرابة|من|إلى|حتى|بين|عبر)\s*[،؛.:)]/u, /(?<!\p{L})(من (إلى|حتى)|و و)(?!\p{L})/u],
  tr: [/[a-zçğıöşü]\.[A-ZÇĞİÖŞÜ]/u, /(?<!\p{L})(yaklaşık|yüzde|ve|veya)\s*[,;.:]/iu, /(?<!\p{L})ve ve(?!\p{L})|\s'\p{L}/iu],
};

/**
 * How each locale writes what a film style's words must not ask of the picture they extend (inner#1817): the shot's
 * first frame is the finished still, so its first sentence builds nothing from black or bare paper and no shot opens
 * on an iris or a door; the still is one picture, so it names no cut, dissolve or process still under way; and
 * lettering in the language of the prompt asks for no letter case a language without capitals cannot have.
 */
/**
 * Words, in each locale, with which a shot would hold the picture still or let only some of it move, and so
 * overrule what the user asks to move in the shot template. No style has a shot part today, so only the languages
 * that had one name them; a shot part added again fails for the others until they do.
 */
const SHOT_HOLDS_MOTION: Partial<Record<InterfaceLocale, RegExp>> = {
  en: /\bonly\b[^.;]*\b(mov|stir|boil|sway|breath)|\b(drawing|picture|plate|image|print|page|everything( else)?|the rest)\b[^.;]{0,24}\b(holds?|freezes?|stays? still|keeps? still)\b|\bstillness\b|\bholds? still\b|single small movement|\bheld lines\b/iu,
  'zh-CN': /只有[^，。；]*动|画面?[^，。；]{0,6}(停住|定住|不动|静止)|静止感|其余[^，。；]{0,6}不动|停住的线条/u,
  'zh-TW': /只有[^，。；]*動|畫面?[^，。；]{0,6}(停住|定住|不動|靜止)|靜止感|其餘[^，。；]{0,6}不動|停住的線條/u,
  ja: /だけが?(動|揺)|動くのは[^。]*だけ|(絵|画面|図|版)[^。]{0,8}(そのまま|止ま|静止)|ほかは動かない|止まった線/u,
  ko: /만 (움직|흔들)|(그림|화면|판)[^.]{0,10}(그대로 두|멈춘|정지)|나머지는 움직이지|멈춘 선/u,
};

const PICTURE_RULES: Record<InterfaceLocale, { shotStart?: RegExp; shotOpens?: RegExp; stillMotion: RegExp; caseWithPromptLanguage?: RegExp }> = {
  en: {
    shotStart: /open(s)? on (black|blank)|starts? as|(draws|types|sprays|builds|colours|writes) itself|paint themselves in|develops? out of|snap on one by one/u,
    shotOpens: /\bopens? or closes?\b|\bopens and closes\b/u,
    stillMotion: /flicker|strob|fast cuts|hard cuts?(?! edges)|dissolve|fade to|crossfade|whip pan|\bdeveloping\b|\bthen\b[^.]*\bshots?\b/u,
  },
  'zh-CN': {
    shotStart: /全黑|先只有|自己画|自己涂|自己写|一笔一笔|一笔笔画出来|打出来|喷到墙上|显出来/u,
    shotOpens: /开场或收尾|开场和收尾|开头或结尾/u,
    stillMotion: /闪烁|闪一下|频闪|快切|叠化|淡出|甩镜|正在显影|先[^。]*再[^。]*拍/u,
    caseWithPromptLanguage: /[^。]*(大写[^。]*这段提示词的语言|这段提示词的语言[^。]*大写)/u,
  },
  'zh-TW': {
    shotStart: /全黑|先只有|自己畫|自己塗|自己寫|一筆一筆|一筆筆畫出來|打出來|噴到牆上|顯出來/u,
    shotOpens: /開場或收尾|開場和收尾|開頭或結尾/u,
    stillMotion: /閃爍|閃一下|頻閃|快切|溶接|淡出|甩鏡|正在顯影|先[^。]*再[^。]*拍/u,
    caseWithPromptLanguage: /[^。]*(大寫[^。]*這段提示詞的語言|這段提示詞的語言[^。]*大寫)/u,
  },
  ja: {
    shotStart: /黒から|鉛筆だけで始ま|描かれていく|描き込まれていく|ひとりでに|打たれて|吹きつけられ|浮かび上が/u,
    shotOpens: /始まりか終わり|始まりと終わり|冒頭か終わり/u,
    stillMotion: /ちらつ|点滅|ストロボ|速いカット|ディゾルブ|フェード|現像されていく|まず[^。]*次に[^。]*撮/u,
    caseWithPromptLanguage: /[^。]*(大文字[^。]*このプロンプトの言語|このプロンプトの言語[^。]*大文字)/u,
  },
  ko: {
    shotStart: /검은 화면에서 시작|연필만으로 시작|스스로 그려|저절로|한 획씩 그려|타자로 쳐진 뒤|벽에 뿌려지고|떠오른다/u,
    shotOpens: /시작이나 끝|시작과 끝/u,
    stillMotion: /깜빡|스트로브|빠른 컷|디졸브|페이드|현상되고 있다|먼저[^.]*(숏|찍는다)/u,
    caseWithPromptLanguage: /[^.]*(대문자[^.]*이 프롬프트의 언어|이 프롬프트의 언어[^.]*대문자)/u,
  },
  ru: { stillMotion: /мерцани|мерцает|мига|вспыхива|стробоскоп|быстр\p{L}* (склейк|монтаж)|наплыв|растворени|затемнени\p{L}* в (черн|бел)|проявляющ|сначала[^.]*затем[^.]*(снима|кадр)/iu },
  uk: { stillMotion: /мерехт|блима|спалаху|стробоскоп|швидк\p{L}* (склейк|монтаж)|напливом|розчиненн|затемненн\p{L}* в (чорн|біл)|проявляється|спочатку[^.]*потім[^.]*(зніма|кадр)/iu },
  th: {
    stillMotion: /กะพริบ|กระพริบ|วูบวาบ|สโตรบ|ตัด(ภาพ|ต่อ)?เร็ว|ดิสโซลฟ์|เฟด|กำลังล้างฟิล์ม/u,
    caseWithPromptLanguage: /ตัวพิมพ์ใหญ่\S*\s?\S*ภาษาเดียวกับพรอมต์นี้|ภาษาเดียวกับพรอมต์นี้\S*\s?\S*ตัวพิมพ์ใหญ่/u,
  },
  es: { stillMotion: /parpade|titil|estrobosc|cortes? (rápido|seco)s?|disolvencia|fundidos? (a|encadenado)|barrido rápido de cámara|revelándose|(?<!\p{L})(luego|después)[^.;]*(plano|toma)s?(?!\p{L})/iu },
  'pt-BR': { stillMotion: /tremul|tremeluz|pisca(?!\p{L})|piscand|estrobosc|cortes? (rápido|seco)s?|dissolução|fade|fusão (entre|de) |panorâmica (em|de) chicote|sendo revelad|(?<!\p{L})(depois|em seguida)[^.;]*(plano|tomada)s?(?!\p{L})/iu },
  de: { stillMotion: /flacker|flimmer|strobosk|(schnelle|harte)[rn]? schnitte?(?!\p{L})|überblend|abblend|aufblend|reißschwenk|wird gerade entwickelt|(?<!\p{L})dann(?!\p{L})[^.]*(shot|aufnahme|einstellung)/iu },
  fr: { stillMotion: /scintillement|vacill|clignot|strobosc|coupes? (rapide|franche|sèche)s?|fondus? (au (noir|blanc)|enchaîné)|panoramique filé|en cours de développement|(?<!\p{L})(puis|ensuite)[^.;]*(plan|prise)s?(?!\p{L})/iu },
  ar: {
    stillMotion: /وميض|يومض|تومض|ارتعاش|ستروب|قطع(ات)? سريع|مزج متقاطع|تلاش[ٍي]? (إلى|تدريجي)|قيد التحميض|(?<!\p{L})ثم(?!\p{L})[^.]*(لقطة|لقطات)/u,
    caseWithPromptLanguage: /أحرف[^.؛]{0,10}كبيرة[^.]*بلغة هذا الموجه|بلغة هذا الموجه[^.]*أحرف[^.؛]{0,10}كبيرة/u,
  },
  tr: { stillMotion: /titreş|kırpış|yanıp sön|stroboskop|(hızlı|sert) (kesme|kurgu)|zincirleme|erime geçiş|karartma|kamçı pan|banyo edilmekte|(?<!\p{L})(sonra|ardından)[^.]*çekim/iu },
};

/** The bracket pairs a style's words use. */
const BRACKETS = [['(', ')'], ['（', '）']] as const;

/**
 * Whole Korean words in the style words that end in a syllable spelled like a particle but are not a noun and its
 * particle: nouns (노을, 아이, 찬송가) and verb forms before a noun (있는, 걷는).
 */
const KOREAN_WORDS_NOT_NOUN_AND_PARTICLE = new Set([
  '가까이', '가라앉는', '가을', '걷는', '경로', '노을', '늦가을', '닿는', '덮는', '뜯는', '맡는', '받는', '뿜는', '사이', '스프레이', '아이',
  '않는', '얻는', '없는', '웃는', '읽는', '있는', '조명받는', '지은', '찍는', '찬송가', '토이', '파이', '훑는',
]);

/** The particle forms taken after a syllable that ends in a consonant. */
const AFTER_CONSONANT = new Set(['이', '은', '을', '과', '으로']);

/**
 * Korean particles in a text whose form does not match the syllable before them: 이/가, 은/는, 을/를 and 과/와 by
 * whether that syllable ends in a consonant, 으로/로 by whether it ends in one other than ㄹ.
 * @param text - Korean text.
 * @returns Each mismatched word with its particle.
 */
function koreanParticleMismatches(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(/([가-힣]+?)(으로|로|이|가|은|는|을|를|과|와)(?=[\s,.;:)])/gu)) {
    const [whole = '', word = '', particle = ''] = match;
    if (KOREAN_WORDS_NOT_NOUN_AND_PARTICLE.has(whole)) continue;
    const final = ((word.codePointAt(word.length - 1) ?? 0) - 0xac00) % 28;
    const wants = particle === '로' || particle === '으로' ? final !== 0 && final !== 8 : final !== 0;
    if (AFTER_CONSONANT.has(particle) !== wants) out.push(whole);
  }
  return out;
}

/**
 * A pattern finding a name as a whole Latin word: no Latin letter or digit on either side, so a name written
 * straight against Chinese, Japanese or Korean text is still found.
 * @param word - The name.
 * @returns The pattern.
 */
function wholeWord(word: string): RegExp {
  return new RegExp(`(?<![\\p{Script=Latin}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{Script=Latin}\\p{N}])`, 'u');
}

/**
 * The templates that use the film styles' words and names (inner#1817): film-style-still, the film styles goal's one
 * template, and era-walkthrough-montage in the cinematic goal, whose film eras the forbidden-name check reads too.
 */
const FILM_STYLE_TEMPLATES = ['film-style-still', 'era-walkthrough-montage'];

/**
 * The main catalog's words of those templates and the film styles goal's name, by dotted key.
 * @param locale - The locale.
 * @returns Their leaves.
 */
function styledTemplateWords(locale: string): Map<string, string> {
  const template = (JSON.parse(readFileSync(resolve(LOCALES_DIR, `${locale}.json`), 'utf-8')) as {
    canvas: { template: Record<string, unknown> & { goal: Record<string, string> } };
  }).canvas.template;
  const out = leaves(Object.fromEntries(FILM_STYLE_TEMPLATES.map((id) => [id, template[id]])), 'canvas.template');
  out.set('canvas.template.goal.film-styles', template.goal['film-styles'] ?? '');
  return out;
}

/**
 * A pattern finding one locale's spelling of a forbidden name: anywhere in Chinese and Japanese, which do not
 * separate words; in Korean only at the start of a word, so a name inside an ordinary word (매기 in 갈매기) is not
 * read as the name, while the particles a name takes after it still are.
 * @param locale - The locale.
 * @param word - The name.
 * @returns The pattern.
 */
function localWord(locale: string, word: string): RegExp {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(locale === 'ko' ? `(?<![가-힣])${escaped}` : escaped, 'u');
}

/** Each forbidden Latin name with its whole-word pattern, built once for every text the check reads. */
const LATIN_PATTERNS = FORBIDDEN_LATIN.map((word) => [word, wholeWord(word)] as const);

describe('template style words', () => {
  it('has a main and a style catalog for exactly the interface languages', () => {
    expect(localesIn(LOCALES_DIR)).toEqual([...LOCALES].sort());
    expect(localesIn(STYLES_DIR)).toEqual([...LOCALES].sort());
  });

  it('holds exactly the keys the style sets ask for, in every locale', () => {
    for (const locale of LOCALES) expect([...styleWords(locale).keys()].sort(), locale).toEqual(EXPECTED);
  });

  it('writes plain text with no marks and no empty words', () => {
    for (const locale of LOCALES) {
      for (const [key, text] of styleWords(locale)) {
        expect(text.trim().length, `${locale} ${key}`).toBeGreaterThan(0);
        expect(text, `${locale} ${key}`).not.toMatch(/📎|✏️|💡|[{}]/u);
      }
    }
  });

  it('keeps the subject in colour in exactly the black-and-white and sepia film styles', () => {
    const film = TEMPLATE_STYLE_SETS.find((set) => set.id === 'film-styles');
    for (const locale of LOCALES) {
      const words = styleWords(locale);
      const sentence = SUBJECT_COLOUR_SENTENCE[locale];
      for (const style of film?.styles ?? []) {
        const still = words.get(`canvas.template.styleSet.film-styles.style.${style.id}.still`) ?? '';
        expect(still.includes(sentence), `${locale} ${style.id}`).toBe(SUBJECT_KEEPS_COLOUR.includes(style.id));
      }
    }
  });

  it('leaves no clause hanging where a value was taken out', () => {
    for (const locale of LOCALES) {
      const residue = [...LEFTOVERS_IN_EVERY_LOCALE, ...LEFTOVERS[locale]];
      for (const [key, text] of styleWords(locale)) {
        for (const pattern of residue) expect(text, `${locale} ${key}`).not.toMatch(pattern);
        for (const [open, close] of BRACKETS) {
          expect(text.split(open).length, `${locale} ${key} ${open}${close}`).toBe(text.split(close).length);
        }
      }
    }
  });

  it('asks each part only for what its picture can hold: a shot starting from the finished still, a still with no motion', () => {
    const found: string[] = [];
    for (const locale of LOCALES) {
      const rules = PICTURE_RULES[locale];
      const stop = ['zh-CN', 'zh-TW', 'ja'].includes(locale) ? '。' : '. ';
      for (const [key, text] of styleWords(locale)) {
        const flag = (rule: RegExp | undefined, within: string): void => {
          const hit = rule?.exec(within);
          if (hit) found.push(`${locale} ${key}: ${hit[0]}`);
        };
        if (key.endsWith('.shot')) {
          expect([SHOT_HOLDS_MOTION[locale], rules.shotStart, rules.shotOpens], `${locale} has no shot rules`).not.toContain(undefined);
          flag(SHOT_HOLDS_MOTION[locale], text);
          flag(rules.shotStart, text.split(stop)[0] ?? '');
          flag(rules.shotOpens, text);
        }
        if (key.endsWith('.still')) {
          flag(rules.stillMotion, text);
          flag(rules.caseWithPromptLanguage, text);
        }
      }
    }
    expect(found).toEqual([]);
  });

  it('puts each Korean particle in the form the syllable before it takes', () => {
    expect([...styleWords('ko')].flatMap(([key, text]) => koreanParticleMismatches(text).map((word) => `${key}: ${word}`))).toEqual([]);
  });

  it('finds a Latin name written straight against other scripts, and only as a whole Latin word', () => {
    expect(wholeWord('Polaroid').test('Polaroid相纸')).toBe(true);
    expect(wholeWord('Kodachrome').test('Kodachromeのフィルム')).toBe(true);
    expect(wholeWord('Polaroid').test('Polaroids')).toBe(false);
  });

  it('catches each particle pair written in the wrong form', () => {
    expect(koreanParticleMismatches('땅가 크다. 슬레이트색는 하늘. 금색로 타오른다. 주황를 거쳐 벽돌색와 하늘. 바다으로 간다. 물으로 씻는다.')).toEqual([
      '땅가', '슬레이트색는', '금색로', '주황를', '벽돌색와', '바다으로', '물으로',
    ]);
    expect(koreanParticleMismatches('땅이 크다. 슬레이트색은 하늘. 금색으로 타오르고 선으로 그린다. 주황을 거쳐 벽돌색과 하늘.')).toEqual([]);
  });

  it('writes every lettering a still asks for in the language of the prompt', () => {
    const english = styleWords('en');
    const unlanguaged: string[] = [];
    for (const locale of LOCALES) {
      const words = styleWords(locale);
      for (const [key, text] of english) {
        if (!key.endsWith('.still') || !ASKS_FOR_LETTERING.test(text.split('Avoid:')[0] ?? '')) continue;
        if (!(words.get(key) ?? '').includes(PROMPT_LANGUAGE[locale])) unlanguaged.push(`${locale} ${key}`);
      }
    }
    expect(unlanguaged).toEqual([]);
  });

  it('limits every whole-picture colour rule to what lies outside the subject in the styles that keep the subject in colour', () => {
    const overruling: string[] = [];
    for (const locale of LOCALES) {
      const rule = WHOLE_PICTURE_COLOUR[locale];
      const words = styleWords(locale);
      for (const style of SUBJECT_KEEPS_COLOUR) {
        const still = words.get(`canvas.template.styleSet.film-styles.style.${style}.still`) ?? '';
        for (const sentence of still.split(locale === 'th' ? /\s+/u : /(?<=[.;。；؛])\s*/u)) {
          const share = COLOUR_SHARE[locale];
          const givesColourAShare = share !== null && share.share.test(sentence) && share.colour.test(sentence) && !share.exempt.test(sentence);
          if ((rule.absolute.test(sentence) || givesColourAShare) && !rule.subject.test(sentence)) overruling.push(`${locale} ${style}: ${sentence}`);
        }
      }
    }
    expect(overruling).toEqual([]);
  });

  it('lets the subject keep all its own colours wherever it is coloured', () => {
    const limited: string[] = [];
    for (const locale of LOCALES) {
      const words = styleWords(locale);
      for (const style of SUBJECT_KEEPS_COLOUR) {
        const still = words.get(`canvas.template.styleSet.film-styles.style.${style}.still`) ?? '';
        const hit = SUBJECT_COLOUR_LIMIT[locale].exec(still.split(AVOID_LABEL[locale])[0] ?? '');
        if (hit) limited.push(`${locale} ${style}: ${hit[0]}`);
      }
    }
    expect(limited).toEqual([]);
  });

  it('leaves the place to the scene the user writes: a still or shot names a place only on the scene', () => {
    const fixed: string[] = [];
    for (const [key, text] of styleWords('en')) {
      if (!key.endsWith('.still') && !key.endsWith('.shot')) continue;
      const style = key.split('.')[5] ?? '';
      for (const clause of (text.split('Avoid:')[0] ?? '').split(/[.;:,]\s*/u)) {
        if (ON_THE_SCENE.test(clause)) continue;
        for (const [word] of clause.matchAll(PLACE_WORDS)) {
          if (!FRAME_PLACES[style]?.test(word.toLowerCase())) fixed.push(`${key}: ${word}`);
        }
      }
    }
    expect(fixed).toEqual([]);
  });

  it('labels every Japanese avoid list the same way', () => {
    expect([...styleWords('ja')].filter(([, text]) => text.includes('避ける：')).map(([key]) => key)).toEqual([]);
  });

  it('names no person, work, publication, company, brand or trademark in the styles or their templates', () => {
    const named: string[] = [];
    for (const locale of LOCALES) {
      const own = (FORBIDDEN_BY_LOCALE[locale] ?? []).map((word) => [word, localWord(locale, word)] as const);
      for (const [key, text] of [...styleWords(locale), ...styledTemplateWords(locale)]) {
        for (const [word, pattern] of LATIN_PATTERNS) if (pattern.test(text)) named.push(`${locale} ${key}: ${word}`);
        for (const [word, pattern] of own) if (pattern.test(text)) named.push(`${locale} ${key}: ${word}`);
      }
    }
    expect(named).toEqual([]);
  });
});
