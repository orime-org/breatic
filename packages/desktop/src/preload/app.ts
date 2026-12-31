// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The app window's preload: the few calls the web app may make into the
 * client (inner#2041: sign-in and the download list; inner#2487: local
 * Agents), and `retry` for the "can't reach" page the client writes into
 * Chromium's error entry (design 5.3). The main process checks that every call
 * comes from the server's origin and every retry from that window's error entry.
 */

import { contextBridge, ipcRenderer, webUtils } from "electron";
import { BRAND } from "@desktop/main/brand";
import type { BrowserSignInResult, DesktopAgentHost, DesktopBridge, DesktopDownloadList, DesktopLocalAgents, LocalRunEvent } from "@breatic/shared";

/**
 * Hear a notice of the client's.
 * @param channel - Its channel.
 * @param listener - Hears what it carries.
 * @returns Stops hearing it.
 */
function on(channel: string, listener: (...args: unknown[]) => void): () => void {
  /**
   * Forward the notice without Electron's event.
   * @param _event - The event.
   * @param args - What it carries.
   * @returns Nothing.
   */
  const handler = (_event: unknown, ...args: unknown[]): void => listener(...args);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const localAgents: DesktopLocalAgents = {
  computer: () => ipcRenderer.invoke("local-agents:computer"),
  programs: () => ipcRenderer.invoke("local-agents:programs"),
  programState: (id) => ipcRenderer.invoke("local-agents:program-state", id),
  prepare: (id, step, method) => ipcRenderer.invoke("local-agents:prepare", id, step, method),
  cancelPreparing: (id) => ipcRenderer.invoke("local-agents:cancel-preparing", id),
  chosen: () => ipcRenderer.invoke("local-agents:chosen"),
  choose: (id) => ipcRenderer.invoke("local-agents:choose", id),
  onChanged: (listener) => on("local-agents:changed", (program) => listener(program as string | undefined)),
  folder: (project) => ipcRenderer.invoke("local-agents:folder", project),
  makeFolder: (project) => ipcRenderer.invoke("local-agents:make-folder", project),
  openFolder: (project) => ipcRenderer.invoke("local-agents:open-folder", project),
  chooseFolder: (project) => ipcRenderer.invoke("local-agents:choose-folder", project),
  giveFiles: async (project, files) => {
    // A pasted picture lies nowhere on the disk, so what is in it goes instead.
    const given = await Promise.all(
      files.map(async (file) => {
        const path = webUtils.getPathForFile(file);
        return path ? { name: file.name, path } : { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
      }),
    );
    return (await ipcRenderer.invoke("local-agents:give-files", project, given)) as string[];
  },
  signedIn: (userId) => ipcRenderer.invoke("local-agents:signed-in", userId),
};

const agentHost: DesktopAgentHost = {
  ready: () => ipcRenderer.invoke("agent-host:ready"),
  start: (run) => ipcRenderer.invoke("agent-host:start", run),
  say: (runId, words) => ipcRenderer.invoke("agent-host:say", runId, words),
  stop: (runId) => ipcRenderer.invoke("agent-host:stop", runId),
  answer: (runId, askId, option) => ipcRenderer.invoke("agent-host:answer", runId, askId, option),
  toolResult: (runId, callId, result) => ipcRenderer.invoke("agent-host:tool-result", runId, callId, result),
  giveBytes: (project, file, bytes) => ipcRenderer.invoke("agent-host:give-bytes", project, file, bytes),
  fillFileInput: (runId, path, inputId) => ipcRenderer.invoke("agent-host:fill-file-input", runId, path, inputId),
  onEvent: (listener) => on("agent-host:event", (runId, event) => listener(runId as string, event as LocalRunEvent)),
};

const bridge: DesktopBridge & { retry(automatic?: boolean): Promise<void> } = {
  platform: process.platform,
  productName: BRAND.productName,
  retry: (automatic) => ipcRenderer.invoke("unreachable:retry", automatic) as Promise<void>,
  signInWithBrowser: (referralCode) => ipcRenderer.invoke("sign-in:start", referralCode) as Promise<void>,
  cancelBrowserSignIn: () => ipcRenderer.invoke("sign-in:cancel") as Promise<void>,
  isBrowserSignInPending: () => ipcRenderer.invoke("sign-in:pending") as Promise<boolean>,
  takeBrowserSignInResult: () => ipcRenderer.invoke("sign-in:take") as Promise<BrowserSignInResult | null>,
  onBrowserSignInResult: (listener) => on("sign-in:arrived", () => listener()),
  listDownloads: () => ipcRenderer.invoke("download:list") as Promise<DesktopDownloadList>,
  onDownloadsChanged: (listener) => on("download:changed", () => listener()),
  dismissDownloads: () => ipcRenderer.invoke("download:dismiss") as Promise<void>,
  revealDownload: (id) => ipcRenderer.invoke("download:reveal", id) as Promise<void>,
  localAgents,
  agentHost,
};

contextBridge.exposeInMainWorld("breaticDesktop", bridge);
