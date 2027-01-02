# @breatic/server

The HTTP service (Hono). These rules apply when you change anything under `packages/server/`.

## Layout

### Server modules

**Server-only business logic lives in `src/modules/<domain>/`, each with its own service, repo and tests; routes and middleware reach services through the `@server/modules` barrel.** The barrel re-exports services only, so one place shows what the routes depend on.

## Internal API and back office

### Internal API is a second listener

**Routes under `routes/internal/` and the `middleware/internal-*` files mount only on the app built by `createInternalApp()` in `internal-app.ts`, never on the public app.** That app is a second listener, started only when `INTERNAL_API_ENABLED=true` and bound to `INTERNAL_API_HOST:INTERNAL_API_PORT` (default `127.0.0.1:3002`), and every request must carry a signature made with `INTERNAL_API_SECRET` by the back office, or with `COMMERCE_API_SECRET` by the billing service under `/internal/v1/commerce/` (each with a `_PREVIOUS` key during rotation); a route mounted on the public app is reachable from the internet. With it enabled the process also runs the explicit maintenance loop and, when `COMMERCE_API_URL` is set, the commerce outbox relay, and startup exits when `config/maintenance.yaml` (or, when selling, `config/commerce.yaml`) cannot be read. Physical maintenance defaults off in its tracked configuration; do not enable it by changing upload behaviour.

Who can reach the port is decided by where it is published. Before changing the listener, its ports or the deployment, read [self-host/DEPLOYMENT-CONNECTIONS.md](../../self-host/DEPLOYMENT-CONNECTIONS.md#back-office-internal-api).

### The back office writes only through internal endpoints

**The back office never writes the product database; every write it needs is an internal endpoint in this package that performs the write itself.** The back office records the request and its audit trail, calls the endpoint and shows the result, so every change passes through the product's own rules and transactions.

## Auth

### Unauthenticated entry points are rate limited

**Register, login, Google login and password recovery are rate limited, and every limit is defined only in `config/rate-limits.yaml`.** Counting uses only the `X-Real-IP` our nginx writes (IPv6 counted per /64), and a request that did not come through our proxy and is not from loopback gets 403. Login, password recovery and recovery-code reset are also counted per address plus email, so people behind one exit address do not use up each other's attempts. All limits for a request are decided in one step, and a rejected request consumes none of them.

**Signup by email is two-step when mail is enabled: a 6-digit code must be entered before the account and session are created, no recovery code is issued, and recovery goes by email. With mail disabled, signup creates the account and session at once and shows a recovery code, and recovery uses only that code.** A user without a personal studio is sent through onboarding.

**Every environment requires login; no switch turns it off.** `repo-lint`'s `no-auth-bypass-residue` scans every tracked file, whatever its extension.

### Protected routes answer 401

**A route behind `requireAuth` (`middleware/auth.ts`) answers 401 to an unauthenticated request; 404 only means no such route.** A 404 from an unauthenticated probe therefore says nothing about whether a protected route exists.

## Errors and requests

### AppError messages come from t()

**Services throw `AppError` subclasses, and every message comes from `t()`, never a literal.** `errorHandler` (`middleware/error-handler.ts`) sends `AppError.message` to the client as is, and the product ships in every language of `INTERFACE_LOCALES`.

**The error handler decides the response by who caused the error: only `AppError` (ours) and `HTTPException` (Hono could not read the body) map to their own status; everything else is a 500 plus `logger.error`.** An exception's type says something failed to parse, not whose input it was; our own config yaml is parsed lazily inside requests.

**Routes never parse request bodies themselves; they mount `validate(target, schema)` from `@breatic/core` (`packages/core/src/http/validate.ts`).** `breatic/no-untranslated-error-message` and `breatic/no-raw-body-parse` enforce both rules.

Check: will a user read this sentence? Then it must come from `t()`.

**A refusal of the request's own structure, or of a chat model no longer listed, carries `error.reason: 'request_shape'` (`REQUEST_SHAPE_REASON`), which the web client reads as "this page predates the release"; a refine or `superRefine` that checks structure rather than a value (which fields a kind of thing must carry) passes `params: REQUEST_SHAPE_PARAMS`.** `validate()` marks structural zod codes on its own, but every refine reports `custom`, the code value rules use too. Check: could a user's own input trip this refine? Then it checks a value and stays unmarked.

## Streaming and chat

### SSE streams carry no ownership ids

**SSE is used only by agent chat (`GET /chat/conversations/:id/stream` in `routes/chat.ts`), the client of local Agents (`GET /local-agent/events` in `routes/local-agent.ts`) and the text mini-tool (`routes/text-tools.ts`), and event `data` carries no ownership ids, except the `work` event of `GET /local-agent/events`, which names the conversation and Project of the signed-in user's own Agent that has work.** Ownership is held by the `conversations` row (`user_id`, `project_id`); per-operation audit goes to the application logger, not onto the wire.

**An online Agent's run belongs to its conversation, not to a request: it runs on the server whoever reads, and its resumable stream (`src/agent/run-stream.ts`) replays every frame to each page that attaches.** Explicit stop, conversation deletion, account freeze, shutdown or losing the account's lease stops the Agent; a page departure only releases its read. Freeze prevents subsequent Agent steps while already accepted generation and upload work retains its original identity and completion path.

**A local Agent's run belongs to no server process: everything about it is in Redis (`src/agent/local-run-store.ts`), each change is one Lua script, and any instance answers any request about it.** The program may work for hours, across releases. A run nobody works on any more is ended by whoever finds it and is never started again, because it may have changed files and spent credits already.

**The text mini-tool stops its model run when the user leaves or its account consumer stops (freeze, shutdown, lost lease), whichever comes first, and the run is still read to its end so its usage is settled.** `streamUntilClientLeaves` (`src/utils/sse-stream.ts`) detects departure even before the body begins, and the route's own `text` account consumer aborts the same run and closes the output. Watching only `StreamingApi.write` or `s.onAbort` misses early departures.

Check: is this stream tied to the request that opened it? Then its producer must receive the signal and stop when nobody is listening or its account consumer stops.

### SSE finalization is a plain async function

**Work that must happen when a turn ends (persisting, billing) is a plain async function that does all its side effects and returns the events to emit; the stream awaits it and then yields them.** A client disconnect calls `.return()` on the generator: code after the loop is skipped, code after the first `yield` in `finally` does not run, and `yield*` to an inner generator in `finally` runs none of it. `packages/domain/src/agent/turn-finalizer.ts` has this shape.

Check: does this finalization still run when nobody reads the stream any more? Test disconnects with `gen.next()` then `gen.return()`; a test that reads the stream to the end cannot find this.

### A complete tool call is not an executed one

**A tool call the AI SDK has fully assembled has not necessarily run.** Calls are queued and executed only at the step's `model-call-end`, which comes from the provider's `finish`; a turn stopped before `finish` arrives leaves a complete call with full arguments that never ran, and it carries no `argumentsIncomplete`. Once a tool does start, it always reports an end.

Check: am I asserting a call certainly ran, or certainly did not? First establish where the turn stopped. To build that window in a test, hold back the `finish` part and stop the turn once the stream has been read dry, as `__tests__/agent/tool-part-terminal-state.test.ts` does in `does not say a fully-sent call the turn never ran was still running`.

### Conversation ownership

**Conversation ids come from the client, so every endpoint that writes into a conversation first checks that it belongs to this user, belongs to this project and is not soft-deleted, and answers 404 for each failure.** A user may have several tabs on different conversations, so the server cannot hold a "current" one.

**A conversation is created automatically in one place only, the open-chat endpoint; every other endpoint that takes a conversation id writes to it and never creates one.** `POST /chat/conversations` creates one only when the user asks for a new conversation. A second creation point turns a stale id into a silent new conversation while the user thinks they are still in the old one.

Check: am I writing to a conversation id the client gave me? Were all three checked? Details: [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md#chat-conversation-ownership).

### The system prompt names no product tool

**The whole system prompt (the `src/agent/context.ts` template, the memory sections, the Agent's role section and the closing `## Project Instructions` section that `instructionsForAgentMemory` in `packages/domain/src/agent/instructions.ts` assembles) and every role template in `locales/agent-roles/`, in every interface language, hold rules that apply to every tool (call tools rather than writing the call out, read errors, say what you could not get), how the Agent co-creates and the memory protocol: when to use the Agent's own memory tools (`save_memory`, `delete_memory`, `read_memory`) and that turns which left the context are read with `read_conversation`; they say nothing about any product tool, even without naming it.** Each piece of guidance then has one home: the memory tools' timing lives in the protocol, every other tool's in its own definition ([domain rule](../domain/AGENTS.md#tool-guidance-lives-in-the-tool-definition)). `__tests__/agent/system-prompt.test.ts` lets the prompt name only those memory tools and the two record tools, so an unnamed description is caught by this rule alone. The base prompt keeps what every role needs under `### Each medium in Breatic`, one paragraph per medium saying where and how it is done in Breatic (`In Breatic:`, or an unlabelled sentence) and its `Reach:`; the working method (Ask, Takes, Craft, Keep) is the role's, one paragraph per medium under `### By medium` in the General template. A new Space type or model medium gets its paragraph on both sides, and a Space that gains something the Agent can do there has both rewritten; the same test maps every `SpaceTypeSchema` option and every `MODALITIES` entry to a paragraph on each side and fails until one is written.

### Prompt changes run the co-create suite

**A change to the system prompt, a tool's description, a template's words to the model or a skill's text under `skills/` runs `packages/web/tests/smoke/agent-cocreation.spec.ts` (`@needs-model @needs-internet`) on the dev stack before the PR, and the PR carries its per-row pass counts and overall rates.** Unit tests pin the words; only real turns show what a model does with them, and a wording that fixes one row often moves another. A change that keeps the meaning, such as translating or renaming what the words name, does not run it. A behaviour newly expected of the agent gets a row in `agent-cocreation.scenarios.json`, and the judge is checked against hand labels (the suite's last case) whenever the criteria change. A series of PRs that each add generation templates and change no other words to the model runs the suite once, before the series' last PR, which carries the counts for the whole series; each earlier PR names the series it belongs to.

## Billing

### Billing runs in the billing service

**Credit-pack purchases, memberships, refunds and referral codes are run by a separate billing service: the product forwards those user requests to it (`modules/commerce/commerce-client.ts`), answers its signed calls on the internal listener, and tells it about payment lots, account erasures, referral bindings, influencer status changes and enterprise conversions through `commerce_outbox` rows written in the same transaction as the change.** repo-lint `no-billing-in-product` keeps the Stripe SDK, a Stripe webhook and the moved modules out of this repository.

Check: does this change need Stripe or a purchase record? Then it belongs in the billing service, and the product sends an outbox event or answers an internal endpoint.
