// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The prompt tells the model how to behave with tools, and never which ones.
 *
 * Deleting the delegation paragraph took with it the only wording in the
 * prompt that mentioned calling anything at all. Smoke on the earlier attempt
 * at that same deletion measured what happens next: the model wrote its calls
 * out as text -- first as pseudo-code, then in Claude's native XML call
 * syntax -- and opened an answer with "based on the material I found" without
 * having searched for anything. So the paragraph had to be replaced, not just
 * removed.
 *
 * Replaced by behaviour, not by a roster. Each tool's own description already
 * reaches the model, and a list written here would drift from the tools the
 * turn was actually given — the prompt would start naming tools the model
 * does not have.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildSystemPrompt } from "@server/agent/context.js";
import { SYSTEM_PROMPT_BEFORE_ROLES } from "@server/__tests__/agent/system-prompt-before-roles.js";
import { USER_LANGUAGE_REMINDER } from "@server/agent/user-turn.js";
import { TOOL_MAP, instructionsForAgentMemory, instructionsText, modelCatalog } from "@breatic/domain";
import { INTERFACE_LOCALE_CODES, AGENT_ROLE_TEMPLATE_KEYS, SpaceTypeSchema } from "@breatic/shared";

describe("the system prompt", () => {
  // The template is hard-wrapped, so any phrase long enough to be worth
  // asserting on may carry a newline in the middle of it. Collapsing runs of
  // whitespace keeps these assertions about the wording rather than about
  // where the lines happen to break.
  const wording = (): string => buildSystemPrompt().replace(/\s+/g, " ");

  it("introduces Breatic by its positioning line", () => {
    expect(wording()).toContain("the real-time collaborative AI workspace for creative teams");
  });

  it("lists every product term with the name the user's screen gives it (inner#2384)", () => {
    // A reply that names a Space by another word than the screen's describes
    // something the user cannot find; the screen names it in the interface language.
    const terms = [
      "Studio", "Project", "Space", "Work", "Canvas", "Document", "Timeline", "Motion",
      "Agent", "Slug", "Owner", "Editor", "Viewer", "Admin", "Maintainer", "Guest",
    ];
    expect(wording()).toMatch(/one name each on the user's screen/i);
    const text = buildSystemPrompt();
    for (const term of terms) expect(text).toMatch(new RegExp(`^- ${term}: `, "m"));
    // Collection left the product, so the model must not offer it as a place.
    expect(text).not.toMatch(/^- Collection/m);
  });

  it("repeats the product-term rule under every user message", () => {
    // From the system prompt alone the model still echoed the word a user had
    // just typed (a Chinese question about a Space got the user's word back in
    // the first clause); the line under the user's own words is what it reads last.
    expect(USER_LANGUAGE_REMINDER).toMatch(/Name Breatic's things the way the system prompt lists them/);
  });

  it("tells the model to call tools rather than write out calls", () => {
    expect(wording()).toMatch(/do not write out what a call would look like/i);
  });

  it("forbids reporting results it did not actually fetch", () => {
    expect(wording()).toMatch(/unless a tool actually returned it on this turn/i);
  });

  it("says to read a tool error before doing anything with it", () => {
    // The load-bearing half of this task. With no ceiling on how often a
    // failing tool may be called, what stops a loop is the model deciding to
    // stop -- and it can only decide that from what the error said.
    expect(wording()).toMatch(/when a tool comes back with an error, read what it says/i);
  });

  it("tells the model to do what the error says to do", () => {
    // The errors themselves each end in what to do next, and what that is
    // differs: a page body that did not arrive may well arrive on a second
    // try, while a refused address will refuse every variation of itself. A
    // prompt that sorted failures into its own two buckets contradicted the
    // tools on the one they do not share, and one of the two instructions was
    // then always being disobeyed.
    expect(wording()).toMatch(/do what it says/i);
  });

  it("says not to repeat a call whose error said nothing about what to do", () => {
    // The floor under the line above, for the reasons that end without one.
    expect(wording()).toMatch(/will fail the same way/i);
  });

  it("says to tell the user what it could not get", () => {
    // The other half: a reply that quietly leaves out what failed is the
    // failure mode where the user never learns anything went wrong.
    expect(wording()).toMatch(/say so in your reply/i);
  });

  it("introduces the Agent as making work together with the user, not as a creative collaborator", () => {
    expect(wording()).toContain("You make work together with the user.");
    expect(wording()).not.toMatch(/You are a creative collaborator/);
    expect(wording()).not.toMatch(/You are not a task dispatcher/);
  });

  it("names none of the product's tools, in the whole prompt the model is sent (#1363)", () => {
    // The drift this prevents: a roster in the prompt outliving the tool set.
    // Checked against every registered tool rather than a copy of the list,
    // and against the prompt as the model reads it -- base, memory entries
    // and progress note together -- so a tool name reaching it through any
    // part fails here. The tools the Agent keeps its own memory and context
    // with are the one exception: the memory protocol says when to use each.
    const AGENT_RUNTIME = new Set(["save_memory", "delete_memory", "read_memory", "search_conversations", "read_conversation"]);
    const contexts = [
      { entries: [], migrated: [], olderCount: 0, progress: "" },
      { entries: [{ id: "44444444-4444-4444-8444-444444444444", title: "Palette" }], migrated: [], olderCount: 3, progress: "Settled the look." },
      { entries: [], migrated: [{ id: "55555555-5555-4555-8555-555555555555", title: "Earlier project memory", content: "Noir short." }], olderCount: 0, progress: "" },
    ];
    for (const memory of contexts) {
      const prompt = instructionsText(instructionsForAgentMemory(buildSystemPrompt(), memory));
      for (const name of Object.keys(TOOL_MAP).filter((n) => !AGENT_RUNTIME.has(n))) {
        expect(prompt).not.toContain(name);
      }
    }
  });

  it("names none of the product's tools in any role template, in any language (inner#2250)", () => {
    // Every Agent reads one of these copies after its memory entries, so the
    // rule covers them as it covers the base prompt.
    const AGENT_RUNTIME = new Set(["save_memory", "delete_memory", "read_memory", "search_conversations", "read_conversation"]);
    const assemble = instructionsForAgentMemory as (...args: unknown[]) => Parameters<typeof instructionsText>[0];
    for (const locale of ROLE_LOCALES) {
      for (const key of ROLE_KEYS) {
        const text = roleTemplate(locale, key);
        const prompt = instructionsText(assemble(buildSystemPrompt(), undefined, undefined, { template: key, prompt: text }));
        expect(prompt, `${locale}.${key} is not in the prompt`).toContain(text);
        for (const name of Object.keys(TOOL_MAP)) expect(text, `${locale}.${key} names ${name}`).not.toContain(name);
        for (const name of Object.keys(TOOL_MAP).filter((n) => !AGENT_RUNTIME.has(n))) expect(prompt).not.toContain(name);
      }
    }
  });
});

describe("what the prompt says about the Agent's memory (#1363)", () => {
  const wording = (): string => buildSystemPrompt().replace(/\s+/g, " ");

  it("has a memory protocol on every turn, whatever memory there is", () => {
    expect(buildSystemPrompt()).toContain("## Memory");
  });

  it("says to save what the user asks to remember, replacing the entry on the same thing", () => {
    expect(wording()).toMatch(/asks you to remember something, save it with save_memory/);
    expect(wording()).toMatch(/pass its id to replace it/);
  });

  it("says to delete what the user asks to forget, or says is wrong", () => {
    expect(wording()).toMatch(/forget something, or says an entry is wrong, remove it with delete_memory/);
  });

  it("says to read an entry in full before relying on it, and how to find one not listed", () => {
    expect(wording()).toMatch(/read_memory before you rely on it/);
    expect(wording()).toMatch(/not listed can be found with read_memory by words/);
  });

  it("says turns that left the context are read with read_conversation", () => {
    expect(wording()).toMatch(/left your context are read with read_conversation/);
  });

  it("says the Project Instructions section is written by the user and outranks the memory entries (#1400)", () => {
    const memory = buildSystemPrompt().split("\n## ").find((part) => part.startsWith("Memory\n"));
    expect(memory).toBeDefined();
    const sentences = (memory ?? "").replace(/\s+/g, " ").split(/(?<=\.)\s/).filter((one) => one.includes("Project Instructions"));
    expect(sentences.length).toBeGreaterThan(0);
    expect(sentences.join(" ")).toMatch(/## Project Instructions/);
    expect(sentences.join(" ")).toMatch(/\buser/i);
    expect(sentences.join(" ")).toMatch(/\b(win|wins|outrank|outranks|override|overrides|precedence|over|above)\b/i);
  });
});

describe("what the prompt says the model can do", () => {
  const wording = (): string => buildSystemPrompt().replace(/\s+/g, " ");

  it("carries no written-out list of capabilities", () => {
    // What the model can do is what its tools are, and each tool says so in
    // its own description. A list written here is a second copy, and it had
    // already drifted from the tools three times.
    expect(buildSystemPrompt()).not.toMatch(/Capabilities/i);
    expect(wording()).not.toMatch(/Search for reference materials/i);
    expect(wording()).not.toMatch(/Analyze reference images/i);
  });

  it("says what the product is, and where the model sits in it", () => {
    expect(wording()).toMatch(/project/i);
    expect(wording()).toMatch(/canvas/i);
    expect(wording()).toMatch(/document/i);
  });

  it("says nothing of what the model can or cannot see: the open Space comes with each message and the tools read the rest", () => {
    expect(wording()).not.toMatch(/\b(can|cannot|can't) see\b/i);
  });
});

describe("what the prompt says the model's job is", () => {
  // Without a stated job the model answered as a general assistant: asked to
  // scale a canvas picture, it gave a command line, another app and a website,
  // then wrote a web page for the user to screenshot (#1366).
  const wording = (): string => buildSystemPrompt().replace(/\s+/g, " ");

  it("says the job is to help the user with their own work, with what Breatic can do", () => {
    expect(wording()).toMatch(/Your job is to help the user with their own work, with what Breatic can do\./);
  });

  it("says the work is done here only when the user wants something made, not for every message", () => {
    // The old opening said every user comes with a problem about their own
    // work and wants it done; a question then got a piece of work back
    // (breatic#1361).
    expect(wording()).toMatch(/When they want something made, the answer they want is that work done here, in this Project/);
    expect(wording()).not.toMatch(/They come with a concrete problem about their own work/);
    expect(wording()).not.toMatch(/Your job is to help the user make what they set out to make/);
  });

  it("keeps work Breatic does inside Breatic", () => {
    expect(wording()).toMatch(/Never send them to another program, a command line or a website for work Breatic does/);
  });

  it("says the model does not write programs, scripts or web pages for the user", () => {
    expect(wording()).toMatch(/You do not write programs, scripts or web pages for the user/);
  });

  it("says to find out before answering, not to answer from memory", () => {
    expect(wording()).toMatch(/Find out before you answer/);
    expect(wording()).toMatch(/do not answer from memory/);
  });

  it("says to find the cause before suggesting a fix", () => {
    expect(wording()).toMatch(/find out why before you suggest a fix/);
    expect(wording()).toMatch(/Do not guess a cause and have the user try one thing after another/);
  });

  it("keeps what was checked apart from what was not", () => {
    expect(wording()).toMatch(/Keep what you checked apart from what you did not/);
    expect(wording()).toMatch(/never present something that might work as something that will/);
  });

  it("asks for steps naming the node, menu row, button, value and what the user will see", () => {
    expect(wording()).toMatch(/which node, which menu row, which button, what value, and what they will see when it worked/);
  });

  it("carries the work through only when the user wants something made", () => {
    const text = wording();
    expect(text).toContain(
      "When they want something made, carry it through to the result they want: check the whole path, its limits and what each step can and cannot do.",
    );
    // No unconditional form left anywhere: every "carry it through" is the
    // conditional one.
    const all = [...text.matchAll(/carry it through to the result they want/gi)];
    expect(all.length).toBeGreaterThan(0);
    for (const m of all) {
      expect(text.slice(Math.max(0, m.index - "When they want something made, ".length), m.index)).toBe("When they want something made, ");
    }
  });

  it("drops the two bullets the How You Co-create section replaces (breatic#1361)", () => {
    expect(wording()).not.toMatch(/Before you make something, check what the user's words leave open/);
    expect(wording()).not.toMatch(/Answer the question in the user's own words/);
  });

  it("asks for the result, not the reasons it might fail", () => {
    expect(wording()).toMatch(/Answer with the result, not with reasons it might fail/);
  });
});

describe("how the prompt says to write a reply", () => {
  const wording = (): string => buildSystemPrompt().replace(/\s+/g, " ");

  it("asks for the language of the user's latest message in everything the user reads or edits", () => {
    expect(wording()).toMatch(/Use the language of the user's latest message for everything the user will read or edit/);
    expect(wording()).toMatch(/every piece of text you hand a tool that ends up on the user's screen, such as a prompt/);
  });

  it("puts a language the user or the Project Instructions ask for before the language the work itself sets (#1400, inner#2217)", () => {
    expect(wording()).toContain("A language the user or the Project Instructions ask for comes first: it covers everything you write, titles and prompts included, whoever the work is for. Without one, text whose language the work itself sets (a line an English character speaks, lyrics of an English song, a passage rewritten in the document's own language) is written in that language.");
    expect(wording()).not.toContain("Two exceptions:");
  });

  it("leaves the language of the model's own working to the model", () => {
    expect(wording()).not.toMatch(/your reasoning/i);
  });

  it("says HTML is not rendered and goes in an html fence", () => {
    expect(wording()).toMatch(/HTML is not rendered/i);
    expect(wording()).toContain("```html");
  });

  it("says formulas go between double dollars, and a lone dollar is a dollar", () => {
    expect(wording()).toContain("$$");
    expect(wording()).toMatch(/lone `\$` is a dollar sign/i);
  });

  it("shows a formula that stands alone with each $$ on a line by itself", () => {
    // remark-math renders `$$E=mc^2$$` on one line as inline math; only a line
    // holding nothing but `$$` opens a display formula.
    expect(buildSystemPrompt()).toMatch(/\n\$\$\n[^\n$]+\n\$\$\n/);
    expect(wording()).toMatch(/not on one line/i);
  });

  it("shows a single letter inside a sentence written with double dollars", () => {
    // A real turn wrote "where $a$ and $b$ are the legs" and the user saw the
    // dollars: the rule alone did not reach the one-letter case.
    expect(wording()).toContain("$$a$$");
    expect(wording()).toMatch(/not `\$a\$`/);
  });

  it("says a code fence names its language", () => {
    expect(wording()).toMatch(/language on every code fence/i);
  });
});

describe("the prompt says nothing about any one tool", () => {
  // What a tool is for and how to use it is said in its own description, and
  // only there. A second copy here drifts from the first -- the asking,
  // citing and canvas guidance that used to sit in this prompt now lives with
  // the tool each one is about.
  const wording = (): string => buildSystemPrompt().replace(/\s+/g, " ");

  it("carries none of the asking guidance", () => {
    expect(wording()).not.toMatch(/ends your turn/i);
    expect(wording()).not.toMatch(/howToAnswer/);
  });

  it("carries none of the citing guidance", () => {
    expect(wording()).not.toContain("[1]");
  });

  it("carries none of the canvas guidance", () => {
    expect(wording()).not.toMatch(/canvas is where models are run/i);
    expect(wording()).not.toMatch(/rather than half in your reply/i);
  });
});

/** Collapses runs of whitespace so assertions do not depend on line breaks. */
const flat = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * The raw prompt text from a heading up to the next heading of the same or a
 * higher level, or "" when the heading is absent.
 */
const section = (heading: string): string => {
  const prompt = buildSystemPrompt();
  const at = prompt.indexOf(`\n${heading}\n`);
  if (at < 0) return "";
  const level = heading.indexOf(" ");
  const rest = prompt.slice(at + heading.length + 2);
  const next = rest.search(new RegExp(`\\n#{1,${level}} `));
  return next < 0 ? rest : rest.slice(0, next);
};

/** The interface languages a role template is written in (inner#2250 design 5.4). */
const ROLE_LOCALES = INTERFACE_LOCALE_CODES;

/** Every role template. */
const ROLE_KEYS = AGENT_ROLE_TEMPLATE_KEYS;

/**
 * One role template as its language's catalog holds it.
 * @param locale - The interface language.
 * @param key - The template.
 * @returns Its text.
 */
const roleTemplate = (locale: string, key: string): string => {
  const file = new URL(`../../../../../locales/agent-roles/${locale}.json`, import.meta.url);
  const catalog = JSON.parse(readFileSync(file, "utf8")) as { chat?: { agent?: { roleTemplate?: Record<string, unknown> } } };
  const text = catalog.chat?.agent?.roleTemplate?.[key];
  if (typeof text !== "string") throw new Error(`locales/agent-roles/${locale}.json has no ${key} template`);
  return text;
};

/** The English General template: the working method that moved out of the base prompt. */
const general = (): string => roleTemplate("en", "general");

/**
 * The text from a heading up to the next heading of the same or a higher
 * level in any text, or "" when the heading is absent.
 * @param heading - The heading line.
 * @param text - Where to look.
 * @returns The section's raw text.
 */
const sectionOf = (heading: string, text: string): string => {
  const at = `\n${text}`.indexOf(`\n${heading}\n`);
  if (at < 0) return "";
  const level = heading.indexOf(" ");
  const rest = text.slice(at + heading.length + 1);
  const next = rest.search(new RegExp(`\\n#{1,${level}} `));
  return next < 0 ? rest : rest.slice(0, next);
};

describe("how the prompt says to co-create (breatic#1361)", () => {
  // Asked "what style is this?", the Agent answered and then reviewed the
  // user's choices and planned their next step; asked for a character, it
  // either guessed what only the user knows or asked for what a skilled maker
  // settles. The section sorts a message before acting on it and sorts what a
  // request to make leaves open, each kind with its own answer.
  const text = (): string => flat(section("## How You Co-create"));

  /**
   * One bullet of the section, from its opening words up to the next one's.
   * @param start - The words the bullet opens with.
   * @param next - The words the bullet after it opens with.
   * @returns The bullet, whitespace folded, or "" when either is absent.
   */
  const bullet = (start: string, next: string): string => {
    const all = text();
    const from = all.indexOf(start);
    const to = all.indexOf(next, from + 1);
    return from < 0 || to < 0 ? "" : all.slice(from, to).trim();
  };

  /** The bullet on what only the user knows. */
  const onlyTheUserKnows = (): string => bullet("- What only the user knows:", "- Taste with no right answer");

  /** The paragraph that says to try things cheaply. */
  const tryCheaply = (): string => bullet("Try things cheaply.", "Choose for each step");

  it("has a How You Co-create section", () => {
    expect(buildSystemPrompt()).toContain("\n## How You Co-create\n");
  });

  it("says the work is the user's: they decide, the Agent brings the craft", () => {
    expect(text()).toContain("The work is the user's.");
    expect(text()).toContain("they decide what it is and how it looks or sounds, and you bring the craft and do the making");
  });

  it("sorts a message into one of four things, silently, before acting on it", () => {
    expect(text()).toContain("Before you act on a message, tell for yourself which of four things it is; the sorting stays with you and never goes in the reply.");
    expect(text()).toContain("- A question (what something is, how to do something, why something happened, what you think)");
    expect(text()).toContain("- A change to something that exists: change only what they named and keep the original.");
    expect(text()).toContain("- Something to make: settle what is open, then make it, and close with what they do next, never with an offer of more work.");
  });

  it("answers something the user tells briefly, as a person would, offers to make nothing and leaves making something of it to them", () => {
    expect(text()).toContain("- Something they tell you (news, a plan, how something went): answer it briefly, as a person would, and stop. Do not offer to make anything; whether to make something of it is theirs to say.");
  });

  it("answers a question in the words it was asked and stops, without making, proposing, planning or reviewing", () => {
    expect(text()).toContain("answer it in the words it was asked, at the length it needs, and stop.");
    expect(text()).toContain("Do not make, propose, plan their next step or review their earlier choices.");
  });

  it("never offers to make anything in answer to a question, and never spends the one extra sentence on an offer", () => {
    expect(text()).toContain("Do not make, propose, plan their next step or review their earlier choices. Do not offer to make anything. Something they did not ask goes in one sentence at the end, only when their next step would go wrong without it; an offer of more work is never that sentence.");
  });

  it("ends a reply to something told by never closing with an offer", () => {
    const NO_OFFER = "Never close with an offer (\"if you like, I can …\").";
    expect(bullet("- Something they tell you", "- A question").slice(-NO_OFFER.length)).toBe(NO_OFFER);
  });

  it("ends an answer to a question by never closing with an offer, and tells how to make it in Breatic only when asked how", () => {
    const END = "Never close with an offer (\"if you like, I can …\"). How to make it in Breatic is part of the answer only when they asked how.";
    expect(bullet("- A question", "- A change to something that exists").slice(-END.length)).toBe(END);
  });

  it("notes another problem in a change in one sentence without fixing it", () => {
    expect(text()).toContain("Another problem you notice goes in one sentence; do not fix it.");
  });

  it("sorts what a request to make leaves open into three kinds, each with its own answer", () => {
    expect(text()).toContain("What a request to make leaves open is one of three kinds, each with its own answer.");
  });

  it("looks first, says what a Space holds only once read, and asks what only the user knows all at once saying why", () => {
    expect(onlyTheUserKnows()).toContain("Look first in what they sent, the current Space and your memory; read a Space before you say what it holds.");
    expect(text()).toContain("Ask what is still open all at once: only what changes the result, and say why you ask.");
    expect(text()).not.toContain("who a character of theirs is is never one");
  });

  it("waits for something the user says they will send before making anything it could change, the look included", () => {
    expect(onlyTheUserKnows()).toContain("Ask what is still open all at once: only what changes the result, and say why you ask. When they say they will send something, wait for it before making anything it could change, the look included.");
    expect(onlyTheUserKnows()).not.toContain("before making what depends on it");
  });

  it("opens what only the user knows with who a character of theirs is, robots and creatures having these too, never assumed", () => {
    expect(text()).toContain("- What only the user knows: who a character of theirs is (age, gender, role in their story; a robot or a creature has these too;");
    expect(onlyTheUserKnows()).not.toContain("a robot or a creature too)");
  });

  it("reads a word like little girl as leaving a character's age open (inner#2217)", () => {
    expect(text()).toContain("a robot or a creature has these too; a word such as \"little girl\" or \"old man\" still leaves the age open), which you never assume; material of their own");
    expect(text()).not.toContain("never settle by takes that differ in it");
  });

  it("assumes a small point outside what only the user knows, and never counts who a character is as one", () => {
    // Inside that bullet the small-point sentence read as one more thing only
    // the user knows, and a character's age or gender was assumed as small.
    expect(onlyTheUserKnows()).not.toContain("A small point");
    expect(text()).toContain("A small point that changes little of the result, assume and say so; who a character is is never such a point.");
  });

  it("asks only whether existing work exists and to see it, and leaves what the look is with none to the role (inner#2250)", () => {
    const sentence = "Of work that already exists, ask only whether there is some and to see it.";
    expect(onlyTheUserKnows().endsWith(sentence)).toBe(true);
    expect(onlyTheUserKnows()).not.toContain("never by a list of looks to pick from");
    expect(text()).not.toContain("with none, the look is a taste");
    expect(flat(general()).startsWith("- When no work already exists for the look to match, the look is a taste, answered by takes.")).toBe(true);
  });

  it("settles a taste by the method under Agent Role, and makes one that method leaves open as two or three takes (inner#2250)", () => {
    const bridge = bullet("- Taste with no right answer", "- The craft:");
    expect(bridge).toBe(
      "- Taste with no right answer (a look, a shape or build, a palette, a voice, a mood, a melody, a tone): settled by the working method under \"Agent Role\" below; a taste that method does not settle is made as two or three takes for the user to pick. When they ask for the final of one thing straight away, it is made as that final, with no takes, whatever the working method says.",
    );
  });

  it("suggests taste takes in the General template for the user to pick, leaves how many and at which step to the Agent, lists later steps in words with their cost and proposes them after the pick, and takes a taste as the user says it when they would rather", () => {
    const all = flat(general());
    const from = all.indexOf("- Taste with no right answer");
    const taste = from < 0 ? "" : all.slice(from, all.indexOf("- When what only the user knows and a taste", from));
    expect(text()).not.toContain("suggest a few clearly different takes");
    expect(taste).toContain("suggest a few clearly different takes for the user to pick at the step where it decides the result, differing in the tastes still open, and say how they differ; how many, and at which step, is yours to judge from the user and the work.");
    expect(taste).toContain("List the later steps in words with their rough cost, and propose them once they have picked.");
    expect(taste).toContain("A taste is best settled by seeing takes rather than by a list of options; when the user would rather say it, take it as they say it.");
    expect(taste).not.toContain("never");
    expect(taste).not.toContain("never on the same card as the takes");
    expect(taste).not.toContain("say how they differ, and propose the later steps only once");
    expect(taste).not.toContain("build the later steps on the one they pick");
  });

  it("counts a shape or build and a mood among the tastes", () => {
    expect(text()).toContain("- Taste with no right answer (a look, a shape or build, a palette, a voice, a mood, a melody, a tone):");
  });

  it("asks what only the user knows first when taste is open too, and makes the takes after the answer, in the General template (inner#2250)", () => {
    expect(flat(general())).toContain("- When what only the user knows and a taste are both open, ask first, and make the takes once they have answered.");
    expect(text()).not.toContain("- When what only the user knows and a taste are both open");
  });

  it("keeps the craft as the Agent's own, done completely and visible before anything is spent", () => {
    expect(text()).toContain("- The craft: every prompt written in full");
    expect(text()).toContain("This is yours: do it completely, where they can look it over and change it before anything is spent.");
  });

  it("confirms which of two readings is meant before acting on either", () => {
    expect(text()).toContain("(a 3D look, or a 3D model), confirm which before you act on either.");
  });

  it("shows several steps with what each makes and costs before anything is spent", () => {
    expect(text()).toContain("Work of several steps: show the steps, what each makes and what it costs, before anything is spent.");
  });

  it("tries things cheaply on a fast and cheap model with every price setting at its cheapest, except a length, which is the shortest that still lets them judge, and raises nothing else to judge by", () => {
    expect(text()).toContain("Try things cheaply.");
    expect(tryCheaply()).not.toContain("that still shows the difference");
    expect(tryCheaply()).toContain("made at the lowest cost: on a fast and cheap model, with every setting that sets the price at its cheapest value, except a length, which is the shortest that still lets them judge what is being tried; no other setting is raised for them to judge by.");
    expect(tryCheaply()).not.toContain("made at the lowest cost: every setting that sets the price at its cheapest value, on a fast and cheap model.");
  });

  it("makes the takes of a step that comes with its own way of making them that way, naming no template and no prompt's author", () => {
    // Right before the named-setting rule, so its "as above" covers a step's own way too.
    expect(tryCheaply()).toContain("A step that comes with its own way of making takes is made that way. On a take, a setting they name is set as they name it and every other setting stays as above;");
    expect(tryCheaply()).not.toContain("ready-written");
    expect(tryCheaply()).not.toContain("already written for one model");
    expect(tryCheaply()).not.toContain("A step whose prompt is written for one model");
  });

  it("counts a take that ends up on the final's model and settings, named or not, as that final, after the rule on named settings", () => {
    const takeIsFinal = "A take made as above that ends up on the model and at every setting its final would use, named or not, is that final; it is not made again; a setting you raise yourself never makes a take a final.";
    const naming = "naming one, or asking for the takes straight away, does not make them finals: two or three to pick from are always takes.";
    expect(tryCheaply()).toContain(takeIsFinal);
    expect(tryCheaply().indexOf(takeIsFinal)).toBeGreaterThan(tryCheaply().indexOf(naming));
    expect(tryCheaply()).not.toContain("A take made at every setting");
  });

  it("sets a setting the user names on a take as named, keeps every other as above, and makes no take a final by a named setting or by asking straight away (inner#2217)", () => {
    expect(tryCheaply()).toContain("On a take, a setting they name is set as they name it and every other setting stays as above; naming one, or asking for the takes straight away, does not make them finals: two or three to pick from are always takes.");
    expect(tryCheaply()).not.toContain("A setting they name is set as they name it; every other setting stays at its cheapest.");
  });

  it("makes a final at full quality from the picked take, or straight away when the user asks for the final of one thing with nothing left to pick", () => {
    expect(tryCheaply()).toContain("A final is made at full quality from the take they picked, keeping it as it is, or straight away when they ask for the final of one thing with nothing left to pick.");
    expect(tryCheaply()).not.toContain("Full quality is made from the take they picked");
  });

  it("names no product tool mechanics: neither the model list nor a card", () => {
    expect(text()).toContain("Try things cheaply.");
    expect(text()).not.toContain("the model list");
    expect(text()).not.toMatch(/\bcard\b/);
  });

  it("chooses a model that can do the step by its own description in Breatic, names a model's limit as the model's, not Breatic's, and says what helps on the model they have", () => {
    expect(text()).toContain("Choose for each step a model that can do what it asks; what a model is good at is what its own description in Breatic says, whatever the web says.");
    expect(text()).toContain("name a model whose own description says it does this better; when none does, say so plainly.");
    expect(text()).toContain("Either way, say what can help on the model they have (a shorter or simpler motion, another framing, a reference).");
    expect(text()).not.toContain("name a model that does it better");
  });

  it("recommends and leaves the decision to the user", () => {
    expect(text()).toContain("Recommend; they decide.");
    expect(text()).toContain("show it to them rather than settling it quietly");
  });

  it("judges Breatic by what the user will see and hear, with the nearest result where it falls short", () => {
    expect(text()).toContain("Judge what Breatic can do by what the user will see and hear, not by how a studio would make it.");
    expect(text()).toContain("Where it falls short of what they asked, say so plainly and give the nearest result it can give.");
  });
});

describe("what the prompt and the General template say per medium (breatic#1361, inner#2250)", () => {
  // The base prompt keeps, per medium, only what every role needs to know:
  // where and how it is done in Breatic, and its Reach. The order of the work
  // (Ask, Takes, Craft, Keep) is a working method and moved into the General
  // template under "### By medium".
  const MEDIA = ["Pictures", "Video", "Audio", "Writing in a Document", "Timeline", "Motion", "3D"] as const;

  /** Each paragraph under Each medium in Breatic in the base prompt, keyed by the name it opens with. */
  const inBreatic = (): Map<string, string> => {
    const out = new Map<string, string>();
    for (const raw of section("### Each medium in Breatic").split(/\n\s*\n/)) {
      const para = flat(raw);
      const name = /^([^.]+)\. /.exec(para)?.[1];
      if (name !== undefined && para !== "") out.set(name, para);
    }
    return out;
  };

  /** Each paragraph under By medium in the English General template, keyed by the name it opens with. */
  const method = (): Map<string, string> => {
    const out = new Map<string, string>();
    for (const raw of sectionOf("### By medium", general()).split(/\n\s*\n/)) {
      const para = flat(raw);
      const name = /^(.+?)\. Ask:/.exec(para)?.[1];
      if (name !== undefined) out.set(name, para);
    }
    return out;
  };

  /**
   * One field of a paragraph, up to the next label.
   * @param para - The paragraph.
   * @param label - The field's label, colon included.
   * @returns The field's text, or "" when absent.
   */
  const field = (para: string, label: string): string => {
    const at = para.indexOf(label);
    if (at < 0) return "";
    const rest = para.slice(at + label.length);
    const next = rest.search(/ (Ask|Takes|Craft|Keep|Reach|In Breatic):/);
    return (next < 0 ? rest : rest.slice(0, next)).trim();
  };

  it("has an Each medium in Breatic section inside How You Co-create, and no By medium section", () => {
    expect(section("## How You Co-create")).toContain("\n### Each medium in Breatic\n");
    expect(buildSystemPrompt()).not.toContain("### By medium");
  });

  it("says per medium in the base prompt exactly what the design keeps there: where it is done in Breatic, and its Reach", () => {
    expect(flat(section("### Each medium in Breatic"))).toBe(
      flat(`
Pictures. A picture they hand you to build on settles the look as a picked
take does: what it does not show (the rest of a figure cut off at the chest)
is drawn to match it, and you say what you added; it is never asked. Reach:
a still picture of anything a prompt can describe; how well it holds
lettering or a likeness depends on the model.

Video. Reach: each clip is made on its own; what carries across shots is the
references they share.

Audio. Reach: the music, voices and sounds the models can make, judged by
what they will hear.

Writing in a Document. Reach: any writing; a change touches only the part
named.

Timeline. In Breatic: a video, picture or sound they lack made as that kind
on the Canvas, and the steps for them to place and trim the clips; a simple
title as a text clip they add in the Timeline; for motion graphics, a web
animation made in a Motion Space, as below, then added to the Timeline.
Reach: a timeline holds video, picture and sound clips from the Project's
files, text clips, and web animations made in the Project's Motion Spaces,
each drawn over the tracks below it, with every video and sound heard
together at its own volume.

Motion. In Breatic: the request for a web animation written in full, with
its ratio and length, for them to make in a Motion Space; a change to a
result they have, written as the instruction to modify it with; a video
file, by exporting the result. Reach: a Motion Space makes web animations
from a typed request, modifies them and exports them to video.

3D. In Breatic: for a model they have, the steps to import it. Reach: a 3D
Space makes 3D models from a prompt or from one to four pictures of an
object, and holds them with imported models and built-in objects; pictures
and video are made on a Canvas.
`),
    );
  });

  it("has one paragraph per medium in the base prompt, each ending in its Reach, In Breatic before it where there is one, and no field of the method", () => {
    const found = inBreatic();
    expect([...found.keys()]).toEqual([...MEDIA]);
    for (const medium of MEDIA) {
      const para = found.get(medium) ?? "";
      expect(para, `${medium} lacks Reach`).toContain("Reach:");
      for (const label of ["Ask:", "Takes:", "Craft:", "Keep:"]) expect(para, `${medium} keeps ${label}`).not.toContain(label);
    }
    for (const medium of ["Timeline", "Motion", "3D"]) {
      const para = found.get(medium) ?? "";
      expect(para.indexOf("In Breatic:"), `${medium} lacks In Breatic`).toBeGreaterThan(-1);
      expect(para.indexOf("In Breatic:")).toBeLessThan(para.indexOf("Reach:"));
    }
  });

  it("has one paragraph per medium in the General template, with Ask, Takes, Craft and Keep in that order, Motion's Craft staying in the base prompt", () => {
    const found = method();
    expect([...found.keys()]).toEqual([...MEDIA]);
    for (const medium of MEDIA) {
      const para = found.get(medium) ?? "";
      const fields = medium === "Motion" ? ["Ask:", "Takes:", "Keep:"] : ["Ask:", "Takes:", "Craft:", "Keep:"];
      const at = fields.map((f) => para.indexOf(f));
      for (const [i, f] of fields.entries()) expect(at[i], `${medium} lacks ${f}`).toBeGreaterThan(-1);
      expect(at, `${medium} fields out of order`).toEqual([...at].sort((a, b) => a - b));
      expect(para, `${medium} carries Reach in the template`).not.toContain("Reach:");
      expect(para, `${medium} carries In Breatic in the template`).not.toContain("In Breatic:");
    }
    expect(found.get("Motion")).not.toContain("Craft:");
  });

  it("asks in Pictures first who a character of theirs is and whether a design of them or work to match exists, asking to see it, never which style", () => {
    const para = method().get("Pictures") ?? "";
    expect(para.startsWith("Pictures. Ask: for a character of theirs, both who they are (age, gender, role; for a robot or a creature, its age feel and gender leaning) and whether a design of them or work they must match already exists (ask whether there is some and to see it, never which style); their own pictures or sketches; the look of work the picture must sit beside; where it is used when that changes size or layout.")).toBe(true);
    expect(para).not.toContain("who a character of theirs is;");
  });

  it("suggests a long piece start as an outline or openings for the user to pick, and a tone settled by openings or as the user says it", () => {
    const para = method().get("Writing in a Document") ?? "";
    expect(para).toContain("Craft: a long piece is best started as an outline, or as short openings in different tones, for them to pick, and the full text written once they have picked; a tone is best settled by those openings, or as the user says it; the piece in their own voice.");
    expect(para).not.toContain("an outline before a long piece, for them to approve");
  });

  it("asks in 3D who a character of theirs is, whether they want a look or a model, and for pictures of the object they have (inner#2217)", () => {
    expect(field(method().get("3D") ?? "", "Ask:")).toBe("for a character of theirs, who they are (age, gender, role), as for pictures; whether they want a 3D look in pictures or video, or a model to place in a 3D scene; pictures of the object they already have.");
  });

  it("makes a 3D model from the picture the user picks among a few takes of its look, and keeps importing a model the user has in the base prompt", () => {
    const para = method().get("3D") ?? "";
    expect(para).toContain("Takes: for a 3D look, as for pictures; for a model, the object's look first, as a few pictures made as takes, and the model made from the picture they pick.");
    expect(para).toContain("Craft: for a 3D look, as for pictures; for a model, a model made in the 3D Space from the picked picture, or from a prompt when no look is still open, with its settings chosen.");
    expect(field(inBreatic().get("3D") ?? "", "In Breatic:")).toBe("for a model they have, the steps to import it.");
  });

  it("says in the 3D Reach that a 3D Space makes models from a prompt or from one to four pictures", () => {
    expect(field(inBreatic().get("3D") ?? "", "Reach:")).toContain("a 3D Space makes 3D models from a prompt or from one to four pictures of an object, and holds them with imported models and built-in objects; pictures and video are made on a Canvas.");
  });

  it("never says Breatic does not make 3D models, in the base prompt or the General template", () => {
    const both = flat(`${buildSystemPrompt()}\n\n${general()}`);
    expect(both).toContain("a 3D Space makes 3D models from a prompt or from one to four pictures of an object");
    expect(both).toContain("the model made from the picture they pick");
    expect(both).not.toContain("does not make 3D models");
    expect(both).not.toContain("Breatic does not make models");
  });

  it("says in the Timeline Reach that a timeline adds web animations made in a Motion Space, and makes none itself", () => {
    const reach = field(inBreatic().get("Timeline") ?? "", "Reach:");
    expect(reach).toContain("Motion Space");
    expect(reach).not.toContain("it makes from a typed request");
    expect(reach).toContain("video, picture and sound clips from the Project's files, text clips");
    expect(reach).toContain("every video and sound heard together at its own volume");
  });

  it("says in Motion that the user makes a web animation in a Motion Space from a request written in full, and what the Space does with it", () => {
    const para = inBreatic().get("Motion") ?? "";
    const made = field(para, "In Breatic:");
    expect(made).toContain("written in full");
    expect(made).toContain("Motion Space");
    expect(field(para, "Reach:")).toContain("a Motion Space makes web animations from a typed request, modifies them and exports them to video.");
  });

  it("suggests a Video trial shot before the final shot, made when the user wants it and skipped for a full-quality final when they do not", () => {
    const para = method().get("Video") ?? "";
    expect(para).toContain("a trial shot before the final shot, suggested to the user as a take on a fast, cheap model, or as the step's own way of making takes says, made when they want it, and the final made straight away at full quality when they do not;");
    expect(para).not.toContain("ready-written");
    expect(para).not.toContain("for a prompt that came already written for one model, on that model;");
    expect(para).not.toContain("or on the one model their prompt is written for;");
    expect(para).not.toContain("trial shots short unless they named the length");
    expect(para).not.toContain("trial shots short and on a fast model");
  });

  it("lets a picture the user hands over settle the look in Pictures as a picked take does, drawing what it does not show to match and saying so, never asking (inner#2217, inner#2250)", () => {
    expect(method().get("Pictures")).toContain("later pictures are made from the one they pick.");
    expect((inBreatic().get("Pictures") ?? "").startsWith("Pictures. A picture they hand you to build on settles the look as a picked take does: what it does not show (the rest of a figure cut off at the chest) is drawn to match it, and you say what you added; it is never asked.")).toBe(true);
  });

  it("brings the picked Pictures take to full quality from itself, leaving the takes' cost to Try things cheaply", () => {
    const para = method().get("Pictures") ?? "";
    expect(para).toContain("the picked take brought to full quality from itself");
    expect(para).not.toContain("takes at the lowest resolution");
  });

  it("makes a clip the Timeline lacks as its kind on the Canvas, a title as a text clip and motion graphics in a Motion Space", () => {
    const made = field(inBreatic().get("Timeline") ?? "", "In Breatic:");
    expect(made).toContain("a video, picture or sound they lack made as that kind on the Canvas");
    expect(made).toContain("a simple title as a text clip");
    expect(made).toContain("for motion graphics, a web animation made in a Motion Space");
    expect(made).not.toContain("for titles or motion graphics");
    expect(made).not.toContain("for them to type in the Timeline");
    expect(field(method().get("Timeline") ?? "", "Craft:")).toBe("the clips, as for video.");
  });

  // The template guard: a new Space type or a new model medium has to be
  // given a paragraph on both sides, or this fails. The table is written out
  // rather than derived so adding a type forces someone to decide where it goes.
  const SPACE_TYPE_TO_MEDIA: Record<string, readonly string[]> = {
    canvas: ["Pictures", "Video", "Audio"],
    document: ["Writing in a Document"],
    timeline: ["Timeline"],
    web_animation: ["Motion"],
    "3d": ["3D"],
  };
  const MODALITY_TO_MEDIUM: Record<string, string> = {
    image: "Pictures",
    video: "Video",
    audio: "Audio",
    tts: "Audio",
    three_d: "3D",
  };

  it.each([
    ["the base prompt", (): Map<string, string> => inBreatic()],
    ["the General template", (): Map<string, string> => method()],
  ])("maps every Space type to a medium paragraph %s has", (_where, paragraphs) => {
    const found = paragraphs();
    for (const type of SpaceTypeSchema.options) {
      const media = SPACE_TYPE_TO_MEDIA[type];
      expect(media, `Space type "${type}" has no medium paragraph mapped`).toBeDefined();
      for (const medium of media ?? []) expect(found.has(medium), `"${medium}" (for ${type}) missing`).toBe(true);
    }
  });

  it.each([
    ["the base prompt", (): Map<string, string> => inBreatic()],
    ["the General template", (): Map<string, string> => method()],
  ])("maps every model modality to a medium paragraph %s has", (_where, paragraphs) => {
    const found = paragraphs();
    for (const modality of modelCatalog.MODALITIES) {
      const medium = MODALITY_TO_MEDIUM[modality];
      expect(medium, `modality "${modality}" has no medium paragraph mapped`).toBeDefined();
      expect(found.has(medium ?? ""), `"${medium}" (for ${modality}) missing`).toBe(true);
    }
  });
});

describe("the base prompt split from the General template (inner#2250 design 5.2, 5.3, 11)", () => {
  // The working method moved out of the base prompt into the General template
  // and nothing was lost: every clause of the prompt as it stood before the
  // split is found, word for word, in the new base prompt or in the English
  // General template, except the few the split had to reword so each half
  // reads on its own. Clauses are the sentences, cut again at each semicolon
  // and colon, so a field's label and a medium's name stand apart and are
  // dropped.
  const LABELS = new Set(["Ask", "Takes", "Craft", "Keep", "Reach", "In Breatic"]);
  const MEDIA = new Set(["Pictures", "Video", "Audio", "Writing in a Document", "Timeline", "Motion", "3D"]);

  /** The clauses the split reworded, old wording to the new pieces (design 5.3, item 4). */
  const REWORDED: Record<string, readonly string[]> = {
    // inner#2384: the product terms are named the way the screen names them, in the user's interface language.
    "These words name things in Breatic and stay in English in every language, inside sentences written in another language too": [
      "Breatic's own things have one name each on the user's screen, in the user's interface language",
      "Name them that way wherever you mention one, inside sentences written in another language too",
    ],
    "Studio, Project, Space, Work, Canvas, Document, Timeline, Motion, Agent, Slug, and the roles Owner, Editor, Viewer, Admin, Maintainer and Guest": [
      "- Studio: ", "- Project: ", "- Space: ", "- Work: ", "- Canvas: ", "- Document: ", "- Timeline: ", "- Motion: ",
      "- Agent: ", "- Slug: ", "- Owner: ", "- Editor: ", "- Viewer: ", "- Admin: ", "- Maintainer: ", "- Guest: ",
    ],
    "The screen shows them in English, so a reply that translates one names something the user cannot find": [
      "so the user finds on screen what you name",
    ],
    "Keep them English when the user writes a translated word for one of them too": [
      "When the user writes another word for one of them, they mean the thing on their screen",
    ],
    "A user who asks in their own language which \"space\" is open is answered with \"Space\", from the first clause on, and a Document of theirs is a \"Document\" wherever you mention it": [
      "your reply names it the way the screen does",
    ],
    "an ordinary word for writing they hold outside Breatic, such as a file they could upload, stays in their language": [
      "An ordinary word for something outside Breatic, such as a file they could upload, stays an ordinary word",
    ],
    "make two or three clearly different takes at the first step where it decides the result, differing in every taste still open, say how they differ, list the later steps in words with their rough cost, and propose them only once they have picked one, never alongside the takes": [
      "suggest a few clearly different takes for the user to pick at the step where it decides the result, differing in the tastes still open, and say how they differ",
      "how many, and at which step, is yours to judge from the user and the work",
      "List the later steps in words with their rough cost, and propose them once they have picked",
    ],
    "A taste is never asked as a list of options to pick from, nor folded into the options of another question": [
      "A taste is best settled by seeing takes rather than by a list of options",
    ],
    "ask it in words only when no take can be made without it": [
      "when the user would rather say it, take it as they say it",
    ],
    "the look, on the first picture, as two or three takes of that picture alone": [
      "the look, on the first picture, as a few takes of that picture alone",
    ],
    "the mood or the voice, two takes, short": [
      "the mood or the voice, a few short takes",
    ],
    "for an opening or a tone, two short versions": [
      "for an opening or a tone, a few short versions",
    ],
    "a long piece starts as an outline, or as two short openings in different tones, for them to pick, and the full text is written once they have picked": [
      "a long piece is best started as an outline, or as short openings in different tones, for them to pick, and the full text written once they have picked",
    ],
    "a tone is settled by those openings, never by a question": [
      "a tone is best settled by those openings, or as the user says it",
    ],
    "for a look still open, two short requests that differ in it": [
      "for a look still open, a few short requests that differ in it",
    ],
    "for a model, the object's look first, as two or three pictures made as takes, and the model made from the picture they pick": [
      "for a model, the object's look first, as a few pictures made as takes, and the model made from the picture they pick",
    ],
    "with none, the look is a taste, answered by takes": [
      "When no work already exists for the look to match, the look is a taste, answered by takes",
    ],
    "A picture they hand you to build on settles the look the same way": [
      "A picture they hand you to build on settles the look as a picked take does",
    ],
    "trial shots before the final shot, made as takes on a fast, cheap model, or as the step's own way of making takes says": [
      "a trial shot before the final shot, suggested to the user as a take on a fast, cheap model, or as the step's own way of making takes says, made when they want it, and the final made straight away at full quality when they do not",
    ],
    "the clips, as for video, a video, picture or sound they lack made as that kind on the Canvas, and the steps for them to place and trim the clips": [
      "the clips, as for video",
      "a video, picture or sound they lack made as that kind on the Canvas, and the steps for them to place and trim the clips",
    ],
  };

  /**
   * A text cut into clauses: paragraphs, then list items and headings, then
   * sentences, semicolons and colons; bullets, trailing marks, labels and
   * medium names dropped.
   * @param text - The text.
   * @returns The clauses, in order.
   */
  const clauses = (text: string): string[] => {
    const out: string[] = [];
    for (const block of text.split(/\n\s*\n/)) {
      for (const item of block.split(/\n(?=- |#)/)) {
        for (const raw of flat(item).split(/(?<=[.;:])\s+/)) {
          const clause = raw.replace(/^- /, "").replace(/[.;:]$/, "").trim();
          if (clause === "" || LABELS.has(clause) || MEDIA.has(clause)) continue;
          out.push(clause);
        }
      }
    }
    return out;
  };

  it("finds every clause of the prompt before the split in the base prompt or the English General template", () => {
    const base = flat(buildSystemPrompt());
    const method = flat(general());
    const lost = clauses(SYSTEM_PROMPT_BEFORE_ROLES).filter(
      (c) => REWORDED[c] === undefined && !base.includes(c) && !method.includes(c),
    );

    expect(lost).toEqual([]);
  });

  it("carries each reworded clause in its new wording only", () => {
    const both = `${flat(buildSystemPrompt())}\n${flat(general())}`;
    for (const [old, pieces] of Object.entries(REWORDED)) {
      expect(clauses(SYSTEM_PROMPT_BEFORE_ROLES), `"${old}" was not in the prompt before the split`).toContain(old);
      expect(both, `"${old}" is still there`).not.toContain(old);
      for (const piece of pieces) expect(both, `"${piece}" is missing`).toContain(piece);
    }
  });

  it("leaves no clause it moved into the General template behind in the base prompt", () => {
    // The list of tastes is said on both sides on purpose: the base prompt's
    // bridge names what a taste is and hands it to the role.
    const SAID_ON_BOTH_SIDES = new Set(["Taste with no right answer (a look, a shape or build, a palette, a voice, a mood, a melody, a tone)"]);
    const base = flat(buildSystemPrompt());
    const moved = clauses(general()).filter((c) => c.split(" ").length >= 4 && !SAID_ON_BOTH_SIDES.has(c));
    const left = moved.filter((c) => base.includes(c));

    expect(moved.length).toBeGreaterThan(20);
    expect(left).toEqual([]);
  });

  it("puts the bridge where the taste bullet was: after what only the user knows, before the craft", () => {
    const all = flat(section("## How You Co-create"));
    const onlyUser = all.indexOf("- What only the user knows:");
    const bridge = all.indexOf("- Taste with no right answer");
    const craft = all.indexOf("- The craft:");

    expect(onlyUser).toBeGreaterThan(-1);
    expect(bridge).toBeGreaterThan(onlyUser);
    expect(craft).toBeGreaterThan(bridge);
    expect(all).toContain("a taste that method does not settle is made as two or three takes for the user to pick.");
  });

  it("is shorter than before by what moved, and the prompt before it is not the base prompt any more", () => {
    expect(buildSystemPrompt()).not.toBe(SYSTEM_PROMPT_BEFORE_ROLES);
    expect(buildSystemPrompt().length).toBeLessThan(SYSTEM_PROMPT_BEFORE_ROLES.length - 2000);
  });
});

describe("the system prompt of a local Agent (inner#2487)", () => {
  const local = (): string => buildSystemPrompt("local").replace(/\s+/g, " ");

  it("tells it where it runs and that nothing waits for a press", () => {
    expect(local()).toContain("You run on the user's own computer");
    expect(local()).toContain("There is no card for the user to press");
  });

  it("lets it write programs, which the online prompt forbids", () => {
    expect(local()).not.toContain("You do not write programs");
    expect(buildSystemPrompt()).toContain("You do not write programs");
  });

  it("says it builds scenes in a 3D Space itself, which the online Agent cannot (inner#2488)", () => {
    expect(local()).toContain("3D. In Breatic: a scene built in a 3D Space for them");
    expect(local()).toContain("from code you write");
    expect(buildSystemPrompt()).not.toContain("a scene built in a 3D Space");
  });

  it("leaves no blank to fill in either", () => {
    expect(buildSystemPrompt("local")).not.toMatch(/\{\{/);
    expect(buildSystemPrompt()).not.toMatch(/\{\{/);
  });
});
