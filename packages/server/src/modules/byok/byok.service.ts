// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An account's own upstream keys (inner#1953): the settings the BYOK dialog reads and writes, and the key plan a
 * Project's panels read about whoever pays for its Studio.
 *
 * A key is checked with its upstream before it is saved, sealed with this deployment's master keys and kept only in
 * `account_provider_keys`; nothing answered here carries a key or its sealed text, only the hint the user is shown.
 * One key per upstream: OpenRouter's also runs every language-model call (`ACCOUNT_LLM_UPSTREAM`), and a media model
 * may be pointed at any upstream it is bound on that holds a live key of the account, OpenRouter included.
 */

import {
  AppError,
  InvalidProviderKey,
  NotFoundError,
  accountModelUpstreamsRepo,
  accountProviderKeysRepo,
  displayHintOf,
  getConfig,
  hasActiveAgreement,
  normalizeProviderKey,
  openProviderKey,
  projectsRepo,
  providerKeyRingOf,
  requestInMainlandChina,
  sealProviderKey,
  type ProviderKeyCheckRecord,
  type ProviderKeyRing,
} from "@breatic/core";
import { choiceHolds, provider, studioKeyPlan } from "@breatic/domain";
import { ACCOUNT_LLM_UPSTREAM, type KeyCheck, type KeySet } from "@breatic/provider";
import { t, type AccountProviderKey, type ModelAvailability, type ProviderKeyBalanceState } from "@breatic/shared";
import { assertAccess } from "@server/modules/project/project.service.js";

/** An upstream a key can be added for: the media models it runs are the catalog's bindings on it. */
export interface ByokUpstream {
  upstream: string;
  name: string;
  /** Whether its key also runs every language-model call (OpenRouter's, `ACCOUNT_LLM_UPSTREAM`). */
  languageModels: boolean;
  /** Where the upstream hands out keys; null when it publishes no such page. */
  keyUrl: string | null;
}

/** A saved key as the account sees it: never the key itself. */
export interface ByokSavedKey {
  upstream: string;
  displayHint: string;
  lastConnected: boolean;
  lastCheckedAt: string | null;
  lastBalanceState: ProviderKeyBalanceState | null;
  /** The balance as decimal text, when the last check read one. */
  lastBalanceAmount: string | null;
  lastBalanceCurrency: string | null;
  /** Why the last check did not connect, as a reason code the web translates. */
  lastFailure: string | null;
  /** What the key has spent in USD, as decimal text, in all and this month; null where its upstream states none. */
  lastUsageTotal: string | null;
  lastUsageMonth: string | null;
}

/** The account's BYOK settings. */
export interface ByokSettings {
  /** False where the deployment has BYOK off: `BYOK_ENABLED` is not true. */
  enabled: boolean;
  upstreams: ByokUpstream[];
  keys: ByokSavedKey[];
  /** The upstream each media model is pointed at; a model left out runs on the deployment's keys. */
  models: { model: string; upstream: string }[];
  /** For each media model some saved key can run, the upstreams holding such a key. */
  choices: Record<string, string[]>;
}

/** Whose keys a Project's runs use and, per media model on those keys, where it runs. */
export interface KeyPlan {
  /** The caller's own keys, or the Studio admin's. */
  payer: "self" | "admin";
  /** The account that pays for the Studio, so a key failure can say whether its key was the payer's; null with none. */
  payerUserId: string | null;
  llm: { usesAccountKey: boolean };
  /** Whether the account that pays for the Studio has the enterprise agreement relaxed moderation needs (inner#2376). */
  relaxedModeration: boolean;
  /** Whether the caller's request comes from mainland China, where relaxed moderation does not run (inner#2429). */
  inMainlandChina: boolean;
  models: Record<string, { upstream: string; availability: ModelAvailability }>;
  /** Each upstream's name on screen, for a failure sentence that names the upstream a key failed on. */
  upstreamNames: Record<string, string>;
}

/**
 * How the dialog lists an upstream, one key each, side by side (inner#2160): as the provider configuration names it,
 * and whether its key runs the language models besides the media models bound on it.
 * @param upstream - The upstream.
 * @returns Its listing.
 */
function listingOf(upstream: string): ByokUpstream {
  const decl = provider().config.upstreams[upstream];
  return {
    upstream,
    name: decl?.display_name ?? upstream,
    languageModels: upstream === ACCOUNT_LLM_UPSTREAM,
    keyUrl: decl?.key_url ?? null,
  };
}

/**
 * This deployment's master keys.
 * @returns The ring, or null when bring-your-own-key is off.
 */
function ring(): ProviderKeyRing | null {
  return providerKeyRingOf(getConfig());
}

/**
 * The ring, or the refusal a deployment without one answers.
 * @returns The ring.
 * @throws {AppError} 503 when bring-your-own-key is off here.
 */
function ringOrRefuse(): ProviderKeyRing {
  const found = ring();
  if (found === null) throw new AppError(503, t("server.byok.disabled"), "byok_disabled");
  return found;
}

/**
 * Every media model's bound upstreams, from the provider configuration. A model that only follows another's call is left
 * out: it goes out on the key and route of the model picked, so a choice of its own would change nothing.
 * @returns The upstreams, by model.
 */
function mediaBindings(): Map<string, string[]> {
  const { models, followedBy } = provider().config;
  const followers = new Set(Object.values(followedBy).map((followed) => followed.model));
  return new Map(Object.entries(models).filter(([model]) => !followers.has(model)).map(([model, bindings]) => [model, bindings.map((b) => b.upstream)]));
}

/**
 * The upstreams a key can be added for: OpenRouter, then every upstream a media model is bound on.
 * @returns The upstream names, in that order.
 */
function offeredUpstreams(): string[] {
  return [...new Set([ACCOUNT_LLM_UPSTREAM, ...[...mediaBindings().values()].flat()])];
}

/**
 * Refuse an upstream no key is taken for here.
 * @param upstream - The upstream the request names.
 * @throws {AppError} 422 when it is not one {@link offeredUpstreams} lists.
 */
function assertOffered(upstream: string): void {
  if (!offeredUpstreams().includes(upstream)) throw new AppError(422, t("server.byok.upstream_not_offered"), "upstream_not_offered");
}

/**
 * A saved key as the account sees it.
 * @param key - The stored key, without its sealed text.
 * @returns The view.
 */
function savedKeyView(key: AccountProviderKey): ByokSavedKey {
  return {
    upstream: key.upstream,
    displayHint: key.displayHint,
    lastConnected: key.lastConnected === true,
    lastCheckedAt: key.lastCheckedAt?.toISOString() ?? null,
    lastBalanceState: key.lastBalanceState,
    lastBalanceAmount: key.lastBalanceAmount === null ? null : String(key.lastBalanceAmount),
    lastBalanceCurrency: key.lastBalanceCurrency,
    lastFailure: key.lastFailure,
    lastUsageTotal: key.lastUsageTotal === null ? null : String(key.lastUsageTotal),
    lastUsageMonth: key.lastUsageMonth === null ? null : String(key.lastUsageMonth),
  };
}

/**
 * What a check found, as stored beside the key.
 * @param check - provider's answer.
 * @returns The record.
 */
function checkRecord(check: KeyCheck): ProviderKeyCheckRecord {
  const { balance } = check;
  const known = typeof balance === "object";
  return {
    connected: check.connected,
    balanceState: balance === undefined ? null : known ? "known" : balance,
    balanceAmount: known ? balance.amount : null,
    balanceCurrency: known ? balance.currency : null,
    failure: check.connected ? null : (check.reason ?? "invalid"),
    usage: check.usage ?? null,
  };
}

/**
 * Read the account's settings.
 * @param userId - The account.
 * @returns The settings, with no key or sealed text.
 */
export async function readSettings(userId: string): Promise<ByokSettings> {
  const [saved, chosen] = await Promise.all([accountProviderKeysRepo.liveKeysFor(userId), accountModelUpstreamsRepo.liveModelUpstreamsFor(userId)]);
  // A key saved for an upstream this deployment no longer offers stays on its row, unused and unlisted (inner#2312).
  const offered = offeredUpstreams();
  const keys = saved.filter((k) => offered.includes(k.upstream));
  const held = new Set(keys.map((k) => k.upstream));
  const choices: Record<string, string[]> = {};
  for (const [model, upstreams] of mediaBindings()) {
    const usable = upstreams.filter((u) => held.has(u));
    if (usable.length > 0) choices[model] = usable;
  }
  return {
    enabled: ring() !== null,
    upstreams: offered.map(listingOf),
    keys: keys.map(savedKeyView),
    models: chosen.filter((c) => held.has(c.upstream) && choiceHolds(c.model, c.upstream)).map((c) => ({ model: c.model, upstream: c.upstream })),
    choices,
  };
}

/**
 * Save or replace the account's key for an upstream: the key is checked first and saved, sealed, only once it
 * connects; a replaced key's sealed text is cleared in the same write.
 * @param userId - The account.
 * @param upstream - The upstream.
 * @param raw - The key as pasted.
 * @returns The saved key.
 * @throws {AppError} 503 when bring-your-own-key is off here; 422 for an upstream no key is taken for, a malformed key
 *   or one that does not connect, with the check's reason.
 */
export async function saveKey(userId: string, upstream: string, raw: string): Promise<ByokSavedKey> {
  const masterKeys = ringOrRefuse();
  assertOffered(upstream);
  let key: string;
  try {
    key = normalizeProviderKey(raw);
  } catch (err) {
    if (err instanceof InvalidProviderKey) throw new AppError(422, t("server.byok.key_malformed"), "key_malformed");
    throw err;
  }
  const check = await provider().checkKey(upstream, key);
  if (!check.connected) throw new AppError(422, t("server.byok.key_not_connected"), check.reason ?? "invalid");
  const saved = await accountProviderKeysRepo.saveKey({
    userId,
    upstream,
    ciphertext: sealProviderKey(key, masterKeys),
    displayHint: displayHintOf(key),
    check: checkRecord(check),
  });
  return savedKeyView(saved);
}

/**
 * Check the account's saved key for an upstream again and record what was found; a key that no longer connects is
 * kept, marked so.
 * @param userId - The account.
 * @param upstream - The upstream.
 * @returns The key as now recorded.
 * @throws {AppError} 503 when bring-your-own-key is off here; 422 for an upstream no key is taken for.
 * @throws {NotFoundError} When the account holds no live key for the upstream.
 * @throws {ProviderKeySealBroken} When the sealed key cannot be opened with this deployment's ring.
 */
export async function recheckKey(userId: string, upstream: string): Promise<ByokSavedKey> {
  const masterKeys = ringOrRefuse();
  assertOffered(upstream);
  const sealed = await accountProviderKeysRepo.sealedLiveKeyFor(userId, upstream);
  if (sealed === null) throw new NotFoundError(t("server.error.not_found"));
  const check = await provider().checkKey(upstream, openProviderKey(sealed.ciphertext, masterKeys));
  // Recorded on the row that was checked: a key replaced meanwhile keeps its own check.
  const recorded = await accountProviderKeysRepo.recordCheck(sealed.id, checkRecord(check));
  if (recorded === null) throw new NotFoundError(t("server.error.not_found"));
  return savedKeyView(recorded);
}

/**
 * Delete the account's key for an upstream, and every model choice naming it.
 * @param userId - The account.
 * @param upstream - The upstream.
 * @returns Nothing.
 * @throws {NotFoundError} When the account holds no live key for the upstream.
 */
export async function deleteKey(userId: string, upstream: string): Promise<void> {
  if (!(await accountProviderKeysRepo.deleteKey(userId, upstream))) throw new NotFoundError(t("server.error.not_found"));
}

/**
 * Point a media model at an upstream, or back at the deployment's keys with null.
 * @param userId - The account.
 * @param model - The catalog model.
 * @param upstream - An upstream the model is bound on that holds a live key of the account, or null.
 * @returns Nothing.
 * @throws {AppError} 422 for a model that is not a media model of the catalog, or an upstream that cannot run it or
 *   holds no live key of the account.
 */
export async function setModelUpstream(userId: string, model: string, upstream: string | null): Promise<void> {
  const bound = mediaBindings().get(model);
  const refused = new AppError(422, t("server.byok.model_choice_refused"), "model_choice_refused");
  if (bound === undefined) throw refused;
  if (upstream !== null && !bound.includes(upstream)) throw refused;
  // The repository checks the account still holds a live key for the upstream, under the lock a delete takes.
  if (!(await accountModelUpstreamsRepo.setModelUpstream(userId, model, upstream))) throw refused;
}

/**
 * A key set standing for keys the payer holds, for counting availability without opening any key.
 * @param upstream - The one upstream it holds.
 * @returns The set; its value is a placeholder no call is ever sent with.
 */
function heldOnly(upstream: string): KeySet {
  return { owner: "account", keyOf: (asked) => (asked === upstream ? "held" : undefined) };
}

/**
 * The key plan of a Project: whose keys its runs use, whether language-model calls run on the payer's OpenRouter key,
 * and each media model the payer pointed at an upstream, with the availability the payer's keys give it, beside every
 * upstream's name on screen and whether relaxed moderation may be turned on.
 * @param projectId - The Project.
 * @param userId - The caller, a member of it.
 * @returns The plan, with no key, sealed text or hint.
 * @throws {NotFoundError} When the caller is not on the Project.
 */
export async function readKeyPlan(projectId: string, userId: string): Promise<KeyPlan> {
  await assertAccess(projectId, userId, "viewer");
  const studioId = await projectsRepo.findOwnerStudioId(projectId);
  const plan = studioId === undefined ? null : await studioKeyPlan(studioId);
  const payer = plan === null || plan.payerUserId === userId ? "self" : "admin";
  const payerUserId = plan?.payerUserId ?? null;
  const upstreamNames = Object.fromEntries(Object.keys(provider().config.upstreams).map((u) => [u, listingOf(u).name]));
  const relaxedModeration = studioId !== undefined && plan !== null && await hasActiveAgreement(studioId);
  const inMainlandChina = requestInMainlandChina();
  if (plan === null || ring() === null) return { payer, payerUserId, llm: { usesAccountKey: false }, relaxedModeration, inMainlandChina, models: {}, upstreamNames };
  const models: KeyPlan["models"] = {};
  for (const [model, upstream] of Object.entries(plan.models)) {
    models[model] = { upstream, availability: provider().availability(model, heldOnly(upstream)) };
  }
  return { payer, payerUserId, llm: { usesAccountKey: plan.upstreams.includes(ACCOUNT_LLM_UPSTREAM) }, relaxedModeration, inMainlandChina, models, upstreamNames };
}
