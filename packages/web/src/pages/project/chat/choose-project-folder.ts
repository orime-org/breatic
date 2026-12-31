// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { t, type DesktopProject } from '@breatic/shared';

import { getLocalAgents } from '@web/features/local-agents/local-agents-query';
import { toast } from '@web/lib/toast';

/**
 * Have the user pick a Project's folder on this computer, and say what came
 * of it (inner#2487).
 * @param project - The Project.
 */
export async function chooseProjectFolder(project: DesktopProject): Promise<void> {
  const outcome = await getLocalAgents()!.chooseFolder(project).catch(() => 'failed' as const);
  if (outcome === 'chosen') toast.success(t('chat.local.folderChosen'));
  if (outcome === 'refused') toast.error(t('chat.local.folderRefused'));
  if (outcome === 'failed') toast.error(t('localAgents.actionFailed'));
}
