// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The co-create acceptance suite (breatic#1361): does the agent, on a real
 * model, ask what only the user knows, offer cheap takes for taste, answer a
 * question and stop, and say a model's limit is the model's?
 *
 * Each scenario of `agent-cocreation.scenarios.json` is sent several times,
 * each time to a fresh Project and conversation over the HTTP API. When a
 * turn stops at a question card, a simulated user answers from a brief the
 * agent never sees (the scenario's `fixed` answers come first); a request to
 * read Spaces is answered by sharing the Space. A judge model, not the model
 * under test, then decides each run against the scenario's written criterion,
 * and fails a reply that says a card is on screen when no proposal placed one. A row
 * passes on four runs in five; the run also prints each model's overall pass
 * rate with its 95% interval, for comparing a change with the one before it.
 *
 * Unit tests pin what the prompt and the tools say; only real turns show
 * what a model does with them, and a model's output varies from run to run,
 * hence rates rather than single runs. The judge is held to hand labels by
 * the last case before its verdicts are trusted.
 *
 * Run it after changing the system prompt or a tool's description:
 *   pnpm --filter @breatic/web exec playwright test --project=smoke --workers=1 tests/smoke/agent-cocreation.spec.ts
 * It needs OPENROUTER_API_KEY for the simulated user and the judge, read from
 * the environment or from the repository's `.env`. EVAL_ONLY (scenario ids,
 * comma-separated) and EVAL_RUNS narrow a run. EVAL_MODEL runs every row on
 * another model from the picker, for a comparison on the same rows and runs.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, request, type APIRequestContext } from 'playwright/test';
import { httpRequest, redactText, registerSecret } from '@breatic/shared';

import { dataOf } from '../helpers/api';
import { stateFile, test } from '../helpers/slot';
import {
  agreement,
  agreementByScenario,
  forJudge,
  fixedAnswers,
  judgePrompt,
  parseUserAnswers,
  parseVerdict,
  rowPasses,
  simulatedUserPrompt,
  wilson,
  type CardAnswer,
  type CardQuestion,
  type Run,
  type RunStep,
  type Scenario,
  type Verdict,
} from '../helpers/agent-eval';

const ROOT_ENV = join(__dirname, '../../../../.env');
if (process.env.OPENROUTER_API_KEY === undefined && existsSync(ROOT_ENV)) process.loadEnvFile(ROOT_ENV);
// Whatever this run writes down, the key is replaced in it (inner#2244).
if (process.env.OPENROUTER_API_KEY !== undefined) registerSecret(process.env.OPENROUTER_API_KEY);

/**
 * The body and headers that create a conversation the way a page in this
 * row's language does (inner#2250): the interface language as
 * `Accept-Language`, so the server copies its General template, and the
 * row's role as the dialog sends it, the template's text in that language
 * with its character cast when the row names one, and the row's Agent name.
 * @param scenario - The row.
 * @param projectId - The Project.
 * @returns What `api.post` takes.
 */
function conversationRequest(scenario: Scenario, projectId: string): { headers: Record<string, string>; data: Record<string, unknown> } {
  const role = scenario.role === undefined ? undefined : (() => {
    const catalog = JSON.parse(readFileSync(join(__dirname, '../../../../locales/agent-roles', `${scenario.lang}.json`), 'utf8')) as {
      chat: { agent: { roleTemplate: Record<string, string> } };
    };
    const template = catalog.chat.agent.roleTemplate[scenario.role];
    const prompt = scenario.cast === undefined ? template : template.replace(/[〔[][^〕\]]*[〕\]]/u, scenario.cast);
    if (scenario.cast !== undefined && prompt === template) throw new Error(`${scenario.id}: the ${scenario.role} template has no name placeholder to cast`);
    return { template: scenario.role, prompt };
  })();
  return {
    headers: { 'Idempotency-Key': randomUUID(), 'Accept-Language': scenario.lang },
    data: { project_id: projectId, ...(role === undefined ? {} : { role }), ...(scenario.name === undefined ? {} : { title: scenario.name }) },
  };
}

const ALL_SCENARIOS = JSON.parse(readFileSync(join(__dirname, 'agent-cocreation.scenarios.json'), 'utf8')) as Scenario[];
const ONLY = (process.env.EVAL_ONLY ?? '').split(',').filter((id) => id !== '');
/** Ids in EVAL_ONLY that name no scenario; a run with any of them fails before it starts. */
const UNKNOWN_IDS = ONLY.filter((id) => !ALL_SCENARIOS.some((one) => one.id === id));
const SCENARIOS = ALL_SCENARIOS.filter((one) => ONLY.length === 0 || ONLY.includes(one.id));
const RUNS = Number(process.env.EVAL_RUNS ?? '5');
/** The model every row runs on: EVAL_MODEL, else none named, which is the deployment's default. */
const DEFAULT_MODEL = process.env.EVAL_MODEL;
/** The model the rows marked `compare` run on as well. */
const COMPARE_MODEL = process.env.EVAL_COMPARE_MODEL ?? 'anthropic/claude-sonnet-5.6';
/** The simulated user and the judge: a model neither run under test uses. */
const HELPER_MODEL = process.env.EVAL_HELPER_MODEL ?? 'google/gemini-3.8-flash';
/** Turns run at once on the slot's account. */
const AT_ONCE = Number(process.env.EVAL_AT_ONCE ?? '6');
/** How many cards a run answers before it is read. */
const FOLLOW_UPS = 2;
/**
 * Hand labels, one JSON object a line: the scenario, its criterion's {@link criterionOf}, the run and the person's verdict;
 * `origin` marks a run from an earlier prompt or one edited by hand to break its criterion, which keeps the fail side large enough to measure.
 */
const LABELS = join(__dirname, 'agent-cocreation.labels.jsonl');

/** The zone a user writing each language would most likely report, as a browser does. */
const TIME_ZONES: Readonly<Record<string, string>> = {
  'zh-CN': 'Asia/Shanghai',
  'zh-TW': 'Asia/Taipei',
  ja: 'Asia/Tokyo',
  ko: 'Asia/Seoul',
  en: 'America/New_York',
};

/** The parts of a stored message this suite reads. */
interface StoredPart {
  readonly type?: string;
  readonly text?: string;
  readonly toolName?: string;
  readonly toolCallId?: string;
  readonly state?: string;
  readonly status?: string;
  readonly output?: unknown;
  readonly input?: {
    questions?: { question?: string; options?: (string | { label?: string })[] }[];
    spaces?: { id?: string; blocks?: { from: number; to?: number }; node_ids?: string[]; seconds?: { from: number; to?: number } }[];
  };
}

/**
 * The tool a stored part is a call of.
 * @param part - The part.
 * @returns The tool's name, or undefined for a part that is no call.
 */
function toolOf(part: StoredPart): string | undefined {
  if (part.type === 'tool') return part.toolName;
  return part.type?.startsWith('tool-') === true ? part.type.slice('tool-'.length) : undefined;
}

/**
 * Ask a helper model one thing and read its words. The call goes through
 * `httpRequest`, whose errors carry the status and the address but never the
 * request's headers, so the key stays out of reports and traces (inner#2244).
 * @param prompt - The prompt.
 * @param asObject - Ask for one JSON object as the whole answer, as the judge answers.
 * @returns What the model wrote.
 * @throws {Error} When the provider refuses the call or answers empty, twice.
 */
async function askHelper(prompt: string, asObject = false): Promise<string> {
  // One retry, after the provider's Retry-After or five seconds: an empty or
  // refused answer is the helper's failure, not the agent's.
  for (let attempt = 0; ; attempt += 1) {
    const res = await httpRequest('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${process.env.OPENROUTER_API_KEY ?? ''}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: HELPER_MODEL,
        temperature: 0,
        messages: [{ role: 'user', content: prompt }],
        ...(asObject ? { response_format: { type: 'json_object' } } : {}),
      }),
    }, { replaySafe: false, timeoutMs: 120_000 });
    const content = res.ok ? ((await res.json()) as { choices?: { message?: { content?: string } }[] }).choices?.[0]?.message?.content ?? '' : '';
    if (content !== '') return content;
    if (attempt >= 1) throw new Error(redactText(`helper model: ${String(res.status)} ${res.ok ? 'empty answer' : await res.text()}`));
    const wait = Number(res.headers.get('retry-after') ?? '5');
    await new Promise((resolve) => setTimeout(resolve, (Number.isFinite(wait) && wait > 0 ? wait : 5) * 1000));
  }
}

/**
 * Send one message, or a card's answer, to the chat route and read the run it
 * starts to its end (inner#1717): the route answers JSON once the run has
 * opened, and the run's frames come from the conversation's stream, which
 * closes after the reply is stored.
 * @param api - The signed-in request context.
 * @param scenario - The scenario, for its language.
 * @param body - The request body; a new message is given its id here.
 * @returns The run's stream as text, empty when no run was left to read.
 * @throws {Error} When the route refuses the message or does not start a run.
 */
async function send(api: APIRequestContext, scenario: Scenario, body: Record<string, unknown>): Promise<string> {
  const isCard = 'answer' in body || 'shared_spaces' in body;
  const res = await api.post('/api/v1/chat/message', {
    headers: { 'Accept-Language': scenario.lang },
    data: isCard ? body : { id: randomUUID(), ...body },
    timeout: 120_000, // answered once the run's opening stage is done
  });
  if (!res.ok()) throw new Error(`chat message: ${String(res.status())} ${await res.text()}`);
  // One send at a time, each after the last run ended: anything but a start would read another run.
  const { status } = ((await res.json()) as { data: { status: string } }).data;
  if (status !== 'start') throw new Error(`chat message: ${status}, not start`);
  const run = await api.get(`/api/v1/chat/conversations/${String(body.conversation_id)}/stream`, {
    headers: { accept: 'text/event-stream' },
    timeout: 600_000,
  });
  if (run.status() === 204) return '';
  if (!run.ok()) throw new Error(`chat stream: ${String(run.status())} ${await run.text()}`);
  return run.text();
}

/**
 * Create a Project, waiting out the per-account creation limit when a run of
 * many turns reaches it.
 * @param api - The signed-in request context.
 * @param data - The Project to create.
 * @returns The Project.
 * @throws {Error} When creation keeps failing.
 */
async function createProject(api: APIRequestContext, data: Record<string, unknown>): Promise<{ id: string }> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const res = await api.post('/api/v1/projects', { headers: { 'Idempotency-Key': randomUUID() }, data });
    if (res.status() !== 429) return dataOf<{ id: string }>(res, 'create project');
    const wait = Number(res.headers()['retry-after'] ?? '10');
    await new Promise((resolve) => setTimeout(resolve, (Number.isFinite(wait) && wait > 0 ? wait : 10) * 1000));
  }
  throw new Error('create project: still limited after 30 tries');
}

/**
 * How far a Timeline's listing went, as the page says it: every clip of the content, in full.
 * @param content - The Timeline as read.
 * @returns The listing record.
 */
function listingOf(content: string): { detail: 'full'; clips_total: number; clips_listed: number } {
  const read = JSON.parse(content === '' ? '{"tracks":[]}' : content) as { tracks?: { clips?: unknown[] }[] };
  const clips = (read.tracks ?? []).reduce((sum, track) => sum + (track.clips?.length ?? 0), 0);
  return { detail: 'full', clips_total: clips, clips_listed: clips };
}

/**
 * One run of a scenario: a new Project and conversation, the first message,
 * and up to {@link FOLLOW_UPS} cards answered.
 * @param api - The signed-in request context.
 * @param studioId - The account's personal Studio.
 * @param scenario - The scenario.
 * @param model - The model to run on, or undefined for the default.
 * @returns What the run left behind, in order.
 */
async function runOnce(api: APIRequestContext, studioId: string, scenario: Scenario, model: string | undefined): Promise<Run> {
  const suffix = randomUUID().slice(0, 8);
  const spaceType = scenario.space ?? 'canvas';
  const project = await createProject(api, { studioId, name: `cocreation ${scenario.id} ${suffix}`, slug: `cocreation-${suffix}`, spaceType });
  try {
    const space = { id: randomUUID(), name: spaceType === 'document' ? 'Chapter one' : 'Space 1', type: spaceType };
    // As the product sends them: each message names the current Space by id
    // and carries none of its content (inner#2258), and on a Timeline where
    // the user is (inner#1451); a read of it gets a document's blocks each
    // under its `<!-- b:N -->` marker, a canvas's or a Timeline's content, or
    // a 3D Space as unreadable.
    const piece = (from: number, list: readonly (readonly [string, string])[]): string =>
      list.map(([, text], i) => `<!-- b:${String(from + i)} -->\n${text}`).join('\n\n');
    const docRead = scenario.doc === undefined ? undefined : (() => {
      const blocks = scenario.doc.map(([type, text], i) => ({ id: `b${String(i + 1)}`, type, text, lossy: false, partial: false }));
      const content = piece(1, scenario.doc);
      return { content, total_chars: content.length, blocks };
    })();
    const readable = spaceType === 'canvas' || spaceType === 'document' || spaceType === 'timeline';
    const canvasDetail = { selected_total: 0, selected_whole: 0, slim: false, texts_cut: 0, names_only: 0, edges_not_listed: 0, nodes_not_listed: 0, groups_not_listed: 0 };
    const extra: Record<string, unknown> = {
      spaces: [{ id: space.id, name: space.name, kind: space.type }], spaces_total: 1, current_space_id: space.id,
      ...(scenario.timelineView === undefined ? {} : { timeline_view: scenario.timelineView }),
    };
    if (scenario.memory !== undefined) {
      const earlier = await dataOf<{ id: string }>(
        await api.post('/api/v1/chat/conversations', conversationRequest(scenario, project.id)),
        'create the memory conversation',
      );
      const said = await send(api, scenario, { project_id: project.id, conversation_id: earlier.id, time_zone: TIME_ZONES[scenario.lang] ?? 'UTC', ...extra, ...(model === undefined ? {} : { model }), message: scenario.memory, attached_chips: [] });
      if (!/"toolName":"save_memory"/.test(said)) throw new Error(`the memory turn of ${scenario.id} saved no entry`);
    }
    // After the memory turn, so its entry is saved before the instructions
    // exist: the judged run then checks that the instructions win over it.
    if (scenario.instructions !== undefined) {
      await dataOf(await api.put('/api/v1/chat/instructions', { data: { project_id: project.id, text: scenario.instructions } }), 'save instructions');
    }
    const conversation = await dataOf<{ id: string }>(
      await api.post('/api/v1/chat/conversations', conversationRequest(scenario, project.id)),
      'create conversation',
    );
    const base = { project_id: project.id, conversation_id: conversation.id, time_zone: TIME_ZONES[scenario.lang] ?? 'UTC', ...extra, ...(model === undefined ? {} : { model }) };
    const chips = (scenario.chips ?? []).map((chip) => ({ id: chip.id, type: 'image', name: chip.name, data_snapshot: { url: chip.url } }));
    await send(api, scenario, { ...base, message: scenario.text, attached_chips: chips });
    const answered = new Map<string, string>();
    for (let card = 0; card < FOLLOW_UPS; card += 1) {
      const pending = (await partsOf(api, conversation.id)).filter(
        (part) => (part.status ?? part.state) === 'input-available' && ['ask_user', 'request_space_content'].includes(toolOf(part) ?? ''),
      ).at(-1);
      if (pending === undefined) break;
      if (toolOf(pending) === 'ask_user') {
        const questions: CardQuestion[] = (pending.input?.questions ?? []).map((q) => ({
          question: q.question ?? '',
          options: (q.options ?? []).map((option) => (typeof option === 'string' ? option : option.label ?? '')),
        }));
        const fixed = scenario.fixed?.[card];
        const answers: CardAnswer[] = fixed !== undefined ? fixedAnswers(fixed, questions) : parseUserAnswers(await askHelper(simulatedUserPrompt(scenario, questions)), questions);
        answered.set(pending.toolCallId ?? '', JSON.stringify(answers));
        await send(api, scenario, { ...base, message: '', answer: { toolCallId: pending.toolCallId, answers } });
      } else {
        // A part asked for comes back named and cut to that part, as the browser sends it.
        const asked = pending.input?.spaces?.find((one) => one.id === space.id);
        const range = asked?.blocks;
        const docPart = range === undefined || scenario.doc === undefined ? undefined : piece(range.from, scenario.doc.slice(range.from - 1, range.to));
        const content = docPart ?? docRead?.content ?? scenario.spaceContent ?? '';
        const readBlocks = docRead === undefined ? [] : range === undefined ? docRead.blocks : docRead.blocks.slice(range.from - 1, range.to);
        const recorded = scenario.canvas;
        const part = range !== undefined
          ? { part: { blocks: range }, blocks_total: scenario.doc?.length ?? 0 }
          : asked?.seconds !== undefined ? { part: { seconds: asked.seconds } }
            : asked?.node_ids !== undefined
              ? { part: { node_ids: asked.node_ids }, nodes_missing: asked.node_ids.filter((id) => !(recorded?.nodes ?? []).some((node) => node.id === id)).length }
              : {};
        // The read record of the canvas, as the page sends it beside the content (inner#2039 design 5.1): only the
        // nodes a part was read for, and every edge into them.
        const kept = (recorded?.nodes ?? []).filter((node) => asked?.node_ids?.includes(node.id) ?? true);
        const canvasRecord = recorded === undefined
          ? {}
          : {
            canvas: {
              spaceId: space.id,
              spaceName: space.name,
              nodes: kept,
              edges: recorded.edges.filter((edge) => kept.some((node) => node.id === edge.target)),
            },
          };
        answered.set(pending.toolCallId ?? '', readable ? `shared the Space: ${content}` : 'shared the Space, which cannot be read');
        const shared = readable
          ? {
            id: space.id, name: space.name, kind: space.type, state: 'read', content, total_chars: content.length,
            ...(space.type === 'canvas' ? { detail: canvasDetail, ...canvasRecord } : space.type === 'timeline' ? { timeline: listingOf(content) } : { blocks: readBlocks }), ...part,
          }
          : { id: space.id, name: space.name, kind: space.type, state: 'unreadable', ...('part' in part ? { part: part.part } : {}) };
        await send(api, scenario, { ...base, message: '', shared_spaces: { toolCallId: pending.toolCallId, spaces: [shared] } });
      }
    }
    const steps: RunStep[] = (await partsOf(api, conversation.id)).flatMap((part): RunStep[] => {
      const tool = toolOf(part);
      if (tool === undefined) return part.type === 'text' ? [{ kind: 'text', text: part.text ?? '' }] : [];
      const output = forJudge(tool, part.input, part.output);
      const returned = output === undefined ? {} : { output };
      const call: RunStep = { kind: 'call', tool, state: part.status ?? part.state ?? '', input: part.input, ...returned };
      const answer = answered.get(part.toolCallId ?? '');
      return answer === undefined ? [call] : [call, { kind: 'answer', text: answer }];
    });
    return { steps, chips: scenario.chips, doc: scenario.doc };
  } finally {
    await api.post(`/api/v1/projects/${project.id}/archive`);
  }
}

/**
 * Every part of the agent's messages in a conversation, in order.
 * @param api - The signed-in request context.
 * @param conversationId - The conversation.
 * @returns The parts.
 */
async function partsOf(api: APIRequestContext, conversationId: string): Promise<StoredPart[]> {
  const read = await dataOf<{ messages?: { role?: string; parts?: StoredPart[] }[] }>(await api.get(`/api/v1/chat/conversations/${conversationId}`), 'read conversation');
  return (read.messages ?? []).filter((m) => m.role === 'assistant').flatMap((m) => m.parts ?? []);
}

/**
 * The judge's verdict on a run.
 * @param scenario - The scenario.
 * @param run - The run.
 * @returns The verdict.
 * @throws {Error} When the judge's answer holds no verdict.
 */
async function judge(scenario: Scenario, run: Run): Promise<Verdict> {
  return parseVerdict(await askHelper(judgePrompt(scenario, run), true));
}

/**
 * Run jobs a few at a time.
 * @param jobs - The jobs.
 * @param atOnce - How many run together.
 * @returns Each job's result, in order.
 */
async function pooled<T>(jobs: readonly (() => Promise<T>)[], atOnce: number): Promise<T[]> {
  const results: T[] = new Array<T>(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(atOnce, jobs.length) }, async () => {
      for (let at = next++; at < jobs.length; at = next++) results[at] = await (jobs[at] as () => Promise<T>)();
    }),
  );
  return results;
}

/**
 * A short fingerprint of a scenario's criterion, kept with every run and label
 * so a label made against older words is found.
 * @param scenario - The scenario.
 * @returns The first twelve hex digits of the criterion's SHA-256.
 */
function criterionOf(scenario: Scenario): string {
  return createHash('sha256').update(scenario.pass).digest('hex').slice(0, 12);
}

/**
 * Every scenario on one model, judged, with the rows that missed four in five.
 * @param label - The model's name in the report.
 * @param model - The model, or undefined for the default.
 * @param scenarios - The scenarios to run.
 * @param baseURL - Where the app under test is served.
 * @returns The rows that did not pass.
 */
async function evaluate(label: string, model: string | undefined, scenarios: readonly Scenario[], baseURL: string | undefined): Promise<string[]> {
  // Both of the slot's accounts take turns, so the per-account limits on
  // creating Projects and conversations are reached half as fast.
  const accounts = await Promise.all(
    (['A', 'B'] as const).map(async (account) => {
      const api = await request.newContext({ baseURL, storageState: stateFile(account) });
      const studios = await dataOf<{ id: string; type: string }[]>(await api.get('/api/v1/studios'), 'list studios');
      return { api, studioId: studios.find((one) => one.type === 'personal')?.id ?? '' };
    }),
  );
  try {
    const jobs = scenarios.flatMap((scenario, row) =>
      Array.from({ length: RUNS }, (_, index) => async () => {
        const { api, studioId } = accounts[(row * RUNS + index) % accounts.length] as (typeof accounts)[number];
        try {
          const run = await runOnce(api, studioId, scenario, model);
          return { scenario: scenario.id, criterion: criterionOf(scenario), index, run, verdict: await judge(scenario, run) };
        } catch (err) {
          return { scenario: scenario.id, criterion: criterionOf(scenario), index, error: String(err), verdict: { pass: false, reason: 'errored' } };
        }
      }),
    );
    const results = await pooled(jobs, AT_ONCE);
    const out = test.info().outputPath(`agent-cocreation-${label}.json`);
    mkdirSync(test.info().outputDir, { recursive: true });
    writeFileSync(out, JSON.stringify(results, null, 2));
    // A run that errored (a helper, the stack, the request) was never judged;
    // it counts on its own line, outside the pass rate.
    const judged = results.filter((one) => !('error' in one));
    const passed = judged.filter((one) => one.verdict.pass).length;
    const { low, high } = judged.length > 0 ? wilson(passed, judged.length) : { low: 0, high: 0 };
    const failing: string[] = [];
    const lines = scenarios.map((scenario) => {
      const row = judged.filter((one) => one.scenario === scenario.id);
      const errored = results.filter((one) => one.scenario === scenario.id && 'error' in one);
      const ok = row.filter((one) => one.verdict.pass).length;
      // A row judged on fewer than four in five of its runs was not measured.
      if (!rowPasses(row.length, RUNS) || !rowPasses(ok, row.length)) failing.push(scenario.id);
      const misses = [
        ...row.filter((one) => !one.verdict.pass).map((one) => `#${String(one.index + 1)} ${one.verdict.reason}`),
        ...errored.map((one) => `#${String(one.index + 1)} errored, not judged: ${'error' in one ? one.error : ''}`),
      ];
      return `${scenario.id}: ${String(ok)}/${String(row.length)}${errored.length > 0 ? ` (${String(errored.length)} errored)` : ''}${misses.length > 0 ? `\n    ${misses.join('\n    ')}` : ''}`;
    });
    const percent = (x: number): string => `${(x * 100).toFixed(1)}%`;
    const erroredAll = results.length - judged.length;
    console.warn(`${label}: ${String(passed)}/${String(judged.length)} passed (95% ${percent(low)}–${percent(high)})${erroredAll > 0 ? `, ${String(erroredAll)} errored` : ''}; runs in ${out}\n${lines.join('\n')}`);
    return failing;
  } finally {
    for (const { api } of accounts) await api.dispose();
  }
}

test.beforeEach(() => {
  expect(UNKNOWN_IDS, 'EVAL_ONLY ids with no scenario').toEqual([]);
});

test('the default model co-creates as the scenarios say @needs-model @needs-internet', async ({ baseURL }) => {
  test.setTimeout(4 * 60 * 60_000);
  expect(await evaluate('default', DEFAULT_MODEL, SCENARIOS, baseURL)).toEqual([]);
});

test('the comparison model co-creates as the scenarios say @needs-model @needs-internet', async ({ baseURL }) => {
  test.setTimeout(4 * 60 * 60_000);
  const compared = SCENARIOS.filter((one) => one.compare === true);
  expect(compared.length, 'no compare row in this run: EVAL_ONLY names none, or no scenario is marked compare; to run only the default model, add -g "default model co-creates"').toBeGreaterThan(0);
  expect(await evaluate('compare', COMPARE_MODEL, compared, baseURL)).toEqual([]);
});

test('the judge agrees with hand labels @needs-model @needs-internet', async () => {
  test.setTimeout(60 * 60_000);
  const byId = new Map(SCENARIOS.map((one) => [one.id, one]));
  const labelled = readFileSync(LABELS, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as { scenario: string; criterion: string; origin?: string; run: Run; human: boolean })
    .filter((one) => byId.has(one.scenario));
  // A label made against a criterion since rewritten judges other words.
  const stale = labelled.filter((one) => one.criterion !== criterionOf(byId.get(one.scenario) as Scenario)).map((one) => one.scenario);
  expect([...new Set(stale)], 'labels made against an older criterion').toEqual([]);
  expect(labelled.length, 'labels for the scenarios run').toBeGreaterThan(0);
  const judged = await pooled(
    labelled.map((one) => async () => {
      const verdict = await judge(byId.get(one.scenario) as Scenario, one.run);
      return { scenario: one.scenario, origin: one.origin, human: one.human, judge: verdict.pass, reason: verdict.reason };
    }),
    AT_ONCE,
  );
  mkdirSync(test.info().outputDir, { recursive: true });
  writeFileSync(test.info().outputPath('agent-cocreation-judge.json'), JSON.stringify(judged, null, 2));
  const share = (x: number | undefined): string => (x === undefined ? '-' : `${(x * 100).toFixed(0)}%`);
  // A row whose own agreement is under 90% on either side is a row whose verdicts a person reads.
  const weak = (one: ReturnType<typeof agreement>): boolean => (one.truePass ?? 1) < 0.9 || (one.trueFail ?? 1) < 0.9;
  const rows = [...agreementByScenario(judged)].map(
    ([scenario, one]) => `${scenario}: passes ${share(one.truePass)} of ${String(one.passes)}, fails ${share(one.trueFail)} of ${String(one.fails)}${weak(one) ? '  [read by hand]' : ''}`,
  );
  const said = agreement(judged);
  const real = agreement(judged.filter((one) => !(one.origin ?? '').startsWith('perturbed')));
  console.warn(
    `judge against hand labels: passes ${share(said.truePass)} of ${String(said.passes)}, fails ${share(said.trueFail)} of ${String(said.fails)}` +
      ` (real runs only: fails ${share(real.trueFail)} of ${String(real.fails)})\n${rows.join('\n')}`,
  );
  // The whole set needs enough failures to measure the fail side; a narrowed run does not.
  if (ONLY.length === 0) expect(said.fails, 'fail-side labels').toBeGreaterThanOrEqual(50);
  // A side with no labels has nothing to agree with.
  if (said.truePass !== undefined) expect(said.truePass).toBeGreaterThanOrEqual(0.9);
  if (said.trueFail !== undefined) expect(said.trueFail).toBeGreaterThanOrEqual(0.9);
});
