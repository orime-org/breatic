// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one place a Durable Object stub is built.
 *
 * The runtime resends a failed Durable Object call on its own, up to five
 * attempts by default, and every call keeps exactly one retry layer of at
 * most three sends (root AGENTS.md#graceful-shutdown). A caller that already
 * sits under one (a Workflow step's `STEP_RETRIES`, a source's announcement
 * retries, or the worker service that called the route) builds its stub with
 * the platform's resends off. A container's outbound handler answers the
 * container process, which sends each request once, so its stub keeps two
 * platform resends, three sends in all, as that call's one layer.
 */

/** Stub options with the platform's retries off. */
const NO_PLATFORM_RETRY = { retry: { maxRetries: 0 } } as const;

/** Stub options with two platform resends: the one retry layer of a container's callback. */
const CALLBACK_RETRY = { retry: { maxRetries: 2 } } as const;

/**
 * The stub of the object a name addresses.
 * @param namespace - The binding.
 * @param name - The object's name.
 * @returns Its stub.
 */
export function stubNamed<T extends Rpc.DurableObjectBranded | undefined>(
  namespace: DurableObjectNamespace<T>,
  name: string,
): DurableObjectStub<T> {
  return namespace.get(namespace.idFromName(name), NO_PLATFORM_RETRY);
}

/**
 * The stub of the object an id string (from `DurableObjectId.toString()`) addresses.
 * @param namespace - The binding.
 * @param id - The id string.
 * @returns Its stub.
 * @throws {TypeError} When the string is not an id of this namespace.
 */
export function stubWithId<T extends Rpc.DurableObjectBranded | undefined>(
  namespace: DurableObjectNamespace<T>,
  id: string,
): DurableObjectStub<T> {
  return namespace.get(namespace.idFromString(id), NO_PLATFORM_RETRY);
}

/**
 * The stub a container's outbound handler reaches the object a name addresses with.
 * @param namespace - The binding.
 * @param name - The object's name.
 * @returns Its stub.
 */
export function callbackStubNamed<T extends Rpc.DurableObjectBranded | undefined>(
  namespace: DurableObjectNamespace<T>,
  name: string,
): DurableObjectStub<T> {
  return namespace.get(namespace.idFromName(name), CALLBACK_RETRY);
}

/**
 * The stub a container's outbound handler reaches the object an id string addresses with.
 * @param namespace - The binding.
 * @param id - The id string.
 * @returns Its stub.
 * @throws {TypeError} When the string is not an id of this namespace.
 */
export function callbackStubWithId<T extends Rpc.DurableObjectBranded | undefined>(
  namespace: DurableObjectNamespace<T>,
  id: string,
): DurableObjectStub<T> {
  return namespace.get(namespace.idFromString(id), CALLBACK_RETRY);
}
