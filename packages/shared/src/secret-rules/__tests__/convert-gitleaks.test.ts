// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { convertGitleaksConfig } from "../convert-gitleaks.js";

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

  it("carries the regex as written, the secret group, entropy and lower-case keywords", () => {
    const [ownShape, withAllowlists] = convertGitleaksConfig(config).rules;
    expect(ownShape).toMatchObject({ source: "\\bghp_[0-9a-zA-Z]{36}\\b", secretGroup: 0, entropy: 3, keywords: ["ghp_"] });
    expect(withAllowlists).toMatchObject({ secretGroup: 1, entropy: 0, keywords: [] });
  });

  it("drops what of an allowlist needs a file path or a commit", () => {
    const { rules, allowlists } = convertGitleaksConfig(config);
    const ruleAllowlists = rules[1]!.allowlists;
    expect(ruleAllowlists).toHaveLength(1);
    expect(ruleAllowlists[0]).toEqual({ regexTarget: "line", regexes: ["(?i)example"], condition: "OR", stopwords: [] });
    expect(allowlists).toEqual([{ regexTarget: "secret", regexes: ["^\\$\\{x\\}$"], stopwords: ["example"], condition: "OR" }]);
  });
});
