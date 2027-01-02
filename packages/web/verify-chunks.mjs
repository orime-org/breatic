// Every route entry still ships as its own chunk (task #142).
//
// The unit tests pin how `routes.tsx` is written; this reads what the build
// emitted. The two can part ways without either noticing — a `manualChunks`
// branch that swallows the page modules, a bundler default that changes, an
// entry added to the table and then imported statically somewhere else — and
// what a user downloads is decided here, not there.
//
//   node verify-chunks.mjs [dist-dir]
//
// Exits non-zero, naming what moved, when any of these breaks:
//   - every production page has a chunk of its own
//   - no page sits in a closure that is not its own — not index.html's, and
//     not another page's, which is the same "downloaded without being asked
//     for" in a different place
//   - no entry reaches any of the heavy things `HEAVY` below names, except
//     the pages that work on a space
//   - the entry closure stays inside its byte budget, which covers the heavy
//     things nobody has thought to name yet
//   - every chunk a release renames is named by exactly one chunk — the
//     loader for a page, the entry for the loader — so a release re-downloads
//     only what changed
//   - English ships in the entry, and every other catalog in `locales/` is
//     one `locale-<code>` chunk outside it, fetched only for a user in that
//     language (#1374)
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

const DIST = process.argv[2] ?? path.join(import.meta.dirname, 'dist', 'breatic');
const ASSETS = path.join(DIST, 'assets');
/** Where the loaders are rendered: the route table, and the guard that draws the plan prompt over every signed-in page. */
const RENDERERS = ['routes.tsx', 'ProtectedRoute.tsx'].map((file) => path.join(import.meta.dirname, 'src', 'app', file));
const ROUTE_IMPORTS = path.join(import.meta.dirname, 'src', 'app', 'route-imports.ts');

/**
 * The production pages, read from the loader module rather than listed here.
 *
 * A list written out in this file covers whatever it was written against: the
 * fourteenth entry gets added and this guard goes on passing without ever
 * having looked at it. Rollup names a chunk after its module's file, so the
 * basename of each `import()` specifier is the name to expect.
 *
 * Two counts are checked rather than trusted. A parse that reads twelve of
 * thirteen entries covers twelve of them and says nothing about the one it
 * missed; and the loader count is compared against the number of `lazyRoute`
 * calls in `RENDERERS`, so a loader added without a route — or a route added
 * without a loader — shows up as a mismatched total. Which loader each call
 * names is not checked here: a page whose loader no route renders is caught
 * downstream instead, where its chunk is missing and the entry cannot reach
 * it.
 * @returns {string[]} Page module basenames, in declaration order.
 */
function routeTablePages() {
  const loaders = readFileSync(ROUTE_IMPORTS, 'utf8');
  const named = [...loaders.matchAll(/=>\s*import\('([^']+)'\)/g)].map((m) =>
    m[1].split('/').pop(),
  );
  const declared = (loaders.match(/=>\s*import\(/g) ?? []).length;
  if (named.length !== declared) {
    console.error(
      `verify-chunks: ${ROUTE_IMPORTS} declares ${declared} loaders, ${named.length} of which this could read`,
    );
    process.exit(1);
  }
  const calls = RENDERERS.reduce((n, file) => n + (readFileSync(file, 'utf8').match(/lazyRoute\(/g) ?? []).length, 0);
  if (calls !== named.length) {
    console.error(
      `verify-chunks: ${ROUTE_IMPORTS} declares ${named.length} loaders but ${RENDERERS.join(' and ')} make ${calls} lazyRoute calls`,
    );
    process.exit(1);
  }
  return named;
}

const PAGES = routeTablePages();

if (PAGES.length === 0) {
  console.error(`verify-chunks: found no lazyRoute entries in ${RENDERERS.join(' and ')}`);
  process.exit(1);
}

if (!existsSync(ASSETS)) {
  console.error(`verify-chunks: no build at ${DIST} — run \`pnpm --filter @breatic/web build\` first`);
  process.exit(1);
}

const files = readdirSync(ASSETS);

/**
 * What index.html asks for before anything else.
 *
 * `roots` is every file it names; `entry` is the one it runs. The rest are
 * `<link rel=modulepreload>`, which say "fetch this, something will import it"
 * — so a check that means the entry has to name the entry, not any of the
 * eighteen.
 * @returns {{roots: string[], entry: string}} The files, and the one that runs.
 */
function entryFiles() {
  const html = readFileSync(path.join(DIST, 'index.html'), 'utf8');
  const found = [...html.matchAll(/(src|href)="\/assets\/([^"]+\.js)"/g)];
  const entry = found.find(([, attribute]) => attribute === 'src')?.[2];
  // Without the one file index.html runs, no page is reachable, and the
  // sole-reader check below loses the chunk it compares against — it would
  // report every page chunk as named by the wrong thing.
  if (entry === undefined) {
    console.error(`verify-chunks: index.html in ${DIST} runs no script`);
    process.exit(1);
  }
  return { roots: found.map(([, , file]) => file), entry };
}

const problems = [];
/**
 * Each page's chunk, matched by name prefix, read once.
 *
 * More than one file can carry a page's name — a page whose module is
 * `pages/x/index.tsx` is named `index`, which is also what the entry chunk is
 * called. Which one a `find` returns is decided by the content hash, so the
 * same source answers differently from one build to the next; naming the
 * ambiguity is what turns that into something readable.
 */
const chunkByPage = new Map(
  PAGES.map((page) => {
    const hits = files.filter((f) => f.startsWith(`${page}-`) && f.endsWith('.js'));
    if (hits.length > 1) {
      problems.push(`${page}: ${hits.length} chunks carry that name (${hits.join(', ')})`);
    }
    return [page, hits[0]];
  }),
);

/**
 * The chunk emitted for a page.
 * @param page - The page module's basename.
 * @returns {string | undefined} Its chunk, if the build emitted one.
 */
function chunkOf(page) {
  return chunkByPage.get(page);
}

/**
 * The transitive closure of the given files.
 * @param roots - Files to start from.
 * @param followDynamic - Which `import("./x")` targets to walk into.
 * @param skip - Files to treat as already seen.
 * @returns {Set<string>} Every chunk reached.
 */
function closure(roots, followDynamic, skip = new Set()) {
  const seen = new Set(skip);
  const stack = [...roots];
  while (stack.length > 0) {
    const file = stack.pop();
    if (seen.has(file) || !files.includes(file)) continue;
    seen.add(file);
    const code = readFileSync(path.join(ASSETS, file), 'utf8');
    // Either quote: esbuild's minifier writes double, and a build with
    // `minify: false` writes single. A walk that reads only one spelling
    // reaches nothing and reports an empty closure as a clean one — measured,
    // an unminified build passed every check with zero edges walked.
    for (const m of code.matchAll(
      /(?:^|[;\s}])(?:import|export)[^;]*?from\s*(["'])\.\/([^"']+)\1/g,
    )) {
      stack.push(m[2]);
    }
    for (const m of code.matchAll(/(?:^|[;\s}])import\s*(["'])\.\/([^"']+)\1/g)) {
      stack.push(m[2]);
    }
    for (const m of code.matchAll(/import\(\s*(["'])\.\/([^"']+)\1/g)) {
      if (followDynamic(m[2])) stack.push(m[2]);
    }
  }
  for (const file of skip) seen.delete(file);
  return seen;
}

/** three.js, which only the camera-angle sphere's own chunk may carry. */
const THREE_JS = { label: 'three.js', holds: (src) => /node_modules\/three\//.test(src) };

/** Fabric, which only the picture adjust tool and media node annotations load when they open. */
const FABRIC = { label: 'Fabric', holds: (src) => /node_modules\/fabric\//.test(src) };

/**
 * The document snapshot panel, its preview editor and BlockNote's diff
 * renderer with the Yjs 14 packages it runs on, which load when the panel
 * first opens (inner#1129).
 */
const DOCUMENT_VERSIONS = {
  label: 'the document snapshot panel',
  holds: (src) => /node_modules\/@y\/(y|prosemirror)\//.test(src) || /src\/spaces\/document\/(DocumentVersionArea|document-version-(view|fold|storage))\./.test(src),
};

/**
 * What no entry may download, and the page that is allowed to.
 *
 * A1, A12 and A13 are about what lands in a user's download set, and the two
 * invariants above only answer which chunk a page sits in — a space body
 * reaching an entry through a shared chunk satisfies both. Rollup writes a
 * sourcemap beside every chunk (`vite.config.mts` sets `sourcemap: true`), and
 * its `sources` name every module that got in, so the set is readable here.
 */
const HEAVY = [
  // The canvas's state belongs to the canvas as much as its body does, and it
  // travels separately: importing the `@web/stores` barrel from anywhere drags
  // all of it in, which is how /login came to download the canvas store.
  {
    label: 'canvas',
    holds: (src) =>
      src.includes('/src/spaces/canvas/') ||
      /\/src\/stores\/canvas\.ts$/.test(src),
  },
  { label: 'document editor', holds: (src) => src.includes('/src/spaces/document/') },
  { label: 'model runtime', holds: (src) => /node_modules\/(ai|@ai-sdk)\//.test(src) },
  {
    label: 'rich-text editor',
    holds: (src) => /node_modules\/(@tiptap|prosemirror)/.test(src),
  },
  // The engine, separately from our canvas source: `vite.config.mts` gives
  // `@xyflow` a manual chunk of its own, so a build where that chunk is shared
  // reaches every entry with zero `/src/spaces/canvas/` modules beside it —
  // 182 kB none of the four predicates above would have matched.
  {
    label: 'canvas engine',
    holds: (src) => /node_modules\/@xyflow\//.test(src),
  },
  // The collaboration runtime, which only a space body uses. It is named here
  // because `@breatic/shared` depends on it and that package's main entry is
  // one bundled module: an export the browser calls that reaches Yjs is
  // emitted in the entry chunk, and lib0 comes along behind it. Measured once,
  // at 88,224 bytes for every user; the byte budget below caught that, and
  // this says which library arrived.
  //
  // Only `yjs` is matched. `lib0` arrives with it, so naming Yjs is enough to
  // catch the same regression, and this build already holds a second copy of
  // lib0 that has nothing to do with collaboration: `@blocknote/core` depends
  // on `lib0@1.0.0-rc.22` for its id generator while listing Yjs itself as
  // optional.
  {
    label: 'collaboration runtime',
    holds: (src) => /node_modules\/yjs\//.test(src),
  },
  // Byte sniffing, which reaches the browser the same way the collaboration
  // runtime did: `@breatic/shared` re-exports `sniff-mime` from its main
  // entry, and that module imports `file-type` statically. No web module
  // calls it today, so none of this is in the entry closure — the two callers
  // are a Node service and the ingest Worker. Naming it is what the byte
  // budget cannot do: importing `sniffMimeType` from `src/index.tsx` puts 21
  // modules in front of every user and carries the total past the budget,
  // and without this entry the report is that number alone.
  //
  // The transitive dependencies are matched beside `file-type` because a
  // build can reach them without it: `strtok3` and `token-types` are ordinary
  // packages any other reader could pull in on its own.
  // The camera-angle sphere's renderer (inner#830), about 185 kB gzipped.
  THREE_JS,
  // The canvas library of the picture adjust tool and media node annotations (inner#1303, inner#2222).
  FABRIC,
  {
    label: 'mime sniffing',
    holds: (src) =>
      /node_modules\/(file-type|strtok3|token-types|uint8array-extras)\//.test(src),
  },
];

/**
 * The pages that work on a space, and may therefore hold one: the one that
 * renders it, and the hidden one the desktop client runs local Agents in,
 * which writes spaces with the same functions (inner#2487).
 *
 * Adding another turns this red, which is the point: a page that reaches
 * the canvas is a decision to state here, not one to make in passing.
 */
const WORK_ON_A_SPACE = ['ProjectPage', 'AgentHostPage'];

/**
 * Every module the given chunks were built from.
 * @param files - Chunk file names.
 * @returns {Set<string>} The source paths their sourcemaps name.
 * @throws {Error} When a chunk has no sourcemap, which would read as clean. The
 *   caller turns it into a problem: this guard needs `sourcemap: true` in
 *   `vite.config.mts`, and that dependency is only visible when it breaks.
 */
function modulesIn(files) {
  const found = new Set();
  for (const file of files) {
    const map = path.join(ASSETS, `${file}.map`);
    if (!existsSync(map)) {
      throw new Error(`no sourcemap beside ${file}, so its modules cannot be read`);
    }
    for (const src of JSON.parse(readFileSync(map, 'utf8')).sources ?? []) {
      found.add(src);
    }
  }
  return found;
}

const missing = PAGES.filter((page) => chunkOf(page) === undefined);
if (missing.length > 0) {
  problems.push(`no chunk of its own: ${missing.join(', ')}`);
}

// The route split is exactly the entry's dynamic edges into page chunks: those
// are fetched once an address matches, so they are not what every user
// downloads. Every other dynamic edge is eager — a module-scope `import(...)`
// runs the moment its chunk is evaluated — and following those is what makes
// a heavy module the entry pulls in on its own visible at all.
const pageChunks = new Set(
  PAGES.map((page) => chunkOf(page)).filter((chunk) => chunk !== undefined),
);
const { roots: entryRoots, entry: entryChunk } = entryFiles();

// Each non-English catalog is its own `import()` chunk, named `locale-<code>`
// in vite.config.mts: Vite's JSON modules leave no `sources` in the sourcemap
// to recognise them by. A user downloads at most one of them, so they stay
// out of the entry closure like the pages; a static import of one would put
// it back in, and the budget below would count it twice.
const LOCALES = path.join(import.meta.dirname, '..', '..', 'locales');
const localeChunks = readdirSync(LOCALES)
  .filter((f) => f.endsWith('.json') && f !== 'en.json')
  .map((f) => {
    const code = f.slice(0, -'.json'.length);
    const hits = files.filter((c) => c.startsWith(`locale-${code}-`) && c.endsWith('.js'));
    if (hits.length !== 1) {
      problems.push(`locale ${code}: ${hits.length} chunks named locale-${code} (${hits.join(', ') || 'none'})`);
    }
    return hits[0];
  })
  .filter((chunk) => chunk !== undefined);
const localeChunkSet = new Set(localeChunks);
const entryDownloads = closure(
  entryRoots,
  (file) => !pageChunks.has(file) && !localeChunkSet.has(file),
);
const inEntry = localeChunks.filter((chunk) => entryDownloads.has(chunk));
if (inEntry.length > 0) {
  problems.push(`the entry closure holds locale chunks: ${inEntry.join(', ')}`);
}

// The template style words (inner#1817) are one `import()` chunk per locale,
// named `template-styles-<code>` in vite.config.mts, fetched only when a
// template menu opens; they stay out of the entry closure and its budget.
const styleChunks = readdirSync(path.join(LOCALES, 'template-styles'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => {
    const code = f.slice(0, -'.json'.length);
    const hits = files.filter((c) => c.startsWith(`template-styles-${code}-`) && c.endsWith('.js'));
    if (hits.length !== 1) {
      problems.push(`template styles ${code}: ${hits.length} chunks named template-styles-${code} (${hits.join(', ') || 'none'})`);
    }
    return hits[0];
  })
  .filter((chunk) => chunk !== undefined);
const stylesInEntry = styleChunks.filter((chunk) => entryDownloads.has(chunk));
if (stylesInEntry.length > 0) {
  problems.push(`the entry closure holds template style chunks: ${stylesInEntry.join(', ')}`);
}

// The Agent role templates (inner#2250) are the same: one `import()` chunk per
// locale, named `agent-roles-<code>`, fetched only when a role dialog opens.
const roleChunks = readdirSync(path.join(LOCALES, 'agent-roles'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => {
    const code = f.slice(0, -'.json'.length);
    const hits = files.filter((c) => c.startsWith(`agent-roles-${code}-`) && c.endsWith('.js'));
    if (hits.length !== 1) {
      problems.push(`agent roles ${code}: ${hits.length} chunks named agent-roles-${code} (${hits.join(', ') || 'none'})`);
    }
    return hits[0];
  })
  .filter((chunk) => chunk !== undefined);
const rolesInEntry = roleChunks.filter((chunk) => entryDownloads.has(chunk));
if (rolesInEntry.length > 0) {
  problems.push(`the entry closure holds Agent role template chunks: ${rolesInEntry.join(', ')}`);
}

// English is the fallback every `t()` reaches for, so it has to be in what the
// entry imports statically; following no dynamic edge is what tells an English
// catalog moved behind `import()` apart from one still in the entry.
/**
 * Every message in a catalog.
 * @param node - A parsed catalog or one of its namespaces.
 * @returns {Generator<unknown>} Its leaves, in file order.
 */
function* leaves(node) {
  for (const v of Object.values(node)) {
    if (v !== null && typeof v === 'object') yield* leaves(v);
    else yield v;
  }
}
const englishWord = [...leaves(JSON.parse(readFileSync(path.join(LOCALES, 'en.json'), 'utf8')))]
  .filter((v) => typeof v === 'string' && /^[A-Za-z ]+$/.test(v))
  .sort((a, b) => b.length - a.length)[0];
const staticEntry = closure(entryRoots, () => false);
if (
  englishWord === undefined ||
  ![...staticEntry].some((f) => readFileSync(path.join(ASSETS, f), 'utf8').includes(englishWord))
) {
  problems.push(`the English catalog is not in what the entry imports statically (looked for "${englishWord}")`);
}

// Every page chunk has to be reachable from the entry, or that route cannot
// load at all. It is also the one assertion that fails when the walk itself
// stops reading edges, which is how an unminified build used to pass every
// check with an empty graph.
const reachable = closure(entryRoots, () => true);
const unreachable = PAGES.filter((page) => !reachable.has(chunkOf(page) ?? ''));
if (unreachable.length > 0) {
  problems.push(`the entry cannot reach: ${unreachable.join(', ')}`);
}

// What each owner downloads. index.html's closure is the one computed above;
// a page's walk follows every dynamic edge — a `React.lazy` inside a page
// fires while that same screen renders, so the user waits for it behind the
// same loading screen — and excludes the entry's own closure, because the
// entry chunk holds the dynamic import for every route and would otherwise
// reach the whole graph from anywhere.
//
// Both sides are walked because a page dragged in by another page is
// downloaded without being asked for just as surely as one dragged in by the
// entry, and the first invariant does not see it: a module two chunks want
// keeps a chunk of its own.
const owners = [['index.html', entryDownloads]];
for (const page of PAGES) {
  const chunk = chunkOf(page);
  if (chunk !== undefined) {
    owners.push([page, closure([chunk], () => true, entryDownloads)]);
  }
}

for (const [owner, downloads] of owners) {
  const strangers = PAGES.filter(
    (page) => page !== owner && downloads.has(chunkOf(page) ?? ''),
  );
  if (strangers.length > 0) {
    problems.push(`${owner} downloads: ${strangers.join(', ')}`);
  }

  if (WORK_ON_A_SPACE.includes(owner)) continue;
  let modules;
  try {
    modules = modulesIn([...downloads]);
  } catch (e) {
    problems.push(`${owner}: ${e.message} — this guard needs \`sourcemap: true\``);
    continue;
  }
  for (const heavy of HEAVY) {
    const got = [...modules].filter((src) => heavy.holds(src));
    if (got.length > 0) {
      problems.push(
        `${owner} downloads the ${heavy.label}: ${got.length} modules, e.g. ${got[0]}`,
      );
    }
  }
}

// What those pages may only fetch once it is asked for. A page's own
// walk above follows every lazy edge, since a `React.lazy` usually fires on
// the same screen; these do not. The camera-angle sphere carries three.js and
// draws only when the Qwen multiple-angles settings open, so the page's
// static closure must not reach it: a static import of the sphere, or of
// three.js anywhere under the canvas, puts it on every project open. Fabric is
// the same: only an open adjust or markup panel loads it.
const LAZY_ON_A_SPACE = [THREE_JS, FABRIC, DOCUMENT_VERSIONS];

/** Lazy chunks a page loads that are allowed to name it, each by its page. */
const PAGE_LAZY_CHILDREN = [
  { page: /^ProjectPage-/, child: /^(DocumentVersionArea|panorama-scene)-/ },
  { page: /^AgentHostPage-/, child: /^model-script-/ },
];
for (const page of WORK_ON_A_SPACE) {
  const chunk = chunkOf(page);
  if (chunk === undefined) continue;
  try {
    const opened = modulesIn([...closure([chunk], () => false, entryDownloads)]);
    for (const lazy of LAZY_ON_A_SPACE) {
      const got = [...opened].filter((src) => lazy.holds(src));
      if (got.length > 0) {
        problems.push(
          `${page} loads ${lazy.label} when it opens rather than when it is asked for: ${got.length} modules, e.g. ${got[0]}`,
        );
      }
    }
  } catch (e) {
    problems.push(`${page}: ${e.message} — this guard needs \`sourcemap: true\``);
  }
}

// What every user downloads, as a number rather than a list of names: the
// entry closure plus the largest locale catalog, since a user in that
// language fetches it before the first page. The predicates above cover the
// heavy things known when they were written, and a number covers the ones
// nobody has thought of: measured, `pdfjs-dist` landing in a file that gates
// every route grew the entry chunk from 742,834 to 1,176,403 bytes with all
// five of them still green. The budget leaves room to grow and none to grow by
// a library; raising it is a decision to make on purpose. The size on any
// build is the number this prints when it trips, so it is not repeated here to
// drift. Raised from 1,200,000 to 1,800,000 on purpose, when the entry still
// carried the strings of every locale; every new feature's copy lands in
// the English catalog and in each user's own. Raised to 2,048,000 on purpose
// when the copy of proposals that change nodes already on a canvas, and the
// proposal schema fields they carry, took it past 1,800,000. Raised to
// 4,096,000 on purpose by the maintainer (inner#2417).
const ENTRY_BUDGET = 4_096_000;
const sizeOf = (f) => statSync(path.join(ASSETS, f)).size;
const entryBytes = [...entryDownloads].reduce((n, f) => n + sizeOf(f), 0)
  + Math.max(0, ...localeChunks.map(sizeOf));
if (entryBytes > ENTRY_BUDGET) {
  problems.push(
    `a user downloads up to ${entryBytes} bytes of JS before the first page (the entry plus the largest catalog), over the ${ENTRY_BUDGET} budget`,
  );
}

// A chunk's hashed filename is written into whoever holds an `import()` that
// reaches it, so a renamed chunk renames every chunk that names it. Two kinds
// get renamed on a release: a page chunk, when its own code changes, and the
// loader chunk, when any page is renamed. Each is meant to have exactly one
// reader — the loader for a page, the entry for the loader — and that pair is
// the whole residue a page-only release costs a returning user, 76,292 bytes
// measured. Nothing in the source forces it, so this reads the built output.
//
// Measured while it did not hold, one mutation each against its own baseline.
// A preload helper beside the loaders made `ProjectPage` name them: a one-line
// login-page edit then cost 1,894,219 bytes across 4 chunks, against 84,088
// across 3. A hover prefetch in the shared `Button` made that chunk name
// `ProjectPage`: a one-line `ProjectPage` edit then cost 2,821,634 bytes
// across 36 chunks, against 1,885,990 across 3.
const loaderChunks = files.filter(
  (f) => f.startsWith('route-imports-') && f.endsWith('.js'),
);
if (loaderChunks.length !== 1) {
  problems.push(
    loaderChunks.length === 0
      ? 'no route-imports chunk — the page specifiers are back inside another chunk'
      : `${loaderChunks.length} chunks carry the loader's name (${loaderChunks.join(', ')})`,
  );
} else {
  const sources = new Map(
    files
      .filter((f) => f.endsWith('.js'))
      .map((f) => [f, readFileSync(path.join(ASSETS, f), 'utf8')]),
  );
  // A page's own lazy chunk takes what it shares with the page from the page
  // chunk, so it names the page too. Each is listed, read only by its page,
  // and renamed with it, which costs a returning user its bytes only once
  // they open it; built into the page instead, every user would pay them.
  const children = [...pageChunks].flatMap((chunk) =>
    PAGE_LAZY_CHILDREN.filter((c) => c.page.test(chunk)).flatMap((c) =>
      files.filter((f) => c.child.test(f) && f.endsWith('.js')).map((child) => [child, chunk])),
  );
  const soleReader = [
    [loaderChunks[0], entryChunk],
    ...[...pageChunks].map((chunk) => [chunk, loaderChunks[0]]),
    ...children,
  ];
  for (const [renamed, allowed] of soleReader) {
    const naming = [...sources]
      .filter(([file, code]) => file !== renamed && code.includes(renamed))
      .filter(([file]) => !children.some(([child, page]) => child === file && page === renamed))
      .map(([file]) => file);
    if (naming.length !== 1 || naming[0] !== allowed) {
      problems.push(
        `${renamed} should be named by exactly ${allowed}, which is renamed on every release anyway; the build has ${naming.join(', ') || 'nothing'}`,
      );
    }
  }
}

if (problems.length > 0) {
  console.error(
    'verify-chunks: the build stopped splitting per entry, or a chunk gained a second reader',
  );
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}

console.log(
  `verify-chunks: ${PAGES.length} pages each in their own chunk, none in another's closure or in the ${entryDownloads.size}-file entry closure`,
);
