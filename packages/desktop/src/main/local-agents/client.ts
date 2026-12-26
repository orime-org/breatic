// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Local Agents in this client (inner#2487): puts the programs, the runs, the
 * tool server, the hidden page and the IPC channels together on Electron.
 */

import { app, BrowserWindow, dialog, ipcMain, powerSaveBlocker, session, shell, type IpcMainInvokeEvent, type WebPreferences } from "electron";
import { hostname } from "node:os";
import { join } from "node:path";
import { httpRequest } from "@breatic/shared";
import type { BuildBrand } from "@desktop/main/brand.js";
import { folderOf, localAgentHandlers } from "@desktop/main/local-agents/bridge.js";
import { emptyFolder } from "@desktop/main/local-agents/folders.js";
import { createHost, type HostWindow } from "@desktop/main/local-agents/host.js";
import { createToolServer } from "@desktop/main/local-agents/mcp.js";
import { readShellEnv } from "@desktop/main/local-agents/process.js";
import { createPrograms } from "@desktop/main/local-agents/programs.js";
import { createRuns } from "@desktop/main/local-agents/runs.js";
import { openStore } from "@desktop/main/local-agents/store.js";

/** The longest a program's download may take. */
const DOWNLOAD_MS = 3 * 3600 * 1000;

/** What local Agents need of the client. */
export interface LocalAgentsOptions {
  brand: BuildBrand;
  serverOrigin: string;
  /** What every page of the server runs with. */
  webPreferences: WebPreferences;
  fromServer(event: IpcMainInvokeEvent): boolean;
  appWindows(): readonly BrowserWindow[];
  log(err: unknown, what: string): void;
}

/** Local Agents, as the client's own life moves them. */
export interface LocalAgents {
  /** The app began to quit, or the user kept it running after all. */
  quitting(on: boolean): void;
  /** Ends every program and closes the hidden page. */
  end(): void;
}

/** The hidden page's window. */
interface PageWindow extends HostWindow {
  browser: BrowserWindow;
}

/**
 * Open a window for the hidden page.
 * @param options - What local Agents need of the client.
 * @returns The window, never shown.
 */
function openPage(options: LocalAgentsOptions): PageWindow {
  const browser = new BrowserWindow({ show: false, webPreferences: { ...options.webPreferences, backgroundThrottling: false } });
  return {
    browser,
    load: () => browser.loadURL(`${options.serverOrigin}/desktop/agent-host`),
    isDestroyed: () => browser.isDestroyed(),
    destroy: () => browser.destroy(),
    onLost: (listener) => {
      browser.webContents.on("render-process-gone", listener);
      browser.webContents.on("did-fail-load", (_event, _code, _description, _url, isMainFrame) => {
        if (isMainFrame) listener();
      });
    },
    onLoading: (listener) => {
      browser.webContents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
        if (isMainFrame && !isSameDocument) listener();
      });
    },
  };
}

/**
 * Put files into a file input of a page, as the user picking them would.
 * @param browser - The page's window.
 * @param inputId - The input's id.
 * @param path - The file.
 * @throws {Error} when the page has no such input.
 */
export async function fillFileInput(browser: BrowserWindow, inputId: string, path: string): Promise<void> {
  const { debugger: tools } = browser.webContents;
  if (!tools.isAttached()) tools.attach();
  // By the object: a node's id is worthless once another upload has read the document.
  const { result } = (await tools.sendCommand("Runtime.evaluate", { expression: `document.getElementById(${JSON.stringify(inputId)})` })) as { result: { objectId?: string } };
  if (!result.objectId) throw new Error(`the page has no input ${inputId}`);
  await tools.sendCommand("DOM.setFileInputFiles", { objectId: result.objectId, files: [path] });
}

/**
 * Start local Agents: their channels answer from here on.
 * @param options - What they need of the client.
 * @returns What the client tells them.
 */
export function startLocalAgents(options: LocalAgentsOptions): LocalAgents {
  const { brand, log } = options;
  const who = { name: brand.id, title: brand.productName, version: app.getVersion() };
  const temp = join(app.getPath("userData"), "agent-temp");
  // What a client that was ended in the middle of its work left there.
  emptyFolder(temp, (err) => log(err, "local_agent_temp_not_emptied"));
  const store = openStore(join(app.getPath("userData"), "local-agents.json"));
  const shellRead = readShellEnv();
  const tools = createToolServer(brand.id);
  let awake: number | null = null;
  /**
   * Tell every page that something about local Agents changed.
   * @param program - The program whose state changed, when that is what did.
   */
  const changed = (program?: string): void => {
    for (const window of [...options.appWindows(), host.window()?.browser]) window?.webContents.send("local-agents:changed", program);
  };
  const programs = createPrograms({
    home: join(app.getPath("userData"), "agent-programs"),
    platform: process.platform,
    who,
    get: (url, signal) => httpRequest(url, {}, { replaySafe: true, timeoutMs: DOWNLOAD_MS, ...(signal ? { signal } : {}) }),
    openPath: (path) => shell.openPath(path),
    changed,
    log,
  });
  const folders = {
    store, home: app.getPath("home"), productName: brand.productName,
    folderMade: () => {
      for (const window of options.appWindows()) window.webContents.send("local-agents:changed");
    },
  };
  const runs = createRuns({
    store, programs, tools, who, temp,
    folderOf: (project) => folderOf(folders, project),
    emit: (runId, event) => host.window()?.browser.webContents.send("agent-host:event", runId, event),
    keepAwake: (on) => {
      if (on) awake ??= powerSaveBlocker.start("prevent-app-suspension");
      else if (awake !== null) {
        powerSaveBlocker.stop(awake);
        awake = null;
      }
    },
  });
  const host = createHost<PageWindow>({
    open: () => openPage(options),
    gone: () => runs.stopAll(),
    later: (task, ms) => void setTimeout(task, ms),
  });
  const handlers = localAgentHandlers<IpcMainInvokeEvent>({
    ...folders, programs, runs, temp, changed, log,
    computerName: hostname().replace(/\.local$/, ""),
    fromServer: options.fromServer,
    fromHost: (event) => event.sender === host.window()?.browser.webContents && event.senderFrame === event.sender.mainFrame,
    pickFolder: async (event) => {
      const owner = BrowserWindow.fromWebContents(event.sender);
      const picker = { properties: ["openDirectory" as const, "createDirectory" as const] };
      const { filePaths } = await (owner ? dialog.showOpenDialog(owner, picker) : dialog.showOpenDialog(picker));
      return filePaths[0] ?? null;
    },
    openPath: (path) => shell.openPath(path),
    hostFor: (userId) => {
      // Opening the page while the app quits can lose a sign-in Chromium has not written to disk yet.
      void session.defaultSession.cookies.flushStore();
      host.hostFor(userId);
    },
    pageReady: () => host.ready(),
    fillFileInput: async (inputId, path) => {
      const page = host.window();
      if (page) await fillFileInput(page.browser, inputId, path);
    },
  });
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      // Programs are looked for and started in the environment of the user's shell.
      await shellRead;
      try {
        return await handler(event, ...args);
      } catch (err) {
        log(err, "local_agent_call_failed");
        throw err;
      }
    });
  }
  return {
    quitting: (on) => host.quitting(on),
    end: () => {
      host.hostFor(null);
      runs.stopAll();
      programs.close();
      tools.close();
    },
  };
}
