// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { newId, t, type DesktopProject } from '@breatic/shared';

import { assetsApi } from '@web/data/api';
import { attachAccept, attachFiles, type AttachDeps } from '@web/pages/project/chat/attach-files';
import { uploadMedia } from '@web/data/upload/media-upload';
import { extractText } from '@web/spaces/canvas/text-extract';
import { getLocalAgents } from '@web/features/local-agents/local-agents-query';
import { toast } from '@web/lib/toast';
import { fileToNodeSpec } from '@web/spaces/canvas/canvas-upload';
import { openTray } from '@web/stores/attach-to-chat';
import { chatAttachments, type TrayItem } from '@web/stores/chat-attachments';

/**
 * Upload one file for a chat message.
 *
 * Registered as a byproduct, the way a crop is: it lands in the studio's
 * assets, which is the only way into storage, and makes no row of its own in
 * the project's activity feed.
 * @param file - The file.
 * @param projectId - The project the chat is in.
 * @returns The address it was filed under.
 * @throws {UploadFailedError} When the upload could not complete.
 */
async function uploadForChat(file: File, projectId: string): Promise<string> {
  return (await uploadMedia(file, { projectId, derived: true })).fileUrl;
}

/** The real dependencies. */
const LIVE: AttachDeps = {
  tray: openTray,
  maxUploadBytes: async () => (await assetsApi.fetchUploadConfig()).maxUploadBytes,
  upload: uploadForChat,
  extract: (file) => extractText(file),
  newId,
};

/**
 * Copy files into the Project's folder on this computer for the local Agent
 * that runs here (inner#2487): any kind and any size, nothing uploaded. Its
 * program is told where each one is.
 * @param files - What was picked.
 * @param project - The Project.
 */
async function giveToFolder(files: File[], project: DesktopProject): Promise<void> {
  const tray = await openTray(project.projectId);
  if (!tray) return;
  const items = files.map((file): TrayItem => ({ id: newId(), name: file.name, type: fileToNodeSpec(file).nodeType, status: 'uploading' }));
  if (chatAttachments.add(tray.conversationId, items, tray.limits) !== 'added') return;
  const agents = getLocalAgents()!;
  try {
    const paths = await agents.giveFiles(project, files);
    const folder = (await agents.folder(project))?.path ?? '';
    items.forEach(({ id, name, type }, at) => {
      const path = paths[at] ?? '';
      // From the folder, where the program works: the rest of the path is this computer's business.
      const file = folder !== '' && path.startsWith(folder) ? path.slice(folder.length + 1) : path;
      chatAttachments.settle(tray.conversationId, id, { id, name, type, data_snapshot: { file } }, tray.limits);
    });
  } catch {
    for (const { id } of items) chatAttachments.remove(tray.conversationId, id);
    const missing = (await agents.folder(project).catch(() => null))?.missing === true;
    toast.error(t(missing ? 'chat.local.folderMissing' : 'chat.local.giveFailed'));
  }
}

/** What the composer's attach button needs. */
export interface AttachFiles {
  /** Attach the picked files. */
  attach: (files: File[]) => void;
  /** What the file picker offers. */
  accept: string;
}

/**
 * The composer's attach button.
 * @param projectId - The project the chat is in.
 * @param here - The Project as the client knows it, when the Agent runs on this computer.
 * @returns What the composer needs.
 */
export function useAttachFiles(projectId: string, here?: DesktopProject): AttachFiles {
  const attach = React.useCallback(
    (files: File[]): void => {
      void (here === undefined ? attachFiles(files, projectId, LIVE) : giveToFolder(files, here));
    },
    [projectId, here],
  );

  const accept = React.useMemo(() => (here === undefined ? attachAccept() : ''), [here]);

  return { attach, accept };
}
