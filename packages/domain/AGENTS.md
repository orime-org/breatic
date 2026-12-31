# @breatic/domain

The business core shared by server and worker. These rules apply when you change anything under `packages/domain/`.

## Auth and tasks

### Studio-level auth lives here

**Studio-level authorization (`auth/studioAuth.service.ts`, `auth/studioMembers.repo.ts`) lives in domain; project-level authorization lives in core `auth/`.** Collab checks project roles and cannot import domain, so project-level code placed here is out of its reach.

### Upstream step repos are worker-only

**`task/upstreamStep.repo.ts` (`task_upstream_steps`) and `task/upstreamClone.repo.ts` (`studio_upstream_clones`) are written only by worker, and read only by worker except in three server reads. Two are where server ends a planned video tool run or an analysis outside the worker (a cancelled wait, an admission whose queueing failed): `inFlightObjectKeys` in `mini-tool/execution.service.ts` reads the task's steps to queue for reclaim the work objects of its container jobs with no result and the objects of its model steps that returned with no result, and `completeMiniToolConsumptionSet` in `mini-tool/consumption-producer.service.ts` reads them to close the run's consumption set. The third is `draftRefOf` in `task/draft.ts`, which reads a result step's `draftRef` when the server admits a draft's final.** `task_upstream_steps` holds a container mini-tool's `container_job` step, a planned run's job steps, the result steps of a canvas generation asking for several results (one per request, each with its own provider ticket, a request making the model's `outputs_per_run` results; a run whose model another call follows has them whatever its count, and one more per request for its first call) and the upstream calls of tasks from before provider, which the worker turns into a provider ticket on their next pickup; `studio_upstream_clones` is the clone cache the worker writes from provider's answers and hands back on every plan.

## Credits

### Estimate credits through the model catalog

**Estimate credits only with `estimateModelCredits` / `estimateTaskCredits` in `model-catalog/model-catalog.ts`, and ask why no upstream takes a run only with `inputRefusalFor` there (`inputRefusalsFor` when every refusal on each upstream the route tries is needed).** They lay the run out with shared `prepareRunParams`, have provider price it on the upstream the route picks and turn that into credits with shared `creditEstimateOf`, the same steps the panels take; the enqueue pre-check depends on every estimate coming out the same way.

### Charging is atomic and idempotent

**A charge for delivered work is recorded as a `credit_charge_requests` row in the transaction that records the delivery (`requestCharge`; a finished task through `markCompletedAndBill`) and settled by `settleCharge`, which applies the charge, its ledger rows and its hold release and marks the row settled in one commit; a call with no delivery transaction to join (a chat turn, a consolidation, a text-tool run, a looked-up model call) goes through `chargeOnce(kind, refKey, ...)`.** One row per kind, actor and reference keeps a retry or a second settler from charging twice, and a settlement that fails stays pending for the worker's `credit-charge-sweep`, so a recorded charge is never dropped. **A video mini-tool with persistent per-step consumption records its request in `settleMiniToolCharge(taskId)`, which claims the task billing guard and sums its complete recorded consumption once in that transaction; callers supply no replacement amount.**

**A canvas run that spends credits (generation, understanding, a mini-tool) is admitted by `creditHoldService.reserveCredits`, which holds its estimate under the studio's debt lock; its charge passes `releaseHold` so the hold is released in the charge's own transaction, and every other end of the run releases it.** Admissions that only read the balance let concurrent runs spend the same credits. Agent chat and Timeline web-animation executions hold nothing: a turn or an execution is admitted on a balance above zero and charged what it spent. How holds and admission fit together: [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md#credit-admission-and-monthly-spend-limits).

**Every admission that spends credits judges the Studio's monthly spend limits before the balance (`spendCapHit` in `credit/creditHold.service.ts`): a holding run with its estimate, under the debt lock; a balance admission once, through `judgeBalanceAdmission`.** A second admission path that skips it lets one person or one Studio spend past what its admin allowed.

**Every consumption is multiplied by `CREDIT_MULTIPLIER` (default 1).** It is a deployment setting that the model catalog also applies, so a cost computed without it bills a different number than the one shown.

**Every credit figure that is estimated, held, charged or shown settles to 0.01, rounded up, through `ceilToCreditCent` (`packages/shared/src/credit-cent.ts`) and the helpers built on it (`toChargeMicro`, `toChargeCredits`, `formatCredits`); never round a credit figure to cents any other way.** A second rounding drifts from the first, and a run is then held, refused, charged and shown by different numbers. Check: am I writing `toFixed`, `Math.ceil` or `Math.round` to bring credits to two decimals?

### Losing admin releases credit designations

**The moment someone stops being a studio's admin, every credit lot they designated to that studio is released with `releaseDesignations` (`credit/creditLot.service.ts`), in the same transaction as the role change.** A designation is what lets a studio spend, so lots left designated would keep funding a studio its former admin no longer governs. How an admin is lost (only through a transfer): [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md#studio-admin-and-credit-designations).

## Agent

### Tools and generation templates

**The agent works with tools (one external action each, in `agent/tools/`) and generation templates (a fixed workflow of generate nodes, the files it brings, the text nodes of words it writes for the user to edit and the inputs the user supplies, one file each under `packages/shared/src/canvas/templates/`, registered in `generation-templates.ts`).** The agent helps the user work in their Spaces: it calls tools and proposes nodes, optionally starting from a template, and an online Agent's proposal lands on the canvas only when the user presses Place or Run on its card; a local Agent's lands once the server has checked it.

**A skill is a way of working the agent reads on demand: one agentskills.io `SKILL.md` per directory under the repository's `skills/`, read with `get_skill` (`agent/skills/skill-loader.ts`).** A creation flow is reference craft the agent weighs against the user's situation: how a kind of piece is usually made and why, what only the user knows, which templates fit each part and where the work goes wrong; what a template takes and draws stays in the template's own definition (read with `get_generation_template`); a method gives the craft of one kind of step, and the template craft is read from `skills/writing-prompts/references/`. A skill says its own way of working only: what to ask, how many takes and when to offer stay in the system prompt's co-creation rules, and `cocreation-inventory.test.ts` holds its text to them.

Check: is this one external action (a tool), a fixed way of generating (a template) or a way of working through several of them (a skill)?

Before changing templates or how the agent proposes them, read the generation templates section of [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md#%E7%94%9F%E6%88%90%E6%A8%A1%E6%9D%BF).

### The agent runs in its caller's loop

**The agent runs inside the loop of whoever calls it; it starts no other process, thread or agent.** A turn then has one context, one budget and one stop signal.

### Tool guidance lives in the tool definition

**Everything about a product tool (what it does, when to use it, how to read its answer) is written in its `description` and its fields' `.describe()`; a template's words to the model are its `agentNote` and `triggers` in the template definition.** Guidance written anywhere else is a second copy that drifts, and it stays behind when the tool is removed. The Agent's own memory tools (`save_memory`, `delete_memory`, `read_memory`) are the one exception: their definitions give arguments and answers, and when to use them is said only in the system prompt ([server rule](../server/AGENTS.md#the-system-prompt-names-no-product-tool)). `agent/tools/__tests__/tools-say-their-own-use.test.ts` guards this side. A tool or template is handled specially only when that has been explicitly asked for.

Check: is the sentence I am writing about one tool or template? Then it belongs in that tool's or template's own definition. Changing such words runs the co-create suite ([server rule](../server/AGENTS.md#prompt-changes-run-the-co-create-suite)).

### One place assembles the agent

**An online Agent's model, picture capability and tools are resolved once per turn by async `buildAgentConfig` in `agent/agent-config.ts`; a consolidation only rebuilds its memory instructions through `instructionsForAgentMemory`.** A second assembly point lets model capability, tools and message preparation disagree.

### Picture requests are projected once

**Use `projectAgentRequest` for the initial request and every SDK step; persist original logical picture facts and project independent copies.** Its selected pictures, expansion order and thinking checks are also the facts used for history hashes and counting. Tool execution prepares pictures once; `toModelOutput` and sending middleware perform no storage IO. Before changing these contracts, read [Agent picture requests](../../docs/ARCHITECTURE.md#agent-picture-requests).

### Tool errors state the problem

**An error returned to the agent states what is wrong, which rule it breaks and the facts needed to reason about it; it names a fix only when the fix is unique and certain from this error alone** (drop a duplicate, copy a fixed value, remove a field that does not exist). A computed fix is a second judgement that must agree with every other check, and those combinations cannot be enumerated.

Check: is this sentence stating the error and the rule, or plotting a route for the reader? If a route, is it the only one, and does following it certainly clear this error?

### Tool failures throw

**A tool's `execute` throws on failure; it does not catch the error and return it as an ordinary result.** The AI SDK turns a thrown error into a `tool-error` the model can act on, while a returned string reads as success; retry behaviour is steered by the system prompt and the model-call layer.
