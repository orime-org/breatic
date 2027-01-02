// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Product guide tool — how the user operates our product (#260).
 *
 * The one place that says where to click. The model cannot see the user's
 * screen, and before this it guessed. Two kinds of fact live here:
 *
 * - What a rule the canvas enforces already says is read off that rule --
 *   which nodes generate, what connects into what -- so it moves with it.
 * - Every control with words on it is named by the message the user's screen
 *   shows, in the locale the request pinned. Each message id is spelled out in
 *   the call itself, which is the form the missing-key check reads.
 *
 * The rest -- gestures, positions, icon-only controls, shortcuts -- is written
 * here and moves when the interface moves, the way a help page does.
 */
import { tool, type Tool } from "ai";
import { z } from "zod";

import { env, getAgentConfig, getMiniToolsConfig, getNodeTaskConfig, getSceneConfig } from "@breatic/core";
import {
  AGENT_INSTRUCTIONS_MAX_CHARS,
  AGENT_ROLE_PROMPT_MAX_CHARS,
  CHAT_MESSAGE_MAX_CHARS,
  MAX_SPACES_PER_PROJECT,
  POSE_MAX_FIGURES,
  SCENE_LOOK_MAX_PARTS,
  SCENE_POSE_MAX_KEYS,
  TIMELINE_MAX_GAIN,
  AUDIO_GENERATION_MODES,
  IMAGE_GENERATION_MODES,
  INTERFACE_LOCALES,
  VIDEO_GENERATION_MODES,
  canConnect,
  canGenerate,
  directionOf,
  getActiveLocale,
  modelValueName,
  t,
  templateGoalsFor,
  type GenerationNodeType,
  type GenerationTemplate,
  type NodeType,
} from "@breatic/shared";
import { miniToolsFor, type MiniToolMedium } from "@breatic/shared/mini-tools";
import { eraseModelLimits } from "@domain/mini-tool/tracking-range.js";
import { getFullModelConfig } from "@domain/model-catalog/model-catalog.js";
import { retakeLimits } from "@domain/mini-tool/retake-admission.js";

/**
 * The guide's sections, grouped by where in the product they apply, each
 * with when to read it. The tool's description carries this index so a call
 * names only the sections it needs (#1361); `product-guide-sections.test.ts`
 * holds it to the headings the guide renders.
 */
const INDEX: readonly { group: string; sections: readonly (readonly [name: string, when: string])[] }[] = [
  {
    group: "Everywhere in a Project",
    sections: [
      ["The top bar", "the project name, members, sharing, credits, the bell and the account menu"],
      ["Spaces", "space tabs, the spaces list, making, renaming, closing and deleting a space"],
      ["The chat panel", "this chat: sending, attaching, mentions, past conversations, how a reply shows"],
      ["Local Agents", "Agents that Claude Code, Codex and other programs run on the user's own computer: making one, choosing the program, its folder and what it may touch"],
      ["When something is wrong", "a banner, notice or error on screen, and what to do about it"],
    ],
  },
  {
    group: "Canvas",
    sections: [
      ["Making nodes", "adding nodes to a canvas"],
      ["Filling a node", "putting text, pictures, video or sound into a node"],
      ["Node menus", "a node's right-click menu and toolbar, the menus for a group or several nodes, looking around a VR image and saving views of it, and annotating a picture, video or sound and mentioning members there"],
      ["Recording sound", "recording from the microphone into a sound node, and what to do when the microphone cannot be used"],
      ["Pose images", "posing people and animals into a picture that pictures and videos then follow"],
      ["Notes", "sticky notes on the canvas, and mentioning members in them"],
      ["Moving around the canvas", "panning, zooming, tidying up the whole canvas, selecting, copying and pasting"],
      ["Generating", "running a generation, tasks on a node, multi-shot"],
      ["Inside the generation panel", "the panel's mode, model, prompt and settings for each media"],
      ["Source slots", "filling a model's source slots on screen"],
      ["Connections", "wiring nodes together"],
      ["Mini-tools", "the tools on a picture, video or sound node"],
      ["Video mini-tools", "the panels of the video tools (extracting frames, splitting, erasing, expanding, removing the background, lip sync and transitions), their saved settings and waiting for a video to be prepared"],
      ["Mentions", "mentioning nodes in a prompt"],
      ["Groups and undo", "groups, locking and undo"],
      ["Proposal cards", "placing a canvas proposal from this chat and what to do once it lands"],
    ],
  },
  {
    group: "Document",
    sections: [
      ["Document spaces", "writing, formatting, pasting and media in a document"],
      ["Document formulas", "typing, inserting and editing LaTeX formulas in a document"],
      ["Document comments", "leaving, answering, resolving and deleting comments in a document, and mentioning members in them"],
      ["Document columns", "putting lines side by side in columns, resizing and leaving columns"],
      ["Document proposal cards", "applying a comment, rewrite or insert proposed in this chat"],
      ["Document snapshots", "saving, previewing, comparing, restoring, renaming and deleting snapshots of a document"],
      ["Document opening files", "opening a PDF, Word, Markdown, TXT or HTML file into a document, at the end or over the whole body"],
      ["Document setting cards", "extracting characters, scenes and props from a whole document into setting cards at the end of that document or another one, editing them, the Project's style settings and each card's generation prompt"],
    ],
  },
  { group: "Timeline", sections: [["Timeline spaces", "adding videos, pictures, sounds, texts and copies of web animations made in Motion to a timeline and arranging them"]] },
  { group: "Motion", sections: [["Motion spaces", "working in a Motion Space a Project already has: making, modifying and exporting web animations, annotating them and putting their videos on a canvas"]] },
  { group: "3D", sections: [["3D spaces", "importing and generating models and their proposal card, objects, transforms, locks, the view and the viewfinder that sends a still to the Agent, a Canvas or the clipboard, and the director console's cameras, lights and ambient light in a 3D space"],
    ["3D appearance", "changing each part of a 3D object: colour, finish presets, gloss, metallic, opacity, transmission, glow, images and their tiling, and resetting"]] },
];

/** Every section name the index lists. */
const SECTION_NAMES: readonly string[] = INDEX.flatMap(({ sections }) => sections.map(([name]) => name));

/** Who the agent is talking to, which every answer from the guide assumes. */
const PREAMBLE = "You are talking to someone who can edit this project: people who can only view it do not get this chat.";

const inputSchema = z
  .object({
    sections: z
      .array(z.string().min(1))
      .min(1)
      .describe("The names of the sections to read, as the index lists them"),
  })
  .strict();

/** The node types a user can create, in the order the create menus list them. */
export const CREATABLE = ["text", "image", "audio", "video"] as const satisfies readonly NodeType[];

type Creatable = (typeof CREATABLE)[number];

/**
 * What a posted annotation shows until collab has written it (inner#2291 design 7.1), said of one kind of annotation.
 * @param what - What is posted, as the section names it: "A note, reply or rewrite", "A comment or reply".
 * @param where - Where it shows meanwhile.
 * @returns The sentences.
 * @throws {never} Never.
 */
function postedShows(what: string, where: string): string {
  return `${what} you post shows ${where} as ${quoted(t("annotationSend.sending"))}, to you alone, until it is written, and you can ` +
    `write the next one at once. One that cannot be written stays there as ${quoted(t("annotationSend.failed"))} with ` +
    `${quoted(t("annotationSend.retry"))}, which sends it again without writing it twice, and ${quoted(t("annotationSend.discard"))}, which drops it. `;
}

/**
 * How @ mentions a member and whom an annotation's notices reach (inner#2342), said of one kind of annotation, as
 * the notice rules in `annotation-notices.service.ts` and web `notice-recipients.ts` decide them.
 * @param where - The boxes that offer @, as the section names them.
 * @param thing - What the annotation is called where it is described: a note, a comment.
 * @param rewritable - Whether its words can be rewritten after posting.
 * @returns The sentences.
 * @throws {never} Never.
 */
function mentionsReach(where: string, thing: string, rewritable: boolean): string {
  return `Typing @ in ${where} lists the Project's members, Viewers included, and typing on narrows the list by name; ` +
    `picking one puts @ and their name in the words. Once the ${thing} or reply is posted, each Project member it ` +
    "mentions gets a notice in their bell, the writer excepted" +
    (rewritable ? "; rewriting it tells only those newly mentioned. " : ". ") +
    `Whoever wrote the ${thing}, replied to it or was mentioned in it is told in their bell of every reply someone ` +
    "else posts later, once each: someone that reply mentions gets only the mention. ";
}

/**
 * How an Editor or the Owner hands an annotation to one of their own Agents (inner#2413), said of one kind of
 * annotation.
 * @param entry - Where the entry is, as the section names it.
 * @param thing - What the annotation is called where it is described: a note, a comment.
 * @param column - What picking an Agent does with the Agent column, where that is not plain to see.
 * @returns The sentences.
 * @throws {never} Never.
 */
function assignsToAgent(entry: string, thing: string, column = "opens the Agent column on that Agent"): string {
  const sampleAgent = "Scout";
  return `An Editor or the Owner sees ${entry}, ${quoted(t("annotation.assign.entry"))}, on a ${thing} that is not resolved or ` +
    `locked; it lists their own Agents under ${quoted(t("annotation.assign.menuTitle"))} (${quoted(t("annotation.assign.loading"))} ` +
    `while the list loads), each with its picture, name and role. Picking one ${column} and sends ` +
    `it ${quoted(t("annotation.assign.instruction"))} as the user's own message, with the ${thing} attached (its Space, ` +
    "what it is on and every comment with its writer); whatever was being typed to that Agent stays in its box, and a message " +
    "sent while the Agent is still answering waits in its queue as any other. Once the message is taken, the user's reply " +
    `${quoted(t("annotation.assign.assignedReply", { name: sampleAgent }))} appears on the ${thing}, naming the Agent (here Scout), and when ` +
    `the Agent's turn ends normally a second reply, ${quoted(t("annotation.assign.finishedReply", { name: sampleAgent }))}; a turn that ` +
    "fails, is stopped or is cut off adds nothing. The finished reply is written by the user's page, so with the page closed it " +
    "is written once they are back on that Agent. Clicking the attached annotation in the sent message opens it. ";
}

/**
 * A side's name at the start of a sentence.
 * @param side - The side.
 * @returns It, capitalised.
 */
function sentenceStart(side: string): string {
  return side.charAt(0).toUpperCase() + side.slice(1);
}

/**
 * A message as the user's screen shows it, quoted.
 * @param message - The message, already translated.
 * @returns The message between double quotes.
 */
function quoted(message: string): string {
  return `"${message}"`;
}

/** Each generation mode's name, read with its message id spelled out (inner#2384). */
const MODE_NAMES: Readonly<Record<string, () => string>> = {
  t2i: () => t("canvas.generatePanel.mode.t2i"),
  i2i: () => t("canvas.generatePanel.mode.i2i"),
  panorama: () => t("canvas.generatePanel.mode.panorama"),
  t2v: () => t("canvas.generatePanel.mode.t2v"),
  i2v: () => t("canvas.generatePanel.mode.i2v"),
  first_last: () => t("canvas.generatePanel.mode.first_last"),
  animate: () => t("canvas.generatePanel.mode.animate"),
  ref: () => t("canvas.generatePanel.mode.ref"),
  talking_head: () => t("canvas.generatePanel.mode.talking_head"),
  tts: () => t("canvas.generatePanel.mode.tts"),
  voice_clone: () => t("canvas.generatePanel.mode.voice_clone"),
  sfx: () => t("canvas.generatePanel.mode.sfx"),
  t2m: () => t("canvas.generatePanel.mode.t2m"),
  a2m: () => t("canvas.generatePanel.mode.a2m"),
  t23d: () => t("canvas.generatePanel.mode.t23d"),
  i23d: () => t("canvas.generatePanel.mode.i23d"),
};

/**
 * A generation mode as its picker names it, in the user's interface language.
 * @param mode - The mode code.
 * @returns The quoted name.
 * @throws {Error} When the mode has no name here.
 */
function modeName(mode: string): string {
  const name = MODE_NAMES[mode];
  if (name === undefined) throw new Error(`the guide has no name for mode ${mode}`);
  return quoted(name());
}

/**
 * How the generation panel opens, for each section that works inside it: sections are read alone, and a reply built
 * on one that leaves this out starts inside a panel the user has not opened (inner#2317).
 * @returns The sentence.
 * @throws {never} Never.
 */
function opensGenerationPanel(): string {
  return `The generation panel opens just below a picture, video or sound node: right-click the node and choose ` +
    `${quoted(t("canvas.nodeMenu.generate"))}, or click it so that it is the only node selected, unless ` +
    `${quoted(t("canvas.shortcuts.generateBelow"))} is off in the canvas's shortcuts list. `;
}

/**
 * How many segments one split run makes in this deployment.
 * @returns The clause with its leading separator, empty where the deployment offers no split.
 * @throws {Error} When `config/mini-tools.yaml` cannot be read.
 */
function splitLimit(): string {
  const split = getMiniToolsConfig().executions["video.split"];
  return split === undefined ? "" : `; one run makes up to ${String(split.max_outputs)} segments, and with more the panel says the limit in red and the upward-arrow button says it instead of running`;
}

/**
 * The erase range the deployment's model takes, opening the sentence about the marked frame.
 * @returns The opening, up to the word before "frame".
 * @throws {Error} When `config/mini-tools.yaml` cannot be read.
 */
function eraseRange(): string {
  const erase = getMiniToolsConfig().executions["video.erase"];
  const limits = erase === undefined ? null : eraseModelLimits(erase.model);
  return limits === null ? "The" : `${quoted(t("canvas.miniTool.video.erase.label"))} takes a range of ${String(limits.minSeconds)}–${String(limits.maxSeconds)} s, and the`;
}

/**
 * The paragraph on segment retake (inner#2262), its span and picture limits read from this deployment.
 * @returns The paragraph, empty where the deployment offers no retake.
 * @throws {Error} When `config/mini-tools.yaml` or the model catalog cannot be read.
 */
function retakeParagraph(): string {
  const retake = getMiniToolsConfig().executions["video.retake"];
  const limits = retake === undefined ? null : retakeLimits(retake.model);
  if (limits === null) return "";
  return `In ${quoted(t("canvas.miniTool.video.retake.label"))}, the range is set on the time strip as in erase; it takes a range of ` +
    `${String(limits.minSeconds)}–${String(limits.maxSeconds)} s and the bars stop there, and it opens on ${String(limits.defaultSeconds)} s from the player cursor. ` +
    "Write in the text box what happens in that range, then press the upward-arrow button: only the range is made again from the prompt, " +
    "the rest of the video and its sound stay as they were, and the result is a new video node beside the original, as long and as large as it. " +
    "The new part starts from the frame just before the range and ends on the frame just after it, so the picture joins at both ends, " +
    "and its brightness and colour at the ends are matched to the original; when the range runs to the end of the video, the prompt decides how it ends. " +
    "When the picture moves fast, motion can slow slightly as it enters the range; a range that starts at the first frame keeps that frame as it was; " +
    "the new part is made at 24 frames a second, so in a faster video some of its frames repeat. " +
    "The upward-arrow button stays unavailable, with a toast saying why, while the prompt is empty, while the video is shorter than the shortest range, " +
    `or while the picture's width is not ${String(limits.minAspect)}–${String(limits.maxAspect)} times its height; it does not work on a video with transparency either. ` +
    "On a video shorter than the shortest range, the range covers the whole video and its bars and time boxes cannot be changed. " +
    "A request the model refuses says so on the output node's task row, in the model's own words when it gave any; change the range or the prompt and run it again. " +
    "When the model fails to generate the range, the row says so, with the model's words when it gave any; run it again.";
}

/**
 * The source duration and output size video expansion takes in this deployment.
 * @returns The clause, empty where the deployment offers no expansion.
 * @throws {Error} When `config/mini-tools.yaml` cannot be read.
 */
function expandLimits(): string {
  const expand = getMiniToolsConfig().executions["video.expand"];
  return expand === undefined
    ? ""
    : `; it takes videos up to ${String(expand.max_duration_seconds)} s, and the expanded video's long side can be at most ${String(expand.max_target_side)} px`;
}

/**
 * How many people and dialogue rows one lip-sync run takes in this deployment.
 * @returns The sentence with its trailing space, empty where the deployment offers no lip-sync.
 * @throws {Error} When `config/mini-tools.yaml` cannot be read.
 */
function lipSyncLimits(): string {
  const lipSync = getMiniToolsConfig().executions["video.lip-sync"];
  return lipSync === undefined ? "" : `A run takes up to ${String(lipSync.max_people)} people and ${String(lipSync.max_dialogues)} dialogue rows. `;
}

/**
 * Where pasted content lands in the document, one sentence per rule. Each id
 * has a paste beside the same sentence in the web examples
 * (`packages/web/src/spaces/document/__tests__/document-paste-guide.test.ts`),
 * which the guide test holds to these sentences word for word.
 * @returns Each rule's id and sentence, in the order the guide states them.
 */
export function documentPasteRules(): { id: string; sentence: string }[] {
  return [
    { id: "document.paste.splitsLine", sentence: "Content splits a line at the caret;" },
    {
      id: "document.paste.emptyLine",
      sentence:
        "on an empty line, content ending in a picture, video or audio lands above it and leaves the line for the " +
        "caret, and content ending in words takes the line.",
    },
    {
      id: "document.paste.canvas",
      sentence:
        "Nodes copied on the canvas and a picture copied in this chat paste the same way: each text node's lines " +
        "become paragraphs with their original words, and each picture, video or audio carries the node's name as " +
        "its caption, in reading order from the canvas.",
    },
    {
      id: "document.paste.cellBlocks",
      sentence: "Inside a table cell, ordinary content keeps its block types and media stay in the cell.",
    },
    {
      id: "document.paste.cellTable",
      sentence: "A single pasted table fills cells once from the target cell, growing the table when needed;",
    },
    {
      id: "document.paste.cellRefused",
      sentence:
        "a table mixed with other content, or more than one table, is refused with " +
        `${quoted(t("spaces.document.paste.unsupportedInCell"))}.`,
    },
    { id: "document.paste.cellSelection", sentence: "A cell selection receives a copy of ordinary content in each cell." },
    {
      id: "document.paste.codeBlock",
      sentence:
        "In a code block, plain text is inserted verbatim; web text goes into the code and its media beside the " +
        "code block, while canvas content carrying media lands together beside it.",
    },
  ];
}

/**
 * The name a node type goes by in the create menus, quoted.
 * @param type - A creatable node type.
 * @returns Its menu label, quoted.
 */
function typeLabel(type: Creatable): string {
  switch (type) {
    case "text":
      return quoted(t("canvas.handle.nodeText"));
    case "image":
      return quoted(t("canvas.handle.nodeImage"));
    case "audio":
      return quoted(t("canvas.handle.nodeAudio"));
    case "video":
      return quoted(t("canvas.handle.nodeVideo"));
  }
}

/**
 * The line naming the node types that generate.
 * @returns One sentence listing them.
 */
function generatingLine(): string {
  return `Nodes that generate: ${CREATABLE.filter((type) => canGenerate(type)).map(typeLabel).join(", ")}.`;
}

/**
 * Where the generate row is left off the menu, read off the same rule.
 * @returns A parenthetical naming the node types that do not generate, or nothing when all do.
 */
function generateNotOffered(): string {
  const idle = CREATABLE.filter((type) => !canGenerate(type)).map(typeLabel);
  return idle.length === 0 ? "" : ` (not on ${idle.join(", ")})`;
}

/**
 * What may connect into each node type, one line per target.
 * @returns The lines, each naming a target and its allowed sources.
 */
function connectionLines(): string[] {
  return CREATABLE.map((target) => {
    const from = CREATABLE.filter((source) => canConnect(source, target));
    return `- into ${typeLabel(target)}: ${from.map(typeLabel).join(", ")}`;
  });
}

/** How the guide names the media a tool's node holds. */
const MINI_TOOL_SOURCES: readonly [MiniToolMedium, string][] = [
  ["image", "Picture"],
  ["video", "Video"],
  ["audio", "Sound"],
];

/** What the list adds to a tool that runs in the media container. */
const BILLED_BY_RUN_TIME = "billed by how long it runs";

/**
 * The Mini-tools list, read off the registry: each tool by the name its menu
 * row shows, what it is for, and for the ones run in the media container,
 * that they are billed by run time.
 * @returns One line per kind of node, then one per tool.
 */
function miniToolLines(): string[] {
  return MINI_TOOL_SOURCES.flatMap(([source, name]) => [
    `- ${name}:`,
    ...miniToolsFor(source).map(
      (tool) =>
        `  - ${quoted(t(tool.labelKey))}: ${tool.guide}${tool.run.kind === "container" ? ` (${BILLED_BY_RUN_TIME})` : ""}.`,
    ),
  ]);
}

/** Joins a list the way an English sentence does: "a, b, and c". */
const ALL_OF = new Intl.ListFormat("en", { type: "conjunction" });

/**
 * One node type's template menu, read off the registry: each goal the menu
 * lists and the templates it holds, by the names and lines the rows show; a
 * goal holding one template is that template itself, so it shows only its line.
 * The registry's own copy check holds every one of these ids against every
 * locale, as it does a mini-tool's name.
 * @param type - The generate node type.
 * @param node - How the guide names that node.
 * @returns One sentence.
 * @throws {never} Never.
 */
function templateMenuLine(type: GenerationNodeType, node: string): string {
  const goals = templateGoalsFor(type);
  if (goals.length === 0) return `${node} shows ${quoted(t("canvas.template.empty"))}.`;
  const rows = goals.map(({ goal, templates }) => {
    const name = quoted(t(`canvas.template.goal.${goal}`));
    /**
     * A template's line, as its row or its goal's row shows it.
     * @param template - The template.
     * @returns The quoted line.
     */
    const line = (template: GenerationTemplate): string => quoted(t(`canvas.template.${template.id}.description`));
    const [only] = templates;
    if (templates.length === 1 && only !== undefined) return `${name} (${line(only)})`;
    const named = templates.map((template) => `${quoted(t(`canvas.template.${template.id}.name`))} (${line(template)})`);
    return `${name}, holding ${ALL_OF.format(named)}`;
  });
  return `${node} lists ${rows.join("; then ")}.`;
}

/**
 * The guide, in the locale the current request pinned.
 *
 * Every quoted name is text the user's screen shows: a menu row, words on a
 * button, or a tooltip that appears on hover. A control whose name lives only
 * in its accessible label is described by how it looks.
 * @returns Every section of the guide; a call reads only the sections it names (`readSections`).
 */
export function renderProductGuide(): string {
  // Read here, when the guide is rendered, so the cap said is the one served.
  const joinCap = getMiniToolsConfig().join_max_clips;
  const poseCap = POSE_MAX_FIGURES;
  const sampleProgram = "Claude Code";
  // The transition type that is no transition, as its menu names it (inner#2384).
  const cut = quoted(t("canvas.miniTool.videoUI.transitionCut"));
  // The lip-sync tool's duration modes as its pill names them, in its order (inner#2384).
  const syncModes = [
    quoted(t("canvas.miniTool.video.lip-sync.syncMode.cut_off")),
    quoted(t("canvas.miniTool.video.lip-sync.syncMode.silence")),
    quoted(t("canvas.miniTool.video.lip-sync.syncMode.loop")),
    quoted(t("canvas.miniTool.video.lip-sync.syncMode.bounce")),
    quoted(t("canvas.miniTool.video.lip-sync.syncMode.remap")),
  ];
  // Where a line starts and ends in the user's language: the interface around the canvas, the players and the 3D view is
  // laid out that way, while those run left to right in every language and keep the plain words. What hangs above a card
  // on the canvas follows the interface too: its name at the start, its size, draft badge and full-screen button at the end.
  const [start, end] = directionOf(getActiveLocale()) === "rtl" ? ["right", "left"] : ["left", "right"];
  // How long a draft can be finished, as the badge counts it.
  const draftDays = getNodeTaskConfig().draft_valid_days;
  // The video models with the draft switch and the resolutions each one's final offers, read from the catalog (inner#2425).
  const { draftModels, finalResolutions } = draftsInCatalog();
  // The sample canvas and node a proposal on existing nodes is described with (inner#2039).
  const sampleCanvas = "Board";
  const sampleNode = "Hero";
  const sampleFinal = "Kling 4.5 Preview";
  const sampleSource = "Sketch";
  const sampleConflict = t("chat.proposal.conflict.changed", { name: sampleNode });
  // The sample address the box shown after another window signs in names (inner#2399).
  const sampleAddress = "name@example.com";
  return [
    "## The top bar",
    `${sentenceStart(start)} to ${end}: the brand mark, which opens our website in a new tab; an arrow with the word ${quoted(t("glossary.studio"))}, which ` +
      `goes back to the studio; the project's name, which the project's ${quoted(t("role.owner"))} or the studio's admin renames by ` +
      "double-clicking it (Enter or clicking away saves, Esc or an empty name keeps the old one); and the user's role, " +
      `${quoted(t("role.owner"))} or ${quoted(t("role.editor"))}.`,
    `On the ${end}: the members' pictures with a small arrow, which open ` +
      `${quoted(t("members.popover.title"))}. Each member's row says ${quoted(t("members.popover.online"))} or ` +
      `${quoted(t("members.popover.offline"))}. Every role can follow another member who is online: pressing ` +
      `${quoted(t("members.popover.follow"))} on their row takes the user to the Space they have in front, and on ` +
      "to each Space they switch to; on a canvas or in a document the user's view also moves with theirs as they " +
      "pan, zoom or scroll, while in a 3D or Timeline Space only the Space follows. While following, a bar in that member's colour " +
      `across the top of the Space area reads ${quoted(t("members.follow.bar"))}, {name} being that member's name, ` +
      `with ${quoted(t("members.follow.stop"))}, the Space area is outlined in the same colour, and their row shows ` +
      `${quoted(t("members.popover.unfollow"))}. Following ends when the user presses either of those; when the user ` +
      `moves the view themselves (${quoted(t("members.follow.stoppedViewport"))}) or switches Space themselves ` +
      `(${quoted(t("members.follow.stoppedSpace"))}); when that member goes offline or leaves the project ` +
      `(${quoted(t("members.follow.stoppedOffline"))}); or when that member starts following someone ` +
      `(${quoted(t("members.follow.stoppedLeaderFollows"))}, or ` +
      `${quoted(t("members.follow.stoppedLeaderFollowsYou"))} when that someone is the user). Pressing ` +
      `${quoted(t("members.popover.follow"))} on someone else switches straight to them. Following is one level ` +
      "deep: a member who is following someone cannot be followed. Their " +
      `${quoted(t("members.popover.follow"))} is dimmed, and pressing it only says whom they follow ` +
      `(${quoted(t("members.follow.busy"))}, or ${quoted(t("members.follow.busyYou"))}). ` +
      "For an Editor, a Commenter or a Viewer that list ends with " +
      `${quoted(t("project.leave.action"))}, which asks to confirm first, with ` +
      `${quoted(t("project.leave.confirm"))}; once they leave they are taken back to their recent projects and can ` +
      "no longer open the project. A member of the project's studio also finds it on the project's card in " +
      "the studio. The Owner has to " +
      "transfer the project to someone else before leaving, and nobody can leave an archived project. " +
      `For the Owner the list ends with ${quoted(t("members.popover.manage"))}, which opens ` +
      `${quoted(t("members.modal.title"))}. There each ` +
      "member's row has a list to change their role to " +
      `${quoted(t("role.editor"))}, ${quoted(t("role.commenter"))} or ${quoted(t("role.viewer"))}, and ` +
      `${quoted(t("members.modal.remove"))}, which asks ${quoted(t("members.modal.removeConfirmTitle"))} first. ` +
      "What each role may do: the Owner changes everything and also manages the members and the project; an Editor changes everything " +
      "in the project; a Commenter sees everything and writes annotations and comments, and changes nothing else; a Viewer only looks. " +
      `The Owner's own row cannot be changed, and ${quoted(t("members.modal.ownerNote"))} sits beside the ` +
      `list's heading. Below the list, ${quoted(t("members.modal.transferTitle"))} has ` +
      `${quoted(t("members.modal.transferButton"))}: pick a member from ` +
      `${quoted(t("members.modal.transferSelectPlaceholder"))} and press ` +
      `${quoted(t("members.modal.transferSend"))}. Only a member who is also a member of the project's studio, ` +
      `not a guest there, can be picked; with none, it says ${quoted(t("members.modal.transferNoCandidates"))} A ` +
      "project in a personal studio cannot be transferred, since a personal studio takes no other members. " +
      "Nothing changes until that member accepts: then they become the Owner and the user becomes an Editor. " +
      "Until then the section says it is waiting for them, shows how long the request has left, such as " +
      `${quoted(t("notifications.expiresLabel.days", { count: 6 }))}, and offers ` +
      `${quoted(t("members.modal.transferWithdraw"))}; once it reads ` +
      `${quoted(t("notifications.expiresLabel.expired"))} it can no longer be accepted. Then a globe with the ` +
      `current language, which lists the ${INTERFACE_LOCALES.length} languages; an icon for the theme, which offers ` +
      `${quoted(t("preferences.themeMode.light"))}, ${quoted(t("preferences.themeMode.dark"))} and ` +
      `${quoted(t("preferences.themeMode.system"))}; and a star with the credits left in the studio this ` +
      "project belongs to, which everyone generating here draws on, less what generations, readings and tools still running hold " +
      "until they are charged (a grey bar while it loads, a dash when it " +
      "cannot be loaded); topping up is not done here. For the project's Owner and the studio's admin it is a button that " +
      "opens this project's usage: the storage it takes up, the credits it used over " +
      `${quoted(t("usage.range30d"))}, ${quoted(t("usage.range90d"))} or ${quoted(t("usage.rangeAll"))} with a chart, and how much each person used; ` +
      `the same opens from ${quoted(t("studio.container.card.usage"))} in the menu on the project's card on the studio page. The Owner also has a ` +
      "person icon with a plus, which opens " +
      `${quoted(t("share.inviteSection"))}: a box ${quoted(t("share.invitePlaceholder"))} with ` +
      `${quoted(t("share.role.edit"))}, ${quoted(t("share.role.comment"))} or ${quoted(t("share.role.view"))} beside it, and under it every member of the ` +
      "studio this project belongs to, with their name and email. Clicking a member ticks or unticks them, and several " +
      "can be ticked to invite them together. Someone already on the project is marked as already in the project with " +
      `their role, and someone already invited shows ` +
      `${quoted(t("share.alreadyInvited"))}; neither can be ticked, and revoking an invitation makes that person tickable again. ` +
      `Typing in the box narrows the list by name or email, showing ${quoted(t("share.noMatch"))} when nobody matches; a ` +
      `studio with nobody else in it shows ${quoted(t("share.noOtherMembers"))}. To invite someone outside the studio, type ` +
      "their full address: a row inviting that address appears on top, with an envelope where a member's picture would " +
      "be, and the button sends to it whether or not its row is ticked. The button sits under the list and stays at the " +
      "bottom edge of the popover while a long list scrolls; it reads " +
      `${quoted(t("share.inviteButton"))}, or ${quoted(t("share.inviteButtonCount", { count: 2 }))} with the number of people ` +
      `it will invite; pressing it with only text that is not an address shows ${quoted(t("share.invalidEmail"))} ` +
      "When every invitation goes out the popover closes; when some are refused it stays open, the refused people stay " +
      "ticked with the reason under their row, and the others are sent. " +
      "Someone who already has an account receives an invitation in their bell and, when email is enabled, " +
      "by email. An unregistered address receives an email linking to registration; after that same address " +
      "is verified, its invitations appear in the new account's bell. Registration from the email pre-fills " +
      "the address and leads to the invitation's decision page. Neither path adds a member until they accept. " +
      "Below the form, " +
      `${quoted(t("share.pendingTitle"))} lists outstanding invitations: a registered person's name and email ` +
      "with a role and an awaiting-response badge, or an unregistered address, shown with an envelope, with its role and " +
      `${quoted(t("share.awaitingSignup"))}. Each row has ${quoted(t("share.revoke"))}, which withdraws ` +
      "that invitation. Hover the recipient identity or focus it with Tab to read the full email address; " +
      "Tab then reaches that row's withdraw button. The list disappears when no invitations remain. Email invitations expire after " +
      "seven days; verification starts a fresh seven-day period for acceptance. Revocation or project " +
      "archival prevents an outstanding email invitation from becoming an account invitation. " +
      "With email disabled an unregistered address is refused with " +
      `${quoted(t("server.project.email_not_registered_no_mail"))} A delivery failure says ` +
      `${quoted(t("server.project.invite_mail_failed"))} Other refusals include ` +
      `${quoted(t("server.project.already_member"))} or ` +
      `${quoted(t("server.project.already_invited"))} When the project already has as many collaborators as the plan of the ` +
      `studio's admin allows, ${quoted(t("membership.limit.projectMembers"))} with that number stands in place of the box, the list ` +
      "and the button, and the outstanding invitations stay below. If the last seat goes while the popover is open, pressing " +
      "the button opens a dialog saying so, and those people stay ticked with nothing under their row. Where the deployment takes payments, the admin sees " +
      `${quoted(t("membership.action.upgrade"))} with it, which opens their membership over the page, or ` +
      `${quoted(t("membership.contactSales"))} on an enterprise agreement; anyone else is told ` +
      `${quoted(t("membership.limit.remedyAskAdmin"))} Next is a question-mark icon ` +
      `whose menu has ${quoted(t("chrome.help.manual"))}, which opens the user manual on the official website ` +
      `in a new tab; ${quoted(t("chrome.help.changelog"))}, which opens the localized product update history in a new tab; ` +
      `and ${quoted(t("chrome.help.contact"))}, which shows the support email address and starts an ` +
      "email to it; under a line, Discord, X, YouTube, Instagram and GitHub each open our account there in a new " +
      `tab, and ${quoted(t("chrome.help.feishuGroup"))} opens a new tab whose page starts Feishu to join our group. ` +
      "The Studio page has the same icon beside its bell. Last is a " +
      `bell, with a red dot while anything in it is unread, which opens ${quoted(t("notifications.title"))}. ` +
      "An item someone is waiting on, such as an invitation or a transfer, shows how long is left and " +
      `${quoted(t("notifications.openDecision"))}, which leaves this page for a page where it is answered; it ` +
      `goes once it is answered or runs out. Someone mentioning the user in an annotation, or replying to one ` +
      `the user wrote, replied to or was mentioned in, shows who and in which Space, the words written, and ` +
      `${quoted(t("notifications.openAnnotation"))}, which opens that Project and Space with the annotation open, ` +
      `even one marked resolved; ${quoted(t("annotation.mention.spaceGone"))}, ` +
      `${quoted(t("annotation.mention.threadGone"))} or, for a document comment, ` +
      `${quoted(t("annotation.mention.commentGone"))} says when it is gone, ` +
      `${quoted(t("annotation.mention.contentGone"))} when the words or media block a document comment was on were ` +
      `deleted (the comment comes back with them), and ${quoted(t("annotation.mention.earlierMedia"))} when the note is on a picture, video ` +
      `or sound its node no longer shows, where someone who can only view is told ` +
      `${quoted(t("annotation.mention.earlierMediaReadOnly"))}; opening one also takes it off the list. ` +
      `Any other item shows ${quoted(t("notifications.markRead"))}, which takes it off the list. While any item no one ` +
      `is waiting on is there, the header has ${quoted(t("notifications.markAllRead"))} beside the count, which takes ` +
      "all of those off at once, annotation notices included, and leaves the items someone is waiting on.",
    `When a new version of the site is out, ${quoted(t("project.update.title"))} opens by itself with ` +
      `${quoted(t("project.update.description"))} (${quoted(t("project.update.busy"))} while an upload runs) ` +
      `and asks whether to refresh now (${quoted(t("project.update.refresh"))}) or ` +
      `${quoted(t("project.update.later"))}. Its ${quoted(t("project.update.changelog"))} link opens the target version's ` +
      "update notes on the official website in a separate tab without refreshing or postponing this page; " +
      "when that deployment has no supported release version, the link opens the update history instead. " +
      `After ${quoted(t("project.update.later"))}, a ` +
      `${quoted(t("project.update.available"))} button with a blue dot stays on the ${end} and opens it again; the ` +
      "same version does not open by itself a second time in that tab. When something the user did fails because " +
      `the page is older than the site, ${quoted(t("app.staleRelease.title"))} opens; it cannot be closed, its ` +
      `only button is ${quoted(t("app.staleRelease.refresh"))}, and it says ` +
      `${quoted(t("app.staleRelease.description"))} ` +
      "Every window of a browser shares one sign-in, so when another window signs in or out, each open page " +
      "covers itself with a box that cannot be closed and sends nothing more until the user presses its only " +
      "button. When another window signed in as a different account, the box is " +
      `${quoted(t("app.accountSwitch.switched.title"))} and names that account's address: ` +
      `${quoted(t("app.accountSwitch.switched.description", { email: sampleAddress }))} ` +
      `Its ${quoted(t("app.accountSwitch.switched.action"))} reloads the page as that account. When the same ` +
      `account signed in again, the box is ${quoted(t("app.accountSwitch.reSignedIn.title"))}: ` +
      `${quoted(t("app.accountSwitch.reSignedIn.description"))} Its ` +
      `${quoted(t("app.accountSwitch.reSignedIn.action"))} reloads the page and keeps a message not yet sent to the ` +
      "Agent. When the browser signed out, or the sign-in ended on another device, the box is " +
      `${quoted(t("app.accountSwitch.ended.title"))}: ${quoted(t("app.accountSwitch.ended.description"))} Its ` +
      `${quoted(t("app.accountSwitch.ended.action"))} goes to the sign-in page and comes back to this page after.`,
    "",
    "## Spaces",
    "A project holds spaces; the ones open right now are tabs along the top. The first time a project is " +
      "opened in a browser only the newest space is open; after that the browser keeps the tabs the user had " +
      "open, even none. A space someone else makes, or one brought back, does not become a tab by itself: open " +
      `it from ${quoted(t("spaces.drawer.title"))}, which lists every space. Each tab shows a ` +
      "type icon and the " +
      `space's name, and hovering a tab shows its full name. A small spinning mark at the far ${start} means this ` +
      "browser currently knows of ongoing work in that space, including collaborator tasks reflected in its " +
      `current state; its tooltip also shows ${quoted(t("canvas.task.status.running"))}. ` +
      "The mark keeps updating while another space is shown. Click a tab to switch to it; switching back finds " +
      "a Canvas or Document as it was left: the same view, selection, open panels, unfinished text and caret. A 3D Space " +
      "retains its view, selection and personal editing history across switches; switching away closes its floating panels. A canvas " +
      "tab closed and opened again starts at the view it was closed on. Double-click the name " +
      "to rename it: Enter or clicking away saves, Esc or an empty name keeps the old one. A locked space shows a " +
      `small padlock after its name, and trying to rename it shows ${quoted(t("spaces.rename.locked"))} ` +
      "Locking a space only stops it being renamed or deleted; what is in it stays editable. Hovering a tab " +
      `also shows a small X at its ${end} end, which closes the tab; the space stays in the project. While this page ` +
      `is still sending an upload into that space, closing it shows ${quoted(t("canvas.close.operationInProgress"))} ` +
      "Drag a tab sideways to reorder the tabs. When the tabs do not fit, arrows at either end scroll them. Just " +
      `${end} of the tabs a crosshair button scrolls the current tab into view; it is greyed while that tab is ` +
      "already in view.",
    `To the ${end} of the tabs, past a thin divider, are three icon buttons. The first, a plus sign, opens ` +
      `${quoted(t("spaces.create.title"))}: pick the ${quoted(t("spaces.kind.canvas"))}, ${quoted(t("spaces.kind.document"))}, ` +
      `${quoted(t("spaces.kind.threeD"))} or ${quoted(t("spaces.kind.timeline"))} card (${quoted(t("spaces.kind.canvas"))} is selected when it opens). ` +
      `The four cards show an icon and name in one row that starts at the ${start} and scrolls sideways: a faded edge with an arrow button shows on a side that has more cards, ` +
      "and the mouse wheel scrolls the row. " +
      `Hovering them shows ${quoted(t("spaces.kind.canvasSub"))}, ` +
      `${quoted(t("spaces.kind.documentSub"))}, ${quoted(t("spaces.kind.threeDSub"))} and ${quoted(t("spaces.kind.timelineSub"))}, respectively. ` +
      `The ${quoted(t("spaces.kind.threeD"))} and ${quoted(t("spaces.kind.timeline"))} cards have a ${quoted(t("spaces.kind.developmentBadge"))} badge at their top ${end} to mark them as in development. ` +
      `Type a name under ${quoted(t("spaces.create.nameLabel"))} ` +
      "(a counter shows how many characters are left) and press " +
      `${quoted(t("spaces.create.submit"))}, which stays greyed until there is a name, or ` +
      `${quoted(t("spaces.create.cancel"))}. While it is made the page shows ` +
      `${quoted(t("project.space.loading.create"))}; the new space then opens as a tab. A project holds at most ` +
      `${MAX_SPACES_PER_PROJECT} spaces; at that many the plus sign is greyed, and hovering or pressing it says the ` +
      "limit is reached. Deleting a space makes room again.",
    "The second, three lines with the number of spaces beside them, opens " +
      `${quoted(t("spaces.drawer.title"))}: every space in the project, newest first, each with its type icon, ` +
      `name and when it was made; the space whose tab is showing now is marked ` +
      `${quoted(t("spaces.drawer.status.editing"))} at the ${end} of its row, and no other row is marked. Clicking a row opens that space as a tab. ` +
      `Hovering a row shows three dots at its ${end} end, which open a menu: ${quoted(t("spaces.drawer.action.view"))}, ` +
      `${quoted(t("spaces.drawer.action.rename"))}, ` +
      `${quoted(t("spaces.drawer.action.lock"))} (${quoted(t("spaces.drawer.action.unlock"))} on a locked space) and ` +
      `${quoted(t("spaces.drawer.action.delete"))}, which asks whether to delete the space by name, says the ` +
      `Owner can restore it (from ${quoted(t("activity.header"))}), with ` +
      `${quoted(t("common.cancel"))} and ${quoted(t("spaces.drawer.action.delete"))}. ` +
      `${quoted(t("spaces.drawer.action.delete"))} is greyed on a locked space, with ` +
      `${quoted(t("spaces.drawer.action.deleteLocked"))} written under it, and on the project's only space, with ` +
      `${quoted(t("spaces.drawer.action.deleteLastSpace"))}. ${quoted(t("spaces.drawer.action.view"))} does what ` +
      "clicking the row does: it opens the space as a tab, or switches to its tab if it already has one. " +
      `${quoted(t("spaces.drawer.action.rename"))} turns the name on that row into a box with the name selected; ` +
      "Enter or clicking elsewhere saves it and Esc leaves it as it was. On a locked space it is greyed, with " +
      `${quoted(t("spaces.drawer.action.renameLocked"))} written under it. A Commenter's or Viewer's menu has only ` +
      `${quoted(t("spaces.drawer.action.view"))}.`,
    `The third, a pulse line, opens ${quoted(t("activity.header"))}: the project's uploads, generations and ` +
      "changes to spaces and members, newest first. Each finished generation shows the credits it used, a star " +
      "with a number; one whose cost is still being billed shows the part known so far as a lower bound, " +
      `≥ and a number, with ${quoted(t("credits.billingPending"))} beside it, until the final amount replaces it; ` +
      "a failed one shows a red exclamation mark; picture, video and sound entries have a " +
      "thumbnail that shows a larger preview when hovered. The project's Owner sees " +
      `${quoted(t("activity.action.restore"))} on a deleted space's entry, which brings the space back into ` +
      `${quoted(t("spaces.drawer.title"))}, not as a tab: open it from there. Afterwards that entry shows ` +
      `${quoted(t("activity.action.restored"))}. When the project already holds ${MAX_SPACES_PER_PROJECT} spaces, ` +
      `${quoted(t("activity.action.restore"))} is greyed, and hovering or pressing it says so.`,
    `With every tab closed, the space area shows ${quoted(t("project.space.noActive"))}`,
    "",
    "## The chat panel",
    `This chat panel sits to the ${start} of whichever space is open. The first button at the far ${start} of the tab ` +
      "bar, a panel icon, hides or shows it; dragging the line between it and the space makes it wider or " +
      "narrower. Each conversation is an Agent of its own, with its own name, avatar, role and chat history, and " +
      "only the user who made it sees it; what the user's Agents remember about the Project is shared by all of " +
      "that user's Agents in it. A narrow column of round avatars runs down the panel's " +
      `${start} edge, one per Agent, in the order the user arranges. At its top a plus sign (hovering it shows ` +
      `${quoted(t("chat.agent.new"))}) opens the dialog of that name: a name, which can stay empty until the ` +
      `first message names the Agent; an avatar with a small pencil at its bottom ${end}, which dims on hover and ` +
      `shows ${quoted(t("chat.agent.avatar.change"))}, and opens the avatar choices when clicked; and a role, ` +
      "picked from six templates, two cards to a row, " +
      `${quoted(t("chat.agent.role.general"))}, ${quoted(t("chat.agent.role.screenwriter"))}, ` +
      `${quoted(t("chat.agent.role.director"))}, ${quoted(t("chat.agent.role.art_director"))}, ` +
      `${quoted(t("chat.agent.role.storyboard_artist"))} and ${quoted(t("chat.agent.role.character"))}, each card ` +
      "with a line on what that role is good at. " +
      `${quoted(t("chat.agent.role.character"))} makes the Agent the actor for one character in the user's work: ` +
      "the user writes the character's name into its text where it asks for it, and talks the part through with it. " +
      "Below the cards a box always shows the role's text: the picked template's full text in the interface " +
      "language, which the new Agent keeps as its own copy and which can be changed, added to or emptied before " +
      "creating. Someone who wants a role in their own words picks " +
      `${quoted(t("chat.agent.role.general"))} and rewrites the text. Picking another template shows its text, and ` +
      `what was typed under each template stays while the dialog is open. Above the box, beside ${quoted(t("chat.agent.roleEditor.content"))}, ` +
      `${quoted(t("chat.agent.roleEditor.restore"))} puts the picked template's text back; it is greyed while the box ` +
      `already holds it. Under the box a counter shows how many of the ${AGENT_ROLE_PROMPT_MAX_CHARS.toLocaleString("en")} ` +
      "characters are used. " +
      `${quoted(t("chat.agent.dialog.create"))} puts the new Agent at the top and switches to it. Click an avatar ` +
      "to switch to that Agent; a bar beside it and a ring around it mark the one on screen. Hovering an avatar " +
      `shows its name (${quoted(t("chat.agent.untitled"))} while it has none), what it is doing and its role. ` +
      `A small mark at the bottom ${end} of an avatar says what that Agent is doing, whether on this page or in ` +
      "another tab or on another device: a spinning green circle while it works " +
      `(${quoted(t("chat.agent.status.running"))} on hover), an orange dot while it waits for the user to ` +
      `answer a questionnaire, a Space request or a local Agent's question (${quoted(t("chat.agent.status.awaiting"))}), and a blue dot ` +
      `when it finished while the user was in another Agent (${quoted(t("chat.agent.status.unread"))}), which ` +
      `goes once the user opens that Agent. At the top of the chat, ${start} to ${end}: the Agent's small avatar; its ` +
      "name, which double-clicking renames; its role as a small tag naming the template the role was copied " +
      `from; and a scroll icon (hovering it shows ${quoted(t("chat.instructions.open"))}), which opens ` +
      `${quoted(t("chat.instructions.title"))}.`,
    "Drag an avatar up or down to change the order, which is kept the same on every device; when the order " +
      "cannot be saved it goes back, and a short message at the top of the screen says " +
      `${quoted(t("chat.agent.moveFailed"))}`,
    "Right-click an avatar, or click the three dots that show at its corner on hover, for " +
      `${quoted(t("chat.agent.menu.edit"))}, ${quoted(t("chat.agent.menu.avatar"))} and ` +
      `${quoted(t("chat.agent.menu.delete"))}. ${quoted(t("chat.agent.menu.edit"))} opens the same dialog as the plus sign, ` +
      `titled ${quoted(t("chat.agent.edit"))}, filled with this Agent's name, avatar and role and saved with ` +
      `${quoted(t("chat.agent.dialog.save"))}; this is where an Agent's role is changed. The role box holds this ` +
      "Agent's own copy of the role, kept for this Agent alone from its next answer on; the templates and other " +
      "Agents stay as they are. An emptied text leaves the Agent with no role of its own. A copy made in another " +
      `interface language stays in that language, and ${quoted(t("chat.agent.roleEditor.restore"))} then replaces ` +
      "it with the template in the current one. When the Agent cannot be saved, a short message says so and the " +
      "dialog stays open with what was typed. Changing the avatar, here " +
      `or in the dialog, offers ${quoted(t("chat.agent.avatar.pickEmoji"))} over a grid of emoji, ` +
      `${quoted(t("chat.agent.avatar.random"))}, ${quoted(t("chat.agent.avatar.reset"))} and ` +
      `${quoted(t("chat.agent.avatar.upload"))}, which opens ${quoted(t("studio.container.settings.avatarCropTitle"))}: ` +
      "drag the square to choose the part to keep, then " +
      `${quoted(t("studio.container.settings.avatarCropConfirm"))} or ${quoted(t("studio.container.dialog.cancel"))}, ` +
      "and a spinner covers the avatar until the picture is in place. A default avatar shows the name's first " +
      "character, or a robot icon while the Agent has no name, on a colour of its own. When a picture cannot be " +
      `uploaded the avatar stays as it was and a short message says ${quoted(t("chat.agent.avatar.uploadFailed"))}`,
    `${quoted(t("chat.instructions.title"))} holds the Project's instructions: one plain text per Project that the Agent receives with every message in ` +
      "every conversation of that Project, from every member: standing requirements such as the language to " +
      "reply in, a style to keep or how prompts are written. The Owner and every Editor can change them. The " +
      "scroll icon opens them full screen; the counter at the top shows how many of the " +
      `${AGENT_INSTRUCTIONS_MAX_CHARS.toLocaleString("en")} characters are used, and at the limit no more can be typed. ` +
      `${quoted(t("chat.instructions.save"))} saves them and ${quoted(t("common.cancel"))} or Esc leaves without saving; when two members ` +
      "save, the later save is kept, and the line at the bottom names who saved last. Saving an empty text " +
      "removes them. While the Project has instructions the scroll icon carries a small dot. They apply from " +
      "the next message on, in every conversation, new or old.",
    `A new conversation shows a greeting, ${quoted(t("chat.empty.capabilities"))} and five suggestions; ` +
      "an Agent whose role came from another template shows instead a line on that template's work and four " +
      "suggestions of its own. " +
      "Clicking a suggestion puts its words in the message box without sending them. The empty box reads " +
      `${quoted(t("chat.composer.placeholder"))}. Enter sends the message and Shift+Enter starts a new line. With the ` +
      "text cursor on the first line, the up arrow key puts the message sent before in the box, and pressed again " +
      `older ones, up to the last ${String(getAgentConfig().composer_history_max_messages)} of the conversation; on the last line ` +
      "the down arrow key goes back towards the newest and then to what was being written. A message comes back with " +
      "its attachments and can be changed; nothing goes until it is sent. The " +
      `dark square button with an upward arrow at the ${end} of the box (hovering it shows ` +
      `${quoted(t("chat.composer.send"))}) sends too. A message goes only when the box has some words and every ` +
      "attachment has finished uploading; otherwise Enter does nothing and the button is greyed. While a message " +
      "is on its way the box cannot be changed and a spinner stands in place of the button; once it has gone the " +
      `box empties. While a reply is being written the user can go on writing and sending: a red square ${start} of ` +
      `the send button (hovering it shows ${quoted(t("chat.composer.stop"))}) stops the reply, and the send button ` +
      `then shows ${quoted(t("chat.composer.sendWhileRunning"))} on hover. A message sent meanwhile is read by the ` +
      "Agent at its next step, " +
      "inside the reply being written, where it then shows as the user's message. Until the Agent reads it, it " +
      `waits in a list above the box headed ${quoted(t("chat.waiting.title", { count: 1 }))}, the same on every ` +
      "tab and device; hovering the two buttons on its row shows " +
      `${quoted(t("chat.waiting.retract"))}, which puts its words and attachments back in the box, and ` +
      `${quoted(t("chat.waiting.delete"))}. While a questionnaire waits for an answer the list ` +
      `adds ${quoted(t("chat.waiting.awaitingCard"))} The messages go on once it is answered. With no ` +
      `credits the list adds ${quoted(t("chat.waiting.blocked"))} The messages go on once credits are added. ` +
      "Switching to another conversation or " +
      "leaving the page does not stop a reply: it goes on, and coming back shows it caught up. A " +
      `message holds up to ${CHAT_MESSAGE_MAX_CHARS.toLocaleString("en")} characters; at the limit a short message at the top ` +
      "of the screen says so, and again for each key the full box turns away.",
    `${sentenceStart(start)} of that button, the name of the model that answers this conversation shows with a small downward ` +
      `arrow. Clicking it opens a menu headed ${quoted(t("chat.modelPicker.label"))} that lists the models the ` +
      "user can pick, the current one highlighted. After a pick a spinner shows beside the name until it is " +
      "saved, and then the name changes; a pick takes effect from the next message, and a reply " +
      "already being written finishes on the model it started on. Each conversation keeps its own model, the same " +
      "on every device, and a new conversation starts on the model picked last. Every model is open to every " +
      "membership. While the list cannot be read the name is greyed and does not open, and a short message at the " +
      `top of the screen says ${quoted(t("chat.modelPicker.listFailed"))}; when a pick cannot be saved, the ` +
      `name stays on the previous model and such a message says ${quoted(t("chat.modelPicker.saveFailed"))}. A message ` +
      "sent on a model that was taken off after the page was opened, or a pick of one, is turned away, and the words " +
      `stay in the box. When the site has a newer version ${quoted(t("app.staleRelease.title"))} opens; after the ` +
      "update the words are still there and the name shows the model the conversation answers on. Otherwise the name " +
      `shows that model at once, and for a message a short message says ${quoted(t("server.chat.model_unavailable"))}`,
    `The plus sign at the bottom ${start} of the box attaches up to ` +
      `${String(getAgentConfig().attachment_max_items)} pictures, videos, sounds, PDF, Word (.docx), Excel or ` +
      "plain text files to the next message; pasting such files into the box (a screenshot, a copied file) " +
      "attaches them the same way. Canvas nodes are handed over with " +
      `${quoted(t("canvas.contextMenu.addToAgent"))} on their right-click menu, or by copying them and pasting into the box, which attaches the same chip; ` +
      "if the model list cannot be read at that moment, nothing is attached and " +
      `${quoted(t("canvas.generatePanel.catalogUnavailable"))} shows. In a document, the selected text or a whole ` +
      "line goes in as one text attachment named after its first line, from the selection bar or the six-dot " +
      "handle's menu (see the Document spaces section); the same line handed over again leaves one chip holding what " +
      "it reads now, and the same selection handed over again unchanged leaves one chip. Each attachment shows " +
      "as a small " +
      "chip in the box above the text, with a type and a name and a spinner while it uploads; hovering it " +
      "previews it and its X removes it. A " +
      `chip that could not be uploaded or read shows a red mark and says why, or only ${quoted(t("chat.composer.attachmentFailed", { reason: "upload" }))} for ` +
      "anything else that stopped the upload, a lost connection or a full storage among them; it has to be removed with its X before " +
      "the message can go. Something that cannot be attached at all -- too many items, a file too large or of a " +
      `kind that is not taken, or ${quoted(t("chat.composer.attachTooLong"))} -- is said in a short message at ` +
      "the top of the screen that goes away by itself. When a message cannot be sent at that moment, such a " +
      "message says " +
      `${quoted(t("chat.composer.sendUnavailable"))} and the words stay in the box. ` +
      "Pasting canvas nodes copied on the canvas, or a picture copied in this chat, into the box " +
      "attaches them too. A sent message cannot be edited and a " +
      "reply cannot be regenerated: to ask again, send another message.",
    "Each message the user sends tells the Agent which Spaces the project has -- the current Space, the one " +
      `whose tab is showing, first, then the newest others, ${String(getAgentConfig().space_list_max_items)} in ` +
      "all, and how many more there are -- which one is current, and, when the current Space is a Canvas, the " +
      "name and type of each node selected on it (a selected group brings its members); when it is a Timeline " +
      "the user has open, where its playhead stands and the selected clip, by name, kind and the seconds it " +
      "plays. It carries none of their content: when the Agent needs what a Canvas, a Document or a Timeline " +
      "holds, it reads it itself, whether its tab is open or not and without asking the user, and the tabs stay " +
      "as they are. It can read a whole Space, a range of a Document's blocks, some of a Canvas's nodes or a " +
      "span of seconds of a Timeline; a Timeline reads as its tracks from top to bottom under the names the " +
      "screen shows, each clip with its time, the part of its file it uses, its volume and place, and its state " +
      "while it uploads; while it reads, the reply shows a line reading " +
      `${quoted(t("chat.tool.step.requestSpace"))}. A Motion Space's content ` +
      "cannot be read, and the Agent is told so; a 3D Space's only a local Agent reads, and it is told which objects the user has selected there, by name. One read takes at most " +
      `${getAgentConfig().space_read_max_chars.toLocaleString("en")} characters in all: a longer document goes as ` +
      "its start, a larger canvas goes in less detail -- nodes without their other settings, then with their " +
      "texts cut short, then by name only, then without their links, and on the largest canvases some nodes are " +
      "left out, earliest first, the nodes the user has selected going last at every step -- a longer Timeline " +
      "goes with each clip by name and time only, and on the longest ones up to a second it reads on from -- and the Agent is " +
      "told where it was cut, so it can read the rest. When the " +
      "Project page is closed or in a background browser tab while the Agent reads, the reply waits there and " +
      "goes on once the user opens the Project again or comes back to its tab. When the page cannot read or send what the Agent asked for -- out of credits, the server " +
      "restarting, the connection dropping -- the line then reads " +
      `${quoted(t("chat.tool.readGaveUp"))} and the reply goes on once the user sends another message; a toast ` +
      "says why only if that conversation was on screen at the time. " +
      `To show the Agent some nodes in full, the user adds them with ${quoted(t("canvas.contextMenu.addToAgent"))}.`,
    "Typing @ in the box opens a list, just above the @, of the attachments that have finished uploading; it " +
      `reads ${quoted(t("chat.composer.atEmpty"))} when there are none. Typing narrows it and the list goes away ` +
      "while what is typed after the @ matches none, so the @ stays ordinary text; the arrow keys move through it, Enter or " +
      "Tab puts the highlighted one into the text as a small block with its name, and Escape closes it. One " +
      "Backspace removes a block, and removing an attachment removes its blocks. The message is sent with " +
      "those references, so it is clear which attachment each one means.",
    "While a reply is being written a small dot pulses at its end. Hovering a message the user sent shows " +
      "when it was sent and a copy icon. A reply may start with a fold " +
      `that opens to show the thinking; it reads ${quoted(t("chat.thinkingNow"))} while the thinking runs, and ` +
      `afterwards how long it took, such as ${quoted(t("chat.thinkingFor", { m: 0, s: 12 }))}, or ` +
      `${quoted(t("chat.thinking"))} when that is not known. While the reply runs, a line may name what it is ` +
      `doing, such as ${quoted(t("chat.tool.readingGuide"))}; it goes when that step ends. A step that did ` +
      `not finish leaves a red line where it happened in the reply, naming the step and why, such as a search ` +
      `whose line ends ${quoted(t("chat.tool.failure.busy"))}; ` +
      "the reasons say whether waiting, another link, a smaller file, more storage or edit access would help. " +
      "The same line twice in a row shows once, followed by a multiplication sign and how many times. A step " +
      "that failed and then worked when the same tool ran again before the reply went on leaves no line; once " +
      "the reply has written something after the failure, the line stays. A stopped reply says so in its own line. " +
      `${quoted(t("chat.message.consolidating"))} can show while a ` +
      "long conversation is tidied, before the reply or partway through it, and the reply then carries on. " +
      "The Agent can read web pages and PDFs behind links the user gives in the conversation, several at once, and " +
      "pages its own searches found; the pages it read are among the sources under the reply. Pages that need a " +
      "login, and sites that refuse to be read (such as WeChat articles, Zhihu and Xiaohongshu), cannot be read: the " +
      "user can copy the page's text into the message, or attach a screenshot or a PDF of it. Links to pictures, " +
      "audio and video are understood as media. Links in a reply open in a new tab. A code block shows a " +
      "copy icon when hovered. A to-do list in a reply shows each item's box ticked or empty. Small numbered " +
      "circles in the text are sources: hovering one shows it and " +
      "clicking opens it. Pictures found for the user appear as a row of squares, the last showing a plus and " +
      "a number when there are more; clicking one opens it large. Hovering a picture square (not the one with the " +
      "number) shows a copy icon at its " +
      `top-${end} corner, and the large view has ${quoted(t("chat.action.copy"))} beside its close button; pasting ` +
      "the copy onto the canvas with Cmd/Ctrl+V makes a picture node, which shows the picture once it has been " +
      "fetched into the project. Under a finished reply are a copy icon and, " +
      `when it used sources, a button such as ${quoted(t("chat.sources.count", { count: 3 }))}, which lists ` +
      "them. A reply that did not end normally says so on its last line, with one of these:",
    `  - ${quoted(t("chat.error.turnFailed"))}`,
    `  - ${quoted(t("chat.error.turnTooLong"))} (what the turn had to handle at once, such as its attachments or what its steps read, was too much; sending it again changes nothing, a narrower request in the same conversation can work)`,
    `  - ${quoted(t("chat.error.turnContentBlocked", { said: "none" }))}`,
    `  - ${quoted(t("chat.message.truncated"))}`,
    `  - ${quoted(t("chat.message.interrupted"))}`,
    `  - ${quoted(t("chat.message.empty"))}`,
    "A reply can end with a card of one to four questions from the assistant, numbered from 1. A question may " +
      `have options to click -- one, or several where it says ${quoted(t("chat.questionnaire.multi"))} -- and ` +
      "options that are pictures, clips or sounds show as tiles that preview when hovered; clicking anywhere on " +
      "an option picks it and outlines it, and clicking a picked one again lets go of it. A question with options " +
      `has a line reading ${quoted(t("chat.questionnaire.other"))} for an answer in the user's own words, which ` +
      "on a one-answer question takes the place of a picked option; a question with none has only a line reading " +
      `${quoted(t("chat.questionnaire.ownWords"))}. ` +
      `${quoted(t("chat.questionnaire.submit"))} sends every answer at once and the assistant goes on from there; ` +
      "a question left alone is sent as skipped, and pressing it with nothing answered shows " +
      `${quoted(t("chat.questionnaire.atLeastOne"))} as a message and sends nothing. Under the button the card ` +
      `reads ${quoted(t("chat.questionnaire.hint"))} as a hint. A reply typed in the box instead -- the numbers can ` +
      "point at the questions -- goes as an ordinary message, and the card then shrinks to " +
      `${quoted(t("chat.questionnaire.replied"))}, which ${quoted(t("chat.questionnaire.show"))} opens to show ` +
      `the questions again and ${quoted(t("chat.questionnaire.hide"))} closes. An answered card is headed ` +
      `${quoted(t("chat.questionnaire.yourAnswers"))} and lists each question with its answer, or ` +
      `${quoted(t("chat.questionnaire.skipped"))} for one left alone. A short ` +
      `message says ${quoted(t("server.chat.answer_mismatch"))} when the answers do not fit the questions, and ` +
      `${quoted(t("server.chat.ask_not_found"))} when the card is no longer in the conversation.`,
    `When the conversation has older messages, ${quoted(t("chat.loadEarlier"))} at the top shows them. After ` +
      "scrolling up, a round button with a downward arrow at the bottom goes back to the latest. A message that " +
      "cannot reach the server is sent again by itself until it does; when that never gets an answer, a short " +
      `message at the top of the screen says ${quoted(t("common.runOnce.unknownResult"))} When the connection to ` +
      `a reply drops, such a message says ${quoted(t("chat.error.network"))} and the reply picks up again once the ` +
      "page reaches it. A message the server turns away stays in the box, and such a message says why, such as " +
      `${quoted(t("chat.conversation.gone"))} when the conversation was deleted elsewhere. A message needs ` +
      "credits in the project's studio to be answered; with none, the message reads " +
      `${quoted(t("server.credit.none"))} or names what stands in the way, such as credits not yet assigned to ` +
      "a studio. A message waiting its turn when a " +
      "monthly spend limit is reached stays waiting, and the waiting area above the box says so. Credits are bought from the account menu on the studio pages, under " +
      `${quoted(t("studio.topBar.credits"))} then ${quoted(t("credits.section.buy"))}; only the studio's admin ` +
      "can assign them to this studio, so anyone else asks the admin. Where the deployment takes payments, " +
      `${quoted(t("studio.topBar.membership"))} in the same menu opens the membership panel, which has a ` +
      `${quoted(t("membership.referral.heading"))} section, where an account that has never paid for a ` +
      "membership adds a code for a discount on its first period. Just below the account settings entry, " +
      `${quoted(t("promoter.heading"))} opens a dialog with ${quoted(t("promoter.apply"))} and, once approved, ` +
      `the promoter's own code and link; while applications are closed it only says ${quoted(t("promoter.closed"))} ` +
      `to an account that has not applied. The sign-up form also has an optional ${quoted(t("auth.referral.label"))} field.`,
    `${quoted(t("chat.agent.menu.delete"))} asks whether to delete the Agent, by its name, with ` +
      `${quoted(t("chat.conversation.deleteBody"))} and ${quoted(t("chat.conversation.deleteCancel"))} or ` +
      `${quoted(t("chat.conversation.deleteConfirm"))}; deleting the Agent on screen moves to the one below it, or ` +
      "the one above when it was the last, and deleting the only one starts a fresh Agent. More avatars load as " +
      `the column is scrolled to its end; if they cannot be loaded, a short message says ${quoted(t("chat.history.moreFailed"))}`,
    "",
    "## Local Agents",
    `The dialog that makes an Agent asks ${quoted(t("chat.agent.home.label"))}: ${quoted(t("chat.agent.home.online"))} ` +
      `(${quoted(t("chat.agent.home.onlineDesc"))}) or ${quoted(t("chat.agent.home.local"))} ` +
      `(${quoted(t("chat.agent.home.localDesc"))}). A local Agent has the same roles, chat history and ways to work in ` +
      "the project's spaces as an online one. It is run by a program on the user's own computer, such as Claude Code or " +
      "Codex, so it also writes code and uses files there. Its thinking runs on the user's account with that program and " +
      "takes no credits; what it generates, and the videos and sounds it watches or listens to, take credits as usual. A " +
      "local Agent can only be made in the desktop app" +
      (env.DESKTOP_DOWNLOAD_URL === null
        ? ", which cannot be downloaded yet: in a browser the choice is greyed out and says " +
          `${quoted(t("localAgents.getClient.comingSoon"))}, and so does the button under ` +
          `${quoted(t("localAgents.getClient.title"))} in the ${quoted(t("localAgents.heading"))} settings. `
        : `; in a browser the choice shows ${quoted(t("localAgents.getClient.title"))} with ` +
          `${quoted(t("localAgents.getClient.action"))}, which opens its download page. `) +
      "In the desktop app " +
      `${quoted(t("chat.agent.home.local"))} is already picked once a program is chosen on this computer. There the ` +
      `dialog also names the ${quoted(t("chat.local.folder"))} on this computer, where the project's local Agents work: a ` +
      "new folder made along with the Agent, or one of the user's own picked there with " +
      `${quoted(t("chat.agent.home.chooseFolder"))}. Once the project has a local Agent on the computer, the dialog only ` +
      "names the folder, since they all share it. When it was moved or deleted, it has to be picked again before an Agent " +
      "can be made. A local Agent's avatar carries a small laptop.",
    "One program runs every local Agent on a computer. It is chosen under " +
      `${quoted(t("localAgents.heading"))}, which opens from the menu under the user's own avatar on the Studio page, ` +
      `with ${quoted(t("chat.agent.home.choose"))} or ${quoted(t("chat.agent.home.change"))} in the dialog that makes an ` +
      "Agent, beside the name of the program in use, or by clicking the program's name in a local Agent's message box. Each program there has a line saying how it stands and one button: " +
      `${quoted(t("localAgents.install"))} when it is not on the computer, ${quoted(t("localAgents.update"))} when its version is too old ` +
      `to use, ${quoted(t("localAgents.signIn"))} when nobody is signed in to it (it finishes in the browser), ${quoted(t("localAgents.use"))} when it is ready, and ` +
      `${quoted(t("localAgents.retry"))} after a failure or once a command it shows has been run in a terminal. The one in ` +
      `use is marked ${quoted(t("localAgents.inUse"))}. More programs are under ${quoted(t("localAgents.others"))} ` +
      `(${quoted(t("localAgents.untried"))}), with a search box. Changing the program keeps ` +
      "every Agent's messages.",
    "In a 3D Space a local Agent builds the scene itself: it adds, moves, copies and removes objects, poses figures, " +
      "changes colours, materials and textures, sets up cameras and lights, and looks at the scene to check its own work. It brings in models from the " +
      "project's folder, makes models by writing code, and generates them with an AI model, which takes credits. It can put a picture of the scene on a " +
      "Canvas as a reference. What is locked it leaves alone, and a user who can only view the Project cannot have it change anything.",
    "The line at the top of a local Agent's chat names the computer it runs on, " +
      `${quoted(t("chat.local.thisComputer"))} when it is the one in use, and says ` +
      `${quoted(t("chat.local.away"))} while the desktop app is not running there. On that computer the line ends with the ` +
      "project's folder: click it to see where it is, and for " +
      `${quoted(t("chat.local.openFolder"))} and ${quoted(t("chat.local.changeFolder"))}. The Agent reads and writes ` +
      "freely inside that folder. Files outside it are out of its reach until the user gives them: the plus sign of the " +
      "message box copies them into the folder. Some programs ask instead, for a file outside the folder or a command: a card above the message box says " +
      `${quoted(t("chat.local.ask.heading", { name: sampleProgram }))} (or another program), with ${quoted(t("chat.local.ask.once"))}, ` +
      `${quoted(t("chat.local.ask.always"))} where the program supports it, and ${quoted(t("chat.local.ask.deny"))}. The ` +
      "message box shows the program's name where an online Agent has its model picker, on the Agent's own computer; click " +
      `it to change the program. With none chosen there it reads ${quoted(t("chat.local.chooseProgram"))}.`,
    "While it works, its reply lists each step it takes, such as a command it ran, a file it wrote or nodes it placed; a " +
      `step that changed a space has ${quoted(t("chat.local.show"))}, which goes to it. What it places and edits appears ` +
      "in the space at once, without a card to accept. Undo in the user's own page does not take it back: ask the Agent to " +
      "undo its last step. A message sent while its computer is away waits there, can be taken back, and starts by itself " +
      "when the desktop app comes online. When it stops on its own, a card says why, such as nobody being signed in to the program, its " +
      "allowance being used up, the folder missing or no program being chosen, and, where one press mends it, the button for it: " +
      `${quoted(t("chat.local.remedy.local_signed_out"))}, ${quoted(t("chat.local.remedy.local_quota"))} or ` +
      `${quoted(t("chat.local.remedy.local_folder_missing"))}. After such a stop nothing starts by itself: the Agent goes on, with ` +
      "the messages that wait, once the user sends it another message. When it stopped because the desktop app quit or lost its " +
      "network, the messages that wait start by themselves once the app is back; what it was doing is not taken up again until the user asks.",
    "A local Agent stays with the computer it was made on. Its messages can be read anywhere, and in the desktop app on " +
      `another computer ${quoted(t("chat.local.moveHere"))} above the message box moves it there with all of its messages; ` +
      "the files in the old computer's folder stay where they are.",
    "",
    "## Making nodes",
    "- Right-click an empty spot on the canvas (inside a group's box you get the group's menu instead) and pick " +
      `${typeLabel("text")}, ${typeLabel("image")}, ${typeLabel("audio")} or ${typeLabel("video")}; the node ` +
      `appears centred where you clicked. The same menu has ${quoted(t("canvas.contextMenu.paste"))}, which puts ` +
      "copied nodes, copied text, pictures, videos and sounds copied in a document's body, or a copied picture " +
      "or screenshot at the spot you clicked, a step down and to " +
      "the right while another node already starts at that spot; a file copied from the computer's file browser " +
      "pastes there as its name in a text node, so paste files with Cmd/Ctrl+V.",
    `- On a canvas space a floating menu of icons runs along the ${start} edge; each names itself when hovered. ` +
      `${quoted(t("menu.item.nodes"))} (a sparkle) opens a list of the same types; the node appears in the ` +
      "middle of the view or, when something is already there, in the first clear spot to its right, and the view " +
      "slides to it if it lands out of sight.",
    "- Drop files onto the canvas, or paste one. Pictures, videos and sounds become nodes of their kind; one in " +
      "a format that is not supported, or over the size limit, makes no node, and a message names it. A media file " +
      "whose stored bytes turn out to be an unsupported format is refused after its node appears, and " +
      "the node shows the failure. Any other file becomes a text node holding its text: plain text, PDF, Word " +
      "(.docx) and Excel (.xlsx, .xls) files work; other kinds, older .doc files included, show an error in the " +
      "node. An empty file makes no node, and a message names it. Several files at once arrive four to a row " +
      `inside a new group named in the language of whoever dropped them, like ${quoted(t("canvas.defaultName.batch", { count: 3 }))}; if only one of them is accepted, it arrives ` +
      "alone. Files dropped on top of a node, or pasted while a node is selected, still make new nodes: to fill " +
      "a node that exists, use double-click or its right-click menu (the Node menus section).",
    `- ${quoted(t("menu.item.upload"))} (an arrow pointing up out of a tray) in that menu opens a file picker ` +
      "that lists supported pictures, videos, sounds and plain text files; PDF, Word and Excel files go in by dropping or " +
      "pasting them. What you pick arrives the same way as dropped files, in the middle of the view or, when " +
      "something is already there, in the first clear spot to its right, and the view slides to it if it lands " +
      "out of sight, zooming out only when a group of files does not fit.",
    "- Drag from the dot on a node's right edge (a plus just outside it while that node is the only one selected) " +
      "and let go on " +
      "empty canvas: a menu lists the types that can take that connection, and the one you pick appears there, " +
      "already connected.",
    "- With two or more nodes selected (notes aside), by dragging a box or with Cmd/Ctrl-click, or with a group " +
      "selected, a plus sits just outside the right edge of the selection or the group; after dragging a box it " +
      "appears once the mouse is let go. Clicking it opens a menu " +
      `of the four node types and ${quoted(t("canvas.contextMenu.addToAgent"))}; while it is open, a line runs ` +
      "from each selected node (a group's members) to the plus. Picking a type creates that node to the right, " +
      "already connected from every selected node that can connect into it, so they all show in its generation " +
      "panel; the others are simply left out. A type none of them can connect into is greyed out. " +
      `${quoted(t("canvas.contextMenu.addToAgent"))} there hands every selected node to the Agent, as it does in the ` +
      "right-click menu inside a box selection's frame.",
    "- Paste with Cmd/Ctrl+V: a copied node, a file or screenshot, or plain text, which becomes a text node. " +
      "Pictures, videos and sounds copied in a document's body, with nothing else selected, paste as nodes of " +
      "their kind named after their caption or file name, several at once four to a row inside a new group " +
      `named like ${quoted(t("canvas.defaultName.batch", { count: 2 }))}; one still uploading when it was copied is left out, and a message counts it and says to copy it again once the upload finishes. A copy ` +
      "from the body that also holds words pastes as one text node. " +
      "Nodes copied on this canvas land just beside the originals while those are in view; anything else, nodes " +
      "copied on another canvas included, lands in the middle of the view. While another node already starts " +
      "at that spot the paste moves a step down and to the right, so pasting again shows every copy. " +
      "The canvas's keys, this one included, act once the space was the last thing clicked and nothing is being " +
      "typed in. A copied node or a picture copied in this chat pastes onto the canvas even after a click in " +
      "this chat, as long as nothing is being typed in and no menu or large view is open. After typing in this " +
      "chat the other keys go to the chat box. To hand them back, click one of the selected " +
      "nodes or the space's tab, which keeps the selection; clicking an empty spot on the canvas also works but " +
      "clears the selection.",
    `- Double-clicking empty canvas does nothing. An empty canvas shows ${quoted(t("canvas.emptyState.title"))} ` +
      `and ${quoted(t("canvas.emptyState.hint"))} in the middle.`,
    "",
    "## Filling a node",
    `An empty picture, video or sound node shows its type icon, ${quoted(t("canvas.nodePlaceholder.image"))} and, ` +
      `in smaller text, ${quoted(t("canvas.nodePlaceholder.rightClickHint"))}: double-click it to pick a file. An ` +
      `empty text node shows its icon, ${quoted(t("canvas.nodePlaceholder.text"))} and the same smaller line; ` +
      "double-clicking it, or the text of a text node that has some, lets you type (an empty one then shows " +
      `${quoted(t("canvas.textNode.editorPlaceholder"))}); Esc or clicking elsewhere ends typing. Pointing at a text ` +
      `node shows ${quoted(t("canvas.textFullscreen.edit"))} (two arrows pointing out to opposite corners) above its ` +
      `top-${end} corner, ${quoted(t("canvas.textFullscreen.view"))} on a locked node or for someone who may only view: ` +
      "it opens the text in a large window over the page, to read and to type in, with " +
      `${quoted(t("canvas.textFullscreen.readOnly"))} after the title when the text cannot be changed; ` +
      `${quoted(t("canvas.textFullscreen.exit"))} at the window's top ${end}, Esc or clicking outside it closes it. From the ` +
      "keyboard, Tab moves onto a node, and Enter there only selects it, except on a text node, where it starts " +
      "typing. On an empty picture, video or sound node, press Tab once more to reach its " +
      `${quoted(t("canvas.nodePlaceholder.image"))} line, and Enter or Space there opens the file picker. To replace ` +
      `what a node holds, right-click it and choose ${quoted(t("canvas.nodeMenu.upload"))}; a sound node can also be recorded into (see the Recording sound section). A picture, video or ` +
      "sound node takes a new file of its kind; a file of another kind is refused with " +
      `${quoted(t("canvas.upload.typeMismatch"))} A text node's picker lists text, Markdown, PDF, Word and ` +
      "Excel files: plain text, PDF, .docx and Excel files give their text, which replaces what the node held. " +
      "Any other file, an older .doc included, leaves the node as it was, and a message on the node names the " +
      "file it could not read. From the moment a file is chosen or dropped until our server has taken it in " +
      "(on a text node, until the file has been read), " +
      "the person uploading sees a grey shimmering placeholder on the node; an upload that ends before then " +
      "leaves the node where it is and replaces the placeholder with a red line saying why (such as the two " +
      "messages this paragraph names), which only that person sees and which goes away when the page is refreshed, when they " +
      "upload to the node again, or once a generation they run from the node's panel is accepted. After that " +
      "the upload is a task, shown with the node's task icons. Meanwhile everyone else in the project sees, on an " +
      "empty node someone is filling, that person's name followed by what they are doing in place of the first " +
      "line: uploading, reading the file, or running the tool by its name. The line goes once our server has " +
      "taken the work in (the node then shows its task icons) or the file is read, if it fails, if their page " +
      "gives up waiting for an answer, when they close that Space's tab or leave the page, or when their connection " +
      "drops; it stays while they look at another Space. While it shows, it " +
      "takes the place of the viewer's own red line on that node, which comes back once that line goes.",
    "Apart from that placeholder, a running, failed or expired task changes nothing on the node, which keeps " +
      "showing what it holds, or its empty look; what its tasks did is in the column of task icons described under Generating. A picture or " +
      "video node shows its width × " +
      `height just outside its top-${end} corner, on the line its name is on; zoomed out until the two do not fit side by side, it is left out. Video and sound nodes have their own play, time and volume ` +
      "controls. Hovering a picture or video node shows a full-screen button (two arrows pointing out to " +
      "opposite corners) over the top-right corner of the picture; it opens the picture or video large over a " +
      `dark backdrop, a video going on from where it was, and an X at the top ${end} of the screen, Escape or ` +
      "a click on the dark area closes it. The large preview that pops up on hovering a small picture or video " +
      "anywhere (a generate panel slot, an @ reference, node history, a chat attachment) has the same button " +
      `at its top-${end} corner. A video node's player also has a camera button at the end of its controls; ` +
      `its menu offers ${quoted(t("canvas.miniTool.videoUI.first"))}, ${quoted(t("canvas.miniTool.videoUI.last"))} and ` +
      `${quoted(t("canvas.miniTool.videoUI.current"))}, and choosing one opens ${quoted(t("canvas.miniTool.video.extract-frames.label"))} ` +
      "on that node with that frame chosen.",
    `Every picture, video, sound and text node shows its name just above its top-${start} corner, after a type ` +
    "icon. A new node is named by its kind as the screen of whoever made it names it, " +
      `${quoted(t("canvas.handle.nodeText"))}, ${quoted(t("canvas.handle.nodeImage"))}, ${quoted(t("canvas.handle.nodeAudio"))}, ` +
      `${quoted(t("canvas.handle.nodeVideo"))}, ${quoted(t("canvas.handle.node3d"))} or ${quoted(t("canvas.handle.nodeWeb"))}, a new sticky note ` +
      `${quoted(t("canvas.defaultName.note"))} and a new group ${quoted(t("canvas.defaultName.group"))}; the name stays as it was written ` +
      "when someone with another interface language opens it. A node placed from a proposal card has the name the card showed. " +
      `A copied node or group is named ${quoted(t("canvas.nodeNamePrefix.COPY"))}, a hyphen and the original's name, ` +
      "while nodes copied along inside a group keep their names; a node made by " +
      `${quoted(t("canvas.nodeMenu.understand"))} is named ${quoted(t("canvas.nodeNamePrefix.UNDERSTAND"))}, a hyphen and the name of the node it read; ` +
      `${quoted(t("canvas.nodeMenu.transcribe"))} makes one named ${quoted(t("canvas.nodeNamePrefix.TRANSCRIBE"))}, a hyphen and the source node's name; ` +
      "a node a mini-tool makes is named with a word for what the tool did, a hyphen and the source node's name. " +
      "Double-click the name to rename it: Enter or clicking away saves, Esc or an empty name keeps the old one. " +
      `A group's name sits at its top-${start} and renames the same way. A locked node's or group's name cannot be ` +
      "changed, and double-clicking it does nothing.",
    "",
    "## Node menus",
    "Right-clicking a node opens its menu (right-clicking inside text being typed opens the browser's own menu). " +
      "On a picture, video, sound or text node the rows are, top to bottom:",
    `- ${quoted(t("canvas.nodeMenu.generate"))}${generateNotOffered()} and ` +
      `${quoted(t("canvas.nodeMenu.upload"))}.`,
    `- ${quoted(t("canvas.nodeMenu.replace"))}: puts the content of another node on the canvas into this one. A bar ` +
      `at the top of the canvas says ${quoted(t("canvas.replaceContent.pickBanner"))}; nodes of the same kind that ` +
      "hold something different stay bright and glow under the pointer, and every other node, this one included, " +
      "fades. Clicking a bright one gives this node its content (on a picture, video or sound node, together with " +
      `its row of results; until the new content lands, the node's bottom edge says ` +
      `${quoted(t("canvas.replaceContent.pending"))}); this node keeps its name, place, links, group and the @ ` +
      "references to it, and the other " +
      `node does not change. Esc or ${quoted(t("canvas.generatePanel.exitSelect"))} in the bar cancels. The old ` +
      "content and the new one both go into the node's history, from which the old one can be put back (its row is " +
      `described further down this list). A locked node refuses it, and a replacement that does not go through says ` +
      `${quoted(t("canvas.replaceContent.failed"))}`,
    `- On a sound node, ${quoted(t("canvas.nodeMenu.record"))}: a panel under the node that records from the microphone into it, described in the Recording sound section.`,
    `- On a picture node, ${quoted(t("canvas.nodeMenu.resetEmpty"))}: a panel under the node, headed ` +
      `${quoted(t("canvas.emptyImage.title"))}, has ${quoted(t("canvas.emptyImage.sections.ratio"))}, ` +
      `${quoted(t("canvas.emptyImage.sections.resolution"))} (width ${quoted(t("canvas.emptyImage.width"))} and ` +
      `height ${quoted(t("canvas.emptyImage.height"))}) and ${quoted(t("canvas.emptyImage.sections.color"))} ` +
      "with a set of swatches and a custom colour; the round button with an upward arrow replaces the picture " +
      "with a blank one of that size and colour, and the X or Esc closes the panel without a change.",
    `- On a picture node, ${quoted(t("canvas.nodeMenu.pose"))}: a panel under the node to pose people and animals in, described in the Pose images section.`,
    `- ${quoted(t("canvas.nodeMenu.history"))}: a panel listing what the node has held, each content once ` +
      `(the pictures one run of ${quoted(t("canvas.miniTool.image.layers.label"))} or ${quoted(t("canvas.miniTool.image.series.label"))} ` +
      "made are one entry, which shows the first; it is the one the node holds, whichever picture shows, for as long " +
      "as the node has the row of small pictures under it. While the node holds just one of those pictures, " +
      "that entry is not marked as the current one, and restoring it brings back all of them), " +
      `whether it came from a generation, an upload or a snapshot, each marked ${quoted(t("canvas.history.typeGeneration"))}, ` +
      `${quoted(t("canvas.history.typeUpload"))} or ${quoted(t("canvas.history.typeSnapshot"))}, and a result a ` +
      `mini-tool made marked with the tool's name instead; the one it ` +
      `holds now is marked ${quoted(t("canvas.history.current"))}, ${quoted(t("canvas.history.restore"))} puts ` +
      `an earlier one back, and a failed attempt shows ${quoted(t("canvas.history.failed"))}. The panel is headed ` +
      `${quoted(t("canvas.history.title"))} with the number of entries, closes with its X or Esc, and ends with ` +
      `${quoted(t("canvas.history.end"))} once everything is loaded. A pasted or duplicated picture, video or ` +
      `sound node that holds a file starts with one ${quoted(t("canvas.history.typeUpload"))} entry for it and one ` +
      `for each other finished result in its row of results, and a text ` +
      `node with words in it with one ` +
      `${quoted(t("canvas.history.typeSnapshot"))} entry. A node with none shows ` +
      `${quoted(t("canvas.history.empty.title"))} and ${quoted(t("canvas.history.empty.hint"))} If it cannot ` +
      `load it says ${quoted(t("canvas.history.loadError"))} with ${quoted(t("canvas.history.retry"))}.`,
    `- On a text node, ${quoted(t("canvas.nodeMenu.snapshot"))}, greyed while the node is empty: it keeps a copy ` +
      `of the node's words in its history (words it already holds are not listed again; a snapshot row shows ` +
      `its words) and shows ${quoted(t("canvas.history.snapshotKept"))}`,
    `- On a picture, video or sound node, ${quoted(t("canvas.nodeMenu.download"))}, which saves the file (on a deployment whose ` +
      "files are served from a domain without a download rule it opens the file in a new tab instead; in the desktop client the system asks where " +
      `to save it, and the download then shows in a ${quoted(t("desktopDownloads.title"))} panel at the bottom ${start} of the page's ` +
      "working area, which the user can drag anywhere in the window by its title bar and which stays where it was dragged: " +
      "its title bar says how many are downloading or failed, each row shows the file's name and progress, " +
      "a finished row names the folder it was saved in, with " +
      `${quoted(t("desktopDownloads.revealMac"))} on macOS or ${quoted(t("desktopDownloads.revealOther"))} on Windows and Linux, ` +
      "which opens that folder with the file selected (when the file was moved or deleted since, the row says " +
      `${quoted(t("desktopDownloads.missing"))} in place of the folder and the button), and a failed row says the download failed and to download it again; ` +
      `with more than one download ${quoted(t("desktopDownloads.showAll", { count: 2 }))} lists them all and ` +
      `${quoted(t("desktopDownloads.showLatest"))} goes back to the newest, and the panel stays until its ` +
      `${quoted(t("desktopDownloads.close"))} button, an X, closes it), then ` +
      `${quoted(t("canvas.nodeMenu.understand"))}, which has a model look at or listen to what the node holds and ` +
      "answer in writing. Both are greyed while the node holds nothing.",
    `- ${quoted(t("canvas.nodeMenu.understand"))} opens a panel headed ${quoted(t("canvas.understand.title"))} ` +
      "with a box holding what to ask, written by the user and already filled with a request to describe the " +
      "picture, video or sound. Above the box, buttons replace its whole text with a common request, which can then " +
      "be edited (undo while the box is focused brings the earlier text back). On a picture: " +
      `${quoted(t("canvas.understand.preset.image.describe.label"))}, ${quoted(t("canvas.understand.preset.image.prompt.label"))}, ` +
      `${quoted(t("canvas.understand.preset.image.composition.label"))}, ${quoted(t("canvas.understand.preset.image.text.label"))}. On a video: ` +
      `${quoted(t("canvas.understand.preset.video.describe.label"))}, ${quoted(t("canvas.understand.preset.video.shots.label"))}, ` +
      `${quoted(t("canvas.understand.preset.video.camera.label"))}, ${quoted(t("canvas.understand.preset.video.motion.label"))}, ` +
      `${quoted(t("canvas.understand.preset.video.prompt.label"))}. On a sound: ` +
      `${quoted(t("canvas.understand.preset.audio.describe.label"))}, ${quoted(t("canvas.understand.preset.audio.summary.label"))}, ` +
      `${quoted(t("canvas.understand.preset.audio.music.label"))}. The first of each ` +
      "is the one filled in at first; an emptied box shows it in grey and asks that. The text is kept for each of the three kinds across Spaces and " +
      `Projects until the page reloads. The bottom row shows ${quoted(t("canvas.miniTool.panel.usage"))} and a round ` +
      "button with an upward arrow that starts it; X or Esc closes the panel. The answer goes into a new " +
      "text node connected to it (the canvas slides to show it when it lands out of view, as for the mini-tools), to " +
      "its right, which is selected, closing the panel. It is written in the interface language unless the request " +
      `names another language or asks to keep the original one, as ${quoted(t("canvas.understand.preset.image.text.label"))} ` +
      "does. A long video or sound is read in parts and gets one answer about the whole; when that one answer would " +
      "be too long to finish or comes back empty, the node holds the parts' answers in time order, each under its " +
      "time range. Any other answer too long to finish, or refused, fails without writing a partial result. A reading that cannot " +
      `begin says ${quoted(t("canvas.understand.couldNotStart"))} A format or size refusal detected before ` +
      "the request creates no node. A refusal detected by the run appears on the new node's task row. " +
      "Either says why: the file is larger than a reading takes, or of a type it cannot read. " +
      "If the node being read is " +
      "deleted as it starts, " +
      `${quoted(t("canvas.understand.sourceGone"))}`,
    `- On a video or sound node, ${quoted(t("canvas.nodeMenu.transcribe"))}, directly below ` +
      `${quoted(t("canvas.nodeMenu.understand"))}: opens a panel headed ${quoted(t("canvas.transcribe.title"))} ` +
      `with one switch, ${quoted(t("canvas.transcribe.keepFillers"))}, on at first. Its hint is ` +
      `${quoted(t("canvas.transcribe.keepFillersOn"))} when on, or ${quoted(t("canvas.transcribe.keepFillersOff"))} ` +
      "when off. The choice stays across Spaces and Projects until the page reloads. The bottom row shows " +
      `${quoted(t("canvas.miniTool.panel.usage"))} and a round button with an upward arrow that starts the ` +
      "transcription; X or Esc closes the panel. It writes the spoken words in their original language, " +
      "with a new line per speaker and no speaker names or timestamps, into a connected text node to the right, " +
      "selects that node and slides the canvas to it when needed, closing the panel. Chinese uses Traditional " +
      "characters when the user's language is Traditional Chinese, otherwise Simplified. A format or size " +
      "refusal detected before the request creates no node; one detected by the run appears on the new " +
      "node's task row. A normally completed response is saved as returned, even when empty " +
      "or inaccurate, and charged by actual usage. The user judges its accuracy. A " +
      "transcription cut short or refused also fails without writing a partial result. The menu row is " +
      "greyed while the source holds nothing. If it cannot begin it says " +
      `${quoted(t("canvas.transcribe.couldNotStart"))} If the source is deleted as it starts, ` +
      `${quoted(t("canvas.transcribe.sourceGone"))}`,
    `- On a video node, ${quoted(t("canvas.miniTool.videoUI.first"))} and ${quoted(t("canvas.miniTool.videoUI.last"))}: each makes a picture ` +
      "node connected to the video, to its right, holding that frame, at once and with no panel. It is named " +
      `${quoted(t("canvas.nodeNamePrefix.FIRST-FRAME"))} or ${quoted(t("canvas.nodeNamePrefix.LAST-FRAME"))}, a hyphen and the video node's name. ` +
      "It costs no credits. Both are greyed while the node holds no video, and while its video is still being made ready, " +
      `when a click says ${quoted(t("canvas.miniTool.videoUI.preparingVideo"))}`,
    `- On a video put on the canvas from a Motion Space, ${quoted(t("canvas.nodeMenu.openSourceAnimation"))}, after those: it opens that Motion Space with the web animation ` +
      "the video was exported from selected. It is not offered once the node shows another video (regenerated, uploaded over or replaced). " +
      `When that Space is gone it says ${quoted(t("spaces.webAnimation.sourceSpaceGone"))} When the animation cannot be found there it says ${quoted(t("spaces.webAnimation.notFound"))}`,
    `- On a picture, video or sound node, ${quoted(t("canvas.nodeMenu.tools"))}, described under Mini-tools, ` +
      "greyed while the node holds nothing.",
    `- On a picture node, ${quoted(t("canvas.nodeMenu.viewPanorama"))}, which everyone on ` +
      "the project sees, greyed unless the node holds a picture twice as wide as it is tall, generated or uploaded: it opens the picture over the page as a scene seen from where its camera stood, the way a 360° " +
      `picture is meant to be seen. Dragging looks around, and the wheel or a pinch zooms, as ${quoted(t("canvas.panorama.hint"))} under it says; the X ` +
      `at its top ${end}, Esc or clicking outside closes it. For anyone who can edit, ${quoted(t("canvas.panorama.saveView"))} ` +
      `puts what is in view on the canvas as an ordinary 1920 × 1080 picture, and ${quoted(t("canvas.panorama.saveAround"))} puts four, ` +
      "level and a quarter turn apart starting from where the user is looking, in a new group. They land in new nodes right of the VR image, " +
      `connected from it and named with ${quoted(t("canvas.nodeNamePrefix.VIEW"))}, a hyphen and its name (numbered when there are four); one undo takes a save back. ` +
      "A video model takes these as pictures of the place, which it cannot do with the whole VR image. On a locked node saving is " +
      `refused with ${quoted(t("canvas.gate.locked"))}`,
    `- On a picture, video or sound node, ${quoted(t("canvas.nodeMenu.annotate"))}, which everyone on the project ` +
      "sees, Commenters and Viewers too (with the VR image item, the only ones on their menu): it opens the node's picture, video or sound full " +
      `screen, headed with the word for annotations and the node's name, and a list down ` +
      `the ${end} with ${quoted(t("canvas.mediaAnnotation.filterOpen"))} and ${quoted(t("canvas.mediaAnnotation.filterAll"))} ` +
      "at its top and each note numbered in time order, notes with no time first. A video has its player with a " +
      `filmstrip under it; a sound shows its time large, with ${quoted(t("canvas.mediaAnnotation.audioHint"))} under it ` +
      "for anyone who can write there, and its waveform below. Each note with a time shows on that strip as a mark, a " +
      "range as a band (over a video's filmstrip, as a thin bar just above it), with a small tab at the top edge of the strip over where it starts that names the note on hover. " +
      "Pressing anywhere else on the strip moves the playhead. Pressing a note in the list, its tab on the strip or its numbered pin selects it: the player " +
      "pauses and goes to its time (on a video, to the frame its pin or drawing is on), and its card opens under it in the list, its row keeping only its number and where it points, where it can be replied to, resolved, " +
      "reopened or deleted, and where the author's own words carry a small pencil that opens them for rewriting. Pressing the selected note again lets go of it and closes its card. " +
      mentionsReach("a box there", "note", true) +
      postedShows("A note, reply or rewrite", "in its place in the list") +
      "Anyone but a Viewer writes in the box at the bottom of the list, unless the node is locked, when the window only reads, " +
      `which shows ${quoted(t("canvas.mediaAnnotation.placeholder"))}: on a video or sound the note takes the ` +
      "playhead's time, shown above the box; dragging along the strip, or pressing I and O, makes it a range, and " +
      "pressing the time shown takes the time off so the note is about the whole video or sound, and pressing it " +
      "again puts it back. The left and right arrow keys move the playhead by one frame on a video and a " +
      `hundredth of a second on a sound. On a picture or video, ${quoted(t("canvas.mediaAnnotation.pin"))} above ` +
      `the picture places a numbered pin where the picture is pressed, and ${quoted(t("canvas.mediaAnnotation.draw"))} ` +
      `offers ${quoted(t("canvas.miniTool.mark.select"))}, ${quoted(t("canvas.miniTool.mark.arrow"))}, ` +
      `${quoted(t("canvas.miniTool.mark.rect"))}, ${quoted(t("canvas.miniTool.mark.ellipse"))}, ` +
      `${quoted(t("canvas.miniTool.mark.line"))}, ${quoted(t("canvas.miniTool.mark.pen"))} and ` +
      `${quoted(t("canvas.miniTool.mark.text"))} with a size slider and colour dots, plus undo, redo and clear, in the same row; ` +
      "while drawing, Delete or Backspace deletes the selected shape and Cmd+Z or Ctrl+Z steps through the drawing. " +
      "On a video a pin and drawing belong to the frame on screen when the note is sent and show only on that frame or while " +
      "their note is selected. Notes belong to what the node shows: a node given a new picture, video or sound " +
      `lists that one's notes, and the earlier ones come back when it is restored from ${quoted(t("canvas.nodeMenu.history"))}. Notes go with ` +
      "the node when it is deleted, come back when that is undone, and are not copied with it. A node with open notes on " +
      "what it shows carries a small speech-bubble mark with their count at its top right, above the full-screen button " +
      "on a picture or video; with none open the mark has no number and shows only while the pointer is on the node. " +
      "Pressing it opens the annotations, so anyone on the project can reach them without the node menu. " +
      assignsToAgent(
        "a button in an open note's card, after its resolve button",
        "note",
        "opens the Agent column on that Agent behind this window, seen once the window is closed,",
      ) +
      "Closing with words " +
      `not yet sent asks ${quoted(t("canvas.mediaAnnotation.discardTitle"))}`,
    `- ${quoted(t("canvas.contextMenu.copy"))} (Cmd/Ctrl+C) and ${quoted(t("canvas.contextMenu.duplicate"))} ` +
      "(Cmd/Ctrl+D), which places a copy slightly below and to the right, a step further while another node " +
      "already starts there. A copy, pasted or duplicated, carries the original's content but not its history, " +
      "its lock, its running tasks or its failure message. It comes out selected with the keyboard on it, so the arrow keys move it; " +
      "when it lands out of view the canvas slides over to it, keeping the zoom.",
    `- ${quoted(t("canvas.contextMenu.rename"))} and ${quoted(t("canvas.nodeMenu.lock"))} or ` +
      `${quoted(t("canvas.nodeMenu.unlock"))}. A locked node or group shows a small padlock after its ` +
      "name, and a locked note shows one at the bottom right of its bubble; a locked node " +
      `has no ${quoted(t("canvas.contextMenu.rename"))} row; moving, deleting, filling or generating into it ` +
      `shows ${quoted(t("canvas.gate.locked"))} Its generation panel still opens.`,
    `- ${quoted(t("canvas.contextMenu.addToAgent"))}, then ${quoted(t("canvas.contextMenu.deleteNode"))} ` +
      "(Backspace or Delete). A node with tasks still running is not deleted: " +
      `${quoted(t("canvas.gate.handling"))}`,
    `A group's menu has ${quoted(t("canvas.contextMenu.copy"))}, ${quoted(t("canvas.contextMenu.duplicate"))}, ` +
      `${quoted(t("canvas.group.ungroup"))}, ${quoted(t("canvas.contextMenu.rename"))}, ` +
      `${quoted(t("canvas.group.lock"))} or ${quoted(t("canvas.group.unlock"))}, ` +
      `${quoted(t("canvas.contextMenu.addToAgent"))} and ${quoted(t("canvas.contextMenu.deleteGroup"))}, which ` +
      `deletes the group with everything in it (${quoted(t("canvas.group.ungroup"))} keeps the members). A ` +
      `locked group has no ${quoted(t("canvas.group.ungroup"))} or ${quoted(t("canvas.contextMenu.rename"))}; ` +
      "its members cannot be moved, deleted or dragged out, but their contents and names can still change. After " +
      "dragging a box over one or more nodes, a frame covers them until you click empty canvas; right-clicking " +
      `inside that frame opens ${quoted(t("canvas.group.group"))} (only when, notes aside, every selected node ` +
      "is loose -- not a group and not inside one -- and there are at least two), " +
      `${quoted(t("canvas.miniTool.video.join.label"))} (only when, groups aside, two or more are selected and every one is a video, or every ` +
      "one a sound, holding something; see the Mini-tools section), " +
      `${quoted(t("canvas.contextMenu.copy"))}, ${quoted(t("canvas.contextMenu.duplicate"))}, ` +
      `${quoted(t("canvas.contextMenu.addToAgent"))} and ${quoted(t("canvas.contextMenu.deleteSelection"))} ` +
      "instead of a node's own menu, so click empty canvas first to reach a node's menu. " +
      "With nodes picked one by one with Cmd/Ctrl-click, right-clicking one opens that node's own menu. A note's " +
      `menu has ${quoted(t("canvas.nodeMenu.lock"))} or ${quoted(t("canvas.nodeMenu.unlock"))}, ` +
      `${quoted(t("canvas.contextMenu.addToAgent"))} and ${quoted(t("canvas.contextMenu.deleteNode"))}.`,
    "",
    "## Recording sound",
    `Right-click a sound node, empty or not, and choose ${quoted(t("canvas.nodeMenu.record"))}: a panel headed ` +
      `${quoted(t("canvas.record.title"))} opens under the node, and the browser or the system may ask to allow the microphone. ` +
      "A locked node refuses it.",
    `- Before recording: a list picks the microphone, the wave moves with the sound coming in, and the switch ` +
      `${quoted(t("canvas.record.denoise"))}, on at first, removes background noise; its hint is ` +
      `${quoted(t("canvas.record.denoiseOn"))} when on and ${quoted(t("canvas.record.denoiseOff"))} when off. Both choices are kept ` +
      "for next time in this browser. When the open microphone is unplugged before recording begins, another one is opened if there is one, " +
      "and a countdown stops. The picked one is opened again when it is back, and while the one in use is the system's default, a change of " +
      "that default opens the new one; once the countdown starts, neither of these two changes the microphone. " +
      `The bottom row says how long a recording can be. ${quoted(t("canvas.record.start"))} counts down 3 seconds first; ` +
      `${quoted(t("canvas.record.cancel"))} stops the countdown.`,
    `- While recording: the bottom row shows the time, with ${quoted(t("canvas.record.pause"))}, which turns into ` +
      `${quoted(t("canvas.record.resume"))}, and ${quoted(t("canvas.record.stop"))}. At the longest length it stops by itself and keeps what was recorded, ` +
      `and when the microphone is unplugged it says ${quoted(t("canvas.record.unplugged"))}`,
    `- After stopping: the recording can be played in the panel. ${quoted(t("canvas.record.use"))} puts it into the node as a WAV file and closes the panel ` +
      `(${quoted(t("canvas.record.replaces"))} shows when the node already holds sound; the old sound stays in the node's ` +
      `${quoted(t("canvas.nodeMenu.history"))}), and ${quoted(t("canvas.record.redo"))} throws it away and starts over. Nothing reaches the node before ` +
      `${quoted(t("canvas.record.use"))}.`,
    `Once recording has begun, clicking elsewhere on the canvas does not close the panel: a click on another node only selects it, and neither that ` +
      `click nor placing a proposal opens a panel by itself. Closing the panel, or opening another one, asks ` +
      `${quoted(t("canvas.record.discardTitle"))} with ${quoted(t("canvas.record.keep"))} and ${quoted(t("canvas.record.discard"))}. ` +
      `From the countdown until the recording is used or discarded, the undo and redo buttons at the bottom ${end} are greyed, and the undo and redo ` +
      `keys and deleting the node are stopped with ${quoted(t("canvas.record.held"))} While the recording is on its way into the node, ` +
      `the keys, deleting the node and opening another panel are stopped with ${quoted(t("canvas.record.using"))}`,
    `When the microphone cannot be used the panel says why, with ${quoted(t("canvas.record.retry"))} to try again once it is put right: ` +
      `${quoted(t("canvas.record.deniedTitle"))} (it has not been allowed in the browser or in the system's settings; the panel says where), ` +
      `${quoted(t("canvas.record.missingTitle"))} (none is connected; once one is, it opens by itself) or ${quoted(t("canvas.record.unavailableTitle"))} (another app may be using it; another microphone can be picked there, and it opens at once). ` +
      `${quoted(t("canvas.record.unloadedTitle"))} means the page has to be refreshed first, which ${quoted(t("applicationError.reload"))} there does.`,
    "",
    "## Pose images",
    `Right-click a picture node, empty or not, and choose ${quoted(t("canvas.nodeMenu.pose"))}: a panel headed ${quoted(t("canvas.pose.title"))} opens under the ` +
      "node, where people and animals are posed and drawn into a picture for later pictures and videos to follow. It takes no credits.",
    "- The white picture is where they stand. Drag a body to move it, or press one to choose it: round handles then show at a person's head, neck, hands, " +
      "elbows, knees and feet, or at an animal's head, shoulders, tail, legs and feet, and dragging one bends that part without changing its length. The square at the frame's " +
      `top-right corner makes the whole figure larger or smaller. Under the picture are ratio buttons and the width ${quoted(t("canvas.emptyImage.width"))} ` +
      `and height ${quoted(t("canvas.emptyImage.height"))} in pixels.`,
    `- ${quoted(t("canvas.pose.addPerson"))} and ${quoted(t("canvas.pose.addAnimal"))} (${quoted(t("canvas.pose.kinds.dog"))}, ${quoted(t("canvas.pose.kinds.cat"))} or ${quoted(t("canvas.pose.kinds.horse"))}) ` +
      `put one more in. The list under them holds everyone, the one in front on top, each called by its kind and a number, such as ${quoted(t("canvas.pose.kinds.person"))} and 1; ` +
      `it says ${quoted(t("canvas.pose.empty"))} when there is nobody. A row's buttons name themselves on hover: ${quoted(t("canvas.pose.forward"))}, ${quoted(t("canvas.pose.backward"))}, ` +
      `${quoted(t("spaces.threeD.duplicate"))} and ${quoted(t("spaces.threeD.delete"))}. Past the most one picture holds, adding says ${quoted(t("canvas.pose.full", { max: poseCap }))}.`,
    `- Below the list are the settings of the chosen one, or ${quoted(t("canvas.pose.choose"))} while none of them is chosen. ${quoted(t("canvas.pose.pose"))} has ready poses to start ` +
      `from: ${quoted(t("spaces.threeD.pose.stand"))}, ${quoted(t("spaces.threeD.pose.sit"))}, ${quoted(t("spaces.threeD.pose.walk"))}, ${quoted(t("canvas.pose.preset.run"))}, ` +
      `${quoted(t("canvas.pose.preset.squat"))}, ${quoted(t("canvas.pose.preset.kneel"))}, ${quoted(t("spaces.threeD.pose.lie"))} and ${quoted(t("spaces.threeD.pose.wave"))} for a person; a dog or a cat has ` +
      `the first four and ${quoted(t("canvas.pose.preset.lieAnimal"))}, and a horse has the same with ${quoted(t("canvas.pose.preset.rear"))} in place of sitting. ` +
      `${quoted(t("canvas.pose.facing"))} is ${quoted(t("canvas.pose.facings.front"))}, ${quoted(t("canvas.pose.facings.back"))}, ${quoted(t("canvas.pose.facings.left"))} or ${quoted(t("canvas.pose.facings.right"))}, ` +
      `and the button beside it, ${quoted(t("canvas.pose.flip"))} on hover, mirrors the pose. A person also has ${quoted(t("canvas.pose.gender"))} (${quoted(t("canvas.pose.female"))} or ` +
      `${quoted(t("canvas.pose.male"))}), ${quoted(t("canvas.pose.age"))} (${quoted(t("canvas.pose.ages.child"))}, ${quoted(t("canvas.pose.ages.teen"))}, ${quoted(t("canvas.pose.ages.adult"))} or ` +
      `${quoted(t("canvas.pose.ages.elder"))}) and a ${quoted(t("canvas.pose.height"))} slider; everyone has a ${quoted(t("canvas.pose.build"))} slider, from ${quoted(t("canvas.pose.builds.slim"))} ` +
      `through ${quoted(t("canvas.pose.builds.ordinary"))} and ${quoted(t("canvas.pose.builds.sturdy"))} to ${quoted(t("canvas.pose.builds.heavy"))}. Fingers and faces are not posed here: ` +
      "say them in the prompt.",
    "- While the panel is open, undo and redo act on the poses only, whether by the keys, the two arrows at the panel's top or the two on the canvas. " +
      "Delete takes the chosen one out and Cmd+D or Ctrl+D copies it; neither touches the node.",
    `- The round button with an upward arrow draws the picture into this node, whose old picture stays in its ${quoted(t("canvas.nodeMenu.history"))}; a locked node ` +
      "refuses it and the panel stays open with the poses. The X or Esc closes the panel without a change. Opened again on a pose image, the panel has everyone " +
      "as they were; on any other picture it starts with one person standing.",
    "- To use it, connect it into a picture or video node and mention it with @ in the prompt. The colours only tell the parts of a body apart, so what the " +
      "picture means is written out in words, sent ahead of the prompt by itself; hovering the mention or its chip shows the picture with those words " +
      `under it, headed ${quoted(t("canvas.pose.note"))}. They go only with a mention: picked into a slot such as a first frame, a pose image is sent as a plain picture.`,
    "",
    "## Notes",
    `${quoted(t("menu.item.comment"))} (a speech bubble) in the ${start} menu leaves a note on the canvas: press it, ` +
      "and the button turns solid and the pointer turns into a speech bubble; click a spot and a small box in " +
      `the note colour opens there with ${quoted(t("canvas.annotation.placeholder"))}. Shift+Enter starts a new ` +
      "line; Enter posts the note (with nothing typed it does nothing); Esc or clicking away drops it. Before " +
      "clicking a spot, Esc, a right-click or pressing the button again cancels. A posted note is a small round " +
      "bubble showing its author's picture, or the first letter of their name, with a count of replies at its top right once " +
      "anyone replies. Clicking it opens the note and its replies, with a " +
      `${quoted(t("canvas.annotation.replyPlaceholder"))} box under them unless the note is locked; clicking the ` +
      "bubble again, Esc or clicking elsewhere closes it. Typing a reply shows " +
      `${quoted(t("canvas.annotation.cancel"))} and ${quoted(t("canvas.annotation.save"))} under the box; ` +
      `${quoted(t("canvas.annotation.save"))} or Enter posts it, Shift+Enter starts a new line. With words in the ` +
      "box, the first Esc clears them; closing the note any other way keeps an unsent reply for when it is " +
      "opened again. " +
      mentionsReach("the box that writes a note, a reply or a rewrite", "note", true) +
      postedShows("A note, reply or rewrite", "in its place (a new note as a faded bubble, which turns to a red mark if it cannot be written; clicking it shows its words)") +
      "The note and each " +
      "reply have their own three dots: the author's offer " +
      `${quoted(t("canvas.annotation.edit"))}, which opens the words in a box with ` +
      `${quoted(t("canvas.annotation.cancel"))} and ${quoted(t("canvas.annotation.save"))}, and ` +
      `${quoted(t("canvas.annotation.delete"))}; the project's Owner gets ` +
      `${quoted(t("canvas.annotation.delete"))} on anyone's. ${quoted(t("canvas.annotation.delete"))} on the ` +
      "note itself removes the whole note with every reply. An edited entry is marked " +
      `${quoted(t("canvas.annotation.edited"))}. A locked note shows no three dots. ` +
      assignsToAgent("a robot icon before the note's own three dots", "note") +
      "Deleting someone else's note from the canvas, unless you own the project, shows " +
      `${quoted(t("canvas.gate.notYours"))}`,
    `Below a thin line the ${start} menu has a keyboard icon, ${quoted(t("menu.item.shortcuts"))}, which opens a ` +
      "list of the canvas's keyboard shortcuts and pointer gestures in groups: editing, grouping, selecting and " +
      "moving, the view, drawing tools, and leaving a mode. Each entry names an action and its keys, two entries " +
      "to a line, with the ⌘ and ⇧ symbols on a Mac and Ctrl+ and Shift+ elsewhere. A Commenter or Viewer can open it too and " +
      "sees only the entries that work for them. Below a line at its bottom, " +
      `${quoted(t("canvas.shortcuts.onSelect"))} has two switches, ${quoted(t("canvas.shortcuts.generateBelow"))} and ` +
      `${quoted(t("canvas.shortcuts.toolsAbove"))}, both on until turned off; each account keeps them in its own ` +
      "browser, and a Commenter or Viewer does not see them.",
    "",
    "## Moving around the canvas",
    `At the bottom ${end} of a canvas is a bar, ${start} to ${end}: ` +
      `${quoted(t("viewportToolbar.undo"))} and ${quoted(t("viewportToolbar.redo"))} (curved arrows); ` +
      `${quoted(t("viewportToolbar.zoomOut"))} (a minus), the zoom percentage and ` +
      `${quoted(t("viewportToolbar.zoomIn"))} (a plus); ${quoted(t("viewportToolbar.fit"))} (four corner ` +
      `brackets), which frames every node; ${quoted(t("viewportToolbar.tidyUp"))} (two boxes joined by a line), ` +
      "which arranges the whole canvas; " +
      `${quoted(t("viewportToolbar.snap.label"))} (a grid, off at first) and ` +
      `${quoted(t("viewportToolbar.minimap.label"))} (on at first), each a solid square while on. Clicking the ` +
      `percentage (hovering it shows ${quoted(t("viewportToolbar.zoomReset"))}) lists 10%, 25%, 50%, 100%, 150%, ` +
      "200%, 400% and 800%, and has a box to type any value from 10 " +
      `to 800 and press Enter. The minimap can be dragged to move the view and scrolled to zoom. The ${start} menu ` +
      "and this bar slide out of sight while nodes are being picked for a panel. Each space reopens where you " +
      "left it; one never opened before frames all its nodes.",
    `${quoted(t("viewportToolbar.tidyUp"))} lays the whole canvas out along its connections: each set of ` +
      "connected nodes from left to right, upstream first, one set under another in the order they stood, and " +
      "nodes with no connection in rows below them. A group moves as one with its members in place, a note standing on " +
      "a node goes along with it, and other notes stay. Locked nodes and nodes someone else is dragging stay where " +
      `they are and nothing is laid over them, and a notice counts them: ${quoted(t("canvas.gate.lockedStay", { count: 1 }))} or ` +
      `${quoted(t("canvas.gate.remoteStay", { count: 1 }))} The view then frames everything, one Cmd/Ctrl+Z takes it all back, ` +
      "and pressing it again on a tidy canvas moves nothing. It is dimmed for people who can only view and while " +
      "the canvas has fewer than two unlocked nodes or groups to arrange.",
    "Drag a node, a group or a note to move it; with snap to grid on, a dragged node lands on the grid. " +
      "Right after clicking a node or dragging a box over several, the arrow keys move what is selected a " +
      "little at a time and further with Shift (with snap to grid on, one grid dot at a time, or four with " +
      "Shift); undo takes back one press, or all of a key held down. A " +
      `locked one does not move and shows ${quoted(t("canvas.gate.locked"))} Picture, video, sound and text ` +
      "nodes cannot be resized: zoom the canvas to see them larger. Only a group has resize handles.",
    "Scroll to pan, or hold Space and drag (while typing in a text node, over the task list or the history " +
      "panel, or inside an open note, scrolling scrolls that instead; over a generation panel only its prompt " +
      "box keeps the scroll, and anywhere else on the panel scrolling pans the canvas, panel and all). A text node whose words do not fit fades out at the bottom: " +
      "double-click its words to type in it and scroll the rest into view (a locked text node does not open: " +
      "unlock it first). Pinch or hold Ctrl and scroll to " +
      "zoom. Cmd/Ctrl with plus or minus zooms the whole browser " +
      "page, not the canvas. Except while nodes are being picked for a panel or a note is being placed, click a " +
      "node to select it and Cmd/Ctrl-click to add or remove one. Cmd/Ctrl+A does not select every node. " +
      "Backspace or Delete, once the space was the last thing clicked and nothing is being typed in (see " +
      "the Making nodes section for handing the keys back from this chat), removes the selected nodes and connections; " +
      "locked ones, " +
      "ones with tasks still running and notes you may not delete stay, and a message says why. Other people in " +
      "the same space show as named pointers and as name tags on what they have selected.",
    "",
    "## Generating",
    generatingLine(),
    `Right-click such a node and choose ${quoted(t("canvas.nodeMenu.generate"))}: the ` +
      "generation panel opens just below the node. A click that leaves a picture, video or sound node the only " +
      "one selected (sticky notes beside it do not count) opens it too, unless " +
      `${quoted(t("canvas.shortcuts.generateBelow"))} is off in the shortcuts list; dragging a node, drawing a box ` +
      "or clicking with Cmd/Ctrl or Shift held selects without opening it. The canvas does not move when it opens: " +
      `if part of it is out of view, drag the canvas. The panel closes with the X at its top-${end}, once a run you started is accepted, when another ` +
      "panel opens on the canvas, or when the node stops being selected; while you are picking nodes for it, " +
      "clicking other nodes keeps it open. Esc inside the panel does not close it; right after the node itself " +
      "was clicked, Esc deselects the node and the panel closes with it. When the model list cannot be loaded, the panel " +
      `does not open and a message says why: ${quoted(t("canvas.generatePanel.catalogUnavailable"))}, or ` +
      `${quoted(t("canvas.generatePanel.catalogOffline"))}`,
    "In a picture, video, music or sound-effect panel's bottom row a pill shows a number, 1 unless changed; it opens " +
      `1, 2 and 4, how many results a run makes as one task (Suno, two songs a request: 2 by default, or 4); ` +
      `${modeName("tts")} and ${modeName("voice_clone")} make one result each run, with no such pill. The price is one request's ` +
      "price per request the count needs; a failed result is not charged. After a run of more than one, the node shows the " +
      "first that succeeded and a row of small pictures hangs below it, one per result (a sound shows a music note), a " +
      "failed one marked and saying why when pointed at; pointing at one previews it, a video or sound playable, and " +
      "clicking one puts it on the node, which connected nodes then use. The row is hidden when zoomed out too far " +
      "to click and while a panel is open on the node. When two or more succeeded, the square right of the first row, whose " +
      `tip reads ${quoted(t("canvas.resultStrip.split", { count: 2 }))} with that number, puts each successful result ` +
      `in a node of its own to the right, named such as ${t("canvas.nodeNamePrefix.SPLIT-RESULTS")}-1- and the node's name, in a new group named ${t("canvas.nodeNamePrefix.SPLIT-RESULTS")}- and ` +
      "the node's name, a line from the node to each. Each press makes another such group further right; one " +
      "undo takes a split back.",
    `${sentenceStart(start)} of the X is ${quoted(t("canvas.textFullscreen.editPrompt"))} (two arrows pointing out to opposite corners), ` +
      "shown while the panel has a prompt box: it opens the prompt box on show (the open shot, or the lyrics or style " +
      "box) in a large window over the page, where it is typed in as in the panel, @ included, while the box in the " +
      `panel reads ${quoted(t("canvas.textFullscreen.inProgress"))}; ${quoted(t("canvas.textFullscreen.exit"))} at the ` +
      `window's top ${end}, Esc or clicking outside it closes it.`,
    `${sentenceStart(start)} of that is a button with a layout icon whose tip reads ${quoted(t("canvas.template.title"))}. It ` +
      "opens a list under that heading of creative goals; a goal holding several templates shows how many and, pointed at, " +
      "opens them, each a name with a line under it; a goal holding one is that template itself, its line under the " +
      "goal's name: clicking it applies the template, or, when the template has styles, pointing at it opens them. " +
      `${templateMenuLine("image", "A picture node")} ${templateMenuLine("video", "A video node")} ` +
      `${templateMenuLine("audio", "A sound node")} ${quoted(t("canvas.template.goal.film-styles"))} are ${modeName("t2i")} only: picking one sets the node to ` +
      `${modeName("t2i")} and draws from the prompt's words alone, with no picture of the user's. A template whose model this ` +
      `deployment lacks reads ${quoted(t("canvas.template.unavailable"))}, cannot be picked and opens no list. Any other template with styles ` +
      "is not picked itself: pointing at it opens one more list, its styles; a set with categories has a row of category " +
      `buttons on top (${quoted(t("spaces.document.styles.picker.all"))} first) that filters the list, and a set with pictures ` +
      `shows a small picture for each style, four to a row; while they load it reads ${quoted(t("common.loading"))} and when they cannot be loaded it reads ` +
      `${quoted(t("canvas.template.styleLoadFailed"))} and picking applies nothing. Picking a style applies the template and ` +
      "writes that style's description as a paragraph after the template's own words in the prompt; picking another style " +
      "for the same node replaces it, as picking a template again does. That paragraph is tinted, with a line along " +
      "one side, and starts with the style's small picture (its name, for a set without pictures); pointing at the picture " +
      "shows the style's name, and while the paragraph's words differ from the words the style wrote a dot sits on the " +
      "picture and the name says it was edited. The style's words stay one paragraph: Enter in their middle does nothing, " +
      "Enter at their start or end starts a new line before or after them, and lines pasted or dragged into them join " +
      "them as one line. Clicking the picture opens the set's styles under an item that removes it, " +
      `${quoted(t("canvas.template.styleRemove.film-styles"))} for a film style and ${quoted(t("canvas.template.styleRemove.impact-accents"))} ` +
      "for an impact accent: picking a style there changes that node's style, keeping the rest of its words, and the " +
      "removing item takes the style's paragraph out; one undo brings either back. " +
      `On a locked node clicking the picture opens no list and shows ${quoted(t("canvas.gate.locked"))} Picking a template sets ` +
      "the panel's mode, model and settings to the template's and replaces that mode's prompt with the " +
      "template's; nothing asks first. A template with a shot list picks " +
      `${quoted(t("canvas.generatePanel.storyboard.multi"))} under ${quoted(t("canvas.generatePanel.storyboard.shots"))} in a video node's settings pill ` +
      "and writes the shots in place of the prompt, each with its seconds and its words. A dialogue template " +
      "writes its lines in place of the prompt, each for its speaker. The pictures it needs are " +
      "@'d in the prompt: a picture already " +
      "connected to the node is used as it is; for one that is missing, an empty node is placed to the left, " +
      "connected and @'d, and a note at the top of the prompt says what to put in it (with a shot list, at the " +
      "top of the first shot). A picture the template marks optional may be left empty and its note says so: the " +
      "paragraph of the prompt that @'s it stands on its own, is greyed while that node holds no picture and is " +
      "then left out of what generation gets, and hovering it says it is sent once that node holds a picture; " +
      "once a picture is put in the node, the paragraph is sent again. A template may also place " +
      "picture, video or sound nodes to the left that generate first, connected and @'d; a note at the top of the prompt " +
      "says to generate them first. A template may also place a text node to the left holding words already " +
      "written, such as a script, with ✏️ marks where the user fills something in; the user edits those words in " +
      "the node itself. It is connected and @'d in each prompt that uses it, and its words go to the model with " +
      "that prompt; one connected to a song model's lyrics box is @'d there instead, its words being the lyrics. " +
      "Applying the template again where that text node is already connected leaves its words as they are. " +
      "A picture or sound such a template generates for one of the model's slots, such as " +
      "the first or end frame, the character or the audio the face speaks, is connected but not @'d, and its note says " +
      "to pick it into that slot once it has generated. A template that needs a " +
      "video, picture or sound in one of the model's slots places an empty node for it, connected but not @'d, " +
      "with a note saying what to put in it and to pick it into that slot; when a node holding one is already " +
      "connected to the node, it goes straight into the slot instead. A template may also place nodes to the " +
      "right that take the node's result once it has generated, connected to it, such as a sound made from the " +
      "video, or nodes beside it with no connection, such as the other sections of a score. When a template places " +
      "nodes that take what it needs, a picture already " +
      "connected to the node is connected to them as well, also when the node itself does not use it. A template that brings " +
      "files of its own places them as nodes to the left as well, connected and @'d, and one with steps to take " +
      "after it generates also places a text node listing them. Picking it " +
      "again on the same node reuses what it placed before. When the nodes or the panel, grown around the prompt, " +
      `reach under the ${start} menu, the toolbar at the bottom ${end} or the minimap, the view moves them into ` +
      "sight, zooming out only as far as that takes. The new nodes go beside the node even where other nodes " +
      "already are, so they may cover them. Inside a group, the new nodes join the group; outside one, they join " +
      "the unlocked group the template's nodes from an earlier pick are in, or else two or more " +
      "new nodes are put in a new group named after the template, so they can be dragged aside together. When the " +
      "group they join holds nodes from an earlier pick, they line up on those nodes, so a node put back returns to " +
      "its place. On a " +
      `locked node nothing changes and it shows ${quoted(t("canvas.gate.locked"))} Inside a locked group that ` +
      `would need a new node, nothing changes either and it shows ${quoted(t("canvas.template.groupLocked"))} ` +
      `If placing fails, it shows ${quoted(t("canvas.template.applyFailed"))} When the prompt has places left to fill, the message ` +
      `${quoted(t("canvas.generatePanel.editProposalMarks"))} appears. They can change anything after.`,
    `Fill in what the panel asks for, then press the round button with an upward arrow at the ${end} end of the ` +
      "panel's bottom row. Usually that is the prompt; some modes also need a source slot filled, a voice or " +
      "speakers picked, or a connected node mentioned in the prompt (see Mentions). If something is missing, " +
      "pressing it shows a message saying what, such as " +
      `${quoted(t("canvas.generatePanel.refuseExecuteNoPrompt"))}, ` +
      `${quoted(t("canvas.generatePanel.refuseExecuteNoVoice"))} or ` +
      `${quoted(t("canvas.generatePanel.errorNoSourceImage"))} The music modes may ask ` +
      `${quoted(t("canvas.generatePanel.refuseExecuteNoStyle"))}, ${quoted(t("canvas.generatePanel.lyricsMissing"))} ` +
      `or ${quoted(t("canvas.generatePanel.refuseExecuteNoReference"))}. On the video panel's ` +
      `${quoted(t("canvas.generatePanel.storyboard.multi"))} ` +
      "(the Inside the generation panel section), the shots take the prompt's place, and pressing it may say " +
      `${quoted(t("canvas.generatePanel.refuseStoryboardShotEmpty", { shot: 2 }))}, ` +
      `${quoted(t("canvas.generatePanel.refuseStoryboardDurationMismatch", { shots: 6, total: 5 }))} or ` +
      `${quoted(t("canvas.generatePanel.refuseStoryboardTooMany", { limit: 6 }))}. Each model also caps how long its text ` +
      "may be; past that, pressing it says the limit, and the panel shows no counter.",
    "Once pressed, the run can still be refused by the server with one of these (the star in the top bar " +
      "shows the credit balance):",
    `  - ${quoted(t("canvas.generatePanel.errorCredits"))}`,
    `  - ${quoted(t("membership.limit.storage"))}, as a dialog (see the When something is wrong section)`,
    `  - ${quoted(t("canvas.generatePanel.errorUnavailable"))}`,
    `  - ${quoted(t("canvas.generatePanel.errorFailed"))}`,
    "  - when a monthly spend limit the Studio's admin set is reached, with no button, since adding credits does " +
      "not lift a limit (see the When something is wrong section); for the person's own limit the message names " +
      "its amount and the day it resets, for the Studio's total only the day it resets; rarely it says only " +
      `${quoted(t("credits.refusal.spendCap"))}`,
    "  - a sentence naming the model and, when a count says it, the limit the run breaks there, such as how many " +
      "characters or lines its text may have; otherwise it says the model can't take the run as set up and to change " +
      "the settings or pick another model",
    "When the run finishes, its result replaces what the node held. A run makes one result unless the panel's " +
      "count pill asks for more. " +
      "To get another, open the panel again and press the upward-arrow button: it can start while an earlier task is still " +
      "running, each finished result replaces what the node holds in turn, and the earlier ones stay in its " +
      `${quoted(t("canvas.nodeMenu.history"))}.`,
    "The node itself shows no task state; a small column of icons appears just past the node's right edge, " +
      "level with its top, one icon for each " +
      "state that has tasks, uploads included: a spinning circle (running), a circle with a tick (done), a circle " +
      "with an X (failed), a clock (expired). Hovering one shows how many; clicking it opens a list headed " +
      `${quoted(t("canvas.task.status.running"))}, ${quoted(t("canvas.task.status.done"))}, ` +
      `${quoted(t("canvas.task.status.failed"))} or ${quoted(t("canvas.task.status.expired"))}, each row saying ` +
      "when it started or ended; the list closes with its X or Esc. Zoomed far out, only the spinning icon remains. A running task shows how long " +
      "it has run; an expired one says " +
      `${quoted(t("canvas.task.expired"))} (${quoted(t("canvas.task.lateResult"))} when a result came late). ` +
      "Each row opens with a small outlined badge naming the kind of task, its icon then its word: " +
      `${quoted(t("canvas.task.kind.upload"))} with an up arrow, followed by the file's name; ` +
      `${quoted(t("canvas.task.kind.generate"))} with a sparkle, ${quoted(t("canvas.task.kind.understand"))}, ` +
      `or ${quoted(t("canvas.task.kind.transcribe"))} with a caption icon, each ` +
      `followed by the model's name; or a tool's own icon and name, with nothing after it. At the line's ${end} end is who started it, ` +
      `${quoted(t("canvas.task.you"))} for your own. A done row offers ` +
      `${quoted(t("canvas.task.action.finish"))}, which takes the row away (its result is already on the ` +
      `node); a failed one says why and offers ${quoted(t("canvas.task.action.retry"))} for an upload still at ` +
      `hand, and ${quoted(t("canvas.task.action.clear"))}; a video tool's failed row (including one that says ` +
      `${quoted(t("canvas.task.failure.cancelled"))}) or expired row offers only ${quoted(t("canvas.task.action.clear"))}; ` +
      "run the tool again from its panel; any other expired one offers " +
      `${quoted(t("canvas.task.action.view"))} when a late result came, which opens the node's history at that ` +
      `result so you can restore it, and ${quoted(t("canvas.task.action.clear"))}.`,
    "Each person runs only so many tasks at once, a number that comes with the membership of the Studio's admin; " +
      "a task past it waits its turn and starts by itself when an earlier one ends, and the time it waits does " +
      "not count against its two hours. A node with a waiting task shows an hourglass in that column (below the " +
      `spinning circle when some of its tasks already run); hovering it shows ${quoted(t("canvas.task.status.waiting"))} with how many, and why: ` +
      `${quoted(t("canvas.task.waitReasonEachLimit", { count: 2, limit: 2 }))} (it counts the running tasks of whoever started each one, against the Studio's limit; in the list ` +
      `a row someone else started says so of that person, and your own rows read ${quoted(t("canvas.task.waitReasonLimit", { limit: 2 }))}) — clicking it opens the ${quoted(t("canvas.task.status.waiting"))} ` +
      `list, which holds only the waiting tasks (the ${quoted(t("canvas.task.status.running"))} list holds only those already running); each row there says ${quoted(t("canvas.task.status.waiting"))}, shows no running time and ` +
      `offers ${quoted(t("common.cancel"))}, which ends it as ${quoted(t("canvas.task.failure.cancelled"))} A task ` +
      "that has started running cannot be cancelled; pressing it then says " +
      `${quoted(t("canvas.task.alreadyStarted"))} A node with a waiting task cannot be deleted, as with a running one.`,
    "",
    "## Inside the generation panel",
    opensGenerationPanel() +
      `The top row holds the tool buttons, each an icon over its name, with an X at the far ${end} that closes the ` +
      "panel. Below it, only when there are some, is a strip of chips: one for each node connected into this one. " +
      "A chip shows a thumbnail or type icon, the source node's name and a small X; a chip the current mode or " +
      "model cannot use is faded, and hovering a chip previews it. On a connected node's chip the X deletes that " +
      "connection from the canvas. Then the prompt box. On a model that takes no " +
      `prompt, the line ${quoted(t("canvas.generatePanel.promptNotUsed"))} stands in its place. On the music modes the box is ` +
      `labelled ${quoted(t("canvas.generatePanel.musicStyleLabel"))}, and some music models add a second box ` +
      `labelled ${quoted(t("canvas.generatePanel.musicLyricsLabel"))} under it. Only one of the two is open at a ` +
      "time: the other is a row with its name and the first line of its words, and clicking that row opens it " +
      "and folds the open one. The style box is the open one when the panel opens. Suno shows one box: " +
      `${quoted(t("canvas.generatePanel.promptLabel.songDescription"))} while ${quoted(t("canvas.generatePanel.param.mode"))} ` +
      `is ${modelValueName("Description")}, ${quoted(t("canvas.generatePanel.musicLyricsLabel"))} while it is ${modelValueName("Own lyrics")}.`,
    `The bottom row, ${start} to ${end}: the mode (for example ${modeName("t2i")}); the ` +
      `model's maker icon and name; a pill showing the current settings (for example 1K · 1:1 · ${modelValueName("Medium")}, or ` +
      `${quoted(t("canvas.generatePanel.videoParams"))} or ${quoted(t("canvas.generatePanel.audioSettings"))} ` +
      "when there is nothing to list yet; when the model's name or the pill is cut short, hovering it shows the " +
      `whole name or every setting); then at the ${end} end the credit ` +
      "estimate, a star with a number that may read ≥ or ≤ a number, or so much per 1K characters, and is missing " +
      "when no estimate is available; and the round button with an upward arrow. On the picture panel a model " +
      `with no settings shows the pill as ${quoted(t("canvas.generatePanel.imageParams"))}; on the video and ` +
      "sound panels such a model shows no pill. When the studio runs the model on a key its payer brought, the " +
      `estimate shows a key mark with ${quoted(t("canvas.generatePanel.ownKeyLabel"))} for the payer and ` +
      `${quoted(t("canvas.generatePanel.studioKeyLabel"))} for everyone else, and the run takes no credits; hovering it ` +
      `reads ${quoted(t("canvas.generatePanel.usesOwnKey"))} or ${quoted(t("canvas.generatePanel.usesStudioKey"))}. ` +
      "A video tool that runs a model (removing a background, erasing, expanding, lip sync) still takes credits for processing the video " +
      "when the model runs on such a key: its footer, and the estimate beside " +
      `${quoted(t("canvas.miniTool.videoUI.trackObject"))} in erasing, show the key mark with ${quoted(t("canvas.generatePanel.ownKeyLabel"))} ` +
      `or ${quoted(t("canvas.generatePanel.studioKeyLabel"))}, a plus, the credits star and the processing credits, and hovering it reads ` +
      `${quoted(t("canvas.generatePanel.usesOwnKeyProcessing"))} or ${quoted(t("canvas.generatePanel.usesStudioKeyProcessing"))}.`,
    `The mode list of a picture node holds ${IMAGE_GENERATION_MODES.map(modeName).join(", ")}; of a video node, ` +
      `${VIDEO_GENERATION_MODES.map(modeName).join(", ")}; of a sound node, ${AUDIO_GENERATION_MODES.map(modeName).join(", ")}, ` +
      "each shown only while a model this deployment reaches backs it.",
    `${modeName("panorama")} makes one picture, twice as wide as it is tall, of everything around a spot, to be looked around in from the node's menu ` +
      `(${quoted(t("canvas.nodeMenu.viewPanorama"))}, see the Node menus section). The prompt only describes the place and where one stands in it; the ` +
      "shape and the way the picture closes on itself are seen to. To keep a place the user has a picture of, connect that picture and @ it in the " +
      "prompt, with a model that says it takes a reference image: one picture at most.",
    `Bringing your own keys: where the deployment has it on, ${quoted(t("byok.heading"))} in the account menu on the studio pages opens a ` +
      "dialog where an account adds its own keys, one per upstream. The upstreams are listed side by side, each " +
      "saying what its key runs: the OpenRouter key runs every language model and the picture, video and sound models " +
      "OpenRouter serves; the key of each other upstream runs the picture, video, sound and 3D models it serves. An " +
      "OpenRouter key also shows what is left on it and how much it has spent, in all and this month. The dialog's " +
      "other tab picks, model by model, which upstream holding a key runs it, OpenRouter included. A studio's runs use the keys of whoever pays for it: the owner's own on a personal " +
      "studio, the Studio Admin's on a team studio. A run on such a key takes no credits for its model calls, but an " +
      "Agent message or a web animation run still needs credits above zero, since web search, image search and page " +
      "reading, and a web animation's rendering, are paid in credits; with none the message or run is turned away " +
      "and says so. When the key fails, the run fails and its task or the Agent's reply says which upstream and " +
      "whose key it was, and what to do: change the key or top up at that upstream, pick another upstream for the " +
      "model in that dialog, run it again when its key was replaced, or try again later when the upstream is " +
      "limiting requests or cannot be reached; on the Studio Admin's key, ask the Studio Admin. " +
      "Such a run never moves to the platform's keys.",
    "Clicking the mode lists the modes this node's type offers; picking one changes which models are offered. " +
      "Clicking the model's name lists the current mode's models, each with its maker's icon, its name and a line " +
      "saying what it is good at; picking one switches to it. Mode and model together decide which slot buttons " +
      "and settings show. A setting written as words, such as a negative prompt or a voice description, is a box " +
      "that wraps and grows with its words up to four lines, then scrolls; Enter or clicking away keeps it, and " +
      "Shift+Enter starts a new line. Each model keeps its own settings on the node: switching to another model shows that " +
      "model's settings (its defaults if never set, so a voice has to be picked again), and switching back " +
      "brings the earlier ones back. Switching mode returns to the model last used in that mode, and to that " +
      "mode's own prompt: each mode keeps its own words (and, for music, its own lyrics), so a mode never typed " +
      "in shows an empty box.",
    `- Picture panel: tool ${quoted(t("canvas.generatePanel.reference"))}. A model that takes style images adds, after a thin divider, ` +
      `a ${quoted(t("canvas.generatePanel.style"))} button: click it, then up to three pictures on the canvas, ` +
      `while the banner reads ${quoted(t("canvas.generatePanel.selectStyleFromCanvas"))}; each click adds one ` +
      "and picking ends by itself with the third. A picture already in the area stays dim and cannot be " +
      "picked twice. Each picked picture shows as a small picture with an X that takes it out, and while " +
      "there is room one more place, a plus over a count such as 2/3, picks more. Once three are in, " +
      "there is no room: take one out with its X before picking another. The pictures are copies, and the " +
      "run follows their look. Switching to a model that takes no style images hides the area; the pictures " +
      "stay on the node and come back with a model that takes them. A " +
      "model built around style images will not run with none and says " +
      `${quoted(t("canvas.generatePanel.errorNoStyleImage"))}. Clicking the settings pill opens ` +
      "whichever of " +
      `${quoted(t("canvas.generatePanel.resolution"))} and ${quoted(t("canvas.generatePanel.ratio"))} the model ` +
      "has, and any settings of the model's own, such as quality. A model with camera settings adds, at the " +
      `bottom of that popover, a row named ${quoted(t("canvas.generatePanel.camera"))}: it reads ` +
      `${quoted(t("canvas.generatePanel.switchOff"))} while the camera is off and lists the four settings while ` +
      "it is on, and the pill then ends in the same word. Clicking the row opens a panel beside the popover, " +
      `headed ${quoted(t("canvas.generatePanel.camera"))} with a switch, ` +
      `${quoted(t("canvas.generatePanel.switchOff"))} at first, and wheels for ${quoted(t("canvas.generatePanel.lens"))}, ` +
      `${quoted(t("canvas.generatePanel.focalLength"))} and ${quoted(t("canvas.generatePanel.aperture"))} as ` +
      "well as the camera itself; the wheels only apply while the switch reads " +
      `${quoted(t("canvas.generatePanel.switchOn"))}.`,
    `- Video panel: tool ${quoted(t("canvas.generatePanel.reference"))}, then after a thin divider one button ` +
      "for each source slot. " +
      "A model that takes style images adds the same style area at the end, after its own thin divider, and it " +
      "works as on the picture panel. Style pictures never count as a reference the model needs: a model that " +
      "will not run without one still needs it mentioned with @. The " +
      "settings pill shows values such as 16:9 · 720p · 8s; clicking it opens " +
      `${quoted(t("canvas.generatePanel.ratio"))}, ${quoted(t("canvas.generatePanel.resolution"))}, ` +
      `${quoted(t("canvas.generatePanel.duration"))} (one button per length, or a slider showing the seconds beside ` +
      "it when the model offers more than eight lengths), " +
      `${quoted(t("canvas.generatePanel.storyboard.shots"))} on models ` +
      `that take shots in the mode, a ${quoted(t("canvas.generatePanel.generateAudio"))} ` +
      "switch on models that can, and any settings of the model's own. A setting the model does not have is left " +
      "out. A switch of the model's own that runs a higher tier of the model (Prime on HappyWan) has a line under it " +
      "saying what it does; while it is on, its name is in the settings pill's summary like any other setting. On HappyWan, " +
      `picking 4K turns Prime on and holds it there (${quoted(t("canvas.generatePanel.force.prime_4k"))}), and picking HDR under ` +
      `${quoted(t("canvas.generatePanel.param.dynamic_range"))}, right under the resolution, holds the resolution at 4K (${quoted(t("canvas.generatePanel.force.hdr_4k"))}), ` +
      `so Prime is on as well; on MAGI-2, a mode with an end frame holds the resolution at 1080p (${quoted(t("canvas.generatePanel.force.last_frame_1080p"))}). ` +
      "A held setting is dimmed and says which one holds it, with a lock, on the row of its name. Some " +
      `picture and video models end with ${quoted(t("canvas.generatePanel.param.relaxed_moderation"))}, off unless the ` +
      "user turns it on, which loosens the model's content moderation and can change the price. Only a Project whose " +
      "Studio Admin's account has a signed enterprise agreement can turn it on; for anyone else the switch is dimmed, " +
      `and clicking it opens ${quoted(t("canvas.generatePanel.relaxedModeration.title"))}, a dialog with the email ` +
      `applying for one already written: ${quoted(t("canvas.generatePanel.relaxedModeration.copy"))} copies it, ` +
      `${quoted(t("canvas.generatePanel.relaxedModeration.write"))} opens it in the user's mail app. The switch is not ` +
      "there for a model that runs on the payer's own key, and only the user can turn it on. A run with it on, pressed " +
      `from mainland China, does not go out: the user is told ${quoted(t("canvas.task.failure.relaxed_moderation_region"))}`,
    `- ${draftModels} have a ${quoted(t("canvas.generatePanel.param.draft"))} switch at ` +
      `the top of their settings, with ${quoted(t("canvas.generatePanel.draft.hint", { days: draftDays }))} under it; it is ` +
      "there only where the model runs on our gateway. While it is on, the resolution is held at 480p: the other " +
      `resolutions are dimmed, ${quoted(t("canvas.generatePanel.force.draft_480p"))} with a padlock sits beside the ` +
      "heading and clicking a dimmed one says the same, the settings pill starts with the draft and still lists the ratio, 480p, the length and the rest, and the " +
      "estimate is the 480p one. A node showing a draft has " +
      `${quoted(t("canvas.generatePanel.draft.badge", { days: draftDays }))} above its top-${end} corner, on the line its name is on, ` +
      `counting down, or ${quoted(t("canvas.generatePanel.draft.badgeExpired"))} once it can no longer be finished ` +
      "(left out while the node is zoomed out too narrow for it); " +
      "each draft result in its result strip is marked too. Clicking the badge opens the node's generation panel, " +
      `whose top strip ${quoted(t("canvas.generatePanel.draftFinal.title"))} offers the final's resolutions to pick from, or names the one there is beside ` +
      `the title (${finalResolutions}), shows the estimate and ` +
      `has ${quoted(t("canvas.generatePanel.draftFinal.execute"))}, with ${quoted(t("canvas.generatePanel.draftFinal.note", { model: sampleFinal }))} ` +
      "under it, which names the model the draft's final is made with, whatever model the panel now shows; the final lands on the same node as its new content, the draft stays in its history and can be put " +
      `back. An expired draft's strip reads ${quoted(t("canvas.generatePanel.draftFinal.expired"))} and its button cannot ` +
      "be pressed.",
    `- On a video model that reads camera commands (MiniMax H3), a ${quoted(t("canvas.generatePanel.cameraCommands"))} ` +
      "pill with a four-arrow icon follows the settings pill. Clicking it opens the commands laid out in rows by " +
      `axis (for example ${["Truck left", "Pan right", "Push in", "Static shot"].map(modelValueName).join(", ")}); ` +
      `a pane at the top reads ${quoted(t("canvas.generatePanel.cameraCommandsPreviewHint"))} until a command is ` +
      "hovered or reached with Tab, then plays that command's clip and keeps the last one. Clicking a command picks it and shows its pick order after its " +
      "name, clicking it again drops it. Picking the other direction of the same row replaces the one picked, and " +
      `${modelValueName("Static shot")} and any movement replace each other. Up to three can be picked; at three, the picked commands stay clickable to drop them, and every other ` +
      "command that would not replace a pick greys out. " +
      "The picks show as their bracket beside the count at the bottom. " +
      `${quoted(t("canvas.generatePanel.cameraCommandsInsert"))} writes the picks into the prompt as one bracket, ` +
      "such as [Push in,Zoom out], at the caret last left in the prompt box, or at its end if none was; on " +
      `${quoted(t("canvas.generatePanel.storyboard.multi"))} it goes into the open shot. The bracket is ordinary text ` +
      "that can be edited or deleted. Inserting again adds another bracket, and separate brackets run in the order " +
      "they appear in the prompt.",
    `- The ${quoted(t("canvas.generatePanel.storyboard.shots"))} row in the video panel's settings pill, under ` +
      `${quoted(t("canvas.generatePanel.duration"))}, shown where the model takes shots in the mode: ` +
      `${["t2v", "i2v", "ref"].map(modeName).join(", ")} on the models that take shots, never in ` +
      `${["first_last", "animate", "talking_head"].map(modeName).join(", ")}. It offers ${quoted(t("canvas.generatePanel.storyboard.single"))} ` +
      `and ${quoted(t("canvas.generatePanel.storyboard.multi"))}, with the description of ${quoted(t("canvas.generatePanel.storyboard.multi"))} under the row while it is picked; the settings ` +
      `pill adds the picked one's name (16:9 · 720p · 8s · ${t("canvas.generatePanel.storyboard.multi")}) while it is not ` +
      `${quoted(t("canvas.generatePanel.storyboard.single"))}, which sends the prompt box as one shot. ` +
      `${quoted(t("canvas.generatePanel.storyboard.multi"))} (${t("canvas.generatePanel.storyboard.multiHint")}): ` +
      "the prompt box gives way to one card per shot, and " +
      "picking it with no shots lays out two, splitting the video's length. A card, such as " +
      `${quoted(t("canvas.generatePanel.storyboard.shot", { n: 1 }))}, has a minus and a plus around its ` +
      `seconds, ${quoted(t("canvas.generatePanel.storyboard.removeShot"))}, and a box, ` +
      `${quoted(t("canvas.generatePanel.storyboard.shotPlaceholder"))}, that takes @ mentions like the prompt. ` +
      "Only one shot is open at a time, the first when the panel opens: each other shot is one row showing its " +
      "number, its seconds and the first line of its words, and its minus, plus and " +
      `${quoted(t("canvas.generatePanel.storyboard.removeShot"))} still work there. Clicking a row opens that ` +
      "shot and folds the open one; an added shot opens; removing the open shot opens the one after it, or the " +
      "one before it when it was the last; and " +
      "clicking a chip in the strip puts it in the open shot's box. Under the " +
      `cards, in the middle, is ${quoted(t("canvas.generatePanel.storyboard.addShot"))}. The shots' seconds keep ` +
      "adding up to the video's length: the plus takes a second from another shot and the minus gives one to " +
      "the shot after it, or to the one before it on the last shot, so the minus is greyed at one second or " +
      "when there is only one shot, and the plus is greyed when no other shot has a second to spare. Holding either down keeps moving seconds until it is let go or greyed. In the " +
      "settings pill a duration shorter than the number of shots is greyed, or out of the duration slider's reach, and picking another one, or another " +
      "model, re-splits the shots. A duration shortened while the shots were not showing can leave fewer seconds than shots; " +
      "they then stay as they were and pressing generate says they do not add up: remove shots until there are " +
      "no more shots than seconds, and the rest are re-split, or pick a duration at least as long as the number " +
      `of shots. When no shot can be added, ${quoted(t("canvas.generatePanel.storyboard.addShot"))} gives way to ` +
      `${quoted(t("canvas.generatePanel.storyboard.shotCapReached", { max: 6 }))} at six shots, or ` +
      `${quoted(t("canvas.generatePanel.storyboard.noSecondToSpare"))} when the video has no more seconds than ` +
      "there are shots; " +
      `${quoted(t("canvas.generatePanel.storyboard.removeShot"))} is greyed while only one shot is left. ` +
      "An image-to-video model also shows its first frame slot here, and a reference model takes the nodes the " +
      "shots mention. The run sends the shots and the nodes mentioned in them. Picking " +
      `${quoted(t("canvas.generatePanel.storyboard.single"))} brings the prompt box back with its words, and the ` +
      `shots are kept for next time; a mode or model that takes no shots hides the ${quoted(t("canvas.generatePanel.storyboard.shots"))} row and the shots, and one ` +
      "that takes them shows them again.",
    `- Sound panel: tool ${quoted(t("canvas.generatePanel.reference"))}, then the source slots. In the prompt a ` +
      "connected text node can be mentioned, and on a model that takes reference pictures or sounds a connected one " +
      `of the kinds it takes as well: Seed Audio 1.5 in ${modeName("tts")} takes connected pictures and sounds, and Seed ` +
      "Audio 1.5 Video to Audio takes connected sounds only; anything else connected shows as a faded chip and goes in through a slot " +
      "where the model has one. The lyrics box mentions text only. On a model with voices the settings pill shows a speaker icon and the current voice and " +
      "settings, for example Alex · 1.00x, or " +
      `${quoted(t("canvas.generatePanel.voicePlaceholder"))} until a voice is picked; clicking it opens rows such ` +
      `as ${quoted(t("canvas.generatePanel.audioVoice"))}, which opens the voice list beside it with ` +
      `${quoted(t("canvas.generatePanel.voiceSearchPlaceholder"))} and a play button on each voice that has a ` +
      "sample; on a model whose samples come in several languages a menu marked " +
      `${quoted(t("canvas.generatePanel.voiceSampleLanguage"))} beside the search box picks the language the samples ` +
      "play in, starting from the one the user last picked there, else the interface language; it changes only what the user hears there, and the speech " +
      "generated is in the language of the script; " +
      `sliders such as ${quoted(t("canvas.generatePanel.voiceSpeed"))}, ` +
      `${quoted(t("canvas.generatePanel.voiceVolume"))}, ${quoted(t("canvas.generatePanel.voiceSimilarity"))} ` +
      `and ${quoted(t("canvas.generatePanel.voiceStability"))} (marked ` +
      `${["Creative", "Natural", "Robust"].map(modelValueName).join(", ")} along it) when the model has ` +
      "them; a sound " +
      `effect's ${quoted(t("canvas.generatePanel.sfxDuration"))}; and any settings of the model's own, where a ` +
      `setting that is a list opens beside it with ${quoted(t("canvas.generatePanel.itemsAdd"))} for another ` +
      "entry and an X on each to remove it. When " +
      `voices cannot be loaded the list shows ${quoted(t("canvas.generatePanel.voiceError"))} with ` +
      `${quoted(t("canvas.generatePanel.voiceRetry"))}.`,
    `On models that can read a dialogue, ${quoted(t("canvas.generatePanel.audioReadingMode"))} offers ` +
      `${quoted(t("canvas.generatePanel.audioReadingSingle"))} or a dialogue for a number of speakers. Picking ` +
      "the dialogue turns the voice row into one row per speaker, " +
      `${quoted(t("canvas.generatePanel.audioSpeakerRow", { n: 1 }))}, ` +
      `${quoted(t("canvas.generatePanel.audioSpeakerRow", { n: 2 }))} and so on, each showing that speaker's ` +
      "name and voice, each led by a dot in the colour that speaker's lines carry in the prompt box. Opening a speaker's row shows a box for the speaker's name at the top and the same voice " +
      "list as the single voice below it; picking a voice sets it and closes the list. In the dialogue the prompt " +
      "box holds one line per turn: each line starts with a small button showing a coloured dot and the name of " +
      "who says it, which opens the speakers, each with its voice beside its name and the line's own speaker highlighted, to pick another, and the rest of the line is only the words said; " +
      "the names are put in front when it is sent, so no name or colon is typed. A line with no words yet shows " +
      "in grey the name of whoever says it, as a hint to write their line. Enter at the end of a line starts " +
      `a new line for the other speaker, and so does ${quoted(t("canvas.generatePanel.dialogueAddLine"))} under the ` +
      `lines; pointing at a line shows an X at its ${end} end that deletes it, except on the only line. Words ` +
      "already in the box stay when switching between one voice and the dialogue; a line typed or pasted as a " +
      "speaker's name and a colon goes to that speaker with the name taken off. Pressing generate with no line " +
      `written shows ${quoted(t("canvas.generatePanel.refuseExecuteNoLines"))}, and with the speakers not filled in ` +
      `shows ${quoted(t("canvas.generatePanel.refuseExecuteNoSpeakers"))}. A setting a model needs written, such as the ` +
      "voice description of the voice design model, emptied in its box, asks to fill that setting in first when generate is pressed. On other " +
      "models the pill shows only their settings. Picking a model that has just been taken away shows " +
      `${quoted(t("canvas.generatePanel.modelUnavailable"))} A sound node made by an older version of the ` +
      "product shows only " +
      `${quoted(t("canvas.generatePanel.audioLegacyNoPrompt"))} A picture or video node that old shows no ` +
      "prompt box; make a new node instead.",
    "",
    "## Source slots",
    opensGenerationPanel() +
      "Some modes and models take a particular source in a place of its own and show a button for each, after the " +
      "divider, an icon over its name, which says on hover what to pick. On the video panel: " +
      `${quoted(t("canvas.generatePanel.firstFrame"))}, ${quoted(t("canvas.generatePanel.endFrame"))}, ` +
      `${quoted(t("canvas.generatePanel.characterImage"))}, ${quoted(t("canvas.generatePanel.drivingVideo"))}, ` +
      `${quoted(t("canvas.generatePanel.drivingAudio"))}, ${quoted(t("canvas.generatePanel.sourceVideo"))}, ` +
      `${quoted(t("canvas.generatePanel.leftAudio"))} and ${quoted(t("canvas.generatePanel.rightAudio"))}. On ` +
      `the sound panel: ${quoted(t("canvas.generatePanel.sourceRecording"))} (a recording whose voice the model changes, ` +
      `keeping its words and timing), ${quoted(t("canvas.generatePanel.refAudio"))}, ` +
      `${quoted(t("canvas.generatePanel.sourceVideo"))}, ${quoted(t("canvas.generatePanel.moodImage"))}, ` +
      `${quoted(t("canvas.generatePanel.musicSong"))}, ${quoted(t("canvas.generatePanel.musicMelody"))} and ` +
      `${quoted(t("canvas.generatePanel.musicVocal"))}. A melody does not mix with the other references: for a model that ` +
      `takes one, the sound panel's settings hold ${quoted(t("canvas.generatePanel.param.compose_from"))}, where ` +
      `${modelValueName("Style & references")} shows ${quoted(t("canvas.generatePanel.musicSong"))}, ${quoted(t("canvas.generatePanel.musicVocal"))} and ` +
      `the ${quoted(t("canvas.generatePanel.musicStyleLabel"))} box, and ${modelValueName("Melody")} shows only ` +
      `${quoted(t("canvas.generatePanel.musicMelody"))} and the lyrics. The picture panel's only one is its style area, which ` +
      "holds up to three pictures and works its own way (see the picture panel in the Inside the generation panel section), and the video panel shows " +
      "the same area for a model that takes style images: each click adds one, " +
      "and a picture is taken out with its X, never replaced. Every other slot holds one node, as follows. " +
      "Which ones show depends on " +
      "the mode and model. Some must be " +
      "filled before a run; others are optional. Press a slot's button, then click a node on the canvas: the bar " +
      `at the top says what to pick, such as ${quoted(t("canvas.generatePanel.selectFirstFrameFromCanvas"))}, ` +
      "with a target-like icon beside the words that pans the view back to the node whose panel is picking, " +
      "and only nodes that fit stay lit. The node's content is copied into the slot and picking ends. A slot " +
      "holding a picture, or a video with a cover, shows that picture in place of its icon and name; a slot " +
      "holding a sound, or a video without a cover, keeps its icon and name and its border stands out more. To " +
      "replace it, press the filled slot and click another node. If the mode or model changes while picking and the " +
      `slot is no longer shown, picking ends with ${quoted(t("canvas.generatePanel.pickEnded"))} ` +
      `(${quoted(t("canvas.generatePanel.pickEndedByPeer"))} when someone else changed it). Pressing the slot again ` +
      `while picking, Esc, or ${quoted(t("canvas.generatePanel.exitSelect"))} in the bar at the top stops picking ` +
      "without a change. The X on a filled slot empties it. A required slot left empty stops the run with a " +
      `message naming it, such as ${quoted(t("canvas.generatePanel.errorNoFirstFrame"))}, while the upward-arrow button ` +
      "stays active. A slot holds a copy and needs no connection or mention. A node never takes its own " +
      "content: it stays unlit while its own panel is picking, and it cannot connect to itself. To work from a " +
      "node's picture, make a new node from it (drag from its right dot to empty canvas and pick the type), then " +
      "open the new node's panel: where the mode has a slot for it, such as a first frame, press that slot and " +
      "click the first node; otherwise mention the first node in the prompt.",
    "",
    "## Connections",
    "Picture, video, sound and text nodes show a small dot on their left and right edges; while the node is the " +
      "only one selected (notes aside) and no tool is open on it, a plus stands just outside each edge in its place. " +
      "It works the same either way. " +
      "Groups and notes have none. Drag from a node's right dot to another node's left dot, or click one dot and then the other; the " +
      "first node then shows as a chip in the second node's generation panel. A pair that is not allowed snaps " +
      "back with a message naming the two kinds. What may connect into each node:",
    ...connectionLines(),
    "A text node does not generate, so nothing uses what is connected into it; into a sound node a connected text " +
      "node can be @'d, and a connected picture or sound too on a model that takes them as references. Anything " +
      "else connected into a sound node shows faded in the strip above the prompt; a model that reads one takes it " +
      "in its own slot, picked there. A node's connections have a limit; past it a " +
      "new one is refused with a message naming the limit.",
    opensGenerationPanel() +
      `In it, ${quoted(t("canvas.generatePanel.reference"))} lets you click nodes on the canvas ` +
      `to connect them; ${quoted(t("canvas.generatePanel.exitSelect"))} in the bar at the top, Esc, or pressing ` +
      `${quoted(t("canvas.generatePanel.reference"))} again stops. To remove a connection, select it and press the ` +
      `scissors at its middle, right-click it and choose ${quoted(t("canvas.edge.delete"))}, or press the X on ` +
      "its chip in the panel. Removing a connection also removes every mention of that node from the prompt: " +
      "at once from every box of the mode on screen, folded ones included, and from another mode's prompt, or " +
      "from the shots while they are not showing, the next time that box is shown.",
    "",
    "## Mini-tools",
    `Right-click a picture, video or sound node and point at ${quoted(t("canvas.nodeMenu.tools"))}: a list opens to ` +
      `its ${end} with every tool for that kind of node, each an icon and a name. Text, 3D and web nodes, groups and ` +
      "notes have no such row. The tools are:",
    ...miniToolLines(),
    "What each video tool's panel holds, how video tools keep their settings and how they wait for a video being " +
      "prepared: see the Video mini-tools section.",
    "A click that leaves a picture, video or sound node the only one selected also shows a bar of these tools above " +
      "it: the first five tools of the right-click list, and " +
      `${quoted(t("canvas.toolsBar.more"))} for a menu of the rest. The bar does not show ` +
      "while the node holds nothing yet or while one of its tools is open on it, and not when " +
      `${quoted(t("canvas.shortcuts.toolsAbove"))} is off in the shortcuts list. It follows the node; if part of it is ` +
      "out of view, drag the canvas.",
    "Choosing a tool opens its panel under the node, in the place the generation panel opens; the two never show " +
      "together. The panel is headed with the tool's name and holds that tool's settings, a box to pick a second " +
      "piece of media from the canvas when the tool needs one (picking works as in the generation panel, and a " +
      "required one must be filled before the upward-arrow button works; a small X on a filled box empties it), and for some " +
      "tools a text box. A crop shows a box with " +
      "eight handles on the node and takes a ratio and a size in pixels in the panel; the size is the box's, " +
      "inside the picture, so a crop never makes the picture larger. " +
      "Every box a tool draws on a picture (a crop, an expand frame, an erase selection) works alike: drag a handle to " +
      "resize it, drag inside a crop or erase box to move it, and press Esc while dragging to put it back as it was; once the box is " +
      "clicked, the arrow keys move it, Cmd or Ctrl with an arrow moves its right or bottom edge to make it wider, narrower, " +
      "taller or shorter, and Delete clears it (on a grown expand frame, dragging the picture or the arrows move the picture inside " +
      "it, and for a video they move the frame around the video; Delete puts the frame back over the picture). While such " +
      "a box shows, the node's connection dots are hidden. Rotating turns and flips the " +
      "picture on the node as you press. Adjusting gives a slider for each setting, starting at zero, in four " +
      `groups headed ${quoted(t("canvas.miniTool.adjustGroup.light"))}, ${quoted(t("canvas.miniTool.adjustGroup.color"))}, ` +
      `${quoted(t("canvas.miniTool.adjustGroup.detail"))} and ${quoted(t("canvas.miniTool.adjustGroup.effects"))}, and ` +
      "opening it zooms the canvas in until the node and its panel fill the view (no closer than shows the " +
      "picture or video at its own pixels, and never out). The node shows the result as the sliders move, on a video while it plays too; " +
      "while a video is being adjusted, its play bar shows only while the pointer is on the picture. " +
      `${quoted(t("canvas.miniTool.panel.reset"))} at the bottom of the panel, by the cost, puts every one back to zero, and holding ` +
      `${quoted(t("canvas.miniTool.panel.compare"))} next to it shows the picture as it was until you let go; these two and the ` +
      "upward-arrow button stay greyed out while they are all at zero. A video in HDR comes out of an adjust as an ordinary SDR " +
      `one, the way the node plays it. ${quoted(t("canvas.miniTool.image.inpaint.label"))}, ` +
      `${quoted(t("canvas.miniTool.image.erase.label"))} and ${quoted(t("canvas.miniTool.image.sketch.label"))} ` +
      "take the drawing straight on the node: drag " +
      `with the left button to draw. Their panel starts with a row of icons whose names show on hover: ` +
      `${quoted(t("canvas.miniTool.draw.brush"))}, ${quoted(t("canvas.miniTool.draw.rect"))}, ` +
      `${quoted(t("canvas.miniTool.draw.ellipse"))} and ${quoted(t("canvas.miniTool.draw.eraser"))}, then ` +
      `${quoted(t("canvas.miniTool.draw.undo"))}, ${quoted(t("canvas.miniTool.draw.redo"))} and ` +
      `${quoted(t("canvas.miniTool.draw.clear"))}. Below are a ${quoted(t("canvas.miniTool.draw.size"))} slider, ` +
      "which the [ and ] keys also move a step at a time, and a row of colour dots: " +
      `${quoted(t("canvas.miniTool.draw.maskColor"))} on the tools that paint a mask, which only changes how the ` +
      `mask looks on screen, or ${quoted(t("canvas.miniTool.draw.color"))} on the sketch, which is painted into ` +
      "the picture. A rectangle or ellipse fills on a mask and is an outline on a sketch; the eraser removes only " +
      "what was drawn. While the panel is open, Cmd+Z or Ctrl+Z and the undo and redo in the view bar step through " +
      "the drawing, and the upward-arrow button stays greyed out until something is drawn. " +
      `${quoted(t("canvas.miniTool.image.expand.label"))} puts a frame with eight handles over the ` +
      "picture: drag them out past its edges, and once the frame is larger the picture can be dragged inside it. " +
      `The panel's ${quoted(t("canvas.miniTool.param.aspect.label"))} offers ${quoted(t("common.freeRatio"))}, 1:1, 2:3, 3:2, 3:4, 4:3, ` +
      "9:16 and 16:9; picking a ratio reshapes the frame around the picture and puts the picture back where it " +
      `sits on the node, while ${quoted(t("common.freeRatio"))} only unlocks the ratio and leaves the frame and the picture where they are; a ` +
      `ratio the model cannot make that large is greyed out and says ${quoted(t("canvas.miniTool.panel.ratioTooLarge"))} ` +
      "on hover. Under the ratios the result's size reads in pixels, following the frame as it is dragged. " +
      "Below is a box for what to fill in, which can be left empty. The upward-arrow button stays greyed out until " +
      "the frame reaches past the picture, and the node's task icons are hidden while the frame shows. " +
      `${quoted(t("canvas.miniTool.video.cut.label"))} on a video or a sound, and erasing on a video, pick a span on a time strip: ` +
      "the clip's filmstrip or waveform with two bars marking where the span starts and ends. Drag a bar to move that " +
      "end, press the bare strip to move the playhead there, or drag along it to mark a new span; the span is kept " +
      "once the mouse is let go, and Esc or leaving the window while dragging out a new span keeps the old one. " +
      `${quoted(t("canvas.miniTool.videoUI.rangeStart"))} and ${quoted(t("canvas.miniTool.videoUI.rangeEnd"))} below ` +
      "take typed seconds, with the span's length after them; a time that cannot be kept turns red and holds the upward-arrow button back. " +
      `${quoted(t("canvas.miniTool.image.grid.label"))} draws the cut lines on the picture and has two sliders, ` +
      `${quoted(t("canvas.miniTool.param.rows.label"))} and ${quoted(t("canvas.miniTool.param.cols.label"))}, ` +
      "each from 1 to 8 and starting at 3. Every tile starts picked, with a round check mark in its corner; a " +
      "tile too small on screen for the mark shows none until the canvas is zoomed in. Clicking a tile on the " +
      "picture, or its check mark, leaves it out and darkens it, and clicking again picks it back. A line under the sliders counts the tiles picked out of all of them, with a button that reads " +
      `${quoted(t("canvas.miniTool.grid.pickNone"))} while every tile is picked and ` +
      `${quoted(t("canvas.miniTool.grid.pickAll"))} otherwise. Changing the rows or columns, or the picture ` +
      "changing, picks every tile again. The upward-arrow button stays greyed out at 1 by 1 and while no tile is picked. " +
      `${quoted(t("canvas.miniTool.image.upscale.label"))} for a picture first asks ${quoted(t("canvas.generatePanel.param.method"))}: ` +
      `${quoted(t("canvas.miniTool.image.upscale.variant.detail"))}, ${quoted(t("canvas.miniTool.image.upscale.variant.natural"))} or ` +
      `${quoted(t("canvas.miniTool.image.upscale.variant.lossless"))}, with a line under the settings saying what the picked way does, ` +
      "and the settings below change with the way. The first two offer " +
      `three output sizes, 2K, 4K and 8K, each showing the pixel size it comes to on that picture (its long edge ` +
      "becomes 2048, 4096 or 8192); a size no larger than the picture, or past what the model makes, is greyed out, " +
      `and when none can be used pressing the upward-arrow button says ${quoted(t("canvas.miniTool.panel.noUsableTier"))} Below the ` +
      `sizes, ${quoted(t("canvas.generatePanel.param.creativity"))} runs from staying close to the picture to adding ` +
      `detail of its own. ${quoted(t("canvas.miniTool.image.upscale.variant.lossless"))} asks ` +
      `${quoted(t("canvas.generatePanel.param.desired_increase"))}, 2x or 4x, a factor that would make the picture larger than ` +
      "8192 by 8192 pixels in total area greyed out (when both are, pressing the upward-arrow button says " +
      `${quoted(t("canvas.miniTool.panel.noUsableFactor"))}), and has a ${quoted(t("canvas.generatePanel.param.preserve_alpha"))} switch. ` +
      `${quoted(t("canvas.miniTool.image.extract.label"))} cuts one thing out of a picture onto a transparent background: its box ` +
      "takes what to cut out, and left empty it cuts out the main subject; " +
      `${quoted(t("canvas.generatePanel.param.force_background_removal"))} and ${quoted(t("canvas.generatePanel.param.autocrop"))} are switches. ` +
      `${quoted(t("canvas.miniTool.image.layers.label"))} takes a flat picture apart into its base and its layers, each layer cropped to ` +
      "what it holds on a transparent background: its box says how to divide the picture and can be left empty, " +
      `${quoted(t("canvas.miniTool.image.layers.count"))} is the most it makes, from 2 to 100, which is what the price goes by, and ` +
      `${quoted(t("canvas.generatePanel.param.resolution"))} sets the size. All of them land on one new node ` +
      "with the row of small pictures a run of more than one result has (see the Generating section), here eight to a row " +
      "and scrolling past three rows; nothing records where a layer sat in the picture. " +
      `${quoted(t("canvas.miniTool.image.angle.label"))} opens the ${quoted(t("canvas.generatePanel.cameraAngle.title"))} ` +
      "control: a small 3D view with the picture on a card in the middle and a camera on a sphere round it. Dragging " +
      "moves the camera under the pointer, round and over the card; the wheel moves it nearer or further; with the " +
      "view focused, the arrow keys step it round and up or down, and + and - step it nearer and further. On release " +
      "it settles on the nearest of the poses the model makes: eight sides (front, the subject's own right, back, the " +
      "subject's own left and the four between) at four heights from a low angle to a high angle, and three distances " +
      `from a close-up to a wide shot. The pose's name (${["Front", "Eye level", "Medium shot"].map(modelValueName).join(", ")} and so on) ` +
      "shows above the view, three sliders beside the view follow it, and " +
      `${quoted(t("canvas.generatePanel.cameraAngle.reset"))} puts it back to the front, at eye level, at a medium ` +
      "shot. The sliders still work when the view cannot load, which it then says in place of the view: " +
      `${quoted(t("canvas.generatePanel.cameraAngle.loadFailed"))} ` +
      `${quoted(t("canvas.miniTool.image.relight.label"))} opens a wider panel in two columns: on the ${start} a ` +
      `${quoted(t("canvas.miniTool.relight.lightTitle"))} sphere, whose dot is the light, glowing in the colour chosen, with ` +
      `${quoted(t("canvas.generatePanel.param.light_azimuth"))} and ${quoted(t("canvas.generatePanel.param.light_elevation"))} ` +
      `sliders; on the ${end} a ${quoted(t("canvas.miniTool.relight.referenceTitle"))} box for a picture whose light to copy, ` +
      `then ${quoted(t("canvas.generatePanel.param.light_color"))} as a row of colour dots named on hover, the last of ` +
      "which opens a colour picker for any colour, " +
      `${quoted(t("canvas.generatePanel.param.light_intensity"))}, ${quoted(t("canvas.generatePanel.param.light_quality"))} ` +
      `and ${quoted(t("canvas.generatePanel.param.resolution"))}. With a reference picked, it shows large on the ${start} in ` +
      `place of the sphere, the ${quoted(t("canvas.miniTool.relight.lightTitle"))} heading keeps its name with ` +
      `${quoted(t("canvas.miniTool.relight.sourceFromReference"))} beside it, and the ` +
      `light comes from it; colour, intensity and quality left on ${modelValueName("Auto")} follow it too, and ` +
      `setting one overrides it. ${quoted(t("canvas.miniTool.image.restyle.label"))} needs one to three pictures under ` +
      `${quoted(t("canvas.miniTool.image.restyle.slotTitle"))}, picked from the canvas, and has ` +
      `${quoted(t("canvas.generatePanel.param.resolution"))} and ` +
      `${quoted(t("canvas.generatePanel.param.quality"))}. ${quoted(t("canvas.miniTool.image.quickEdit.label"))} has ` +
      `only a box for what to change, which must be filled, and ${quoted(t("canvas.generatePanel.param.resolution"))}; ` +
      "the picture itself stays as it was. On these three other tools a box at the bottom takes anything to add and " +
      `can be left empty. ${quoted(t("canvas.miniTool.image.series.label"))} makes several pictures that belong together from this one: its box, ` +
      "which must be filled, says what each shows; reference pictures, up to nine, can be picked from the canvas; " +
      `${quoted(t("canvas.generatePanel.param.max_images"))} goes up to 14, one fewer for each reference picked; then ` +
      `${quoted(t("canvas.generatePanel.param.aspect_ratio"))}, where ${modelValueName("Same as source")} keeps the nearest shape to this picture's, and ` +
      `${quoted(t("canvas.generatePanel.param.resolution"))}. They land on one new node together, as the layers of ` +
      `${quoted(t("canvas.miniTool.image.layers.label"))} do. ` +
      `${quoted(t("canvas.miniTool.audio.separate.label"))} asks ${quoted(t("canvas.generatePanel.param.split"))}: ` +
      `${quoted(t("canvas.miniTool.audio.separate.variant.vocals"))} makes two new nodes, ${quoted(t("canvas.miniTool.audio.separate.variant.stems"))} three, ` +
      `${quoted(t("canvas.miniTool.audio.separate.variant.suno_vocals"))} two and ` +
      `${quoted(t("canvas.miniTool.audio.separate.variant.suno_instruments"))} twelve, one for each instrument group, a group the song does not use arriving as a near-silent ` +
      "track, a line under the choice naming them; on the other splits a node whose kind of sound the clip does not have " +
      "says so and the others still get theirs. " +
      `${quoted(t("canvas.miniTool.audio.extend.label"))} continues a song: a line on its waveform marks ` +
      `${quoted(t("canvas.generatePanel.param.continue_at"))}, ten seconds before the end (halfway on a song shorter than twenty seconds) ` +
      "until dragged, with that time and " +
      "the whole length under it, and the part after the line dimmed; the box under it, " +
      `headed ${quoted(t("canvas.generatePanel.musicLyricsLabel"))}, takes the lyrics the continuation sings ` +
      "and must be filled, followed by the version, Max mode, title, style and styles to leave out. It makes two new nodes. " +
      `${quoted(t("canvas.miniTool.video.translate.label"))} dubs the speech into the ${quoted(t("canvas.generatePanel.param.language"))} ` +
      "picked from a searchable list, each language named in the interface language, keeping each speaker's voice, and " +
      `takes a ${quoted(t("canvas.generatePanel.param.glossaries"))} of terms and how to say them; the dubbed video goes into a new node. ` +
      `${quoted(t("canvas.miniTool.video.upscale.label"))} for a video first asks ${quoted(t("canvas.generatePanel.param.method"))}: ` +
      `${quoted(t("canvas.miniTool.video.upscale.variant.standard"))} and ${quoted(t("canvas.miniTool.video.upscale.variant.degraded"))} ` +
      `take ${quoted(t("canvas.generatePanel.param.target_resolution"))} and a clip no longer than ten minutes; ` +
      `${quoted(t("canvas.miniTool.video.upscale.variant.creative"))} takes ${quoted(t("canvas.generatePanel.param.upscale_factor"))}, ` +
      `${quoted(t("canvas.generatePanel.param.creativity"))} and a box for the detail to bring out, which can be left empty, and only an MP4 ` +
      "clip of up to 60 seconds, 50 MB and 2560 by 1440; it enlarges up to 5 times while adding detail and up to 3 times while faithful to " +
      "the source, and its slider ends sooner on a large clip (3.8 times for 720p, 2.5 for 1080p), at the largest size the model makes; on another clip pressing the upward-arrow button says why. " +
      `${quoted(t("canvas.miniTool.video.restore.label"))} cleans a damaged video: ` +
      `${quoted(t("canvas.generatePanel.param.repair"))} picks what to fix, then ${quoted(t("canvas.generatePanel.param.target_resolution"))}, ` +
      "and a box describing the scene can be left empty (for old film, the period, place and colours guide the colours); it takes clips of up to two minutes. " +
      `${quoted(t("canvas.miniTool.video.replace.label"))} puts the character from one to three pictures, picked from the canvas, in place of the ` +
      "person in the video, keeping its motion, timing and sound; it has " +
      `${quoted(t("canvas.generatePanel.param.resolution"))}, ${quoted(t("canvas.generatePanel.param.fps"))} and ` +
      `${quoted(t("canvas.generatePanel.param.save_audio"))}, and a box for how to place the character that can be left empty. ` +
      "Each of these makes one new node. " +
      `${quoted(t("canvas.miniTool.video.join.label"))} puts clips end to end into one, videos on a video node and ` +
      "sounds on a sound node. Opened from the menu of several selected clips (see the Node menus section), it lists " +
      "them as they lie on the canvas, left to right and, in one column, top to bottom; opened from one node's " +
      "tools, it starts with that clip alone. The panel stays under the node it was opened on and shows the clips " +
      `in a numbered row headed ${quoted(t("canvas.miniTool.panel.joinClips"))}, each with its name and length; hovering a clip previews and plays it: drag one to change the order, take one out while more ` +
      "than two are left, or press the add box at the end of the row to pick another from the canvas, until the " +
      `row is full. ${quoted(t("canvas.miniTool.param.crossfade.label"))} blends each clip into the next over that ` +
      "many seconds, at most half the shorter of the two; when a short clip holds the slider below its usual top, a line under it says how far it goes and why. " +
      "Once every clip's length is known, the bottom line starts with how long the joined result runs, which follows the crossfade. " +
      `With one clip the panel says ${quoted(t("canvas.miniTool.panel.joinNeedsClip"))} and the upward-arrow button stays greyed out. ` +
      `Opened on more clips than a join takes, it says how many it takes, such as ${quoted(t("canvas.miniTool.panel.joinTooMany", { n: joinCap }))}, under the row and again on pressing the upward-arrow button, until clips are taken out. The result is ` +
      "one new node to the right of the clip furthest right, connected to every clip still on the canvas. " +
      `On a video with transparency, such as a background removal result, ${quoted(t("canvas.miniTool.video.cut.label"))}, ` +
      `${quoted(t("canvas.miniTool.video.join.label"))}, ${quoted(t("canvas.miniTool.video.crop.label"))}, ` +
      `${quoted(t("canvas.miniTool.video.speed.label"))}, ${quoted(t("canvas.miniTool.video.adjust.label"))}, ` +
      `${quoted(t("canvas.miniTool.video.audio-denoise.label"))}, ${quoted(t("canvas.miniTool.video.stabilize.label"))} and ` +
      `${quoted(t("canvas.miniTool.video.hdr.label"))} keep the transparency, and a join with one transparent clip comes out transparent; ` +
      "the transparent HDR result is a ProRes file, previewed on the canvas like any HDR result. These eight tools wait for the video to be prepared: " +
      `the upward-arrow button is greyed out and a line above the bottom line says ${quoted(t("canvas.miniTool.videoUI.preparingVideo"))}, or ` +
      `${quoted(t("canvas.miniTool.videoUI.preparationFailed"))} with ${quoted(t("canvas.task.action.retry"))} beside it; ` +
      `a transparent video too large to be prepared says ${quoted(t("canvas.miniTool.videoUI.ledgerUnsupported"))}. On a transparent video, ` +
      `${quoted(t("canvas.miniTool.video.hdr.label"))} greys out the upward-arrow button when the result would be longer than it may be at that size, and pressing it says so, such as ` +
      `${quoted(t("canvas.miniTool.panel.hdrAlphaTooLong", { seconds: 34 }))} A run too long to finish at once is refused with ` +
      `${quoted(t("server.mini_tool.alphaRunTooLong"))} ` +
      "The bottom line says what it costs: the picture tools crop, rotate, adjust and " +
      `grid split are free, ${quoted(t("canvas.miniTool.video.extract-frames.label"))} uses no credits and its bottom line shows ` +
      `${quoted(t("canvas.miniTool.panel.free"))}, the tools marked (${BILLED_BY_RUN_TIME}) in this section's list are billed that way, ` +
      "and the others show an estimate. The X, Esc or a click on empty canvas closes the panel. " +
      "While a tool that draws on the picture itself is open " +
      "(a crop box, an expand frame, the grid's lines and tiles or a drawing), the " +
      "arrow keys pressed on the node and Cmd or Ctrl with C, V or D do nothing, so the node stays put and the panel " +
      "stays open; text being typed keeps its own keys. A video's player bar is hidden while a crop box is on it. " +
      "Pressing the upward-arrow button puts the result in new nodes to " +
      `the right of the source, joined to it by a line and named after it (such as ${t("canvas.nodeNamePrefix.CROP")}- followed by its name); ` +
      `${quoted(t("canvas.miniTool.image.grid.label"))} cuts only the picked tiles and lays each out at the row and ` +
      `column it was cut from, inside a new group named ${t("canvas.nodeNamePrefix.GRID")}- followed by the source's name (even when one tile is ` +
      `picked), each tile named by its place (${t("canvas.nodeNamePrefix.GRID")}-r1c1- and so on, then the source's name), and selects the group. ` +
      "When the new nodes are not already in view, the canvas slides to show them, with the source too when both " +
      "fit at the current zoom, and zooms out only when the new nodes alone do not fit. " +
      "One undo takes them all away, and the source " +
      "stays as it was. The new nodes appear at once; until our server has taken the work in, the person who " +
      "pressed sees a grey shimmering placeholder on them, and a run that ends before then shows a red line on " +
      "them saying why, the same as an upload. What the run did shows in the new node's column of task icons and " +
      "its task list, the same as a generation. If the node's picture, video or sound changes while the panel is open, " +
      "the crop, range and turns go back to their start, the expand frame goes back over the picture, and " +
      "anything drawn or written on it is cleared.",
    "",
    "## Video mini-tools",
    `The video tools open from a video node's ${quoted(t("canvas.nodeMenu.tools"))} list; how a tool's panel opens and ` +
      "closes, what it costs and where its results go: see the Mini-tools section.",
    "Video tools keep their settings when their panel is closed and reopened; undo and redo restore parameter edits. " +
      `A saved setting that cannot be read shows ${quoted(t("canvas.miniTool.videoUI.unsupportedDraft"))} with ` +
      `${quoted(t("canvas.miniTool.videoUI.rebuildDraft"))}. A changed source shows ` +
      `${quoted(t("canvas.miniTool.videoUI.sourceChanged"))} with ${quoted(t("canvas.miniTool.videoUI.useCurrentSource"))}; ` +
      "review the settings after switching to the current source. A source that cannot be read shows " +
      `${quoted(t("canvas.miniTool.videoUI.sourceUnavailable"))}. Settings saved on an earlier version of the same video ` +
      `keep their values and show ${quoted(t("canvas.miniTool.videoUI.videoUpdated"))} at the top of the panel with ` +
      `${quoted(t("canvas.miniTool.videoUI.applyToVideo"))}; until it is pressed the tool cannot run, detect scenes or use ` +
      `${quoted(t("canvas.miniTool.videoUI.trackObject"))}. Pressing ` +
      `it while a cut lies past the updated video's end shows ${quoted(t("canvas.miniTool.videoUI.settingsOutOfRange"))} and ` +
      `marks that cut's row red; in ${quoted(t("canvas.miniTool.video.erase.label"))}, pressing it while the range ends past the ` +
      `updated video's end, or the frame the selection was marked on lies past it, shows the same and marks ${quoted(t("canvas.miniTool.videoUI.rangeStart"))} and ${quoted(t("canvas.miniTool.videoUI.rangeEnd"))} red. ` +
      "So do lip sync, when the frame people were identified on lies past the updated end, and transitions, when a clip's out point does. " +
      "Move or remove the cut, or change the range, then press it again.",
    `While a video is being prepared, its tools show ${quoted(t("canvas.miniTool.videoUI.preparingVideo"))} and ` +
      "cannot run yet; the node plays the original meanwhile when the browser can, and otherwise shows its cover with " +
      `${quoted(t("canvas.miniTool.videoUI.preparingVideo"))}. The node shows a preparation failure itself too, with the same ` +
      `words and ${quoted(t("canvas.task.action.retry"))} as the panel, and a prepared video whose playback cannot load shows ` +
      `${quoted(t("canvas.miniTool.videoUI.mediaError"))} with ${quoted(t("canvas.miniTool.videoUI.retryPreview"))}. ` +
      `A tool panel's heading says how many outputs a run makes, such as ${quoted(t("canvas.miniTool.videoUI.outputCount", { count: 3 }))}; ` +
      `a time that cannot be read shows ${quoted(t("canvas.miniTool.videoUI.invalidNumber"))} and the tool cannot run until it is fixed; ` +
      `while the connection is lost the panel says ${quoted(t("canvas.miniTool.videoUI.connectionUnavailable"))} and takes no edits. ` +
      "If preparing fails for a reason " +
      `that may pass, the panel shows ${quoted(t("canvas.miniTool.videoUI.preparationFailed"))}, or ` +
      `${quoted(t("canvas.miniTool.videoUI.mediaError"))} when the prepared video cannot be shown, with ` +
      `${quoted(t("canvas.task.action.retry"))}; ${quoted(t("canvas.task.action.retry"))} stays busy until the video's facts have refreshed, and ` +
      "closing the panel does not cancel accepted work. A video longer than can be prepared shows " +
      `${quoted(t("canvas.miniTool.videoUI.tooLongToPrepare"))} and other unusable content shows ` +
      `${quoted(t("canvas.miniTool.videoUI.ledgerUnsupported"))}, both without ${quoted(t("canvas.task.action.retry"))}.`,
    `In ${quoted(t("canvas.miniTool.video.extract-frames.label"))}, ${quoted(t("canvas.miniTool.videoUI.first"))}, ` +
      `${quoted(t("canvas.miniTool.videoUI.last"))} and ${quoted(t("canvas.miniTool.videoUI.current"))} sit side by side in one row, ` +
      `and, once the tool has settings for this video, stay choosable while it is being prepared; only the upward-arrow button waits for it. ` +
      `${quoted(t("canvas.miniTool.videoUI.current"))} requires an actually displayed frame. Until one is available, ` +
      `${quoted(t("canvas.miniTool.videoUI.currentFrameUnavailable"))} explains why ${quoted(t("canvas.miniTool.videoUI.current"))} cannot run; ` +
      `the other modes can still run. ` +
      "The current-frame mode uses the frame actually shown by the player. One preview of the selected frame fills " +
      "the row below the modes; click it to move the player there; if it cannot be read it shows " +
      `${quoted(t("canvas.miniTool.videoUI.mediaError"))} with ${quoted(t("canvas.miniTool.videoUI.retryPreview"))}. ` +
      `In ${quoted(t("canvas.miniTool.video.split.label"))}, ${quoted(t("canvas.miniTool.videoUI.detectScenes"))} ` +
      `finds candidate cut points within this same tool; after a detection the button reads ${quoted(t("canvas.miniTool.videoUI.detectAgain"))}, and a detection that failed shows ` +
      `${quoted(t("canvas.miniTool.videoUI.detectionError"))} with ${quoted(t("canvas.task.action.retry"))}, which detects again. Below the button, once the video's frames are read, each cut is a numbered ` +
      "handle on the filmstrip: drag it, or click it and move it one frame with the arrow keys or remove it with Delete; " +
      "clicking the strip elsewhere moves the player there. With no cuts the panel says " +
      `${quoted(t("canvas.miniTool.videoUI.noCuts"))} A detection that finishes after the cuts were edited leaves the edit ` +
      `as it is and says ${quoted(t("canvas.miniTool.videoUI.detectionSuperseded"))} ` +
      "Under the strip a line counts the cut points and segments, " +
      `${quoted(t("canvas.miniTool.videoUI.atCursor"))} adds a cut at the player cursor (greyed where one already is), each cut's ` +
      "seconds can be edited in its own numbered row, and the bin beside a cut removes it. A bar below has one numbered " +
      "button per segment, as wide as its share of the video; clicking one plays exactly that segment in the node's player, " +
      `with ${quoted(t("canvas.miniTool.videoUI.stopPreview"))} beside its range while it plays. ` +
      "The segment count reflects the complete split plan" + splitLimit() + ". " +
      `A segment that cannot play says ${quoted(t("canvas.miniTool.videoUI.mediaError"))}.`,
    `In ${quoted(t("canvas.miniTool.video.erase.label"))}, the filmstrip at the top dims what lies outside the range, ` +
      "which is set on the time strip with its two bars or by dragging along it, or with " +
      `${quoted(t("canvas.miniTool.videoUI.rangeStart"))} and ${quoted(t("canvas.miniTool.videoUI.rangeEnd"))} (see the Mini-tools section). Choose ` +
      `${quoted(t("canvas.miniTool.videoUI.rectangle"))} or ${quoted(t("canvas.miniTool.videoUI.point"))} and mark ` +
      "the target on the video itself; the round arrow after them in the panel clears the selection. Once a selection is " +
      `marked, the line above the selection modes reads ${quoted(t("canvas.miniTool.videoUI.trackingReady"))}, and ` +
      `${quoted(t("canvas.miniTool.videoUI.trackObject"))}, at the ${end} of the row under the selection modes, tracks the ` +
      "selection; the text box at the bottom can describe the object to track. While erase is open the video's own " +
      "player controls are put away; the strip in the panel moves through the video. Once tracked, the box turns green and " +
      "follows the object frame by frame, and can still be moved or resized, which changes the selection; the chip at " +
      `the top left of the video reads ${quoted(t("canvas.miniTool.videoUI.tracked"))} and the line above the ` +
      `selection modes reads ${quoted(t("canvas.miniTool.videoUI.trackingReview"))}; after the selection or range changes it reads ` +
      `${quoted(t("canvas.miniTool.videoUI.trackingStale"))} until the selection is tracked again. A tracking that failed ` +
      "says why on the video node's task row, and the same sentence under that row in the panel, with " +
      `${quoted(t("canvas.task.action.retry"))} there when tracking again can help. ` + eraseRange() + " frame the selection was marked on must lie inside the " +
      `range; ${quoted(t("canvas.miniTool.videoUI.trackObject"))} and the upward-arrow button stay unavailable, with a toast saying why, until both hold. A failed erase or ` +
      `expansion says why in one sentence on its output node's task row, which offers only ${quoted(t("canvas.task.action.clear"))}; ` +
      "run the tool again from its panel. Video expansion uses the frame around the " +
      "fixed source, with the same ratio buttons as picture expansion (see the Mini-tools section), and dragging the background around the video moves the frame" + expandLimits() + ". Neither erase nor expansion works on a " +
      "video with transparency, such as a background removal result.",
    retakeParagraph(),
    `In ${quoted(t("canvas.miniTool.video.lip-sync.label"))}, ${quoted(t("canvas.miniTool.videoUI.dialoguePairs"))} ` +
      `has one compact row per dialogue: ${quoted(t("canvas.miniTool.videoUI.targetPerson"))} on the ${start}, ` +
      `${quoted(t("canvas.miniTool.videoUI.dialogueAudio"))} in the middle and ` +
      `${quoted(t("canvas.miniTool.videoUI.dialogueStartTime"))} in seconds on the ${end}. The dropdown and slot initially say ` +
      `${quoted(t("canvas.miniTool.videoUI.choosePerson"))} and ${quoted(t("canvas.miniTool.videoUI.chooseDialogueAudio"))}. ` +
      `${quoted(t("canvas.miniTool.videoUI.redetectPeople"))} identifies people again on the current frame, which takes no credits; choose a person for each row. ` +
      "An identification that failed says why on the video node's task row, and the same sentence in the panel, with " +
      `${quoted(t("canvas.task.action.retry"))} there when identifying again can help. ` +
      "Once a run's people limit is reached, other people are dimmed in the person dropdown with the limit beside them. " +
      "Once people are identified, each is outlined on the video node with its number; pressing an outline puts that person in the row " +
      "being edited (the first row, the row last focused, or a newly added row), only that row's person is drawn selected, " +
      "and a person over the limit is dimmed there too. " +
      "Pick an audio slot, then an audio node on the canvas. Pressing the same slot again leaves selection; " +
      `Escape also leaves selection, keeping its current audio, and the top-${end} X clears that audio. ` +
      `A filled slot shows the audio node's name (${quoted(t("canvas.connection.kindAudio"))} once that node is deleted); hover it to listen in the preview. ` +
      `${quoted(t("canvas.miniTool.videoUI.addDialogue"))} adds a row, including another dialogue for the same person. ` +
      "The bin at the end of a dialogue row removes it. Times use the source video's clock and retain silence " +
      `inside each audio. With ${syncModes[0]}, a start time at or past the video's end is marked red and holds the upward-arrow button back. ` +
      `The bottom row, titled ${quoted(t("canvas.miniTool.videoUI.syncModeLabel"))}, holds a pill offering ${syncModes.join(", ")} for matching the result length; ` +
      "the tool always runs on one model, with nothing to choose. The upward-arrow button stays unavailable, with a toast giving the range, while the result is " +
      "outside the model's duration range or the used part of the video is outside what person tracking takes. " + lipSyncLimits() +
      "A failed run says why in one sentence on its output node's task row, saying which person, by their number, and quoting any reason the model gave, " +
      `and offers only ${quoted(t("canvas.task.action.clear"))}; change that person's rows and run the tool again from its panel.`,
    `In ${quoted(t("canvas.miniTool.video.transitions.label"))}, press ${quoted(t("canvas.miniTool.videoUI.addVideoSlot"))}, then a video node; ` +
      "it and the node's video become two clips on a timeline in a dialog that opens by itself " +
      `(${quoted(t("canvas.miniTool.videoUI.editTimeline"))} reopens it), each on its own track; ` +
      "drag either end of a clip on its track to set its in and out points, or into the hatched trimmed footage to bring frames back. " +
      `${quoted(t("canvas.miniTool.videoUI.swapClips"))} puts the other clip first. ${quoted(t("canvas.miniTool.videoUI.preview"))} plays the result ` +
      "and the round arrow before it goes back to the start; it matches the export. Undo and redo work in the dialog. " +
      `The column on the ${end} holds the clip settings; under ${quoted(t("canvas.miniTool.videoUI.transitionBetween"))}, ` +
      `${quoted(t("canvas.miniTool.videoUI.transition"))} offers ${cut}, ` +
      `${quoted(t("canvas.miniTool.videoUI.transitionFade"))}, ${quoted(t("canvas.miniTool.videoUI.transitionWipeLeft"))} and ` +
      `${quoted(t("canvas.miniTool.videoUI.transitionWipeRight"))}, and ${quoted(t("canvas.miniTool.videoUI.transitionDuration"))} sets ` +
      `its length in seconds, to the hundredth; any type but ${cut} lasts at most half the shorter clip and at least one frame, ` +
      `and clips too short for one leave only ${cut}. ` +
      `Trimming pulls the length into that range, making it ${cut} only when none fits; picking a shorter video turns the transition into ${cut} ` +
      `when its length no longer fits, as does ${quoted(t("canvas.miniTool.videoUI.applyToVideo"))} after an update. ` +
      `${quoted(t("canvas.miniTool.videoUI.export"))} makes one new video node from the timeline, connected to both videos; it keeps any transparency. ` +
      "A failed transition says why in one sentence on its output node's task row, which offers only " +
      `${quoted(t("canvas.task.action.clear"))}; run the tool again from its panel.`,
    "Removing a video's background keeps the transparent source available for download and downstream tools. Its panel shows " +
      "a filmstrip of the video with the player's position on it; clicking the strip moves the player there. " +
      `${quoted(t("canvas.miniTool.videoUI.preserveAudio"))} is always on, and once any of its results is ready ` +
      `${quoted(t("canvas.miniTool.videoUI.resultsReady"))} opens the newest ready result on a checkerboard to play and seek.`,
    "",
    "## Mentions",
    "Mentioning a Project member in a note or a comment: see the Notes section, the Node menus section and the Document comments section. " +
      "Mentioning a node is done in a generation panel's prompt. " +
      opensGenerationPanel() +
      "Connected nodes are offered but not sent until the prompt mentions them. In the prompt, type " +
      "@ and choose from the list that opens: it holds the nodes connected into this one, less any the current " +
      "mode and model cannot take. Letters typed after @ narrow the list, which shows " +
      "up to eight rows and goes away while they match none; the arrow keys move through it, Enter picks and Esc closes it. Only choosing a row makes " +
      "a mention, and typing the name alone does not. With nothing to offer the list shows " +
      `${quoted(t("canvas.generatePanel.mentionEmpty"))}. Clicking a chip in the strip above the prompt inserts ` +
      "it too; a faded chip shows a message saying why instead, such as " +
      `${quoted(t("canvas.generatePanel.refuseInsertModeOff"))} or ` +
      `${quoted(t("canvas.generatePanel.refuseInsertNoPrompt"))}. Hovering the chip of a node that holds ` +
      "nothing yet in the strip above the prompt shows " +
      `${quoted(t("canvas.generatePanel.emptyImageReference"))} (a picture, video or sound node) or ` +
      `${quoted(t("canvas.generatePanel.emptyTextReference"))} (a text node) in place of a preview; in the ` +
      "prompt itself a picture, video or text mention shows the same, and a sound mention shows nothing when " +
      "hovered. Backspace removes a mention whole. " +
      "Enter in the prompt starts a new line and never generates.",
    "Some models need at least one connected node mentioned before they run: an image-to-image model answers " +
      `${quoted(t("canvas.generatePanel.errorNoSourceImage"))} A video model that needs one says what is still ` +
      "missing. Each model also takes at most so many mentions of a kind; past that, pressing generate " +
      "says the limit. A mentioned text node sends its words as they are when the run starts, so later edits to " +
      "it are used; an empty one leaves the prompt counted as empty.",
    "",
    "## Groups and undo",
    "Except while nodes are being picked for a panel or a note is being placed, drag on empty canvas to draw a " +
      "box; nodes fully inside it are selected. With at least two nodes selected, notes aside, or a single group " +
      "(a box around a whole group, catching only it and its members, counts as that group), " +
      `a small bar above them shows ${quoted(t("canvas.toolbar.arrange"))}, ${quoted(t("canvas.toolbar.download"))} ` +
      `and ${quoted(t("canvas.toolbar.insertDocument"))}; people who can only view see no bar. ` +
      `${quoted(t("canvas.toolbar.arrange"))} lays the selection out as ${quoted(t("canvas.toolbar.arrangeGrid"))}, ` +
      `${quoted(t("canvas.toolbar.arrangeRow"))} or ${quoted(t("canvas.toolbar.arrangeColumn"))}, in reading order ` +
      "(rows from the top, left to right) from the selection's top-left corner, or " +
      `${quoted(t("canvas.toolbar.arrangeFlow"))}, left to right along the connections between them as ` +
      `${quoted(t("viewportToolbar.tidyUp"))} does for the whole canvas; a single selected group lays out ` +
      "its members inside itself and then fits itself to them. A sticky note standing on a node that moves goes along " +
      "with it. Locked nodes, the members of a locked group and " +
      "nodes someone else is dragging stay where they are, and one Cmd/Ctrl+Z takes the whole arrangement back. " +
      `${quoted(t("canvas.toolbar.download"))} saves the images, videos and audio that show content and the words ` +
      "of text nodes as .txt files, a group bringing its members: one file is saved as itself, several go into a " +
      "zip named after the group or this Space, split into name-2.zip and onwards past a size limit, which " +
      `${quoted(t("canvas.download.parts", { count: 2 }))} announces; with nothing to save it says ` +
      `${quoted(t("canvas.download.nothing"))} ${quoted(t("canvas.toolbar.insertDocument"))} lists this ` +
      `Project's Documents (${quoted(t("canvas.insertDocument.none"))} when there are none); picking one opens it ` +
      "and adds the selection at the end, in reading order, each line of text as a paragraph and each medium as " +
      "its own block, as one step Cmd/Ctrl+Z takes back; with nothing to add it says " +
      `${quoted(t("canvas.insertDocument.nothing"))} When, notes aside, every selected node is loose -- not a ` +
      "group and not inside one -- and there are at least two, the bar also shows " +
      `${quoted(t("canvas.group.group"))} (right-clicking the selection offers it too), or press Cmd/Ctrl+G; ` +
      "notes in the selection are left out. One group or grouped node in the selection takes the offer away: " +
      "groups do not go inside groups. Nodes someone else is dragging are left out of a new group, and a " +
      "group someone else is dragging cannot be resized; both say " +
      `${quoted(t("canvas.gate.remote"))} With a single unlocked ` +
      "group selected on its own, the bar shows a colour swatch, which lists a no-colour dot and seven colours " +
      `for its background, and ${quoted(t("canvas.group.ungroup"))}, or press Cmd/Ctrl+Shift+G. A selected ` +
      "unlocked group has handles on its edges and corners to resize it; making it bigger takes in the loose " +
      "nodes whose centres end up inside. Drag a node into an unlocked group to add it: it joins when its centre " +
      "ends inside the group, and dragging it until its centre leaves takes it out. A group grows to fit a " +
      "member that pokes out.",
    `Undo is Cmd/Ctrl+Z; redo is Cmd/Ctrl+Shift+Z or Cmd/Ctrl+Y; the bar at the bottom ${end} has both. The ` +
      "keys work when the canvas was the last thing clicked and no box is being typed in: after pressing a " +
      "button in this chat, click empty canvas first, or use the bar. Undo takes back only the user's own " +
      "changes: adding, deleting and moving nodes, connections and groups, a group's size and colour, names, " +
      "locks, a node's mode, model, settings and slots, a video's shots, and notes and their replies. It does not take back what " +
      "a generation or an upload put in a node (use the node's " +
      `${quoted(t("canvas.nodeMenu.history"))}) or other people's ` +
      "changes. Undoing a removed connection, or a deleted node with its connections, brings them back, but " +
      "the mentions of that node already taken out of a prompt stay out: mention it again with @. Words typed " +
      "in a text node or a prompt box are undone with Cmd/Ctrl+Z while the cursor is " +
      "still in that box. Closing the space's tab clears its undo steps.",
    "",
    "## Proposal cards",
    "What an online Agent proposes for a Canvas appears in its chat as a card (a local Agent's lands on the Canvas at once, without one): a summary of a sentence or two; the nodes as chips, one " +
      "column per step with arrows between steps in the order they run (nodes of the same step stacked, empty " +
      "nodes drawn dashed), with a | between runs that do not feed each other (a template's text node listing " +
      "its steps is stacked in the step before the node it explains); any finished text in full under its " +
      "node's name; when every generating node uses the same model and you gave a model note, a line with " +
      "that model's name and the note; the list of what is left for the user; a template's steps in full " +
      "under that text node's name; and a line such as " +
      `${quoted(t("chat.proposal.total", { credits: 42 }))}, marked with the credits star, followed by two buttons, ${quoted(t("chat.proposal.run"))} ` +
      `then ${quoted(t("chat.proposal.place"))}. The line is what the generations ${quoted(t("chat.proposal.run"))} starts cost together at the settings ` +
      "the proposal chose: said as at least when it can only be more (some runs have no price, or a price is a " +
      "floor), up to when it can only be less, and, when it holds a run that may cost less as well as runs with no " +
      "price, as about the figure followed by how many runs have no price. The card shows no run time; each " +
      "node's own estimate is in its generation panel.",
    "The list of what is left is headed by node names when the proposal places more than one node; nodes with " +
      "the same list share one heading, joined by ·. Each generating node's list ends with one of these two " +
      "lines, the second where the model has no prompt box: " +
      `${quoted(t("chat.proposal.promptReady"))} ${quoted(t("chat.proposal.settingsReady"))}`,
    `Pressing ${quoted(t("chat.proposal.place"))} or ${quoted(t("chat.proposal.run"))} opens a list headed ` +
      `${quoted(t("chat.proposal.pickCanvas"))}: the canvas in front first, marked ${quoted(t("chat.proposal.currentCanvas"))}, ` +
      `then the Project's other canvases, and ${quoted(t("chat.proposal.newCanvas"))} last, which makes a canvas named ${quoted(t("spaces.kind.canvas"))} ` +
      "(when the Project already has as many Spaces as it can hold that row is dimmed and pressing it says so). " +
      "Picking one opens that canvas and places the nodes there, in the middle of the user's view or, when " +
      "something is already there, at the first spot to its right where they cover nothing already on the canvas, joined " +
      "by the proposal's edges (a node filling a slot through fills is joined to it by a line too) and grouped when there are two or more, as one step undo reverses; " +
      "the view then moves to centre them, zooming out only as far as it takes to show all of them. The pressed " +
      "button shows it is waiting while this happens and the other cannot be pressed, and a short message says " +
      `${quoted(t("chat.proposal.failed"))} if it fails, with nothing placed. Both can be pressed again: each press asks ` +
      "which canvas again and places another group. A proposal kept from before its shape changed shows " +
      `${quoted(t("chat.proposal.expired"))} where its card would be, with no button. ` +
      `After ${quoted(t("chat.proposal.place"))} with one generating node its panel opens by itself, and the view instead moves once to show the nodes, ` +
      `their names and the panel clear of the ${start} menu, the toolbar at the bottom ${end} and the minimap, ` +
      `zooming out only as far as that takes; after ${quoted(t("chat.proposal.run"))} that node is selected and no panel opens; ` +
      "with several, the group is selected. After " +
      `${quoted(t("chat.proposal.place"))} the user generates each node by right-clicking it and choosing ` +
      `${quoted(t("canvas.nodeMenu.generate"))}.`,
    `${quoted(t("chat.proposal.run"))} then generates every generating node of the group it placed, on the server, ` +
      "in the order they feed each other: a node that takes another's result starts once that result is in, with " +
      "that result in the slot or reference list the proposal wired it into, nodes that need nothing from each " +
      `other run at the same time, and it carries on when the user closes the page. After ${quoted(t("chat.proposal.run"))} the user picks, ` +
      "fills and presses nothing for those nodes. A node the proposal left empty for the user's own material " +
      `is not filled by ${quoted(t("chat.proposal.run"))}: a generation that cannot go without it ends saying it had no source, and one that ` +
      "can goes ahead without it. " +
      "Each node shows its progress in its task count; a node waiting for the step before it is counted as waiting, " +
      `and its row in the task list reads ${quoted(t("canvas.task.waitUpstream"))} A step that fails, or that has no ` +
      "credits when its turn comes, says why on its node as any generation does; the nodes that need its result do " +
      `not run and say ${quoted(t("canvas.task.failure.upstream_failed"))} Results already made stay, and nodes that do ` +
      `not need the failed one carry on. Each press of ${quoted(t("chat.proposal.run"))} charges for the generations it runs, so pressing it again ` +
      "runs and charges the group again. When a model the card generates with is no longer offered, the nodes are placed, " +
      `nothing is generated or charged and a short message reads ${quoted(t("canvas.generatePanel.modelUnavailable"))} The user picks ` +
      "another model in the node's panel and generates from there.",
    "A proposal that changes what is already on a canvas names that canvas under its summary, in a line such as " +
      `${quoted(t("chat.proposal.where", { name: sampleCanvas }))}; the chips of nodes already there carry ` +
      `${quoted(t("chat.proposal.existing"))}, and the chips of nodes it deletes are struck through. Each node it changes has a ` +
      `block under its name with a ${quoted(t("chat.proposal.locate"))} button, which opens the canvas and selects that node: ` +
      "each setting that changes shows its name, its old value struck through, an arrow and its new value " +
      `(${quoted(t("chat.proposal.field.name"))}, ${quoted(t("chat.proposal.field.mode"))}, ${quoted(t("chat.proposal.field.model"))}, ` +
      `${quoted(t("chat.proposal.field.outputCount"))}, or a setting under the name its generation panel gives it), and rewritten ` +
      "words show word by word, the removed words struck through on red and the new ones on green, under " +
      `${quoted(t("chat.proposal.field.prompt"))}, ${quoted(t("chat.proposal.field.text"))} or ${quoted(t("chat.proposal.field.shot", { n: 1 }))} ` +
      "when a node has more than one. A dialogue's lines show the same way, as its whole script against the script they replace, " +
      `notes included, under ${quoted(t("chat.proposal.field.prompt"))} when the node has more than one; a shot whose seconds change is labelled like ` +
      `${quoted(t("chat.proposal.field.shotSeconds", { n: 2, before: 5, after: 10 }))}, and a shot the proposal drops shows its words ` +
      `struck through. A clip moved between ${quoted(t("canvas.generatePanel.storyboard.single"))} and ` +
      `${quoted(t("canvas.generatePanel.storyboard.multi"))} shows a ${quoted(t("chat.proposal.field.multiShot"))} row from one to the other. ` +
      "Lyrics a text node is wired into a song node's lyrics box with show the same way under " +
      `${quoted(t("chat.proposal.field.lyrics"))}, and a slot the proposal fills from another node, or a new step's result goes into, ` +
      "shows what it held, an arrow and what goes in (a step after an @), which replaces what it held. Nodes generated again with nothing " +
      `changed are listed under ${quoted(t("chat.proposal.rerun"))}, each with its own ${quoted(t("chat.proposal.locate"))} button, and ` +
      `the nodes and lines it deletes under ${quoted(t("chat.proposal.delete"))}, each saying which it is, such as ` +
      `${quoted(t("chat.proposal.deleteNode", { name: sampleNode }))} or ${quoted(t("chat.proposal.deleteEdge", { from: sampleSource, to: sampleNode }))}.`,
    `Its buttons are ${quoted(t("chat.proposal.applyAndRun"))} then ${quoted(t("chat.proposal.apply"))}, the first only when the card ` +
      "has something to generate, and neither asks which " +
      "canvas: pressing one opens that canvas and, when every node the proposal changes is still as it was when the " +
      "Agent read it, writes the changes onto those nodes, adds its new nodes there joined to them by lines, and " +
      "deletes what it deletes along with every line to it, all as one step undo reverses. " +
      `${quoted(t("chat.proposal.applyAndRun"))} then generates, in the order they feed each other, the new generating nodes, ` +
      "the nodes whose generation settings change and the nodes listed to generate again, each in place: the new " +
      "result is added to the node's results, and the earlier ones stay to switch back to. A node only renamed, or only " +
      "used by the new nodes, is not generated. When a node it changes was deleted, locked, edited or moved to another " +
      "mode or model since the Agent read it, or a node it deletes is generating, taking in a file or being recorded into, nothing is written and a short message such as " +
      `${quoted(t("chat.proposal.conflicted", { list: sampleConflict }))} says which; the other ` +
      `reasons read ${quoted(t("chat.proposal.conflict.gone", { name: sampleNode }))}, ${quoted(t("chat.proposal.conflict.type", { name: sampleNode }))}, ` +
      `${quoted(t("chat.proposal.conflict.locked", { name: sampleNode }))}, ${quoted(t("chat.proposal.conflict.running", { name: sampleNode }))}, ` +
      `${quoted(t("chat.proposal.conflict.recording", { name: sampleNode }))} and ` +
      `${quoted(t("chat.proposal.conflict.model", { name: sampleNode }))}. A node the proposal only uses is not held up by its lock. A card ` +
      "already applied can be pressed again: nothing is written a second time, and " +
      `${quoted(t("chat.proposal.applyAndRun"))} generates the same nodes as they now stand, the user's own edits since included; it ` +
      "stops with that message when a node it changes has since been deleted or locked, another card has changed one of the nodes it " +
      "changes, or a new node it would generate was deleted. When a node it would generate is on a model no longer offered, " +
      "it generates only once the user has picked another in the node's panel; until then a short message reads " +
      `${quoted(t("canvas.generatePanel.modelUnavailable"))}`,
    "Each generating node arrives empty, with its mode, model and the settings the proposal chose already set " +
      "and, when the model has a prompt box, its prompt written. A video node the proposal gives shots arrives on " +
      `${quoted(t("canvas.generatePanel.storyboard.multi"))} with its ` +
      "shots, each with its words and seconds written, and its panel opens on them. The prompt goes into the " +
      "proposal's mode only, so switching mode shows that mode's own box. Where the model has no prompt box, the panel " +
      `shows ${quoted(t("canvas.generatePanel.promptNotUsed"))} in place of the box. The card lists the proposal's marks for that node. ` +
      "A node holding material the user gave -- a file uploaded in this chat, or a picture the Agent " +
      "saved from the web -- arrives with it in, and a slot the proposal filled from such a node already holds it in " +
      "the panel, so there is nothing to pick there; one wired into the reference pool is already @'d in its prompt, " +
      `or in its shot on a node on ${quoted(t("canvas.generatePanel.storyboard.multi"))}. ` +
      `After ${quoted(t("chat.proposal.place"))}, the user generates the nodes in the order the card's arrows run, and waits for each to show its result ` +
      "before generating the node it feeds: a node still generating lends nothing, or its previous result, and " +
      "where that source is optional the run goes ahead without it.",
    "A proposal @s for the user every node it wires into the reference list: its prompt or shot arrives with " +
      "those mentions in it, the same as ones typed with @. A node @'d that lands empty -- an empty node, or a " +
      "generation still to run -- comes with a note saying what to do first; generating before then sends " +
      "nothing for it, and the run stops only where nothing else in that source holds a node and the model runs " +
      "only when one does. A template applied from the panel and a proposal both arrive this way: notes where " +
      "something comes first, and every node they wire into the reference list @'d. A template applied from the " +
      "panel also carries ✏️ marks, in its prompts and in its text node's words; a proposal arrives with its " +
      "prompts, and the words of every text node it @s in a prompt or a lyrics box, already written, so only a " +
      "text node @'d nowhere may carry ✏️ marks left for the user. A 📎 mark in " +
      "square brackets, where a prompt carries one, asks the user to @ a node: at that place they type @ and pick the node -- an empty node they first put " +
      "their own file in (double-click it to pick one), a generated result, or a text node -- then delete the " +
      "bracket. A ✏️ mark in braces is words only the user can write; they replace it with their own. An orange " +
      `note, starting ${quoted(t("canvas.generatePanel.notePrefix").trim())}, on a line of its own at the top of the box says how to operate the panel, such as which slot to pick ` +
      "a node into; it is never sent to the model, and they can delete it. Each mark is also a line on the card; " +
      "where the panel shows no prompt box, the card is the only place it appears. Read back as text, as in an " +
      "attached node's prompt, a note is (💡 …) on a line of its own and is not sent, a 📎 mark is [📎 …] and a " +
      "✏️ mark {✏️ …}. Square-bracket and brace marks " +
      `left in a prompt are sent as they are. When a template applied from the panel or a placed proposal carries a ✏️ mark (in a prompt box or a text node's words), the message ${quoted(t("canvas.generatePanel.editProposalMarks"))} ` +
      "appears; nothing checks whether they were done.",
    "How work reaches a node depends on where it goes:",
    "- Into the reference list: it is @'d in the prompt or a shot, by the proposal for every node it wires in, " +
      "by a template applied from the panel likewise, or by the user for a node they wire in themselves. A node " +
      "wired in that is not @'d is not used.",
    "- Into one of the mode's source slots: it is not @'d. A slot a proposal filled from a node holding material " +
      "arrives holding it. For an empty node an orange note says which slot to pick it into, and a required slot " +
      "left empty stops the run. Once that node holds its file or its generated result, the user opens the panel " +
      `of the node it feeds (right-click it and choose ${quoted(t("canvas.nodeMenu.generate"))}), presses that slot's ` +
      "button and clicks the node.",
    "- Into a song model's lyrics box: a text node @'d in the lyrics box, where a proposal arrives with it " +
      "already @'d; it is not @'d in the style prompt above it.",
    "",
    "## Document proposal cards",
    "A comment, a rewrite or an insert an online Agent proposes for a document it read appears in its chat as " +
      "a card (a local Agent's lands in the document at once, without one): its title; a line naming the document, which for an insert says the content goes into it, " +
      "followed after a · by the nearest heading at or above the passage, or " +
      `${quoted(t("chat.documentProposal.end"))} for an insert at the end; then the passage. Its row of buttons ` +
      `starts with ${quoted(t("chat.documentProposal.locate"))}, followed by the landing buttons; a button that ` +
      "does not fit moves whole onto a second line when a language's words do not fit side by side. A comment card " +
      "quotes the words the comment hangs on and shows the comment, with one " +
      `landing button, ${quoted(t("chat.documentProposal.addComment"))}. A rewrite card shows the passage with the words ` +
      "taken out struck through in red and the new words in green, and two landing buttons: " +
      `${quoted(t("chat.documentProposal.addComment"))} puts the rewritten words on the passage as a comment, and ` +
      `${quoted(t("chat.documentProposal.apply"))} replaces the passage with them; a passage with no words, such ` +
      "as an empty code block, an image, a video or an audio block, has only the second. When the passage holds something " +
      `Markdown cannot write, such as colours, an alignment, underlining, table column widths, columns side by side or comments, a rewrite card adds ${quoted(t("chat.documentProposal.lossy"))} ` +
      "An insert card that goes after a passage first shows that passage under " +
      `${quoted(t("chat.documentProposal.insertAfter"))}, naming a passage with no words by its kind, such as ` +
      `${quoted(t("spaces.document.media.image"))} or ${quoted(t("chat.documentProposal.headingBlock"))}; it ` +
      `shows the new content drawn from its Markdown, tables included, with ${quoted(t("chat.documentProposal.insert"))}. ` +
      "A setting card proposal is an insert of one character, scene, prop or shot card: it shows the card's kind, " +
      "the Space its content came from and the scenes, its name, then each field, an empty one reading " +
      `${quoted(t("spaces.document.settings.notFilled"))} with the suggestion and its basis, and ` +
      `${quoted(t("chat.documentProposal.insert"))} writes it in, the same card the extract buttons make, ` +
      "with the Project's default style, as one Cmd/Ctrl+Z.",
    `Pressing ${quoted(t("chat.documentProposal.locate"))} opens the document, or switches to its tab, and ` +
      "scrolls to and outlines for a moment what the proposal points at, writing nothing: a comment's quoted " +
      "words, with a wide table scrolled sideways to them; the passage a rewrite replaces; the passage an insert " +
      "goes after, or the last passage for an insert at the end. It works on a document the user can only view " +
      "too. The card keeps its buttons, so the user can locate again or press a landing button next; the " +
      "landing buttons wait while it spins. A proposal that already landed, as one may after a reload, is shown " +
      `where it landed instead, the way ${quoted(t("chat.documentProposal.view"))} shows it, and the card then ` +
      "shows it landed. A passage that changed since the proposal is still shown, with the " +
      `toast ${quoted(t("chat.documentProposal.changed"))} A deleted passage or document is told as this section says of a deleted passage, and ` +
      `when locating fails the toast says ${quoted(t("chat.documentProposal.failedLocate"))} Switching to another ` +
      "Space, or closing the document's tab, while it still waits for the document ends the wait without a word; " +
      `the same holds for ${quoted(t("chat.documentProposal.view"))}.`,
    "Pressing a landing button opens the document, or switches to its tab, and the change lands. A rewrite or an insert " +
      "is scrolled to and outlined for a moment; a comment opens the comments panel on its card, its words marked, " +
      "as pressing its highlight does, with a wide table scrolled sideways to them. The pressed button spins " +
      "meanwhile. A rewrite or an insert is one step " +
      "undo reverses. A comment lands under the user's own name, marked " +
      `${quoted(t("spaces.document.comment.fromAgent"))}, and is taken back from its card in the comments panel ` +
      "like any other comment. The card then shows " +
      `${quoted(t("chat.documentProposal.appliedComment"))}, ${quoted(t("chat.documentProposal.appliedRewrite"))} ` +
      `or ${quoted(t("chat.documentProposal.appliedInsert"))} and a ` +
      `${quoted(t("chat.documentProposal.view"))} button that shows it again. Viewing an Agent comment selects ` +
      `${quoted(t("spaces.document.comment.filterAll"))} so its card is visible even after it has been resolved; ` +
      "a resolved comment's words remain ordinary text. Viewing it again brings the card and its table cell into view. " +
      "The user's later choice of comment, filter or closing the panel stays in force when switching Spaces. " +
      "A card reads whether it landed " +
      "from its document while that document is open, after a reload too, and a rewrite or insert card goes back " +
      "to its buttons once the user undoes it. With the document closed, a card pressed in this visit keeps " +
      "showing how its press ended; after a reload it shows its buttons, and pressing one opens the document and " +
      "finds the change already there, writing nothing again.",
    "A press that does not land says why in a toast that goes after a moment, and the card shows its buttons " +
      "to press again; nothing changes in the document. When the passage changed or was deleted after the proposal " +
      `the toast says ${quoted(t("chat.documentProposal.changed"))} or ${quoted(t("chat.documentProposal.blockGone"))} ` +
      `When the user can only view the document right now it says ${quoted(t("chat.documentProposal.readOnly"))} ` +
      `When the document is gone it says ${quoted(t("chat.documentProposal.spaceGone"))} When writing fails it says ` +
      `${quoted(t("chat.documentProposal.failedComment"))} ${quoted(t("chat.documentProposal.failedRewrite"))} or ` +
      `${quoted(t("chat.documentProposal.failedInsert"))} Pressing ${quoted(t("chat.documentProposal.view"))} ` +
      `after the change has left the document, undone or deleted, says ${quoted(t("chat.documentProposal.gone"))} ` +
      "and the card shows its buttons again, which write the proposal again. An image, video or audio in a " +
      "rewrite or an insert lands only when its address is in our storage; outside links are left out, and " +
      "when nothing else is left nothing lands and the card keeps its buttons; a toast says how many, such as " +
      `${quoted(t("chat.documentProposal.mediaLeftOut", { count: 1 }))}`,
    "",
    "## Timeline spaces",
    "The central preview sits above the play bar, the toolbar and the tracks. Directly below the preview a slider across the whole width selects its integer frame. " +
      `Below that slider, ${quoted(t("timeline.play"))} and ${quoted(t("timeline.pause"))} at the left control playback, followed by the current time and the total length. ` +
      "At the right end of that row a menu shows the frame's aspect ratio and size, such as 16:9 · 1920×1080, and offers 16:9, 9:16, 1:1, 4:3, 4:5, 2:3 and 21:9; " +
      "a new Timeline starts at 16:9. Choosing one changes the frame for everyone in the Space and is one undo step: the black preview frame takes that shape within the preview area, " +
      "and each layer keeps its place relative to the frame, its scale and its rotation. A Timeline whose frame is not one of these sizes shows its size in the menu with no ratio checked. " +
      "A Commenter or Viewer sees the menu disabled. " +
      "When the editor is narrow the row narrows in steps: the menu shows only the ratio, such as 16:9, then the play button shows only its icon with its name on hover, then only the current time shows, " +
      `then no time shows, then the menu shows only a ratio icon named ${quoted(t("timeline.frameRatio"))} on hover. ` +
      `The bottom track is ${quoted(t("timeline.mainTrack"))}; tracks above it are named like ` +
      `${quoted(t("timeline.track", { index: 2 }))}. Any track holds any kind of clip: a video, a picture, a sound, a text or a web animation copy. ` +
      "The preview draws every clip at the playhead that has a picture (every kind but sound), stacked from the bottom track up, each placed by its own position, size and angle. " +
      "Each clip shows an icon for its kind and its name, with its length below as a timecode (hours:minutes:seconds:frames), as does the position beside the play button: " +
      "a video is blue with a film icon, a picture green with a picture icon and a sound pink with a music note, each named after its file; a text is orange with a T icon and named by its first line; " +
      "a web animation copy is violet with a code icon. Click a clip to select it, or an empty part of a track to clear the selection; " +
      `the panel on the ${end} shows its kind's icon and its name (a text's reads ${quoted(t("timeline.video", { kind: "text" }))} and a web animation copy's reads ${quoted(t("timeline.webAnimation.copy"))}), ` +
      `${quoted(t("timeline.edit.track"))} (a menu of every track and ${quoted(t("timeline.edit.newTrack"))}), ${quoted(t("timeline.startFrame"))}, ` +
      `${quoted(t("timeline.edit.inPoint"))} (for a video, a sound or a web animation copy only) and ${quoted(t("timeline.edit.duration"))}. ` +
      "Type a whole frame and press Enter or leave the field to apply it. " +
      `A picture or a text has no length of its own: the panel's last line reads ${quoted(t("timeline.sourceExtent", { kind: "image", frames: 0, fps: 0 }))}, and it can be made as long as you like. ` +
      "A video or a sound cannot run past its file: the last line gives the file's length in frames at the Timeline's frame rate, such as " +
      `${quoted(t("timeline.sourceExtent", { kind: "audio", frames: 120, fps: 24 }))}. ` +
      `A text also shows ${quoted(t("timeline.text.body"))}, a box for its words, applied when you leave it (emptying it puts the old words back and says ` +
      `${quoted(t("timeline.text.bodyEmpty"))}), and ${quoted(t("timeline.text.size"))}, the height of its letters in pixels of the Timeline's frame, kept within the range the frame allows. ` +
      `A video or a sound also shows ${quoted(t("timeline.audio.gain"))}, a slider from 0% to ${Math.floor(TIMELINE_MAX_GAIN * 100)}% applied when you let go, one undo step each time, ` +
      `and a ${quoted(t("timeline.audio.mute"))} switch that silences the clip and turns the slider off; a Commenter or Viewer sees the volume as a percentage, or ${quoted(t("timeline.audio.mute"))}. ` +
      `Every clip but a sound also shows ${quoted(t("timeline.edit.transform"))}: ${quoted(t("timeline.edit.positionX"))} and ${quoted(t("timeline.edit.positionY"))} in pixels of the Timeline's frame, ` +
      `${quoted(t("timeline.edit.scaleX"))} and ${quoted(t("timeline.edit.scaleY"))} from 1% to 10000%, and ${quoted(t("timeline.edit.rotation"))}; ` +
      `the ${quoted(t("timeline.edit.lockRatio"))} switch below them, on by default, makes a change to one scale change the other in proportion; a Commenter or Viewer sees the values as text and no switch. ` +
      `For a clip that is not at the playhead the group shows ${quoted(t("timeline.edit.offFrame"))} Its values can still be changed. ` +
      "In the preview, click a layer to select its clip, the topmost one under the pointer; clicking where no layer is clears the selection. " +
      "A selected layer showing at the playhead gets a box with handles: drag inside it to move the layer, drag a corner to scale it in proportion, drag the middle of an edge to stretch its width or height, " +
      "and drag the round handle above it to rotate it around its centre. With snapping on, the layer's edges and centre lines snap to the frame's edges and centre lines and a guide line shows. " +
      "Playback pauses when a drag starts, each release is one undo step, and Esc cancels a drag without changing anything. A layer can be moved partly or wholly out of the frame; its handles stay reachable. " +
      "Drag a clip to move it, onto another track to change track, or into the dashed row above the top track to create a " +
      "new track. Drag the edges of the selected clip to trim it: a picture or a text stretches either way without limit (its left edge stops at frame 0), a video or a sound only as far as its file. " +
      "The toolbar below the play bar is one row of icon buttons whose names show on hover, followed by the shortcut where there is one: " +
      `a plus, ${quoted(t("timeline.addMedia"))}; a code icon, ${quoted(t("timeline.webAnimation.add"))}; a T, ${quoted(t("timeline.edit.addText"))}; ` +
      `then two curved arrows, ${quoted(t("timeline.edit.undo"))} and ${quoted(t("timeline.edit.redo"))}, faded when there is nothing to undo or redo; ` +
      `then scissors, ${quoted(t("timeline.edit.split"))} (splits the selected clip at the playhead), two sheets, ` +
      `${quoted(t("timeline.edit.duplicate"))} (places a copy right after it) and a bin, ${quoted(t("timeline.edit.delete"))}, which with no clip selected say to select one first; ` +
      `then, pushed to the ${end} end of the toolbar, three switches that look pressed while on, a magnet, ${quoted(t("timeline.edit.magnet"))}, an arrow to a line, ${quoted(t("timeline.edit.snap"))} and a chain link, ` +
      `${quoted(t("timeline.edit.linkage"))}, and last the ${quoted(t("timeline.edit.zoom"))} slider, named on hover too. ` +
      `When the toolbar is too narrow, its ${end}most controls move in order into a menu behind ${quoted(t("timeline.edit.more"))}, a button with three dots at its end, ` +
      `where each shows its icon, name and shortcut, the switches as ticked rows and the zoom as a slider row; they come back to the toolbar as it widens. The switches are yours and are kept for your account in this browser. ` +
      `A Commenter or Viewer sees ${quoted(t("timeline.addMedia"))} and the editing buttons faded, and no ${quoted(t("timeline.edit.addText"))}. ` +
      `With ${quoted(t("timeline.edit.magnet"))} on, clips on ${quoted(t("timeline.mainTrack"))} play end to end: a dropped clip is inserted ` +
      "and later clips move along, a deleted or trimmed clip closes its gap, and the start frame there is read only " +
      `(${quoted(t("timeline.edit.magnetStartHint"))}). On other tracks, or with the magnet off, a clip dropped on another ` +
      "covers it: the covered part is trimmed away, a clip covered in the middle splits in two, and a deleted clip leaves a gap. " +
      `With ${quoted(t("timeline.edit.linkage"))} on, clips above a main-track clip, sounds included, move or are deleted with it. ` +
      `${quoted(t("timeline.edit.snap"))} lines dragged edges up with other clip edges, the playhead and frame 0. ` +
      `An empty track above the main track shows a bin button in its header, named ${quoted(t("timeline.edit.deleteTrack"))} on hover. ` +
      "Keys: Left and Right move the selected clip one frame (Shift one second); on the main track with the magnet on they swap it with the clip before or after it; " +
      "with nothing selected they move the playhead; " +
      "Alt+Up and Alt+Down change its track, and Alt+Up on the top track adds a new track; Esc cancels a drag without changing anything; Delete or Backspace deletes; Cmd/Ctrl+D duplicates; Cmd/Ctrl+B splits; " +
      "Cmd/Ctrl+Z undoes and Cmd/Ctrl+Shift+Z or Ctrl+Y redoes your own edits; N turns snapping on or off.",
    `${quoted(t("timeline.edit.addText"))} places a new text reading ${quoted(t("timeline.text.default"))} at the playhead for a set length, on the lowest track above the main track and above every clip drawn there ` +
      "that is free for that long, or on a new top track, without moving or trimming any other clip. The new text is selected, with the cursor in its " +
      `${quoted(t("timeline.text.body"))} box ready for typing. The preview draws a text's lines centred in the frame, then places it by its position, size and angle like any layer.`,
    `${quoted(t("timeline.addMedia"))} opens a form with ` +
      `${quoted(t("timeline.material.project"))} and ${quoted(t("timeline.material.local"))}, and at the ${end} of that row a switch of three parts, ` +
      `${quoted(t("timeline.video", { kind: "video" }))}, ${quoted(t("timeline.video", { kind: "image" }))} and ${quoted(t("timeline.video", { kind: "audio" }))}, to choose the kind. ` +
      "The Project list shows the Project's registered files of that kind, a picture with its width and height, a video or a sound with its length; " +
      `${quoted(t("timeline.material.more"))} reads its next page. ` +
      `For a local file press ${quoted(t("timeline.material.chooseFile", { kind: "video" }))}, whose name follows the kind (such as ${quoted(t("timeline.material.chooseFile", { kind: "image" }))}). The form's ` +
      `${quoted(t("timeline.edit.track"))} starts at the selected clip's track or ${quoted(t("timeline.mainTrack"))} and lists every track and ` +
      `${quoted(t("timeline.edit.newTrack"))}; ${quoted(t("timeline.startFrame"))} starts at the sequence end and can be changed explicitly. ` +
      `${quoted(t("timeline.material.confirm"))} confirms that position and adds a separate clip each time; on the main track with the magnet on, the form names the clip it will follow and the clip is inserted there, keeping the main track end to end. ` +
      "A video or a sound added this way runs its whole file, a picture a set length its edges can stretch. " +
      "A local file is placed at once at that captured position as a clip named after the file, the form closes and the file uploads in the background; " +
      "the Space tab shows a spinner while the file is being sent. Until it is ready the clip is a plain card with a dashed border and reads " +
      `${quoted(t("timeline.upload.progress", { progress: 42 }))} or ${quoted(t("timeline.upload.uploading"))}, then ${quoted(t("timeline.upload.processing"))} once the file has been sent, ` +
      "and the uploader's properties panel shows a progress bar. Once the file has been sent it finishes on the server even if the uploader closes the page, " +
      "and the clip becomes a video, picture or sound clip, by what the file turned out to be, for everyone in the Space. " +
      "Meanwhile it can be moved, trimmed, split, duplicated or deleted like any clip, it has no position and size, a picture's has no in point, " +
      "and the preview shows nothing for it, only a note at the top right with its track. " +
      `A failed upload turns the clip red and reads ${quoted(t("timeline.upload.failed"))}. When the server failed it, every member's properties panel says why; ` +
      `when the file never reached the server, only the uploader's panel says why and the others read ${quoted(t("timeline.upload.failed"))}. ` +
      `On the uploader's page, when sending the same file again can help, the panel offers ${quoted(t("timeline.retry"))}; otherwise it adds ${quoted(t("timeline.upload.removeAndReadd"))} ` +
      `If the uploader leaves before the file has been sent, the clip turns grey and reads ${quoted(t("timeline.upload.unfinished"))}, and its panel adds ` +
      `${quoted(t("timeline.upload.removeAndReadd"))} Anyone who can edit can delete it. Undoing the placement removes the clip; the file still uploads to the Project's media, but no clip is added. ` +
      `A permission change requires another confirmation after editing is available. ` +
      `${quoted(t("timeline.cancel"))} ends the current material selection. ` +
      "Switching to another Space keeps uploading. Closing the Space while a file is being sent uses the existing warning. " +
      "The shared clips are loaded again when the Space reopens. Commenters and Viewers can inspect and preview the sequence.",
    "Videos, pictures, texts, sounds and web animation copies play together on one clock, and every video and sound at the playhead is heard at the same time, each at its own volume. " +
      "A video, picture or sound whose file cannot be read is noted at the top right of the preview with its track and why, the same reason its clip shows under its name and its properties panel shows: " +
      `${quoted(t("timeline.media.readFailed", { kind: "audio" }))}, with ${quoted(t("timeline.retry"))} in the note and the panel; ` +
      `a video still being prepared that the browser cannot play is noted there as ${quoted(t("canvas.miniTool.videoUI.preparingVideo"))}, and one whose ` +
      `preparation failed says why, with ${quoted(t("timeline.retry"))} when trying again can help; ` +
      "the other layers keep playing, and a retry reloads only that layer, with the preview waiting for it before going on together. " +
      `A text whose fonts fail to load is still drawn, in a fallback font, and noted there with its track as its fonts having failed to load, with ${quoted(t("timeline.retry"))}; ` +
      "playback goes on. " +
      "While a layer it needs is getting ready (a video or a sound loading, a picture decoding, a text's fonts loading), " +
      `small text above the position beside the play button reads ${quoted(t("timeline.transport.waiting"))}, and the slider, the menu and the buttons stay where they are. ` +
      `When the browser blocks playback with sound, playback pauses and says ${quoted(t("timeline.preview.playBlocked"))}`,
    `Web animations are made in Motion Spaces. ${quoted(t("timeline.webAnimation.add"))}, beside ${quoted(t("timeline.addMedia"))}, opens a list of the Project's finished web animations, ` +
      "read again each time it opens and grouped by the Space that made them (Motion Spaces first, then ones made in a Timeline before Motion existed, then " +
      `${quoted(t("timeline.webAnimation.picker.deletedSpace"))}); each row shows its name, aspect ratio and length. A web animation still being made is not listed until it finishes. ` +
      "Pressing a row places a separate copy at the playhead, on the lowest track above the main track and above every video, picture and text there that is free for its length, or on a new top track, and closes the list; " +
      "open it again and press the same row to place another copy. " +
      `${quoted(t("timeline.webAnimation.picker.loadMore"))} reads more, and with none it says ${quoted(t("timeline.webAnimation.picker.empty"))}. ` +
      "Web animation copies are violet with a code icon and are edited like video clips (move, trim, split, duplicate, delete); changing or removing one copy leaves the " +
      "other copies and the web animation itself as they are. A copy is named by its request; a modification's copy is named after the request it was modified from " +
      "followed by its own change. The selected copy's panel shows the whole request and, for a modification, a line naming the request it was modified from. " +
      "A copy placed in a Timeline before Motion existed can be bound to a web animation that never finished; while it runs the copy is dashed, " +
      "and once it failed, was cancelled or expired the copy is red, and its panel says why and offers " +
      `${quoted(t("timeline.webAnimation.openInMotion"))} when the Project has a Motion Space, which opens the newest Motion Space with that run ` +
      `highlighted under ${quoted(t("spaces.webAnimation.failed"))} in ${quoted(t("spaces.webAnimation.madeInTimeline"))}, where ` +
      `${quoted(t("timeline.webAnimation.retry"))} opens the dialog filled in as before. ` +
      "In the preview copies stack by track with the other clips, so a copy wholly covered by a higher layer is not seen. A copy bound to a web animation that has not finished, or ended without a result, is noted at the top right of the " +
      "preview with its track and its status, a copy whose page is still loading shows nothing and is noted there as loading, " +
      "and a copy whose page cannot be loaded is noted there as unavailable with " +
      `${quoted(t("timeline.retry"))}. Commenters and Viewers see the copies and their panels, without ${quoted(t("timeline.webAnimation.add"))}.`,
    "## Motion spaces",
    `A Space of the ${quoted(t("spaces.kind.webAnimation"))} type makes web animations: animated web pages written by a model, played on a clock and exported as video. ` +
      `A new one cannot be made on the web for now: ${quoted(t("spaces.create.title"))} and ${quoted(t("studio.container.projects.new"))} show no such card, and a Timeline offers no way to make one; ` +
      "a Motion Space a Project already has opens from its tab or the Space list and works the same way. " +
      "The selected web animation fills the Space. Every control is on one floating bar at the bottom, as icon buttons named on hover: play and the time first, then a " +
      `slider with a small mark for each annotation (hovering a mark shows what it says, pressing it opens it), then what the shown result offers, then a details button (three dots), and at the ${end} end ` +
      `${quoted(t("spaces.webAnimation.executions"))}, ${quoted(t("spaces.webAnimation.annotations"))} and ${quoted(t("spaces.webAnimation.new"))}. ` +
      `With no finished web animation yet the middle says ${quoted(t("spaces.webAnimation.empty"))} with ${quoted(t("spaces.webAnimation.new"))}; otherwise the newest finished one is shown. ` +
      `A result whose page cannot be loaded shows ${quoted(t("timeline.webAnimation.unavailable"))} with ${quoted(t("timeline.retry"))}.`,
    `${quoted(t("spaces.webAnimation.new"))} opens a dialog: ${quoted(t("timeline.webAnimation.dialog.prompt"))}, ${quoted(t("timeline.webAnimation.dialog.engine"))} (DeepSeek), ` +
      `${quoted(t("timeline.webAnimation.dialog.aspect"))} (16:9, 9:16 or 1:1) and ${quoted(t("timeline.webAnimation.dialog.duration"))}. ${quoted(t("timeline.webAnimation.dialog.execute"))} starts it; ` +
      "if it is refused, for example because the Studio has no credits left, the dialog keeps what you typed and shows why. Usage is charged when the run ends. " +
      `The middle keeps showing what it showed; the list opens on the ${quoted(t("spaces.webAnimation.inProgress"))} tab with the new run highlighted.`,
    `${quoted(t("spaces.webAnimation.executions"))} and ${quoted(t("spaces.webAnimation.annotations"))} each open a panel on the ${end} of the Space, one at a time; pressing the button again, ` +
      `the panel's X or Esc closes it. The ${quoted(t("spaces.webAnimation.executions"))} button shows how many are in progress. Its panel has ${quoted(t("spaces.webAnimation.completed"))}, ` +
      `${quoted(t("spaces.webAnimation.inProgress"))} and ${quoted(t("spaces.webAnimation.failed"))} with their counts; each row shows the name, frame, length and time. ` +
      "Only a finished web animation or video shows in the middle: pressing a row in the first tab shows it. " +
      `A row in progress also shows its stage, with ${quoted(t("timeline.webAnimation.cancel"))} for runs of this Project; ` +
      `a run past the number of tasks one person runs at once waits its turn, says ${quoted(t("timeline.webAnimation.status.queued"))} with an hourglass and why, and can be cancelled. ` +
      `A row under ${quoted(t("spaces.webAnimation.failed"))} ` +
      `(failed, cancelled or expired) shows why, with ${quoted(t("timeline.webAnimation.retry"))}, which opens the dialog filled in as before, or ${quoted(t("spaces.webAnimation.reexport"))} for a video. ` +
      `An empty ${quoted(t("spaces.webAnimation.inProgress"))} tab says ${quoted(t("spaces.webAnimation.emptyInProgress"))}, and an empty ${quoted(t("spaces.webAnimation.failed"))} tab says ${quoted(t("spaces.webAnimation.emptyFailed"))}. ` +
      `Ones made in a Timeline before Motion existed are listed at the end under ${quoted(t("spaces.webAnimation.madeInTimeline"))}, and can be modified and exported like the others. ` +
      "A modification is named after the request it was modified from followed by its own change, and an exported video after the web animation it renders.",
    `On a finished web animation the bar offers ${quoted(t("spaces.webAnimation.addAnnotation"))}, ${quoted(t("spaces.webAnimation.modify"))} and ${quoted(t("spaces.webAnimation.export"))}. ` +
      `${quoted(t("spaces.webAnimation.modify"))} opens the dialog titled ${quoted(t("spaces.webAnimation.dialog.modifyTitle"))}, with a small preview of the shown web animation at the top, ` +
      `to describe the change under ${quoted(t("spaces.webAnimation.dialog.instruction"))}; the aspect ratio and length start as the shown one's, and once either differs the dialog says ` +
      `${quoted(t("spaces.webAnimation.dialog.relayout"))} It makes a new web animation from the shown one, which stays as it was with its annotations. ` +
      `${quoted(t("spaces.webAnimation.export"))} renders it to a video in this Space: the middle keeps what it showed and the list opens on ${quoted(t("spaces.webAnimation.inProgress"))} with the export highlighted. ` +
      `While its export is being made or finished, the button reads ${quoted(t("spaces.webAnimation.viewVideo"))}: it shows the video once it is finished, and before that opens ${quoted(t("spaces.webAnimation.inProgress"))} with the export highlighted. ` +
      `On a finished video the bar offers ${quoted(t("spaces.webAnimation.download"))}, ${quoted(t("spaces.webAnimation.placeOnCanvas"))} and ${quoted(t("spaces.webAnimation.viewSource"))}. ` +
      `${quoted(t("spaces.webAnimation.placeOnCanvas"))} lists the Project's canvases (it is unavailable with ${quoted(t("spaces.webAnimation.noCanvas"))} when there are none) and puts the video on the chosen one ` +
      `near the middle of its last view, then says it was put there with a button to view it, ${quoted(t("spaces.webAnimation.viewPlaced"))}, which opens that Canvas with the video selected. ` +
      `The details button shows the name, the request, the steps, the usage and ${quoted(t("spaces.webAnimation.modifiedFromLabel"))} for a modification ` +
      "(pressing the web animation it names shows that one, at its earliest open annotation when it has any).",
    `${quoted(t("spaces.webAnimation.addAnnotation"))} pauses playback at the current time; click the picture to mark a spot, or just write, then send. ` +
      `The ${quoted(t("spaces.webAnimation.annotations"))} button shows how many are open; its panel lists this Space's annotations grouped by web animation and ordered by time, ` +
      "with a switch between open and all. Pressing one, its mark on the slider or its pin on the picture shows that web animation at that time with the annotation's card " +
      "beside its spot, and opens this panel with the annotation in view (switched to all when it is resolved). In the card you can reply, resolve or reopen it; " +
      "the card stays open while you work elsewhere, and its X or Esc closes it. A reply you have not sent stays in its card until you send it. " +
      postedShows("An annotation", "in its card and in the panel, a reply in its card alone,") +
      "Closing an annotation you have started writing asks before throwing it away. Everyone in the Space sees annotations as they are written.",
    `Commenters and Viewers can open both panels, play, read annotations and download videos, without ${quoted(t("spaces.webAnimation.new"))} or any action that changes something; a Commenter also writes annotations.`,
    "## 3D spaces",
    `${quoted(t("spaces.kind.threeD"))} is a collaborative scene alongside Canvas and Document, opened as a Space tab. ` +
      "The new Project and new Space dialogs offer the same type picker. The scene is shared; the viewing camera and selection are personal. " +
      "This interface arranges built-in objects, imported models and generated models.",
    `The floating ${start} rail starts with a plus icon, ${quoted(t("spaces.threeD.add"))}. Its menu offers ` +
      `${quoted(t("spaces.threeD.addBox"))} and ${quoted(t("spaces.threeD.addFigure"))}, which place a ` +
      `${quoted(t("spaces.threeD.box"))} or ${quoted(t("spaces.threeD.figure"))}. ` +
      `The upload-arrow icon below it, ${quoted(t("spaces.threeD.importModel.title"))}, opens the import dialog; it is unavailable while you cannot edit. ` +
      `The dialog takes ${quoted(t("spaces.threeD.importModel.chooseFiles"))}, ${quoted(t("spaces.threeD.importModel.chooseFolder"))} or files dropped on it: ` +
      "a glTF 2.0 .glb, or a .gltf with its .bin and texture files, or a ZIP holding them. It checks the files, previews the model, " +
      `and shows ${quoted(t("spaces.threeD.importModel.name"))}, which starts as the main file's name. With several main files, pick one under ` +
      `${quoted(t("spaces.threeD.importModel.entry"))}; when files are missing it lists their paths and ${quoted(t("spaces.threeD.importModel.addResources"))} adds them. ` +
      "A small button under the model's details shows or hides the list of its files. " +
      `${quoted(t("spaces.threeD.importModel.confirm"))} starts the upload: the dialog waits and cannot be closed while the upload is being prepared, ` +
      `then closes and the ${quoted(t("spaces.threeD.tasks"))} panel opens on the new row. You can start another import at once. ` +
      "While a file is still being sent, closing this Space's tab is held back and leaving the page asks first. " +
      `The sparkle icon below it, ${quoted(t("spaces.threeD.generate"))}, opens the generation dialog described below. ` +
      `The dimmed speech-bubble entry shows ${quoted(t("spaces.threeD.annotationsLater"))} on hover. ` +
      `The keyboard icon at the bottom of the ${start} rail opens ${quoted(t("spaces.threeD.controls"))}, which says ${quoted(t("spaces.threeD.helpBody"))}`,
    `The ${quoted(t("spaces.threeD.generate"))} dialog makes a 3D model; the 3D Space only generates 3D models, and pictures are generated on a Canvas. ` +
      "It opens in the middle of the screen over the 3D Space, with its title and a one-line description at its top. " +
      `When the model list cannot be loaded, it closes at once and a message says why: ${quoted(t("canvas.generatePanel.catalogUnavailable"))}, or, when offline, ` +
      `${quoted(t("canvas.generatePanel.catalogOffline"))} ` +
      `Opened from the rail it starts empty and says ${quoted(t("spaces.threeD.generateDialog.descriptionBlank"))} ` +
      `On top, under ${quoted(t("spaces.threeD.generateDialog.common"))}, are the model's settings both modes share, in two columns with each setting's name at the ${start} of its row: switches, choices that show the value set and list every value when clicked, and number boxes. ` +
      `The last switch, ${quoted(t("canvas.generatePanel.param.rig_skeleton"))}, is off by default; turned on, the finished model also gets a skeleton so it can be posed, and the estimate includes that step. ` +
      "A setting another choice holds is locked; clicking it shows why in a short message, such as " +
      `${quoted(t("spaces.threeD.force.low_poly_skips_parts"))} ${quoted(t("spaces.threeD.force.pbr_needs_texture"))} ${quoted(t("spaces.threeD.force.parts_geometry_only"))} or ${quoted(t("spaces.threeD.force.fast_uses_v35"))} ` +
      "A value a setting does not accept shows the rule it breaks under that setting. " +
      "The middle part holds the mode's own content and, below it, its own settings laid out the same way. " +
      `For ${modeName("t23d")} that is the ${quoted(t("spaces.threeD.generateDialog.prompt"))} box with a character count. ` +
      `For ${modeName("i23d")} it is ${quoted(t("spaces.threeD.generateDialog.views"))}: four view slots, ${quoted(t("spaces.threeD.generateDialog.view.front"))}, ` +
      `${quoted(t("spaces.threeD.generateDialog.view.left"))}, ${quoted(t("spaces.threeD.generateDialog.view.back"))} and ${quoted(t("spaces.threeD.generateDialog.view.right"))}, ` +
      `with ${quoted(t("spaces.threeD.generateDialog.view.front"))} marked ${quoted(t("spaces.threeD.generateDialog.required"))} and the line ` +
      `${quoted(t("spaces.threeD.generateDialog.viewsHint"))} The slot to fill next has a plus button whose menu offers ` +
      `${quoted(t("spaces.threeD.generateDialog.upload"))} (a picture from the computer) and ${quoted(t("spaces.threeD.generateDialog.pickProject"))}; ` +
      `a slot after it shows a dash whose tooltip says ${quoted(t("spaces.threeD.generateDialog.fillEarlier"))}. ` +
      `A filled slot shows its picture with a small button at its top ${end}, whose menu offers the same two plus ` +
      `${quoted(t("spaces.threeD.generateDialog.removeView"))}; removing a view moves the later ones forward. ` +
      `An upload shows a progress bar in its slot; one that fails stays in its place saying ${quoted(t("spaces.threeD.generateDialog.uploadFailed"))}, ` +
      "with the plus button and its menu, and the next slot opens only once it is replaced or removed. " +
      `${quoted(t("spaces.threeD.generateDialog.pickProject"))} opens ${quoted(t("spaces.threeD.picker.title"))} with two tabs: ` +
      `${quoted(t("spaces.threeD.picker.project"))} lists this Project's pictures, and ${quoted(t("spaces.threeD.picker.more"))} reads the next page; ` +
      `${quoted(t("spaces.threeD.picker.local"))} takes ${quoted(t("spaces.threeD.picker.formats"))} through ${quoted(t("spaces.threeD.picker.chooseFile"))}, which uploads into the slot. ` +
      "Clicking a picture or choosing a file closes it and fills the slot. " +
      `The bottom row has a rounded mode button at the ${start} showing ${modeName("t23d")} or ${modeName("i23d")}, whose list opens upward to switch, ` +
      `followed by the model that runs, Tripo H3.1; at the ${end}, a star with the credit ` +
      "estimate and the round button with an upward arrow, which generates. That button is unavailable while a view is uploading, a setting is not accepted, " +
      `the prompt is empty (${modeName("t23d")}), no view is filled or a view's upload failed (${modeName("i23d")}). ` +
      `On the answer it closes and the ${quoted(t("spaces.threeD.tasks"))} panel opens on the new row, clearing the panel's filters if they would hide it; a generation that could not start gets its row too, with the reason and ${quoted(t("spaces.threeD.taskList.retry"))}. ` +
      "Closing the dialog while the generation is being submitted lets the submission carry on, and its answer still opens the panel on the new row. " +
      "A refusal, such as too few credits or a view that is not a picture of this Project, keeps the dialog open with everything in it and says why in a short message. " +
      `A generation waiting its turn, past the number of tasks one person runs at once, says ${quoted(t("canvas.task.status.waiting"))} on its row, counts no minutes, ` +
      `offers ${quoted(t("common.cancel"))} and says why it waits. Your own task's row says ${quoted(t("canvas.task.waitReasonLimit", { limit: 2 }))} ` +
      `Someone else's says ${quoted(t("canvas.task.waitReasonOtherLimit", { limit: 2 }))} One that has started running cannot be cancelled.`,
    `The floating bar at the bottom ${end} orders ${quoted(t("spaces.threeD.undo"))}, ${quoted(t("spaces.threeD.redo"))}, ` +
      `${quoted(t("spaces.threeD.properties"))}, ${quoted(t("spaces.threeD.objects"))}, ${quoted(t("spaces.threeD.tasks"))}, ` +
      `${quoted(t("spaces.threeD.director.open"))} (a clapperboard icon), ${quoted(t("spaces.threeD.viewfinder.open"))} (four frame corners) and ` +
      `${quoted(t("spaces.threeD.minimap"))}. The open panel's button shows selected. ` +
      `${quoted(t("spaces.threeD.tasks"))} carries how many imports and generations run, waiting ones included (99+ past 99; none at 0). ` +
      `Click one to open its panel on the ${end}; click the same button again to close it, or another to switch content. ` +
      `An X with the ${quoted(t("spaces.threeD.closePanel"))} tooltip also closes the panel. Its content scrolls above the minimap. ` +
      "Opening a header menu while the panel is open keeps keyboard focus in that new menu. " +
      "The minimap button toggles the scene's top view; clicking that map navigates your personal viewing camera. It is unavailable while the viewfinder is open.",
    `The frame button in that bar, ${quoted(t("spaces.threeD.viewfinder.open"))}, takes a still of the scene to use for picture and video generation; it is unavailable to a Commenter or Viewer. ` +
      `Clicking it shows a frame over the view with everything outside it dimmed; an open ${end} panel closes and is not reopened when the viewfinder closes (its own buttons still open it meanwhile), the minimap and the ${start} rail are put away until it closes, and selecting an object no longer opens its panel by itself. ` +
      `The frame starts as the largest one of the chosen aspect ratio that fits, and moves back into place when the window, the chat column or the ${end} panel changes the view's size. ` +
      `Dragging any of its four corners resizes it with the opposite corner fixed: square corners keep the ratio, round corners (under ${quoted(t("common.freeRatio"))}) change width and height separately. ` +
      "The view still turns and zooms, and objects can still be selected and moved. " +
      `Under the frame, a menu offers the aspect ratio (${quoted(t("common.freeRatio"))}, 16:9, 9:16, 1:1, 4:3, 3:4, 3:2 and 2:3, starting at 16:9), the still's size in pixels (its long edge is ${String(getSceneConfig().capture.long_edge_px)}), ` +
      `${quoted(t("spaces.threeD.viewfinder.cancel"))} and ${quoted(t("spaces.threeD.viewfinder.confirm"))}. ` +
      `${quoted(t("spaces.threeD.viewfinder.confirm"))} takes the still without the grid, handles, selection outlines, joint dots or a selected part's tint; while a model is loading it says ${quoted(t("spaces.threeD.viewfinder.modelsLoading"))}. ` +
      `Then the menu shows ${quoted(t("spaces.threeD.viewfinder.toAgent"))}, ${quoted(t("spaces.threeD.viewfinder.toCanvas"))}, ${quoted(t("spaces.threeD.viewfinder.copy"))} and ` +
      `${quoted(t("spaces.threeD.viewfinder.reframe"))}, and the view stays still; the frame shows the still, and the toolbar of the selected objects is put away until the viewfinder goes back to framing or closes. ` +
      `${quoted(t("spaces.threeD.viewfinder.toAgent"))} opens the chat column and attaches the still to the conversation on screen, where it uploads like a picture attached by hand, saying ${quoted(t("spaces.threeD.viewfinder.addedToAgent"))}. ` +
      `${quoted(t("spaces.threeD.viewfinder.toCanvas"))} lists every Canvas of the Project under ${quoted(t("spaces.threeD.viewfinder.canvasListTitle"))}, even when there is one, or says ${quoted(t("spaces.threeD.viewfinder.noCanvas"))}. ` +
      "Clicking one puts an image node holding the still on that Canvas, beside what is already there, whether or not its tab is open; " +
      `a message naming that Canvas has ${quoted(t("spaces.threeD.viewfinder.view"))}, which opens that Canvas and selects the node. ` +
      "The node shows the upload as any upload onto a Canvas does, failures included. When the Canvas cannot be reached a message says so and nothing is placed. " +
      `${quoted(t("spaces.threeD.viewfinder.copy"))} puts the still on the clipboard as a PNG, saying ${quoted(t("spaces.threeD.viewfinder.copied"))}. ` +
      "The viewfinder hands the still over and closes as soon as it is in the chat attachments, on the Canvas or on the clipboard; until then its button waits and the others are unavailable. " +
      "Uploading goes on in the chat attachments or on the Canvas node, which show how it ends. When the still could not be handed over, the viewfinder stays on it to try again. " +
      `Clicking the frame button or pressing Escape closes the viewfinder; on the still, Escape goes back to framing. Closing it before the hand-over lets the hand-over finish, and its result is told in a message. ` +
      "Switching to another Space tab and back keeps the viewfinder as it was. " +
      "Looking through a camera from the director console uses the same frame and menu with these differences: the frame has the camera's own aspect ratio, the view shows exactly what the camera sees, " +
      `and ${quoted(t("spaces.threeD.director.exitCamera"))} replaces ${quoted(t("spaces.threeD.viewfinder.cancel"))} and goes back to the view you had before. ` +
      `The aspect ratio in the menu is the camera's own and changing it changes the camera for everyone; under ${quoted(t("common.freeRatio"))}, dragging a corner changes the camera's free ratio. ` +
      "Dragging anywhere except on a transform handle or a joint dot moves the camera itself: a left drag turns it around a point ahead of it without rolling it, a right drag or Shift with a left drag slides it, and the wheel moves it forward or back. " +
      "A click still selects. The move is written when you let go, or shortly after the wheel stops. " +
      `A locked camera does not move, and a drag on it says ${quoted(t("spaces.threeD.director.cameraLocked"))} ` +
      "A Commenter or Viewer can look through a camera and leave it, but cannot move it, change its ratio or take a still. " +
      `If the camera is deleted meanwhile, a still already taken stays, the view otherwise goes back, and a message says ${quoted(t("spaces.threeD.director.cameraDeleted"))} ` +
      `Escape first stops a drag in progress, then steps the viewfinder back, and only then closes the ${end} panel. ` +
      `${quoted(t("spaces.threeD.viewfinder.confirm"))} takes the still with the camera's own lens. When you cannot edit, the still offers only ${quoted(t("spaces.threeD.viewfinder.copy"))}.`,
    `The ${quoted(t("spaces.threeD.director.open"))} panel is where cameras and lights are set up; while it is open, selecting an object in the scene keeps it open instead of switching to ${quoted(t("spaces.threeD.properties"))}. ` +
      `Under ${quoted(t("spaces.threeD.director.cameras"))}, the plus icon ${quoted(t("spaces.threeD.director.saveView"))} saves what you see as a new camera, 16:9, aimed and zoomed to match the largest 16:9 frame of the view; ` +
      "with the viewfinder open it takes the frame and ratio shown, and while looking through a camera it copies that camera. " +
      `Each camera has a card with its live picture, a row with its number, name, lens and ratio, a lock icon when locked, and a ${quoted(t("spaces.threeD.director.more"))} menu with ` +
      `${quoted(t("spaces.threeD.properties"))}, ${quoted(t("spaces.threeD.duplicate"))}, ${quoted(t("spaces.threeD.lock"))} or ${quoted(t("spaces.threeD.unlock"))}, and ${quoted(t("spaces.threeD.delete"))} (unavailable while locked). ` +
      `Clicking the picture, whose tooltip says ${quoted(t("spaces.threeD.director.look"))}, looks through that camera; that card gets a dark border. ` +
      `With no camera it says ${quoted(t("spaces.threeD.director.camerasEmpty"))} ` +
      `Under ${quoted(t("spaces.threeD.director.lights"))}, the plus icon ${quoted(t("spaces.threeD.director.addLight"))} offers ${quoted(t("spaces.threeD.director.lightDirectional"))}, ` +
      `${quoted(t("spaces.threeD.director.lightPoint"))} and ${quoted(t("spaces.threeD.director.lightSpot"))}; a new light is white, casts shadows and sits above and in front of the centre of your view, to the left, aimed at it. ` +
      `A scene holds at most ${String(getSceneConfig().director.max_lights)} lights: at that number the three choices are unavailable and the section says so. ` +
      `Each light's row has a colour dot, its name, its type and a ${quoted(t("spaces.threeD.castShadow"))} switch; a row may say ${quoted(t("spaces.threeD.director.lightOverLimit"))} ` +
      `or ${quoted(t("spaces.threeD.director.shadowBudget"))}, when this computer's graphics cannot show another shadow. With no light it says ${quoted(t("spaces.threeD.director.lightsEmpty"))} ` +
      `Under ${quoted(t("spaces.threeD.director.ambient"))} are a ${quoted(t("spaces.threeD.color"))} swatch and an ${quoted(t("spaces.threeD.intensity"))} slider shared by everyone. ` +
      "Clicking a camera's or light's icon in the scene, the dot, name or type on its light row, or its card menu's first item selects it and opens its settings under its card or row, and a selected light's row is outlined: the name, " +
      `for a camera ${quoted(t("spaces.threeD.focalLength"))} (presets from 14 to 200 mm, ${quoted(t("spaces.threeD.director.customFocal"))}, and a box taking 8 to 300) and ${quoted(t("spaces.threeD.frame"))}, ` +
      `for a light ${quoted(t("spaces.threeD.color"))}, ${quoted(t("spaces.threeD.intensity"))} and, for a spotlight, ${quoted(t("spaces.threeD.angle"))} (its ${quoted(t("spaces.threeD.castShadow"))} switch is the one on its row), and a ${quoted(t("spaces.threeD.lock"))} switch. ` +
      `${quoted(t("spaces.threeD.properties"))} shows the same settings, a light's ${quoted(t("spaces.threeD.castShadow"))} switch among them, with the position and rotation. A slider or colour previews while you drag and is written once when you let go. ` +
      "Cameras and lights are moved and turned in the scene like objects; they cannot be scaled and a point light cannot be turned. They show up in the object list and on the minimap, but never in a still or a camera's picture. " +
      "Everyone in the Space sees the same cameras, lights and ambient light; which camera you look through is yours alone. A Commenter or Viewer can only watch the cards and look through cameras.",
    `The ${quoted(t("spaces.threeD.tasks"))} panel lists every member's model imports and generations in this Space, newest first, the same for everyone. ` +
      `Its header has ${quoted(t("spaces.threeD.taskList.filter"))}, whose menu offers ${quoted(t("spaces.threeD.taskList.filterRunning"))}; ` +
      `${quoted(t("spaces.threeD.taskList.filterKind"))}: ${quoted(t("spaces.threeD.taskList.filterAll"))}, ${quoted(t("spaces.threeD.taskList.kind"))} or ${quoted(t("spaces.threeD.taskList.kindGeneration"))}; ` +
      `${quoted(t("spaces.threeD.taskList.filterStarter"))}: ${quoted(t("spaces.threeD.taskList.filterEveryone"))} or ${quoted(t("spaces.threeD.taskList.filterMe"))}; and ` +
      `${quoted(t("spaces.threeD.taskList.filterOrigin"))}: ${quoted(t("spaces.threeD.taskList.filterAll"))}, ${quoted(t("spaces.threeD.taskList.originSpace"))} or ${quoted(t("spaces.threeD.taskList.originAgent"))}. ` +
      "The button shows how many filters are on; filters change only your own screen. " +
      `An import row shows the model's name, ${quoted(t("spaces.threeD.taskList.kind"))}, who started it (${quoted(t("spaces.threeD.taskList.you"))} for you, ${quoted(t("spaces.threeD.taskList.member"))} when the name is unknown) and its state: ` +
      `${quoted(t("spaces.threeD.taskList.running"))} with a percentage while the uploader's page is sending it (no percentage for a model a local Agent brings in), ${quoted(t("spaces.threeD.taskList.registering"))}, ` +
      `${quoted(t("spaces.threeD.taskList.done"))}, ${quoted(t("spaces.threeD.taskList.failed"))} or ${quoted(t("spaces.threeD.taskList.expired"))} after two hours without an end. ` +
      `Resting the pointer on a cut-off name shows it whole. A finished row has ${quoted(t("spaces.threeD.taskList.place"))}: each press puts one copy on the ground at the centre of your view and selects it, ` +
      "and the panel stays open for the next one; a row that timed out but whose model arrived later has it too. " +
      `A failed row, and a timed-out one with no model, has ${quoted(t("spaces.threeD.taskList.remove"))}; the page that uploaded a failed row also has ` +
      `${quoted(t("spaces.threeD.taskList.retry"))} when sending the same file again could succeed, until that page is reloaded. ` +
      `A generation row shows its name (for ${modeName("t23d")}, the start of its prompt), ${quoted(t("spaces.threeD.taskList.kindGeneration"))}, for ${modeName("i23d")} the input pictures as thumbnails (resting the pointer on one previews it), ` +
      `then the model · who started it · ${quoted(t("spaces.threeD.taskList.originSpace"))} or ${quoted(t("spaces.threeD.taskList.originAgent"))} (with a robot icon), and its state: ` +
      `${quoted(t("spaces.threeD.taskList.generating"))}, with the minutes after the first, ${quoted(t("spaces.threeD.taskList.done"))}, ` +
      `${quoted(t("spaces.threeD.taskList.failed"))} with its reason, or ${quoted(t("spaces.threeD.taskList.expired"))}; one whose model arrived after it timed out shows ${quoted(t("spaces.threeD.taskList.done"))}. ` +
      `A generation asked to rig a skeleton adds a line: ${quoted(t("spaces.threeD.taskList.willRig"))} while it runs, then ${quoted(t("spaces.threeD.taskList.rigged"))}, ` +
      `or ${quoted(t("spaces.threeD.taskList.rigFailed"))} when only the skeleton step failed; that model is still delivered and placeable, and only the generation is charged. ` +
      `A generation row with a model has ${quoted(t("spaces.threeD.taskList.place"))} as well. ` +
      `A failed generation, and a timed-out one with no model, has ${quoted(t("spaces.threeD.taskList.remove"))} and, for the member who started it while they can edit, ` +
      `${quoted(t("spaces.threeD.taskList.retry"))}: it opens the generation dialog filled with that task's prompt or pictures and settings, saying ` +
      `${quoted(t("spaces.threeD.generateDialog.descriptionRetry"))} On a timed-out row ${quoted(t("spaces.threeD.taskList.retry"))} first checks the task: if it is still running it says ` +
      `${quoted(t("spaces.threeD.taskList.stillRunning"))} and if its model has arrived it says ${quoted(t("spaces.threeD.taskList.hasResult"))} ` +
      `Any row whose model is in the scene has ${quoted(t("spaces.threeD.taskList.locate"))}, which selects every object placed from it, turns the view so they are all in sight, and keeps the panel open. ` +
      `A row holding a model cannot be removed. A Commenter or Viewer sees the list with no button but ${quoted(t("spaces.threeD.taskList.locate"))}. ` +
      `When there are none it says ${quoted(t("spaces.threeD.taskList.empty"))} The project activity records each import whose file was uploaded, under the model's name; importing a model this studio already has adds no activity entry.`,
    `A 3D generation an online Agent proposes appears in its chat as a card headed ${quoted(t("chat.sceneProposal.title"))} (a local Agent's starts at once in the 3D Space it names, without one): its short reason, the mode (${modeName("t23d")} or ${modeName("i23d")}), ` +
      `the model, the estimated credits, the prompt or the input pictures, the main settings (the switches that are on, each switch that is on by default but turned off as its name followed by ${quoted(t("canvas.generatePanel.switchOff"))}, and each choice after its setting's name), and ${quoted(t("chat.sceneProposal.open"))}. ` +
      "The card belongs to no particular Space: pressing it opens the generation dialog in the middle of the screen of the 3D Space in front, filled with the proposal and saying " +
      `${quoted(t("spaces.threeD.generateDialog.descriptionAgent"))} The card itself generates nothing; the user checks the dialog and presses its upward-arrow button. ` +
      `With no 3D Space in front it shows ${quoted(t("chat.sceneProposal.needScene"))} and opens nothing. ` +
      `While that Space is already submitting a generation, the card, like a generation row's ${quoted(t("spaces.threeD.taskList.retry"))}, shows ${quoted(t("spaces.threeD.proposalBusy"))} and changes nothing. ` +
      "The 3D Space only generates 3D models; images are generated on the Canvas. To start from a new picture, generate it on a Canvas first, " +
      `then choose it in an ${modeName("i23d")} view slot with ${quoted(t("spaces.threeD.generateDialog.pickProject"))}.`,
    `The ${quoted(t("spaces.threeD.objects"))} panel lists scene objects; when empty it says ${quoted(t("spaces.threeD.empty"))} ` +
      "Click an object in the list or viewport to select it; Shift-click adds it to or removes it from the selection. " +
      "Click empty space to clear the selection. Selected objects have outlines; the list also marks selected rows and locked objects.",
    `Selecting an object shows a floating menu at the bottom centre with ${quoted(t("spaces.threeD.move"))}, ${quoted(t("spaces.threeD.rotate"))} and ` +
      `${quoted(t("spaces.threeD.scale"))}: select a mode and drag its scene handles. A multi-selection transforms around its centre. ` +
      `${quoted(t("spaces.threeD.focus"))} frames the selection, ${quoted(t("spaces.threeD.duplicate"))} makes independent selected copies, ` +
      `and ${quoted(t("spaces.threeD.delete"))} removes the selection. The viewport's mouse controls orbit, pan and zoom your own view; ` +
      "they do not move another user's camera. Your last view is kept for this account and scene on this browser. " +
      `If it cannot be stored, ${quoted(t("spaces.threeD.viewFailed"))} appears.`,
    `Selecting objects automatically opens the ${end} ${quoted(t("spaces.threeD.properties"))} panel; changing the selection updates it. ` +
      "Clearing the selection closes its properties panel. The properties button is available with a selection. " +
      `For one object it shows ${quoted(t("spaces.threeD.name"))}, ${quoted(t("spaces.threeD.position"))}, ` +
      `${quoted(t("spaces.threeD.rotation"))} and ${quoted(t("spaces.threeD.scale"))}, with X, Y and Z boxes. ` +
      `For one ${quoted(t("spaces.threeD.figure"))}, ${quoted(t("spaces.threeD.box"))}, imported model or generated model it also has an ${quoted(t("spaces.threeD.look.title"))} section; the 3D appearance section of this guide covers it. ` +
      "Position is in metres, rotation in degrees, and scale values must be positive. Enter or leaving a box applies it; " +
      `switching to another Space keeps unfinished input and validation errors. Return and reopen ${quoted(t("spaces.threeD.properties"))} to continue. ` +
      "Closing the panel, opening another panel or overlay, or changing the selection ends that temporary input. " +
      "Names follow Canvas renaming: trim surrounding whitespace, leave the existing name for a blank draft, and keep composition-confirming or repeated keys in the input. " +
      `Escape cancels its draft. A rejected value stays in the box, which shows ${quoted(t("spaces.threeD.valueFailed"))} Correct it or cancel. ` +
      `For several objects the panel shows a selection count, ${quoted(t("spaces.threeD.mixed"))} where their values differ, and ` +
      `${quoted(t("spaces.threeD.multiTransform"))} Use the viewport handles to change them together.`,
    `For one object, below ${quoted(t("spaces.threeD.scale"))}, a ${quoted(t("spaces.threeD.pose.title"))} section appears once its model has loaded. ` +
      `A model without a skeleton says ${quoted(t("spaces.threeD.pose.noSkeleton"))} A humanoid character (the built-in ${quoted(t("spaces.threeD.figure"))}, a generated model rigged with a skeleton, or an imported humanoid rig) ` +
      `offers the presets ${quoted(t("spaces.threeD.pose.stand"))}, ${quoted(t("spaces.threeD.pose.sit"))}, ${quoted(t("spaces.threeD.pose.lie"))}, ` +
      `${quoted(t("spaces.threeD.pose.walk"))} and ${quoted(t("spaces.threeD.pose.wave"))}; each replaces the whole pose and keeps the object where it is. ` +
      `Another skeleton says ${quoted(t("spaces.threeD.pose.humanoidOnly"))} Both offer the ${quoted(t("spaces.threeD.pose.jointMode"))} switch and ` +
      `${quoted(t("spaces.threeD.pose.reset"))}, which returns the model to its own resting pose. ` +
      `A pose can set up to ${String(SCENE_POSE_MAX_KEYS)} bones of one object; posing one more bone is refused with a notice naming that limit. ` +
      `With ${quoted(t("spaces.threeD.pose.jointMode"))} on, dots mark the character's joints, drawn over the model, and the move, rotate and scale handles are hidden; ` +
      "click a dot, or a part of the body, to pick its joint, then drag the rotation rings that appear on it. Releasing saves only that joint; " +
      `each preset, reset or joint drag is one undo step. Choosing ${quoted(t("spaces.threeD.move"))}, ${quoted(t("spaces.threeD.rotate"))} or ${quoted(t("spaces.threeD.scale"))}, ` +
      "changing the selection, a lock, losing editing access or switching or closing the panel turns joint adjustment off; while it is on, none of those three shows as the current tool. " +
      "These controls are greyed for a Commenter or Viewer and on a locked object, like the position boxes.",
    `The padlock button in the properties header, just ${start} of its X, shows an open or closed lock using the ordinary button colours. ` +
      `Its tooltip is ${quoted(t("spaces.threeD.lock"))} or ${quoted(t("spaces.threeD.unlock"))}. ` +
      `${quoted(t("spaces.threeD.lock"))} protects selected objects from movement, renaming and deletion; ` +
      `${quoted(t("spaces.threeD.unlock"))} is available to a user with editing access, even if another user set the lock and left. ` +
      "For a multi-selection, it unlocks all selected objects if all are locked, and otherwise locks the selection. " +
      "If any selected object is locked, changes to the whole selection are disabled. Copies start unlocked. " +
      "Users can edit the same unlocked object concurrently; selecting or dragging it does not reserve it. " +
      `The toolbar's ${quoted(t("spaces.threeD.undo"))} and ${quoted(t("spaces.threeD.redo"))} act on your own editing history, including through a lock. ` +
      "Other users' selected objects have coloured outlines, with each user's name and selected-object count in the properties panel. " +
      "While another user moves, rotates, scales or poses an object, you see the model itself change as they drag; it is saved when they release. " +
      `If an action cannot apply, an error toast says ${quoted(t("spaces.threeD.commandFailed"))}`,
    "With the Space holding keyboard focus and no text box being edited, Cmd/Ctrl+D duplicates, Delete or Backspace deletes, " +
      "Cmd/Ctrl+Z undoes, Cmd/Ctrl+Shift+Z redoes, and Ctrl+Y also redoes on Windows. F focuses the selection. " +
      "Escape in a property box cancels its draft; outside a box each press does the first of these that applies: cancel an active handle or joint drag, " +
      "turn joint adjustment off, close an open panel, leave the viewfinder (from a still back to framing, from framing closed; an open Canvas list closes first), " +
      "clear the selection. Losing focus, hiding the scene " +
      "or losing editing access cancels an unfinished handle gesture. A Commenter or Viewer can browse and select, but cannot change shared objects.",
    `A refused scene connection says ${quoted(t("spaces.threeD.refused"))} ` +
      "The scene uses the same live collaborative document while its tab stays open, including across Space switches and reconnects. " +
      "Switching away stops its rendering and cancels unfinished gestures; closing its tab discards personal selection and undo history.",
    `During loading the viewport says ${quoted(t("spaces.threeD.loading"))}. A scene load failure says ` +
      `${quoted(t("spaces.threeD.loadFailed"))} and offers ${quoted(t("spaces.threeD.retry"))}; ${quoted(t("spaces.threeD.reload"))} reloads the page when offered. ` +
      `${quoted(t("spaces.threeD.modelFailed"))} has its own retry button for model loading. Unreadable objects appear as rows naming their object id, ` +
      "while valid objects remain usable. A scene saved by a newer version offers a reload button and says " +
      `${quoted(t("spaces.threeD.unsupported"))} A scene saved in an older format stays unopened and unchanged, ` +
      `with no reload button, and says ${quoted(t("spaces.threeD.unsupportedOld"))}`,
    "",
    "## 3D appearance",
    `Selecting an object opens the properties panel on the ${end}, unless the viewfinder or the director console is open; ${quoted(t("spaces.threeD.properties"))} in the bar at the bottom ${end} opens it too. ` +
      `For one ${quoted(t("spaces.threeD.figure"))}, ${quoted(t("spaces.threeD.box"))}, imported model or generated model, it has a ${quoted(t("spaces.threeD.look.title"))} section below the position, rotation and scale boxes and above ${quoted(t("spaces.threeD.pose.title"))}; cameras, lights and several selected objects have none. ` +
      `Its title row has ${quoted(t("spaces.threeD.look.resetAll"))} at the ${end}, greyed while the object has no changes. Below it is one row per part of the model: a small swatch of the part's colour, or of its image, ` +
      `the part's name from the model (a part without a name, or with the name of an earlier part, is called ${quoted(t("spaces.threeD.look.part", { index: 1 }))} and so on by its place in the list), and a dot on parts that were changed. ` +
      `Parts are listed in the model's order; ${quoted(t("spaces.threeD.look.defaultPart"))} holds whatever has no material of its own and comes last. Built-in models name every part by number. ` +
      `While the model loads the section says it is reading the parts; when the model did not load it says ${quoted(t("spaces.threeD.look.partsUnavailable"))}. ` +
      `Changes can sit on up to ${String(SCENE_LOOK_MAX_PARTS)} parts of one object; changing one more part is refused with a notice naming that limit. ` +
      `A part whose material number is above 9999 cannot be changed: its settings are unavailable and a line above them says it cannot be changed. ` +
      `Clicking a row selects that part and opens its settings below the list; clicking it again closes them. ` +
      `When only one object is selected, clicking it again in the scene, without Shift, selects the part under the pointer the same way and opens the properties panel unless the viewfinder or the director console is open. ` +
      `The selected part is tinted in the scene for you alone; Shift-click, a click on another object or on empty space, joint adjustment and the viewfinder's still keep working as before, and the tint never shows in a still or a camera's picture.`,
    `A part's settings start with six buttons that set its finish at once: ${quoted(t("spaces.threeD.look.presets.matte"))}, ${quoted(t("spaces.threeD.look.presets.glossy"))}, ${quoted(t("spaces.threeD.look.presets.metal"))}, ${quoted(t("spaces.threeD.look.presets.brushedMetal"))}, ${quoted(t("spaces.threeD.look.presets.glass"))} and ${quoted(t("spaces.threeD.look.presets.rubber"))}; ` +
      `each writes its values in one step and leaves the colour and image as they are. Then come ${quoted(t("spaces.threeD.look.color"))} (its value and a swatch that opens a colour picker), ${quoted(t("spaces.threeD.look.image"))}, ` +
      `${quoted(t("spaces.threeD.look.gloss"))}, ${quoted(t("spaces.threeD.look.metalness"))}, ${quoted(t("spaces.threeD.look.opacity"))} and ${quoted(t("spaces.threeD.look.transmission"))} sliders (transmission lets light through, for glass or water), ${quoted(t("spaces.threeD.look.emission"))} (its value and a swatch) and a ${quoted(t("spaces.threeD.look.emissionIntensity"))} slider. ` +
      `A slider or the colour picker shows the change while you drag and saves it once when you let go. ` +
      `With no image the image row has ${quoted(t("spaces.threeD.look.chooseImage"))}; with one it shows ${quoted(t("spaces.threeD.look.replaceImage"))} and ${quoted(t("spaces.threeD.look.removeImage"))}, followed by ${quoted(t("spaces.threeD.look.repeat"))} and ${quoted(t("spaces.threeD.look.offset"))} (two boxes each, X across and Y down, saved with Enter or on leaving the box; a value outside the range stays in its box, which shows ${quoted(t("spaces.threeD.valueFailed"))}) and a ${quoted(t("spaces.threeD.look.rotation"))} slider. ` +
      `Choosing an image opens the same picker as ${modeName("i23d")}: a picture of this Project, or a PNG, JPEG or WebP file from the computer, which uploads while you go on working; the Space cannot be closed while the file is still being sent, and once it is sent the image lands on the part it was chosen for even if the Space is closed; its row in the part list shows the percentage, and the image row shows it in place of the picture with ${quoted(t("spaces.threeD.taskList.running"))}, until the image is on the part. An uploaded image is put on by the server, so undo does not take it off; ${quoted(t("spaces.threeD.look.removeImage"))} does. ` +
      `${quoted(t("spaces.threeD.look.removeImage"))} takes off an image you put on, with its tiling, and brings back the model's own; on the model's own image it turns the image off, leaving the colour. ` +
      `${quoted(t("spaces.threeD.look.resetPart"))} puts the part back as the model made it, and ${quoted(t("spaces.threeD.look.resetAll"))} does that for every part; each is one undo step. ` +
      `A part that is not lit says ${quoted(t("spaces.threeD.look.unlitNote"))} and a line or point part says ${quoted(t("spaces.threeD.look.lineNote"))} with the other settings greyed. ` +
      `On a locked object, and for a Commenter or Viewer, the parts can be selected and read but every setting is greyed.`,
    `An image larger than the largest size a part shows is scaled down to it. Images have a size limit per object, counting the model's own textures and every image put on its parts; an image over it is not used and a message says how large the images would be and what the limit is. ` +
      `When an image cannot be read, because the file changed or the connection failed, nothing is put on and a message names the image and asks to try again. ` +
      `When an image is uploaded but cannot be put on the part, because the object was deleted or locked, another image was put on that part or the model's own image on it was turned off meanwhile, or the object already has changes on its ${String(SCENE_LOOK_MAX_PARTS)} parts, a message says so and the image stays in the Project's pictures. ` +
      `When some part images do not load, the notice at the top ${start} says ${quoted(t("spaces.threeD.look.imageFailed"))} with ${quoted(t("spaces.threeD.retry"))}; ` +
      `when some are over the object's limit it says ${quoted(t("spaces.threeD.look.imageOverLimit"))} Those parts show the model's own image meanwhile, with their other changes. ` +
      `Copies keep the look and are changed on their own afterwards. Everyone in the Space sees the same look, two people can change different settings of one part at once, and undo only takes back your own changes.`,
    "",
    "## Document spaces",
    "- Markdown at the start of a line: `# `, `## `, `### ` for headings; a number, a full stop and a space " +
      "(`1. `) for an ordered list (on a heading it numbers the heading instead); `- `, `* ` or `+ ` for a bullet " +
      "list; `[ ] ` for a to-do (`[x] ` ticked); three backticks then a space for a code block (a language name " +
      "may go between them); `> ` for a quote, which keeps the block's type. Inside a line, `**bold**` or " +
      "`__bold__`, `*italic*` or `_italic_`, `~~struck~~` and `` `code` `` turn into that formatting, and a web " +
      "address followed by a space becomes a link. Backspace right after a Markdown change undoes it.",
    "- Shortcuts, Cmd and Option on a Mac, Ctrl and Alt elsewhere: Cmd+Alt+0 plain text, Cmd+Alt+1/2/3 headings, " +
      "Cmd+Shift+8 bullet list, Cmd+Shift+7 ordered list, Cmd+Shift+9 to-do, Cmd+Alt+C code block, Cmd+Shift+B " +
      "quote. Pressing a list's shortcut again on an item of that list turns it back to plain text; Cmd+Shift+7 " +
      "on a numbered heading takes the number off; Cmd+Shift+B again removes the quote; a heading's or code " +
      "block's own shortcut pressed again changes nothing (use Cmd+Alt+0). Cmd+B bold, Cmd+I italic, Cmd+U " +
      "underline, Cmd+Shift+S strikethrough, Cmd+E inline code. There is no shortcut for a link: select text and " +
      "paste an address over it, or use the link icon.",
    "- Keys: Enter starts a new block; in a list it starts a new item of the same kind, and on an empty item it " +
      "ends the list; in a quote the new block is quoted too; on an empty indented block it moves the block out " +
      "a level. In a code block Enter adds a line inside it, and at the end after two empty lines it leaves the " +
      "block; Shift+Enter there starts a new block below. Elsewhere Shift+Enter breaks the line inside the block. " +
      "Backspace at the start of a heading, list item, to-do or code block turns it back into plain text. Tab " +
      "indents the block under the one above (a list item becomes a nested item); a block with nothing above it " +
      "to go under just shakes. Shift+Tab moves it back out. Cmd+Shift+Up and Cmd+Shift+Down move the block up or " +
      "down. Cmd+Z undoes your own edits only; Cmd+Shift+Z or Cmd+Y redoes. Cmd+A selects the text of the block " +
      "the caret is in, and a second Cmd+A the whole document (in an empty block the first press already does). " +
      "With the whole document selected, Backspace or Delete asks " +
      `${quoted(t("spaces.document.clearConfirm.title"))} with ${quoted(t("spaces.document.clearConfirm.cancel"))} ` +
      `and ${quoted(t("spaces.document.clearConfirm.confirm"))}; typing over it or cutting it does not ask.`,
    "- Clicking the empty space below the last block starts a new block there, unless the last block is already " +
      "empty. Clicking a to-do's box ticks or unticks it. Clicking a link opens it in a new tab. Selected words " +
      "can be dragged elsewhere. Pasting Markdown turns it into headings, lists and so on (inside a code block it " +
      "stays plain text); a table copied from a spreadsheet, a web page or Markdown arrives as a table, its cells " +
      "keeping their headings, lists and other blocks; pasted with the " +
      "caret in a cell, it fills the cells from that one instead. Pasting an image, video or audio file uploads it (as this section says of media); any other " +
      "file is refused with a message.",
    `- Selecting text shows a bar, ${start} to ${end}: an icon of the current block type with a small arrow, an ` +
      "alignment icon with an arrow, bold B, italic I, strikethrough S and underline U icons, a link icon, a code " +
      "icon, the letter A with an arrow (colour), a speech bubble with a plus (add to Agent), a sparkle with the word " +
      `${quoted(t("spaces.document.commands.ai"))} and an arrow, and alone at the far ${end} a speech-bubble icon ` +
      "(comment). Hovering a button with no arrow shows its name, greyed or not: " +
      `${quoted(t("spaces.document.commands.bold"))}, ${quoted(t("spaces.document.commands.italic"))}, ` +
      `${quoted(t("spaces.document.commands.strike"))}, ${quoted(t("spaces.document.commands.underline"))}, ` +
      `${quoted(t("spaces.document.commands.link"))}, ${quoted(t("spaces.document.commands.code"))}, ` +
      `${quoted(t("canvas.contextMenu.addToAgent"))} and ${quoted(t("spaces.document.commands.comment"))}. Hovering ` +
      "the block type, alignment, colour or AI button opens its menu. The block type menu lists " +
      `${quoted(t("spaces.document.commands.paragraph"))}, ${quoted(t("spaces.document.commands.heading1"))}, ` +
      `${quoted(t("spaces.document.commands.heading2"))}, ${quoted(t("spaces.document.commands.heading3"))}, ` +
      `${quoted(t("spaces.document.commands.codeBlock"))}, ${quoted(t("spaces.document.commands.bulletList"))}, ` +
      `${quoted(t("spaces.document.commands.taskList"))}, ${quoted(t("spaces.document.commands.orderedList"))} ` +
      `and ${quoted(t("spaces.document.commands.quote"))}; the alignment menu lists ` +
      `${quoted(t("spaces.document.commands.alignLeft"))}, ${quoted(t("spaces.document.commands.alignCenter"))} ` +
      `and ${quoted(t("spaces.document.commands.alignRight"))}. The speech bubble starts a comment (see ` +
      "Comments in this section). The speech bubble with a plus puts the selected text into the Agent's box as an " +
      "attachment written as Markdown (bold, italic, strikethrough, code and links are kept; underline, colour " +
      "and alignment are not), opening the Agent panel if it is hidden. With the whole document selected there is no link icon. Inside a code " +
      "block the bold, italic, strikethrough, underline, code, link and colour buttons are greyed, and a code " +
      "block cannot be aligned. On inline code the same buttons are greyed except code, which shows as on; " +
      "pressing it turns the inline code back into plain text. On an empty line the colour menu is greyed.",
    `- The AI menu has two groups divided by a line: ` +
      `${quoted(t("spaces.document.commands.ai_refine"))}, ${quoted(t("spaces.document.commands.ai_expand"))}, ` +
      `${quoted(t("spaces.document.commands.ai_shorten"))}, ${quoted(t("spaces.document.commands.ai_translate"))} ` +
      `and ${quoted(t("spaces.document.commands.ai_tone"))}; then ` +
      `${quoted(t("spaces.document.commands.ai_custom"))}. Shots come from shot extraction (see Document setting cards). Hovering ` +
      `${quoted(t("spaces.document.commands.ai_translate"))} opens a list on its ${end} of the ${INTERFACE_LOCALES.length} interface ` +
      "languages, each written in its own language; hovering " +
      `${quoted(t("spaces.document.commands.ai_tone"))} opens ${quoted(t("spaces.document.ai.tone.professional"))}, ` +
      `${quoted(t("spaces.document.ai.tone.casual"))}, ${quoted(t("spaces.document.ai.tone.straightforward"))}, ` +
      `${quoted(t("spaces.document.ai.tone.confident"))} and ${quoted(t("spaces.document.ai.tone.friendly"))}. ` +
      "Picking a command opens a panel under the selection, titled with the command, where the result appears as " +
      "it is written; the document itself does not change. A selection running across several blocks is widened " +
      "to those whole blocks as the panel opens, and the document shows the widened selection; a selection inside " +
      "one block stays the selected words. While it is written the panel shows " +
      `${quoted(t("spaces.document.ai.stop"))}; once it is done or stopped it shows ` +
      `${quoted(t("spaces.document.ai.retry"))}, ${quoted(t("spaces.document.ai.insert"))} and ` +
      `${quoted(t("spaces.document.ai.replace"))}. ${quoted(t("spaces.document.ai.insert"))} adds the result as ` +
      "new blocks under the block the selection ends in (under the whole table when the selection runs into a " +
      "table from outside or across cells) and keeps the selection as it was; " +
      `${quoted(t("spaces.document.ai.replace"))} puts the result in place of the selection, the way pasting does: ` +
      "images and empty lines in it are replaced too, and words of a block left out of a selection inside that " +
      `block stay. ${quoted(t("spaces.document.commands.ai_refine"))}, ${quoted(t("spaces.document.commands.ai_expand"))}, ` +
      `${quoted(t("spaces.document.commands.ai_shorten"))}, ${quoted(t("spaces.document.commands.ai_translate"))} and ` +
      `${quoted(t("spaces.document.commands.ai_tone"))} keep the structure (headings, lists, code blocks); expand may turn a ` +
      "paragraph into several. A custom instruction can change the structure, such as turning the words into a " +
      "list or merging paragraphs into one. Either is one step Cmd+Z takes " +
      "back. If the selected words are deleted while the panel is open, " +
      `${quoted(t("spaces.document.ai.replace"))} is greyed and hovering it shows ` +
      `${quoted(t("spaces.document.ai.rangeGone"))}; if their block is deleted too, both are greyed with ` +
      `${quoted(t("spaces.document.ai.blockGone"))}. ${quoted(t("spaces.document.commands.ai_custom"))} first ` +
      "shows a box to write the instruction in: Enter or the " +
      `${quoted(t("spaces.document.ai.start"))} button under it starts (it is greyed until something is written), ` +
      "Shift+Enter starts a new line, and the instruction " +
      `then stays as a line above the result. An X at the top ${end} of the panel, or Escape, closes it and stops ` +
      "the run; clicking elsewhere does not. A run that fails shows a message and leaves only the X and " +
      `${quoted(t("spaces.document.ai.retry"))}. Picking another AI command while the panel is open closes it and ` +
      "opens a new one. With several table cells selected the bar has no AI button. Each run uses the Studio's " +
      "credits.",
    `- The link icon opens a box, ${quoted(t("spaces.document.link.placeholder"))}, with ` +
      `${quoted(t("spaces.document.link.confirm"))}; for an address that is not one, ` +
      `${quoted(t("spaces.document.link.confirm"))} looks greyed, and pressing it or Enter shows ` +
      `${quoted(t("spaces.document.link.invalid"))} under the box. On text that is already a link, and when ` +
      "hovering a link or putting the caret in one, it shows the address, " +
      `${quoted(t("spaces.document.link.edit"))} and ${quoted(t("spaces.document.link.remove"))}. The colour ` +
      `menu has a ${quoted(t("spaces.document.commands.textColor"))} row, a ` +
      `${quoted(t("spaces.document.commands.fillColor"))} row and ` +
      `${quoted(t("spaces.document.commands.colorReset"))}.`,
    `- The insert menus (the plus menu, the slash menu and ${quoted(t("spaces.document.blockHandle.insertBelow"))}) ` +
      `grey out: on a line in a table cell, ${quoted(t("spaces.document.commands.table"))}, since a table does not go inside a ` +
      "cell; when the pick turns the line itself into it (the plus, or the slash menu on a block holding nothing but " +
      `the slash and the letters after it), also ${quoted(t("spaces.document.commands.quote"))} on a line already ` +
      `in a quote and ${quoted(t("spaces.document.commands.table"))} on a line with lines nested under it; ` +
      `${quoted(t("spaces.document.commands.columns"))} is greyed where the Document columns section says.`,
    `- Hovering an empty paragraph, with no text selected, shows a plus at its ${start}; clicking it lists the ` +
      `same entries as ${quoted(t("spaces.document.blockHandle.insertBelow"))}, and the one picked turns that ` +
      "line itself into it (a divider, or the files picked for an image, audio or video entry, go above the line, " +
      "which stays empty). " +
      "Its greyed entries are as the insert menus' line says. " +
      `The menu ends with ${quoted(t("spaces.document.blockHandle.delete"))}, which removes that line; it is greyed ` +
      "when that line is the document's only block. Empty " +
      "paragraphs have no six-dot handle, so its menu and dragging are not offered on them; a selection that takes " +
      "in an empty paragraph acts on it as on any other paragraph.",
    "- Typing a slash (/) with nothing selected at the start of a line or after a space opens, under the slash or, with no room under " +
      `it, over the line, the same entries as ${quoted(t("spaces.document.blockHandle.insertBelow"))}; the ` +
      "full-width slash (\uFF0F) and the ideographic comma (\u3001) do the same. Letters after it filter " +
      "the list by an entry's name in the interface language or in English; when nothing matches it says " +
      `${quoted(t("spaces.document.slashMenu.empty"))}, and it closes once three more characters still match ` +
      "nothing. A space right after the slash closes it and keeps what was typed. The up and down arrows move " +
      "through it; Enter or a click picks. On a block holding nothing but the slash and the letters after it the " +
      "pick turns that block itself into it, as the plus does; on any other block it goes where " +
      `${quoted(t("spaces.document.blockHandle.insertBelow"))} puts it; lines made with Shift+Enter count with the ` +
      "rest of the block. Its greyed entries are as the insert menus' line says. " +
      "Picking a block type, the divider, the table, columns or the formula removes the slash and its letters at " +
      "once; picking an image, audio or video opens the file picker and removes them when the files land, and " +
      "closing the picker keeps them. The file picker and formula box after a pick work as in those " +
      `menus. ${quoted(t("spaces.document.commands.table"))} puts in an empty table of three rows and three ` +
      "columns at once; picking a size first is done from the plus on an empty paragraph or from " +
      `${quoted(t("spaces.document.blockHandle.insertBelow"))} elsewhere, and rows and columns are added ` +
      "from the table's handles. Esc, clicking elsewhere, moving the caret off the line or crossing a " +
      "Shift+Enter line break closes it and " +
      "keeps what was typed; one undo after a pick brings the slash and its letters back. It does not open in a " +
      "code block.",
    `- Hovering any other line, with no text selected, shows a handle of six dots at its ${start}. Drag it to move the ` +
      `block; click it for a menu with ${quoted(t("spaces.document.commands.blockType"))}, ` +
      `${quoted(t("spaces.document.blockHandle.duplicate"))}, ` +
      `${quoted(t("spaces.document.blockHandle.insertBelow"))}, ${quoted(t("spaces.document.commands.align"))}, ` +
      `${quoted(t("spaces.document.commands.color"))}, ${quoted(t("spaces.document.commands.comment"))}, ` +
      `${quoted(t("canvas.contextMenu.addToAgent"))} and ` +
      `${quoted(t("spaces.document.blockHandle.delete"))}; it acts on that line. ` +
      `${quoted(t("canvas.contextMenu.addToAgent"))} puts that line, with the lines nested under it, into the ` +
      "Agent's box as an attachment, opening the Agent panel if hidden; greyed when they hold " +
      "no words (spaces don't count), no uploaded media and no formula with LaTeX in it. On media it hands " +
      `over the file plus nested lines as text; ${quoted(t("spaces.document.commands.comment"))} covers ` +
      `the whole item; both stay greyed mid-upload; pressing either says ` +
      `${quoted(t("spaces.document.media.notUploaded"))} ` +
      `${quoted(t("spaces.document.commands.blockType"))}, ` +
      `${quoted(t("spaces.document.blockHandle.insertBelow"))}, ${quoted(t("spaces.document.commands.align"))} ` +
      `and ${quoted(t("spaces.document.commands.color"))} open a submenu when hovered; ` +
      `${quoted(t("spaces.document.blockHandle.insertBelow"))} lists the block types other than ` +
      `${quoted(t("spaces.document.commands.paragraph"))}, then ${quoted(t("spaces.document.commands.divider"))}, ` +
      `${quoted(t("spaces.document.commands.table"))} and ${quoted(t("spaces.document.commands.columns"))} on their own, then ` +
      `${quoted(t("spaces.document.commands.formula"))}, then ` +
      `${quoted(t("spaces.document.media.image"))}, ${quoted(t("spaces.document.media.audio"))} and ` +
      `${quoted(t("spaces.document.media.video"))}, and puts a new line of the one picked ` +
      "below; the divider, the table, columns and the formula each come with an empty line under them, a new table puts " +
      "the caret in its first cell, and a new formula opens its box. Its greyed entries are as the insert menus' line says. " +
      "The last three open the computer's file picker for that kind; the files chosen go " +
      "under the line, above an empty line made for the caret. " +
      `${quoted(t("spaces.document.commands.table"))} opens a grid of squares, nine across and nine down, with ` +
      `${quoted(t("spaces.document.table.pickSize"))} under it; moving over it lights the squares up to the ` +
      `pointer and the words under it change to the size, such as ${quoted(t("spaces.document.table.size", { rows: 3, cols: 4 }))}, and clicking ` +
      "puts a table of that size there; the arrow keys and Enter do the same. " +
      "Typing --- at the start of a line puts a divider above that line. Clicking a divider selects it, and " +
      "Backspace or Delete removes it. On a divider's handle menu, " +
      `${quoted(t("spaces.document.commands.align"))}, ${quoted(t("spaces.document.commands.color"))} ` +
      `and ${quoted(t("spaces.document.commands.comment"))} are greyed, and in ` +
      `${quoted(t("spaces.document.commands.blockType"))} only ` +
      `${quoted(t("spaces.document.commands.quote"))} can be picked. For a ` +
      "plain line below, press Enter at the end of the line (Shift+Enter in a code block); if the new line kept " +
      "the list or to-do of the one above, Cmd+Alt+0 makes it plain text, and if it kept the quote, Cmd+Shift+B " +
      "takes the quote off.",
    "- Images, videos and audio can also be dragged into the document from the computer, landing where the " +
      "drop marker shows (a line between blocks, or a caret in the words of a table cell outside a code " +
      `block), or pasted at the caret, replacing the selection. ${documentPasteRules().map((rule) => rule.sentence).join(" ")} ` +
      "Media inside copied web pages or Markdown comes in with the text, and dragging " +
      "a web page's content in does the same. Each one that still has to be fetched " +
      "or uploaded shows as a dashed box with a spinner and, for a file, its name and upload progress; " +
      "everyone working on the document sees the box, and it becomes the media for everyone " +
      "when done. One Cmd+Z takes the whole paste or drop away, boxes included; redo brings " +
      "it back without uploading again. An upload that fails turns the box red with the reason, with " +
      `${quoted(t("spaces.document.media.retry"))} for the uploader when it can help, and ` +
      `${quoted(t("spaces.document.media.remove"))}. If the uploader leaves before it is ` +
      `sent, the box says ${quoted(t("spaces.document.media.notFinished"))} and anyone who can edit can ` +
      `${quoted(t("spaces.document.media.remove"))} it. What cannot be pasted (a canvas node with nothing in ` +
      "it yet, an address the page cannot fetch) is left out, and a message says how many. Media copied from another " +
      "document mid-upload is left out too, with a message to copy it again later. Hovering a picture, video or " +
      "audio, or clicking it, shows a row of icons above it (under it in a table cell at the view's top): " +
      "left, centre and right alignment (only when the " +
      "picture or video is narrower than the page; audio is always as wide as the page), " +
      `${quoted(t("spaces.document.media.caption"))} (a T), which opens a line under it for a caption, ` +
      `${quoted(t("common.mediaViewer.fullscreen"))} (two arrows pointing out to opposite corners, pictures and videos; ` +
      `double-clicking a picture does the same; a video goes on from where it was, and an X at the top ${end} of the ` +
      "screen closes it), " +
      `${quoted(t("spaces.document.media.download"))} (an arrow into a tray), which downloads the file, ` +
      `${quoted(t("canvas.contextMenu.addToAgent"))} (a bubble with a plus), ` +
      `${quoted(t("spaces.document.commands.comment"))} (a bubble with lines; neither in a ` +
      "full-screen table), and " +
      `${quoted(t("spaces.document.media.delete"))} (a bin); hovering an icon shows its name. Clicking a picture or video ` +
      "also shows a small square at each " +
      "corner; dragging one changes its width. Dragging the picture, video or audio itself moves it, like its six " +
      "dots. Videos and audio play in place. When a video is too narrow for its playback controls, " +
      "hover it to open a floating panel, or Tab to the video and press Enter. The icons, full " +
      "screen among them, occupy the first row and play and seek the second; Escape returns to the video. Someone " +
      "who can only view the document still has playback controls, and the row of icons over a picture or video " +
      "holds only full screen. A caption " +
      "draft stays copyable if permission becomes read-only or the media is removed; undoing the " +
      "removal restores its field. Copy a retained draft before closing the Space. Enter or blur saves " +
      "an editable changed caption; Escape cancels it to the latest shared caption.",
    `- A table shows a table icon ${start} of its first row instead of the six dots, whenever the pointer is ` +
      `over the table or beside it at its height. Over a cell, or just ${start} of the first column, the dots ` +
      `of the block under the pointer show as well, just outside that cell's ${start} edge, and the table icon ` +
      "stands further out than those dots. Drag the table icon to move the " +
      `whole table; click it for a menu with ${quoted(t("spaces.document.table.fullscreen"))}, ` +
      `${quoted(t("spaces.document.blockHandle.insertBelow"))}, ` +
      `${quoted(t("spaces.document.blockHandle.duplicate"))}, ${quoted(t("canvas.contextMenu.copy"))}, ` +
      `${quoted(t("spaces.document.table.cut"))}, ${quoted(t("spaces.document.blockHandle.indent"))}, ` +
      `${quoted(t("spaces.document.blockHandle.unindent"))}, ${quoted(t("spaces.document.commands.comment"))}, ` +
      `${quoted(t("canvas.contextMenu.addToAgent"))} and ` +
      `${quoted(t("spaces.document.blockHandle.deleteTable"))}. ${quoted(t("canvas.contextMenu.copy"))} puts the ` +
      `whole table on the clipboard and ${quoted(t("spaces.document.table.cut"))} does the same, then deletes the ` +
      "table; pasted with Cmd/Ctrl+V outside a table it makes a new table, and pasted in a table's cell it fills " +
      `the cells from that one. ${quoted(t("spaces.document.blockHandle.indent"))} ` +
      `and ${quoted(t("spaces.document.blockHandle.unindent"))} are greyed when the table cannot move that way, ` +
      `and ${quoted(t("spaces.document.commands.comment"))} and ${quoted(t("canvas.contextMenu.addToAgent"))} ` +
      "as on a line. " +
      `${quoted(t("spaces.document.table.fullscreen"))} lays that table alone over the whole window, for editing ` +
      "it with room to see every column: type in its cells and format the words, use the AI menu on selected " +
      "words, add, delete and move rows and columns, drag column widths, and merge or split cells. Escape, or " +
      `the button at the top ${end} named ${quoted(t("spaces.document.table.exitFullscreen"))}, goes back to the ` +
      "document where the table stands.",
    `- Hovering a cell, with no text selected, shows a small handle of dots at the ${start} of its row and one above ` +
      "its column; dragging either moves the row or column, with a line showing where it will land. Clicking the " +
      `row's handle opens ${quoted(t("spaces.document.table.insertRowAbove"))}, ` +
      `${quoted(t("spaces.document.table.insertRowBelow"))}, ${quoted(t("canvas.contextMenu.copy"))}, ` +
      `${quoted(t("spaces.document.table.cut"))}, ${quoted(t("spaces.document.table.pasteAbove"))}, ` +
      `${quoted(t("spaces.document.table.pasteBelow"))}, ${quoted(t("spaces.document.table.headerRow"))}, ` +
      `${quoted(t("spaces.document.commands.align"))}, ${quoted(t("spaces.document.table.cellFill"))}, ` +
      `${quoted(t("canvas.contextMenu.addToAgent"))} and ` +
      `${quoted(t("spaces.document.table.deleteRow"))}; the column's has ` +
      `${quoted(t("spaces.document.table.insertColumnLeft"))}, ${quoted(t("spaces.document.table.insertColumnRight"))}, ` +
      `${quoted(t("canvas.contextMenu.copy"))}, ${quoted(t("spaces.document.table.cut"))}, ` +
      `${quoted(t("spaces.document.table.pasteLeft"))}, ${quoted(t("spaces.document.table.pasteRight"))}, ` +
      `${quoted(t("spaces.document.table.headerColumn"))}, ${quoted(t("spaces.document.commands.align"))}, ` +
      `${quoted(t("spaces.document.table.cellFill"))}, ${quoted(t("canvas.contextMenu.addToAgent"))} and ` +
      `${quoted(t("spaces.document.table.deleteColumn"))}. ` +
      `${quoted(t("canvas.contextMenu.copy"))} puts the row or column on the clipboard, as selecting its cells and ` +
      `pressing Cmd/Ctrl+C does, and ${quoted(t("spaces.document.table.cut"))} copies it, then deletes it. ` +
      `${quoted(t("spaces.document.table.pasteAbove"))} and the other paste items insert the table on the ` +
      "clipboard as new rows (or columns) beside this one and change no cell already there: rows copied from " +
      "this or another table, a spreadsheet or a web page all work; a narrower copy leaves the remaining new cells " +
      "empty and a wider one adds columns (or rows) to the table. The browser may ask to allow reading the " +
      `clipboard first; refused, a notice says ${quoted(t("spaces.document.table.clipboardNotAllowed"))}, and ` +
      `with no table on it a notice says ${quoted(t("spaces.document.table.noTableToPaste"))}. When the browser takes nothing ` +
      `onto the clipboard, a notice says ${quoted(t("spaces.document.table.copyFailed"))} and a cut deletes nothing. ` +
      `${quoted(t("canvas.contextMenu.addToAgent"))} hands the row or column to the Agent, shows only in a ` +
      "Project and is greyed when its cells hold no words or uploaded media. Where a merged cell reaches out of the " +
      "row or column, the copy, cut, paste and " +
      `${quoted(t("canvas.contextMenu.addToAgent"))} items are greyed, and choosing one says ` +
      `${quoted(t("spaces.document.table.splitMergedFirst"))}. ` +
      `${quoted(t("spaces.document.table.headerRow"))} can be picked only on the first row and ` +
      `${quoted(t("spaces.document.table.headerColumn"))} only on the first column, and shows a tick when on. ` +
      `${quoted(t("spaces.document.commands.align"))} and ${quoted(t("spaces.document.table.cellFill"))} open a ` +
      "submenu when hovered and act on the whole row or column; the fill submenu is a row of colours, the first " +
      `square taking the fill off, then ${quoted(t("spaces.document.commands.colorReset"))}. Deleting the last row or ` +
      "column deletes the table. Rows and columns are added from these two menus, and Tab in the last cell adds " +
      "a row. While one of these " +
      "menus is open, the cells it acts on are tinted the way selected cells are. Dragging the line on a " +
      `column's ${end} side changes that column's width only; the other columns keep theirs and the table ` +
      "grows. A table wider than the page scrolls sideways inside its own frame. When two people add a row and a " +
      "column to the same table at the same moment, a row can come out a cell short: the gap shows as an empty " +
      "cell that takes no typing, and Tab or any command from the table's menus fills it in first. A selection " +
      "that runs from a " +
      "cell out of the table, by Shift and an arrow or by dragging past the table's edge, takes the whole " +
      "table: every cell shows as selected, and typing or deleting takes the table away with the rest of the " +
      "selection.",
    "- Hovering a cell also shows a small box with a down arrow at that cell's top corner on the side its words end " +
      `at (the right for English, the left for Arabic; an empty cell goes with the page: the ${end}); the handles ` +
      "and this box go when the pointer leaves the table. The box opens " +
      `${quoted(t("spaces.document.commands.align"))}, ${quoted(t("spaces.document.table.cellFill"))} and ` +
      `${quoted(t("spaces.document.table.splitCell"))} for that cell, and ` +
      `${quoted(t("spaces.document.table.splitCell"))} is greyed unless the cell was merged; while it is open ` +
      "that cell is tinted the way selected cells are. A cell holds blocks " +
      "the way the rest of the document does: paragraphs, headings, lists, to-dos, quotes, code, dividers, " +
      "formulas, pictures, videos and audio, each with its own handle of six dots, and an empty paragraph with the plus; a table " +
      "does not go inside a cell. Enter and Shift+Enter work as anywhere else, and Enter on the last empty line " +
      "of a cell stays in the cell. Tab in a list item indents it when it can be indented and Shift+Tab takes an " +
      "indented one back out; otherwise Tab moves to the next cell, and in the last cell it adds a row first, and " +
      "Shift+Tab moves back. Backspace at the start of a cell and Delete at its end stay in the cell. Dragging " +
      "across cells selects them. With words selected inside a cell, or with cells selected, the text bar's block " +
      "type button changes the blocks in that cell or in every selected cell, and its colour menu has the rows " +
      `${quoted(t("spaces.document.commands.textColor"))}, ${quoted(t("spaces.document.table.textHighlight"))} and ` +
      `${quoted(t("spaces.document.table.cellFill"))}; with cells selected it also shows a merge icon ` +
      `after the colour menu, named ${quoted(t("spaces.document.table.mergeCells"))} on hover, that merges them ` +
      "into one, the blocks of every cell that held something one after another and the empty cells adding nothing. With every cell of an empty table selected, Backspace or Delete " +
      "removes the table.",
    `- An empty document shows ${quoted(t("spaces.document.placeholder"))}. At the body's top ${end} ` +
      "stands a column of buttons, each showing only its name on hover. First, for those who can edit, is an open-folder " +
      "button (see the Document opening files section), then a line, then a speech bubble, " +
      `${quoted(t("spaces.document.rail.comments"))}, with a blue dot while some comments are unresolved; one press ` +
      "opens the comments panel. Then come a clock button (see Document snapshots), " +
      "four extract buttons and a palette button (see Document setting cards). " +
      "The column is hidden while the comments panel or the " +
      "snapshots panel is open; that panel's X brings it back. Other people in the document show as coloured carets " +
      "with their names. Content written by a newer version of the editor shows as a box marked " +
      `${quoted(t("spaces.document.unsupported.label"))} and is kept as it is.`,
    "- Opening a file: putting a PDF, Word, Markdown, TXT or HTML file at the end of the body or over it is in the Document opening files section.",
    "- Formulas: typing, inserting and editing LaTeX formulas are in the Document formulas section.",
    "- Comments: leaving, answering, resolving and deleting comments are in the Document comments section.",
    "- Columns: putting lines side by side, resizing and leaving columns are in the Document columns section.",
    `- The heading outline: an icon at the top ${start} of the body, level with the first button of the column at the top ${end}, opens and shuts ` +
      `it; hovering it says ${quoted(t("spaces.document.outline.show"))} or ${quoted(t("spaces.document.outline.hide"))}. ` +
      "The outline lists the body's level 1–3 headings as a tree, with the same numbers the body shows; headings " +
      "inside table cells and empty headings are left out. Clicking a heading scrolls the body to it, and for anyone who " +
      "can edit it the caret lands at the start of that heading. The arrow in front of a heading folds the headings " +
      "under it. The heading being read is highlighted. When the document area is too narrow, the outline floats " +
      `over the ${start} of the body instead of taking its own column, and after a click on a heading it tucks away ` +
      "until the outline icon is clicked again. Whether the outline is shown is remembered for each account in " +
      "this browser and applies to every document. With no headings yet the column says " +
      `${quoted(t("spaces.document.outline.empty"))}.`,
    "",
    "## Document formulas",
    "A formula is LaTeX: $$x$$ typed in a line becomes a formula of x as the closing $$ is typed (a single $ stays " +
      `text, and Cmd+Z takes it back), and ${quoted(t("spaces.document.commands.formula"))} in the insert menu puts ` +
      "one on its own line. Clicking a formula opens a box under it to edit the LaTeX, the formula redrawing as it " +
      `is typed; Enter, ${quoted(t("spaces.document.math.ok"))}, Esc or a click outside closes the box and keeps the change, and Cmd+Z ` +
      "undoes it like any typing. Backspace right under a formula or Delete right above it selects it; a second press " +
      "deletes it. An empty one shows " +
      `${quoted(t("spaces.document.math.empty"))} (${quoted(t("spaces.document.math.blank"))} in a snapshot or a read-only ` +
      `document), one that does not parse ${quoted(t("spaces.document.math.error"))}. ` +
      "The Agent, copies and Markdown get it as its LaTeX between $$.",
    "",
    "## Document comments",
    `Select text and press the speech bubble, or choose ` +
      `${quoted(t("spaces.document.commands.comment"))} on a line's handle menu (greyed on a line with no words, such as an ` +
      `empty line or one holding only a formula; uploaded media can still be commented). The ${quoted(t("spaces.document.comment.railTitle"))} panel opens beside the text, the words take ` +
      `a highlight, and a box, ${quoted(t("spaces.document.comment.placeholder"))}, waits next to them. Enter ` +
      `or ${quoted(t("spaces.document.comment.save"))} posts it, Shift+Enter starts a new line, and Esc or ` +
      `${quoted(t("spaces.document.comment.cancel"))} drops it; both buttons appear once something is typed. ` +
      "With nothing typed yet, clicking anywhere outside its card also drops it. " +
      mentionsReach("the box that writes a comment or a reply", "comment", false) +
      postedShows("A comment or reply", "in its place in the panel") +
      "A comment holds up to 300 " +
      "characters. If the words are deleted before it is posted, the box turns " +
      `into ${quoted(t("spaces.document.comment.targetGone"))} If the user may no longer comment (a Commenter still may), it turns into ` +
      `${quoted(t("spaces.document.comment.cannotWrite"))} ` +
      `The speech bubble in the column at the body's top ${end}, ${quoted(t("spaces.document.rail.comments"))} on hover, opens the panel ` +
      "without writing a comment. The panel's header has " +
      `${quoted(t("spaces.document.comment.filterOpen"))} (chosen when opening from the document menu), ` +
      `${quoted(t("spaces.document.comment.filterAll"))}, each followed by a small grey count of the cards ` +
      "it holds when it holds any, and an X that closes it; closing it drops anything not " +
      "yet posted. Each card sits level with its words and quotes them, then shows each comment's writer (" +
      `${quoted(t("spaces.document.comment.unknownAuthor"))} when not known, followed by ` +
      `${quoted(t("spaces.document.comment.fromAgent"))} on a comment that came from a document proposal), when, ` +
      "and what they wrote. " +
      "Clicking highlighted words opens the panel at their comment. A comment on media covers " +
      `it whole: a bubble at its top ${end} counts open ones (Viewers too; not in a ` +
      "full-screen table) and opens them; the item read is outlined; its card has a " +
      "thumbnail or the kind's icon and name. Deleted mid-comment, " +
      `the box says ${quoted(t("spaces.document.comment.mediaGone"))} and undo restores both. Copies drop ` +
      "comments; dragging keeps them. Clicking a card opens it; a closed card " +
      "with more than two comments shows the first and the latest, with " +
      `${quoted(t("spaces.document.comment.folded", { count: 2 }))} between them. An open card has ` +
      `${quoted(t("spaces.document.comment.reply"))} for an answer, ` +
      `${quoted(t("spaces.document.comment.resolve"))}, and ` +
      `${quoted(t("spaces.document.comment.deleteThread"))}, which removes the whole thread at once without ` +
      "asking, for whoever wrote the first comment or the project's Owner; each later reply has a small X for its " +
      `writer or the Owner. ${quoted(t("spaces.document.comment.resolve"))} takes the highlight away and moves ` +
      `the card under ${quoted(t("spaces.document.comment.filterAll"))}, where ` +
      `${quoted(t("spaces.document.comment.reopen"))} brings it back; a resolved card takes no replies until it is reopened. ` +
      assignsToAgent(`a button after ${quoted(t("spaces.document.comment.resolve"))} in an open card`, "comment") +
      "Viewers can open the panel and read, but " +
      "not comment, answer, resolve or delete. A card whose words or media block are all deleted leaves the panel " +
      `until undo brings them back. A change that fails shows ${quoted(t("spaces.document.comment.writeFailed"))} What ` +
      `was typed is kept. With no comments the panel shows ${quoted(t("spaces.document.comment.empty"))} ` +
      `With only resolved ones, ${quoted(t("spaces.document.comment.filterOpen"))} shows ` +
      `${quoted(t("spaces.document.comment.nothingUnresolved"))}`,
    "",
    "## Document columns",
    `${quoted(t("spaces.document.commands.columns"))} in a line's ${quoted(t("spaces.document.blockHandle.insertBelow"))} ` +
      "menu, behind the plus on an empty paragraph, or in the slash menu, puts two columns side by side, each holding an empty line, with the " +
      "caret in the first. It is greyed on a line in a column, on a line nested under another line and on a line " +
      `with lines nested under it, and pressing it there says ${quoted(t("spaces.document.columns.unavailable"))}`,
    "Dragging a line by its six dots (or a picture, video or audio by itself) onto the left or right " +
      `edge of another line, or into the empty space beside it, the ${end} page margin included, shows a vertical line ` +
      "on that side; dropping puts the two lines side by side in two columns, or adds a column beside that line " +
      `when it is already in columns, up to four. A line in a column shows its six dots in the gap ${start} of its ` +
      "column; dragging it below a line outside the columns takes it out. Hovering the middle of the gap between " +
      "two columns shows a thin line; dragging it changes the widths of those two columns, and one Cmd+Z puts " +
      "them back. When a column's last line goes the column goes with it, and when one column is left its lines " +
      "become ordinary lines again. On a page too narrow for them, columns stand one under another in reading " +
      "order. Columns made in a table cell widen that column of the table when it is too narrow to hold them side by side. Columns never go inside a column or " +
      `under a nested line: pasting or dropping columns there says ${quoted(t("spaces.document.columns.unavailable"))}. ` +
      "Tab and the six dots' indenting work inside a column. Deleting or typing over a selection that runs across " +
      "columns removes only what is selected in each column, and the AI dialog over such a selection takes the " +
      "whole columns. A rewrite an Agent proposes over columns puts their lines one under another, column after column, " +
      `since Markdown has no columns, and the card of an online Agent's adds ${quoted(t("chat.documentProposal.lossy"))}`,
    "",
    "## Document snapshots",
    `A camera button at the top ${end} of the ${quoted(t("spaces.document.versions.title"))} panel (not shown to a Commenter or Viewer), or ` +
      `${quoted(t("spaces.document.versions.saveSnapshot"))} in the panel while it has no snapshots, asks for an optional name and keeps the body ` +
      "as it is; media not finished uploading is left out and a notice says how many. When snapshots are " +
      "full, a notice says to delete old ones first. " +
      `The clock button in the column at the top ${end} of the body, ${quoted(t("spaces.document.rail.snapshots"))} on hover, opens the ${quoted(t("spaces.document.versions.title"))} ` +
      `panel on the ${end}: ${quoted(t("spaces.document.versions.current"))} on top, then each ` +
      "snapshot, newest first, by its name (or save time) and who saved it, and " +
      `${quoted(t("spaces.document.versions.loadMore"))} at the end if there are more. Clicking one shows it in ` +
      "the body's place, read-only, under a bar with " +
      `${quoted(t("spaces.document.versions.compareWithCurrent"))}, ${quoted(t("spaces.document.versions.restore"))} ` +
      `(not for a Commenter or Viewer) and ${quoted(t("spaces.document.versions.exitPreview"))}. Hovering a row shows three dots ` +
      `with ${quoted(t("spaces.document.versions.compareWithShown"))} (not on the one shown), ` +
      `${quoted(t("spaces.document.versions.rename"))} ` +
      `and ${quoted(t("spaces.document.versions.delete"))} (the last two not for a Commenter or Viewer). A comparison marks added ` +
      "text on a green background, removed text red and struck through, changed formatting on blue, and " +
      "folds long unchanged " +
      `stretches into one row that opens on a click; ${quoted(t("spaces.document.versions.exitCompare"))} leaves it. ` +
      `${quoted(t("spaces.document.versions.restore"))} asks first, then replaces the whole body with the snapshot ` +
      "for everyone at once; Cmd/Ctrl+Z takes it back. Comments are kept: those the snapshot had go back where they " +
      "were; later ones lose their place as if their text were deleted. " +
      "Deleting a snapshot asks first and cannot be undone.",
    "",
    "## Document opening files",
    `The open-folder button at the top of the column at the top ${end} of the body, ${quoted(t("spaces.document.rail.open"))} on hover (not for a Commenter or Viewer), opens the computer's file ` +
      "picker for a PDF, a Word file (.docx), Markdown, TXT or HTML; the button spins while the file is read in the browser. " +
      "Headings, lists, tables, links and a Word file's pictures come in as they are, and a PDF or a TXT as paragraphs; a " +
      "scanned PDF has no words to read, and pictures a Markdown or HTML file points to on the computer are left out with a " +
      "notice saying how many. A dialog named after the file asks where it goes: " +
      `${quoted(t("spaces.document.open.insert"))} puts it after the last block and scrolls to the first new block, marking it; ` +
      `${quoted(t("spaces.document.open.replace"))} replaces the whole body with the file's content for everyone at once and marks its first block the same way. ` +
      "Either is one Cmd/Ctrl+Z. A file of another kind, one with neither words nor a picture that can come in, or one that is damaged or has a password is not " +
      "opened, and a message says which.",
    "",
    "## Document setting cards",
    `The four extract buttons in the column at the top ${end} of the body (a person, a clapperboard, a box and a film ` +
      "strip, not shown to a Commenter or Viewer), named on hover " +
      `${quoted(t("spaces.document.rail.extract.character"))}, ${quoted(t("spaces.document.rail.extract.scene"))}, ` +
      `${quoted(t("spaces.document.rail.extract.prop"))} and ${quoted(t("spaces.document.rail.extract.shot"))}, read the whole ` +
      "document with AI and list in a panel above the text, under the button's name, every character, scene or prop that " +
      `appears in it, however often, or, for shots, the whole document broken into shots in story order. An X at the top ${end} ` +
      "of the extract panel, or Esc, closes it. " +
      "Each item arrives as it is found with a check box, already checked, its scenes and its fields, an empty one marked " +
      `${quoted(t("spaces.document.settings.missing"))}. ${quoted(t("spaces.document.extract.stop"))} ends the reading early and ` +
      `${quoted(t("spaces.document.extract.retry"))} reads the document again. ` +
      `${quoted(t("spaces.document.extract.applyStyle"))} picks one of the Project's styles, or ` +
      `${quoted(t("spaces.document.extract.noStyle"))}, written into every card inserted; ` +
      `${quoted(t("spaces.document.extract.editStyles"))} at the foot of that list opens the style settings. ` +
      `${quoted(t("spaces.document.extract.insert"))} puts the checked items at ${quoted(t("spaces.document.extract.insertHere"))} ` +
      `or at the end of another document listed under ${quoted(t("spaces.document.extract.insertOther"))}: every checked item ` +
      "becomes a new card, and the new cards go at the end under a heading and a line saying where they were extracted from. " +
      "The cards already in the document are left as they are, so extracting again after the script changed adds a fresh " +
      "set at the end and the user edits or deletes whatever does not suit. The whole insert is one Cmd/Ctrl+Z.",
    "- A setting card is a two-column table: the name across the top, then the fields. Its header shows the kind, the " +
      `scenes and ${quoted(t("spaces.document.settings.missingCount", { count: 2 }))} when fields are empty, and ` +
      `${quoted(t("spaces.document.settings.delete"))} on hover, which removes the card. Each field is edited like a table cell; its name is above it, ` +
      `with ${quoted(t("spaces.document.settings.missing"))} while it is empty; an empty field is tinted orange and shows ` +
      `${quoted(t("spaces.document.settings.notFilled"))} where the user types. ` +
      `An empty field shows the AI's suggestion and ${quoted(t("spaces.document.settings.adopt"))}, which writes it in, or a line ` +
      "saying the script does not say. A card's rows and columns " +
      "cannot be changed: it has no row or column handles, no cell menu and no full screen, and a table pasted into a " +
      "field goes in as its words.",
    `- A shot card, tagged ${quoted(t("spaces.document.settings.kind.shot"))}, is one shot: its name is the shot number and a ` +
      `one-line summary, and its fields are ${quoted(t("spaces.document.settings.field.shotSize"))}, ` +
      `${quoted(t("spaces.document.settings.field.angle"))}, ${quoted(t("spaces.document.settings.field.movement"))}, ` +
      `${quoted(t("spaces.document.settings.field.picture"))}, ${quoted(t("spaces.document.settings.field.sound"))}, ` +
      `${quoted(t("spaces.document.settings.field.duration"))} and ${quoted(t("spaces.document.settings.field.notes"))}. ` +
      "Its generation prompt is made from the first four, then the style; otherwise it works like every other card.",
    `- Below the fields, ${quoted(t("spaces.document.settings.style"))} shows the style chosen when the card was extracted, and ` +
      `${quoted(t("spaces.document.settings.prompt"))} a generation prompt made from the fields a picture shows, never the ` +
      "name, then the style; an empty field stands in it as its name in brackets. " +
      `${quoted(t("spaces.document.settings.copy"))} copies the prompt without the empty fields.`,
    `- The palette button below them, ${quoted(t("spaces.document.rail.styles"))} on hover, opens the Project's style settings, ` +
      `${quoted(t("spaces.document.styles.title"))}, shared by every document: up to four styles, each a ` +
      `film style, shown by its picture, or one the user writes, shown as ${quoted(t("spaces.document.styles.custom"))}, beside a box ` +
      "for its name and a larger one for its description, both editable. One is " +
      `marked ${quoted(t("spaces.document.styles.default"))} and the others offer ${quoted(t("spaces.document.styles.makeDefault"))}; ` +
      `${quoted(t("spaces.document.styles.remove"))} removes one. ` +
      `${quoted(t("spaces.document.styles.add", { count: 1, max: 4 }))} opens ${quoted(t("spaces.document.styles.picker.title"))}, ` +
      `the same set as canvas templates, with category buttons on top (${quoted(t("spaces.document.styles.picker.all"))} first); a style ` +
      `already added is greyed and marked ${quoted(t("spaces.document.styles.picker.added"))}. ` +
      `${quoted(t("spaces.document.styles.picker.write"))} at its foot adds a style the user names and describes. ` +
      "If someone else deletes a style while the user is editing it, the row goes and what was typed is not kept; " +
      `the settings say ${quoted(t("spaces.document.styles.deleted"))} until dismissed. ` +
      `${quoted(t("spaces.document.styles.done"))} closes the settings. A Commenter or Viewer can only look.`,
    "",
    "## When something is wrong",
    "- A monthly spend limit is reached, the person's own or the Studio's total: for the person's own limit the " +
      "message names its amount and the day it resets, for the Studio's total only the day it resets; rarely it " +
      `says only ${quoted(t("credits.refusal.spendCap"))} — work that spends credits is refused ` +
      "until the month resets (on the first of the month, UTC); work already running finishes. Adding credits " +
      "does not lift it, so the message has no button; only the Studio's admin can change the limits. They are " +
      `on the Studio page's ${quoted(t("studio.container.tabs.credits"))} tab, under ${quoted(t("studio.container.credits.spendCap.title"))}: ` +
      `${quoted(t("studio.container.credits.spendCap.studioMonthly"))}, beside what the Studio spent this month, and ` +
      `${quoted(t("studio.container.credits.spendCap.memberDefault"))}, with when they reset beside the title and ` +
      `${quoted(t("studio.container.credits.spendCap.edit"))}, which opens a dialog where each is ` +
      `${quoted(t("studio.container.credits.spendCap.unlimited"))} or an amount per month; below, everyone who can spend there, Studio members and ` +
      `${quoted(t("studio.container.credits.spendCap.relationProjectCollaborator"))} alike, with what they spent and the limit that ` +
      `applies, where ${quoted(t("studio.container.credits.spendCap.override"))} opens a dialog that gives one person a limit of their own (an amount, ` +
      `${quoted(t("studio.container.credits.spendCap.unlimited"))} or ${quoted(t("studio.container.credits.spendCap.zero"))}) or puts them back on the default ` +
      "with its first choice, which names the default. A personal Studio has no limits, and neither does a deployment that charges no credits: there the section is not shown.",
    `- ${quoted(t("connection.banner.disconnected.text"))} across the top, with ` +
      `${quoted(t("connection.banner.reload"))}: the connection dropped, and the work area is covered until it ` +
      `comes back. ${quoted(t("connection.banner.authFailed.text"))} offers ` +
      `${quoted(t("connection.banner.authFailed.action"))} and ${quoted(t("connection.banner.reload"))}, and ` +
      "covers the work area the same way. It shows when the session ran out or was signed out from another " +
      "device -- the account menu on the studio pages has " +
      `${quoted(t("studio.topBar.logoutOthers"))}, which signs out every device except the one it is pressed on, and ` +
      `${quoted(t("studio.topBar.notices"))}, which opens ${quoted(t("studio.topBar.noticesLicense"))}, ` +
      `${quoted(t("studio.topBar.noticesTrademarks"))} and ${quoted(t("studio.topBar.noticesThirdParty"))} in a new tab -- ` +
      "and also when the user was removed from the project or account access was restricted. " +
      "If signing in again does not let them back in, ask the project's Owner about Project access " +
      "or the operator about an account restriction. With a document open, " +
      `${quoted(t("spaces.document.refusedNotice"))} also shows for a moment; nothing typed after it is saved, ` +
      "but the keyboard still reaches the document: press Cmd/Ctrl+A twice, then Cmd/Ctrl+C, to copy it out " +
      "before signing in again or reloading.",
    `- ${quoted(t("spaces.readOnlyNotice"))} at the top of a 3D or Timeline space, or ` +
      `${quoted(t("spaces.annotatedReadOnlyNotice"))} at the top of a canvas or document, with ` +
      `${quoted(t("spaces.readOnlyReconnect"))}: the space already has as many open editing connections as the ` +
      "plan of the studio's admin allows (where the deployment takes payments, their upgrade raises it, or on an enterprise agreement a change to the agreement), and every browser tab that has the " +
      "space open counts, the user's own included. Closing other tabs on it and reconnecting, which reloads " +
      "the page, can free one.",
    "- Going elsewhere in the site while local Canvas or Document edits have not synced, an upload or file read is unfinished, or a generation, tool run or Motion execution the server has not yet accepted is waiting, asks " +
      `${quoted(t("project.leaveGuard.title"))} with ${quoted(t("project.leaveGuard.stay"))} and ${quoted(t("project.leaveGuard.leave"))}. ` +
      "This covers content in background Space tabs of the current Project too. " +
      `The notice says ${quoted(t("project.leaveGuard.unsyncedDescription"))} for unsynced edits, ` +
      `${quoted(t("project.leaveGuard.description"))} for ongoing operations, or ${quoted(t("project.leaveGuard.combinedDescription"))} for both. ` +
      `The connection banner's refresh button asks ${quoted(t("project.refreshGuard.title"))} with ${quoted(t("common.cancel"))} and ` +
      `${quoted(t("project.refreshGuard.refresh"))}. Cancelling keeps the current edits. When work finishes while the choice is open, ` +
      `it says ${quoted(t("project.leaveGuard.completeTitle"))}: ${quoted(t("project.leaveGuard.completeDescription"))} and waits for a choice. ` +
      `A failed refresh reports ${quoted(t("project.refreshGuard.failed"))} The browser's own refresh or tab close uses its native confirmation ` +
      "when local work remains; a connection drop by itself needs no confirmation.",
    `- A document shows ${quoted(t("spaces.document.loading"))} until it arrives; one that cannot be opened ` +
      `shows ${quoted(t("spaces.document.unavailable.text"))} with ` +
      `${quoted(t("spaces.document.unavailable.action"))}; a page older than the document editor shows ` +
      `${quoted(t("spaces.document.schemaOutdated.headline"))} with ` +
      `${quoted(t("spaces.document.schemaOutdated.body"))} and ` +
      `${quoted(t("spaces.document.schemaOutdated.action"))}, and warns above the button that ` +
      `${quoted(t("spaces.document.schemaOutdated.riskUploads"))} When someone deletes a space you have open, its tab ` +
      `closes; the project's Owner can bring the space back from ${quoted(t("activity.header"))}.`,
    `- When this chat cannot load, it is covered with ${quoted(t("chat.load.failedTitle"))} or ` +
      `${quoted(t("chat.load.refusedTitle"))} and ${quoted(t("chat.load.retry"))}.`,
    `- A dialog titled ${quoted(t("membership.limit.storage"))}: the storage of the studio's admin is full, counted across every ` +
      "studio they administer. Anything that would store a new picture, video, sound or 3D file is refused with it, uploads " +
      "and generations alike; what is already there keeps working. Deleting nodes or spaces, or archiving projects, frees none of it; the " +
      "admin handing a team studio to someone else does. It opens instead of the file picker when a picture, video or sound " +
      "node, media for a document, a 3D or Timeline space or an Agent's picture asks for a file, and right after the user acts " +
      `everywhere else, the chat box included, where the dialog says why and the chip says only ${quoted(t("chat.composer.attachmentFailed", { reason: "upload" }))}. ` +
      "What runs without the user pressing anything opens no dialog and says it where it reports: a proposal's step that waited " +
      "for another on its node, and whatever the Agent stores itself in the Agent's reply, be it a picture to save, a picture " +
      "its search found and it wants to look at, or a long video or sound behind a link. Text is still read in, a Word file's too, but the pictures in that file fail. Content the studio " +
      "already keeps takes no room, so pasting it again works. For the admin the dialog says how much storage they have; for " +
      `anyone else it says ${quoted(t("canvas.upload.storageFull"))} or, for a generation, ` +
      `${quoted(t("canvas.generatePanel.errorStorageFull"))} ${quoted(t("membership.limit.gotIt"))}, or ` +
      `${quoted(t("membership.close"))} beside a next step, puts it away. The bell's ` +
      `${quoted(t("notifications.headline.storageQuotaExceeded"))} is the same thing. ` +
      "Where the deployment takes payments, the dialog also gives the next step: the admin gets " +
      `${quoted(t("membership.action.upgrade"))}, which opens their membership over the page with everything on it kept, or ` +
      `${quoted(t("membership.contactSales"))} on an enterprise agreement, whose storage only a change to the agreement raises; ` +
      `anyone else is told ${quoted(t("membership.limit.remedyAskAdmin"))}`,
    "- Each space has a size limit. As a space nears it, a notice at the top of the space says how much it is " +
      "using and that past the limit no more content can be added. Once it is full the notice says so, and only " +
      `deleting works until it is back under the limit: anything that adds or changes content is refused with ${quoted(t("spaces.sizeCap.add"))} ` +
      `and a deletion that would also change other content is refused with ${quoted(t("spaces.sizeCap.compound"))} ` +
      "Once a space is past its hard ceiling, the notice says it is over its limit and only deleting a whole node, " +
      `clip, model or passage works: ${quoted(t("spaces.sizeCap.over"))} While a space is full, an Agent proposal is ` +
      `not placed (${quoted(t("spaces.sizeCap.proposal"))}), text read from a dropped file is not added ` +
      `(${quoted(t("spaces.sizeCap.text"))}), a picture, video or audio pasted into a document from our own ` +
      `storage waits with ${quoted(t("spaces.sizeCap.wait"))} and finishes by itself once content is deleted, and an upload that ` +
      `could not start fails with ${quoted(t("spaces.sizeCap.reason"))} and can be retried. Adding media to a ` +
      "timeline or importing a 3D model shows the same sentence inside its dialog as a refused edit: " +
      `${quoted(t("spaces.sizeCap.add"))} Past the hard ceiling, the timeline's dialog shows ` +
      `${quoted(t("timeline.errors.over_ceiling"))} and the 3D model import shows ${quoted(t("spaces.sizeCap.over"))} ` +
      "If a change still goes over " +
      `the limit, the space reloads from the server and ${quoted(t("spaces.sizeCap.resync"))} shows: that last change is lost.`,
    `- When the project page itself cannot load, it shows ${quoted(t("pageLoadError.message"))} with ` +
      `${quoted(t("pageLoadError.retry"))}.`,
  ].join("\n");
}

/**
 * The sections a call names, from the whole guide rendered in the request's
 * locale.
 * @param names - The section names, as the index lists them.
 * @returns The sections, joined in the order asked.
 * @throws {Error} When a name is not in the index, or the sections run past the per-call cap.
 */
export function readSections(names: readonly string[]): string {
  const unknown = names.filter((name) => !SECTION_NAMES.includes(name));
  if (unknown.length > 0) {
    throw new Error(
      `The guide has no section ${unknown.map(quoted).join(", ")}. Its sections are: ${SECTION_NAMES.map(quoted).join(", ")}. Call again with names from that list.`,
    );
  }
  const byName = new Map(
    renderProductGuide()
      .split(/\n(?=## )/)
      .map((part) => [part.split("\n")[0]?.slice(3) ?? "", part] as const),
  );
  const text = [...new Set(names)]
    .map((name) => {
      const section = byName.get(name);
      if (section === undefined) throw new Error(`The guide lists "${name}" in its index but renders no such section.`);
      return section;
    })
    .join("\n\n");
  const cap = getAgentConfig().product_guide_max_chars_per_call;
  if (text.length > cap) {
    throw new Error(
      `Those sections run to ${String(text.length)} characters, past the ${String(cap)} one call may read. Call again with fewer sections.`,
    );
  }
  return text;
}

/**
 * The index the tool's description carries.
 * @returns One line per section, grouped.
 */
function renderIndex(): string {
  return INDEX.map(({ group, sections }) => `${group}: ${sections.map(([name, when]) => `"${name}" (${when})`).join("; ")}.`).join(" ");
}

export const productGuide: Tool<z.infer<typeof inputSchema>, string> = tool({
  description:
    `How the user operates our product, in sections; name the ones you need. ${PREAMBLE} ` +
    `Sections: ${renderIndex()} ` +
    "Whatever a section says of something that fails or is refused, what a full storage stops is told in " +
    'a dialog, which "When something is wrong" describes, ' +
    "except where nobody pressed anything: a proposal's step that waited for another (on its node) and whatever the Agent " +
    "stores itself (in its reply). " +
    "Read the sections before telling the user how to do something here. " +
    "Describe only what it says. Name a control with words on it by the quoted name it gives, " +
    "which is what the user's screen shows; describe an icon-only control the way it describes it.",
  inputSchema,
  metadata: { runningLine: "chat.tool.readingGuide" },
  execute: async (
    { sections }: z.infer<typeof inputSchema>,
    // Unused: builds text and returns, so there is nothing to abandon.
    // Declared so every tool has the same shape.
    _options: { abortSignal?: AbortSignal },
  ): Promise<string> => readSections(sections),
});

/**
 * The video models that offer the draft switch, named by model and variant, and the resolutions each one's final offers.
 * @returns The two phrases the guide writes.
 */
function draftsInCatalog(): { draftModels: string; finalResolutions: string } {
  const video = getFullModelConfig("video").models;
  const groups = new Map<string, { variants: string[]; final?: string }>();
  for (const model of video) {
    if (model.draft_final === undefined) continue;
    const name = model.display_name ?? model.name;
    const group = groups.get(name) ?? { variants: [], final: model.draft_final };
    if (model.variant !== undefined) group.variants.push(modelValueName(model.variant).toLowerCase());
    groups.set(name, group);
  }
  const named = [...groups].map(([name, { variants }]) => `${name} ${variants.join(" and ")}`);
  const finals = [...groups].map(([name, { final }]) => {
    const resolution = video.find((m) => m.name === final)?.params?.resolution;
    const valueLabels = (resolution?.value_labels ?? {}) as Readonly<Record<string, string>>;
    const labels = (resolution?.values ?? []).map((v) => valueLabels[String(v)] ?? String(v));
    return `${name} ${labels.join(" or ")}`;
  });
  return { draftModels: named.join(" and "), finalResolutions: finals.join(", ") };
}
