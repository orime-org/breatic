// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The product guide is read a section at a time (breatic#1361).
 *
 * The whole guide is too long to carry into a turn every time the agent needs
 * one answer from it, so the tool's description holds an index -- every
 * section, grouped by Space -- and a call names the sections it wants. A call
 * is held to a size read from `config/agent.yaml`, each section stays short
 * enough to read alone in every language, and no section points at another by
 * where it sits ("above", "below", "next section"), since the one it points at
 * may not have been read.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type * as Core from "@breatic/core";
import { INTERFACE_LOCALE_CODES, SpaceTypeSchema, t } from "@breatic/shared";
import { initGuideProvider } from "./guide-provider.js";

/** The per-call cap the current test runs under; undefined runs under the deployment's own. */
const config = vi.hoisted(() => ({ cap: undefined as number | undefined }));

/** What `config/agent.yaml` really sets, read before any test overrides it. */
const deployed = vi.hoisted((): { value: unknown } => ({ value: undefined }));

vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<typeof Core>();
  return {
    ...actual,
    getAgentConfig: () => {
      const real = actual.getAgentConfig();
      deployed.value = (real as Record<string, unknown>)["product_guide_max_chars_per_call"];
      return config.cap === undefined ? real : { ...real, product_guide_max_chars_per_call: config.cap };
    },
  };
});

const { getAgentConfig, loadLocales, runWithLocale } = await import("@breatic/core");
const { productGuide, renderProductGuide } = await import("@domain/agent/tools/product-guide.js");

/** The sentence that opens what the agent knows of the guide. */
const PREAMBLE = "You are talking to someone who can edit this project";

/** Every locale the product ships. */
const LOCALES = INTERFACE_LOCALE_CODES;

/** How long one section may run in any language. */
const SECTION_MAX_CHARS = 27_000;

/**
 * The sections each Space type has in the guide. A Space type added without
 * a row here fails, so a new Space cannot ship with nothing in the guide.
 */
const SPACE_SECTIONS: Record<string, readonly string[]> = {
  canvas: [
    "Making nodes",
    "Filling a node",
    "Node menus",
    "Recording sound",
    "Pose images",
    "Notes",
    "Moving around the canvas",
    "Generating",
    "Inside the generation panel",
    "Source slots",
    "Connections",
    "Mini-tools",
    "Video mini-tools",
    "Mentions",
    "Groups and undo",
    "Proposal cards",
  ],
  document: [
    "Document spaces",
    "Document formulas",
    "Document comments",
    "Document columns",
    "Document proposal cards",
    "Document snapshots",
    "Document opening files",
  ],
  timeline: ["Timeline spaces"],
  web_animation: ["Motion spaces"],
  "3d": ["3D spaces", "3D appearance"],
};

beforeAll(() => {
  initGuideProvider();
  loadLocales();
});

beforeEach(() => {
  config.cap = undefined;
});

/**
 * Every section of the guide, by heading, with its text, as the render-all
 * function lays the guide out.
 * @returns Each heading and the section's text, heading line included.
 */
function sections(): { name: string; text: string }[] {
  return renderProductGuide()
    .split(/\n(?=## )/)
    .filter((part) => part.startsWith("## "))
    .map((part) => ({ name: (part.split("\n")[0] ?? "").slice(3), text: part }));
}

/**
 * The text of one section, without its heading line.
 * @param name - The heading.
 * @returns The section's body.
 */
function body(name: string): string {
  const found = sections().find((one) => one.name === name);
  if (found === undefined) throw new Error(`no section "${name}"`);
  return found.text.split("\n").slice(1).join("\n").trim();
}

/**
 * Call the tool the way the SDK does.
 * @param input - What the agent sends.
 * @returns What it answers.
 */
async function read(input: unknown): Promise<string> {
  const { execute } = productGuide as unknown as { execute: (input: unknown, options: object) => Promise<string> };
  return execute(input, {});
}

/**
 * The tool's description, its hard wraps folded.
 * @returns The description.
 */
function described(): string {
  const description: unknown = productGuide.description;
  return typeof description === "string" ? description.replace(/\s+/g, " ") : "";
}

/**
 * Every number a message states, thousands separators read through.
 * @param message - The message.
 * @returns The numbers, in order.
 */
function numbersIn(message: string): number[] {
  return [...message.matchAll(/\d[\d,]*/g)].map((m) => Number(m[0].replace(/,/g, "")));
}

describe("the call names the sections it wants", () => {
  it("takes a list of section names", () => {
    const schema = productGuide.inputSchema as unknown as { safeParse: (input: unknown) => { success: boolean } };
    expect(schema.safeParse({ sections: ["Proposal cards"] }).success).toBe(true);
    expect(schema.safeParse({ sections: ["Proposal cards", "Source slots"] }).success).toBe(true);
  });

  it("returns the section asked for and no other", async () => {
    const said = await read({ sections: ["Proposal cards"] });
    expect(said).toContain(body("Proposal cards"));
    for (const { name } of sections()) if (name !== "Proposal cards") expect(said, name).not.toContain(`## ${name}`);
  });

  it("returns every section asked for, and only those", async () => {
    const asked = ["Source slots", "Timeline spaces"];
    const said = await read({ sections: asked });
    for (const name of asked) expect(said, name).toContain(body(name));
    for (const { name } of sections()) if (!asked.includes(name)) expect(said, name).not.toContain(`## ${name}`);
  });

  it("gives each section alone, in the user's language, for every section of the guide", async () => {
    for (const { name } of sections()) {
      const said = await runWithLocale("zh-CN", () => read({ sections: [name] }));
      expect(said, name).toContain(runWithLocale("zh-CN", () => body(name)));
      for (const other of sections()) if (other.name !== name) expect(said, `${name} holds ${other.name}`).not.toContain(`## ${other.name}`);
    }
  });

  it("refuses a name the index does not have, listing every name it does", async () => {
    const refused = read({ sections: ["Proposal cards", "The secret panel"] });
    await expect(refused).rejects.toThrow(/The secret panel/);
    const message = await refused.catch((err: unknown) => (err instanceof Error ? err.message : ""));
    for (const { name } of sections()) expect(message, name).toContain(name);
  });
});

describe("the size of one call", () => {
  it("is capped at 54,000 characters in config/agent.yaml, room for any two sections", () => {
    getAgentConfig();
    expect(deployed.value).toBe(2 * SECTION_MAX_CHARS);
  });

  it("refuses a call whose sections run past the cap, stating the cap and how much was asked for", async () => {
    const asked = ["Proposal cards", "Inside the generation panel"];
    config.cap = 10_000_000;
    const size = (await read({ sections: asked })).length;
    config.cap = 999;
    const refused = read({ sections: asked });
    await expect(refused).rejects.toThrow();
    const stated = numbersIn(await refused.catch((err: unknown) => (err instanceof Error ? err.message : "")));
    expect(stated).toContain(999);
    // The size asked for, give or take the lines that join the sections.
    expect(stated.some((n) => Math.abs(n - size) <= 200), `${stated.join(", ")} against ${String(size)}`).toBe(true);
  });

  it("answers a call within the cap", async () => {
    config.cap = 999_999;
    await expect(read({ sections: ["Notes"] })).resolves.toContain(body("Notes"));
  });
});

describe("every section stands alone", () => {
  it("runs to at most 27,000 characters in every language", () => {
    const over = LOCALES.flatMap((locale) =>
      runWithLocale(locale, sections)
        .filter(({ text }) => text.length > SECTION_MAX_CHARS)
        .map(({ name, text }) => `${locale} "${name}": ${text.length}`),
    );
    expect(over).toEqual([]);
  });

  it("never points elsewhere in the guide by where it sits, only by a section's name", () => {
    // Where a control sits on screen ("the strip above the prompt") is what
    // the user sees and stays; what is caught is a pointer to other text of
    // the guide, which a section read alone does not have.
    const POINTER = new RegExp(
      [
        /\b(?:next|previous) section\b/.source,
        /\(see\b[^()]*\b(?:above|below)\b[^()]*\)/.source,
        /\([^()]*\b(?:above|below)\)/.source,
        /\b(?:as|in the list) (?:above|below)\b/.source,
      ].join("|"),
      "gi",
    );
    const found = [...renderProductGuide().matchAll(POINTER)].map((m) => m[0]);
    expect(found).toEqual([]);
  });
});

describe("a section that works inside a panel says how that panel opens (inner#2317)", () => {
  it.each(["Generating", "Inside the generation panel", "Source slots", "Connections", "Mentions", "Proposal cards"])(
    "%s says how the generation panel opens",
    (name) => {
      for (const locale of LOCALES) {
        const [text, generate] = runWithLocale(locale, () => [body(name), t("canvas.nodeMenu.generate")] as const);
        expect(text, locale).toMatch(new RegExp(`right-click[^.]*"${generate}"`, "i"));
      }
    },
  );

  it("Proposal cards says it where it has the user open a node's panel", () => {
    expect(body("Proposal cards")).toContain(`opens the panel of the node it feeds (right-click it and choose "${t("canvas.nodeMenu.generate")}")`);
  });

  it("3D appearance says how the properties panel opens", () => {
    expect(body("3D appearance")).toMatch(/^Selecting an object opens the properties panel/);
  });

  it("Document comments says how the comments panel opens without writing one", () => {
    expect(body("Document comments")).toMatch(
      new RegExp(`speech bubble in the column at the body's top right, "${t("spaces.document.rail.comments")}" on hover, opens the panel`),
    );
  });
});

describe("the camera-angle sphere is a mini-tool's (inner#2381)", () => {
  it("is described in Mini-tools, and the generation panel offers no model with it", () => {
    const sphere = `"${t("canvas.generatePanel.cameraAngle.title")}"`;
    expect(body("Inside the generation panel")).not.toContain("Multiple Angles");
    expect(body("Inside the generation panel")).not.toContain(sphere);
    expect(body("Mini-tools")).toContain(`"${t("canvas.miniTool.image.angle.label")}" opens the ${sphere} control`);
    expect(body("Mini-tools")).toContain("the wheel moves it nearer or further");
  });
});

describe("the index in the tool's description", () => {
  it("opens with who the agent is talking to", () => {
    expect(described()).toContain(PREAMBLE);
  });

  it("lists every section of the guide", () => {
    const names = sections().map(({ name }) => name);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(described(), name).toContain(name);
  });

  it("gives every Space type at least one section, each one the guide has", () => {
    const headings = sections().map(({ name }) => name);
    for (const type of SpaceTypeSchema.options) {
      const own = SPACE_SECTIONS[type] ?? [];
      expect(own.length, `${type} has sections`).toBeGreaterThan(0);
      for (const name of own) {
        expect(headings, `${type}: "${name}"`).toContain(name);
        expect(described(), `${type}: "${name}"`).toContain(name);
      }
    }
  });

  it("indexes the Timeline spaces section as adding media, texts and copies of web animations, and Motion as working in one a Project has", () => {
    expect(described()).toContain('Timeline: "Timeline spaces" (adding videos, pictures, sounds, texts and copies of web animations made in Motion to a timeline and arranging them).');
    expect(described()).toContain('Motion: "Motion spaces" (working in a Motion Space a Project already has: making, modifying and exporting web animations, annotating them and putting their videos on a canvas).');
  });
});

describe("what holds in every section (inner#1040)", () => {
  it("tells beside the index how a full storage is told, so a section read alone does not mislead", () => {
    expect(described()).toContain(
      'Whatever a section says of something that fails or is refused, what a full storage stops is told in a dialog, which "When something is wrong" describes, ' +
        "except where nobody pressed anything: a proposal's step that waited for another (on its node) and whatever the Agent stores itself (in its reply).",
    );
  });
});

describe("every section the index names reads back", () => {
  it("answers each name quoted in the description's index with that section's heading", async () => {
    const names = [...described().matchAll(/"([^"]+)" \(/g)].map((m) => m[1] ?? "");
    // Guards the case itself: the index is parsed, not empty.
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) {
      const said = await read({ sections: [name] });
      expect(said, name).toContain(`## ${name}`);
      expect(said.replace(`## ${name}`, "").trim(), name).not.toBe("");
    }
  });
});

describe("pointers between sections", () => {
  it("names the section that hands the keys back from this chat, not a section the guide does not have", () => {
    expect(renderProductGuide()).not.toContain("see the chat panel section for handing the keys back");
    expect(body("Moving around the canvas")).toMatch(/handing the keys back[^.]*Making nodes|Making nodes[^.]*handing the keys back/);
  });

  it("names in every pointer a section the guide has", () => {
    const names = sections().map(({ name }) => name);
    // "see the X section" and "(the X section)"; X may narrow to a part of
    // the section, as in "the picture panel in the Inside the generation panel section".
    const pointers = [...renderProductGuide().replace(/\s+/g, " ").matchAll(/(?:see the|\(the) ([^().;,]+?) section\b/g)].map((m) => m[1] ?? "");
    // Guards the case itself: the guide does point between its sections.
    expect(pointers.length).toBeGreaterThan(0);
    for (const named of pointers) {
      expect(names.some((name) => named === name || named.endsWith(` in the ${name}`)), `"the ${named} section" names no section of the guide`).toBe(true);
    }
  });

  it("names the Document spaces section where the handle's menu is", () => {
    expect(renderProductGuide()).not.toContain("(see the document section)");
    expect(renderProductGuide()).toContain("see the Document spaces section");
  });
});

describe("who an annotation's replies reach (inner#2342)", () => {
  it("names each kind of annotation by its own word", () => {
    expect(body("Document comments")).toContain("Whoever wrote the comment, replied to it");
    expect(body("Document comments")).not.toContain("Whoever wrote the note");
  });

  it("names every box that offers @", () => {
    expect(body("Notes")).toContain("Typing @ in the box that writes a note, a reply or a rewrite lists");
    expect(body("Document comments")).toContain("Typing @ in the box that writes a comment or a reply lists");
    expect(body("Node menus")).toContain("Typing @ in a box there lists");
  });

  it("says the bell's Mark all read clears annotation notices and Open takes one off the list", () => {
    expect(body("The top bar")).toContain("opening one also takes it off the list");
    expect(body("The top bar")).toContain("annotation notices included");
    // A note on media its node no longer shows is not called deleted.
    expect(body("The top bar")).toContain("when the note is on a picture, video or sound its node no longer shows");
    // A viewer has no History to restore from; a comment whose words or media block were deleted is kept (A13).
    expect(body("The top bar")).toContain("someone who can only view is told");
    expect(body("The top bar")).toContain("when the words or media block a document comment was on were deleted");
  });

  it("leads a question about mentioning someone to every section that holds it", () => {
    expect(described()).toContain('"Notes" (sticky notes on the canvas, and mentioning members in them)');
    expect(described()).toContain("annotating a picture, video or sound and mentioning members there)");
    expect(described()).toContain("deleting comments in a document, and mentioning members in them)");
    expect(described()).toContain("the bell");
    expect(body("Mentions")).toContain("see the Notes section, the Node menus section and the Document comments section");
  });

  it("tells who is notified and when as the notice rules do", () => {
    for (const name of ["Notes", "Node menus", "Document comments"]) {
      // Notices go out once the write lands, to members only, never to the writer.
      expect(body(name), name).toContain("is posted, each Project member it mentions gets a notice in their bell, the writer excepted");
      // A reply tells the thread's people except its writer, once each.
      expect(body(name), name).toContain("is told in their bell of every reply someone else posts later, once each");
    }
    // Only boxes that rewrite say what a rewrite tells; Document comments have no rewrite.
    expect(body("Notes")).toContain("rewriting it tells only those newly mentioned");
    expect(body("Node menus")).toContain("rewriting it tells only those newly mentioned");
    expect(body("Document comments")).not.toContain("rewriting it tells");
  });
});
