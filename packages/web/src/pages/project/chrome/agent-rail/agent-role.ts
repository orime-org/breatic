// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { AGENT_ROLE_PRESET_KEYS } from '@breatic/shared';
import type { AgentRole, AgentRolePresetKey } from '@breatic/shared';

/** The roles the dialog offers, in its order: General, the four presets, the user's own. */
export type AgentRoleChoice = 'general' | AgentRolePresetKey | 'custom';

export const AGENT_ROLE_CHOICES: readonly AgentRoleChoice[] = ['general', ...AGENT_ROLE_PRESET_KEYS, 'custom'];

/** Each role's name, as the dialog, the tooltip and the header's tag show it. */
export const ROLE_NAME_KEY: Readonly<Record<AgentRoleChoice, string>> = {
  general: 'chat.agent.role.general',
  screenwriter: 'chat.agent.role.screenwriter',
  director: 'chat.agent.role.director',
  art_director: 'chat.agent.role.art_director',
  storyboard_artist: 'chat.agent.role.storyboard_artist',
  custom: 'chat.agent.role.custom',
};

/** What each role is good at, under its name in the dialog. */
export const ROLE_DESC_KEY: Readonly<Record<AgentRoleChoice, string>> = {
  general: 'chat.agent.roleDesc.general',
  screenwriter: 'chat.agent.roleDesc.screenwriter',
  director: 'chat.agent.roleDesc.director',
  art_director: 'chat.agent.roleDesc.art_director',
  storyboard_artist: 'chat.agent.roleDesc.storyboard_artist',
  custom: 'chat.agent.roleDesc.custom',
};

/**
 * Which of the dialog's choices a role is.
 * @param role - The stored role.
 * @returns Its choice.
 */
export function roleChoiceOf(role: AgentRole): AgentRoleChoice {
  return role.kind === 'preset' ? role.key : role.kind;
}
