// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Tests for {@link parseConfig}'s yjs-DB separation invariant: outside
 * dev, `YJS_DATABASE_URL` must point at a DIFFERENT database than
 * `DATABASE_URL` — a same-database misconfig would silently collapse
 * the two-DB split (and corrupt the shared migration ledger), so it
 * must fail fast at init.
 */

import { describe, it, expect } from "vitest";
import { DEFAULT_API_PORT, DEFAULT_COLLAB_PORT } from "@breatic/shared";
import { parseConfig } from "@core/config/schema.js";

/**
 * Minimal valid raw env for {@link parseConfig}, overridable per case.
 * @param over - Fields to override on the base env map
 * @returns A raw env map with the required keys populated
 */
function baseEnv(over: Record<string, string> = {}): Record<string, string> {
  return {
    DATABASE_URL: "postgres://breatic:breatic@localhost:5432/breatic",
    YJS_DATABASE_URL: "postgres://breatic:breatic@localhost:5432/breatic_yjs",
    ...over,
  };
}

describe("parseConfig — SMTP sender", () => {
  it("preserves a configured sender separately from SMTP credentials", () => {
    const config = parseConfig(baseEnv({ SMTP_FROM: "  Breatic <mail@example.com>  ", SMTP_USER: "relay-account" }));
    expect(config.SMTP_FROM).toBe("Breatic <mail@example.com>");
    expect(config.SMTP_USER).toBe("relay-account");
  });

  it.each([undefined, "", "   "])("defaults an unset or blank sender to empty (%s)", (value) => {
    const config = parseConfig(baseEnv(value === undefined ? {} : { SMTP_FROM: value }));
    expect(config.SMTP_FROM).toBe("");
  });
});

describe("parseConfig — ORIME_SEARCH_ENABLED (inner#2460)", () => {
  it("is off unless it is exactly true", () => {
    expect(parseConfig(baseEnv()).ORIME_SEARCH_ENABLED).toBe(false);
    for (const value of ["false", "", "TRUE", "1", "yes"]) {
      expect(parseConfig(baseEnv({ ORIME_SEARCH_ENABLED: value })).ORIME_SEARCH_ENABLED, value).toBe(false);
    }
    expect(parseConfig(baseEnv({ ORIME_SEARCH_ENABLED: "true" })).ORIME_SEARCH_ENABLED).toBe(true);
  });
});

describe("parseConfig — yjs DB separation", () => {
  it("rejects YJS_DATABASE_URL == DATABASE_URL (same database) outside dev", () => {
    expect(() =>
      parseConfig(
        baseEnv({
          ENV: "prod",
          YJS_DATABASE_URL: "postgres://breatic:breatic@localhost:5432/breatic",
        }),
      ),
    ).toThrow(/different database/i);
  });

  it("accepts a distinct yjs database outside dev", () => {
    const cfg = parseConfig(baseEnv({ ENV: "prod" }));
    expect(cfg.YJS_DATABASE_URL).toContain("breatic_yjs");
  });

  it("allows the same instance in dev (second db name)", () => {
    expect(() => parseConfig(baseEnv({ ENV: "dev" }))).not.toThrow();
  });

  it("defaults YJS_DATABASE_URL when unset", () => {
    const env = baseEnv();
    delete env["YJS_DATABASE_URL"];
    const cfg = parseConfig(env);
    expect(cfg.YJS_DATABASE_URL).toMatch(/breatic_yjs$/);
  });
});

/**
 * Every numeric env var must treat a blank value as "not set".
 *
 * `.env` files spell "I'm not setting this" as `VAR=`. Zod keeps that as `""`
 * rather than undefined, so `.default()` never fires and `z.coerce.number()`
 * turns `""` into 0 — which fails `.positive()` and refuses to boot. The result
 * is a booby trap: deleting the line works, leaving it blank crashes, and the
 * error ("Too small: expected number to be >0") points nowhere near the cause.
 */
describe("parseConfig — blank numeric vars fall back to their default", () => {
  const NUMERIC_DEFAULTS: ReadonlyArray<readonly [string, number]> = [
    ["PORT", 3000],
    ["SERVER_HEALTH_PORT", 3001],
    ["WORKER_HEALTH_PORT", 9101],
    ["COLLAB_HEALTH_PORT", 1235],
    ["DB_POOL_SIZE", 10],
    ["YJS_DB_POOL_SIZE", 10],
    ["CREDIT_MULTIPLIER", 1.0],
    ["UPLOAD_MAX_IMAGE_MB", 50],
    ["UPLOAD_MAX_VIDEO_MB", 1024],
    ["UPLOAD_MAX_AUDIO_MB", 100],
    ["UPLOAD_MAX_3D_MB", 200],
    ["UPLOAD_MAX_DOCUMENT_MB", 20],
    ["SMTP_PORT", 587],
    ["INTERNAL_API_PORT", 3002],
  ];

  it.each(NUMERIC_DEFAULTS)(
    "%s= (blank) yields its default %d instead of throwing",
    (key, expected) => {
      const cfg = parseConfig(baseEnv({ [key]: "" }));
      expect(cfg[key as keyof typeof cfg]).toBe(expected);
    },
  );

  it.each(NUMERIC_DEFAULTS)(
    "%s with whitespace only yields its default %d",
    (key, expected) => {
      const cfg = parseConfig(baseEnv({ [key]: "  " }));
      expect(cfg[key as keyof typeof cfg]).toBe(expected);
    },
  );

  // Blank means unset; garbage means misconfigured. Only the first one is
  // forgiven — silently booting on a typo'd port would be worse.
  it("still rejects a non-numeric value", () => {
    expect(() => parseConfig(baseEnv({ PORT: "abc" }))).toThrow();
    expect(() => parseConfig(baseEnv({ DB_POOL_SIZE: "ten" }))).toThrow();
  });
});

/**
 * The two ports the vite dev proxy also needs are declared once, in
 * `@breatic/shared`, and read from there by both this schema and
 * `packages/web/dev-ports.mts` (#1831). Asserting against the shared constant
 * rather than a literal is the point: a literal here would still pass while
 * silently disagreeing with what the frontend proxies to.
 */
describe("parseConfig — ports shared with the web build config", () => {
  it("PORT defaults to the shared constant", () => {
    expect(parseConfig(baseEnv()).PORT).toBe(DEFAULT_API_PORT);
  });

  it("COLLAB_PORT defaults to the shared constant", () => {
    expect(parseConfig(baseEnv()).COLLAB_PORT).toBe(DEFAULT_COLLAB_PORT);
  });

  // Guards the numbers themselves: the shared module is what the vite proxy
  // resolves to, so a careless edit there would silently retarget the dev proxy.
  it("the shared constants still hold the documented values", () => {
    expect(DEFAULT_API_PORT).toBe(3000);
    expect(DEFAULT_COLLAB_PORT).toBe(1234);
  });
});

/**
 * `COLLAB_PORT` is the collab WebSocket port. It lives here with the other two
 * service ports rather than in `config/collab.yaml`, where it used to sit —
 * one kind of setting in one place (#1831). Its default comes from
 * `@breatic/shared`, which the vite dev proxy reads too, so there is exactly
 * one declaration of the number.
 */
describe("parseConfig — COLLAB_PORT", () => {
  it("defaults to 1234 when unset", () => {
    expect(parseConfig(baseEnv()).COLLAB_PORT).toBe(1234);
  });

  it("treats a blank value as unset instead of crashing startup", () => {
    expect(parseConfig(baseEnv({ COLLAB_PORT: "" })).COLLAB_PORT).toBe(1234);
    expect(parseConfig(baseEnv({ COLLAB_PORT: "   " })).COLLAB_PORT).toBe(1234);
  });

  it("parses a real port", () => {
    expect(parseConfig(baseEnv({ COLLAB_PORT: "1244" })).COLLAB_PORT).toBe(1244);
  });

  // A garbage value is a genuine misconfiguration — fail loudly at startup
  // rather than silently falling back and binding an unexpected port.
  it("still rejects a non-numeric value", () => {
    expect(() => parseConfig(baseEnv({ COLLAB_PORT: "abc" }))).toThrow();
    expect(() => parseConfig(baseEnv({ COLLAB_PORT: "0" }))).toThrow();
    expect(() => parseConfig(baseEnv({ COLLAB_PORT: "-1" }))).toThrow();
  });
});

/**
 * `REDIS_KEY_PREFIX` namespaces BOTH families of Redis pub/sub channels — the
 * Hocuspocus document-sync channels and the `project:*` control channels — and
 * nothing else. It exists because pub/sub ignores the DB number (SUBSCRIBE is
 * instance-wide), so the `REDIS_*_URL` split isolates every ordinary key but
 * not channels (#1831). Stream keys and stream cursors deliberately stay on
 * `ENV`; see the schema comment for why.
 *
 * The whole point is that it resolves to `ENV` when nobody sets it, so a single
 * deployment and production behave exactly as they did before it existed.
 */
describe("parseConfig — REDIS_KEY_PREFIX", () => {
  it("falls back to ENV when unset", () => {
    expect(parseConfig(baseEnv({ ENV: "dev" })).REDIS_KEY_PREFIX).toBe("dev");
  });

  it("follows ENV rather than a hard-coded 'dev'", () => {
    expect(parseConfig(baseEnv({ ENV: "prod" })).REDIS_KEY_PREFIX).toBe("prod");
  });

  it("uses the explicit value when set", () => {
    expect(
      parseConfig(baseEnv({ REDIS_KEY_PREFIX: "dev-agent" })).REDIS_KEY_PREFIX,
    ).toBe("dev-agent");
  });

  // `.env` templates spell optional vars as `VAR=` (blank), and zod keeps
  // "" rather than treating it as undefined. A blank prefix would silently
  // produce channels named ":hocuspocus:..." — isolated from nobody in
  // particular. Blank must mean "unset".
  it("treats a blank value as unset", () => {
    expect(
      parseConfig(baseEnv({ ENV: "dev", REDIS_KEY_PREFIX: "" })).REDIS_KEY_PREFIX,
    ).toBe("dev");
    expect(
      parseConfig(baseEnv({ ENV: "dev", REDIS_KEY_PREFIX: "   " }))
        .REDIS_KEY_PREFIX,
    ).toBe("dev");
  });

  // The prefix is interpolated into a PSUBSCRIBE glob by the subscriber and
  // used literally by the publishers. A prefix carrying glob metacharacters
  // therefore means the two sides stop agreeing: `a*b` as a pattern matches
  // channels no publisher writes, and misses the ones it does. It also lands in
  // the session cookie name, where only token characters are legal. Reject the
  // whole class at config time rather than debugging a silent mismatch later.
  it.each(["a*b", "a?b", "a[b]", "a:b", "a b", "a;b", "a,b"])(
    "rejects %s — glob metacharacters and cookie-illegal characters",
    (value) => {
      expect(() => parseConfig(baseEnv({ REDIS_KEY_PREFIX: value }))).toThrow();
    },
  );

  it.each(["dev", "dev-agent", "dev_agent", "staging2"])(
    "accepts %s",
    (value) => {
      expect(
        parseConfig(baseEnv({ REDIS_KEY_PREFIX: value })).REDIS_KEY_PREFIX,
      ).toBe(value);
    },
  );

  it("trims surrounding whitespace on an explicit value", () => {
    expect(
      parseConfig(baseEnv({ REDIS_KEY_PREFIX: "  dev-agent  " }))
        .REDIS_KEY_PREFIX,
    ).toBe("dev-agent");
  });
});

/**
 * The two keys that decide which model runs must name a model.
 *
 * Both ways of failing to name one start clean and break on the first
 * message someone sends: an empty id reaches provider as no model, and
 * `deepseek/` names a route's prefix and no model on it. Every numeric knob in
 * this same object already carries a bound.
 */
describe("agent config — the model a run is sent to", () => {
  it.each([
    ["default_model", ""],
    ["consolidation_model", ""],
    ["default_model", "deepseek/"],
    ["consolidation_model", "anthropic/"],
  ])("refuses %s = %j", async (key, value) => {
    const { agentConfigSchemaForTests } = await import("@core/config/loader.js");
    expect(agentConfigSchemaForTests.safeParse({ [key]: value }).success).toBe(false);
  });

  it("accepts a model id", async () => {
    const { agentConfigSchemaForTests } = await import("@core/config/loader.js");
    const parsed = agentConfigSchemaForTests.safeParse({
      chat_models: [{ id: "deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro" }],
      default_model: "deepseek/deepseek-v4-pro",
      consolidation_model: "anthropic/claude-sonnet-4-6",
    });
    expect(parsed.success).toBe(true);
  });
});

// breatic#1363: the user picks the main model from `chat_models`, and a
// conversation with no pick of its own is answered by `default_model`, so the
// default has to be one of the models the picker can show.
describe("agent config — the models the user can pick", () => {
  it("ships DeepSeek V4.1 Flash, MiniMax M4, Claude Sonnet 5.6, Gemini 4 Neon, GPT 6.3 Astra and Claude Opus 5.6, in that order, with DeepSeek as the default", async () => {
    const { agentConfigSchemaForTests } = await import("@core/config/loader.js");
    const parsed = agentConfigSchemaForTests.parse({});
    expect(parsed.chat_models).toEqual([
      { id: "deepseek/deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash" },
      { id: "minimax/minimax-m4", name: "MiniMax M4" },
      { id: "anthropic/claude-sonnet-5.6", name: "Claude Sonnet 5.6" },
      { id: "google/gemini-4-neon", name: "Gemini 4 Neon" },
      { id: "openai/gpt-6.3-astra", name: "GPT 6.3 Astra" },
      { id: "anthropic/claude-opus-5.6", name: "Claude Opus 5.6" },
    ]);
    expect(parsed.default_model).toBe("deepseek/deepseek-v4.1-flash-1214");
  });

  it("refuses a default_model the picker does not list", async () => {
    const { agentConfigSchemaForTests } = await import("@core/config/loader.js");
    const parsed = agentConfigSchemaForTests.safeParse({
      chat_models: [{ id: "anthropic/claude-opus-5.6", name: "Claude Opus 5.6" }],
      default_model: "deepseek/deepseek-v4.1-flash-1214",
    });
    expect(parsed.success).toBe(false);
  });

  it.each([
    ["an empty list", []],
    ["a model listed twice", [
      { id: "deepseek/deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash" },
      { id: "deepseek/deepseek-v4.1-flash-1214", name: "DeepSeek again" },
    ]],
    ["a half-typed id", [{ id: "deepseek/", name: "DeepSeek" }]],
    ["a blank name", [{ id: "deepseek/deepseek-v4.1-flash-1214", name: "" }]],
  ])("refuses chat_models with %s", async (_label, chatModels) => {
    const { agentConfigSchemaForTests } = await import("@core/config/loader.js");
    expect(agentConfigSchemaForTests.safeParse({ chat_models: chatModels }).success).toBe(false);
  });
});

// breatic#1363: a fold stops short of the keep line by the room the memory it
// writes may take in the next prompt. Memory is now an index of titles, a
// progress note; a migrated block is already in what the fold measured.
describe("agent config — the room a fold holds back for memory", () => {
  it("counts a full index and the progress note", async () => {
    const { memoryReserveTokens, MEMORY_TITLE_MAX_CHARS } = await import("@core/config/loader.js");
    const reserve = memoryReserveTokens({ memory_index_max_entries: 10, memory_progress_max_chars: 500 });
    expect(MEMORY_TITLE_MAX_CHARS).toBe(120);
    // Each index line is the full id (36), a separator (3) and the title
    // (120): 2 × (10 × 159 + 500).
    expect(reserve).toBe(4180);
  });

  it("refuses an index so large that the reserve reaches the keep line", async () => {
    const { agentConfigSchemaForTests } = await import("@core/config/loader.js");
    const parsed = agentConfigSchemaForTests.safeParse({
      memory_index_max_entries: 5000,
      memory_keep_tokens: 300000,
      fold_trigger_tokens: 750000,
    });
    expect(parsed.success).toBe(false);
  });

  it("accepts the shipped defaults", async () => {
    const { agentConfigSchemaForTests } = await import("@core/config/loader.js");
    const parsed = agentConfigSchemaForTests.parse({});
    expect(parsed.memory_index_max_entries).toBe(200);
    expect(parsed.memory_progress_max_chars).toBe(2000);
    expect(parsed.consolidation_entries_max_chars).toBe(60000);
    expect(parsed.consolidation_answer_attempts).toBe(3);
    expect(parsed.consolidation_max_operations).toBe(50);
  });
});

describe("agent config — a title longer than the column can hold", () => {
  it("refuses a conversation title cap above what the column stores", async () => {
    // 这个数决定首句截到多长,而截出来的东西要存进一个定宽的列。让它超过列宽,
    // 存的时候会被按码元切一刀 —— 一个 emoji 正好跨在刀口上就永久坏在库里,
    // 改回配置也救不回那些行。
    const { CONVERSATION_TITLE_MAX_CHARS } = await import("@breatic/shared");
    const { agentConfigSchemaForTests } = await import("@core/config/loader.js");

    const tooLong = agentConfigSchemaForTests.safeParse({
      conversation_title_max_chars: CONVERSATION_TITLE_MAX_CHARS + 1,
    });
    const atTheEdge = agentConfigSchemaForTests.safeParse({
      conversation_title_max_chars: CONVERSATION_TITLE_MAX_CHARS,
    });

    expect(tooLong.success).toBe(false);
    expect(atTheEdge.success).toBe(true);
  });
});

// The browser is handed this address and appends `/uploads` to it, and the
// Worker routes on `pathname === "/uploads"`. A base that already ends in a
// slash therefore produces `//uploads`, which is a different path: every
// upload 404s, and the four places that would have to notice — the ticket
// endpoint, the browser, the Worker's router, the node's failure text — each
// see something that looks ordinary. The base is normalised where it is read
// so no consumer has to strip anything.
describe("parseConfig — SENTRY_DSN", () => {
  it("leaves monitoring off when it is absent or blank", () => {
    expect(parseConfig(baseEnv()).SENTRY_DSN).toBe("");
    expect(parseConfig(baseEnv({ SENTRY_DSN: "  " })).SENTRY_DSN).toBe("");
  });

  it("takes a DSN, without the whitespace a secret store may add", () => {
    const config = parseConfig(baseEnv({ SENTRY_DSN: " https://publickey@o1.ingest.sentry.io/2\n" }));
    expect(config.SENTRY_DSN).toBe("https://publickey@o1.ingest.sentry.io/2");
  });

  it("starts with a value that is not a DSN, which the services report and leave off", () => {
    expect(parseConfig(baseEnv({ SENTRY_DSN: "<backend DSN>" })).SENTRY_DSN).toBe("<backend DSN>");
  });
});

describe("parseConfig — the seal key of web animation's account keys (inner#1953)", () => {
  it("keeps the seal public key as given, and empty when unset", () => {
    const pem = "-----BEGIN PUBLIC KEY-----\\nMIIB\\n-----END PUBLIC KEY-----";
    expect(parseConfig(baseEnv({ INGEST_KEY_SEAL_PUBLIC_KEY: pem })).INGEST_KEY_SEAL_PUBLIC_KEY).toBe(pem);
    expect(parseConfig(baseEnv()).INGEST_KEY_SEAL_PUBLIC_KEY).toBe("");
  });
});

describe("parseConfig — INGEST_BASE_URL", () => {
  it("drops trailing slashes so appending a path cannot double one", () => {
    const config = parseConfig(
      baseEnv({ INGEST_BASE_URL: "https://ingest.example.workers.dev/" }),
    );

    expect(config.INGEST_BASE_URL).toBe("https://ingest.example.workers.dev");
  });

  it("leaves a base with no trailing slash alone", () => {
    const config = parseConfig(
      baseEnv({ INGEST_BASE_URL: "https://ingest.example.workers.dev" }),
    );

    expect(config.INGEST_BASE_URL).toBe("https://ingest.example.workers.dev");
  });

  it("keeps the unset case empty rather than turning it into a slash", () => {
    expect(parseConfig(baseEnv()).INGEST_BASE_URL).toBe("");
  });
});

describe("agent config — how much page text one search asks for", () => {
  // Both ends belong to the service: it refuses anything under 1024, and names
  // 32768 as its ceiling in the error it answers above that. Stated here so a
  // figure outside them fails when the config loads. Left to the wire, every
  // search on that deployment comes back 422 instead, which the tool then has
  // to explain to the model as a configuration fault it cannot see.
  it.each([
    [1023, false],
    [1024, true],
    [8192, true],
    [32768, true],
    [32769, false],
    [8192.5, false],
  ])("web_search_max_tokens = %d is accepted: %s", async (value, accepted) => {
    const { agentConfigSchemaForTests } = await import("@core/config/loader.js");
    expect(
      agentConfigSchemaForTests.safeParse({ web_search_max_tokens: value }).success,
    ).toBe(accepted);
  });
});

// Product analytics and ad conversions stay off on a self-hosted instance:
// every key defaults to blank (inner#1442 design §4.3).
describe("parseConfig — analytics and ad conversions", () => {
  it("leaves every key blank when absent", () => {
    const config = parseConfig(baseEnv());
    expect(config.AMPLITUDE_API_KEY).toBe("");
    expect(config.GOOGLE_ADS_CUSTOMER_ID).toBe("");
    expect(config.GOOGLE_ADS_CONVERSION_ACTIONS).toBe("");
    expect(config.GOOGLE_DATA_MANAGER_CREDENTIALS).toBe("");
  });

  it("takes the Amplitude key without surrounding whitespace", () => {
    const config = parseConfig(baseEnv({ AMPLITUDE_API_KEY: " 0123456789abcdef0123456789abcdef\n" }));
    expect(config.AMPLITUDE_API_KEY).toBe("0123456789abcdef0123456789abcdef");
  });
});

/**
 * The internal API is the second listener the back office calls to dispose of
 * credit-pack refunds (inner#1410 §4.1). It is off unless switched on, binds
 * the loopback address unless told otherwise, and a deployment that switches
 * it on without a signing secret must not start: every request would either
 * be refused or, worse, be checked against an empty key.
 */
describe("parseConfig — internal API", () => {
  it("is off, on loopback port 3002, with no secrets when nothing is set", () => {
    const cfg = parseConfig(baseEnv());
    expect(cfg.INTERNAL_API_ENABLED).toBe(false);
    expect(cfg.INTERNAL_API_HOST).toBe("127.0.0.1");
    expect(cfg.INTERNAL_API_PORT).toBe(3002);
    expect(cfg.INTERNAL_API_SECRET).toBe("");
    expect(cfg.INTERNAL_API_SECRET_PREVIOUS).toBe("");
  });

  it("reads INTERNAL_API_ENABLED=true as on and anything else as off", () => {
    expect(
      parseConfig(baseEnv({ INTERNAL_API_ENABLED: "true", INTERNAL_API_SECRET: "s3cret" }))
        .INTERNAL_API_ENABLED,
    ).toBe(true);
    expect(parseConfig(baseEnv({ INTERNAL_API_ENABLED: "false" })).INTERNAL_API_ENABLED).toBe(false);
  });

  it("hands back the host, port and both secrets as configured", () => {
    const cfg = parseConfig(
      baseEnv({
        INTERNAL_API_ENABLED: "true",
        INTERNAL_API_HOST: "0.0.0.0",
        INTERNAL_API_PORT: "3102",
        INTERNAL_API_SECRET: "current-key",
        INTERNAL_API_SECRET_PREVIOUS: "previous-key",
      }),
    );
    expect(cfg.INTERNAL_API_HOST).toBe("0.0.0.0");
    expect(cfg.INTERNAL_API_PORT).toBe(3102);
    expect(cfg.INTERNAL_API_SECRET).toBe("current-key");
    expect(cfg.INTERNAL_API_SECRET_PREVIOUS).toBe("previous-key");
  });

  // Same rule as every other port: blank is unset, garbage is a misconfiguration.
  it("rejects a port that is not a positive integer", () => {
    expect(() => parseConfig(baseEnv({ INTERNAL_API_PORT: "abc" }))).toThrow();
    expect(() => parseConfig(baseEnv({ INTERNAL_API_PORT: "0" }))).toThrow();
    expect(() => parseConfig(baseEnv({ INTERNAL_API_PORT: "-1" }))).toThrow();
  });

  it("starts with the API off and no secret", () => {
    expect(() =>
      parseConfig(baseEnv({ INTERNAL_API_ENABLED: "false", INTERNAL_API_SECRET: "" })),
    ).not.toThrow();
  });

  // The error has to name the variable the operator must set.
  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["whitespace only", "   "],
  ])("refuses to start with the API on and the secret %s", (_label, secret) => {
    const env = baseEnv({ INTERNAL_API_ENABLED: "true" });
    if (secret !== undefined) env["INTERNAL_API_SECRET"] = secret;
    expect(() => parseConfig(env)).toThrow(/^FATAL: .*INTERNAL_API_SECRET.*Refusing to start\.$/s);
  });

  // The previous key only widens what is accepted during a rotation; it cannot
  // stand in for the current one.
  it("refuses to start with only the previous secret set", () => {
    expect(() =>
      parseConfig(
        baseEnv({ INTERNAL_API_ENABLED: "true", INTERNAL_API_SECRET_PREVIOUS: "previous-key" }),
      ),
    ).toThrow(/^FATAL: .*INTERNAL_API_SECRET.*Refusing to start\.$/s);
  });

  // A previous key of only whitespace is still an HMAC key, one anyone can
  // compute; a blank previous key means none, so this is a typo to name.
  it.each([
    ["a space", " "],
    ["a tab", "\t"],
    ["spaces and a newline", "  \n"],
  ])("refuses to start with a previous secret of only %s", (_label, previous) => {
    expect(() =>
      parseConfig(
        baseEnv({
          INTERNAL_API_ENABLED: "true",
          INTERNAL_API_SECRET: "current-key",
          INTERNAL_API_SECRET_PREVIOUS: previous,
        }),
      ),
    ).toThrow(/^FATAL: .*INTERNAL_API_SECRET_PREVIOUS.*Refusing to start\.$/s);
  });
});

describe("parseConfig — variables left from the multi-region release", () => {
  // A deployment upgraded from a multi-region release (#1556) may keep them.
  it("starts with them set and carries none of them into the config", () => {
    const left = {
      REGION: "us-west",
      GLOBAL_REGION: "us-west",
      GLOBAL_API_URL: "https://global.example.test",
      REGION_API_URLS: '{"sg":"https://sg.example.test"}',
      IDENTITY_SIGNING_KEY: "not-a-key",
      IDENTITY_SIGNING_KEY_ID: "k1",
      IDENTITY_PUBLIC_KEYS: '{"k1":"not-a-key"}',
      IDENTITY_COOKIE_DOMAIN: "example.test",
      DIRECTORY_RECONCILE_ON_START: "true",
      DATABASE_APP_ROLE: "breatic_app",
    };
    const config = parseConfig(baseEnv(left)) as Record<string, unknown>;
    for (const key of Object.keys(left)) expect(config).not.toHaveProperty(key);
  });
});

describe("parseConfig — desktop sign-in return", () => {
  it("defaults to the official desktop app", () => {
    const config = parseConfig(baseEnv());
    expect(config.DESKTOP_APP_SCHEME).toBe("ai.breatic.desktop");
    expect(config.DESKTOP_APP_NAME).toBe("Breatic");
  });

  it("takes a partner's scheme and app name", () => {
    const config = parseConfig(baseEnv({ DESKTOP_APP_SCHEME: "com.acme.studio", DESKTOP_APP_NAME: "Acme Studio" }));
    expect(config.DESKTOP_APP_SCHEME).toBe("com.acme.studio");
    expect(config.DESKTOP_APP_NAME).toBe("Acme Studio");
  });

  it.each(["breatic", "web+acme", "ipfs", "https"])("refuses to start with a scheme that is not a reverse domain name, such as one a website could register: %s", (scheme) => {
    expect(() => parseConfig(baseEnv({ DESKTOP_APP_SCHEME: scheme }))).toThrow(/DESKTOP_APP_SCHEME/);
  });

  it.each(["", "   "])("treats a blank setting as unset (%j)", (value) => {
    const config = parseConfig(baseEnv({ DESKTOP_APP_SCHEME: value, DESKTOP_APP_NAME: value }));
    expect(config.DESKTOP_APP_SCHEME).toBe("ai.breatic.desktop");
    expect(config.DESKTOP_APP_NAME).toBe("Breatic");
  });
});

describe("parseConfig — desktop app download", () => {
  it("is not offered while the address is unset or blank", () => {
    expect(parseConfig(baseEnv()).DESKTOP_DOWNLOAD_URL).toBeNull();
    expect(parseConfig(baseEnv({ DESKTOP_DOWNLOAD_URL: "  " })).DESKTOP_DOWNLOAD_URL).toBeNull();
  });

  it("is offered at the address the deployment gives", () => {
    expect(parseConfig(baseEnv({ DESKTOP_DOWNLOAD_URL: " https://example.com/download/ " })).DESKTOP_DOWNLOAD_URL).toBe("https://example.com/download/");
  });

  it.each(["example.com/download", "javascript:alert(1)", "ftp://example.com/app"])("refuses to start with what a page cannot link to: %s", (value) => {
    expect(() => parseConfig(baseEnv({ DESKTOP_DOWNLOAD_URL: value }))).toThrow(/DESKTOP_DOWNLOAD_URL/);
  });
});

describe("parseConfig — charging and selling switches", () => {
  const SELLING = {
    CHARGING_ENABLED: "true",
    COMMERCE_API_URL: "http://commerce.internal:3500",
    COMMERCE_API_SECRET: "commerce-key",
    INTERNAL_API_ENABLED: "true",
    INTERNAL_API_SECRET: "internal-key",
  };

  it("charges nothing and sells nothing when neither switch is set", () => {
    const cfg = parseConfig(baseEnv());
    expect(cfg.CHARGING_ENABLED).toBe(false);
    expect(cfg.SELLING).toBe(false);
    expect(cfg.COMMERCE_API_URL).toBe("");
    expect(cfg.COMMERCE_API_SECRET).toBe("");
    expect(cfg.COMMERCE_API_SECRET_PREVIOUS).toBe("");
  });

  // Self-hosted deployments and five self-host documents still use the old name.
  it("falls back to PAYMENT_ENABLED when CHARGING_ENABLED is unset or blank", () => {
    expect(parseConfig(baseEnv({ PAYMENT_ENABLED: "true" })).CHARGING_ENABLED).toBe(true);
    expect(
      parseConfig(baseEnv({ PAYMENT_ENABLED: "true", CHARGING_ENABLED: "  " })).CHARGING_ENABLED,
    ).toBe(true);
    expect(parseConfig(baseEnv({ PAYMENT_ENABLED: "false" })).CHARGING_ENABLED).toBe(false);
  });

  it("takes CHARGING_ENABLED over PAYMENT_ENABLED when both are set", () => {
    expect(
      parseConfig(baseEnv({ PAYMENT_ENABLED: "true", CHARGING_ENABLED: "false" })).CHARGING_ENABLED,
    ).toBe(false);
    expect(parseConfig(baseEnv({ PAYMENT_ENABLED: "false", CHARGING_ENABLED: "true" })).CHARGING_ENABLED).toBe(true);
  });

  it("sells when the billing service address is set, and drops its trailing slashes", () => {
    const cfg = parseConfig(baseEnv({ ...SELLING, COMMERCE_API_URL: "http://commerce.internal:3500//" }));
    expect(cfg.SELLING).toBe(true);
    expect(cfg.COMMERCE_API_URL).toBe("http://commerce.internal:3500");
    expect(cfg.COMMERCE_API_SECRET).toBe("commerce-key");
  });

  it("treats a blank address as no billing service", () => {
    const cfg = parseConfig(baseEnv({ COMMERCE_API_URL: "   " }));
    expect(cfg.SELLING).toBe(false);
    expect(cfg.COMMERCE_API_URL).toBe("");
  });

  it("refuses to start selling without charging", () => {
    expect(() => parseConfig(baseEnv({ ...SELLING, CHARGING_ENABLED: "false" }))).toThrow(
      /^FATAL: .*COMMERCE_API_URL.*CHARGING_ENABLED.*Refusing to start\.$/s,
    );
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["whitespace only", "   "],
  ])("refuses to start selling with the commerce secret %s", (_label, secret) => {
    const env = baseEnv(SELLING);
    if (secret === undefined) delete env["COMMERCE_API_SECRET"];
    else env["COMMERCE_API_SECRET"] = secret;
    expect(() => parseConfig(env)).toThrow(/^FATAL: .*COMMERCE_API_SECRET.*Refusing to start\.$/s);
  });

  it("refuses to start selling with the internal listener off, since the billing service calls back there", () => {
    expect(() => parseConfig(baseEnv({ ...SELLING, INTERNAL_API_ENABLED: "false" }))).toThrow(
      /^FATAL: .*COMMERCE_API_URL.*INTERNAL_API_ENABLED.*Refusing to start\.$/s,
    );
  });

  it("refuses to start with a previous commerce secret of only whitespace", () => {
    expect(() => parseConfig(baseEnv({ ...SELLING, COMMERCE_API_SECRET_PREVIOUS: "  " }))).toThrow(
      /^FATAL: .*COMMERCE_API_SECRET_PREVIOUS.*Refusing to start\.$/s,
    );
  });

  it("accepts a previous commerce secret during a rotation", () => {
    expect(parseConfig(baseEnv({ ...SELLING, COMMERCE_API_SECRET_PREVIOUS: "old-key" })).COMMERCE_API_SECRET_PREVIOUS).toBe(
      "old-key",
    );
  });
});
