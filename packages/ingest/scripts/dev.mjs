// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Start the ingest Worker, or step aside when this checkout has not configured
 * it yet.
 *
 * `wrangler.toml` is each developer's own copy of a template and never enters
 * the repo, so a fresh clone has none. Turbo runs every package's `dev` in one
 * group and a non-zero exit takes the whole group down: measured 2026-09-01,
 * moving the config aside and restarting left ports 8300, 3300 and 8787 all
 * unbound, with `@breatic/ingest#dev exited (1)` in the log. Someone who is not
 * working on uploads today would lose their frontend and their API over a
 * Worker they never configured, so this exits 0 and says what to copy.
 */

import { existsSync, readFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";

import { missingDevVars } from "./dev-vars.mjs";
import { missingBindings } from "./wrangler-bindings.mjs";

const HERE = process.cwd();
const CONFIG = join(HERE, "wrangler.toml");

if (!existsSync(CONFIG)) {
  process.stdout.write(
    [
      "",
      "  ingest Worker: no wrangler.toml here, so it is not starting.",
      "",
      "  Uploads need it. To configure this checkout:",
      "    cp wrangler.toml.template wrangler.toml   # bucket, ports, addresses",
      "    cp .dev.vars.template .dev.vars           # the shared secret",
      "  then fill in the repo-root .env (see packages/ingest/README.md).",
      "",
      "  Everything else in `pnpm dev` is unaffected.",
      "",
    ].join("\n"),
  );
  process.exit(0);
}

// Every top-level `[[containers]]` block has to name this copy (see README.md).
// One left unnamed builds the
// same image ID as any other unnamed copy on this machine, and each rebuild of
// one removes the tag the other's containers start from. Nothing reports that
// when it happens, so it is checked here.
const topLevel = readFileSync(CONFIG, "utf8").split(/^\[env\./m)[0] ?? "";
const unnamed = topLevel
  .split(/^\[\[containers\]\]/m)
  .slice(1)
  .map((block) => block.split(/^\[/m)[0] ?? "")
  .filter((block) => !/^\s*image_vars\s*=\s*\{[^}]*\bDEV_COPY\s*=\s*"[^"<]+"/m.test(block));
if (unnamed.length > 0) {
  process.stdout.write(
    [
      "",
      `  ingest Worker: ${String(unnamed.length)} [[containers]] block(s) in wrangler.toml name no copy, so it is not starting.`,
      "",
      "  Add this line to each top-level [[containers]] block, with one name",
      "  no other copy of the repository on this machine uses:",
      '    image_vars = { DEV_COPY = "<this directory\'s name>" }',
      "  (see packages/ingest/README.md).",
      "",
      "  Everything else in `pnpm dev` is unaffected.",
      "",
    ].join("\n"),
  );
  process.exit(0);
}

// A copy taken before the template gained a binding starts anyway, and every
// route that reaches the binding then answers 500.
const missing = missingBindings(readFileSync(join(HERE, "wrangler.toml.template"), "utf8"), readFileSync(CONFIG, "utf8"));
if (missing.length > 0) {
  process.stdout.write(
    [
      "",
      `  ingest Worker: wrangler.toml lacks ${String(missing.length)} binding(s) the template declares, so it is not starting:`,
      ...missing.map((name) => `    ${name}`),
      "",
      "  Copy their blocks from wrangler.toml.template into the top level of wrangler.toml.",
      "",
      "  Everything else in `pnpm dev` is unaffected.",
      "",
    ].join("\n"),
  );
  process.exit(0);
}

// The same holds for a secret the template gained after `.dev.vars` was
// copied: the Worker answers every request with 500 naming it. An optional
// secret is left out: without it only its feature answers 501.
const OPTIONAL_DEV_VARS = new Set(["KEY_UNSEAL_PRIVATE_KEY"]);
const DEV_VARS = join(HERE, ".dev.vars");
const unset = missingDevVars(
  readFileSync(join(HERE, ".dev.vars.template"), "utf8"),
  existsSync(DEV_VARS) ? readFileSync(DEV_VARS, "utf8") : null,
).filter((name) => !OPTIONAL_DEV_VARS.has(name));
if (unset.length > 0) {
  process.stdout.write(
    [
      "",
      `  ingest Worker: .dev.vars leaves ${String(unset.length)} name(s) from the template unset, so it is not starting:`,
      ...unset.map((name) => `    ${name}`),
      "",
      "  Set each one in .dev.vars; .dev.vars.template says what it must match.",
      "",
      "  Everything else in `pnpm dev` is unaffected.",
      "",
    ].join("\n"),
  );
  process.exit(0);
}

// The web-animation font set is served as static assets; with `[assets]`
// enabled, wrangler refuses to start until its directory exists.
if (/^\s*\[assets\]/m.test(topLevel)) {
  const fonts = spawnSync(process.execPath, [join(HERE, "scripts/web-animation-fonts.mjs")], { stdio: "inherit" });
  if (fonts.status !== 0) process.exit(0);
}

// Wrangler's port: `[dev] port` in this copy's wrangler.toml, or wrangler's default.
const DEV_SECTION = topLevel.split(/^\[dev\]/m)[1]?.split(/^\[/m)[0] ?? "";
const PORT = /^\s*port\s*=\s*(\d+)/m.exec(DEV_SECTION)?.[1] ?? "8787";

// How long cloudflared has to report its quick tunnel's address before the
// Worker starts without one. A dev-script wait, not a runtime parameter.
const TUNNEL_WAIT_MS = 20_000;

/**
 * Open a quick tunnel to the local Worker, so a provider's callback reaches it
 * (#1532 design 4.8), and wait for the https address cloudflared reports.
 * @returns {Promise<{ tunnel: import("node:child_process").ChildProcess, origin: string } | null>}
 *   The tunnel process and its origin, or null when cloudflared is not
 *   installed or reported no address within `TUNNEL_WAIT_MS`.
 */
function openTunnel() {
  return new Promise((resolve) => {
    const tunnel = spawn("cloudflared", ["tunnel", "--protocol", "http2", "--url", `http://localhost:${PORT}`], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const timer = setTimeout(() => {
      tunnel.kill();
      resolve(null);
    }, TUNNEL_WAIT_MS);
    /**
     * Resolve with the first tunnel address cloudflared prints. Its output keeps
     * being read after that, so the pipe never fills.
     * @param {Buffer} chunk - What it printed.
     * @returns {void}
     */
    const read = (chunk) => {
      const origin = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(String(chunk))?.[0];
      if (origin === undefined) return;
      clearTimeout(timer);
      resolve({ tunnel, origin });
    };
    tunnel.stdout.on("data", read);
    tunnel.stderr.on("data", read);
    // Missing binary (ENOENT) or a tunnel that quit before reporting an address.
    tunnel.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    tunnel.on("exit", () => {
      clearTimeout(timer);
      resolve(null);
    });
  });
}

const opened = await openTunnel();
if (opened === null) {
  process.stdout.write(
    `\n  ingest Worker: no public tunnel (cloudflared missing, or no address within ${String(TUNNEL_WAIT_MS / 1000)} s); provider callbacks cannot reach it, so instances check on their own.\n\n`,
  );
}
const devArgs = opened === null ? ["dev"] : ["dev", "--var", `PUBLIC_ORIGIN:${opened.origin}`];

// miniflare records every span and log line of a local run in
// .wrangler/state/v3/observability and never deletes any of it (its only
// clear() has no caller), so a long session fills the disk. Off unless the
// developer turns it on.
const child = spawn("wrangler", devArgs, {
  stdio: "inherit",
  shell: true,
  env: { ...process.env, X_LOCAL_OBSERVABILITY: process.env.X_LOCAL_OBSERVABILITY ?? "false" },
});
child.on("exit", (code, signal) => {
  opened?.tunnel.kill();
  process.exit(signal !== null ? 1 : (code ?? 0));
});
