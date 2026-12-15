/**
 * dependency-cruiser config — declarative architecture-boundary rules
 * (CI maximal-strictness guard suite, ADR 2026-06-01).
 *
 * The single declarative home for the repo's import-boundary rules. The
 * package-level import bans that used to be hand-rolled bash grep guards
 * (no-app-import-in-core / no-domain-import-in-collab / no-service-import-hono)
 * are migrated here — dependency-cruiser sees only real imports (not
 * comments), so it can't false-positive on a doc-comment naming a banned
 * alias the way the grep guards had to defend against. Guards whose mandate
 * is NOT a pure import edge live elsewhere: no-relative-import (import
 * SYNTAX, which the resolver erases), no-library-logger (a logger.* CALL),
 * no-raw-sql-outside-repo (a usage), no-library-env-access, etc. Those are
 * migrating from scripts/ to AST rules in eslint-rules/.
 * No circular-dep / orphan rules are enabled (separate opt-in).
 *
 * @type {import('dependency-cruiser').IConfiguration}
 */
/**
 * The web package's layer order, top to bottom. A layer may import anything
 * below it and nothing above it (docs/ARCHITECTURE.md "Layered architecture").
 *
 * The ordered chain ends at `ui`. Below it, `components`, `theme`, `i18n`,
 * `lib` and `cloud` are one group at the same level, so importing across them is not a
 * direction violation — `lib/format-relative-time.ts` importing `@web/i18n` is
 * the shape that makes this explicit.
 */
const WEB_LAYERS = [
  ["app"],
  ["pages"],
  ["spaces"],
  ["features"],
  ["stores"],
  ["data"],
  ["ui"],
  ["components", "theme", "i18n", "lib", "cloud"],
];

/**
 * Build one forbidden rule per web layer that has something above it.
 *
 * Generated rather than hand-written so the layer order exists once: seven
 * hand-written rules would spell the list of layer names seven times, and a
 * future reordering would have to land in all seven.
 *
 * Two shapes in the emitted `to` pattern carry the whole rule:
 *   - `($|/)` rather than a trailing slash, because a barrel import has no
 *     slash after the layer name (`from '@web/stores'`). Three of the
 *     violations this guard was written for are exactly that shape.
 *   - the raw `@web/*` specifier rather than a resolved path, because this
 *     config declares no tsConfig, so aliases stay unresolved — the same
 *     mechanism `library-no-app-import` relies on.
 */
function webLayerRules() {
  const rules = [];
  for (let i = 1; i < WEB_LAYERS.length; i += 1) {
    const layer = WEB_LAYERS[i];
    const above = WEB_LAYERS.slice(0, i).flat();
    const name = layer.length === 1 ? layer[0] : "base";
    rules.push({
      name: `web-layer-${name}`,
      comment:
        `Frontend layered architecture (docs/ARCHITECTURE.md): ${layer.join(" / ")} ` +
        `sits below ${above.join(" / ")} and must not import it. Dependencies flow ` +
        `strictly downward. A lower layer needing a type that lives above it means ` +
        `the type is in the wrong place — move the definition down to the layer ` +
        `that owns the I/O or the state, or take it from @breatic/shared.`,
      severity: "error",
      from: { path: `^packages/web/src/(${layer.join("|")})/` },
      to: { path: `^@web/(${above.join("|")})($|/)` },
    });
  }
  return rules;
}

module.exports = {
  forbidden: [
    {
      name: "routes-no-data-layer",
      comment:
        "Route layer must not reach the data layer (AGENTS.md#backend-package-boundaries): a server route handler must call " +
        "a *.service, never a *.repo directly. The repo is the data-access " +
        "layer; the service owns the business logic. A route reaching a repo " +
        "skips the service layer. Route a read/write through the owning " +
        "module's service instead (add a thin service method if missing).",
      severity: "error",
      from: { path: "^packages/server/src/routes/" },
      to: { path: "\\.repo\\.(ts|js)$" },
    },
    {
      name: "server-no-sync-aigc",
      comment:
        "No synchronous AIGC path (AGENTS.md#aigc-generation-runs-in-the-worker; PROXY rule): heavy AIGC generation must " +
        "run async in the worker, never synchronously in a server request. " +
        "The only server modules allowed to import the AI SDK are the three " +
        "streaming entry points that rule permits (Agent chat + memory " +
        "consolidation + Text mini-tool SSE). Any OTHER server file importing " +
        "ai / @ai-sdk / openai / @anthropic-ai is a new synchronous AIGC " +
        "surface — move it to the worker. This is a path proxy (allowlist of " +
        "3 files); a novel sync-AIGC shape still needs human review.",
      severity: "error",
      from: {
        path: "^packages/server/src/",
        pathNot:
          "packages/server/src/agent/main-agent\\.ts$" +
          "|packages/server/src/agent/memory-consolidator\\.ts$" +
          "|packages/server/src/modules/text-tool/text-tool\\.service\\.ts$" +
          "|\\.test\\.|\\.spec\\.|/__tests__/",
      },
      to: { path: "node_modules/(ai|@ai-sdk|openai|@anthropic-ai)/" },
    },
    {
      name: "studio-entry-no-space-bodies",
      comment:
        "Task #142: opening /studio must not download the canvas or the " +
        "document editor. `@web/spaces` is the registry that pairs each space " +
        "type with the component that renders it, so importing it drags yjs, " +
        "blocknote and the whole canvas along — 1 MB that the studio entry has " +
        "no use for. The studio needs the type names, and those come from " +
        "@breatic/shared's SpaceTypeSchema. A studio page that genuinely has " +
        "to render a space body belongs on the project route instead.\n" +
        "This names the one edge rather than the reach behind it: alias " +
        "specifiers (`@web/*`) do not resolve here, so every module's " +
        "dependencies are unresolved leaves and no rule in this file can " +
        "follow a path more than one hop. What the build actually emits is " +
        "checked by `pnpm --filter @breatic/web verify:chunks`. The byte " +
        "counts per entry come from a script run against one build, not from " +
        "a guard that keeps watching them.",
      severity: "error",
      from: {
        // `app/` is the chunk every entry downloads, so reaching a space body
        // from there puts the canvas in all thirteen of them.
        path: "^packages/web/src/(app/|pages/studio/|spaces/SpaceKindPicker)",
      },
      to: { path: "^@web/spaces(/index)?($|/(canvas|document|timeline)(/|$))" },
    },
    {
      name: "library-no-app-import",
      comment:
        "Modular-monolith dependency direction (ADR 2026-05-31 + " +
        "AGENTS.md#backend-package-boundaries): library packages (@breatic/core, @breatic/shared, " +
        "@breatic/domain) must NOT import an application package " +
        "(@server / @worker / @collab / @web / @ingest). The direction is " +
        "app → domain → core/shared, never the reverse. Migrated from " +
        "lint-no-app-import-in-core.sh.",
      severity: "error",
      from: { path: "^packages/(core|shared|domain)/src/" },
      to: { path: "^@(server|worker|collab|web|ingest)/" },
    },
    {
      name: "collab-no-domain-import",
      comment:
        "ADR 2026-05-31 second revision (extracting @breatic/domain): collab depends on " +
        "core + shared ONLY; it must NOT import @breatic/domain (the " +
        "server+worker-only AIGC business — credit / task / node-history / " +
        "agent / model-catalog / canvas-lock). Migrated from " +
        "lint-no-domain-import-in-collab.sh.",
      severity: "error",
      from: { path: "^packages/collab/src/" },
      to: { path: "@breatic/domain|^@domain/|^packages/domain/(src|dist)" },
    },
    {
      name: "collab-no-bullmq",
      comment:
        "collab never opens a queue (inner#2043): core's queue factories refuse " +
        "once its entry called forbidQueues(), and this closes the other way, a " +
        "collab module building a BullMQ queue, worker or listener itself.",
      severity: "error",
      from: { path: "^packages/collab/src/" },
      to: { path: "node_modules/bullmq/|^bullmq($|/)" },
    },
    {
      name: "service-no-hono",
      comment:
        "Services never import hono (AGENTS.md#backend-package-boundaries): a domain service layer file " +
        "(*.service.ts) translates protocol-agnostic business logic and must " +
        "NOT import hono / @hono/* — the route layer owns the HTTP transport. " +
        "Migrated from lint-no-service-import-hono.sh.",
      severity: "error",
      from: { path: "^packages/.*\\.service\\.ts$" },
      to: { path: "node_modules/(hono|@hono)/|^hono($|/)|^@hono/" },
    },
    {
      name: "provider-no-internal-import",
      comment:
        "@breatic/provider is a routing layer meant to leave this repository " +
        "(inner#1743): it imports no @breatic/* package and no other " +
        "package's source. Key reading, configuration, deadlines and text " +
        "cleaning are handed to it by the caller.",
      severity: "error",
      from: { path: "^packages/provider/" },
      to: {
        path:
          "@breatic/|^@(shared|core|domain|server|worker|collab|web|ingest|integration-tests)/" +
          "|^packages/(shared|core|domain|server|worker|collab|web|ingest|integration-tests)/",
      },
    },
    {
      name: "provider-pricing-browser-safe",
      comment:
        "@breatic/provider/pricing runs in the browser to estimate what web shows " +
        "before a run: src/pricing/ imports only itself, " +
        "jsonata and zod, so nothing Node-only or heavy reaches the web bundle.",
      severity: "error",
      from: { path: "^packages/provider/src/pricing/" },
      to: { pathNot: "^@provider/pricing/|^packages/provider/src/pricing/|node_modules/jsonata/|^jsonata$|node_modules/zod/|^zod$" },
    },
    {
      name: "provider-media-worker-only",
      comment:
        "Media runs happen only in the worker " +
        "(AGENTS.md#aigc-generation-runs-in-the-worker): only packages/worker may " +
        "import @breatic/provider/media, so domain and server hold a provider " +
        "without media execution.",
      severity: "error",
      from: { pathNot: "^packages/(worker|provider)/" },
      to: { path: "@breatic/provider/media|^packages/provider/(src|dist)/media/" },
    },
    {
      name: "provider-messages-worker-safe",
      comment:
        "@breatic/provider/messages runs in the ingest Cloudflare Worker, which has no " +
        "provider configuration and no node:dns: the relay and every file it reaches import " +
        "only one another, zod and node:async_hooks (which nodejs_compat provides). The " +
        "configuration schema is reached only by `import type` (common.ts, prices.ts), which " +
        "is erased; the unresolved alias hides that from this tool, so it is listed by path.",
      severity: "error",
      from: {
        path: "^packages/provider/src/(messages/|http/(request|errors)\\.ts$|routing/decide\\.ts$|cost\\.ts$|llm/prices\\.ts$|llm/upstreams/(common|messages|[a-z]+\\.messages)\\.ts$)",
        pathNot: "/__tests__/",
      },
      to: {
        pathNot: "^@provider/(messages/|http/(request|errors)\\.js$|routing/decide\\.js$|cost\\.js$|llm/prices\\.js$|llm/upstreams/(common|messages|[a-z]+\\.messages)\\.js$)|^@provider/config/schema\\.js$|^zod$|node_modules/zod/|^(node:)?async_hooks$",
        dependencyTypesNot: ["type-only"],
      },
    },
    {
      name: "vendor-sdk-only-in-provider",
      comment:
        "Every model call goes through @breatic/provider (inner#1743), so a vendor's own SDK " +
        "is imported only there; web's `ai` and `@ai-sdk/react` drive the chat UI and are " +
        "not vendor SDKs.",
      severity: "error",
      from: { pathNot: "^packages/provider/" },
      // A package the importer does not declare stays unresolved, so its bare name is matched too.
      to: { path: "(^|node_modules/)(@ai-sdk/(anthropic|google|openai|deepseek)|@openrouter/)" },
    },
    {
      name: "provider-messages-ingest-only",
      comment:
        "The Messages relay serves the web-animation container's model calls from the ingest " +
        "Worker; only packages/ingest imports @breatic/provider/messages.",
      severity: "error",
      from: { pathNot: "^packages/(ingest|provider)/" },
      to: { path: "@breatic/provider/messages|^packages/provider/(src|dist)/messages/" },
    },
    {
      name: "ingest-cloudflare-runtime-behind-entry",
      comment:
        "inner#2181 design 3.1: only the ingest Worker's Cloudflare entry (src/index.ts) and " +
        "src/platform/cloudflare/ load the Cloudflare runtime (cloudflare:* modules and " +
        "@cloudflare/containers); code every platform shares reaches the platform through " +
        "src/platform/types.ts, so another platform loads it on Node. The other files listed " +
        "are today's Durable Object, Container and Workflow classes, which the Cloudflare " +
        "entry exports; the list is closed, and a new file joins platform/cloudflare instead. " +
        "`import type` is erased and allowed.",
      severity: "error",
      from: {
        path: "^packages/ingest/src/",
        pathNot:
          "^packages/ingest/src/(index\\.ts$|platform/cloudflare/" +
          "|media-container\\.ts$|web-reader-container\\.ts$|completions/completion-outbox\\.ts$" +
          "|jobs/(mini-tool|long-media|web-animation|web-animation-render)-container\\.ts$" +
          "|workflows/(fetch|upload-finish|peaks)-workflow\\.ts$)",
      },
      to: { path: "^cloudflare:|(^|node_modules/)@cloudflare/containers", dependencyTypesNot: ["type-only"] },
    },
    {
      name: "ingest-overlaid-cloud-behind-its-directory",
      comment:
        "inner#2181 design 4.15.3: a cloud implementation copied into packages/ingest/src/platform/<cloud>/ " +
        "(every directory there but cloudflare/ and __tests__/) is imported only from inside its own directory, so the " +
        "Cloudflare Worker's bundle never holds it, nor the Node runtime and SDKs it loads; the rest of the " +
        "Worker's source reaches a platform only through src/platform/types.ts.",
      severity: "error",
      from: { path: "^packages/ingest/src/", pathNot: "^packages/ingest/src/platform/(?!cloudflare/|__tests__/)[^/]+/" },
      to: { path: "(^@ingest/|^packages/ingest/src/)platform/(?!cloudflare/|__tests__/)[^/]+/" },
    },
    ...webLayerRules(),
  ],
  options: {
    // No tsConfig: the @server/* path aliases stay unresolved, but the
    // repo import specifier itself always ends in `.repo.js` (the alias
    // is `@server/modules/<mod>/<x>.repo.js`), so the prohibition-#1
    // `\.repo\.(ts|js)$` pattern matches the raw module string directly.
    // The AI-SDK packages (prohibition #14) resolve to their real
    // node_modules path via the default resolver. Loading the server
    // tsconfig here fails on its monorepo `extends`/`include` resolution,
    // and neither rule needs it.
    doNotFollow: { path: "node_modules" },
    // Tests are exempt (a route test may import a repo to seed/assert);
    // dist/ is built output, not source.
    exclude: { path: "\\.test\\.|\\.spec\\.|/__tests__/|/dist/" },
    // `import type` edges are off the graph by default, and three of the seven
    // web layer violation edges this suite was extended for were type-only.
    // Turning it on grows the graph with those edges and leaves the
    // package-boundary rules above at zero violations.
    tsPreCompilationDeps: true,
  },
};
