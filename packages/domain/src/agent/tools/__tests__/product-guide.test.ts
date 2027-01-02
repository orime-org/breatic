// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The product guide answers how the user operates our product.
 *
 * It is the one place that says where to click: the model cannot see the
 * user's screen, and before this tool it guessed. What can be worked out
 * from a rule the canvas itself enforces is worked out from that rule, and
 * every control with words on it is named by the message the user's screen
 * shows, in the user's language.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { getAgentConfig, getMiniToolsConfig, getNodeTaskConfig, initCore, loadLocales, runWithLocale } from "@breatic/core";
import { INTERFACE_LOCALE_CODES, CHAT_MESSAGE_MAX_CHARS, GENERATION_TEMPLATES, POSE_MAX_FIGURES, SpaceTypeSchema, TEMPLATE_GOALS, TIMELINE_MAX_GAIN, canConnect, canGenerate, spaceContentReadable, t, templateGoalsFor } from "@breatic/shared";
import { MINI_TOOLS } from "@breatic/shared/mini-tools";

import { CANVAS_TOOLS, TOOL_MAP } from "@domain/agent/tools/index.js";
import { GET_PRODUCT_GUIDE } from "@domain/agent/tools/tool-names.js";
import { CREATABLE, documentPasteRules, productGuide, renderProductGuide } from "@domain/agent/tools/product-guide.js";
import { initGuideProvider } from "./guide-provider.js";

/**
 * One section of the guide, as the model reads it.
 * @param heading - The section's heading, without the hashes.
 * @returns The section's body.
 */
function section(heading: string): string {
  return renderProductGuide().split(`## ${heading}`)[1]?.split("\n## ")[0] ?? "";
}

/**
 * A node type as the create menus name it, quoted.
 * @param type - A creatable type.
 * @returns Its menu label between double quotes.
 */
function label(type: (typeof CREATABLE)[number]): string {
  const id = { text: "canvas.handle.nodeText", image: "canvas.handle.nodeImage", audio: "canvas.handle.nodeAudio", video: "canvas.handle.nodeVideo" }[type];
  return `"${t(id)}"`;
}

/**
 * A web source file, read as text.
 * @param path - Its path under packages/web/src.
 * @returns The file's text.
 */
function webSource(path: string): string {
  return readFileSync(resolve(import.meta.dirname, "../../../../../web/src", path), "utf8");
}

/**
 * Assert each row is named in the text, and the rows appear in the order given.
 * A row is one or more message ids of which any one may stand for it (the two
 * words of a lock / unlock toggle); its position is the first one found.
 * @param text - Where the rows should appear.
 * @param rows - The rows, in the order the screen shows them.
 */
function expectRowsInOrder(text: string, rows: readonly (readonly string[])[]): void {
  // A regex that stopped matching the web source yields no rows, and an empty
  // list is trivially in order.
  expect(rows.length).toBeGreaterThan(0);
  const at = rows.map((ids) => {
    const found = ids.map((id) => text.indexOf(`"${t(id)}"`)).filter((i) => i >= 0);
    return found.length > 0 ? Math.min(...found) : -1;
  });
  expect(at, rows.map((ids) => ids.join("|")).join(", ")).not.toContain(-1);
  expect([...at].sort((x, y) => x - y)).toEqual(at);
}

/**
 * Every message id a web source names in single quotes, to check an
 * extraction against: one that skips an id reads fewer rows than the menu has.
 * @param text - The web source.
 * @returns The ids, in the order they appear.
 */
function namedIds(text: string): string[] {
  return [...text.matchAll(/'([a-z]\w*(?:\.\w+)+)'/g)].map((m) => m[1] ?? "");
}

/** Where the block menu's rows end and the table entry's menu begins, in their shared source. */
const TABLE_ROWS = "export const TABLE_MENU_ROWS";

/** The guide's own source, where every message id it shows is spelled out. */
const source = readFileSync(resolve(import.meta.dirname, "..", "product-guide.ts"), "utf8");

/** A `t("…")` call the guide makes: the id, and the sample values it fills in, if any. */
type MessageCall = [id: string, values: Record<string, number | string> | undefined];

/**
 * Every `t("…")` call the guide spells out, with the sample values a call
 * such as `t("chat.sources.count", { count: 3 })` fills its message with, or the
 * case a select message picks, such as `t("timeline.video", { kind: "text" })`.
 * @returns The calls, in source order.
 */
function messageCalls(): MessageCall[] {
  // A value the guide reads from the deployment's config, or a sample it fills a message with, by the local it names
  // it with; a sample built from another message is read in the language the guide is rendered in.
  const locals: Record<string, number | string> = {
    joinCap: getMiniToolsConfig().join_max_clips,
    poseCap: POSE_MAX_FIGURES,
    draftDays: getNodeTaskConfig().draft_valid_days,
    sampleCanvas: "Board",
    sampleNode: "Hero",
    sampleFinal: "Kling 4.5 Preview",
    sampleAgent: "Scout",
    sampleProgram: "Claude Code",
    sampleSource: "Sketch",
    sampleAddress: "name@example.com",
    sampleConflict: t("chat.proposal.conflict.changed", { name: "Hero" }),
  };
  return [...source.matchAll(/\bt\("([\w.-]+)"(?:, (\{[^}]*\}))?\)/g)].map((m) => [
    m[1] ?? "",
    m[2] === undefined
      ? undefined
      : (JSON.parse(m[2].replace(/: ([a-z]\w*)/g, (_, name: string) => `: ${JSON.stringify(locals[name])}`).replace(/(\w+):/g, '"$1":')) as Record<string, number | string>),
  ]);
}

/**
 * Every message id the guide spells out in a `t("…")` call.
 * @returns The ids, in source order.
 */
function messageIds(): string[] {
  return messageCalls().map(([id]) => id);
}

beforeAll(() => {
  initGuideProvider();
  loadLocales();
});


// §97 (frames-split design §10.6 删除行; tools design acceptance item 5): the guide describes frame extraction with its three
// kept modes and no longer quotes the removed interval mode or explains it.
describe("frame extraction in the guide after the interval mode is removed", () => {
  it("quotes First, Last and Current and says nothing about intervals", () => {
    const guide = renderProductGuide();
    for (const mode of ["first", "last", "current"]) expect(guide).toContain(`"${t(`canvas.miniTool.videoUI.${mode}`)}"`);
    expect(guide).not.toMatch(/interval/i);
  });
});

describe("the guide as a tool", () => {
  it("is registered, and reaches a chat turn", () => {
    expect(Object.keys(TOOL_MAP)).toContain(GET_PRODUCT_GUIDE);
    expect(CANVAS_TOOLS).toContain(GET_PRODUCT_GUIDE);
  });

  it("declares the line the panel shows while it runs", () => {
    const metadata = (productGuide as { metadata?: { runningLine?: string } }).metadata;
    expect(metadata?.runningLine).toBe("chat.tool.readingGuide");
  });

  it("says in its description what it covers, and how to name what it describes", () => {
    const description: unknown = productGuide.description;
    const said = typeof description === "string" ? description.replace(/\s+/g, " ") : "";
    expect(said).toMatch(/canvas/i);
    expect(said).toMatch(/document/i);
    // The guide has a Mini-tools section; a description that leaves them out
    // let "scale this picture up" go unlooked-up (#1366).
    expect(said).toMatch(/mini-tools/i);
    expect(said).toMatch(/icon/i);
    // The open Space comes with each message and the tools read the rest, so
    // the description says nothing of what the model can or cannot see.
    expect(said).not.toMatch(/\b(can|cannot|can't) see\b/i);
  });
});

describe("what the guide says", () => {
  it("covers every part the user asks about", () => {
    const text = renderProductGuide();
    for (const heading of [
      "## The top bar",
      "## Spaces",
      "## The chat panel",
      "## Local Agents",
      "## Making nodes",
      "## Filling a node",
      "## Node menus",
      "## Notes",
      "## Moving around the canvas",
      "## Generating",
      "## Inside the generation panel",
      "## Source slots",
      "## Connections",
      "## Mentions",
      "## Groups and undo",
      "## Proposal cards",
      "## Document spaces",
      "## When something is wrong",
    ]) {
      expect(text).toContain(heading);
    }
  });

  // A viewer's node menu holds the panorama viewer and Annotations alone (inner#2222, inner#1696): CanvasSpace lets a viewer's right-click through on a
  // media node only, and NodeContextMenu's read-only form renders those two.
  it("says Annotations is on a media node's menu, for viewers too, and that notes follow what the node shows", () => {
    expect(webSource("spaces/canvas/CanvasSpace.tsx")).toContain("if (readOnly && !isMediaAnnotationNodeType(node.type ?? '')) return;");
    const item = renderProductGuide().split(`"${t("canvas.nodeMenu.annotate")}"`)[1] ?? "";
    expect(item).toMatch(/Commenters and Viewers too \(with the VR image item, the only ones on their menu\)/);
    expect(item).toMatch(/Notes belong to what the node shows.*restored from "History"/s);
  });

  // Below Editor (a Commenter or a Viewer) the Space drawer's row menu holds View alone: SpaceDrawer renders Rename,
  // Lock and Delete only when the page hands it their handlers, which it does for an Editor and up (inner#2291 A12).
  it("names every account the question-mark menu lists", () => {
    const accounts = [...webSource("lib/official-home.ts").split("SOCIAL_ACCOUNTS")[1]?.matchAll(/name: '([^']+)'/g) ?? []].map((match) => match[1]);
    expect(accounts).toHaveLength(5);
    const menu = renderProductGuide().split("Next is a question-mark icon")[1]?.split("Last is a bell")[0] ?? "";
    for (const account of accounts) expect(menu).toMatch(new RegExp(`\\b${account}\\b`));
  });

  it("says a Commenter's or a Viewer's Space drawer menu has only View", () => {
    const quote = (id: string): string => `"${t(id)}"`;
    const drawer = section("Spaces").split(`opens ${quote("spaces.drawer.title")}`)[1]?.split(`opens ${quote("activity.header")}`)[0] ?? "";
    expect(drawer).toContain(quote("spaces.drawer.action.view"));
    const sentences = drawer.split(/(?<=\.) /);
    const belowEditor = sentences.filter((s) => /commenter/i.test(s) && /viewer/i.test(s));
    expect(belowEditor).toHaveLength(1);
    expect(belowEditor[0]).toMatch(/only/i);
    expect(belowEditor[0]).toContain(quote("spaces.drawer.action.view"));
    for (const id of ["spaces.drawer.action.rename", "spaces.drawer.action.lock", "spaces.drawer.action.delete"]) {
      expect(belowEditor[0]).not.toContain(quote(id));
    }
    expect(drawer).not.toContain(`A viewer's menu has no ${quote("spaces.drawer.action.rename")}`);
  });

  it("says the Space type row scrolls with the wheel and its arrow buttons, and names no arrow-key route", () => {
    expect(webSource("spaces/SpaceKindPicker.tsx")).not.toMatch(/ArrowLeft|ArrowRight/);
    const row = renderProductGuide().split("scrolls sideways")[1]?.split("Hovering them")[0] ?? "";
    expect(row).toMatch(/faded edge with an arrow button.*mouse wheel scrolls the row/s);
    expect(row).not.toMatch(/arrow keys/);
  });

  it("says a reference is wired, then chosen from the prompt's list", () => {
    // Three halves, each of which has been the whole sentence at some point and
    // read as complete: the edge that offers the node, the @ that opens the
    // list, and the choice that inserts the mention. Without the edge a user
    // types @ over a node nothing points at; without the @ they wire and submit
    // a run with no source; told to type the name instead of choosing, they get
    // no mention at all, and a name with a space in it closes the list.
    const mentions = section("Mentions");
    expect(mentions).toMatch(/connect/i);
    expect(mentions).toMatch(/type @/);
    expect(mentions).toMatch(/choose from the list/i);
  });

  it("says the @ list leaves out what the mode cannot take", () => {
    // The list is the pool the panel builds: edges in, filtered by what the
    // current mode and model accept.
    expect(section("Mentions")).toMatch(/current mode and model cannot take/i);
  });

  it("describes the generate button by its look, since it has no words", () => {
    const text = renderProductGuide();
    expect(text).toMatch(/round button with an upward arrow/i);
  });

  // inner#2193: either button asks which canvas, and Run runs the group in order.
  it("says each button asks which canvas, with the canvas in front first and a new one last", () => {
    const proposals = section("Proposal cards");
    expect(proposals).toContain(t("chat.proposal.pickCanvas"));
    expect(proposals).toContain(t("chat.proposal.currentCanvas"));
    expect(proposals).toContain(t("chat.proposal.newCanvas"));
  });

  it("says Run generates the group in order on the server, and what a node waiting or skipped shows", () => {
    const proposals = section("Proposal cards");
    expect(proposals).toMatch(/carries on when the user closes the page/);
    expect(proposals).toContain(t("canvas.task.waitUpstream"));
    expect(proposals).toContain(t("canvas.task.failure.upstream_failed"));
    expect(proposals).toMatch(/pressing it again runs and charges the group again/);
  });

  it("says a placed proposal arrives with its mode, model and prompt written", () => {
    // Steps written from a guide that left this out told the user to write a
    // prompt the placing had already written.
    const proposals = section("Proposal cards");
    expect(proposals).toMatch(/prompt written/i);
    expect(proposals).toMatch(/with its mode, model and the settings the proposal chose already set/);
  });

  it("says a proposal is grouped only when it places two or more nodes", () => {
    expect(section("Proposal cards")).toMatch(/grouped when there are two or more/i);
    // inner#2193: the card shows what Run costs, and still no run time.
    expect(section("Proposal cards")).toMatch(/shows no run time/);
    expect(section("Proposal cards")).not.toMatch(/a clock|a star/);
  });

  it("tells the three kinds of mark apart", () => {
    // A paperclip asks the user to @ a node, a pencil is words they write,
    // and an orange note says how to operate the panel and is never sent.
    const proposals = section("Proposal cards");
    expect(proposals).toMatch(/A 📎 mark in square brackets, where a prompt carries one, asks the user to @ a node/);
    expect(proposals).toMatch(/A ✏️ mark in braces is words only the user can write/);
    expect(proposals).toMatch(/orange note[^.]*it is never sent to the model/);
  });

  it("says the reminder shows only where a placed proposal carries a mark to fill", () => {
    expect(section("Proposal cards")).toMatch(/When a template applied from the panel or a placed proposal carries a ✏️ mark \(in a prompt box or a text node's words\), the message/);
  });

  it("says material wired into the pool arrives @'d in the prompt, or in the shot on a node on Multi-shot", () => {
    expect(section("Proposal cards")).toMatch(/one wired into the reference pool is already @'d in its prompt, or in its shot on a node on "Multi-shot"\./);
  });

  it("says words bound for a song's lyrics box arrive @'d there", () => {
    expect(section("Proposal cards")).toMatch(/Into a song model's lyrics box: a text node @'d in the lyrics box, where a proposal arrives with it already @'d/);
  });

  it("says how each mark reads in text read back from a box, and that the note is not sent", () => {
    expect(section("Proposal cards")).toMatch(/read back as text[^\n]*\(💡 …\)[^\n]*not sent[^\n]*\[📎 …\][^\n]*\{✏️ …\}/i);
  });

  it("says material bound for a source slot is picked in the panel, not mentioned", () => {
    // Nothing is @'d at placing; a node feeding a slot is picked in the panel.
    const proposals = section("Proposal cards");
    expect(proposals).toMatch(/source slots: it is not @'d\. A slot a proposal filled from a node holding material arrives holding it\. For an empty node an orange note says which slot to pick it into/i);
    expect(proposals).toMatch(/file or its generated result/i);
    expect(proposals).toMatch(/presses that slot's button and clicks the node/i);
  });

  it("says what a model with no prompt box shows instead", () => {
    const proposals = section("Proposal cards");
    expect(proposals).toContain(`"${t("chat.proposal.settingsReady")}"`);
    expect(proposals).toContain(`"${t("canvas.generatePanel.promptNotUsed")}"`);
  });

  it("tells an older 3D scene format, shown without a reload button, from a newer one that offers reload", () => {
    const scenes = section("3D spaces");
    expect(scenes).toContain(`"${t("spaces.threeD.unsupportedOld")}"`);
    expect(scenes.split(`"${t("spaces.threeD.unsupportedOld")}"`)[0]?.split(". ").at(-1)).toContain("no reload button");
    expect(scenes).toContain(`"${t("spaces.threeD.unsupported")}"`);
  });

  it("says a code block is three backticks followed by a space", () => {
    // The input rule only fires on the space after the fence.
    expect(renderProductGuide()).toMatch(/three backticks then a space for a code block/);
  });

  it("says the left menu shows icons that name themselves when hovered", () => {
    // Those two buttons carry no words; their names live in the tooltips.
    const making = section("Making nodes");
    expect(making).toMatch(/floating menu of icons runs along the left edge; each names itself when hovered/i);
    expect(making).toMatch(/sparkle/i);
    expect(making).toMatch(/arrow pointing up out of a tray/i);
  });

  it("says the task marks are icons in four states, with the count on hover", () => {
    const generating = section("Generating");
    expect(generating).toMatch(/spinning circle \(running\)/);
    expect(generating).toMatch(/a clock \(expired\)/);
    expect(generating).toMatch(/Hovering one shows how many/);
    expect(generating).toMatch(/Zoomed far out, only the spinning icon remains/);
  });

  it("says letters after @ narrow a list of at most eight rows", () => {
    expect(section("Mentions")).toMatch(/narrow the list, which shows up to eight rows/i);
  });

  it("describes the selection bar by its icons, comment last, and names what hovering a button shows", () => {
    const doc = section("Document spaces");
    expect(doc).toMatch(/and alone at the far right a speech-bubble icon \(comment\)/);
    expect(doc).toMatch(/Hovering a button with no arrow shows its name, greyed or not: "Bold"/);
    expect(doc).not.toMatch(/show no name on hover/);
    expect(doc).toMatch(/The speech bubble starts a comment/);
    expect(doc).not.toMatch(/looks available but does nothing yet/);
  });

  it("names no shot list command in the AI menu: shots come from shot extraction (inner#2142 design 17.3)", () => {
    const doc = section("Document spaces");
    expect(doc).not.toMatch(/Draft a shot list|turns the selection into a shot list/);
    expect(doc).toMatch(/"Polish", "Expand", "Shorten", "Translate" and "Change tone" keep the structure/);
    expect(doc).not.toMatch(/illustrat/i);
  });

  it("puts the comments button first on the body's rail, with no three dots (inner#2142 design 17.4)", () => {
    const doc = section("Document spaces");
    expect(doc).not.toMatch(/three dots/);
    expect(doc).toContain(`"${t("spaces.document.rail.comments")}"`);
    expect(doc).toMatch(/opens the comments panel/);
  });

  it("describes four extract buttons, shot extraction among them, each showing only its name on hover (inner#2142 design 17.4)", () => {
    const cards = section("Document setting cards");
    expect(cards).toMatch(/four extract buttons/i);
    expect(cards).not.toMatch(/three extract buttons/i);
    for (const kind of ["character", "scene", "prop", "shot"]) {
      expect(cards).toContain(`"${t(`spaces.document.rail.extract.${kind}`)}"`);
    }
    expect(cards).not.toMatch(/hovering says what each does/);
  });

  it("drops the extraction rule and the items left out, and describes shot cards (inner#2142 design 17.1, 17.2)", () => {
    const cards = section("Document setting cards");
    expect(cards).not.toMatch(/states the rule/);
    expect(cards).not.toMatch(/left out by the rule/);
    expect(cards).toMatch(/shot card/i);
    for (const field of ["shotSize", "angle", "movement", "picture"]) {
      expect(cards).toContain(`"${t(`spaces.document.settings.field.${field}`)}"`);
    }
  });

  it("walks through comments in a document: start, post, the panel, resolve and who may delete", () => {
    const doc = section("Document comments");
    expect(doc).toMatch(/^Select text and press the speech bubble/m);
    expect(doc).toMatch(/"Comments" panel opens beside the text/);
    expect(doc).toMatch(/"Resolve" takes the highlight away and moves the card under "All", where "Reopen" brings it back/);
    expect(doc).toMatch(/for whoever wrote the first comment or the project's Owner/);
    expect(doc).toMatch(/Viewers can open the panel and read/);
    expect(doc).not.toMatch(/Not available yet|There is no slash menu/);
    expect(doc).not.toMatch(/marked not open yet\)/);
  });

  it("says what each role may do (inner#2291)", () => {
    // Where the guide tells about members: a section of its own, or the top bar's list of them.
    const members = section("Members") || section("The top bar");
    expect(members).toMatch(/Owner\W[^.]*\bmanages?\b[^.]*\bmembers\b[^.]*\bproject\b/);
    expect(members).toMatch(/Editor\W[^.;]*\b(changes?|edits?) everything\b/);
    expect(members).toMatch(/Commenter\W[^.;]*\bsees everything\b[^.;]*\bannotations and comments\b/);
    expect(members).toMatch(/Viewer\W[^.;]*\bonly (looks?|views?|sees)\b/);
  });

  it("says a comment not posted yet is closed to whoever may no longer comment, which a Commenter still may (inner#2291)", () => {
    const comments = section("Document comments");
    const sentence = comments.split(`"${t("spaces.document.comment.cannotWrite")}"`)[0]?.split(`"${t("spaces.document.comment.targetGone")}"`)[1] ?? "";
    expect(sentence).toMatch(/\bno longer\b[^.]*\bcomment/);
    expect(sentence).not.toMatch(/\bno longer edit\b/);
    expect(comments).toMatch(/Commenter\W[^.]*\bstill\b/);
  });

  it("walks through the Shots row in the settings pill, and says each mode keeps its own prompt (inner#2192, inner#2037)", () => {
    const panel = section("Inside the generation panel");
    expect(panel).toMatch(/- The "Shots" row in the video panel's settings pill, under "Duration", shown where the model takes shots in the mode/);
    expect(panel).toMatch(/the settings pill adds the picked one's name \(16:9 · 720p · 8s · Multi-shot\)/);
    expect(panel).not.toMatch(/Shots pill/);
    expect(panel).toMatch(/"Text to Video", "Image to Video", "Reference to Video" on the models that take shots, never in "First-Last Frame", "Image Animation", "Talking Head"/);
    expect(panel).toMatch(/"Multi-shot" \(Write each shot yourself\): the prompt box gives way to one card per shot/);
    expect(panel).toMatch(/picking it with no shots lays out two/);
    expect(panel).toMatch(/It offers "Single shot" and "Multi-shot", with the description of "Multi-shot" under the row while it is picked/);
    expect(panel).not.toMatch(/Auto multi-shot/);
    expect(renderProductGuide()).not.toMatch(/Multi-Shot/);
    expect(panel).toMatch(/Under the cards, in the middle, is "Add shot"/);
    expect(panel).toMatch(/The shots' seconds keep adding up to the video's length/);
    expect(panel).toMatch(/each mode keeps its own words/);
    expect(section("Generating")).toMatch(/"Shot 2 is empty"/);
    expect(section("Groups and undo")).toMatch(/a video's shots/);
  });

  it("says when each storyboard control is greyed and what happens when the shots stop fitting", () => {
    const panel = section("Inside the generation panel");
    // VideoGeneratePanelContainer.tsx: one shot open at a time, and every insert goes into it (#1201).
    expect(panel).toMatch(/Only one shot is open at a time/);
    expect(panel).toMatch(/one row showing its number, its seconds and the first line of its words/);
    expect(panel).toMatch(/clicking a chip in the strip puts it in the open shot's box/);
    expect(panel).toMatch(/on "Multi-shot" it goes into the open shot/);
    // VideoGeneratePanelContainer.tsx: `shots[at] ?? shots[at - 1]`.
    expect(panel).toMatch(/removing the open shot opens the one after it, or the one before it when it was the last/);
    expect(panel).not.toMatch(/clicked into last/);
    // AudioGeneratePanel.tsx: the style and lyrics boxes, one open at a time.
    expect(panel).toMatch(/Only one of the two is open at a time/);
    expect(panel).toMatch(/minus is greyed at one second or when there is only one shot/);
    expect(panel).toMatch(/plus is greyed when no other shot has a second to spare/);
    expect(panel).toMatch(/"Remove" is greyed while only one shot is left/);
    // storyboard-durations.ts stepShot: later shots first, then earlier ones.
    expect(panel).toMatch(/the minus gives one to the shot after it, or to the one before it on the last shot/);
    // storyboard-durations.ts addShot: null when total <= shot count, whatever each shot holds.
    expect(panel).toMatch(/When no shot can be added, "Add shot" gives way to "Up to 6 shots" at six shots/);
    expect(panel).toMatch(/"Lengthen the video to add a shot" when the video has no more seconds than there are shots/);
    // storyboard-durations.ts removeShot: re-splits only once the shots fit the seconds.
    expect(panel).toMatch(/remove shots until there are no more shots than seconds, and the rest are re-split, or pick a duration at least as long as the number of shots/);
    expect(panel).not.toMatch(/always add up/);
  });

  it("gives the picture panel one source slot, the style area holding up to three pictures (inner#826)", () => {
    expect(section("Inside the generation panel")).toMatch(/- Picture panel: tool "Reference"\. A model that takes style images adds/);
    expect(section("Source slots")).toMatch(/The picture panel's only one is its style area, which holds up to three pictures/);
  });

  it("gives the video panel the same style area for a model that takes style images (inner#828)", () => {
    expect(section("Inside the generation panel")).toMatch(/- Video panel: .*A model that takes style images adds the same style area at the end, after its own thin divider/);
    expect(section("Inside the generation panel")).toMatch(/Style pictures never count as a reference the model needs/);
    expect(section("Source slots")).toMatch(/the video panel shows the same area for a model that takes style images/);
  });

  it("says which comment controls depend on the thread or the panel being open", () => {
    const comments = section("Document comments");
    expect(comments).toMatch(/a resolved card takes no replies until it is reopened/);
    // DocumentCommentDraftCard.tsx: the outside-press check is against the whole card.
    expect(comments).toMatch(/With nothing typed yet, clicking anywhere outside its card also drops it/);
    // DocumentBodyTop.tsx, DocumentRail.tsx: the whole rail, the comments button with it, is hidden under either panel (inner#2142).
    expect(section("Document spaces")).toMatch(/The column is hidden while the comments panel or the snapshots panel is open/);
  });

  it("quotes no name the screen only gives a screen reader", () => {
    // Each of these is an aria-label, a sr-only span or a fallback the pill
    // never shows (measured in a real browser); a user cannot see them.
    const text = renderProductGuide();
    for (const id of [
      "canvas.generatePanel.audioSettings",
      "canvas.generatePanel.videoParams",
      "spaces.document.commands.bold",
      "spaces.document.commands.italic",
      "spaces.document.commands.strike",
      "spaces.document.commands.underline",
      "spaces.document.commands.link",
      "spaces.document.commands.code",
      "chrome.tooltip.agentHide",
      "chrome.tooltip.agentShow",
      "chrome.tooltip.revealActiveTab",
      "chrome.tooltip.newSpace",
      "spaces.tab.closeAria",
      "chat.composer.attach",
      "chat.agent.more",
      "viewportToolbar.fitAria",
      "viewportToolbar.zoomResetAria",
    ]) {
      // Two ids can share a word; the check is on this id's word, so it only
      // counts when no id the guide does quote reads the same.
      if (messageIds().some((quotedId) => t(quotedId) === t(id))) continue;
      expect(text, id).not.toContain(`"${t(id)}"`);
    }
  });

  it("lists the node and group menus' rows in the order the menu shows them", () => {
    // One row per run of adjacent source lines: a lock / unlock or node / group
    // pair is one row written as a ternary over two lines.
    const menu = webSource("spaces/canvas/NodeContextMenu.tsx");
    const rows: string[][] = [];
    let last = -2;
    menu.split("\n").forEach((line, n) => {
      const ids = [...line.matchAll(/'(canvas\.(?:nodeMenu|contextMenu|group)\.\w+)'/g)].map((m) => m[1] ?? "");
      if (ids.length === 0) return;
      if (n === last + 1) rows[rows.length - 1]?.push(...ids);
      else rows.push(ids);
      last = n;
    });
    expect(rows.flat()).toEqual(namedIds(menu));
    const groupOnly = (id: string): boolean =>
      id.startsWith("canvas.group.") || id === "canvas.contextMenu.deleteGroup";
    const menus = section("Node menus");
    // The node's own list ends where the group's begins, so a word a later
    // sentence repeats cannot stand in for a missing row.
    const [own = "", rest = ""] = menus.split("A group's menu");
    const groupSentence = rest.split(". ")[0] ?? "";
    expectRowsInOrder(own, rows.map((ids) => ids.filter((id) => !groupOnly(id))).filter((ids) => ids.length > 0));
    // A group's menu starts at Copy; before it are rows only a node has.
    const fromCopy = rows.slice(rows.findIndex((ids) => ids.includes("canvas.contextMenu.copy")));
    expectRowsInOrder(groupSentence, fromCopy.map((ids) => (ids.some(groupOnly) ? ids.filter(groupOnly) : ids)));
  });

  it("lists the selection menu's rows in the order the menu shows them", () => {
    const menu = webSource("spaces/canvas/SelectionContextMenu.tsx");
    const ids = [...menu.matchAll(/t\('([\w.]+)'\)/g)].map((m) => [m[1] ?? ""]);
    expect(ids.flat()).toEqual(namedIds(menu));
    const sentence = section("Node menus").split("inside that frame opens")[1]?.split(". ")[0] ?? "";
    expectRowsInOrder(sentence, ids);
  });

  it("offers joining in the selection menu, above Copy (inner#1825)", () => {
    const join = MINI_TOOLS.find((tool) => tool.id === "video.join");
    expect(join).toBeDefined();
    const sentence = section("Node menus").split("inside that frame opens")[1]?.split(". ")[0] ?? "";
    const at = sentence.indexOf(`"${t(join?.labelKey ?? "")}"`);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(sentence.indexOf(`"${t("canvas.contextMenu.copy")}"`));
  });

  it("names the view bar's buttons by their tooltips, in the bar's order", () => {
    const bar = webSource("pages/project/chrome/viewport-toolbar/ViewportToolbar.tsx");
    const ids = [...bar.matchAll(/tooltip=\{t\('([\w.]+)'\)\}/g)].map((m) => [m[1] ?? ""]);
    // Every tooltip the bar sets is one plain message, or a button would be skipped.
    expect(ids).toHaveLength([...bar.matchAll(/tooltip=/g)].length);
    expectRowsInOrder(section("Moving around the canvas"), ids);
  });

  it("says the left menu's upload picker lists only what its accept list takes", () => {
    // Dropping takes any file; the picker is narrower, and the user told to
    // pick a PDF there finds it greyed out.
    const page = webSource("pages/project/ProjectPage.tsx");
    expect(page).toContain("accept={`${uploadAcceptFor('all')},text/*`}");
    const making = section("Making nodes");
    expect(making).toMatch(/file picker that lists supported pictures, videos, sounds and plain text files/);
    expect(making).toMatch(/PDF, Word and Excel files go in by dropping or pasting them/);
  });

  it("says every generation panel shows the no-prompt notice in place of the box", () => {
    const users = ["GeneratePanelContainer.tsx", "VideoGeneratePanelContainer.tsx", "AudioGeneratePanelContainer.tsx"].map((f) => `spaces/canvas/generate/${f}`);
    for (const path of users) expect(webSource(path)).toContain("<PromptNotUsedNotice");
    for (const name of ["Proposal cards", "Inside the generation panel"] as const) {
      expect(section(name)).toContain(`"${t("canvas.generatePanel.promptNotUsed")}"`);
      expect(section(name)).not.toMatch(/still shows an empty box|sound panel the box stays/);
    }
  });

  it("names the picture panel's settings pill by the word it shows when there is nothing to summarise", () => {
    // The pill falls back to this word when the model has no values to show,
    // so a user with such a model sees it on screen.
    expect(webSource("spaces/canvas/generate/RatioResolutionPicker.tsx")).toContain(
      ") || t('canvas.generatePanel.imageParams')",
    );
    expect(section("Inside the generation panel")).toContain(
      `On the picture panel a model with no settings shows the pill as "${t("canvas.generatePanel.imageParams")}"`,
    );
  });

  it("says the user is an editor, since people who can only view get no chat, in the tool's description every call carries", () => {
    expect(webSource("pages/project/ProjectPage.tsx")).toContain("collapsed || contentReadOnly ? null");
    const description: unknown = productGuide.description;
    expect(typeof description === "string" ? description.replace(/\s+/g, " ") : "").toContain(
      "You are talking to someone who can edit this project: people who can only view it do not get this chat.",
    );
  });

  it("says only a list's own shortcut turns it back to plain text", () => {
    expect(webSource("spaces/document/document-block-run.ts")).toMatch(
      /LIST_ROWS[^=]*=\s*new Set<BlockTypeId>\(\[\s*'bullet-list',\s*'ordered-list',\s*'task-list',\s*\]\)/,
    );
    const doc = section("Document spaces");
    expect(doc).toMatch(/Pressing a list's shortcut again on an item of that list turns it back to plain text/);
    expect(doc).toMatch(/a heading's or code block's own shortcut pressed again changes nothing/);
  });

  it("says Enter and Shift+Enter swap roles in a code block", () => {
    const doc = section("Document spaces");
    expect(doc).toMatch(/In a code block Enter adds a line inside it/);
    expect(doc).toMatch(/Shift\+Enter there starts a new block below/);
  });

  // inner#2082: the prompt box takes the pool's kinds, the lyrics box text only.
  it("says a sound panel mentions connected text, and pictures and sounds on a model that takes them", () => {
    const audio = webSource("spaces/canvas/generate/AudioGeneratePanelContainer.tsx");
    expect(audio).toContain("referenceKinds={NO_REFERENCE_KINDS}");
    expect(audio).toContain("useReferenceKinds(vm.pool)");
    expect(section("Inside the generation panel")).toMatch(/on a model that takes reference pictures or sounds a\s+connected one of the kinds it takes as well/);
    // Per mode (inner#2082): the Video to Audio pool takes sounds only.
    expect(section("Inside the generation panel")).toMatch(/Seed Audio 1\.5 in "Text to Speech" takes connected pictures and sounds, and Seed Audio 1\.5 Video to Audio takes connected sounds only/);
    expect(section("Inside the generation panel")).toMatch(/The lyrics box mentions text only/);
  });

  it("says the X on a connected node's chip deletes the connection", () => {
    expect(webSource("spaces/canvas/generate/GeneratePanelContainer.tsx")).toContain("removeEdge(projectId, spaceId, item.refId)");
    expect(section("Inside the generation panel")).toMatch(/On a connected node's chip the X deletes that connection from the canvas/);
  });

  it("says how to put a node into a group and take it out", () => {
    expect(section("Groups and undo")).toMatch(/Drag a node into an unlocked group to add it: it joins when its centre ends inside/);
  });

  it("says what a filled slot looks like for each kind", () => {
    const slots = section("Source slots");
    expect(slots).toMatch(/A slot holding a picture, or a video with a cover, shows that picture/);
    expect(slots).toMatch(/a slot\s+holding a sound, or a video without a cover, keeps its icon and name and its border stands out more/);
    expect(slots).not.toMatch(/coloured/);
  });

  it("says locking a space only stops renaming and deleting it", () => {
    expect(section("Spaces")).toMatch(/Locking a space only stops it being renamed or deleted; what is in it stays editable/);
  });

  it("says how to send, break a line and stop a reply", () => {
    const box = webSource("pages/project/chat/composer-extensions.ts");
    expect(box).toContain("if (event.shiftKey) splitBlock(view.state, view.dispatch);");
    expect(box).toContain("else wiring.onEnter();");
    const chat = section("The chat panel");
    expect(chat).toMatch(/Enter sends the message and Shift\+Enter starts a new line/);
    expect(chat).toMatch(/the user can go on writing and sending: a red square left of\s+the send button \(hovering it shows [^)]+\) stops the reply/);
    expect(chat).toMatch(/Switching to another conversation or leaving the page does not stop a reply/);
  });

  it("says a message sent while a reply runs waits above the box, and how to take it back", () => {
    const composer = webSource("pages/project/chat/ChatComposer.tsx");
    expect(composer).toMatch(/turnPhase === 'running' \? \([\s\S]*data-testid='chat-composer-abort'[\s\S]*t\('chat\.composer\.stop'\)[\s\S]*\) : null\}\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)?<Tooltip[^>]*>\s*<TooltipTrigger asChild>\s*<Button/);
    expect(composer).toContain("turnPhase === 'running' ? t('chat.composer.sendWhileRunning') : t('chat.composer.send')");
    expect(webSource("pages/project/chat/ChatPanel.tsx")).toMatch(/<PendingTray[\s\S]*<ChatComposer/);
    const chat = section("The chat panel");
    expect(chat).toMatch(/read by the Agent at its next step,\s+inside the reply being written/);
    expect(chat).toMatch(/waits in a list above the box headed/);
    expect(chat).toMatch(/puts its words and attachments back in the box/);
  });

  it("says how @ references an attachment", () => {
    expect(webSource("pages/project/chat/use-composer-editor.tsx")).toContain("placement: 'top-start'");
    expect(webSource("features/reference-mention/MentionList.tsx")).toContain("event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)");
    const chat = section("The chat panel");
    expect(chat).toMatch(/Typing @ in the box opens a list, just above the @/);
    expect(chat).toMatch(/Enter or Tab puts the highlighted one into the text/);
  });

  it("names the notice a space shows when it cannot be written to", () => {
    expect(section("When something is wrong")).toContain(`"${t("spaces.readOnlyNotice")}"`);
  });

  it("names the notice a space with annotations shows when only they are saved", () => {
    const sentence = t("spaces.annotatedReadOnlyNotice");
    // A missing message comes back as its own id.
    expect(sentence).not.toBe("spaces.annotatedReadOnlyNotice");
    expect(section("When something is wrong")).toContain(`"${sentence}"`);
  });

  it("says only the owner can invite", () => {
    expect(webSource("pages/project/chrome/top-bar/TopBar.tsx")).toContain("role === 'owner' ? <ShareDialog");
    const bar = section("The top bar");
    expect(bar).toMatch(/The Owner also has a person icon with a plus/);
    expect(bar).toContain(`"${t("share.inviteButton")}"`);
  });

  it("says how to change the mode and the model", () => {
    const panel = section("Inside the generation panel");
    expect(panel).toMatch(/Clicking the mode lists the modes/);
    expect(panel).toMatch(/Clicking the model's name lists the current mode's models/);
  });

  it("gives an empty text node the same second line as the other empty nodes", () => {
    const filling = section("Filling a node");
    expect(filling).toContain(`"${t("canvas.nodePlaceholder.rightClickHint")}"`);
    expect(filling).toMatch(new RegExp(`"${t("canvas.nodePlaceholder.text")}" and the same smaller line`));
  });

  it("describes a proposal card's summary, run divider and model line", () => {
    const proposals = section("Proposal cards");
    expect(proposals).toMatch(/a summary of a sentence or two/);
    expect(proposals).toMatch(/a \| between runs that do not feed each other/);
    expect(proposals).toMatch(/when every generating node uses the same model and you gave a model note, a line with that model's name/);
  });

  it("says a proposal @s every node it wires into the pool, and a node not @'d is not used", () => {
    const cards = section("Proposal cards");
    expect(cards).toMatch(/A proposal @s for the user every node it wires into the reference list/);
    // Generating early sends nothing for it; the panel stops the run only when
    // nothing else in that source holds a node and the model needs one there.
    expect(cards).toMatch(/A node @'d that lands empty[^.]*comes with a note saying what to do first; generating before then sends nothing for it, and the run stops only where nothing else in that source holds a node and the model runs only when one does\./);
    const pool = cards.split("Into the reference list")[1] ?? "";
    expect(pool).toMatch(/by the proposal for every node it wires in[^.]*\. A node wired in that is not @'d is not used/);
  });

  it("says the template list opens on creative goals, each opening its templates, in the panel's order for each node type", () => {
    const generating = section("Generating");
    const list = generating.slice(generating.indexOf(`"${t("canvas.template.title")}"`));
    expect(list).toMatch(/a list under that heading of creative goals; a goal holding several templates shows how many and, pointed at, opens them/);
    const picture = list.slice(list.indexOf("A picture node"), list.indexOf("A video node"));
    const video = list.slice(list.indexOf("A video node"), list.indexOf("A sound node"));
    // inner#1825: sound nodes have templates of their own, listed like the others.
    const sound = list.slice(list.indexOf("A sound node"));
    for (const [type, text] of [["image", picture], ["video", video], ["audio", sound]] as const) {
      const rows = templateGoalsFor(type).flatMap(({ goal, templates }) => [
        [`canvas.template.goal.${goal}`],
        ...templates.map((template) => [`canvas.template.${template.id}.${templates.length === 1 ? 'description' : 'name'}`]),
      ]);
      expectRowsInOrder(text, rows);
    }
    expect(sound).not.toMatch(new RegExp(`^A sound node shows "${t("canvas.template.empty")}"`));
    expect(list).not.toMatch(/video and sound nodes list none/);
  });

  it("says a goal with one template is that template itself, its line under the goal's name, its styles opened straight away (inner#2274)", () => {
    const generating = section("Generating");
    const list = generating.slice(generating.indexOf(`"${t("canvas.template.title")}"`));
    expect(list).toMatch(/a goal holding one is that template itself, its line under the goal's name: clicking it applies the template/);
    expect(list).toMatch(/when the template has styles, pointing at it opens them/);
    const picture = list.slice(list.indexOf("A picture node"), list.indexOf("A video node"));
    expect(picture).toContain(`"${t("canvas.template.goal.film-styles")}" ("${t("canvas.template.film-style-still.description")}")`);
    expect(picture).not.toContain(`"${t("canvas.template.film-style-still.name")}"`);
    const others = list.slice(list.indexOf("A video node"), list.indexOf(`"${t("canvas.template.goal.film-styles")}" are`));
    expect(others).not.toContain(`"${t("canvas.template.goal.film-styles")}"`);
  });

  it("says film styles make a picture from words alone, in Text to Image, with no picture of the user's (inner#2274)", () => {
    const generating = section("Generating");
    expect(generating).toContain(`"${t("canvas.template.goal.film-styles")}" are "Text to Image" only: picking one sets the node to "Text to Image" and draws from the prompt's words alone, with no picture of the user's`);
  });

  it("names the remove item of a style list after its set, and says a change writes the clicked node only (inner#2274)", () => {
    const generating = section("Generating");
    expect(generating).toContain(`"${t("canvas.template.styleRemove.film-styles")}" for a film style and "${t("canvas.template.styleRemove.impact-accents")}" for an impact accent`);
    expect(generating).not.toMatch(/every node that template set up together/);
  });

  it("lists the sound goal under the sound node and, for the foley template, under the video node (inner#1825)", () => {
    expect(TEMPLATE_GOALS).toContain("sound");
    const generating = section("Generating");
    const list = generating.slice(generating.indexOf(`"${t("canvas.template.title")}"`));
    const video = list.slice(list.indexOf("A video node"), list.indexOf("A sound node"));
    const sound = list.slice(list.indexOf("A sound node"));
    expect(sound).toContain(`"${t("canvas.template.goal.sound")}"`);
    expect(video).toContain(`"${t("canvas.template.goal.sound")}"`);
    expect(video).toContain(`"${t("canvas.template.clip-ambience-foley.description")}"`);
  });

  it("says a template may place generations upstream to run first, wired and @'d, and nodes it places to take what it needs reuse a picture already connected, even one the node itself does not use", () => {
    const generating = section("Generating");
    expect(generating).toMatch(/A template may also place picture, video or sound nodes to the left that generate first, connected and @'d; a note at the top of the prompt says to generate them first\./);
    expect(generating).toMatch(/A picture or sound such a template generates for one of the model's slots, such as the first or end frame, the character or the audio the face speaks, is connected but not @'d, and its note says to pick it into that slot once it has generated\./);
    expect(generating).toMatch(/When a template places nodes that take what it needs, a picture already connected to the node is connected to them as well, also when the node itself does not use it\./);
    expect(generating).not.toMatch(/the two listed here do neither/);
  });

  it("says a template from the panel and a proposal @ the nodes they wire into the reference list, and nothing in a slot", () => {
    const cards = section("Proposal cards");
    expect(cards).toMatch(/A template applied from the panel and a proposal both arrive this way: notes where something comes first, and every node they wire into the reference list @'d\./);
    // A proposal's blanks are written wherever a generation sends them; a text node @'d nowhere keeps its own (inner#1824).
    expect(cards).toMatch(/a proposal arrives with its prompts, and the words of every text node it @s in a prompt or a lyrics box, already written, so only a text node @'d nowhere may carry ✏️ marks left for the user\./);
    expect(cards).not.toMatch(/a 📎 mark is left only where/);
  });

  it("says a template may place a text node of written words, @'d where it is used and left as it is when applied again (inner#1824)", () => {
    const guide = section("Generating");
    expect(guide).toMatch(/A template may also place a text node to the left holding words already written, such as a script, with ✏️ marks where the user fills something in/);
    expect(guide).toMatch(/one connected to a song model's lyrics box is @'d there instead, its words being the lyrics\./);
    expect(guide).toMatch(/Applying the template again where that text node is already connected leaves its words as they are\./);
  });

  it("says how to indent and outdent in a document", () => {
    const doc = section("Document spaces");
    expect(webSource("spaces/document/document-tab.ts")).toContain("'Shift-Tab':");
    expect(doc).toMatch(/Tab indents the block under the one above/);
    expect(doc).toMatch(/Shift\+Tab moves it back out/);
  });

  it("says the slash menu reads the whole block, with its Shift+Enter lines, to place the pick", () => {
    expect(webSource("spaces/document/DocumentSlashMenu.tsx")).toContain("bare: $from.parent.content.size === typed.length");
    const lines = section("Document spaces").split("\n");
    const slash = lines.find((line) => line.startsWith("- Typing a slash")) ?? "";
    const greying = lines.find((line) => line.startsWith("- The insert menus (the plus menu, the slash menu and")) ?? "";
    for (const sentence of [slash, greying]) {
      expect(sentence).toMatch(/a block holding nothing but the slash and the letters after it/u);
      expect(sentence).not.toMatch(/a line holding nothing but the slash/u);
    }
    expect(slash).toMatch(/lines made with Shift\+Enter count with the rest of the block/u);
    expect(slash).toMatch(/crossing a Shift\+Enter line break/u);
  });

  it("names the slash menu's triggers by character and its place by the slash it hangs from", () => {
    const slash = section("Document spaces").split("\n").find((line) => line.startsWith("- Typing a slash")) ?? "";
    const triggers = /SLASH_TRIGGERS[^=]*= \[([^\]]*)\]/u.exec(webSource("spaces/document/document-slash-trigger.ts"))?.[1] ?? "";
    const chars = [...triggers.matchAll(/'([^']*)'/gu)].map((m) => JSON.parse(`"${m[1] ?? ""}"`) as string);
    expect(chars).toHaveLength(3);
    for (const char of chars) expect(slash).toContain(char);
    expect(slash).not.toMatch(/slash key|input method/u);
    const menu = webSource("spaces/document/DocumentSlashMenu.tsx");
    expect(menu).toContain("placement: 'bottom-start'");
    expect(menu).toContain("flip({ padding: EDGE })");
    expect(slash).toMatch(/opens, under the slash or, with no room under it, over the line,/u);
  });

  it("says the slash menu opens with nothing selected, as the trigger reads only a caret", () => {
    const slash = section("Document spaces").split("\n").find((line) => line.startsWith("- Typing a slash")) ?? "";
    expect(webSource("spaces/document/document-slash-trigger.ts")).toContain("tr.selection.$cursor");
    expect(slash).toMatch(/^- Typing a slash \(\/\) with nothing selected at the start of a line or after a space opens,/u);
  });

  it("names the plus only on an empty paragraph, the one line it shows on", () => {
    expect(webSource("spaces/document/document-insert-row.ts")).toContain("row?.type === 'paragraph' &&");
    const doc = `${section("Document spaces")}\n${section("Document columns")}`;
    expect(doc).not.toMatch(/plus on an? (?!empty paragraph)[\w ]*?\bline\b/);
    expect(doc).not.toMatch(/\bline with the plus\b/);
    expect(doc).not.toMatch(/where the plus puts it/);
    expect(doc).toMatch(/from the plus on an empty paragraph/);
    expect(doc).toMatch(/behind the plus on an empty paragraph/);
    expect(doc).toMatch(/an empty paragraph with the plus/);
  });

  it("names in one sentence every entry the insert menus can grey", () => {
    const entries = webSource("spaces/document/document-insert-entries.ts");
    const reach = entries.split("export function insertReach")[1]?.split("\n}\n")[0] ?? "";
    const greyed = [...reach.matchAll(/out\.add\(([\w']+)\)/g)].map((m) => m[1] ?? "");
    expect(greyed.length).toBeGreaterThan(0);
    // An entry's name: the other entries' own table, else its block type row.
    const blockTypes = webSource("spaces/document/document-block-type.ts");
    const keyOf = (added: string): string => {
      const id = added.replaceAll("'", "");
      const own = new RegExp(`^\\s*(?:\\[${id}\\]|${id}): \\{ Icon: \\w+, labelKey: '([\\w.]+)'`, "m").exec(entries);
      if (own?.[1] !== undefined) return own[1];
      const row = new RegExp(`id: '${id}',\\s*labelKey: '([\\w.]+)'`).exec(blockTypes);
      if (row?.[1] === undefined) throw new Error(`no name for ${added}`);
      return row[1];
    };
    const doc = section("Document spaces");
    const opening = "- The insert menus (the plus menu, the slash menu and";
    const sentences = doc.split("\n").filter((line) => line.startsWith(opening));
    expect(sentences).toHaveLength(1);
    for (const added of greyed) expect(sentences[0]).toContain(`"${t(keyOf(added))}"`);
  });

  it("lists the block menu rows in the order the menu shows them", () => {
    const handle = section("Document spaces").split("Hovering any other line")[1]?.split("\n")[0] ?? "";
    // The rows in the order the menu's own table lists them.
    const [rows = ""] = webSource("spaces/document/document-block-menu-rows.ts").split(TABLE_ROWS);
    const ids = [...rows.matchAll(/labelKey: '([\w.]+)'/g)].map((m) => m[1] ?? "");
    expect(ids).toEqual(namedIds(rows));
    expectRowsInOrder(handle, ids.map((id) => [id]));
  });

  it("lists the table entry's menu rows in the order the menu shows them", () => {
    const entry = section("Document spaces").split("A table shows a table icon")[1]?.split("\n")[0] ?? "";
    const [rows = "", table = ""] = webSource("spaces/document/document-block-menu-rows.ts").split(TABLE_ROWS);
    const labelOf = new Map(
      [...rows.matchAll(/id: '(\w+)',\s*labelKey: '([\w.]+)'/g)].map((m) => [m[1] ?? "", m[2] ?? ""]),
    );
    // A row of its own names its label; one taken from the block menu as it
    // is names only the row it takes.
    const ids = table
      .split("\n")
      .map((line) => /labelKey: '([\w.]+)'/.exec(line)?.[1] ?? labelOf.get(/rowOf\('(\w+)'\)/.exec(line)?.[1] ?? ""))
      .filter((id): id is string => id !== undefined);
    expect(ids).toHaveLength(table.split("\n").filter((line) => /rowOf|labelKey/.test(line)).length);
    expectRowsInOrder(entry, ids.map((id) => [id]));
  });

  it("keeps its hand-written list of creatable types in the create menu's order", () => {
    // Read off the web menu's own list, so a type added there fails here.
    const menu = webSource("spaces/canvas/node-factory.ts");
    const listed = /CREATABLE_NODE_TYPES[^=]*=\s*\[([^\]]*)\]/.exec(menu)?.[1] ?? "";
    expect(CREATABLE).toEqual([...listed.matchAll(/'(\w+)'/g)].map((m) => m[1]));
  });

  it("lists which nodes generate, from the rule the canvas enforces", () => {
    const text = renderProductGuide();
    const generating = CREATABLE.filter((type) => canGenerate(type)).map(label);
    const line = text.split("\n").find((l) => l.startsWith("Nodes that generate:"));
    expect(line).toBe(`Nodes that generate: ${generating.join(", ")}.`);
  });

  it("says a sound node takes connections from video and picture nodes (inner#1825)", () => {
    expect(canConnect("video", "audio")).toBe(true);
    expect(canConnect("image", "audio")).toBe(true);
    const line = renderProductGuide().split("\n").find((l) => l.startsWith(`- into ${label("audio")}:`)) ?? "";
    expect(line).toContain(label("video"));
    expect(line).toContain(label("image"));
  });

  it("lists what connects into each node, from the rule the canvas enforces", () => {
    const text = renderProductGuide();
    for (const target of CREATABLE) {
      const from = CREATABLE.filter((source) => canConnect(source, target)).map(label);
      expect(text).toContain(`- into ${label(target)}: ${from.join(", ")}`);
    }
  });
});

describe("in the user's language", () => {
  it("names the instructions editor's cancel button the way the screen shows it (#1400)", () => {
    const text = runWithLocale("zh-CN", () => section("The chat panel"));
    const cancel = runWithLocale("zh-CN", () => t("common.cancel"));
    expect(text).toContain(`"${cancel}" or Esc leaves without saving`);
    expect(text).not.toContain("Cancel or Esc");
  });

  it("names value names and node name prefixes the way a Chinese screen shows them (inner#2384)", () => {
    const text = runWithLocale("zh-CN", renderProductGuide);
    for (const english of ["1K · 1:1 · Medium", "Style & references", "and Melody shows", "left on Auto", "GRID-r1c1-", "SPLIT-1-", "text to video", "text to image only", "first-last frame", "speech and voice cloning"]) {
      expect(text, english).not.toContain(english);
    }
  });

  it("names every control it quotes the way a Chinese screen shows it", () => {
    // Every quoted name in the guide comes from quoted(t(...)), so in a locale
    // whose words differ from English each quoted fragment must be one of the
    // translations; a name written out in English instead shows up as a
    // fragment no id accounts for.
    const text = runWithLocale("zh-CN", renderProductGuide);
    const ids: MessageCall[] = [
      // Read in Chinese, as the guide is: a sample built from another message is in the guide's language.
      ...runWithLocale("zh-CN", messageCalls),
      ...MINI_TOOLS.map((tool): MessageCall => [tool.labelKey, undefined]),
      ...TEMPLATE_GOALS.map((goal): MessageCall => [`canvas.template.goal.${goal}`, undefined]),
      ...GENERATION_TEMPLATES.flatMap((template): MessageCall[] => [
        [`canvas.template.${template.id}.name`, undefined],
        [`canvas.template.${template.id}.description`, undefined],
      ]),
    ];
    const shown = new Set(ids.map(([id, values]) => runWithLocale("zh-CN", () => `"${t(id, values)}"`)));
    const quotedFragments = text.match(/"[^"\n]+"/g) ?? [];
    expect(quotedFragments.length).toBeGreaterThan(0);
    for (const fragment of quotedFragments) expect(shown, fragment).toContain(fragment);
  });
});

describe("in every language", () => {
  it("never puts punctuation after a quoted message that already ends its sentence", () => {
    // A message carrying its own closing mark, followed by the guide's own
    // full stop or comma, reads as a stray second mark in that language.
    // The dot of an abbreviated word (Вкл., 6 дн., etc.) belongs to the word and ends no sentence.
    const abbreviated = /(?<!\p{L})(вкл|выкл|дн|мес|міс|etc)\."/iu;
    const doubled = INTERFACE_LOCALE_CODES.flatMap((locale) =>
      (runWithLocale(locale, renderProductGuide).match(/"[^"\n]*[.。!！?？؟]"[.。,，;；:：]/g) ?? [])
        .filter((quote) => !abbreviated.test(quote))
        .map((quote) => `${locale}: ${quote}`),
    );
    expect(doubled).toEqual([]);
  });

  it("never runs a quoted message straight into the next sentence", () => {
    // A message with no closing mark of its own, followed by a new sentence,
    // reads as one sentence in every language. Thai is left out: it writes no
    // mark at the end of a sentence, so no message of its own can carry one.
    for (const locale of INTERFACE_LOCALE_CODES.filter((code) => code !== "th")) {
      const text = runWithLocale(locale, renderProductGuide);
      const joined = text.match(/"[^"\n]*[^.。!！?？؟\s"]" [A-Z]/g) ?? [];
      expect(joined, locale).toEqual([]);
    }
  });
});

describe("messages the guide borrows", () => {
  it("quotes the picture placeholder for video and sound because all three read the same", () => {
    // The guide names the three empty media nodes with the picture node's
    // line; that is only true while the video and sound lines match it.
    for (const locale of INTERFACE_LOCALE_CODES) {
      runWithLocale(locale, () => {
        expect(t("canvas.nodePlaceholder.video"), locale).toBe(t("canvas.nodePlaceholder.image"));
        expect(t("canvas.nodePlaceholder.audio"), locale).toBe(t("canvas.nodePlaceholder.image"));
      });
    }
  });
});

describe("the guide's source", () => {
  it("spells every message id out, where the missing-key check can read it", () => {
    // The ids read off a value are each mini-tool's name and each template's
    // goal, name and line, whose keys their registries' own copy checks hold
    // against every locale.
    const registry = [
      "t(tool.labelKey)",
      "t(`canvas.template.goal.${goal}`)",
      "t(`canvas.template.${template.id}.name`)",
      "t(`canvas.template.${template.id}.description`)",
    ];
    for (const call of registry) expect(source.split(call), call).toHaveLength(2);
    const calls = (source.match(/\bt\([^)]*\)/g) ?? []).filter((call) => !registry.includes(call));
    expect(calls.length).toBeGreaterThan(0);
    // A sample number, or a number read from the deployment's config into a
    // local of the guide, may fill a message that carries one, and a select
    // message may be given the case it shows; nothing else goes in.
    for (const call of calls) expect(call).toMatch(/^t\("[\w.-]+"(?:, \{(?: ?\w+: (?:\d+|[a-z]\w*|"[a-z]+"),?)+ ?\})?\)$/);
  });

  it("names the join's clip cap the deployment serves (round 2)", () => {
    expect(renderProductGuide()).toContain(t("canvas.miniTool.panel.joinTooMany", { n: getMiniToolsConfig().join_max_clips }));
    expect(source).toContain('t("canvas.miniTool.panel.joinTooMany", { n: joinCap })');
  });

  it("does not name the generate button by its hidden label", () => {
    expect(source).not.toContain("canvas.generatePanel.execute");
  });
});

describe("what the guide says about each surface", () => {
  it("names the Timeline toolbar's icon buttons in the order the toolbar shows them (inner#1709)", () => {
    const source = webSource("spaces/timeline/TimelineSpace.tsx");
    // The entries in toolbar order: the buttons name themselves; the zoom slider is named by `zoomLabel`.
    const start = source.indexOf("const toolbarEntries");
    const entries = source.slice(start, source.indexOf("}, [t, readOnly", start));
    const zoomKey = /zoomLabel = t\('([\w.]+)'\)/.exec(entries)?.[1];
    const listed = entries.slice(entries.indexOf("return ["));
    const keys = [...listed.matchAll(/label: t\('([\w.]+)'\)|<TooltipContent>\{zoomLabel\}/g)].map((match) => (match[1] ?? zoomKey) as string);
    expect(keys).toEqual([
      "timeline.addMedia", "timeline.webAnimation.add", "timeline.edit.addText", "timeline.edit.undo", "timeline.edit.redo",
      "timeline.edit.split", "timeline.edit.duplicate", "timeline.edit.delete", "timeline.edit.magnet", "timeline.edit.snap",
      "timeline.edit.linkage", "timeline.edit.zoom",
    ]);
    const toolbar = section("Timeline spaces").split("The toolbar below the play bar")[1] ?? "";
    const at = keys.map((key) => toolbar.indexOf(`"${t(key)}"`));
    expect(at.every((index) => index >= 0), keys.join()).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it("says any track holds any kind and what a picture, a text and a sound add (inner#1709)", () => {
    const timeline = section("Timeline spaces");
    expect(timeline).toContain("Any track holds any kind of clip");
    expect(timeline).not.toMatch(/visual track/);
    for (const key of ["timeline.edit.addText", "timeline.text.body", "timeline.text.size", "timeline.audio.gain", "timeline.audio.mute", "timeline.upload.processing"]) {
      expect(t(key), key).not.toBe(key);
      expect(timeline, key).toContain(`"${t(key)}"`);
    }
    expect(timeline).toContain(`a slider from 0% to ${String(Math.floor(TIMELINE_MAX_GAIN * 100))}%`);
  });

  it("fills every select message it quotes, leaving no raw message in the text", () => {
    expect(renderProductGuide()).not.toMatch(/\{\w+, (?:select|plural)/);
  });

  it("says how the Timeline adds a top track, cancels a drag and snaps (inner#1708 G1)", () => {
    const timeline = section("Timeline spaces");
    expect(timeline).toMatch(/Alt\+Up on the top track adds a new track/);
    expect(timeline).toMatch(/Esc cancels a drag without changing anything/);
    expect(timeline).toMatch(/other clip edges, the playhead and frame 0/);
  });

  it("reads the message and attachment limits off their sources", () => {
    const chat = section("The chat panel");
    expect(chat).toContain(`up to ${CHAT_MESSAGE_MAX_CHARS.toLocaleString("en")} characters`);
    expect(chat).toContain(`attaches up to ${String(getAgentConfig().attachment_max_items)} pictures`);
    expect(chat).toContain(`then the newest others, ${String(getAgentConfig().space_list_max_items)} in all`);
    expect(chat).toContain(`One read takes at most ${getAgentConfig().space_read_max_chars.toLocaleString("en")} characters in all`);
    expect(chat).toContain("then without their links, and on the largest canvases some nodes are left out");
    expect(chat).toContain("the nodes the user has selected going last at every step");
    expect(chat).toContain(`the user adds them with "${t("canvas.contextMenu.addToAgent")}"`);
    expect(renderProductGuide()).not.toMatch(/at most 50 connections/);
    // Written out by hand, the numbers would stay behind when their sources change.
    expect(source).not.toMatch(/10,000|up to ten|at most 50/);
  });

  it("leaves generate off the menu of exactly the node types that do not generate", () => {
    const idle = CREATABLE.filter((type) => !canGenerate(type)).map(label);
    const menus = section("Node menus");
    for (const name of idle) expect(menus).toContain(name);
    expect(menus).toContain(`(not on ${idle.join(", ")})`);
    expect(menus).not.toMatch(/greyed on/);
  });

  it("says the send button is a dark square and when a message can go", () => {
    const chat = section("The chat panel");
    expect(chat).toMatch(/dark square button with an upward arrow/);
    expect(chat).toMatch(/only when the box has some words and every\s+attachment has finished uploading/);
    expect(chat).toMatch(/While a message\s+is on its way the box cannot be changed and a spinner stands in place of the button/);
    expect(chat).not.toMatch(/a Sources button/);
  });

  it("says each notification item has one of its two buttons, and the answer button leaves the page", () => {
    const top = section("The top bar");
    expect(top).toMatch(/An item someone is waiting on.*which leaves this page.*Any other item shows/s);
    expect(top).not.toMatch(/each item has/);
  });

  it("says a transfer waits for the other member to accept", () => {
    expect(section("The top bar")).toMatch(/Nothing changes until that member accepts: then they become the Owner and the user becomes an Editor/);
  });

  it("says a restored space comes back to the list, not as a tab", () => {
    expect(section("Spaces")).toMatch(/brings the space back into "[^"]+", not as a tab: open it from there/);
  });

  it("says which copies are prefixed and what a placed proposal node is called", () => {
    const filling = section("Filling a node");
    expect(filling).toMatch(/nodes copied along inside a group keep their names/);
    expect(filling).toMatch(/placed from a proposal card has the name the card showed/);
  });

  it("says a task changes nothing on the node and a failed reading leaves it as it was", () => {
    const filling = section("Filling a node");
    expect(filling).toMatch(/a running, failed or expired task changes nothing on the node/);
    expect(filling).toMatch(/leaves the node as it was, and a message on the node names the file it could not read/);
  });

  it("says files dropped on a node still make new nodes", () => {
    expect(section("Making nodes")).toMatch(/Files dropped on top of a node, or pasted while a node is selected, still make new nodes/);
  });

  it("offers Group only when every selected node is loose", () => {
    expect(section("Node menus")).toMatch(/only when, notes aside, every selected node is loose/);
    expect(section("Groups and undo")).toMatch(/One group or grouped node in the selection takes the offer away/);
    expect(section("Groups and undo")).toMatch(/making it bigger takes in the loose nodes whose centres end up inside/);
  });

  it("says when the undo keys work and what undo takes back", () => {
    const undo = section("Groups and undo");
    expect(undo).toMatch(/after pressing a button in this chat, click empty canvas first/);
    expect(undo).toMatch(/It does not take back what a generation or an upload put in a node/);
    expect(undo).toMatch(/Closing the space's tab clears its undo steps/);
  });

  it("says a slot holding a sound gets a border that stands out more, and removing a connection removes its mentions", () => {
    expect(section("Source slots")).toMatch(/holding a sound, or a video without a cover, keeps its icon and name and its border stands out more/);
    expect(section("Source slots")).not.toMatch(/coloured/);
    expect(section("Connections")).toMatch(/Removing a connection also removes every mention of that node from the prompt/);
  });

  it("says some models need a mention and cap how many", () => {
    const mentions = section("Mentions");
    expect(mentions).toMatch(/Some models need at least one connected node mentioned before they run/);
    expect(mentions).toMatch(/A mentioned text node sends its words as they are when the run starts/);
  });

  it("says brackets left in a prompt are sent", () => {
    expect(section("Proposal cards")).toMatch(/Square-bracket and brace marks left in a prompt are sent as they are/);
  });

  it("says what the read-only notice counts and what the leave prompt covers", () => {
    const wrong = section("When something is wrong");
    expect(wrong).toMatch(/every browser tab that has the space open counts, the user's own included/);
    // Collab writes annotations, so a Motion Space holds no edits the page waits for (inner#2291).
    expect(wrong).toMatch(/local Canvas or Document edits have not synced/);
    expect(wrong).toMatch(/background Space tabs of the current Project/);
    expect(wrong).toMatch(/connection banner's refresh button asks/);
    expect(wrong).toMatch(/browser's own refresh or tab close uses its native confirmation/);
    expect(wrong).toMatch(/With a document open, "[^"]+" also shows for a moment; nothing typed after it is saved/);
    // inner#1968: an active enterprise agreement caps storage too, and only a change to the agreement raises it.
    expect(wrong).toMatch(/on an enterprise agreement, whose storage only a change to the agreement raises/);
    expect(wrong).toMatch(/press Cmd\/Ctrl\+A twice, then Cmd\/Ctrl\+C, to copy it out before signing in again or reloading/);
    expect(wrong).toMatch(/as many open editing connections as the plan of the studio's admin allows \(where the deployment takes payments, their upgrade raises it, or on an enterprise agreement a change to the agreement\)/);
  });

  it("says where to sign out of other devices, and what those devices then show", () => {
    // inner#1548: the account menu is on the studio pages, which the coverage
    // test does not reach, so this pins the sentence directly.
    const wrong = section("When something is wrong");
    expect(wrong).toContain(`"${t("studio.topBar.logoutOthers")}"`);
    expect(wrong).toMatch(/account menu on the studio pages/);
    expect(wrong).toMatch(/every device except the one/);
  });

  it("says where credits are bought and that only the studio's admin assigns them", () => {
    const chat = section("The chat panel");
    expect(chat).toContain(`"${t("studio.topBar.credits")}" then "${t("credits.section.buy")}"`);
    expect(chat).toMatch(/only the studio's admin can assign them to this studio, so anyone else asks the admin/);
  });

  it("says a note's replies are posted with Save or Enter and deleting the note takes its replies", () => {
    const notes = section("Notes");
    expect(notes).toMatch(/or Enter posts it/);
    expect(notes).toMatch(/on the note itself removes the whole note with every reply/);
  });

  it("says nodes and notes are moved by dragging", () => {
    expect(section("Moving around the canvas")).toMatch(/Drag a node, a group or a note to move it/);
  });

  it("says the camera switch starts off and gates the wheels", () => {
    expect(section("Inside the generation panel")).toMatch(/the wheels only apply while the switch reads/);
  });

  it("puts the camera in the picture panel's settings popover, not on the bottom row (#2254)", () => {
    const panel = section("Inside the generation panel");
    expect(panel).not.toMatch(/camera icon/);
    expect(panel).toContain(`a row named ${'"'}${t("canvas.generatePanel.camera")}${'"'}`);
  });
});

// inner#888 §7.8, §9: the node shows no task state, the task row's buttons
// changed, and the node menu gained a Tools submenu. The guide is what the
// agent tells the user, so each of these has to be true there too.
describe("mini-tools and the task rows", () => {
  it("quotes none of the controls that left the screen", () => {
    const ids = messageIds();
    for (const gone of ["canvas.task.action.replace", "canvas.task.someFailed", "canvas.task.view"]) {
      expect(ids).not.toContain(gone);
    }
    expect(renderProductGuide()).not.toMatch(/red border/i);
  });

  it("says a node shows no task state and points to the column beside it", () => {
    expect(section("Generating")).toMatch(/node itself shows no task state/i);
  });

  it("names every tool by the label its menu row shows, under the Tools row", () => {
    const tools = section("Mini-tools");
    expect(tools).toContain(`"${t("canvas.nodeMenu.tools")}"`);
    for (const tool of MINI_TOOLS.filter((one) => one.retired !== true)) {
      expect(tools).toContain(`"${t(tool.labelKey)}"`);
    }
  });

  it("names the join tools for video and sound among the tools (inner#1825)", () => {
    const tools = section("Mini-tools");
    for (const id of ["video.join", "audio.join"]) {
      const tool = MINI_TOOLS.find((one) => one.id === id);
      expect(tool, id).toBeDefined();
      expect(tools).toContain(`"${t(tool?.labelKey ?? "")}": ${tool?.guide ?? ""}`);
    }
  });

  // Each tool says what it is for, so the agent can match a need to a tool.
  it("says what every tool is for, next to its name", () => {
    const tools = section("Mini-tools");
    for (const tool of MINI_TOOLS.filter((one) => one.retired !== true)) {
      expect(tools).toContain(`"${t(tool.labelKey)}": ${tool.guide}`);
    }
  });

  // The cost sentence points at the marks in the list instead of naming the
  // tools, so only the mark says which tools are billed by run time.
  it("marks exactly the tools run in the media container as billed by run time", () => {
    const tools = section("Mini-tools");
    expect(tools).toMatch(/the tools marked \(billed by how long it runs\) in this section's list are billed that way/);
    for (const tool of MINI_TOOLS) {
      const line = `"${t(tool.labelKey)}": ${tool.guide} (billed by how long it runs).`;
      expect(tools.includes(line), tool.id).toBe(tool.run.kind === "container");
    }
  });

  // The crop box is clamped to the picture (NodeCropLayer). Read as "a size in
  // pixels" alone, the Agent told a user to crop a 500-wide picture to 2100
  // wide (#1366).
  it("says a crop's size is the box inside the picture and never makes it larger", () => {
    expect(section("Mini-tools")).toMatch(/the size is the box's, inside the picture, so a crop never makes the picture larger/i);
  });

  // The canvas moves by itself on these two presses; the user may ask why.
  it("says the canvas zooms in when Adjust opens and moves to show what a press built", () => {
    const tools = section("Mini-tools");
    expect(tools).toMatch(/opening it zooms the canvas in until the node and its panel fill the view/i);
    expect(tools).toMatch(/not already in view, the canvas slides to show them, with the source too when both fit at the current zoom, and zooms out only when the new nodes alone do not fit/i);
    expect(renderProductGuide()).toMatch(/text node connected to it \(the canvas slides to show it when it lands out of view/i);
  });

  // A hidden bar and a button that works only while held are the two things a user would ask about.
  it("says an open Adjust shows its result, hides the play bar and compares while held", () => {
    const tools = section("Mini-tools");
    expect(tools).toMatch(/the node shows the result as the sliders move, on a video while it plays too/i);
    expect(tools).toMatch(/its play bar shows only while the pointer is on the picture/i);
    expect(tools).toMatch(/holding "Compare" next to it shows the picture as it was until you let go/i);
    expect(tools).toMatch(/a video in HDR comes out of an adjust as an ordinary SDR one/i);
  });

  it("says what each task row offers, View opening history at that result", () => {
    const generating = section("Generating");
    expect(generating).toContain(`"${t("canvas.task.action.finish")}"`);
    expect(generating).toContain(`"${t("canvas.task.action.view")}"`);
    expect(generating).toMatch(/opens the node's history at that result/i);
  });
});

/**
 * The paste rules the web examples show, each id with the guide's sentence
 * written beside it, read from the example file's source.
 * @returns Each id and its sentence, in the file's order.
 */
function pasteExamples(): { id: string; sentence: string }[] {
  const file = webSource("spaces/document/__tests__/document-paste-guide.test.ts");
  return [...file.matchAll(/id: '([^']+)',\s*sentence: '((?:[^'\\]|\\.)*)'/g)].map(([, id, sentence]) => ({
    id: id!,
    sentence: sentence!.replace(/\\(.)/g, "$1"),
  }));
}

describe("where pasted content lands in the document", () => {
  it("states each rule exactly as its web example writes it beside the paste that shows it", () => {
    const examples = pasteExamples();
    expect(examples.length).toBeGreaterThan(0);
    expect(runWithLocale("en", () => documentPasteRules())).toEqual(examples);
  });

  it("puts every rule in the document section", () => {
    const document = section("Document spaces");
    for (const { sentence } of runWithLocale("en", () => documentPasteRules())) expect(document).toContain(sentence);
  });
});

// inner#1844: one full-screen view, opened from the top-right corner of a
// node, of a hover preview and from a document's row of icons.
describe("product guide: full screen", () => {
  it("says where full screen opens and how it closes", () => {
    const text = renderProductGuide();
    expect(text).toMatch(/Hovering a picture or video node shows a full-screen button/);
    expect(text).toMatch(/large preview that pops up on hovering a small picture or video[^.]*same button at its top-right corner/);
    expect(text).toContain(`"${t("common.mediaViewer.fullscreen")}" (two arrows pointing out to opposite corners, pictures and videos`);
    expect(text).toMatch(/an X at the top right of the screen closes it/);
    expect(text).toMatch(/row of icons over a picture or video holds only full screen/);
    expect(text).not.toMatch(/full-screen controls/);
    expect(text).not.toMatch(/play, seek and fullscreen/);
  });
});

// frames-split §7.19: a video tool run is rerun only as a whole, from its panel; no row offers to retry part of it.
describe("a video tool's ended task row (frames-split §7.19)", () => {
  beforeAll(() => { loadLocales(); });
  it("says a video tool's failed, cancelled or expired row offers only Clear and the tool runs again from its panel", () => {
    const text = renderProductGuide();
    expect(text).toContain(`a video tool's failed row (including one that says "${t("canvas.task.failure.cancelled")}") or expired row offers only "${t("canvas.task.action.clear")}"; run the tool again from its panel`);
    expect(text).not.toMatch(/was not retried already|a retried result runs again/);
  });
  it("still offers Retry for an upload still at hand", () => {
    expect(renderProductGuide()).toContain(`offers "${t("canvas.task.action.retry")}" for an upload still at hand`);
  });
});

describe("Motion Spaces and the Timeline's web animations (#1490)", () => {
  /**
   * A message as the guide quotes it.
   * @param key - The catalog key.
   * @returns It between double quotes.
   */
  const q = (key: string): string => `"${t(key)}"`;

  it("describes the Motion Space with its three entry buttons and what each opens", () => {
    const motion = section("Motion spaces");
    for (const key of ["spaces.webAnimation.executions", "spaces.webAnimation.annotations", "spaces.webAnimation.new"]) {
      expect(t(key), key).not.toBe(key);
      expect(motion, key).toContain(q(key));
    }
  });

  it("says how a result is modified, exported to video and put on a canvas", () => {
    const motion = section("Motion spaces");
    for (const key of ["spaces.webAnimation.modify", "spaces.webAnimation.export", "spaces.webAnimation.viewVideo", "spaces.webAnimation.placeOnCanvas"]) {
      expect(t(key), key).not.toBe(key);
      expect(motion, key).toContain(q(key));
    }
  });

  it("says how an annotation is added at the playhead and found again", () => {
    const motion = section("Motion spaces");
    expect(t("spaces.webAnimation.addAnnotation")).not.toBe("spaces.webAnimation.addAnnotation");
    expect(motion).toContain(q("spaces.webAnimation.addAnnotation"));
  });

  it("says an annotation being sent shows in its card and in the panel, and a reply in its card alone (inner#2291)", () => {
    const sending = section("Motion spaces").split(/(?<=\.)\s/).filter((sentence) => sentence.includes(q("annotationSend.sending"))).join(" ");
    expect(sending).toMatch(/\bannotation\b[^.;]*\bcard\b[^.;]*\bpanel\b/);
    expect(sending).toMatch(/\brepl(?:y|ies)\b[^.;]*\bcard\b/);
    // No words about a reply reach the panel before they turn to the annotation.
    expect(sending).not.toMatch(/\brepl(?:y|ies)\b(?:(?!\bannotation\b)[^.;])*\bpanel\b/);
  });

  it("has the Timeline add web animations from the Project's results, with no way to make one while the web offers no Motion (inner#2246)", () => {
    expect(webSource("spaces/motion-offered.ts")).toContain("return false;");
    const timeline = section("Timeline spaces");
    expect(timeline).toContain(q("timeline.webAnimation.add"));
    expect(timeline).not.toContain(q("timeline.webAnimation.goMake"));
    expect(timeline).not.toContain(q("timeline.webAnimation.dialog.execute"));
    expect(timeline).not.toContain(q("spaces.webAnimation.executions"));
  });

  it("lists four Space type cards with no Motion while the web offers no Motion, as the picker shows them (inner#2246)", () => {
    expect(webSource("spaces/motion-offered.ts")).toContain("return false;");
    expect(webSource("spaces/SpaceKindPicker.tsx")).toContain("return card.type !== 'web_animation' || isMotionOffered();");
    const spaces = section("Spaces");
    expect(spaces).toContain("The four cards show");
    expect(spaces).not.toContain(q("spaces.kind.webAnimationSub"));
    expect(spaces).not.toMatch(new RegExp(`or ${q("spaces.kind.webAnimation")} card`));
  });

  it("names every Space type whose content the Agent cannot read, as the page decides it", () => {
    expect(SpaceTypeSchema.options.filter((type) => !spaceContentReadable(type))).toEqual(["3d", "web_animation"]);
    expect(renderProductGuide()).toContain("A Motion Space's content cannot be read, and the Agent is told so; a 3D Space's only a local Agent reads");
    expect(renderProductGuide()).not.toMatch(/Timeline's[^.]*content cannot be read/);
  });

  it("says the Agent reads a Timeline, whole or a span of seconds, and is told the playhead and the selected clip (inner#1451)", () => {
    const guide = renderProductGuide();
    expect(guide).toMatch(/Agent needs what[^.]*a Timeline holds, it reads it itself/);
    expect(guide).toMatch(/span of seconds|range of seconds/);
    expect(guide).toMatch(/playhead/);
    expect(guide).toMatch(/selected clip/);
  });

  it("offers Open in Motion only where the Timeline shows it: when the Project has a Motion Space (inner#2246)", () => {
    expect(webSource("spaces/motion-offered.ts")).toContain("return false;");
    expect(webSource("spaces/timeline/TimelineSpace.tsx")).toContain("const canOpenInMotion = hasMotionSpace || (!readOnly && isMotionOffered());");
    expect(section("Timeline spaces")).toContain(`offers ${q("timeline.webAnimation.openInMotion")} when the Project has a Motion Space`);
  });

  it("names the canvas menu item that opens a video's source animation", () => {
    expect(renderProductGuide()).toContain(q("canvas.nodeMenu.openSourceAnimation"));
  });
});

describe("what the guide says about the Agent reading Spaces (inner#2258)", () => {
  it("describes no switch for the current Space and no card asking to look at Spaces", () => {
    const guide = renderProductGuide();

    expect(guide).not.toContain("Right of that plus sign, a chip");
    expect(guide).not.toContain("The Agent reads this Space");
    expect(guide).not.toContain("Agent wants to look at");
    expect(guide).not.toMatch(/nothing is read until it is pressed/i);
  });

  it("says each message names the current Space and the nodes selected on a canvas", () => {
    const guide = renderProductGuide();

    expect(guide).toMatch(/current Space/);
    expect(guide).toMatch(/selected/i);
  });
});

describe("the lip-sync and transition tools in the guide (inner#2384)", () => {
  it("names the duration modes and the cut transition as the screen does", () => {
    const guide = runWithLocale("zh-CN", () => renderProductGuide());
    for (const mode of ["cut_off", "silence", "loop", "bounce", "remap"]) {
      expect(guide).toContain(runWithLocale("zh-CN", () => t(`canvas.miniTool.video.lip-sync.syncMode.${mode}`)));
    }
    expect(guide).not.toMatch(/Cut off|Silence, Loop|but Cut|only Cut|into Cut|Person N/);
  });
});


describe("controls the guide names, in the user's language (inner#2384)", () => {
  it("writes no control the screen labels from the catalog as a literal English name", () => {
    const guide = runWithLocale("zh-CN", () => renderProductGuide());
    const english = [
      "Erase takes", "from History", "Film styles", "Static shot", "- Shots,", "the Shots row", "Start and End", "Retry",
      "Current requires", "why Current", "Track selection", "(Audio once", "generations Run", "After Run", "by Run",
      "press of Run", "New Space", "New Project", "reopen Properties",
      "only Run waits", "and Run stay", "holds Run back", "Run stays unavailable", "and Run says", "called Part", "named Canvas",
      "the arrow button waits", "and the arrow button stay", "holds the arrow button back", "The arrow button stays", "and the arrow button says",
      "Project instructions",
    ];
    expect(english.filter((name) => guide.includes(name))).toEqual([]);
  });

  it("calls the run button one way and gives the section index no English control name (inner#2384 round 11)", () => {
    const guide = runWithLocale("zh-CN", () => renderProductGuide());
    expect(guide.match(/\bthe arrow\b(?! keys| in front)|\bthe arrow button\b|\bround upward-arrow button\b|\bits round button\b/gi) ?? []).toEqual([]);
    expect(productGuide.description).not.toMatch(/such as Upscale/);
  });
});

describe("drafts in the guide follow the catalog (inner#2425)", () => {
  /**
   * The guide's sentence about the draft switch.
   * @returns It.
   */
  const draftLine = (): string => section("Inside the generation panel").split("\n- ").find((line) => line.includes(t("canvas.generatePanel.draftFinal.title"))) ?? "";

  it("names every model with a draft switch, Kling 4.5 Preview beside Seedance 2.5", () => {
    expect(draftLine()).toMatch(/Seedance 2\.5/);
    expect(draftLine()).toMatch(/Kling 4\.5 Preview/);
  });

  it("gives each final its own resolutions: 1080p or 4K for Seedance 2.5, 1080p for Kling 4.5 Preview", () => {
    expect(draftLine()).toMatch(/Seedance 2\.5[^.;]*1080p or 4K/);
    expect(draftLine()).toMatch(/Kling 4\.5 Preview[^.;]*1080p(?! or)/);
  });
});

describe("the tools whose one node takes every result in the guide (inner#2467)", () => {
  it("says their pictures are one entry of the node's history, and restoring it brings back all of them", () => {
    const line = section("Node menus").split("\n- ").find((each) => each.startsWith(`"${t("canvas.nodeMenu.history")}"`)) ?? "";
    for (const id of ["layers", "series"]) expect(line).toContain(`"${t(`canvas.miniTool.image.${id}.label`)}"`);
    expect(line).toMatch(/one entry/);
    expect(line).toMatch(/brings back all of them/);
  });

  it("quotes the split button with a number only where it says the number is the count of results", () => {
    const quote = `"${t("canvas.resultStrip.split", { count: 2 })}"`;
    expect(section("Generating")).toContain(`${quote} with that number`);
    expect(section("Mini-tools")).not.toContain(quote);
    expect(section("Mini-tools")).toMatch(/see the Generating section/);
  });
});

describe("the arrows in the chat box in the guide (inner#1568)", () => {
  it("says what the arrows bring back, how far, and that nothing goes until it is sent", () => {
    const text = section("The chat panel");
    expect(text).toContain(`up to the last ${String(getAgentConfig().composer_history_max_messages)}`);
    expect(text).toContain("the up arrow key");
    expect(text).toContain("the down arrow key");
  });
});

describe("what the guide says about a reached plan limit (inner#1040)", () => {
  /** The guide's two passages on it: a full storage, and a Project with no seat left. */
  const passages = (): [string, string][] => {
    const lines = renderProductGuide().split("\n");
    const storage = lines.find((line) => line.includes(`A dialog titled "${t("membership.limit.storage")}"`)) ?? "";
    const share = lines.find((line) => line.includes(t("share.pendingTitle"))) ?? "";
    return [["storage", storage], ["seats", share.slice(share.indexOf("When the project already has as many collaborators"), share.indexOf("Next is a question-mark icon"))]];
  };

  it("offers a step only where memberships are sold, and names each person's", () => {
    for (const [name, text] of passages()) {
      const [fact, steps, ...rest] = text.split("Where the deployment takes payments");
      expect(rest, name).toEqual([]);
      expect(fact, name).not.toMatch(/upgrade|ask the|agreement/i);
      for (const id of ["membership.action.upgrade", "membership.contactSales", "membership.limit.remedyAskAdmin"]) expect(steps, `${name}: ${id}`).toContain(`"${t(id)}"`);
    }
  });

  it("says a full storage stops whatever would store a file, and what still goes in", () => {
    const storage = passages()[0]?.[1] ?? "";
    expect(storage).toContain("Anything that would store a new picture, video, sound or 3D file is refused with it, uploads and generations alike");
    // A text node's upload and a document's Open file read text in, so they open their picker all the same.
    expect(storage).toContain("opens instead of the file picker when a picture, video or sound node, media for a document, a 3D or Timeline space or an Agent's picture asks for a file");
    expect(storage).toContain("right after the user acts everywhere else, the chat box included, where the dialog says why and the chip says only \"Upload failed\".");
    expect(storage).toContain(
      "What runs without the user pressing anything opens no dialog and says it where it reports: a proposal's step that waited for another on its node, and whatever the Agent stores itself in the Agent's reply, be it a picture to save, a picture its search found and it wants to look at, or a long video or sound behind a link.",
    );
    expect(section("The chat panel").replace(/\s+/g, " ")).toContain(
      'shows a red mark and says why, or only "Upload failed" for anything else that stopped the upload, a lost connection or a full storage among them;',
    );
    expect(storage).toContain("Text is still read in, a Word file's too, but the pictures in that file fail");
    expect(storage).toContain("already keeps takes no room");
  });

  it("says what frees storage and what does not", () => {
    const fact = passages()[0]?.[1].split("Where the deployment takes payments")[0] ?? "";
    expect(fact).toContain("Deleting nodes or spaces, or archiving projects, frees none of it; the admin handing a team studio to someone else does");
    expect(fact).not.toContain("until there is room");
  });

  it("tells an invitation refused for the last seat from one refused for the person", () => {
    expect(passages()[1]?.[1]).toContain("If the last seat goes while the popover is open, pressing the button opens a dialog saying so, and those people stay ticked with nothing under their row");
  });
});

describe("where a local Agent can be made, as the deployment stands", () => {
  afterEach(() => initCore(process.env));

  it("says the desktop app is coming while its download is not offered", () => {
    expect(section("Local Agents")).toContain(t("localAgents.getClient.comingSoon"));
    expect(section("Local Agents")).not.toContain(t("localAgents.getClient.action"));
  });

  it("says where to get the desktop app once it is", () => {
    initCore({ ...process.env, DESKTOP_DOWNLOAD_URL: "https://example.com/download/" });
    expect(section("Local Agents")).toContain(t("localAgents.getClient.action"));
    expect(section("Local Agents")).not.toContain(t("localAgents.getClient.comingSoon"));
  });
});
