// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * No secret leaves our processes as itself (inner#2244): every output runs
 * through these functions, which replace a secret with `[Redacted]` and keep
 * what tells on-call which service, which variable and what happened.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import fc from "fast-check";

import {
  clearRegisteredSecrets,
  unregisterSecret,
  redactErrorInPlace,
  redactErrorText,
  redactText,
  ownTokenFrom,
  redactValue,
  registerSecret,
} from "@shared/secret-redaction.js";

const KEY = "sk-or-v1-0123456789abcdef0123456789abcdef";
const SESSION_TOKEN = "f3b1c0de9a8b7c6d5e4f3a2b1c0d9e8f";
/** A GitHub token in its published shape, built from parts so no credential is written literally. */
const GITHUB_TOKEN = ["ghp", "_", "Zx9QwErTy7UiOp3AsDfG", "h5JkLzXcVbNm2Q8w"].join("");
/** 37 random base64url characters, the random part of one of our tokens. */
const RANDOM_BODY = "OZAJrjUJjr2P-9H_I5PoliCDRcYdkBTC-DC6L";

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

const gitleaksSamples = JSON.parse(readFileSync(resolve(__dirname, "../secret-rules/__tests__/gitleaks-samples.json"), "utf8")) as {
  rules: Record<string, { tps: string[] }>;
};

/**
 * The last true positive Gitleaks validates a rule with.
 * @param id - The Gitleaks rule id.
 * @returns The sample.
 */
function gitleaksSample(id: string): string {
  return Buffer.from(gitleaksSamples.rules[id]!.tps.at(-1)!, "base64").toString("utf8");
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

  it("replaces the password of a connection string and keeps host and variable name", () => {
    // Built from parts so the fixture is no connection string in the source.
    const password = "hunter2hunter2";
    const out = redactText(`Check DATABASE_URL: postgres://breatic:${password}@db.internal:5432/breatic`);
    expect(out).not.toContain("hunter2hunter2");
    expect(out).toContain("DATABASE_URL");
    expect(out).toContain("db.internal:5432/breatic");
  });

  it("replaces bearer credentials in any case, after any space and in a JSON header map, and a basic credential", () => {
    for (const text of [
      `AUTHORIZATION: BEARER ${SESSION_TOKEN}`,
      `authorization: bearer ${SESSION_TOKEN}`,
      `Authorization:  Bearer\t${SESSION_TOKEN}`,
      `{"authorization":"bearer ${SESSION_TOKEN}"}`,
    ]) {
      expect(redactText(text), text).not.toContain(SESSION_TOKEN);
    }
    expect(redactText("Basic dXNlcjpwYXNzd29yZA")).toBe("Basic [Redacted]");
  });

  it("replaces our own tokens wherever they appear, whatever comes right before or after them", () => {
    for (const kind of ["session", "reset", "share"] as const) {
      const token = ownTokenFrom(kind, RANDOM_BODY);
      for (const text of [
        token,
        `Cookie: theme=dark; breatic_session=${token}`,
        `{"headers":{"set-cookie":["breatic_session=${token}; Path=/; HttpOnly"]}}`,
        `{\n  'set-cookie': [\n    'breatic_session=${token}; Path=/'\n  ]\n}`,
        `{ cookie: 'breatic_session=${token}' }`,
        `curl -b 'theme=dark; breatic_session=${token}' https://app.example.test`,
        `{"shareToken":"${token}"}`,
        `https://app.example.test/login?next=%2Fdecision%3Ftoken%3D${token}`,
        `{"msg":"copied link\\n${token}"}`,
        `${token}${ownTokenFrom("session", RANDOM_BODY.split("").reverse().join(""))}`,
        `${token}x`,
        `1${token}_`,
      ]) {
        expect(redactText(text), text).not.toContain(token);
      }
    }
  });

  it("stops a bearer token where its quoted value ends", () => {
    const out = redactText(`{"authorization":"Bearer ${SESSION_TOKEN}","taskId":"0f9e8d7c-6b5a-4938-a716-1234567890ab"}`);
    expect(out).not.toContain(SESSION_TOKEN);
    expect(out).toContain('"taskId":"0f9e8d7c-6b5a-4938-a716-1234567890ab"');
  });

  it("leaves ids, paths and header-shaped text that carry no known credential alone", () => {
    for (const text of [
      "author_id=3f2a9c1e-7b4d-4e8a-9c2f-1d5e6a7b8c9d project_id=3f2a9c1e-7b4d-4e8a-9c2f-1d5e6a7b8c9d",
      "authorId=3f2a9c1e-7b4d-4e8a-9c2f-1d5e6a7b8c9d; authority: login.microsoftonline.com/3f2a9c1e-7b4d-4e8a-9c2f-1d5e6a7b8c9d",
      "tokenizer_path=models/qwen2.5-7b/tokenizer.json auth_mode=openrouter/deepseek/deepseek-v3.2-exp",
      "session_dir=/var/lib/breatic/sessions/2026-11-29T10-00-00Z",
      '{"cookie":null,"userId":"3f2a9c1e-7b4d-4e8a-9c2f-1d5e6a7b8c9d","requestId":"req_01JDX9ZK3V8Q"}',
      '{"cookie":"","task_id":"0f9e8d7c-6b5a-4938-a716-1234567890ab","model":"claude-sonnet-4-5-20250929"}',
      "curl --cookie /home/u/.config/app/cookie_jar_2025-11-29.txt https://x.example.test",
      "Set-Cookie: sid=short; Path=/api/projects/3f2a9c1e-7b4d-4e8a-9c2f-1d5e6a7b8c9d/spaces; HttpOnly",
      "ingest_open_without_secret video/2026-10-26/11_e5a64d08-d9bb-443f-878f-53b093bdc682_open.mp4 8f1e2d3c4b5a6978-SJC",
      "Cookie: breatic_session_production=3f2a9c1e-7b4d-4e8a-9c2f-1d5e6a7b8c9d; breatic_consent=v2.analytics.1732870000",
    ]) {
      expect(redactText(text), text).toBe(text);
    }
  });

  it("grows linearly on long runs shaped like tokens and key blocks", () => {
    // The fastest of three runs at each size, so a busy machine's pauses do not count.
    const fastest = (times: number): number => {
      let best = Infinity;
      for (let run = 0; run < 3; run++) {
        const started = performance.now();
        redactText("eyJ-".repeat(6_250 * times));
        redactText("-----BEGIN PRIVATE KEY-----".repeat(1_000 * times));
        best = Math.min(best, performance.now() - started);
      }
      return best;
    };
    // Sixteen times the text measured about 26 times the time, and a quadratic scan about 270. The bound sits about
    // three times from each, so a busy runner's noise crosses neither.
    expect(fastest(16)).toBeLessThan(fastest(1) * 80);
  });

  it("keeps the lines after a credential header whose value is empty", () => {
    const dump = "POST /v1 HTTP/1.1\r\nAuthorization:\r\nHost: api.example.com\r\n";
    expect(redactText(dump)).toBe(dump);
    expect(redactText("Missing header cookie:\nRequest id 1234 failed at step 3")).toBe("Missing header cookie:\nRequest id 1234 failed at step 3");
  });

  it("keeps a value registered twice until both registrations let go of it", () => {
    registerSecret("shared_value_registered_twice_01");
    registerSecret("shared_value_registered_twice_01");
    unregisterSecret("shared_value_registered_twice_01");
    expect(redactText("bad key shared_value_registered_twice_01")).toBe("bad key [Redacted]");
    unregisterSecret("shared_value_registered_twice_01");
    expect(redactText("bad key shared_value_registered_twice_01")).toBe("bad key shared_value_registered_twice_01");
  });

  it("costs about the same per line with ten or ten thousand values registered, and still finds them glued to other text", () => {
    const line = JSON.stringify({ level: 50, userId: crypto.randomUUID(), path: "/api/v1/projects", msg: "request_failed", err: { message: "x".repeat(300) } });
    // The fastest of several batches, so a busy machine's pauses do not count.
    const perLine = (): number => {
      for (let i = 0; i < 300; i++) redactText(line);
      let fastest = Infinity;
      for (let batch = 0; batch < 5; batch++) {
        const started = performance.now();
        for (let i = 0; i < 100; i++) redactText(line);
        fastest = Math.min(fastest, (performance.now() - started) / 100);
      }
      return fastest;
    };
    const tokens = Array.from({ length: 10_000 }, () => crypto.randomUUID());
    for (const token of tokens.slice(0, 10)) registerSecret(token);
    const withTen = perLine();
    for (const token of tokens.slice(10)) registerSecret(token);
    // Unchanged cost measures 1x and a scan of every value 20x; the limit sits between, clear of a busy machine.
    expect(perLine()).toBeLessThan(withTen * 10);
    expect(redactText(`next=%2Fx%3Ftoken%3D${tokens[42]!}&y=1`)).not.toContain(tokens[42]!);
  });

  it("leaves file names that start with sk- alone and replaces real vendor key shapes", () => {
    for (const text of ["file sk-landscape-mountain-sunset.png failed to upload", "see sk-learn-pipeline-examples"]) {
      expect(redactText(text), text).toBe(text);
    }
    const openrouter = `sk-or-v1-${"0123456789abcdef".repeat(4)}`;
    for (const key of [gitleaksSample("openai-api-key"), gitleaksSample("anthropic-api-key"), openrouter]) {
      expect(redactText(`upstream said ${key} `), key).not.toContain(key);
    }
  });

  it("finds vendor keys and JWTs where their rule's boundaries hold, also inside URL and JSON text", () => {
    const vendor = `sk-or-v1-${"0123456789abcdef".repeat(4)}`;
    const jwt = gitleaksSample("jwt");
    for (const [text, secret] of [
      [`https://x.test/?key=${vendor}`, vendor],
      [`{"key":"${vendor}","n":1}`, vendor],
      [`{"auth":"${jwt}"}`, jwt],
      [`next=${jwt} 302`, jwt],
    ] as const) {
      expect(redactText(text), text).not.toContain(secret.slice(-12));
    }
  });

  it("never throws on text holding a lone surrogate", () => {
    registerSecret(`${"cat 😀".slice(0, 5)}-secret-value`);
    const text = `request failed: ${JSON.stringify({ url: `https://api.example.com/search?q=${"cat 😀".slice(0, 5)}&next=https%3A%2F%2Fu%3Apw%40example.com%2F` })}`;
    expect(() => redactText(text)).not.toThrow();
  });

  it("finds a registered value in every form our outputs give it", () => {
    const secret = "Pa$$ w0rd!(2026)'*\\\"x";
    registerSecret(secret);
    const query = new URL("https://hooks.example.com/notify");
    query.searchParams.set("secret", secret);
    for (const text of [
      `raw ${secret} end`,
      JSON.stringify({ msg: `got ${secret}` }),
      JSON.stringify(JSON.stringify({ msg: `got ${secret}` })),
      `a=${encodeURIComponent(secret)}&b=1`,
      `a=${encodeURIComponent(secret).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}&b=1`,
      query.href,
      new URL(`https://hooks.example.com/notify?secret=${secret}`).href,
    ]) {
      expect(redactText(text), text).not.toMatch(/w0rd/);
    }
  });

  it("finds a registered password inside base64, whatever comes before it", () => {
    const password = "c0rrect-h0rse-battery";
    registerSecret(password);
    for (const user of ["u", "ab", "abc", "service-account"]) {
      const encoded = btoa(`${user}:${password}`);
      expect(redactText(`credentials=${encoded}&x=1`), user).not.toContain(encoded.slice(-12));
    }
  });

  it("finds a registered value in URL-safe base64, where + and / are written - and _", () => {
    const secret = "p>?~p>?~K9q-registered";
    registerSecret(secret);
    for (const user of ["u", "ab", "abc"]) {
      const standard = btoa(`${user}:${secret}`);
      expect(standard, user).toMatch(/[+/]/);
      const urlSafe = standard.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      expect(redactText(`t=${urlSafe}`), user).not.toContain(urlSafe.slice(-12));
    }
  });

  it("replaces only the registered value inside encoded text and keeps every other character as it was", () => {
    const secret = "Zq9-registered-K7x";
    registerSecret(secret);
    for (const [before, after] of [
      ["https://h.com/s?q=red+shoes&path=a/b:c&ret=%2Fx%3Ft%3D", "&n=1"],
      ['{\\"url\\":\\"https://x/cb?next=%2Fa%3Ftoken%3D', '\\",\\"n\\":1}'],
      ['{"next":"\\/caf\\u00e9\\/a&b\\/\\n', '"}'],
    ] as const) {
      expect(redactText(`${before}${secret}${after}`)).toBe(`${before}[Redacted]${after}`);
    }
  });

  it("replaces a connection-string password whole, with its own escapes, after any text", () => {
    for (const [text, kept] of [
      ["connect%20to%20redis://:Hunter2pw%3Fsecret@cache.example", "connect%20to%20redis://:[Redacted]@cache.example"],
      ["%0Aredis://:Hunter2%40secret@cache.example:6379", "%0Aredis://:[Redacted]@cache.example:6379"],
      ["+redis://:Hunter2pw%23secret@cache.example:6379", "+redis://:[Redacted]@cache.example:6379"],
      ["amqp://u:Hunter2pw'secret@h/", "amqp://u:[Redacted]@h/"],
      ["HTTPS://U:PwSecret9@H", "HTTPS://U:[Redacted]@H"],
    ] as const) {
      expect(redactText(text), text).toBe(kept);
    }
  });

  it("leaves Chinese text between a URL and an email alone", () => {
    for (const text of ["打开http://localhost:3000，有问题发邮件给admin@example.com", "参考https://app.example.test，备注:联系a@b.com"]) {
      expect(redactText(text), text).toBe(text);
    }
  });

  it("replaces credentials the Gitleaks rules know", () => {
    for (const id of ["github-pat", "anthropic-api-key", "openai-api-key", "slack-bot-token", "jwt", "private-key"]) {
      const sample = gitleaksSample(id);
      expect(redactText(`upstream said: ${sample}\n`), id).not.toContain(sample.slice(-12));
    }
  });
  it("keeps a URL whose query holds a colon and an at sign", () => {
    for (const text of ["open https://app.example.test?at=10:30&email=bob@example.com", "GET /invite?next=https%3A%2F%2Fapp.example.test%3Fat%3D10%3A30%26email%3Dbob%40example.com 302"]) {
      expect(redactText(text), text).toBe(text);
    }
  });

  it("leaves words that only contain a key prefix alone", () => {
    for (const text of [
      "file: laughs_HowToMakePeopleSmileEveryDay.mp4",
      "const weighs_ComputeWeightedAverageScore = 1",
      "SLOVAKIA2026ROADSHOWFINALCUT.mp4",
      "otp secret id: JBSWY3DPAKIAQRSTUVWXYZ234567ABCD",
      "obsess_over_every_single_detail_in_the_final_cut_v2.mp4",
      `bsess_${RANDOM_BODY}abcdef`,
    ]) {
      expect(redactText(text), text).toBe(text);
    }
  });

  it("never throws on a very long run of token characters", () => {
    registerSecret(crypto.randomUUID());
    const run = "a".repeat(10_000_000);
    for (const text of [run, `ghp_${run}`, `github_pat_${run}`, `xoxb-${run}`, `Basic ${run}`, `eyJ${run}`, `authorization: Bearer ${run}`]) {
      expect(() => redactText(text), text.slice(0, 12)).not.toThrow();
    }
    // Seven scans of 10M characters; this case pins that nothing throws, and the speed bounds are their own cases.
  }, 120_000);

  it("replaces the credential shapes in use: JWTs, base64, prefixed keys", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl";
    for (const [text, secret] of [
      [`Authorization: Bearer ${jwt}`, jwt],
      ["Basic dXNlcjpwYXNz", "dXNlcjpwYXNz"],
      ["Basic dXNlcjpwYXNzd29yZA==", "dXNlcjpwYXNzd29yZA=="],
      [`bearer ${GITHUB_TOKEN}`, GITHUB_TOKEN],
      ["authorization: Bearer sk-or-v1-0123456789abcdef", "sk-or-v1-0123456789abcdef"],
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
    // A pattern that backtracks over the run takes seconds; a busy machine
    // only makes the linear one take a few hundred milliseconds.
    expect(performance.now() - started).toBeLessThan(2_000);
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
    const out = redactErrorText(new Error(`openrouter 401 with ${KEY}, authorization: Bearer ${SESSION_TOKEN}`));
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
