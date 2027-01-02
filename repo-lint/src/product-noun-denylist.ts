// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Second names for a glossary term, per catalog language (inner#2384): each
 * maps to the one name the glossary gives that term in that language. The
 * glossary itself is the design for inner#2384; one concept has one name on
 * screen, so any other name is reported.
 */
export const GLOSSARY_SYNONYMS: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([
  ["zh-CN", new Map([["拥有者", "所有者"], ["观察者", "查看者"], ["工作面", "空间"], ["网址标识", "网址名"]])],
  ["zh-TW", new Map([["觀察者", "檢視者"], ["工作面", "空間"], ["網址標識", "網址名稱"], ["創建者", "建立者"]])],
  ["ja", new Map([["ビューア", "閲覧者"], ["ビューワー", "閲覧者"], ["作業面", "スペース"], ["ハンドル", "スラッグ"], ["終了フレーム", "最後のフレーム"]])],
  ["ko", new Map([["핸들", "슬러그"], ["작성자", "생성자"], ["끝 프레임", "마지막 프레임"]])],
]);

/**
 * Multi-word names a translated catalog keeps whole: a model or a standard
 * named the same in every language, and the slug examples, which a slug's
 * rules keep in lower-case Latin letters, and the lyric section tag a lyrics
 * hint shows, which the music model reads in English. A name is listed here only when one
 * of its words is not kept on its own (Pro is also a membership tier, which is
 * translated).
 */
export const KEPT_ENGLISH_PHRASES: readonly string[] = ["Nano Banana Pro", "your-slug", "my-studio", "Global Privacy Control", "E = mc^2", "[Verse]", "Claude Code"];

/**
 * Read a list of words.
 * @param list - The words, apart by spaces or line breaks.
 * @returns The words.
 */
function words(list: string): ReadonlySet<string> {
  return new Set(list.trim().split(/\s+/));
}

/**
 * Words one language keeps that are not kept everywhere (inner#2466): loan
 * words it writes as English does and, in a language written in Latin
 * letters, words of its own that are spelled the same. Compared in any case;
 * a word none of that language's texts uses is reported.
 */
export const KEPT_SAME_WORDS: Readonly<Record<string, ReadonlySet<string>>> = {
  es: words(`
    actor angular animal anime arcade art audio audios aura auto avatar balance base beige belle byok bytes café cel central chat china city clip
    clips clones club collage color control cookies cover cursor describe digital diorama director dojo dolly donghua drama dramas drop editor
    editorial emoji era error escape exterior final flash flexible focal foley folk frontal gag general gesso gimbal gongbi gouache has horizontal
    hospital hotel idea indie instrumental interior jade jazz khz kung lena leo lin local logos look lookbook looks low macro magenta manga manual
    material metal mia min motion motor mozzarella musical natural neutral nordlys normal opening original panel pastel personal piano plan poly pop
    pose poses premium pro prompt real rectangular render retro reverb riff robot roles selfie sepia shen stop storyboard storyboards suspense synth
    tempo terminal textura total ultra unboxing vertical visible visual vlog web webcam xia zoom époque
  `),
  "pt-BR": words(`
    animal anime art aura auto ava avatar base belle byok bytes café canvas casual cel cents chat chef china cinema city clones compressor cookies
    cores cover crossfade cursor cyberpunk design designers desktop digital diorama dojo dolly donghua download downloads drama dramas drone drop
    editor editorial emoji endpoint era exterior extra festival final flash focal foley folk for frame frames frontal gesso gimbal gongbi horizontal
    hospital hotel impasto indie insight instrumental interface interior item jade jazz keyframe khz kung kyoto layout lena leo lin link links local
    login logline logos look lookbook looks loop macro manual material menu metal mia min motion motor musical natural neon nordlys normal nouveau
    offline online original pad pads panorama pastel pedestal performance pet piano pixels podcast pop pose poses premium prompt real refine remix
    render reverb revise riff selfie shading shen site spam spray status stop storyboard storyboards suspense synth template templates tempo terminal textura
    tilt timecodes total tour trailer trailers ultra unboxing upgrade upload uploads use vertical visual vlog vocal volume web webcam widescreen xia
    zoom époque
  `),
  de: words(`
    action admin agent airbrush also animation anime app apps arcade arm arrangement art asphalt asset assets audio audit aura auto ava avatar band bass
    beat beats beige belle bin bit block blockbuster board bridge browser bullet bus byok café camcorder cartoon cel cent challenge chaos chat chips
    city cliffhanger clip clips code collage comedy comic comics commerce computer cookies countdown cover creator credit credits cursor cyan
    cyberpunk definition design desktop detail details die diorama dojo donghua download downloads drama drop editor elegant element ellipse emoji
    emotion engine enterprise equalizer explosion falls fantasy fast film films filter finger fisheye fjord foley folk food form format frame frames
    gag genre gimbal gold gongbi gouache hall hand held hero hook hooks host house illustration impact impasto import indie inline inpainting
    instrument instrumental intro jazz keyframe keyframes khz kung kyoto layout lena leo lifestyle limit lin link links live livestream lobby logline
    logo logos look lookbook looks loop low magnet manga material media medium mesh meshes mia min minute model moderation moment montage moodboard
    motion motivation mozzarella name navigation neutral nordlys normal offline one online opening optional orange original out outdoor outfit outfits
    outro panel panels partner passage pause per person pink podcasts point poly pop pose position poster pro problem promo promoter prompt prompts
    region remix rendering rest retro rigging sci screenshot seed selfie sepia server set shading shanghai shen shot shots showroom silhouette
    situation sketch slot snapshot snapshots social sofa song songs spam sport spot stand standard start starter status stereo still stop storyboard
    storyboards studio studios stunt support system tab tabs take takes team tempera tempo terminal text time timecodes timeline timing tracking trailer
    transparent unboxing upgrade upload uploads url version video videos vignette vlog voiceover warm was web webcam will wind xia zoom époque
  `),
  fr: words(`
    accent accents action actions agent agents air album analyse angle angles animal animation animations anime annotation annotations anticipation apparent
    arcade arches arrangement arrive art articles audio audit aura auto avatar balance beat beats beige belle boss bowling bus byok cabaret café
    capture caricature cel cent centre cents change chaos charge chat chef city cliffhanger clip clips clone clones club code collaboration collage
    collision commerce commercial commission compact compensation composition compression concept conclusion confirmation contact conversation conversations
    cookies costume crayon cyan cyanotype cyberpunk date description descriptions design dialogue diorama direct direction directions distance
    document documents dojo donghua double drama dramas drone drop duel ellipse emoji escape exact explosion expressions expressive extension
    extensions extraction face fantasy film films final fisheye fjord flash folk format gag gain genre gesso glamour gongbi gouache grain grand guide
    harmonies horizontal house illustration image images impact impacts incorrect indie inspiration instant instruction instructions instrument
    instrumental instruments intense interface intro invitation invitations jade jazz khz kung kyoto lin local logline logos long look lookbook looks
    macro magazine main manga max menu message messages micro microphone min mini miniature minimal minute minutes mode moment moments montage motivation
    mozzarella musical narration navigation nocturne non normal note notes notification notifications nouveau obstacle obstacles opaque options orange
    orientation original outro pack packs page pages palette panorama passage pastel pause perspective photo photos piano pixels place plus podcast
    podcasts point points pop pores portrait pose poses position pro production promo prompt proportions propose prose public question questions ratio
    rectangle relief remix renaissance reportage riff robe robot rotation route sans saturation sauce scrimshaw section sections segment segments
    selfie service services session shanghai shen showroom signature silence silhouette silhouettes simple site situation six skis source sources
    spectacle sport stabilisation standard storyboard storyboards structure studio studios style styles suggestion support surface surfaces suspense
    suspension synth table tech tempera template templates temple tempo tension terminal texture textures timeline tokyo total train transcription
    transformation transition transitions transmission transparent tube type types ultra unique version versions vertical vibrance violence violet
    visible vlog volume web webcam xia zone zoom époque
  `),
  tr: words(`
    airbrush anime arcade art aura ava avatar belle bin bit bowling cel city cover cyberpunk deco diorama dojo dolly donghua drama drone emoji
    festival film foley folk gesso gimbal gongbi her house impasto indie khz kung kyoto lena lens leo limit lin logo lookbook low manga mat mesh metal
    mia mini minimal model modern modernist moodboard motion motor mozzarella neon nordlys normal not nouveau pad pan panel panorama pastel plan
    platform podcast poly pop poster premium pro program remix render retro reverb riff robot roman sans scrimshaw selfie serif set shen spot stereo stop
    storyboard synth tempera tempo tilt tokyo ultra video vlog web webcam xia zoom époque
  `),
};

/**
 * English words a translated catalog may keep, compared case-sensitively:
 * brand and software names, abbreviations a CJK screen writes in Latin
 * letters, file formats, keys, units and loanwords those screens use as is.
 * A word with a digit in it (4K, MP4, v3.0) is always kept, and so is a
 * single letter.
 */
export const KEPT_ENGLISH_WORDS: ReadonlySet<string> = new Set([
  "breatic", "Breatic", "Google", "OpenRouter", "Stripe", "Spotify", "YouTube", "Feishu", "EBU", "ATSC", "OpenAI", "HappyWan", "Suno", "Codex", "Prime", "Finder", "Windows", "Word", "Markdown", "LaTeX",
  "AI", "API", "SSO", "HDR", "SDR", "PBR", "UV", "MV", "DV", "VR", "POV", "BGM", "TV", "OK", "SNS", "EC", "SF", "OP", "DEV",
  "PNG", "JPEG", "JPG", "WebP", "GIF", "SVG", "MP3", "WAV", "MOV", "WebM", "GLB", "GLTF", "glTF", "OBJ", "ZIP", "zip", "PDF", "CSV", "JSON", "HTML", "URL", "TXT", "docx", "bin",
  "KB", "MB", "GB", "KiB", "MiB", "GiB", "px", "ms", "fps", "dB", "dBTP", "LUFS", "UTC",
  "Ctrl", "Cmd", "Shift", "Alt", "Option", "Enter", "Esc", "Tab", "Delete", "Backspace",
  "logo", "Logo", "vlog", "App", "Cookie", "cookie", "Podcast", "um",
]);
