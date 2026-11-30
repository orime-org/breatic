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
      expect(gitleaksSpans(text), text).toEqual([]);
    }
  });

  it("stays fast on large adversarial inputs", () => {
    const size = 100_000;
    for (const unit of ["aB3", "aB3+/=", "a1-", "a.", "a ", "-----BEGIN PRIVATE KEY-----\n", "eyJhbGciOi.", "ghp_", "sk-ant-api03-"]) {
      const text = unit.repeat(Math.ceil(size / unit.length));
      const started = performance.now();
      gitleaksSpans(text);
      expect(performance.now() - started, unit).toBeLessThan(1000);
    }
  });
});
