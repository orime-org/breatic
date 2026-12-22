// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { missingBindings } from "../wrangler-bindings.mjs";

const TEMPLATE = readFileSync(join(__dirname, "../../wrangler.toml.template"), "utf8");

/** Drops the top-level `[[...]]` block whose binding line is `line`, leaving the env part alone. */
function withoutTopLevelBlock(text: string, header: string, line: string): string {
  const cut = text.search(/^\[env\./m);
  const top = text.slice(0, cut);
  const lineAt = top.indexOf(`\n${line}\n`);
  expect(lineAt, `top level carries ${line}`).toBeGreaterThanOrEqual(0);
  const blockStart = top.lastIndexOf(header, lineAt);
  const next = top.slice(blockStart + header.length).search(/^\[/m);
  const blockEnd = next < 0 ? top.length : blockStart + header.length + next;
  return top.slice(0, blockStart) + top.slice(blockEnd) + text.slice(cut);
}

const NEW_BINDINGS: ReadonlyArray<readonly [string, string]> = [
  ["[[durable_objects.bindings]]", 'name = "COMPLETIONS"'],
  ["[[workflows]]", 'binding = "UPLOAD_FINISH_WORKFLOW"'],
  ["[[workflows]]", 'binding = "FETCH_WORKFLOW"'],
  ["[[workflows]]", 'binding = "PEAKS_WORKFLOW"'],
  ["[[workflows]]", 'binding = "MEDIA_MEASURE_WORKFLOW"'],
];

/** The template as a copy made before the completion outbox and the four Workflows existed. */
function preWorkflowCopy(): string {
  return NEW_BINDINGS.reduce((text, [header, line]) => withoutTopLevelBlock(text, header, line), TEMPLATE);
}

describe("missingBindings", () => {
  it("finds nothing missing when the local copy is the template itself", () => {
    expect(missingBindings(TEMPLATE, TEMPLATE)).toEqual([]);
  });

  it("names every top-level binding an old copy lacks, in template order", () => {
    expect(missingBindings(TEMPLATE, preWorkflowCopy())).toEqual([
      "COMPLETIONS",
      "UPLOAD_FINISH_WORKFLOW",
      "FETCH_WORKFLOW",
      "PEAKS_WORKFLOW",
      "MEDIA_MEASURE_WORKFLOW",
    ]);
  });

  it("does not count a binding declared only under an environment", () => {
    const template = [
      "[[r2_buckets]]",
      'binding = "BUCKET"',
      "",
      "[[workflows]]",
      'binding = "FETCH_WORKFLOW"',
      "",
    ].join("\n");
    const local = [
      "[[r2_buckets]]",
      'binding = "BUCKET"',
      "",
      "[env.production]",
      'name = "x"',
      "",
      "[[env.production.workflows]]",
      'binding = "FETCH_WORKFLOW"',
      "",
    ].join("\n");
    expect(missingBindings(template, local)).toEqual(["FETCH_WORKFLOW"]);
  });

  it("does not count a commented-out binding", () => {
    const template = ["[[durable_objects.bindings]]", 'name = "COMPLETIONS"', 'class_name = "CompletionOutbox"', ""].join("\n");
    const local = ["# [[durable_objects.bindings]]", '# name = "COMPLETIONS"', '# class_name = "CompletionOutbox"', ""].join("\n");
    expect(missingBindings(template, local)).toEqual(["COMPLETIONS"]);
  });

  it("accepts a local copy that carries extra bindings", () => {
    const local = `${TEMPLATE.slice(0, TEMPLATE.search(/^\[env\./m))}[[durable_objects.bindings]]\nname = "EXTRA"\nclass_name = "Extra"\n\n${TEMPLATE.slice(TEMPLATE.search(/^\[env\./m))}`;
    expect(missingBindings(TEMPLATE, local)).toEqual([]);
  });
});
