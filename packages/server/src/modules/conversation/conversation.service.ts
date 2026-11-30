// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Conversation service — business logic for conversations and messages.
 *
 * Enforces ownership checks at the service layer before delegating
 * to the conversation repository.
 */

import { projectRepo } from "@breatic/domain";
import * as conversationRepo from "@server/modules/conversation/conversation.repo.js";
import * as messageRepo from "@server/modules/conversation/conversation-message.repo.js";
import * as runningTurnsService from "@server/modules/conversation/running-turns.service.js";
import * as projectService from "@server/modules/project/project.service.js";
import * as userRepo from "@server/modules/auth/user.repo.js";
import { answersMismatch, readQuestionnaire, spaceRequestInputSchema, t } from "@breatic/shared";
import { spaceAnswerMismatch } from "@server/modules/conversation/space-answer-mismatch.js";
import { db, NotFoundError, ForbiddenError, getAgentConfig, ValidationError } from "@breatic/core";
import { ASK_USER, REQUEST_SPACE_CONTENT } from "@breatic/domain";
import type { AgentModelChoice, AskUserAnswer, ChatConversation, ConversationEntity, MessageData, SharedSpace, SpaceRequestAnswer, SpaceRequestInput } from "@breatic/shared";
import type { ReadDocument } from "@server/agent/history-replay.js";
import { askResultForModel, cardOutputOf, spacesForModel, type SpaceRequestResult } from "@server/agent/ask-result.js";

/**
 * Validate that a conversation exists and belongs to the given user.
 * @param conversationId - Conversation UUID
 * @param userId - Requesting user UUID
 * @returns The validated conversation entity
 * @throws {NotFoundError} if conversation does not exist
 * @throws {ForbiddenError} if userId does not match the conversation owner
 */
async function validateOwnership(
  conversationId: string,
  userId: string,
): Promise<ConversationEntity> {
  const conv = await conversationRepo.getConversation(conversationId);
  if (!conv) throw new NotFoundError(t("server.error.not_found"));
  if (conv.userId !== userId) throw new ForbiddenError(t("server.error.forbidden"));
  return conv;
}

/**
 * Assert that the given user may access the given conversation.
 *
 * Shared entry point for REST route handlers that need to reject cross-tenant
 * reads (e.g. conversation attachment listings) before doing any work.
 * Discards the returned entity so call sites read as an assertion rather than
 * a fetch.
 * @param conversationId - Conversation UUID from untrusted client input
 * @param userId - Authenticated user UUID from the session
 * @throws {NotFoundError} if conversation does not exist
 * @throws {ForbiddenError} if the user does not own the conversation
 */
export async function assertAccess(
  conversationId: string,
  userId: string,
): Promise<void> {
  await validateOwnership(conversationId, userId);
}

/**
 * Open chat in a project: the list, plus whatever the user was last saying.
 *
 * This is the client's single entry point into a project's chat, and the only
 * place a conversation is created *for* them rather than *by* them -- the
 * deliberate counterpart is {@link createConversation}. It is also the only
 * place one is created on the user's behalf. It creates one when the
 * project has none, so a client always leaves here holding an id — which is why
 * sending a message can require one rather than having a creation path of its
 * own.
 *
 * Access is judged as a WRITE. It creates, so a member who may only read the
 * project must not get through, or a look-only visit leaves a conversation
 * behind in someone else's project.
 *
 * "What the user was last saying" is computed, never stored. Storing it would
 * mean one value per (user, project), and a user with two tabs on two
 * conversations has two states that one value cannot hold — which is why the
 * previous design was withdrawn.
 * @param userId - The signed-in user
 * @param projectId - Project being opened
 * @returns The first page of this user's conversations in this project,
 *   whether more follow, and the most recently
 *   used one together with its messages
 * @throws {NotFoundError} if the caller is not a member of the project
 * @throws {ForbiddenError} if they are a member but may only read
 */
export async function openChat(
  userId: string,
  projectId: string,
): Promise<{
  conversations: ConversationEntity[];
  /** The list goes on past the page above, and the next one is a request away. */
  hasMoreConversations: boolean;
  current: {
    conversation: ChatConversation;
    messages: MessageData[];
    /** The conversation reaches back further than these messages do. */
    hasMore: boolean;
  };
}> {
  await projectService.assertAccess(projectId, userId, "editor");
  const userModel = await userRepo.getAgentModel(userId);

  // Two locks, each covering a race the other cannot see, taken in this order
  // everywhere. Nothing else in the codebase takes the advisory lock, so no
  // cycle with the paths that take the project row is possible.
  const conversation = await db.transaction(async (tx) => {
    // 1. Asking "is there one?" and then creating leaves a gap two tabs of the
    //    same user can both walk through, each leaving an empty conversation
    //    behind. This makes the pair one indivisible step per (user, project);
    //    whoever arrives second finds the first one's conversation and uses it.
    //    Scoped to the pair rather than the project so two members opening the
    //    same project never wait on each other.
    await conversationRepo.lockChatCreation(tx, userId, projectId);

    const existing = await conversationRepo.findMostRecentlyUsed(userId, projectId, tx);
    if (existing) return existing;

    // 2. Only the branch that adds a row needs the project, which is why the
    //    lock sits here and not above: an ordinary open reads and returns
    //    without ever touching the project row. Checking the project is alive
    //    without locking it does not work — the insert's own foreign key takes
    //    FOR KEY SHARE, a delete's UPDATE takes FOR NO KEY UPDATE, and those
    //    two do not conflict, so the pair runs past each other and what commits
    //    is a live conversation on a deleted project: unreachable through chat
    //    forever, and left behind by a delete that believed it had swept the
    //    project clean. `projectInvite`, `roleUpgradeRequest` and
    //    `projectTransfer` all take this lock before adding their own rows.
    if (!(await projectRepo.lockLiveProject(projectId, tx))) {
      throw new NotFoundError(t("server.error.not_found"));
    }

    // A new conversation starts on the model the user last picked.
    const created = await conversationRepo.createConversation(userId, resolveAgentModel(null, userModel).id, tx);
    await conversationRepo.setProjectId(created.id, projectId, tx);
    return { ...created, projectId };
  });

  const page = await messageRepo.getMessages(conversation.id);
  // The first page of the list, by the same measure every later page uses.
  // Asking without a window would hand back whatever the repository happened
  // to default to, and the panel would have no way to tell a project with that
  // many conversations from one with more.
  const listed = await conversationRepo.listConversations(userId, {
    projectId,
    limit: getAgentConfig().conversation_page_size,
  });
  return {
    conversations: listed.conversations,
    hasMoreConversations: listed.hasMore,
    current: {
      conversation: { ...conversation, agentModel: resolveAgentModel(conversation.agentModel, userModel) },
      messages: page.messages,
      // Said here rather than left for the client to discover, because the
      // only way to discover it is to ask for a page that may well be empty.
      hasMore: page.hasMore,
    },
  };
}

/**
 * Cut a first message down to something a list row can show.
 *
 * Whitespace is collapsed before measuring: a message typed across several
 * lines would otherwise become a title with a line break in the middle of it,
 * and the row would show only what came before the break.
 * @param said - What the user typed
 * @param limit - How many characters the title may run to, ellipsis included
 * @returns The title, or null when there is nothing in the message to use
 */
function titleFromMessage(said: string, limit: number): string | null {
  const collapsed = said.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) return null;
  // Counted in code points, and cut in code points. Measuring in UTF-16 code
  // units instead would send a line of emoji down the cutting branch without
  // there being anything to cut: the title comes back whole with an ellipsis
  // on the end announcing a remainder that does not exist. Cutting by code
  // unit is the other half of the same mistake -- it lands inside a surrogate
  // pair, and half a pair is stored, and read back, as the replacement
  // character, permanently, in the name of a conversation.
  const characters = [...collapsed];
  if (characters.length <= limit) return collapsed;
  return `${characters.slice(0, limit - 1).join("")}…`;
}

/**
 * What this conversation is called, naming it after `said` if it has no name.
 *
 * Called once per turn, and it answers rather than returning nothing so the
 * turn can tell the client the name in the same breath as it confirms the
 * message landed. Without that the list and the header go on showing the
 * placeholder until the user leaves the project and comes back.
 *
 * Having no name is a column holding null, not a column holding a particular
 * string. Two things follow. A conversation the owner named before saying
 * anything in it keeps that name — which "is this the first message?" would
 * get wrong. And the name they chose can be anything at all, including
 * whatever the placeholder happens to say in their language.
 * @param conversationId - The conversation this turn belongs to
 * @param said - What the user just said in it
 * @returns The name it goes by from now on, or null if it still has none
 */
export async function titleForTurn(
  conversationId: string,
  said: string,
): Promise<string | null> {
  const conversation = await conversationRepo.getConversation(conversationId);
  // The caller has already established this conversation is writable, so a
  // miss here is not a case to handle -- but neither is it worth failing a
  // turn over a title, so nothing is claimed and the turn goes on.
  if (!conversation) return null;
  if (conversation.title !== null) return conversation.title;

  const named = titleFromMessage(said, getAgentConfig().conversation_title_max_chars);
  if (named === null) return null;
  // Which is the name it goes by -- this one, or the one somebody gave it
  // between the read above and this write. The repository decides in one
  // statement and says which; deciding here would leave the same gap again.
  return conversationRepo.nameIfUnnamed(conversationId, named);
}

/**
 * Start a conversation because the user asked for one.
 *
 * The other way a conversation appears is {@link openChat}, which makes one
 * only when the project has none. The difference is not the mechanics but who
 * decided: there, the user asked to see their chat and the server had nothing
 * to show; here, the user pressed a button that says start another one. So
 * this never looks for an existing conversation — being handed the one already
 * on screen is exactly what the press was refusing.
 *
 * That distinction is what keeps "a conversation is only ever created
 * automatically in one place" true. The rule guards against an id that no
 * longer resolves quietly turning into a new conversation while the user
 * believes they are still in the old one; a deliberate press is not that.
 *
 * Access is judged as a WRITE, same as opening: a member who may only read
 * must not leave a conversation behind in someone else's project.
 *
 * Only one lock, where {@link openChat} takes two. The second lock there makes
 * "is there one?" and "then make one" indivisible, so two tabs racing cannot
 * each leave an empty conversation behind. There is no such pair here — this
 * asks nothing before creating, so two presses producing two conversations is
 * the correct answer to two presses, not a race to be closed. One press sent
 * again carries the same `Idempotency-Key` and is answered by the route's
 * `runOnce` with the conversation it already made (inner#1490).
 * @param userId - The signed-in user
 * @param projectId - Project the new conversation belongs to
 * @returns The conversation that was just created
 * @throws {NotFoundError} if the caller is not a member, or the project is gone
 * @throws {ForbiddenError} if they are a member but may only read
 */
export async function createConversation(
  userId: string,
  projectId: string,
): Promise<ChatConversation> {
  await projectService.assertAccess(projectId, userId, "editor");
  // A new conversation starts on the model the user last picked.
  const model = resolveAgentModel(null, await userRepo.getAgentModel(userId));

  return db.transaction(async (tx) => {
    // Same reason as in `openChat`: without holding the project row, this
    // insert's foreign key takes FOR KEY SHARE while a delete takes FOR NO KEY
    // UPDATE, and those two do not conflict — so a live conversation can commit
    // onto a project that has just been deleted, unreachable through chat
    // forever.
    if (!(await projectRepo.lockLiveProject(projectId, tx))) {
      throw new NotFoundError(t("server.error.not_found"));
    }

    const created = await conversationRepo.createConversation(userId, model.id, tx);
    await conversationRepo.setProjectId(created.id, projectId, tx);
    return { ...created, projectId, agentModel: model };
  });
}

/**
 * Give a conversation the name its owner chose.
 *
 * Guarded by {@link assertWritable} rather than by an ownership check, because
 * the id arrives from the client: it has to be this user's, in this project,
 * and still there. All three answer NotFound identically — an answer that
 * distinguished them would tell a caller holding a stranger's id that the
 * conversation exists.
 * @param conversationId - Conversation id as supplied by the client
 * @param userId - The signed-in user
 * @param projectId - Project the request claims to be in
 * @param title - The new name, already trimmed and length-checked at the edge
 * @returns The conversation as it now stands
 * @throws {NotFoundError} if it is missing, deleted, owned by someone else, or
 *   belongs to a different project
 */
export async function rename(
  conversationId: string,
  userId: string,
  projectId: string,
  title: string,
): Promise<ConversationEntity> {
  const conversation = await assertWritable(conversationId, userId, projectId);
  await conversationRepo.updateTitle(conversationId, title);
  return { ...conversation, title };
}

/**
 * Read the page of a conversation that comes before the one in hand.
 * @param conversationId - Conversation UUID
 * @param userId - Requesting user UUID
 * @param beforeTurn - The oldest turn the caller already has
 * @returns That page, oldest first, and whether anything is older still
 * @throws {NotFoundError} if the conversation does not exist
 * @throws {ForbiddenError} if userId does not match the conversation owner
 */
export async function getEarlierMessages(
  conversationId: string,
  userId: string,
  beforeTurn: number,
): Promise<messageRepo.MessagePage> {
  await validateOwnership(conversationId, userId);
  return messageRepo.getMessages(conversationId, { beforeTurn });
}

/**
 * Check that a client-supplied conversation id may be written to here.
 *
 * The id arrives from outside now, so three things have to hold before a
 * message is appended: the conversation belongs to this user, it lives in this
 * project, and it still exists. The third is not an edge case — one tab holds
 * an id while the user deletes that conversation from another, and the first
 * two checks pass for it.
 *
 * All three answer NotFound, and they answer it identically on purpose: three
 * distinguishable answers would make the status code itself report which check
 * failed, so a caller holding a stranger's id could read "this one exists, it
 * is simply not yours" straight off the response.
 * @param conversationId - Conversation id as supplied by the client
 * @param userId - The signed-in user
 * @param projectId - Project the request claims to be in
 * @returns The conversation, once it has passed all three checks
 * @throws {NotFoundError} if it is missing, deleted, owned by someone else, or
 *   belongs to a different project
 * @throws {ConflictError} when the conversation's project is archived
 */
export async function assertWritable(
  conversationId: string,
  userId: string,
  projectId: string,
): Promise<ConversationEntity> {
  const conversation = await conversationRepo.getConversation(conversationId);
  if (
    !conversation ||
    conversation.userId !== userId ||
    conversation.projectId !== projectId
  ) {
    throw new NotFoundError(t("server.error.not_found"));
  }
  await projectService.assertNotArchived(conversation.projectId);
  return conversation;
}

/**
 * List one page of a user's conversations, most recently updated first.
 * @param userId - Owner user UUID
 * @param opts - Project scope and the window to return
 * @param opts.projectId - Optional project scope; when set, returns only
 *   conversations belonging to that project.
 * @param opts.limit - How many conversations this page holds
 * @param opts.after - Where the previous page stopped; omitted for the first
 * @returns The page, and whether the list goes on past it
 */
export async function list(
  userId: string,
  opts: { projectId?: string; limit: number; after?: conversationRepo.ConversationCursor },
): Promise<conversationRepo.ConversationPage> {
  return conversationRepo.listConversations(userId, opts);
}

/**
 * Fetch a conversation with the newest page of its message history.
 *
 * This is how switching conversations loads the one being switched into, so it
 * answers the same three things `/chat/open` does about its current
 * conversation — the page and whether anything comes before it. `hasMore` was
 * being read out of the repository and then dropped here, which left the panel
 * it landed in unable to know whether "load earlier" had anything to load.
 * @param conversationId - Conversation UUID
 * @param userId - Requesting user UUID
 * @returns The conversation, its newest page, and whether it reaches further
 * @throws {NotFoundError} if conversation does not exist
 * @throws {ForbiddenError} if userId does not match the conversation owner
 */
export async function getWithMessages(
  conversationId: string,
  userId: string,
): Promise<{
  conversation: ChatConversation;
  messages: MessageData[];
  hasMore: boolean;
}> {
  const conversation = await validateOwnership(conversationId, userId);
  const [page, userModel] = await Promise.all([messageRepo.getMessages(conversationId), userRepo.getAgentModel(userId)]);
  return {
    conversation: { ...conversation, agentModel: resolveAgentModel(conversation.agentModel, userModel) },
    messages: page.messages,
    hasMore: page.hasMore,
  };
}

/**
 * Fetch a conversation by id without an ownership check.
 *
 * Thin pass-through to the conversation repository so route handlers
 * reach the data layer through the service (prohibition #1). Callers
 * that need a tenancy guard must use {@link assertAccess} /
 * {@link getWithMessages} instead.
 * @param id - Conversation UUID
 * @returns The conversation entity, or null if not found / soft-deleted
 */
export async function getConversation(
  id: string,
): Promise<ConversationEntity | null> {
  return conversationRepo.getConversation(id);
}

/**
 * Get a conversation's messages formatted for LLM context.
 *
 * Thin pass-through to the conversation repository so route handlers
 * reach the data layer through the service (prohibition #1). Skips
 * already-consolidated turns and drops the flat `thinking` field, which is
 * only a view of the reasoning parts and would otherwise be read twice.
 * @param id - Conversation UUID
 * @param lastConsolidatedTurn - Turn index up to which messages are consolidated
 * @param beforeTurn - Stop short of this turn. The turn being run is not its
 *   own history: its message goes in front of the model separately, so a copy
 *   here would ask the same question twice.
 * @returns Messages from turns after the consolidated boundary, each with
 *   what was sent of it
 */
export async function getMessagesForLlm(
  id: string,
  lastConsolidatedTurn = 0,
  beforeTurn?: number,
): Promise<Array<MessageData & { forModel: unknown }>> {
  return messageRepo.getMessagesForLlm(id, lastConsolidatedTurn, beforeTurn);
}

/**
 * Soft-delete a conversation after validating ownership.
 *
 * Stamps `deleted_at` on the conversation and, because the FKs are RESTRICT
 * and Postgres will not cascade, on its messages, attachments and memory
 * rows as well.
 * @param conversationId - Conversation UUID
 * @param userId - Requesting user UUID
 * @throws {NotFoundError} if conversation does not exist
 * @throws {ForbiddenError} if userId does not match the conversation owner
 * @throws {ConflictError} when the conversation's project is archived
 * @throws {Error} When Redis cannot be reached to forget a read it was paused at.
 */
export async function deleteConversation(
  conversationId: string,
  userId: string,
): Promise<void> {
  const conversation = await validateOwnership(conversationId, userId);
  await projectService.assertNotArchived(conversation.projectId);
  await conversationRepo.softDeleteConversation(conversationId);
  // A read it was paused at is no page's to answer any more (inner#2258).
  if (conversation.projectId !== null) {
    await runningTurnsService.markAwaitingRead({ userId, projectId: conversation.projectId, conversationId }, false);
  }
}

/**
 * Take the user's answer to the questionnaire the agent is waiting on
 * (inner#1542), once.
 *
 * The answer is held to the questions as they were asked, and the call is
 * settled only while it is still waiting: of two answers, or an answer and a
 * message written instead, the first one in is the one that counts.
 * @param conversationId - The conversation, already checked writable by the caller.
 * @param answer - What the browser sent.
 * @param actor - Trusted account and Project admitting this answer.
 * @returns How it went: answered (with the turn to resume), already settled,
 *   not fitting the questions, or no such card.
 * @throws {NotFoundError} if the conversation is gone.
 */
export async function answerAsk(
  conversationId: string,
  answer: AskUserAnswer,
  actor?: messageRepo.AnswerActor,
): Promise<messageRepo.AnswerOutcome> {
  return messageRepo.answerWaitingAsk(conversationId, answer.toolCallId, (input) => {
    const asked = readQuestionnaire(input);
    if (asked === null) return { reason: "The call is not a questionnaire." };
    const reason = answersMismatch(asked.questions, answer.answers);
    if (reason !== null) return { reason };
    const result = { answers: answer.answers };
    return { output: result, forModel: askResultForModel(answer.toolCallId, result, ASK_USER) };
  }, actor);
}

/**
 * The documents a read showed, as a document proposal is checked against
 * them: each read document with its blocks, numbered from the range's start,
 * and how many blocks the whole document has when the page said so.
 * @param spaces - The Spaces as the page read them.
 * @param asked - The request they answer.
 * @returns The documents.
 */
function readDocumentsOf(spaces: readonly SharedSpace[], asked: SpaceRequestInput): ReadDocument[] {
  return spaces.flatMap((space): ReadDocument[] => {
    if (space.state !== "read" || space.kind !== "document" || space.blocks === undefined) return [];
    const from = asked.spaces.find((one) => one.id === space.id)?.blocks?.from ?? 1;
    return [{
      spaceId: space.id,
      spaceName: space.name,
      blocks: space.blocks,
      ...(from > 1 ? { first: from } : {}),
      ...(space.blocks_total === undefined ? {} : { blocksTotal: space.blocks_total }),
    }];
  });
}

/**
 * Take the page's answer to the request to read Spaces the agent is waiting
 * on (inner#1552), once.
 *
 * Held to the request as it was made, and settled only while the call still
 * waits, as `answerAsk` is. The stored part keeps a summary per Space; the
 * content goes only to the model's copy, and a read document's blocks are
 * kept beside that copy for a document proposal (inner#2258).
 * @param conversationId - The conversation, already checked writable by the caller.
 * @param answer - What the browser sent.
 * @param actor - Trusted account and Project admitting this answer.
 * @returns How it went: answered (with the turn to resume), already settled,
 *   not fitting the request, or no such card.
 * @throws {NotFoundError} if the conversation is gone.
 */
export async function answerSpaceRequest(
  conversationId: string,
  answer: SpaceRequestAnswer,
  actor?: messageRepo.AnswerActor,
): Promise<messageRepo.AnswerOutcome> {
  return messageRepo.answerWaitingAsk(conversationId, answer.toolCallId, (input) => {
    const asked = spaceRequestInputSchema.safeParse(input);
    if (!asked.success) return { reason: "The call is not a request to read Spaces." };
    const reason = spaceAnswerMismatch(asked.data, answer);
    if (reason !== null) return { reason };
    const result: SpaceRequestResult = { spaces: answer.spaces };
    return {
      output: cardOutputOf(result),
      forModel: askResultForModel(answer.toolCallId, { spaces: spacesForModel(answer.spaces) }, REQUEST_SPACE_CONTENT),
      readDocuments: readDocumentsOf(answer.spaces, asked.data),
    };
  }, actor);
}

// ── The model a conversation is answered by (#1363) ──────────────────

/**
 * The model by this id, when the deployment lists it.
 * @param id - The model id, or null.
 * @returns It, or undefined when it is not listed.
 * @throws {never} Never.
 */
function listedModel(id: string | null): AgentModelChoice | undefined {
  if (id === null) return undefined;
  const found = getAgentConfig().chat_models.find((m) => m.id === id);
  return found === undefined ? undefined : { id: found.id, name: found.name };
}

/**
 * The model a conversation is answered by: its own pick while the deployment
 * lists it, else the user's last pick while listed, else the default.
 * @param conversationModel - The conversation's stored pick.
 * @param userModel - The user's last pick.
 * @returns The model.
 * @throws {never} Never; the config guarantees the default is listed.
 */
export function resolveAgentModel(conversationModel: string | null, userModel: string | null): AgentModelChoice {
  const fallback = listedModel(getAgentConfig().default_model);
  return listedModel(conversationModel) ?? listedModel(userModel) ?? (fallback as AgentModelChoice);
}

/**
 * The models the user can pick, in order, and the one a new conversation
 * of theirs starts on.
 * @param userId - The user.
 * @returns The list and the id of the starting model.
 */
export async function listChatModels(userId: string): Promise<{ models: AgentModelChoice[]; lastUsed: string }> {
  const models = getAgentConfig().chat_models.map(({ id, name }) => ({ id, name }));
  return { models, lastUsed: resolveAgentModel(null, await userRepo.getAgentModel(userId)).id };
}

/**
 * The model the deployment lists by this id, or the refusal the user reads.
 * @param model - The model id the client sent.
 * @returns It.
 * @throws {ValidationError} When the deployment does not list it.
 */
function assertListed(model: string): AgentModelChoice {
  const found = listedModel(model);
  if (found === undefined) throw new ValidationError(t("server.chat.model_unavailable"));
  return found;
}

/**
 * Pick the model a conversation is answered by; it becomes the user's last
 * pick too.
 *
 * Checked like a rename: the conversation id came from the client, so it has
 * to be this user's, in this Project, and live.
 * @param conversationId - The conversation, as the client named it.
 * @param userId - The user.
 * @param projectId - The Project the request claims to be in.
 * @param model - The model id.
 * @returns The conversation as it now stands.
 * @throws {ValidationError} When the deployment does not list the model.
 * @throws {NotFoundError} When the conversation is missing, deleted, someone else's or in another Project.
 * @throws {ForbiddenError} When the user may only read the Project.
 */
export async function setConversationModel(
  conversationId: string,
  userId: string,
  projectId: string,
  model: string,
): Promise<ChatConversation> {
  const picked = assertListed(model);
  await projectService.assertAccess(projectId, userId, "editor");
  const conversation = await assertWritable(conversationId, userId, projectId);
  await db.transaction(async (tx) => {
    await conversationRepo.setAgentModel(conversationId, picked.id, { tx });
    await userRepo.setAgentModel(userId, picked.id, tx);
  });
  return { ...conversation, agentModel: picked };
}

/**
 * The model a new message is answered by. The conversation's model is the
 * user's pick, written by the pick alone; a message writes it only where
 * the conversation has none the deployment lists, and only while it still holds
 * what was read. A message from a page whose pick is still being saved carries
 * the model it showed, and must not undo that pick.
 * @param conversation - The conversation, already checked writable.
 * @param userId - The user.
 * @param requested - The model the page sent; absent from a page that predates the picker.
 * @returns The model id.
 * @throws {ValidationError} When the page sent a model the deployment no longer lists.
 */
export async function modelForMessage(
  conversation: ConversationEntity,
  userId: string,
  requested: string | undefined,
): Promise<string> {
  const model =
    requested === undefined
      ? resolveAgentModel(conversation.agentModel, await userRepo.getAgentModel(userId))
      : assertListed(requested);
  if (listedModel(conversation.agentModel) === undefined) {
    await conversationRepo.setAgentModel(conversation.id, model.id, { ifStill: { agentModel: conversation.agentModel } });
  }
  return model.id;
}

/**
 * Whether a new message's id names a row it cannot be written under. The
 * page makes a fresh id at each press, so only a request built by hand can
 * carry one; its run could never write its opening row.
 * @param conversationId - The conversation it is sent to.
 * @param messageId - The id it carries.
 * @returns True when the id is not the new message's to take.
 */
export async function messageIdRefused(conversationId: string, messageId: string): Promise<boolean> {
  return messageRepo.messageIdRefused(conversationId, messageId);
}

/**
 * The model a message that waited in the queue runs on: the one it was sent
 * with, while the deployment still lists it, else the conversation's own.
 * Never a refusal: the send was checked when it was accepted, and a release
 * since may have stopped listing the model.
 * @param conversation - The conversation, already checked writable.
 * @param userId - The user.
 * @param sentWith - The model the message was sent with, if any.
 * @returns The model id.
 */
export async function modelForQueued(conversation: ConversationEntity, userId: string, sentWith: string | undefined): Promise<string> {
  return modelForMessage(conversation, userId, sentWith !== undefined && listedModel(sentWith) !== undefined ? sentWith : undefined);
}

/**
 * The model a turn resumed by an answer to its card runs on: the one the turn
 * started on, while the deployment still lists it, else the conversation's
 * own by the usual order, written into the conversation. Never a refusal: the
 * answer must be able to resume the turn. On the model it started on, the
 * resumed segment also stays on the upstream that served the paused one.
 * @param conversation - The conversation, already checked writable.
 * @param userId - The user.
 * @param toolCallId - The call being answered.
 * @returns The model id, the upstream to stay on when there is one, and the account key row the paused segment ran on.
 */
export async function modelForResume(
  conversation: ConversationEntity,
  userId: string,
  toolCallId: string,
): Promise<{ modelId: string; upstream?: string; keyId?: string }> {
  const run = await messageRepo.getReplyRun(conversation.id, toolCallId);
  const started = listedModel(run.modelId ?? null);
  // The account key row the paused segment ran on stays the resumed one's, whatever model it resumes on (inner#1953).
  const keyId = run.keyId === undefined ? {} : { keyId: run.keyId };
  if (started === undefined) return { modelId: await modelForMessage(conversation, userId, undefined), ...keyId };
  return { modelId: started.id, ...(run.servedUpstream === undefined ? {} : { upstream: run.servedUpstream }), ...keyId };
}
