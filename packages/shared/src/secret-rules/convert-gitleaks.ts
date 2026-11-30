// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** An allowlist of a Gitleaks rule or of the whole config, reduced to what applies without a file path. */
export interface SecretRuleAllowlist {
  /** What the regexes are tested against (Gitleaks `regexTarget`, default the secret). */
  readonly regexTarget: "secret" | "match" | "line";
  /** JavaScript regex sources. */
  readonly regexes: readonly string[];
  /** Lower-case words; a secret containing one is allowed. */
  readonly stopwords: readonly string[];
  /** Whether every present check must hold (`AND`) or any one (`OR`). */
  readonly condition: "OR" | "AND";
}

/** One Gitleaks rule converted to JavaScript. */
export interface SecretRule {
  /** The Gitleaks rule id. */
  readonly id: string;
  /** JavaScript regex source; compiled with the flags `gd`. */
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

/** RE2 POSIX classes and their ASCII members (RE2 syntax, "ASCII character classes"). */
const POSIX_CLASSES: Readonly<Record<string, string>> = {
  alnum: "0-9A-Za-z",
  alpha: "A-Za-z",
  digit: "0-9",
  lower: "a-z",
  upper: "A-Z",
  xdigit: "0-9A-Fa-f",
  word: "0-9A-Za-z_",
  space: "\\t\\n\\v\\f\\r ",
};

/** The case and dot flags in force inside one group. */
interface Scope {
  /** Case-insensitive. */
  ci: boolean;
  /** `.` matches a newline. */
  s: boolean;
}

/**
 * Both cases of an ASCII letter, as class members.
 * @param letter - One character.
 * @returns The letter and its other case, or the character alone.
 */
function bothCases(letter: string): string {
  const lower = letter.toLowerCase();
  const upper = letter.toUpperCase();
  return lower === upper ? letter : `${lower}${upper}`;
}

/**
 * Read one escape at `at` (the backslash) and give its JavaScript form.
 * @param pattern - The RE2 pattern.
 * @param at - Index of the backslash.
 * @param inClass - Whether the escape sits in a character class.
 * @returns The JavaScript text and the index after the escape.
 * @throws {Error} When the escape has no JavaScript equivalent here.
 */
function readEscape(pattern: string, at: number, inClass: boolean): { text: string; next: number } {
  const kind = pattern[at + 1];
  if (kind === undefined) throw new Error(`dangling backslash in ${pattern}`);
  if (kind === "x") {
    const hex = pattern.slice(at + 2, at + 4);
    if (!/^[0-9A-Fa-f]{2}$/.test(hex)) throw new Error(`unsupported \\x escape in ${pattern}`);
    return { text: `\\x${hex}`, next: at + 4 };
  }
  if (!inClass && kind === "z") return { text: "$", next: at + 2 };
  if (!inClass && kind === "A") return { text: "^", next: at + 2 };
  if ("QEpPCZ".includes(kind)) throw new Error(`unsupported \\${kind} in ${pattern}`);
  return { text: `\\${kind}`, next: at + 2 };
}

/**
 * Convert a character class starting at `at` (the `[`).
 * @param pattern - The RE2 pattern.
 * @param at - Index of the opening bracket.
 * @param ci - Whether letters match either case.
 * @returns The JavaScript class and the index after it.
 * @throws {Error} When the class uses an unsupported construct.
 */
function readClass(pattern: string, at: number, ci: boolean): { text: string; next: number } {
  let index = at + 1;
  let out = "[";
  if (pattern[index] === "^") {
    out += "^";
    index += 1;
  }
  let first = true;
  while (index < pattern.length) {
    const char = pattern[index]!;
    if (char === "]" && !first) return { text: `${out}]`, next: index + 1 };
    first = false;
    if (char === "[" && pattern[index + 1] === ":") {
      const end = pattern.indexOf(":]", index + 2);
      const name = end < 0 ? "" : pattern.slice(index + 2, end);
      const members = POSIX_CLASSES[name];
      if (members === undefined) throw new Error(`unsupported POSIX class [:${name}:] in ${pattern}`);
      out += members;
      index = end + 2;
      continue;
    }
    if (char === "\\") {
      const escape = readEscape(pattern, index, true);
      out += escape.text;
      index = escape.next;
      continue;
    }
    if (pattern[index + 1] === "-" && pattern[index + 2] !== undefined && pattern[index + 2] !== "]") {
      const high = pattern[index + 2]!;
      if (high === "\\" || high === "[") throw new Error(`unsupported class range in ${pattern}`);
      out += `${char}-${high}`;
      if (ci && /[a-z]/i.test(char) && /[a-z]/i.test(high)) {
        const other = char === char.toLowerCase() ? `${char.toUpperCase()}-${high.toUpperCase()}` : `${char.toLowerCase()}-${high.toLowerCase()}`;
        out += other;
      }
      index += 3;
      continue;
    }
    out += ci ? bothCases(char) : char;
    index += 1;
  }
  throw new Error(`unterminated class in ${pattern}`);
}

/**
 * Convert an RE2 pattern from a Gitleaks config into a JavaScript regex
 * source that means the same with the flags `gd`. Case-insensitive scopes
 * are written out letter by letter, so the result needs no `i` flag and no
 * regex modifiers, which not every browser supports.
 * @param pattern - The RE2 pattern.
 * @returns The JavaScript source.
 * @throws {Error} When the pattern uses RE2 syntax this conversion does not know.
 */
export function re2ToJavaScript(pattern: string): string {
  const scopes: Scope[] = [{ ci: false, s: false }];
  let out = "";
  let index = 0;
  while (index < pattern.length) {
    const scope = scopes[scopes.length - 1]!;
    const char = pattern[index]!;
    if (char === "\\") {
      const escape = readEscape(pattern, index, false);
      out += escape.text;
      index = escape.next;
      continue;
    }
    if (char === "[") {
      const cls = readClass(pattern, index, scope.ci);
      out += cls.text;
      index = cls.next;
      continue;
    }
    if (char === "(") {
      if (pattern[index + 1] !== "?") {
        scopes.push({ ...scope });
        out += "(";
        index += 1;
        continue;
      }
      const named = /^\(\?P?<([A-Za-z_][A-Za-z0-9_]*)>/.exec(pattern.slice(index));
      if (named) {
        scopes.push({ ...scope });
        out += `(?<${named[1]}>`;
        index += named[0].length;
        continue;
      }
      const flags = /^\(\?([is]*)(?:-([is]+))?([:)])/.exec(pattern.slice(index));
      if (!flags) throw new Error(`unsupported group in ${pattern}`);
      const next: Scope = { ...scope };
      for (const flag of flags[1] ?? "") next[flag === "i" ? "ci" : "s"] = true;
      for (const flag of flags[2] ?? "") next[flag === "i" ? "ci" : "s"] = false;
      if (flags[3] === ")") {
        scopes[scopes.length - 1] = next;
      } else {
        scopes.push(next);
        out += "(?:";
      }
      index += flags[0].length;
      continue;
    }
    if (char === ")") {
      if (scopes.length === 1) throw new Error(`unbalanced group in ${pattern}`);
      scopes.pop();
      out += ")";
      index += 1;
      continue;
    }
    if (char === ".") {
      out += scope.s ? "[\\s\\S]" : ".";
      index += 1;
      continue;
    }
    if (scope.ci && /[a-z]/i.test(char)) {
      out += `[${bothCases(char)}]`;
      index += 1;
      continue;
    }
    out += char;
    index += 1;
  }
  if (scopes.length !== 1) throw new Error(`unbalanced group in ${pattern}`);
  return out;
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
 * @throws {Error} When a regex uses unsupported RE2 syntax.
 */
function convertAllowlist(raw: RawAllowlist): SecretRuleAllowlist | undefined {
  const condition = raw.condition?.toUpperCase() === "AND" ? "AND" : "OR";
  if (condition === "AND" && ((raw.paths?.length ?? 0) > 0 || (raw.commits?.length ?? 0) > 0)) return undefined;
  const regexes = (raw.regexes ?? []).map(re2ToJavaScript);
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
 * @returns The converted rules and global allowlists.
 * @throws {Error} When a kept rule uses unsupported RE2 syntax.
 */
export function convertGitleaksConfig(config: unknown): SecretRuleSet {
  const { rules = [], allowlist, allowlists = [] } = config as { rules?: RawRule[]; allowlist?: RawAllowlist; allowlists?: RawAllowlist[] };
  const converted: SecretRule[] = [];
  for (const rule of rules) {
    if (rule.regex === undefined || rule.path !== undefined || rule.regex.includes(":{1,3}=")) continue;
    converted.push({
      id: rule.id,
      source: re2ToJavaScript(rule.regex),
      secretGroup: rule.secretGroup ?? 0,
      entropy: rule.entropy ?? 0,
      keywords: [...new Set((rule.keywords ?? []).map((word) => word.toLowerCase()))],
      allowlists: (rule.allowlists ?? []).map(convertAllowlist).filter((item) => item !== undefined),
    });
  }
  const global = [...(allowlist ? [allowlist] : []), ...allowlists].map(convertAllowlist).filter((item) => item !== undefined);
  return { rules: converted, allowlists: global };
}
