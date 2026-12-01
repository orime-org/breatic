// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { SecretRule, SecretRuleSet } from "@shared/secret-rules/convert-gitleaks.js";
import { gitleaksSpans, type SecretSpan as Span } from "@shared/secret-rules/gitleaks-engine.js";
import { GITLEAKS_RULE_SET } from "@shared/secret-rules/gitleaks-rules.generated.js";

/**
 * Keeping secrets out of every output (inner#2244).
 *
 * Three layers, as GitHub Actions masks, Django's exception reporter filter
 * and Sentry's server-side scrubbing do between them: values this process
 * knows to be secret are replaced wherever they appear (`registerSecret`);
 * fields whose name says they hold a credential are replaced whatever their
 * value (`redactValue`); and text with a credential's shape (a provider key
 * the Gitleaks rules know, a bearer token, the password of a connection
 * string) is replaced by pattern (`redactText`). Third-party errors that copy a query's or a
 * command's arguments into themselves (drizzle-orm `DrizzleQueryError`,
 * postgres.js `PostgresError`, ioredis reply errors) lose those fields, and
 * drizzle's parameter segment is removed by value from every message that
 * repeats it, since a joined message has no boundary a pattern could find.
 */

/** What a secret is replaced with. */
const REDACTED = "[Redacted]";

/** Shorter values are common words, not secrets (GitLab's masked-variable minimum). */
const MIN_SECRET_LENGTH = 8;

/** How many registrations hold each secret; it is forgotten when the last one lets go. */
const holders = new Map<string, number>();

/** How many leading characters of a form are looked up before the whole form is compared. */
const HEAD_LENGTH = MIN_SECRET_LENGTH;

/** Every registered form by its first characters, with how many registered values give that form. */
const formsByHead = new Map<string, Map<string, number>>();

/**
 * Standard base64 of some bytes.
 * @param bytes - The bytes.
 * @returns Their base64 text, padded.
 */
function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * A value percent-encoded as the WHATWG URL parser encodes a query of a
 * special-scheme URL (the special-query percent-encode set: controls, space,
 * `"`, `#`, `<`, `>`, `'` and every non-ASCII byte), the form a secret takes
 * in `new URL(...).href`.
 * @param value - The value.
 * @returns Its query form.
 */
function urlQueryForm(value: string): string {
  let out = "";
  for (const byte of new TextEncoder().encode(value)) {
    const char = String.fromCharCode(byte);
    out += byte < 0x21 || byte > 0x7e || "\"#<>'".includes(char) ? `%${byte.toString(16).toUpperCase().padStart(2, "0")}` : char;
  }
  return out;
}

/**
 * Every form a secret takes in our outputs, as GitHub Actions' runner
 * registers each masked value through its value encoders
 * (`ValueEncoders.cs`): the value; its JSON string escape, once and again for
 * a message that is itself written as JSON; `encodeURIComponent`, the RFC 3986
 * form that also encodes `!'()*` (the runner's `UriDataEscape`), form encoding
 * and the WHATWG URL query form; standard and URL-safe base64 of the value
 * with its first zero, one or two bytes dropped
 * (`Base64StringEscapeShift1/2`), so its part of a longer base64 text, such
 * as the password of a Basic header, is found whatever comes before it.
 * @param value - The secret.
 * @returns Its forms of at least the minimum length.
 */
function encodedForms(value: string): string[] {
  const json = JSON.stringify(value).slice(1, -1);
  const forms = new Set([value, json, JSON.stringify(json).slice(1, -1), urlQueryForm(value)]);
  forms.add(new URLSearchParams({ v: value }).toString().slice(2));
  try {
    const component = encodeURIComponent(value);
    forms.add(component);
    forms.add(component.replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`));
  } catch {
    // An unpaired surrogate has no URL-encoded form; the other forms are still registered.
  }
  const bytes = new TextEncoder().encode(value);
  for (const shift of [0, 1, 2]) {
    const standard = base64Of(bytes.length > shift ? bytes.subarray(shift) : bytes);
    forms.add(standard);
    forms.add(standard.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""));
  }
  return [...forms].filter((form) => form.length >= MIN_SECRET_LENGTH);
}

/**
 * Count a form in or out of the head index.
 * @param form - The form.
 * @param change - 1 to add, -1 to remove.
 */
function indexForm(form: string, change: 1 | -1): void {
  const head = form.slice(0, HEAD_LENGTH);
  const byForm = formsByHead.get(head) ?? new Map<string, number>();
  const count = (byForm.get(form) ?? 0) + change;
  if (count > 0) byForm.set(form, count);
  else byForm.delete(form);
  if (byForm.size > 0) formsByHead.set(head, byForm);
  else formsByHead.delete(head);
}

/**
 * Register a secret value so every later redaction replaces it in each form
 * our outputs give it.
 * @param value - The secret.
 */
export function registerSecret(value: string): void {
  if (value.length < MIN_SECRET_LENGTH) return;
  const held = holders.get(value) ?? 0;
  holders.set(value, held + 1);
  if (held > 0) return;
  for (const form of encodedForms(value)) indexForm(form, 1);
}

/**
 * Let go of one registration of a secret, for a value that is no longer held;
 * the secret is forgotten once no registration holds it.
 * @param value - The secret.
 */
export function unregisterSecret(value: string): void {
  const held = holders.get(value);
  if (held === undefined) return;
  if (held > 1) {
    holders.set(value, held - 1);
    return;
  }
  holders.delete(value);
  for (const form of encodedForms(value)) indexForm(form, -1);
}

/**
 * Whether a value is registered now.
 * @param value - The value.
 * @returns True while some registration holds it.
 */
export function isRegisteredSecret(value: string): boolean {
  return holders.has(value);
}

/**
 * Forget every registered secret; for tests.
 */
export function clearRegisteredSecrets(): void {
  holders.clear();
  formsByHead.clear();
}

/**
 * Where the registered secrets are in a text: one pass over the text, each
 * position's first characters looked up in the head index, so the cost does
 * not grow with how many secrets are registered.
 * @param text - The text.
 * @returns The places of every registered form.
 */
function registeredSpans(text: string): Span[] {
  const spans: Span[] = [];
  if (formsByHead.size === 0) return spans;
  for (let at = 0; at + HEAD_LENGTH <= text.length; at++) {
    const byForm = formsByHead.get(text.slice(at, at + HEAD_LENGTH));
    if (byForm === undefined) continue;
    for (const form of byForm.keys()) if (text.startsWith(form, at)) spans.push([at, at + form.length]);
  }
  return spans;
}

/**
 * Replace the given places of a text, merging those that overlap or touch,
 * as GitHub Actions' secret masker replaces merged positions and leaves every
 * other character as it was.
 * @param text - The text.
 * @param spans - The places to replace.
 * @returns The text with each merged place replaced.
 */
function replaceSpans(text: string, spans: readonly Span[]): string {
  if (spans.length === 0) return text;
  const sorted = [...spans].sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let out = "";
  let kept = 0;
  let [start, end] = sorted[0]!;
  for (const [nextStart, nextEnd] of sorted.slice(1)) {
    if (nextStart <= end) {
      end = Math.max(end, nextEnd);
      continue;
    }
    out += text.slice(kept, start) + REDACTED;
    kept = end;
    [start, end] = [nextStart, nextEnd];
  }
  return out + text.slice(kept, start) + REDACTED + text.slice(end);
}

/**
 * Replace every registered secret in a piece of text.
 * @param text - The text.
 * @returns The text with each registered form replaced.
 */
export function redactRegistered(text: string): string {
  return replaceSpans(text, registeredSpans(text));
}

/**
 * Free text is redacted by what is known, never by guessing, and never by
 * decoding it first, as log redaction products do (GitHub Actions masks
 * registered values in each encoded form and fixed formats; Sentry Relay runs
 * only format rules on log and exception messages): registered values, tokens
 * we issue by their checksum, the Gitleaks rule set, and credentials with a
 * fixed format. Structured fields are redacted by name in `redactValue`.
 */

/** The prefix each kind of token we issue starts with; a token is found by this prefix and a checksum that holds (`ownTokenSpans`). */
export const OWN_TOKEN_PREFIXES = { session: "bsess_", reset: "breset_", share: "bshare_" } as const;

/** Random base64url characters in one of our tokens, before its checksum. */
const OWN_TOKEN_RANDOM_LENGTH = 37;

/** Base64url characters of the checksum that ends one of our tokens. */
const OWN_TOKEN_CHECKSUM_LENGTH = 6;

/** The base64url alphabet, in digit order. */
const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** CRC-32 (IEEE) lookup table. */
const CRC_TABLE = Array.from({ length: 256 }, (_unused, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

/**
 * The checksum of a token's prefix and random part: CRC-32 written as six
 * base64url digits, as GitHub and npm end their tokens with a CRC-32, so a
 * token is recognised in any text without looking at what surrounds it.
 * @param text - The prefix and the random part.
 * @returns Six base64url characters.
 */
function ownTokenChecksum(text: string): string {
  let crc = 0xffffffff;
  for (let index = 0; index < text.length; index++) crc = CRC_TABLE[(crc ^ text.charCodeAt(index)) & 0xff]! ^ (crc >>> 8);
  let value = (crc ^ 0xffffffff) >>> 0;
  let digits = "";
  for (let index = 0; index < OWN_TOKEN_CHECKSUM_LENGTH; index++) {
    digits = BASE64URL[value % 64]! + digits;
    value = Math.floor(value / 64);
  }
  return digits;
}

/**
 * One of our tokens: its kind's prefix, 37 random base64url characters and a
 * six-character checksum, 43 characters after the prefix.
 * @param kind - Which kind of token.
 * @param random - 37 random base64url characters.
 * @returns The token.
 * @throws {Error} When the random part is not 37 base64url characters.
 */
export function ownTokenFrom(kind: keyof typeof OWN_TOKEN_PREFIXES, random: string): string {
  if (random.length !== OWN_TOKEN_RANDOM_LENGTH || !/^[A-Za-z0-9_-]+$/.test(random)) {
    throw new Error("a token's random part is 37 base64url characters");
  }
  const head = `${OWN_TOKEN_PREFIXES[kind]}${random}`;
  return head + ownTokenChecksum(head);
}

/** Where a prefix of one of our tokens appears. */
const OWN_TOKEN_PREFIX = new RegExp(Object.values(OWN_TOKEN_PREFIXES).join("|"), "g");

/**
 * Where our tokens whose checksum holds are, wherever they stand.
 * @param text - The text.
 * @returns Their places.
 */
function ownTokenSpans(text: string): Span[] {
  const spans: Span[] = [];
  OWN_TOKEN_PREFIX.lastIndex = 0;
  for (let found = OWN_TOKEN_PREFIX.exec(text); found !== null; found = OWN_TOKEN_PREFIX.exec(text)) {
    const randomStart = found.index + found[0].length;
    const random = text.slice(randomStart, randomStart + OWN_TOKEN_RANDOM_LENGTH);
    const checksumEnd = randomStart + OWN_TOKEN_RANDOM_LENGTH + OWN_TOKEN_CHECKSUM_LENGTH;
    const checksum = text.slice(randomStart + OWN_TOKEN_RANDOM_LENGTH, checksumEnd);
    if (checksum.length === OWN_TOKEN_CHECKSUM_LENGTH && /^[A-Za-z0-9_-]+$/.test(random + checksum)
      && ownTokenChecksum(found[0] + random) === checksum) {
      spans.push([found.index, checksumEnd]);
      OWN_TOKEN_PREFIX.lastIndex = checksumEnd;
    }
  }
  return spans;
}

/**
 * The OpenRouter key, which the Gitleaks rule set has no rule for, written
 * as Gitleaks writes a unique-token rule (`GenerateUniqueTokenRegex`: a word
 * boundary before, a quote, space, semicolon, escaped line break or the end
 * after).
 */
const OPENROUTER_RULE: SecretRule = {
  id: "openrouter-api-key",
  source: String.raw`\b(sk-or-v1-[0-9a-f]{64})(?:[\x60'"\s;]|\\[nr]|$)`,
  secretGroup: 1,
  entropy: 0,
  keywords: ["sk-or-v1-"],
  allowlists: [],
};

/** The Gitleaks rules with the OpenRouter key added, built when first used. */
let formatRules: SecretRuleSet | undefined;

/**
 * The format rules: the Gitleaks rules and the OpenRouter key, under the
 * Gitleaks global allowlists. Built on first use, so a bundle that never
 * redacts (the web app) drops the rule table.
 * @returns The rule set.
 */
function formatRuleSet(): SecretRuleSet {
  formatRules ??= { ...GITLEAKS_RULE_SET, rules: [...GITLEAKS_RULE_SET.rules, OPENROUTER_RULE] };
  return formatRules;
}

/**
 * `Bearer <token>` with `authorization` at most 30 characters before it on
 * the same line, as Datadog's Bearer Token Scanner gates on that keyword.
 * The token is RFC 6750's b64token, so it ends at a space, quote, comma or
 * semicolon.
 */
const BEARER_TOKEN = /(?<=authorization[^\r\n]{0,30})\b(bearer[ \t]+)([A-Za-z0-9\-._~+/]+=*)/gi;

/** `Basic <base64>`: replaced when the base64 decodes to `user:password` (RFC 7617). */
const BASIC_CREDENTIALS = /\b([Bb][Aa][Ss][Ii][Cc][ \t]+)([A-Za-z0-9+/]+={0,2})(?![A-Za-z0-9+/=])/g;

/**
 * Whether a base64 string decodes to printable `user:password`.
 * @param value - The base64 text.
 * @returns True for Basic credentials.
 */
function isBasicCredentials(value: string): boolean {
  const bare = value.replace(/=+$/, "");
  if (bare.length < 8 || bare.length % 4 === 1) return false;
  let decoded: string;
  try {
    // Senders often leave the padding off; it is put back before decoding.
    decoded = atob(bare + "=".repeat((4 - (bare.length % 4)) % 4));
  } catch {
    // Not base64.
    return false;
  }
  return decoded.includes(":") && /^[\x20-\x7e]+$/.test(decoded);
}
/**
 * The password of `scheme://user:password@host`. User and password hold only
 * RFC 3986 userinfo characters (section 3.2.1: unreserved, percent-encoded,
 * sub-delims, and `:` in the password), as Sentry Relay's `URL_AUTH_REGEX`,
 * TruffleHog's URI detector and Go's `net/url` read them, so prose next to a
 * URL is never taken in; the match starts at `://`, as detect-secrets'
 * BasicAuthDetector does, so whatever text the scheme is glued to does not
 * matter, and a `%XX` is part of the password.
 */
const URL_PASSWORD = /(:\/\/[A-Za-z0-9\-._~%!$&'()*+,;=]*):([A-Za-z0-9\-._~%!$&'()*+,;=:]+)@/g;

/**
 * Where the secrets in a text are, by every rule: registered values, our own
 * tokens, the Gitleaks rules and the OpenRouter key, bearer and basic
 * credentials and connection-string passwords.
 * @param text - The text.
 * @returns The places of the secrets.
 */
function secretSpans(text: string): Span[] {
  const spans: Span[] = [...registeredSpans(text), ...ownTokenSpans(text), ...gitleaksSpans(text, formatRuleSet())];
  for (const match of text.matchAll(BEARER_TOKEN)) {
    const end = match.index + match[0].length;
    spans.push([end - match[2]!.length, end]);
  }
  for (const match of text.matchAll(BASIC_CREDENTIALS)) {
    if (!isBasicCredentials(match[2]!)) continue;
    const end = match.index + match[0].length;
    spans.push([end - match[2]!.length, end]);
  }
  for (const match of text.matchAll(URL_PASSWORD)) {
    const start = match.index + match[1]!.length + 1;
    spans.push([start, start + match[2]!.length]);
  }
  return spans;
}

/**
 * Redact secrets from a piece of text: every rule reports where its secrets
 * are, and only those places are replaced.
 * @param text - The text.
 * @returns The redacted text.
 */
export function redactText(text: string): string {
  return replaceSpans(text, secretSpans(text));
}

/**
 * The parameter segment a drizzle-orm `DrizzleQueryError` appends to its message
 * (drizzle-orm 0.45.2 errors.js: `Failed query: ${query}\nparams: ${params}`),
 * read from the error or from the record a serializer made of it, whose
 * message may go on with its causes' messages.
 * @param value - Anything.
 * @returns The exact segment, or undefined when the value is not such an error.
 */
function drizzleParamsSegment(value: unknown): string | undefined {
  if (!(value instanceof Error) && !isPlainRecord(value)) return undefined;
  const { query, params, message } = value as { query?: unknown; params?: unknown; message?: unknown };
  if (typeof query !== "string" || !Array.isArray(params) || typeof message !== "string") return undefined;
  let segment: string;
  try {
    segment = `\nparams: ${String(params)}`;
  } catch {
    // A parameter that cannot become text cannot appear in the message either.
    return undefined;
  }
  return message.includes(segment) ? segment : undefined;
}

/**
 * Every drizzle parameter segment anywhere in a value, longest first.
 * @param value - The value about to be redacted.
 * @returns The segments.
 */
function drizzleSegmentsIn(value: unknown): string[] {
  const found = new Set<string>();
  const seen = new WeakSet<object>();
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const next = stack.pop();
    if (typeof next !== "object" || next === null || seen.has(next)) continue;
    seen.add(next);
    const segment = drizzleParamsSegment(next);
    if (segment !== undefined && segment !== "\nparams: ") found.add(segment);
    if (Array.isArray(next)) stack.push(...next);
    else if (next instanceof Error) {
      // Own names include the non-enumerable `cause`, `errors` and `stack` as well.
      for (const key of Object.getOwnPropertyNames(next)) stack.push((next as unknown as Record<string, unknown>)[key]);
    } else if (isPlainRecord(next)) stack.push(...Object.values(next));
  }
  return [...found].sort((a, b) => b.length - a.length);
}

/**
 * Remove drizzle parameter segments from a piece of text, then redact it.
 * @param text - The text.
 * @param segments - The segments to remove.
 * @returns The redacted text.
 */
function redactWith(text: string, segments: readonly string[]): string {
  let out = text;
  for (const segment of segments) if (out.includes(segment)) out = out.split(segment).join(`\nparams: ${REDACTED}`);
  return redactText(out);
}

/**
 * Redact secrets from an error's message, for an output that takes text only.
 * @param err - What was thrown.
 * @returns The redacted message.
 */
export function redactErrorText(err: unknown): string {
  if (!(err instanceof Error)) return redactText(String(err));
  return redactWith(err.message, drizzleSegmentsIn(err));
}

/** Words that, as the last word of a field's name, say the field holds a credential. */
const SECRET_LAST_WORDS = new Set([
  "pass", "passwd", "password", "passphrase", "secret", "token", "auth", "authorization",
  "cookie", "cookies", "credential", "credentials", "signature", "session", "verifier", "nonce",
  "apikey", "secrets",
]);

/** Pairs of last words that say the same (`apiKey`, `x-api-key`, `privateKey`). */
const SECRET_LAST_PAIRS = new Set(["api key", "private key", "access key", "secret key", "signing key"]);

/**
 * Whether a field's name says it holds a credential. Only the last word of
 * the name counts, so `sessionToken` does and `tokenCount`, `input_tokens` or
 * `authorName` do not.
 * @param name - The field name.
 * @returns True for a credential name.
 */
function isSecretFieldName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
  const last = words.at(-1);
  if (last === undefined) return false;
  return SECRET_LAST_WORDS.has(last) || SECRET_LAST_PAIRS.has(words.slice(-2).join(" "));
}

/**
 * Whether a value is a plain record (an object literal or one with no prototype).
 * @param value - Anything.
 * @returns True for a plain record.
 */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** A SQLSTATE code, as postgres.js copies it onto its errors. */
const SQLSTATE = /^[0-9A-Z]{5}$/;

/**
 * Fields a known third-party error copies a query's or command's arguments into.
 * @param record - The error, or the plain record a serializer made of one.
 * @returns The field names to drop.
 */
function argumentFieldsOf(record: Record<string, unknown>): ReadonlySet<string> {
  const drop = new Set<string>();
  // drizzle-orm DrizzleQueryError: the query's parameters.
  if (typeof record.query === "string" && Array.isArray(record.params)) drop.add("params");
  // postgres.js PostgresError: `detail` and `where` repeat the values a constraint or a statement saw.
  const isPostgres =
    record.name === "PostgresError" ||
    record.type === "PostgresError" ||
    (typeof record.severity === "string" && typeof record.code === "string" && SQLSTATE.test(record.code));
  if (isPostgres) {
    drop.add("detail");
    drop.add("where");
  }
  return drop;
}

/**
 * Redact secrets from any value, returning a copy: strings by text, fields by
 * name, the argument fields of known third-party errors dropped, errors kept
 * as errors of the same kind. Its input is left unchanged.
 * @param value - The value.
 * @param origin - The error the value was made from, when that is not inside
 *   it (an error-monitoring event carries its exception as text only), whose
 *   drizzle parameter segments are removed from the value's text as well.
 * @returns The redacted copy.
 */
export function redactValue<T>(value: T, origin?: unknown): T {
  const segments = [...new Set([...drizzleSegmentsIn(value), ...drizzleSegmentsIn(origin)])].sort((a, b) => b.length - a.length);
  const copies = new WeakMap<object, unknown>();

  /**
   * Copy one value.
   * @param input - The value.
   * @returns Its redacted copy.
   */
  function copy(input: unknown): unknown {
    if (typeof input === "string") return redactWith(input, segments);
    if (typeof input !== "object" || input === null) return input;
    const done = copies.get(input);
    if (done !== undefined) return done;
    if (Array.isArray(input)) {
      const out: unknown[] = [];
      copies.set(input, out);
      for (const item of input) out.push(copy(item));
      return out;
    }
    if (input instanceof Error) {
      const out = Object.create(Object.getPrototypeOf(input) as object) as Record<string, unknown>;
      copies.set(input, out);
      const source = input as unknown as Record<string, unknown>;
      const keys = new Set(Object.getOwnPropertyNames(input));
      copyFields(source, out, keys);
      return out;
    }
    if (!isPlainRecord(input)) return input;
    const out: Record<string, unknown> = {};
    copies.set(input, out);
    copyFields(input, out, new Set(Object.keys(input)));
    return out;
  }

  /**
   * Copy the named fields of one record into another.
   * @param source - The record read.
   * @param out - The record written.
   * @param keys - The fields to copy.
   */
  function copyFields(source: Record<string, unknown>, out: Record<string, unknown>, keys: ReadonlySet<string>): void {
    const drop = argumentFieldsOf(source);
    for (const key of keys) {
      if (drop.has(key)) continue;
      const field = source[key];
      let next: unknown;
      if (isSecretFieldName(key)) next = REDACTED;
      else if (key === "command" && isPlainRecord(field) && Array.isArray(field.args)) {
        // ioredis reply errors: the command's name tells what failed, its arguments carry keys and values.
        const { args: _args, ...rest } = field;
        next = copy(rest);
      } else next = copy(field);
      Object.defineProperty(out, key, { value: next, writable: true, enumerable: true, configurable: true });
    }
  }

  return copy(value) as T;
}

/**
 * Take the secrets out of a thrown value before it is handed on, keeping the
 * same error object so whoever reads it next still sees its kind and fields.
 * `message` and `stack` are defined on the object itself, which also works for
 * an error whose prototype has only getters for them (`DOMException`); an
 * error that cannot be changed is replaced by a plain one with its name.
 * @param thrown - What was thrown.
 * @returns The same error redacted, a replacement for a frozen one, or a redacted copy of anything else.
 */
export function redactErrorInPlace(thrown: unknown): unknown {
  if (typeof thrown === "string") return redactText(thrown);
  if (!(thrown instanceof Error)) return redactValue(thrown);
  const segments = drizzleSegmentsIn(thrown);
  const message = redactWith(thrown.message, segments);
  const stack = thrown.stack === undefined ? undefined : redactWith(thrown.stack, segments);
  try {
    Object.defineProperty(thrown, "message", { value: message, writable: true, configurable: true });
    if (stack !== undefined) Object.defineProperty(thrown, "stack", { value: stack, writable: true, configurable: true });
    return thrown;
  } catch {
    // A frozen or sealed error keeps its words; a plain error with its name goes in its place.
    return Object.assign(new Error(message), { name: thrown.name, stack });
  }
}
