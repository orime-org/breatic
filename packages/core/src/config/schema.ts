// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Core configuration schema + pure validator.
 *
 * This module is **pure**: it describes what valid configuration
 * looks like (the Zod schema) and how to validate a raw key/value
 * map into a typed {@link CoreConfig}. It NEVER reads `process.env`
 * or loads a `.env` file - that is configuration ACQUISITION, which
 * belongs to the application layer (server / worker / collab
 * entries = the composition root). The entry reads `process.env`
 * once and hands the raw map to `parseConfig`; library code
 * reads the validated result through the accessors in
 * `@core/config/runtime` (the `env` Proxy / `getConfig()`).
 *
 * See `AGENTS.md#library-packages-do-not-read-env` - the same
 * "library doesn't make application decisions" principle that bans
 * `logger.*` and `process.exit()` in library code. Plain Zod is
 * used (not `@t3-oss/env-core`) precisely because that library's
 * job is to wire `process.env` into a schema - and the whole point
 * here is to decouple the schema from the `process.env` read.
 */

import { z } from "zod";
import { DEFAULT_API_PORT, DEFAULT_COLLAB_PORT, isDesktopAppScheme } from "@breatic/shared";
import { installedClouds } from "@core/cloud/editions.js";
import type { CoreCloud } from "@core/cloud/types.js";

/**
 * Normalise a blank env value to undefined so `.default()` / `.optional()` fire.
 *
 * `.env` files spell an unset var as `VAR=`, and zod keeps that as `""` rather
 * than undefined — so a default never applies and any field-level validation
 * (a numeric coercion, a regex) runs against the empty string and throws. The
 * result is the booby trap where deleting a line works and blanking it crashes.
 *
 * Must be applied as a PREPROCESS, not fixed up afterwards: object-level
 * `.transform()` runs after every field has already been validated, so a field
 * that rejects `""` never reaches it.
 * Also trims: an operator who typed `VAR= dev-agent ` meant `dev-agent`, and
 * the surrounding spaces would otherwise fail the field's own validation.
 * @param v - The raw value from the env map.
 * @returns undefined when blank / whitespace-only, otherwise the trimmed value.
 */
function blankToUndefined(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const trimmed = v.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * A variable holding a JSON object of strings; blank means an empty object.
 * @param key - The variable, named in the refusal.
 * @returns The schema yielding the parsed object.
 */
function jsonRecord(key: string): z.ZodType<Record<string, string>, unknown> {
  return z.preprocess((value) => {
    const blank = blankToUndefined(value);
    if (blank === undefined) return {};
    if (typeof blank !== "string") return blank;
    try {
      return JSON.parse(blank) as unknown;
    } catch {
      return blank;
    }
  }, z.record(z.string(), z.string(), { error: `${key} must be a JSON object of strings` }));
}

/**
 * Wrap a numeric env var so a blank value means "not set".
 *
 * `.env` files spell an unset var as `VAR=`. Zod keeps that as `""` rather than
 * undefined, which means `.default()` never fires and `z.coerce.number()`
 * silently turns `""` into 0 — failing `.positive()` and refusing to boot with
 * "Too small: expected number to be >0", an error that points nowhere near the
 * blank line that caused it. Deleting the line worked, blanking it crashed.
 *
 * Only blank (or whitespace) is forgiven. A garbage value like `abc` still
 * throws: that is a genuine misconfiguration, and quietly booting on the
 * default while the operator believes they set something is worse than a loud
 * failure at startup.
 * The return type is derived from `z.preprocess` rather than spelled out.
 * Naming the shape by hand meant copying a type Zod owns, and 4.4 renamed it
 * (`ZodPipe<ZodTransform<...>, T>` became `ZodPreprocess<T>`) — a rename that
 * broke this line while the runtime behaviour was untouched. Deriving it means
 * the next rename lands here for free.
 * @param schema - The underlying numeric schema (with its own default / bounds).
 * @returns A schema that maps blank input to undefined before parsing.
 */
function numeric<T extends z.ZodTypeAny>(
  schema: T,
): ReturnType<typeof z.preprocess<unknown, T, unknown>> {
  return z.preprocess(blankToUndefined, schema);
}

/** The cloud a deployment runs on when `CLOUD_PROVIDER` is unset or blank. */
const DEFAULT_CLOUD = "cloudflare";

/** Where to ask for another cloud's edition. */
const EDITIONS_CONTACT = "contact@breatic.ai";

/**
 * The cloud a `CLOUD_PROVIDER` value names, when this build installs it.
 * @param name - The value; case matters.
 * @returns The installed cloud.
 * @throws {Error} When this build does not install a cloud of that name, naming the ones it does.
 */
export function installedCloud(name: string): CoreCloud {
  const cloud = Object.hasOwn(installedClouds, name) ? installedClouds[name] : undefined;
  if (cloud === undefined) {
    throw new Error(
      `CLOUD_PROVIDER=${name} is not available in this edition. Supported: ${Object.keys(installedClouds).join(", ")}. ` +
      `For other cloud editions, contact ${EDITIONS_CONTACT}.`,
    );
  }
  return cloud;
}

/**
 * Refuse a deployment missing any setting its cloud requires, one issue per
 * missing setting so the refusal names exactly those.
 * @param config - The parsed fields, the clouds' own settings included.
 * @param config.CLOUD_PROVIDER - The deployment's cloud.
 * @param ctx - Where the issues go.
 * @throws {Error} When `CLOUD_PROVIDER` names a cloud this build does not install.
 */
function checkCloudSettings(config: { CLOUD_PROVIDER: string }, ctx: z.RefinementCtx): void {
  const fields = config as Readonly<Record<string, unknown>>;
  for (const key of installedCloud(config.CLOUD_PROVIDER).requiredSettings) {
    if (fields[key] === undefined || fields[key] === "") {
      ctx.addIssue({ code: "custom", path: [key], message: `required when CLOUD_PROVIDER=${config.CLOUD_PROVIDER}` });
    }
  }
}

/**
 * Every installed cloud's own settings. Typed as no fields: each cloud reads
 * its own settings by name, and the rest of core never names them.
 */
const cloudSettings = Object.assign({}, ...Object.values(installedClouds).map((cloud) => cloud.envShape)) as Record<never, never>;

/**
 * The core configuration schema. Plain Zod - `.parse()` coerces /
 * applies defaults / strips unknown keys.
 *
 * Zod does not treat `""` as undefined, so a blank `VAR=` line reaches
 * the field as an empty string rather than firing its `.default()`.
 * Every numeric field is therefore wrapped in {@link numeric} (and
 * `REDIS_KEY_PREFIX` in the same `blankToUndefined` preprocess), which
 * maps blank / whitespace-only to undefined so the default applies.
 * ADD A NEW NUMERIC FIELD → WRAP IT IN `numeric()`, or `VAR=` will
 * coerce to 0, fail `.positive()`, and refuse to boot with an error
 * that points nowhere near the cause.
 *
 * The other field kinds behave differently, and only the last one is
 * actually forgiving:
 *   - `z.enum(...)` (ENV, EMAIL_BACKEND) — a blank
 *     value fails the enum and refuses to boot, `.default()` and all.
 *   - `.url()` (REDIS_URL &c.) — same: blank fails URL validation.
 *   - plain `z.string()` (SMTP_HOST, SMTP_USER &c.) — blank is kept as
 *     a deliberate empty string, which is what those fields want.
 * So the "delete the line = fine, blank the line = crash" trap is only
 * closed for numerics; enum and URL fields still carry it. That is a
 * pre-existing gap, not something #1831 introduced — tracked as #1834.
 */
export const coreConfigSchema = z.object({
  // ── App ───────────────────────────────────────────
  ENV: z.enum(["dev", "staging", "prod"]).default("dev"),
  DEBUG: z
    .string()
    .default("false")
    .transform((v) => v === "true"),
  PORT: numeric(z.coerce.number().int().positive().default(DEFAULT_API_PORT)),

  // ── Health probe ports (primary+1 scheme; one per long-lived service) ──
  // Each long-lived service exposes `GET /healthz` on a dedicated
  // port so probe traffic doesn't touch the main WS / API port.
  // Centralized here (previously each entry read these directly
  // from process.env, bypassing validation).
  SERVER_HEALTH_PORT: numeric(z.coerce.number().int().positive().default(3001)),
  WORKER_HEALTH_PORT: numeric(z.coerce.number().int().positive().default(9101)),
  COLLAB_HEALTH_PORT: numeric(z.coerce.number().int().positive().default(1235)),
  // Collab's MAIN WebSocket port. Lives here with the other two service ports,
  // NOT in `config/collab.yaml` where it used to sit as a plain key with a
  // schema default. One kind of setting belongs in one place: the other three
  // service ports were already here, and collab's being elsewhere made it the
  // one port unsettable from `.env` — which is what a second worktree needs
  // most (#1831). `collab.yaml` keeps only behaviour knobs (debounce,
  // connection caps, lease budgets).
  COLLAB_PORT: numeric(z.coerce.number().int().positive().default(DEFAULT_COLLAB_PORT)),

  // ── Auth ──────────────────────────────────────────
  // `SESSION_SECRET_KEY` used to be declared (and required) here. Removed
  // 2026-07-27 (#1831): session tokens are opaque random values (`mintOwnToken`)
  // looked up in Redis — nothing ever signed anything, so no code read this
  // variable. A required setting with zero consumers is worse than none: every
  // deployment had to invent a value, and `.env.docker` told operators to
  // change it as if it carried security weight.

  // ── Database ──────────────────────────────────────
  DATABASE_URL: z.string().url(),
  DB_POOL_SIZE: numeric(z.coerce.number().int().positive().default(10)),
  // collab's own login (inner#2043), holding the role `collab_writer`. collab's
  // entry hands it to core as DATABASE_URL; server and worker never read it,
  // and the migration command creates the login from it.
  COLLAB_DATABASE_URL: z.preprocess(blankToUndefined, z.string().url().optional()),

  // ── yjs Database (separate Postgres DB for the Yjs binary store) ──
  // The Yjs document store lives in its OWN database, a separate
  // transaction / failure domain from the business DB (it cannot share
  // a transaction with `projects` etc.). Early-stage this may be a
  // second database on the SAME Postgres instance (different db name);
  // at scale, point `YJS_DATABASE_URL` at a separate instance — just
  // change the URL, no code change (same pattern as REDIS_*_URL).
  YJS_DATABASE_URL: z
    .string()
    .url()
    .default("postgres://breatic:breatic@localhost:5432/breatic_yjs"),
  YJS_DB_POOL_SIZE: numeric(z.coerce.number().int().positive().default(10)),

  // ── Redis ─────────────────────────────────────────
  REDIS_URL: z.string().url().default("redis://localhost:6379/0"),
  REDIS_QUEUE_URL: z.string().url().default("redis://localhost:6379/1"),
  REDIS_STREAM_URL: z.string().url().default("redis://localhost:6379/2"),
  // DB 3: collab cross-instance coordination — Hocuspocus pub/sub +
  // the Space count lock (serializes Space create / restore / delete). Split from REDIS_STREAM_URL
  // (which stays cross-service Streams) so collab-cluster coordination
  // can later move to its own Redis instance by changing only this URL.
  REDIS_COLLAB_URL: z.string().url().default("redis://localhost:6379/3"),

  // Namespace for the two things neither the Redis DB number nor the port
  // split can separate:
  //   1. Redis PUB/SUB CHANNELS — the Hocuspocus document-sync family and the
  //      `project:*` control family (activity signals + connection closes
  //      after a duplicate / archive / restore).
  //   2. The SESSION COOKIE NAME (`sessionCookieName()`), because cookies are
  //      not scoped by port (RFC 6265 §8.5).
  // Nothing else. Resolved by the transform below: unset or blank means `ENV`.
  //
  // ⚠️ TWO THINGS CHANGE NAME WHEN THIS SHIPS. Both are one-off.
  //   - The session cookie was a fixed `breatic_session` and becomes
  //     `breatic_session_{ENV}`, so every live session stops resolving and
  //     each user signs in once more. No data is touched — the old Redis rows
  //     just age out on their 30-day TTL.
  //   - The CONTROL channels gain a prefix they never had: `project:{id}:…`
  //     becomes `{ENV}:project:{id}:…`. (The Hocuspocus family is unaffected —
  //     it was already `{ENV}:hocuspocus:…`, so its names are unchanged.)
  //     A single-container deploy stops the old build before starting the new
  //     one, so nothing overlaps. But when server or collab runs MULTIPLE
  //     replicas, a rolling update has
  //     old and new instances live at once, and an old publisher's
  //     `project:…` never reaches a new subscriber's `{ENV}:project:*` — pub/sub
  //     drops unmatched publishes with no error. For that window, activity
  //     signals and the connection closes after a duplicate / archive /
  //     restore do not reach collab.
  //
  // It exists because pub/sub is the one thing the `REDIS_*_URL` DB split cannot
  // isolate: SUBSCRIBE is instance-wide and ignores the selected DB. Ordinary
  // keys (sessions, locks, BullMQ, streams) are already separated by DB number;
  // channels are not. Two deployments sharing a Redis instance therefore need
  // distinct prefixes here, or each hears the other's document updates and
  // project control events whenever both hold the same UUID (#1831).
  //
  // Deliberately NOT used for anything Redis keys the DB number already covers:
  //   - cross-service STREAM keys (`taskEventsStreamKey()` etc.) — server,
  //     worker and collab must agree byte-for-byte, so they derive from ENV
  //   - collab's stream CURSOR keys — a cursor must share the namespace of the
  //     stream it points into, and renaming one out from under a running
  //     deployment makes it read as missing, which replays the whole stream
  // Character set is enforced, not cosmetic. The subscriber interpolates this
  // into a PSUBSCRIBE glob while publishers use it literally, so a `*` or `?`
  // in here makes the two sides silently stop agreeing — the pattern matches
  // channels nobody writes and misses the ones they do, with no error. It also
  // becomes part of the session cookie name, where a space / `;` / `,` is
  // illegal. Letters, digits, `-` and `_` only.
  REDIS_KEY_PREFIX: z.preprocess(
    blankToUndefined,
    z
      .string()
      .regex(
      /^[A-Za-z0-9_-]+$/,
      "REDIS_KEY_PREFIX may contain only letters, digits, '-' and '_' " +
          "(it goes into a Redis PSUBSCRIBE pattern and the session cookie name)",
      )
      .optional(),
  ),

  // ── CORS ──────────────────────────────────────────
  // The browser origin is the VITE DEV SERVER (8000 by default), not a service
  // port. The old default said 3001 — the API's /healthz port, which no browser
  // ever calls from. It sat wrong unnoticed because `.env.dev` sets this
  // explicitly to :8000, and the Docker deployment serves the frontend from the
  // same origin as the API, so neither path ever fell back to the default.
  // Aligned with `.env.dev` (2026-07-27).
  // Exact origins only: influencer sites are admitted from the influencers
  // table (inner#2157), and a wildcard here would trust every host under it.
  ALLOWED_ORIGINS: z
    .string()
    .default("http://localhost:8000")
    .refine((value) => !value.includes("*"), { message: "ALLOWED_ORIGINS takes exact origins only; no wildcard" }),

  // ── Cookie ────────────────────────────────────────
  // Empty string = let the browser scope to the request host
  // (right for dev where the API and web share `localhost`). Set to
  // the main domain (e.g. `breatic.ai`) for site-wide sign-in: the
  // official site and every `<label>.partner.<domain>` influencer
  // site then share one session (inner#2157). It also names the
  // session cookie (`sessionCookieName`), so server and collab MUST
  // set the same value, or collab reads every browser as signed out.
  COOKIE_DOMAIN: z.string().default(""),

  // ── Error monitoring ─────────────────────────────
  // Blank keeps Sentry off, which is what a self-hosted instance gets. A
  // value that is not a DSN also leaves it off; each service logs that once.
  SENTRY_DSN: z.string().trim().default(""),

  // ── Product analytics and ad conversions ─────────
  // All blank on a self-hosted instance, which then loads no vendor client
  // and sends nothing. A deployment fills in its own accounts.
  AMPLITUDE_API_KEY: z.string().trim().default(""),
  GOOGLE_ADS_CUSTOMER_ID: z.string().trim().default(""),
  // JSON object: conversion name → Google Ads conversion action id.
  GOOGLE_ADS_CONVERSION_ACTIONS: z.string().trim().default(""),
  // Service account JSON key for the Data Manager API. Secret.
  GOOGLE_DATA_MANAGER_CREDENTIALS: z.string().trim().default(""),

  // ── Agent Tools ───────────────────────────────────
  BRAVE_SEARCH_API_KEY: z.string().default(""),
  // ORIME_SEARCH_ENABLED is the deployment's word that its gateway key may
  // search (inner#2460): the gateway's search endpoint takes official keys
  // only, so a self-hosted deployment leaves it off and searches with the
  // Brave key above. Only "true" turns it on, as with BYOK_ENABLED.
  ORIME_SEARCH_ENABLED: z
    .string()
    .default("false")
    .transform((v) => v === "true"),

  // ── Google OAuth ────────────────────────────────
  // Sign-in with Google is a full-page redirect through the server
  // (inner#2157); it is offered only when both the client id and its
  // secret are set. The secret exchanges the code for tokens. Secret.
  GOOGLE_CLIENT_ID: z.string().default(""),
  GOOGLE_CLIENT_SECRET: z.string().default(""),
  // The API's public base when the front end and the API sit on separate
  // hosts, the same value as the web build's VITE_API_BASE_URL (e.g.
  // `https://api.example.com/api/v1`). Empty for a same-origin deployment,
  // where each site reaches the API at `<site>/api/v1`. The Google callback
  // is built under it.
  API_PUBLIC_URL: z.string().trim().default(""),

  // ── Desktop client ──────────────────────────────
  // The desktop build this deployment hands browser sign-ins back to (inner#2041):
  // its return scheme, a reverse domain name no website can register, and the
  // app name the confirmation page shows. A partner deployment sets its own.
  DESKTOP_APP_SCHEME: z.preprocess(
    blankToUndefined,
    z
      .string()
      .trim()
      .default("ai.breatic.desktop")
      .refine(isDesktopAppScheme, "DESKTOP_APP_SCHEME must be a reverse domain name such as ai.breatic.desktop"),
  ),
  DESKTOP_APP_NAME: z.preprocess(blankToUndefined, z.string().trim().min(1).max(64).default("Breatic")),
  // Where users download it (inner#2163). Blank = it cannot be downloaded yet,
  // and a browser greys local Agents out.
  DESKTOP_DOWNLOAD_URL: z.preprocess(blankToUndefined, z.url({ protocol: /^https?$/ }).nullable().default(null)),

  // ── Payment ──────────────────────────────────────
  // The old name of CHARGING_ENABLED, still read when CHARGING_ENABLED is unset
  // (self-hosted .env files written before the rename use it).
  PAYMENT_ENABLED: z
    .string()
    .default("false")
    .transform((v) => v === "true"),
  // Whether credits are recorded and deducted (inner#1993 §6.1). Unset or blank
  // falls back to PAYMENT_ENABLED in the object transform below.
  CHARGING_ENABLED: z.preprocess(blankToUndefined, z.string().optional()),
  // The billing service's internal listener. Set means this deployment sells
  // credits and memberships through it (SELLING, derived below); unset means
  // nothing is sold here. Trailing slashes are dropped because paths are
  // appended to it.
  COMMERCE_API_URL: z
    .string()
    .default("")
    .transform((value) => value.trim().replace(/\/+$/, "")),
  // Signs calls both ways between this server and the billing service; the
  // previous key is still accepted until it is blanked.
  COMMERCE_API_SECRET: z.string().default(""),
  COMMERCE_API_SECRET_PREVIOUS: z.string().default(""),
  CREDIT_MULTIPLIER: numeric(z.coerce.number().positive().default(1.0)),

  // ── Internal API (back office) ───────────────────
  // A second listener in the server process that only the back office
  // calls; every request carries an HMAC signature keyed with the secret below.
  // The host defaults to loopback; a container binds 0.0.0.0 and the
  // deployment's port publishing and security group decide who reaches it.
  INTERNAL_API_ENABLED: z
    .string()
    .default("false")
    .transform((v) => v === "true"),
  INTERNAL_API_HOST: z.string().default("127.0.0.1"),
  INTERNAL_API_PORT: numeric(z.coerce.number().int().positive().default(3002)),
  INTERNAL_API_SECRET: z.string().default(""),
  // The key being rotated out; requests signed with it are still accepted
  // until it is blanked.
  INTERNAL_API_SECRET_PREVIOUS: z.string().default(""),

  // ── Accounts' own provider keys (inner#1953) ─────────
  // BYOK_ENABLED is the deployment's switch (#1618): only "true" turns
  // bring-your-own-key on, and then the master keys below are required. The
  // master keys seal the upstream keys accounts save: the id new seals use,
  // and a JSON object of every key by id (32 bytes as 64 hex characters), so
  // a key rotated out keeps opening older seals while it is listed.
  BYOK_ENABLED: z
    .string()
    .default("false")
    .transform((v) => v === "true"),
  PROVIDER_KEY_SECRET_ID: z.string().default("").transform((value) => value.trim()),
  PROVIDER_KEY_SECRETS: jsonRecord("PROVIDER_KEY_SECRETS"),

  // ── Storage ──────────────────────────────────────
  // UPLOAD_BASE_URL is the public read base. On R2 it is the r2.dev
  // address or a custom domain, and it is a different host from
  // R2_S3_ENDPOINT: the S3 API endpoint answers only to SigV4-signed
  // requests, so a URL built on it is unreadable by a browser. This is
  // the URL that lands in nodes, in node_history, and in the worker's
  // ffmpeg input.
  UPLOAD_BASE_URL: z.string().default(""),

  // ── Cloud (inner#2181) ───────────────────────────
  // Where storage, the ingest layer and containers run, and the only setting
  // that picks the store. One of the clouds this build installs
  // (`@core/cloud/editions.js`); case matters, and any other value refuses to
  // start rather than falling back (`parseConfig`).
  CLOUD_PROVIDER: z.preprocess(blankToUndefined, z.string().default(DEFAULT_CLOUD)),

  // ── R2 and the ingest Worker ─────────────────────
  // R2 speaks the S3 API, so the backend reaches it through the same client as
  // S3, with an account-scoped endpoint instead of a region.
  R2_BUCKET: z.string().default(""),
  R2_ACCESS_KEY: z.string().default(""),
  R2_SECRET_KEY: z.string().default(""),
  R2_S3_ENDPOINT: z.string().default(""),
  // Where the browser sends its parts. The Worker, not the bucket:
  // it is what computes the content hash over the bytes that really
  // landed, and what reports the upload back to us.
  // Normalised here because several places downstream append to it — our
  // server appends `/uploads` to open an upload, the ticket endpoint hands it
  // to the browser, which appends `/uploads/<id>/parts/<n>`, and the Worker
  // routes on the exact pathname. A base ending in a slash makes that
  // `//uploads`, which routes nowhere, and every upload fails with a 404 that
  // names nothing.
  INGEST_BASE_URL: z
    .string()
    .default("")
    .transform((value) => value.replace(/\/+$/, "")),
  // Signs the upload ticket our server opens each upload with, and goes
  // with that open, the finish and every other call our services make to
  // the Worker as `x-ingest-secret`. The Worker holds the same value
  // through `wrangler secret put` (`.dev.vars` locally); both sides
  // read it from their own runtime's injection point.
  INGEST_SHARED_SECRET: z.string().default(""),
  // Where a Timeline web-animation preview is read (inner#1711): the ingest
  // Worker's signed `/web-animation/<token>/index.html` route, on a host of its
  // own in production so the sandboxed page shares no origin with the app.
  WEB_ANIMATION_PREVIEW_BASE_URL: z
    .string()
    .default("")
    .transform((value) => value.replace(/\/+$/, "")),
  // The ingest Worker's public key (SPKI PEM; line breaks may be written as
  // `\n`, inner#1953): every web-animation run's model keys, ours or the
  // paying account's own, are sealed to it at submit, and only the Worker's
  // `KEY_UNSEAL_PRIVATE_KEY` opens them. Empty fails every web-animation run
  // before it is submitted.
  INGEST_KEY_SEAL_PUBLIC_KEY: z.string().default(""),
  // ── Upload Size Limits (MB, per asset kind) ─────
  UPLOAD_MAX_IMAGE_MB: numeric(z.coerce.number().positive().default(50)),
  UPLOAD_MAX_VIDEO_MB: numeric(z.coerce.number().positive().default(1024)),
  UPLOAD_MAX_AUDIO_MB: numeric(z.coerce.number().positive().default(100)),
  UPLOAD_MAX_3D_MB: numeric(z.coerce.number().positive().default(200)),
  UPLOAD_MAX_DOCUMENT_MB: numeric(z.coerce.number().positive().default(20)),

  // ── Email ────────────────────────────────────────
  // Mailer backend dispatch - self-host friendly default. See
  // `packages/core/src/infra/mailer.ts:sendMail` for routing.
  //   disabled : noop (no email, returns false). Pair with recovery-code
  //              based password reset for SMTP-less self-hosts.
  //   console  : logs recipient + subject only, never the body, which
  //              carries codes and links (inner#2244).
  //   smtp     : dispatch via nodemailer using SMTP_* below. Any SMTP
  //              relay works (self-hosted postfix, Resend, SendGrid,
  //              AWS SES - all expose RFC 5321 SMTP).
  EMAIL_BACKEND: z.enum(["disabled", "console", "smtp"]).default("disabled"),
  SMTP_HOST: z.string().default(""),
  SMTP_PORT: numeric(z.coerce.number().default(587)),
  SMTP_USER: z.string().default(""),
  SMTP_PASSWORD: z.string().default(""),
  // Verified sender address, optionally with a display name. Empty preserves
  // the legacy SMTP_USER sender; authentication always uses SMTP_USER.
  SMTP_FROM: z.string().trim().default(""),
  // Where operational alerts go, such as an enterprise conversion whose
  // self-service renewal the billing service did not confirm stopped
  // (inner#2537). Empty: the alert is recorded but no mail is sent.
  ALERT_EMAIL_TO: z.string().trim().default(""),
  // The back office's address, for links in those alerts. Empty: the alert
  // names the operation without a link.
  BACK_OFFICE_URL: z.string().trim().default(""),
})
  .extend(cloudSettings)
  .superRefine(checkCloudSettings)
  // Resolve `REDIS_KEY_PREFIX` here rather than at each call site: a
  // fallback repeated at every consumer is a fallback that eventually
  // disagrees with itself. Downstream code reads a plain `string`.
  //
  // `??` is safe here ONLY because the field itself already ran through
  // `blankToUndefined` (see the `REDIS_KEY_PREFIX` declaration above), so a
  // blank `VAR=` arrives as undefined rather than `""`. Without that
  // preprocess this would need `||`: `.env` templates spell an unset
  // optional var as `VAR=`, zod keeps `""`, and `?? ` would let it through
  // — silently building channels named `:hocuspocus:…`, isolated from
  // nothing. Blank means unset, and the preprocess is what makes it so.
  .transform((c) => ({
    ...c,
    REDIS_KEY_PREFIX: c.REDIS_KEY_PREFIX ?? c.ENV,
    CHARGING_ENABLED: c.CHARGING_ENABLED === undefined ? c.PAYMENT_ENABLED : c.CHARGING_ENABLED === "true",
    SELLING: c.COMMERCE_API_URL !== "",
  }));

/** Validated, typed core configuration. */
export type CoreConfig = z.infer<typeof coreConfigSchema>;

/**
 * Refuse a half or malformed bring-your-own-key master key configuration, never repeating a secret.
 * @param config - The parsed configuration.
 * @throws {Error} When BYOK is switched on without the master keys, only one of the two variables is set, the
 *   current id names no secret, an id is not a plain token, or a secret is not 32 bytes of hex.
 */
function assertProviderKeySecrets(config: CoreConfig): void {
  const id = config.PROVIDER_KEY_SECRET_ID;
  const secrets = config.PROVIDER_KEY_SECRETS;
  const ids = Object.keys(secrets);
  if (config.BYOK_ENABLED && id === "" && ids.length === 0) {
    throw new Error("FATAL: BYOK_ENABLED=true requires PROVIDER_KEY_SECRET_ID and PROVIDER_KEY_SECRETS, the master keys that seal accounts' keys. Refusing to start.");
  }
  if (id === "" && ids.length === 0) return;
  if (ids.length === 0) {
    throw new Error("FATAL: PROVIDER_KEY_SECRET_ID is set without PROVIDER_KEY_SECRETS, the master keys it names. Refusing to start.");
  }
  if (id === "") {
    throw new Error("FATAL: PROVIDER_KEY_SECRETS is set without PROVIDER_KEY_SECRET_ID, the id new seals use. Refusing to start.");
  }
  if (!Object.hasOwn(secrets, id)) {
    throw new Error("FATAL: PROVIDER_KEY_SECRET_ID names no key in PROVIDER_KEY_SECRETS. Refusing to start.");
  }
  for (const [kid, hex] of Object.entries(secrets)) {
    if (!/^[A-Za-z0-9_-]+$/.test(kid)) {
      throw new Error("FATAL: every id in PROVIDER_KEY_SECRETS may contain only letters, digits, '_' and '-'. Refusing to start.");
    }
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
      throw new Error(
        `FATAL: PROVIDER_KEY_SECRETS["${kid}"] must be 32 bytes as 64 hex characters (openssl rand -hex 32). Refusing to start.`,
      );
    }
  }
}

/**
 * Validate a raw environment map into a typed {@link CoreConfig}.
 * @param rawEnv - The raw key/value map the application read from
 *   `process.env` (the entry owns the `process.env` read; this
 *   function only processes the map it is handed).
 * @returns The validated, typed, default-applied configuration.
 * @throws {z.ZodError} if a required variable is missing / malformed.
 * @throws {Error} if `CLOUD_PROVIDER` names a cloud this build does not install, if the internal API is enabled without its secret, the billing service is
 *   configured without charging, its secret or the internal listener, or the provider key
 *   master keys are set half or malformed.
 */
export function parseConfig(rawEnv: Record<string, string | undefined>): CoreConfig {
  // A cloud this build does not install is refused before anything else, so
  // the refusal is the one sentence naming the installed clouds and never a
  // missing setting of a cloud the build cannot run on.
  const cloud = blankToUndefined(rawEnv["CLOUD_PROVIDER"]);
  installedCloud(typeof cloud === "string" ? cloud : DEFAULT_CLOUD);
  const config = coreConfigSchema.parse(rawEnv);

  // Selling without charging would take money for credits nothing deducts; a
  // billing service with no key or no listener to call back cannot deliver
  // what it sold (inner#1993 §6.4).
  if (config.SELLING) {
    if (!config.CHARGING_ENABLED) {
      throw new Error(
        "FATAL: COMMERCE_API_URL is set but CHARGING_ENABLED is off; a deployment " +
        "that sells credits must charge them. Refusing to start.",
      );
    }
    if (!config.COMMERCE_API_SECRET.trim()) {
      throw new Error(
        "FATAL: COMMERCE_API_URL is set and requires COMMERCE_API_SECRET to be set " +
        "(non-empty, non-whitespace). Refusing to start.",
      );
    }
    if (!config.INTERNAL_API_ENABLED) {
      throw new Error(
        "FATAL: COMMERCE_API_URL is set but INTERNAL_API_ENABLED is off; the billing " +
        "service calls back on the internal listener. Refusing to start.",
      );
    }
    if (config.COMMERCE_API_SECRET_PREVIOUS !== "" && !config.COMMERCE_API_SECRET_PREVIOUS.trim()) {
      throw new Error(
        "FATAL: COMMERCE_API_SECRET_PREVIOUS is only whitespace; leave it empty " +
        "when there is no previous key. Refusing to start.",
      );
    }
  }

  // An internal API with no secret would accept a signature anyone can
  // compute, and it moves money; the previous key alone does not count.
  if (config.INTERNAL_API_ENABLED && !config.INTERNAL_API_SECRET.trim()) {
    throw new Error(
      "FATAL: INTERNAL_API_ENABLED=true requires INTERNAL_API_SECRET to be set " +
      "(non-empty, non-whitespace). Refusing to start.",
    );
  }
  // Empty means "no previous key"; whitespace alone would still sign.
  if (
    config.INTERNAL_API_ENABLED &&
    config.INTERNAL_API_SECRET_PREVIOUS !== "" &&
    !config.INTERNAL_API_SECRET_PREVIOUS.trim()
  ) {
    throw new Error(
      "FATAL: INTERNAL_API_SECRET_PREVIOUS is only whitespace; leave it empty " +
      "when there is no previous key. Refusing to start.",
    );
  }

  assertProviderKeySecrets(config);

  // The yjs binary store must be a DIFFERENT database than the business
  // DB — they are separate transaction / failure domains by design (the
  // whole point of the split, and a shared __drizzle_migrations ledger
  // would corrupt if they collided). In dev they may share a Postgres
  // instance (different db name); outside dev a same-database misconfig
  // would silently collapse the split, so fail fast at init.
  if (config.ENV !== "dev") {
    const main = new URL(config.DATABASE_URL);
    const yjs = new URL(config.YJS_DATABASE_URL);
    if (main.host === yjs.host && main.pathname === yjs.pathname) {
      throw new Error(
        "FATAL: YJS_DATABASE_URL must point at a DIFFERENT database than " +
        "DATABASE_URL (same host + database collapses the two-DB split). " +
        "Refusing to start.",
      );
    }
  }

  return config;
}
