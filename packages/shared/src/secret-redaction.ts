// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Keeping secrets out of every output (inner#2244).
 *
 * Three layers, as GitHub Actions masks, Django's exception reporter filter
 * and Sentry's server-side scrubbing do between them: values this process
 * knows to be secret are replaced wherever they appear (`registerSecret`);
 * fields whose name says they hold a credential are replaced whatever their
 * value (`redactValue`); and text with a credential's shape (a bearer token,
 * a credential header, the password of a connection string) is replaced by
 * pattern (`redactText`). Third-party errors that copy a query's or a
 * command's arguments into themselves (drizzle-orm `DrizzleQueryError`,
 * postgres.js `PostgresError`, ioredis reply errors) lose those fields, and
 * drizzle's parameter segment is removed by value from every message that
 * repeats it, since a joined message has no boundary a pattern could find.
 */

/** What a secret is replaced with. */
const REDACTED = "[Redacted]";

/** Shorter values are common words, not secrets (GitLab's masked-variable minimum). */
const MIN_SECRET_LENGTH = 8;

/** Every form of every registered secret, by the value it came from. */
const registered = new Map<string, readonly string[]>();

/** Registered forms, longest first; rebuilt on change. */
let forms: readonly string[] | null = null;

/**
 * Register a secret value so every later redaction replaces it, together with
 * its URL-encoded form and the form it takes inside a JSON string.
 * @param value - The secret.
 */
export function registerSecret(value: string): void {
  if (value.length < MIN_SECRET_LENGTH || registered.has(value)) return;
  const variants = new Set([value, JSON.stringify(value).slice(1, -1)]);
  try {
    variants.add(encodeURIComponent(value));
  } catch {
    // An unpaired surrogate has no URL-encoded form; the value itself is still registered.
  }
  registered.set(value, [...variants]);
  forms = null;
}

/**
 * Forget a registered secret, for a value that is no longer held.
 * @param value - The secret.
 */
export function unregisterSecret(value: string): void {
  if (registered.delete(value)) forms = null;
}

/**
 * Forget every registered secret; for tests.
 */
export function clearRegisteredSecrets(): void {
  registered.clear();
  forms = null;
}

/**
 * Replace every registered secret in a piece of text.
 * @param text - The text.
 * @returns The text with each registered form replaced.
 */
export function redactRegistered(text: string): string {
  forms ??= [...registered.values()].flat().sort((a, b) => b.length - a.length);
  let out = text;
  for (const form of forms) if (out.includes(form)) out = out.split(form).join(REDACTED);
  return out;
}

/**
 * Text redaction follows the industry practice for free text: values that
 * are known (registered) are replaced by value, credentials with a known
 * format are replaced wherever they appear, and anything else only when a
 * credential word, a separator and a random-looking value come together,
 * as Gitleaks' generic rule does (keyword, assignment, Shannon entropy of at
 * least 3.5, all-letter values let through). Case and punctuation never
 * decide whether a word is a credential, so ordinary words, model names and
 * resolutions stay as they are.
 */

/** How long a value must be, and how random, before it is taken for a credential without a known format. */
const MIN_RANDOM_LENGTH = 16;
const MIN_RANDOM_ENTROPY = 3.5;

/**
 * Whether a value looks like a random credential: long enough, not only
 * letters, and with high Shannon entropy per character.
 * @param value - The candidate.
 * @returns True for a random-looking value.
 */
function looksRandom(value: string): boolean {
  if (value.length < MIN_RANDOM_LENGTH || /^[A-Za-z]+$/.test(value)) return false;
  const counts = new Map<string, number>();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const share = count / value.length;
    entropy -= share * Math.log2(share);
  }
  return entropy >= MIN_RANDOM_ENTROPY;
}

/** Credentials with a known format, replaced wherever they appear. */
/** The prefix each kind of token we issue starts with; the redactor replaces any text that carries one. */
export const OWN_TOKEN_PREFIXES = { session: "bsess_", reset: "breset_", share: "bshare_", handoff: "bhand_" } as const;

const KNOWN_FORMATS: readonly RegExp[] = [
  // A JSON Web Token: three base64url parts, the first two encoded JSON.
  // Our own tokens, which carry a fixed prefix so they are found exactly.
  new RegExp(`\\b(?:${Object.values(OWN_TOKEN_PREFIXES).join("|")})[A-Za-z0-9_-]{20,}`, "g"),
  // A JSON Web Token: three base64url parts, the first two encoded JSON. It starts only where a run of
  // token characters starts, or a long run would be tried from every position.
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  // A PEM private key block, with real or escaped line breaks inside.
  /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:(?!-----BEGIN )[\s\S])*?-----END [A-Z ]*PRIVATE KEY-----/g,
  // Vendor-prefixed keys: OpenAI and OpenRouter and Anthropic, GitHub, AWS, Google, Slack.
  /\b(?:sk-(?:or-v1-|ant-|proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,})/g,
];

/** `Basic <base64>`: replaced when the base64 decodes to `user:password` (RFC 7617). */
const BASIC_CREDENTIALS = /\b([Bb][Aa][Ss][Ii][Cc][ \t]+)([A-Za-z0-9+/]{8,}={0,2})(?![A-Za-z0-9+/=])/g;

/**
 * Whether a base64 string decodes to printable `user:password`.
 * @param value - The base64 text.
 * @returns True for Basic credentials.
 */
function isBasicCredentials(value: string): boolean {
  const bare = value.replace(/=+$/, "");
  if (bare.length % 4 === 1) return false;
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
 * A credential word, alone or inside an identifier (`share_token`,
 * `sessionToken`, as Gitleaks' generic rule allows), a separator on the same
 * line, and the value after it. Only the word alone may be followed by a bare
 * space (`Bearer x`); an identifier needs `:` or `=`, as in Gitleaks.
 */
const CREDENTIAL_ASSIGNMENT =
  /(?<![\w.-])([\w.-]{0,40}?(bearer|token|api[-_ ]?key|secret|password|passwd|session|auth)[\w.-]{0,20})(\\?["']?(?:[ \t]*[:=][ \t]*|[ \t]+)\\?["']?)(?=([A-Za-z0-9\-._~+/]+=*))/gi;

/**
 * A credential header in a header position (the start of a line, a JSON or
 * object key as JSON or `util.inspect` prints it, a `Map` entry, a curl `-H`
 * argument) with its value: a quoted string or an array up to its own end,
 * otherwise the rest of the line.
 */
const CREDENTIAL_HEADER =
  /(?<=(?:^|[\r\n{,[(])[ \t]{0,32}|["']|-H[ \t]{1,32}["']?)(proxy-authorization|authorization|set-cookie|cookie|x-api-key|api-key|x-goog-api-key|x-auth-token)(\\?["']?[ \t]*(?::(?!=)|=>))([ \t]*(?:\\?"(?:[^"\\\r\n]|\\.)*?\\?"|'(?:[^'\\\r\n]|\\.)*'|\[[^\]\r\n]*\]|[^\r\n]*))/gim;

/** A curl cookie argument (`-b`, `--cookie`) and its value. */
const CURL_COOKIE = /(?<![\w-])(-b|--cookie)([ \t]{1,32}["']?)([^"'\s]+)/g;

/** The pieces of a header value judged one by one: cookie values, array items, scheme and token. */
const HEADER_VALUE_PIECE = /[A-Za-z0-9\-._~+/]+=*/g;

/**
 * Each random-looking value after a credential word replaced. A match takes
 * only the word and its separator, so a value that stays (the `Bearer` after
 * `Authorization:`) is itself scanned for a credential word.
 * @param text - The text.
 * @returns The text with those values replaced.
 */
function redactAssignments(text: string): string {
  let out = "";
  let at = 0;
  for (const match of text.matchAll(CREDENTIAL_ASSIGNMENT)) {
    const [, name = "", word = "", separator = "", value = ""] = match;
    const start = match.index + match[0].length;
    if (start < at || !looksRandom(value)) continue;
    if (name.length !== word.length && !/[:=]/.test(separator)) continue;
    out += text.slice(at, start) + REDACTED;
    at = start + value.length;
  }
  return out + text.slice(at);
}

/**
 * A header value with each random-looking piece replaced; the name of a
 * `name=value` pair is kept, since only its value is the credential.
 * @param value - The header value.
 * @returns The value with its credentials replaced.
 */
function redactHeaderValue(value: string): string {
  return value.replace(HEADER_VALUE_PIECE, (piece: string, offset: number) =>
    (piece.endsWith("=") && /[^\s;,"'\]]/.test(value.charAt(offset + piece.length))) || !looksRandom(piece) ? piece : REDACTED);
}

/**
 * The password of `scheme://user:password@host`. The scheme starts only where
 * a run of scheme characters starts, or a long run of them would be tried from
 * every position and the match would take quadratic time.
 */
const URL_PASSWORD = /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/[^\s:@/"'\\]*):([^\s@/"'\\]+)@/gi;

/**
 * Redact secrets from a piece of text: registered values, bearer and basic
 * credentials, credential headers and connection-string passwords.
 * @param text - The text.
 * @returns The redacted text.
 */
export function redactText(text: string): string {
  let out = redactRegistered(text);
  for (const format of KNOWN_FORMATS) out = out.replace(format, REDACTED);
  out = out.replace(BASIC_CREDENTIALS, (whole, scheme: string, value: string) =>
    isBasicCredentials(value) ? `${scheme}${REDACTED}` : whole);
  out = redactAssignments(out);
  out = out.replace(CREDENTIAL_HEADER, (_whole, name: string, separator: string, value: string) => `${name}${separator}${redactHeaderValue(value)}`);
  out = out.replace(CURL_COOKIE, (_whole, flag: string, separator: string, value: string) => `${flag}${separator}${redactHeaderValue(value)}`);
  return out.replace(URL_PASSWORD, `$1:${REDACTED}@`);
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
