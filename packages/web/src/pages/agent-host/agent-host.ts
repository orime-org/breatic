// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The hidden page's round (inner#2487, design 3): it tells the server this
 * computer is there, takes the work of the local Agents that run on it and
 * starts a run for each, several Agents at once and one Agent once.
 *
 * An event is only a reminder: on every new connection the server says again
 * what waits, and ends the runs of this computer the page does not name.
 */

import { newId, type DesktopAgentHost, type DesktopLocalAgents } from '@breatic/shared';

import type { localAgentApi } from '@web/data/api/local-agent';
import { ApiException } from '@web/data/api/types';
import type { LocalRunGoing, TakenRun } from '@web/pages/agent-host/local-run';

/** How long to wait before connecting again. */
const AGAIN_MS = 3_000;
/** How often to look for a new version of the web app, as the Project page does. */
const VERSION_MS = 180_000;

/** What the round needs of the page. */
export interface AgentHostDeps {
  api: Pick<typeof localAgentApi, 'listen' | 'present' | 'take'>;
  localAgents: Pick<DesktopLocalAgents, 'computer' | 'chosen' | 'programState' | 'onChanged'>;
  agentHost: Pick<DesktopAgentHost, 'ready' | 'onEvent'>;
  /** How long the server may say nothing before it counts as gone. */
  silentMs: number;
  /** How often to say this computer is there. */
  beatMs: number;
  /** Carry a run. */
  startRun(run: Omit<TakenRun, 'project'> & { projectId: string }): LocalRunGoing;
  /** Whether a new version of the web app is out. */
  outdated(): Promise<boolean>;
  /** Load the page again. */
  renew(): void;
}

/**
 * Start the round.
 * @param deps - What it needs of the page.
 * @returns Ends it; the runs going on are left to the client, which ends them with the page.
 */
export function openAgentHost(deps: AgentHostDeps): () => void {
  /** The runs going on, by Agent. */
  const goings = new Map<string, LocalRunGoing>();
  const taking = new Map<string, Promise<void>>();
  /** Agents whose work was heard of while they were busy, with their Projects. */
  const waiting = new Map<string, string>();
  let line = new AbortController();
  let closed = false;
  let renewing = false;
  /** A new connection is wanted now. */
  let asked = false;
  /** The user mended something the server has not been told of. */
  let untold = false;
  /**
   * Wakes what waits for a program to be chosen.
   * @returns Nothing.
   */
  let programChosen = (): void => undefined;

  /** Load the page again once a new version is out and nothing runs. */
  const renewWhenIdle = (): void => {
    if (!renewing || closed || goings.size > 0 || taking.size > 0) return;
    closed = true;
    deps.renew();
  };
  /**
   * An Agent is free again: take what was heard of meanwhile.
   * @param conversationId - The Agent.
   */
  const next = (conversationId: string): void => {
    const projectId = waiting.get(conversationId);
    waiting.delete(conversationId);
    if (projectId !== undefined) take(conversationId, projectId);
    renewWhenIdle();
  };
  /**
   * Take an Agent's waiting work and start on it.
   * @param conversationId - The Agent.
   * @param projectId - Its Project.
   */
  const take = (conversationId: string, projectId: string): void => {
    // Told again once the page is loaded anew.
    if (closed || renewing) return;
    if (goings.has(conversationId) || taking.has(conversationId)) {
      waiting.set(conversationId, projectId);
      return;
    }
    /** Ask the server for the work and carry it. */
    const work = async (): Promise<void> => {
      try {
        const taken = await deps.api.take(conversationId, (await deps.localAgents.computer()).id);
        if (taken.status !== 'start' || closed) return;
        const going = deps.startRun({ conversationId, projectId, taken });
        goings.set(conversationId, going);
        void going.over.then(() => {
          goings.delete(conversationId);
          next(conversationId);
        });
      } catch (err) {
        console.warn('[agent-host] work could not be taken', { conversationId, err });
        // Refused, it would be refused again; otherwise a new connection is told of it once more.
        if (!(err instanceof ApiException) || err.status === 0 || err.status >= 500) line.abort();
      }
    };
    taking.set(conversationId, work().finally(() => {
      taking.delete(conversationId);
      if (!goings.has(conversationId)) next(conversationId);
    }));
  };
  /** Wait until a program is chosen: without one no work can be done here, so the computer is not there to take any. */
  const untilChosen = async (): Promise<void> => {
    while (!closed && (await deps.localAgents.chosen()) === null) {
      await new Promise<void>((resolve) => {
        programChosen = resolve;
      });
    }
  };
  /**
   * Listen on a connection until it ends, saying meanwhile that this computer
   * is there: while it sleeps, its connection may go on looking open.
   */
  const listenOnce = async (): Promise<void> => {
    const { signal } = (line = new AbortController());
    const computer = await deps.localAgents.computer();
    const connection = newId();
    // One that does not get through is made up for by the next; the connection's own end is what brings a new one.
    const beat = setInterval(() => void deps.api.present(computer.id, connection).catch(() => undefined), deps.beatMs);
    try {
      await deps.api.listen(
        { computer, connection, runs: [...goings.values()].map(({ runId }) => runId), mended: untold, silentMs: deps.silentMs, signal },
        (event) => {
          if (event.type === 'ready') untold = false;
          if (event.type === 'work') take(event.conversationId, event.projectId);
          if (event.type === 'signal') [...goings.values()].find(({ runId }) => runId === event.runId)?.nudge();
        },
      );
    } finally {
      clearInterval(beat);
    }
  };
  /**
   * The user changed something of this computer's local Agents: what waits
   * because an Agent could not go on is asked for again, on a new connection.
   * @param program - The program whose state it is; it counts once the chosen one is ready.
   */
  const mended = async (program?: string): Promise<void> => {
    if (program !== undefined) {
      if ((await deps.localAgents.chosen())?.id !== program || (await deps.localAgents.programState(program)).state !== 'ready') return;
    }
    asked = true;
    untold = true;
    programChosen();
    line.abort();
  };
  /** Stay connected. */
  const listen = async (): Promise<void> => {
    await deps.agentHost.ready();
    while (!closed) {
      await untilChosen();
      // A run being taken has no id to name yet, and the server would end it as one nobody works on.
      await Promise.all(taking.values());
      if (closed) return;
      asked = false;
      await listenOnce();
      if (!asked) await new Promise((resolve) => setTimeout(resolve, AGAIN_MS));
    }
  };

  const unheard = deps.agentHost.onEvent((runId, event) => [...goings.values()].find((one) => one.runId === runId)?.heard(event));
  const unwatched = deps.localAgents.onChanged((program) => {
    void mended(program).catch((err: unknown) => console.warn('[agent-host] how a program stands could not be read', err));
  });
  const versions = setInterval(() => {
    void deps.outdated().then((outdated) => {
      renewing ||= outdated;
      renewWhenIdle();
    });
  }, VERSION_MS);
  void listen().catch((err: unknown) => {
    console.error('[agent-host] the round broke, the page is loaded again', err);
    if (!closed) setTimeout(deps.renew, AGAIN_MS);
  });

  return () => {
    closed = true;
    clearInterval(versions);
    unheard();
    unwatched();
    programChosen();
    line.abort();
  };
}
