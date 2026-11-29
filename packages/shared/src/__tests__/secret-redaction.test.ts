// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * No secret leaves our processes as itself (inner#2244): every output runs
 * through these functions, which replace a secret with `[Redacted]` and keep
 * what tells on-call which service, which variable and what happened.
 */

import { afterEach, describe, expect, it } from "vitest";
import fc from "fast-check";

import {
  clearRegisteredSecrets,
  redactErrorInPlace,
  redactErrorText,
  redactText,
  redactValue,
  registerSecret,
} from "@shared/secret-redaction.js";

const KEY = "sk-or-v1-0123456789abcdef0123456789abcdef";
const SESSION_TOKEN = "f3b1c0de9a8b7c6d5e4f3a2b1c0d9e8f";

/**
 * Build an error shaped like drizzle-orm 0.45.2 `DrizzleQueryError` (errors.js:10-20).
 * @param params - The query parameters.
 * @param cause - The driver error underneath.
 * @returns The error.
 */
function drizzleQueryError(params: unknown[], cause?: Error): Error {
  const query = 'select "user_id" from "sessions" where "token" = $1';
  const err = new Error(`Failed query: ${query}\nparams: ${String(params)}`);
  Object.assign(err, { query, params, cause });
  return err;
}

/**
 * Build an error shaped like postgres.js 4.1.0 `PostgresError` for a unique violation.
 * @param value - The duplicated value the server echoes in `detail`.
 * @returns The error.
 */
function uniqueViolation(value: string): Error {
  const err = new Error('duplicate key value violates unique constraint "sessions_token_key"');
  err.name = "PostgresError";
  Object.assign(err, {
    severity: "ERROR",
    code: "23505",
    detail: `Key (token)=(${value}) already exists.`,
    where: `SQL statement with ${value}`,
    constraint_name: "sessions_token_key",
    table_name: "sessions",
    column_name: "token",
  });
  return err;
}

/**
 * Build an error shaped like an ioredis 5 reply error (DataHandler.js:40).
 * @param args - The command's arguments.
 * @returns The error.
 */
function redisReplyError(args: string[]): Error {
  const err = new Error("READONLY You can't write against a read only replica.");
  err.name = "ReplyError";
  Object.assign(err, { command: { name: "set", args } });
  return err;
}

afterEach(() => {
  clearRegisteredSecrets();
});

describe("redactText", () => {
  it("replaces a registered secret and its URL-encoded form", () => {
    registerSecret("p@ss/word+12345");
    const out = redactText("db=p@ss/word+12345 url=p%40ss%2Fword%2B12345");
    expect(out).not.toContain("p@ss/word+12345");
    expect(out).not.toContain("p%40ss%2Fword%2B12345");
    expect(out).toBe("db=[Redacted] url=[Redacted]");
  });

  it("leaves values under eight characters unregistered", () => {
    registerSecret("abc1234");
    expect(redactText("abc1234")).toBe("abc1234");
  });

  it("replaces the longer of two overlapping secrets whole", () => {
    registerSecret("12345678");
    registerSecret("12345678abcdefgh");
    expect(redactText("x 12345678abcdefgh y")).toBe("x [Redacted] y");
  });

  it("replaces a bearer token nobody registered", () => {
    const out = redactText(`request failed: Authorization: Bearer ${SESSION_TOKEN}`);
    expect(out).not.toContain(SESSION_TOKEN);
  });

  it("replaces a header line value", () => {
    for (const header of ["authorization", "x-api-key", "cookie", "set-cookie", "proxy-authorization"]) {
      const out = redactText(`${header}: ${SESSION_TOKEN}`);
      expect(out, header).not.toContain(SESSION_TOKEN);
      expect(out, header).toContain(header);
    }
  });

  it("replaces the password of a connection string and keeps host and variable name", () => {
    // Built from parts so the fixture is no connection string in the source.
    const password = "hunter2hunter2";
    const out = redactText(`Check DATABASE_URL: postgres://breatic:${password}@db.internal:5432/breatic`);
    expect(out).not.toContain("hunter2hunter2");
    expect(out).toContain("DATABASE_URL");
    expect(out).toContain("db.internal:5432/breatic");
  });

  it("replaces bearer and basic credentials in any case, after any space, and in a JSON header map", () => {
    for (const text of [
      `BEARER ${SESSION_TOKEN}`,
      `bearer ${SESSION_TOKEN}`,
      `Bearer\t${SESSION_TOKEN}`,
      `{"authorization":"bearer ${SESSION_TOKEN}"}`,
      `{"x-api-key": "${SESSION_TOKEN}"}`,
    ]) {
      expect(redactText(text), text).not.toContain(SESSION_TOKEN);
    }
    expect(redactText("Basic dXNlcjpwYXNzd29yZA")).toBe("Basic [Redacted]");
  });

  it("replaces a session cookie after a quoted cookie value, and inside a set-cookie array", () => {
    const session = "Xk9pQ2mZ7vR4tL8wN3sB5yH1";
    for (const text of [
      `Cookie: theme="dark"; breatic_session=${session}`,
      `{"headers":{"set-cookie":["breatic_session=${session}; Path=/; HttpOnly"]}}`,
      `curl -H "Cookie: breatic_session=${session}" https://app.example.test`,
    ]) {
      expect(redactText(text), text).not.toContain(session);
      expect(redactText(text), text).toContain("breatic_session=");
    }
  });

  it("replaces our own prefixed tokens wherever they appear", () => {
    for (const token of ["bsess_Xk9pQ2mZ7vR4tL8wN3sB5yH1aaaa", "breset_0f9e8d7c6b5a49382716abcd", "bshare_a1b2c3d4e5f6a7b8c9d0e1f2", "bhand_Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2"]) {
      for (const text of [`{ cookie: 'breatic_session=${token}' }`, `{"shareToken":"${token}"}`, `GET /x?share_token=${token}`, token]) {
        expect(redactText(text), text).not.toContain(token);
      }
    }
  });

  it("treats header names printed by util.inspect and curl cookie flags as header positions", () => {
    const value = "d803e86d-e368-4784-919c-632e0d2eb315.Xk9pQ2mZ7vR4";
    for (const text of [
      `{ cookie: 'breatic_session=${value}' }`,
      `{\n    host: 'example.test',\n    cookie: 'breatic_session=${value}'\n  }`,
      `Map(1) { 'cookie' => 'breatic_session=${value}' }`,
      `curl -b 'breatic_session=${value}' https://example.test`,
      `curl --cookie "breatic_session=${value}" https://example.test`,
    ]) {
      expect(redactText(text), text).not.toContain(value);
    }
  });

  it("finds a credential keyword inside an identifier", () => {
    const value = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0";
    for (const text of [`{"shareToken":"${value}"}`, `GET /invite?share_token=${value}`, `{"refresh_token":"${value}"}`, `client_secret=${value}`]) {
      expect(redactText(text), text).not.toContain(value);
    }
  });

  it("keeps a value that follows an identifier holding a credential word with only a space", () => {
    const text = "ingest_open_without_secret video/2026-10-26/11_e5a64d08-d9bb-443f-878f-53b093bdc682_open.mp4 8f1e2d3c4b5a6978-SJC";
    expect(redactText(text)).toBe(text);
  });

  it("ends a quoted header value where its own string ends", () => {
    const text = '{"cookie":"","task_id":"0f9e8d7c-6b5a-4938-a716-1234567890ab","model":"claude-sonnet-4-5-20250929","url":"https://api.example.test/v1"}';
    expect(redactText(text)).toBe(text);
    const withValue = '{"authorization":"Bearer Xk9pQ2mZ7vR4tL8wN3sB5yH1","task_id":"0f9e8d7c-6b5a-4938-a716-1234567890ab"}';
    const out = redactText(withValue);
    expect(out).not.toContain("Xk9pQ2mZ7vR4tL8wN3sB5yH1");
    expect(out).toContain('"task_id":"0f9e8d7c-6b5a-4938-a716-1234567890ab"');
  });

  it("judges only the value of a cookie pair, keeping its name", () => {
    const out = redactText("Cookie: breatic_session_production=Xk9pQ2mZ7vR4tL8wN3sB5yH1; breatic_consent=v2");
    expect(out).toContain("breatic_session_production=");
    expect(out).toContain("breatic_consent=v2");
    expect(out).not.toContain("Xk9pQ2mZ7vR4tL8wN3sB5yH1");
  });

  it("stays fast on long runs shaped like tokens and key blocks", () => {
    const started = performance.now();
    redactText("eyJ-".repeat(50_000));
    redactText("-----BEGIN PRIVATE KEY-----".repeat(8_000));
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("keeps the lines after a credential header whose value is empty", () => {
    const dump = "POST /v1 HTTP/1.1\r\nAuthorization:\r\nHost: api.example.com\r\n";
    expect(redactText(dump)).toBe(dump);
    expect(redactText("Missing header cookie:\nRequest id 1234 failed at step 3")).toBe("Missing header cookie:\nRequest id 1234 failed at step 3");
  });

  it("replaces the credential shapes in use: JWTs, base64, prefixed keys", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl";
    for (const [text, secret] of [
      [`Bearer ${jwt}`, jwt],
      ["Basic dXNlcjpwYXNz", "dXNlcjpwYXNz"],
      ["Basic dXNlcjpwYXNzd29yZA==", "dXNlcjpwYXNzd29yZA=="],
      ["bearer ghp_abcdefghijklmnopqrstuvwxyz0123", "ghp_abcdefghijklmnopqrstuvwxyz0123"],
      ["Bearer sk-or-v1-0123456789abcdef", "sk-or-v1-0123456789abcdef"],
    ] as const) {
      expect(redactText(text), text).not.toContain(secret);
    }
  });

  it("leaves the words basic and bearer in ordinary prose alone", () => {
    for (const text of [
      "The basic plan allows 3 runs; Bearer of bad news; a basic sketch of a cat; Basic Membership includes 4K",
      "This model supports only basic configuration.",
      "We need basic authentication.",
      "Grant basic read/write access",
      "a basic step-by-step guide",
      "basic internationalization; Basic Internationalization; Bearer responsibilities",
      "Learn basic TypeScript in a week.",
      "Generate a basic 1920x1080 landscape image",
      "生成一张 basic 1080x1920 竖版海报",
      "use the basic gpt-4o-mini model; Switch to basic gemini-2.5-flash.",
      "BASIC MEMBERSHIP; a basic PostgreSQL setup; Basic README.md; basic src/App.tsx file",
      "Authorization: pending review by admin",
      "I love cookie: oatmeal and raisin; Accept cookie: yes",
      "if (cookie === undefined) return;",
      "Error: authorization=denied for user",
      "HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Bearer\r\nContent-Type: application/json\r\n",
    ]) {
      expect(redactText(text), text).toBe(text);
    }
  });

  it("stays fast on a long run of address-like characters", () => {
    const long = "a".repeat(100_000);
    const started = performance.now();
    redactText(long);
    redactText(`x://${long}`);
    redactText(`x://u:${long}`);
    expect(performance.now() - started).toBeLessThan(200);
  });

  it("leaves ordinary text alone", () => {
    const text = "upstream openrouter answered 403: forbidden; tokens used 1200";
    expect(redactText(text)).toBe(text);
  });

  it("replaces a registered value inside JSON-escaped text", () => {
    registerSecret('quote"inside-secret');
    const line = JSON.stringify({ msg: 'got quote"inside-secret' });
    expect(redactText(line)).not.toContain(JSON.stringify('quote"inside-secret').slice(1, -1));
  });
});

describe("redactErrorInPlace", () => {
  it("redacts the same error object and keeps its kind", () => {
    registerSecret(KEY);
    const err = new TypeError(`bad ${KEY}`);
    const out = redactErrorInPlace(err);
    expect(out).toBe(err);
    expect(err).toBeInstanceOf(TypeError);
    expect(err.message).toBe("bad [Redacted]");
    expect(err.stack ?? "").not.toContain(KEY);
  });

  it("redacts an abort DOMException whose message has only a getter, and it stays readable", () => {
    registerSecret(KEY);
    const err = new DOMException(`stopped ${KEY}`, "AbortError");
    const out = redactErrorInPlace(err) as DOMException;
    expect(out).toBe(err);
    expect(out.name).toBe("AbortError");
    expect(out.message).toBe("stopped [Redacted]");
    expect(String(out)).toContain("AbortError");
  });

  it("drops drizzle parameters from the error itself", () => {
    const err = drizzleQueryError([SESSION_TOKEN]);
    redactErrorInPlace(err);
    expect(err.message).not.toContain(SESSION_TOKEN);
    expect(err.stack ?? "").not.toContain(SESSION_TOKEN);
  });

  it("hands back a real error for one that cannot be changed", () => {
    registerSecret(KEY);
    const err = Object.freeze(new Error(`frozen ${KEY}`));
    const out = redactErrorInPlace(err) as Error;
    expect(out).toBeInstanceOf(Error);
    expect(out.message).toBe("frozen [Redacted]");
  });

  it("redacts a thrown string", () => {
    registerSecret(KEY);
    expect(redactErrorInPlace(`raw ${KEY}`)).toBe("raw [Redacted]");
  });
});

describe("redactErrorText", () => {
  it("drops a drizzle query's parameters and keeps the query", () => {
    const out = redactErrorText(drizzleQueryError([SESSION_TOKEN, 42]));
    expect(out).not.toContain(SESSION_TOKEN);
    expect(out).toContain("Failed query:");
    expect(out).toContain('"sessions"');
  });

  it("drops the parameters of a drizzle error wrapped in another error's message", () => {
    const inner = drizzleQueryError([SESSION_TOKEN], new Error("connection terminated"));
    const outer = new Error(`settle failed: ${inner.message}: connection terminated`, { cause: inner });
    const out = redactErrorText(outer);
    expect(out).not.toContain(SESSION_TOKEN);
    expect(out).toContain("connection terminated");
  });

  it("replaces registered secrets and bearer tokens in a plain error", () => {
    registerSecret(KEY);
    const out = redactErrorText(new Error(`openrouter 401 with ${KEY}, Bearer ${SESSION_TOKEN}`));
    expect(out).not.toContain(KEY);
    expect(out).not.toContain(SESSION_TOKEN);
    expect(out).toContain("openrouter 401");
  });

  it("handles a thrown non-error", () => {
    registerSecret(KEY);
    expect(redactErrorText(`raw ${KEY}`)).toBe("raw [Redacted]");
  });
});

describe("redactValue", () => {
  it("replaces values of secret-named fields", () => {
    const out = redactValue({
      password: "hunter2hunter2",
      apiKey: "abc",
      api_key: "abc",
      sessionToken: "abc",
      authorization: "abc",
      cookie: "abc",
      privateKey: "abc",
      client_secret: "abc",
      signature: "abc",
      PROVIDER_KEY_SECRETS: { k1: "abc" },
      codeVerifier: "abc",
      headers: { Authorization: "abc", "x-api-key": "abc" },
    });
    expect(JSON.stringify(out)).not.toContain("abc");
    expect(JSON.stringify(out)).not.toContain("hunter2hunter2");
  });

  it("keeps fields whose name only contains such a word", () => {
    const value = {
      tokenCount: 3,
      input_tokens: 10,
      output_tokens: 20,
      authorName: "Ann",
      sessions: 2,
      storage_key: "assets/a.png",
      passed: true,
    };
    expect(redactValue(value)).toEqual(value);
  });

  it("does not change its input", () => {
    const value = { password: "hunter2hunter2", nested: { token: "t" } };
    redactValue(value);
    expect(value.password).toBe("hunter2hunter2");
    expect(value.nested.token).toBe("t");
  });

  it("drops ioredis command arguments and keeps the command name", () => {
    const out = redactValue({ err: redisReplyError(["breatic:session:" + SESSION_TOKEN, "1"]) });
    const text = JSON.stringify(out, ["err", "message", "name", "command", "args"]);
    expect(text).not.toContain(SESSION_TOKEN);
    expect((out.err as unknown as { command: { name: string } }).command.name).toBe("set");
  });

  it("drops drizzle parameters from the error, its message and its stack", () => {
    const err = drizzleQueryError([SESSION_TOKEN]);
    const out = redactValue(err) as Error & { params?: unknown };
    expect(out.message).not.toContain(SESSION_TOKEN);
    expect(out.stack ?? "").not.toContain(SESSION_TOKEN);
    expect(out.params).toBeUndefined();
  });

  it("drops drizzle parameters from an outer error's message and stack", () => {
    const inner = drizzleQueryError([SESSION_TOKEN]);
    const outer = new Error(`wrapped: ${inner.message}`, { cause: inner });
    const out = redactValue(outer);
    expect(out.message).not.toContain(SESSION_TOKEN);
    expect(out.stack ?? "").not.toContain(SESSION_TOKEN);
    expect((out.cause as Error).message).not.toContain(SESSION_TOKEN);
  });

  it("drops a postgres error's detail and where and keeps what names the constraint", () => {
    const out = redactValue(uniqueViolation(SESSION_TOKEN)) as Error & Record<string, unknown>;
    expect(JSON.stringify({ ...out, message: out.message, stack: out.stack })).not.toContain(SESSION_TOKEN);
    expect(out.code).toBe("23505");
    expect(out.constraint_name).toBe("sessions_token_key");
    expect(out.table_name).toBe("sessions");
    expect(out.column_name).toBe("token");
  });

  it("redacts errors under cause and errors", () => {
    registerSecret(KEY);
    const agg = new AggregateError([new Error(`one ${KEY}`)], "all failed", { cause: new Error(`two ${KEY}`) });
    const out = redactValue(agg);
    expect((out.errors[0] as Error).message).toBe("one [Redacted]");
    expect((out.cause as Error).message).toBe("two [Redacted]");
  });

  it("survives a cycle", () => {
    registerSecret(KEY);
    const a: Record<string, unknown> = { note: KEY };
    a.self = a;
    const out = redactValue(a);
    expect(out.note).toBe("[Redacted]");
  });

  it("keeps non-secret error fields so the log still says what happened", () => {
    const err = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" });
    const out = redactValue(err) as Error & { code?: string };
    expect(out.message).toBe("connect ECONNREFUSED 127.0.0.1:5432");
    expect(out.code).toBe("ECONNREFUSED");
    expect(out).toBeInstanceOf(Error);
  });

  it("never lets a registered secret through any nesting", () => {
    registerSecret(KEY);
    const leaf = fc.oneof(
      fc.string(),
      fc.integer(),
      fc.constant(KEY),
      fc.string().map((s) => `${s}${KEY}${s}`),
    );
    const tree = fc.letrec((tie) => ({
      node: fc.oneof(
        { depthSize: "small" },
        leaf,
        fc.array(tie("node"), { maxLength: 4 }),
        fc.dictionary(fc.string({ maxLength: 6 }), tie("node"), { maxKeys: 4 }),
      ),
    })).node;
    fc.assert(
      fc.property(tree, (value) => {
        expect(JSON.stringify(redactValue(value)) ?? "").not.toContain(KEY);
      }),
    );
  });
});
