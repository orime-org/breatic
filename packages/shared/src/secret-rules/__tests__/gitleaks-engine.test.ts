// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import type { SecretRule, SecretRuleAllowlist, SecretRuleSet } from "../convert-gitleaks.js";
import { gitleaksSpans, type SecretSpan } from "../gitleaks-engine.js";

const rule = (overrides: Partial<SecretRule> = {}): SecretRule => ({
  id: "test-token",
  source: "tok_([a-z0-9]{8})",
  secretGroup: 1,
  entropy: 0,
  keywords: [],
  allowlists: [],
  ...overrides,
});

const allowlist = (overrides: Partial<SecretRuleAllowlist>): SecretRuleAllowlist => ({
  regexTarget: "secret",
  regexes: [],
  stopwords: [],
  condition: "OR",
  ...overrides,
});

const spans = (text: string, ruleOverrides: Partial<SecretRule> = {}, globals: SecretRuleAllowlist[] = []): SecretSpan[] => {
  const set: SecretRuleSet = { rules: [rule(ruleOverrides)], allowlists: globals };
  return gitleaksSpans(text, set);
};

describe("gitleaksSpans, rule by rule as Gitleaks detects", () => {
  it("reports the secret group's place", () => {
    expect(spans("x tok_abcd1234 y")).toEqual([[6, 14]]);
  });

  it("takes the first group that matched when the rule names none", () => {
    expect(spans("tok_abc", { source: "tok_(?:([0-9]+)|([a-z]+))", secretGroup: 0 })).toEqual([[4, 7]]);
  });

  it("takes the match without its surrounding newlines when the rule has no group", () => {
    expect(spans("a\ntok_abcd\nb", { source: "\\ntok_[a-z]{4}\\n", secretGroup: 0 })).toEqual([[2, 10]]);
  });

  it("runs a rule only when the text holds one of its keywords, in any case", () => {
    expect(spans("tok_abcd1234", { keywords: ["zzz"] })).toEqual([]);
    expect(spans("TOK_abcd1234 tok_abcd1234", { keywords: ["tok_"] })).toEqual([[17, 25]]);
  });

  it("skips a secret whose entropy is at or below the rule's threshold", () => {
    expect(spans("tok_aabbccdd", { entropy: 2 })).toEqual([]);
    expect(spans("tok_aabbccde", { entropy: 2 })).toEqual([[4, 12]]);
  });

  it("counts entropy over the UTF-8 bytes, as Gitleaks does", () => {
    expect(spans("tok_éaéaéaéa", { source: "tok_(\\S{8})", entropy: 1.03 })).toEqual([[4, 12]]);
  });

  it("lets a global allowlist regex let a secret go", () => {
    expect(spans("tok_abcd1234", {}, [allowlist({ regexes: ["^abcd"] })])).toEqual([]);
  });

  it("tests each allowlist regex against its target: the secret, the match or the line", () => {
    expect(spans("tok_abcd1234", { allowlists: [allowlist({ regexes: ["^tok_"] })] })).toEqual([[4, 12]]);
    expect(spans("tok_abcd1234", { allowlists: [allowlist({ regexTarget: "match", regexes: ["^tok_"] })] })).toEqual([]);
    expect(spans("tok_abcd1234 example", { allowlists: [allowlist({ regexTarget: "line", regexes: ["example$"] })] })).toEqual([]);
  });

  it("lets a stopword in the secret let it go", () => {
    expect(spans("tok_abcd1234", { allowlists: [allowlist({ stopwords: ["d12"] })] })).toEqual([]);
  });

  it("needs every present check to hold under AND", () => {
    expect(spans("tok_abcd1234", { allowlists: [allowlist({ condition: "AND", regexes: ["^abcd"], stopwords: ["zzz"] })] })).toEqual([[4, 12]]);
    expect(spans("tok_abcd1234", { allowlists: [allowlist({ condition: "AND", regexes: ["^abcd"], stopwords: ["d12"] })] })).toEqual([]);
  });
});
