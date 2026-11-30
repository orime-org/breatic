// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { convertGitleaksConfig, re2ToJavaScript } from "../convert-gitleaks.js";

const js = (pattern: string): RegExp => new RegExp(re2ToJavaScript(pattern), "d");

describe("re2ToJavaScript", () => {
  it("writes a leading (?i) out as both cases of every letter", () => {
    expect(js("(?i)abc").test("aBC")).toBe(true);
    expect(re2ToJavaScript("(?i)abc")).not.toContain("(?i)");
  });

  it("ends a (?i) in a group where the group ends, as RE2 does", () => {
    const re = js("x(y(?i)z)w");
    expect(re.test("xyZw")).toBe(true);
    expect(re.test("xyzW")).toBe(false);
    expect(re.test("Xyzw")).toBe(false);
  });

  it("keeps (?-i:...) case-sensitive inside a case-insensitive pattern", () => {
    const re = js("(?i)a(?-i:b)c");
    expect(re.test("AbC")).toBe(true);
    expect(re.test("ABC")).toBe(false);
  });

  it("applies (?i:...) only inside the group", () => {
    const re = js("a(?i:b)c");
    expect(re.test("aBc")).toBe(true);
    expect(re.test("aBC")).toBe(false);
  });

  it("expands letters and letter ranges inside a case-insensitive class", () => {
    expect(js("(?i)^[a-c]$").test("B")).toBe(true);
    expect(js("(?i)^[xq]$").test("Q")).toBe(true);
    expect(js("^[a-c]$").test("B")).toBe(false);
  });

  it("leaves escapes alone in a case-insensitive scope", () => {
    const re = js("(?i)\\bab\\s\\x60");
    expect(re.test(" AB `")).toBe(true);
    expect(re.test("AB\tS")).toBe(false);
  });

  it("turns a Python-style named group into a JavaScript one", () => {
    const match = js("(?P<alg>ab)c").exec("abc");
    expect(match?.groups?.alg).toBe("ab");
  });

  it("reads \\z as the end of the text", () => {
    const re = js("x\\z");
    expect(re.test("x")).toBe(true);
    expect(re.test("xz")).toBe(false);
  });

  it("reads a POSIX class as its ASCII members", () => {
    const re = js("^[[:alnum:]]{3}$");
    expect(re.test("a1Z")).toBe(true);
    expect(re.test("a-Z")).toBe(false);
  });

  it("lets . match a newline under (?s:...)", () => {
    expect(js("a(?s:.)b").test("a\nb")).toBe(true);
    expect(js("a.b").test("a\nb")).toBe(false);
  });

  it("refuses RE2 syntax it does not know", () => {
    expect(() => re2ToJavaScript("\\Qa.b\\E")).toThrow();
    expect(() => re2ToJavaScript("(?m)^a")).toThrow();
    expect(() => re2ToJavaScript("[[:graph:]]")).toThrow();
    expect(() => re2ToJavaScript("\\pL")).toThrow();
  });
});

describe("convertGitleaksConfig", () => {
  const config = {
    allowlist: { regexes: ["^\\$\\{x\\}$"], stopwords: ["EXAMPLE"], paths: ["vendor/"] },
    rules: [
      { id: "own-shape", regex: "\\bghp_[0-9a-zA-Z]{36}\\b", keywords: ["GHP_"], entropy: 3 },
      { id: "keyword-assignment", regex: "(?i)cohere(?:=|>|:{1,3}=|\\|\\|)([a-z0-9]{40})" },
      { id: "path-scoped", regex: "secret", path: "\\.php$" },
      { id: "path-only", path: "\\.p12$" },
      {
        id: "with-allowlists",
        regex: "tok_([a-z]{8})",
        secretGroup: 1,
        allowlists: [
          { condition: "AND", paths: ["test/"], regexes: ["^aaaa"] },
          { regexTarget: "line", regexes: ["(?i)example"], paths: ["docs/"] },
          { commits: ["abc"] },
        ],
      },
    ],
  };

  it("keeps rules with a regex, no path and an own shape", () => {
    const { rules } = convertGitleaksConfig(config);
    expect(rules.map((rule) => rule.id)).toEqual(["own-shape", "with-allowlists"]);
  });

  it("carries the secret group, entropy and lower-case keywords", () => {
    const [ownShape, withAllowlists] = convertGitleaksConfig(config).rules;
    expect(ownShape).toMatchObject({ secretGroup: 0, entropy: 3, keywords: ["ghp_"] });
    expect(withAllowlists).toMatchObject({ secretGroup: 1, entropy: 0, keywords: [] });
  });

  it("drops what of an allowlist needs a file path or a commit", () => {
    const { rules, allowlists } = convertGitleaksConfig(config);
    const ruleAllowlists = rules[1]!.allowlists;
    expect(ruleAllowlists).toHaveLength(1);
    expect(ruleAllowlists[0]).toMatchObject({ regexTarget: "line", condition: "OR", stopwords: [] });
    expect(new RegExp(ruleAllowlists[0]!.regexes[0]!).test("EXAMPLE")).toBe(true);
    expect(allowlists).toEqual([{ regexTarget: "secret", regexes: ["^\\$\\{x\\}$"], stopwords: ["example"], condition: "OR" }]);
  });
});
