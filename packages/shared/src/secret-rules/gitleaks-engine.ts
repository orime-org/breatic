// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { SecretRule, SecretRuleAllowlist, SecretRuleSet } from "@shared/secret-rules/convert-gitleaks.js";
import { GITLEAKS_RULE_SET } from "@shared/secret-rules/gitleaks-rules.generated.js";
import { type Matcher, RE2JS } from "re2js";

/** A secret's place in a text: start inclusive, end exclusive. */
export type SecretSpan = readonly [number, number];

/** Compiled regexes, kept per rule and per allowlist so each is built once. */
const compiled = new WeakMap<object, RE2JS[]>();

/**
 * The compiled regexes of a rule (one) or of an allowlist (each of its
 * regexes). Gitleaks' patterns are RE2 and run on re2js, an RE2 port: the
 * same syntax and meaning as Gitleaks' Go `regexp`, in time linear in the
 * text.
 * @param owner - The rule or allowlist.
 * @param sources - Its RE2 sources.
 * @returns The regexes.
 */
function regexesOf(owner: object, sources: readonly string[]): RE2JS[] {
  let regexes = compiled.get(owner);
  if (regexes === undefined) {
    regexes = sources.map((source) => RE2JS.compile(source));
    compiled.set(owner, regexes);
  }
  return regexes;
}

/**
 * Shannon entropy of a string, as Gitleaks computes it (`detect/utils.go`
 * `shannonEntropy`): counts per code point over the UTF-8 byte length.
 * @param data - The string.
 * @returns The entropy in bits.
 */
function shannonEntropy(data: string): number {
  if (data === "") return 0;
  const counts = new Map<string, number>();
  for (const char of data) counts.set(char, (counts.get(char) ?? 0) + 1);
  const bytes = new TextEncoder().encode(data).length;
  let entropy = 0;
  for (const count of counts.values()) {
    const frequency = count / bytes;
    entropy -= frequency * Math.log2(frequency);
  }
  return entropy;
}

/**
 * Whether an allowlist lets a finding go, as Gitleaks `checkFindingAllowed`.
 * @param allowlist - The allowlist.
 * @param finding - The secret, the whole match and the line it is on.
 * @param finding.secret - The secret.
 * @param finding.match - The whole match.
 * @param finding.line - The line holding the match.
 * @returns True when the finding is allowed.
 */
function isAllowed(allowlist: SecretRuleAllowlist, finding: { secret: string; match: string; line: string }): boolean {
  const target = allowlist.regexTarget === "match" ? finding.match : allowlist.regexTarget === "line" ? finding.line : finding.secret;
  const regexAllowed = regexesOf(allowlist, allowlist.regexes).some((regex) => regex.matcher(target).find());
  const lower = finding.secret.toLowerCase();
  const stopword = allowlist.stopwords.some((word) => lower.includes(word));
  if (allowlist.condition === "AND") {
    return (allowlist.regexes.length === 0 || regexAllowed) && (allowlist.stopwords.length === 0 || stopword);
  }
  return regexAllowed || stopword;
}

/**
 * The first capture group that matched some text, as Gitleaks takes the
 * secret when a rule names no group.
 * @param match - The matcher, positioned on a match.
 * @returns The group number, or 0 when none matched text.
 */
function groupWithText(match: Matcher): number {
  for (let group = 1; group <= match.groupCount(); group++) {
    if (match.end(group) > match.start(group)) return group;
  }
  return 0;
}

/**
 * Where one rule finds secrets in a text, following Gitleaks `detectRule`:
 * the secret is the rule's secret group, or its first non-empty group, or
 * the match without surrounding newlines; it must pass the rule's entropy
 * threshold and no global or rule allowlist may let it go.
 * @param text - The text.
 * @param lowerText - The text in lower case, for the keyword check.
 * @param rule - The rule.
 * @param globalAllowlists - The allowlists of the whole rule set.
 * @returns The places of the secrets.
 */
function ruleSpans(text: string, lowerText: string, rule: SecretRule, globalAllowlists: readonly SecretRuleAllowlist[]): SecretSpan[] {
  if (rule.keywords.length > 0 && !rule.keywords.some((word) => lowerText.includes(word))) return [];
  const [regex] = regexesOf(rule, [rule.source]);
  const spans: SecretSpan[] = [];
  const match = regex!.matcher(text);
  while (match.find()) {
    let start = match.start();
    let end = match.end();
    while (start < end && text[start] === "\n") start += 1;
    while (end > start && text[end - 1] === "\n") end -= 1;
    const group = rule.secretGroup > 0 ? rule.secretGroup : groupWithText(match);
    const [secretStart, secretEnd] = group > 0 ? [match.start(group), match.end(group)] : [start, end];
    if (secretEnd <= secretStart) continue;
    const secret = text.slice(secretStart, secretEnd);
    if (rule.entropy > 0 && shannonEntropy(secret) <= rule.entropy) continue;
    const lineStart = text.lastIndexOf("\n", start - 1) + 1;
    const lineEnd = text.indexOf("\n", end);
    const finding = { secret, match: text.slice(start, end), line: text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd) };
    if (globalAllowlists.some((allowlist) => isAllowed(allowlist, finding)) || rule.allowlists.some((allowlist) => isAllowed(allowlist, finding))) continue;
    spans.push([secretStart, secretEnd]);
  }
  return spans;
}

/**
 * How much text one scan covers, and how far it reads past that so a secret
 * across the boundary is still whole in one scan: Gitleaks reads sources in
 * 100 KB fragments with up to 25 KB read ahead (`sources/file.go`
 * `defaultBufferSize`, `maxPeekSize`).
 */
const FRAGMENT_LENGTH = 100_000;

/** How far each scan reads past its fragment. */
const PEEK_LENGTH = 25_000;

/**
 * Where the Gitleaks rules find secrets in a text, scanning it fragment by
 * fragment.
 * @param text - The text.
 * @param ruleSet - The rules and global allowlists; the generated Gitleaks set by default.
 * @returns The places of the secrets.
 */
export function gitleaksSpans(text: string, ruleSet: SecretRuleSet = GITLEAKS_RULE_SET): SecretSpan[] {
  const spans: SecretSpan[] = [];
  for (let from = 0; ; from += FRAGMENT_LENGTH) {
    const fragment = text.slice(from, from + FRAGMENT_LENGTH + PEEK_LENGTH);
    const lowerFragment = fragment.toLowerCase();
    for (const rule of ruleSet.rules) {
      for (const [start, end] of ruleSpans(fragment, lowerFragment, rule, ruleSet.allowlists)) spans.push([from + start, from + end]);
    }
    if (from + FRAGMENT_LENGTH + PEEK_LENGTH >= text.length) break;
  }
  return spans;
}
