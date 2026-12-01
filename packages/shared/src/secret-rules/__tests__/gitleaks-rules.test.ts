// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "smol-toml";
import { describe, expect, it } from "vitest";
import { convertGitleaksConfig } from "../convert-gitleaks.js";
import { gitleaksSpans } from "../gitleaks-engine.js";
import { GITLEAKS_RULE_SET } from "../gitleaks-rules.generated.js";

const vendored = readFileSync(resolve(__dirname, "../../../vendor/gitleaks/gitleaks.toml"), "utf8");
const samples = JSON.parse(readFileSync(resolve(__dirname, "gitleaks-samples.json"), "utf8")) as {
  rules: Record<string, { tps: string[]; fps: string[] }>;
};
const decode = (value: string): string => Buffer.from(value, "base64").toString("utf8");

describe("the generated Gitleaks rule set", () => {
  it("is exactly what the vendored config converts to", () => {
    expect(GITLEAKS_RULE_SET).toEqual(convertGitleaksConfig(parse(vendored)));
  });

  it("keeps each kept rule's Gitleaks regex exactly as Gitleaks writes it", () => {
    const written = new Map((parse(vendored) as { rules: { id: string; regex?: string }[] }).rules.map((rule) => [rule.id, rule.regex]));
    for (const rule of GITLEAKS_RULE_SET.rules) expect(rule.source, rule.id).toBe(written.get(rule.id));
  });

  it("carries the Gitleaks licence in a comment bundlers keep", () => {
    const generated = readFileSync(resolve(__dirname, "../gitleaks-rules.generated.ts"), "utf8");
    const licence = readFileSync(resolve(__dirname, "../../../vendor/gitleaks/LICENSE"), "utf8");
    const legal = /\/\*![\s\S]*?\*\//.exec(generated)?.[0] ?? "";
    for (const line of licence.split("\n").map((text) => text.trim()).filter(Boolean)) expect(legal, line).toContain(line);
  });

  it("keeps the 117 rules with an own shape and no file path", () => {
    expect(GITLEAKS_RULE_SET.rules).toHaveLength(117);
    expect(Object.keys(samples.rules).sort()).toEqual(GITLEAKS_RULE_SET.rules.map((rule) => rule.id).sort());
  });
});

describe("each rule against Gitleaks' own samples", () => {
  it.each(GITLEAKS_RULE_SET.rules.map((rule) => [rule.id, rule] as const))("%s finds its true positives and none of its false positives", (id, rule) => {
    const single = { rules: [rule], allowlists: GITLEAKS_RULE_SET.allowlists };
    const { tps, fps } = samples.rules[id]!;
    for (const sample of tps.map(decode)) expect(gitleaksSpans(sample, single).length, `${id} missed a true positive`).toBeGreaterThan(0);
    for (const sample of fps.map(decode)) expect(gitleaksSpans(sample, single), `${id} matched a false positive`).toEqual([]);
  });
});

describe("gitleaksSpans", () => {
  it("leaves ordinary log lines, prompts, URLs and paths alone", () => {
    for (const text of [
      '{"level":50,"msg":"request failed","status":502,"url":"https://api.example.test/v1/tasks?id=7f3c"}',
      "生成一张赛博朋克风格的城市夜景，比例 16:9，霓虹灯和雨天",
      "打开http://localhost:3000，有问题发邮件给admin@example.com",
      "C:\\Users\\alice\\AppData\\Local\\breatic\\logs\\desktop.log",
      "uploaded 3 files to studio 5b6c2a1e-1f0a-4c7e-9a43-2d5e8f1c9b70 in 412ms",
    ]) {
      expect(gitleaksSpans(text, GITLEAKS_RULE_SET), text).toEqual([]);
    }
  });

  it("finds a secret that crosses the boundary between two fragments, at its place in the whole text", () => {
    const sample = decode(samples.rules["github-pat"]!.tps.at(-1)!);
    const at = sample.indexOf("ghp_");
    for (const offset of [99_990, 100_000 - at - 10, 199_995]) {
      const text = `${"x ".repeat(offset / 2)}${offset % 2 === 0 ? "" : " "}${sample}\n`;
      const spans = gitleaksSpans(text, GITLEAKS_RULE_SET);
      expect(spans.length, String(offset)).toBeGreaterThan(0);
      expect(text.slice(spans[0]![0], spans[0]![1]).startsWith("ghp_"), String(offset)).toBe(true);
    }
  });

  it("never throws on a run of millions of token characters", () => {
    for (const head of ["eyJ", "ghp_", "AKIA", "xoxb-"]) expect(() => gitleaksSpans(`${head}${"a".repeat(3_000_000)}`, GITLEAKS_RULE_SET), head).not.toThrow();
  });

  it("stays fast on large adversarial inputs", () => {
    const size = 100_000;
    for (const unit of ["aB3", "aB3+/=", "a1-", "a.", "a ", "-----BEGIN PRIVATE KEY-----\n", "eyJhbGciOi.", "ghp_", "sk-ant-api03-", "curl:", "curl ", "curl -u ", "curl\t-H "]) {
      const text = unit.repeat(Math.ceil(size / unit.length));
      const started = performance.now();
      gitleaksSpans(text, GITLEAKS_RULE_SET);
      expect(performance.now() - started, unit).toBeLessThan(1000);
    }
  });
});
