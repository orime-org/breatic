// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** An allowlist of a Gitleaks rule or of the whole config, reduced to what applies without a file path. */
export interface SecretRuleAllowlist {
  /** What the regexes are tested against (Gitleaks `regexTarget`, default the secret). */
  readonly regexTarget: "secret" | "match" | "line";
  /** RE2 regex sources, as Gitleaks writes them. */
  readonly regexes: readonly string[];
  /** Lower-case words; a secret containing one is allowed. */
  readonly stopwords: readonly string[];
  /** Whether every present check must hold (`AND`) or any one (`OR`). */
  readonly condition: "OR" | "AND";
}

/** One Gitleaks rule, reduced to what applies to free text. */
export interface SecretRule {
  /** The Gitleaks rule id. */
  readonly id: string;
  /** RE2 regex source, as Gitleaks writes it; run with re2js. */
  readonly source: string;
  /** Which capture group holds the secret; 0 means the first non-empty group, or the match. */
  readonly secretGroup: number;
  /** The Shannon entropy a secret must exceed; 0 means no threshold. */
  readonly entropy: number;
  /** Lower-case keywords; the rule runs only when the text contains one. Empty means always. */
  readonly keywords: readonly string[];
  /** The rule's own allowlists. */
  readonly allowlists: readonly SecretRuleAllowlist[];
}

/** Everything taken from a Gitleaks config. */
export interface SecretRuleSet {
  /** The rules. */
  readonly rules: readonly SecretRule[];
  /** The allowlists that apply to every rule. */
  readonly allowlists: readonly SecretRuleAllowlist[];
}

/** The fields of a Gitleaks allowlist this conversion reads. */
interface RawAllowlist {
  /** Gitleaks `condition`. */
  condition?: string;
  /** Gitleaks `regexTarget`. */
  regexTarget?: string;
  /** Gitleaks `regexes`. */
  regexes?: string[];
  /** Gitleaks `stopwords`. */
  stopwords?: string[];
  /** Gitleaks `paths`. */
  paths?: string[];
  /** Gitleaks `commits`. */
  commits?: string[];
}

/** The fields of a Gitleaks rule this conversion reads. */
interface RawRule {
  /** Gitleaks `id`. */
  id: string;
  /** Gitleaks `regex`. */
  regex?: string;
  /** Gitleaks `path`. */
  path?: string;
  /** Gitleaks `secretGroup`. */
  secretGroup?: number;
  /** Gitleaks `entropy`. */
  entropy?: number;
  /** Gitleaks `keywords`. */
  keywords?: string[];
  /** Gitleaks `allowlists`. */
  allowlists?: RawAllowlist[];
}

/**
 * Keep the part of an allowlist that can apply to text with no file path or
 * commit: an `AND` allowlist that needs a path or commit never applies; an
 * `OR` allowlist keeps its regexes and stopwords.
 * @param raw - The allowlist from the config.
 * @returns The allowlist, or undefined when nothing of it can apply.
 */
function convertAllowlist(raw: RawAllowlist): SecretRuleAllowlist | undefined {
  const condition = raw.condition?.toUpperCase() === "AND" ? "AND" : "OR";
  if (condition === "AND" && ((raw.paths?.length ?? 0) > 0 || (raw.commits?.length ?? 0) > 0)) return undefined;
  const regexes = raw.regexes ?? [];
  const stopwords = [...new Set((raw.stopwords ?? []).map((word) => word.toLowerCase()))];
  if (regexes.length === 0 && stopwords.length === 0) return undefined;
  const target = raw.regexTarget === "match" || raw.regexTarget === "line" ? raw.regexTarget : "secret";
  return { regexTarget: target, regexes, stopwords, condition };
}

/**
 * Take the rules of a parsed Gitleaks config that apply to free text: each
 * with a regex, no `path`, and an own shape, which leaves out the
 * keyword-and-assignment rules Gitleaks generates with `:{1,3}=`.
 * @param config - The parsed `gitleaks.toml`.
 * @returns The kept rules and global allowlists.
 */
export function convertGitleaksConfig(config: unknown): SecretRuleSet {
  const { rules = [], allowlist, allowlists = [] } = config as { rules?: RawRule[]; allowlist?: RawAllowlist; allowlists?: RawAllowlist[] };
  const converted: SecretRule[] = [];
  for (const rule of rules) {
    if (rule.regex === undefined || rule.path !== undefined || rule.regex.includes(":{1,3}=")) continue;
    converted.push({
      id: rule.id,
      source: rule.regex,
      secretGroup: rule.secretGroup ?? 0,
      entropy: rule.entropy ?? 0,
      keywords: [...new Set((rule.keywords ?? []).map((word) => word.toLowerCase()))],
      allowlists: (rule.allowlists ?? []).map(convertAllowlist).filter((item) => item !== undefined),
    });
  }
  const global = [...(allowlist ? [allowlist] : []), ...allowlists].map(convertAllowlist).filter((item) => item !== undefined);
  return { rules: converted, allowlists: global };
}
