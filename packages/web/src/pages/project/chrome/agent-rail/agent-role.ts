// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { AgentRoleTemplateKey } from '@breatic/shared';

/** Each template's name, as the dialogs, the tooltip and the header's tag show it. */
export const ROLE_NAME_KEY: Readonly<Record<AgentRoleTemplateKey, string>> = {
  general: 'chat.agent.role.general',
  screenwriter: 'chat.agent.role.screenwriter',
  director: 'chat.agent.role.director',
  art_director: 'chat.agent.role.art_director',
  storyboard_artist: 'chat.agent.role.storyboard_artist',
  character: 'chat.agent.role.character',
};

/** What each template is good at, under its name in the create and edit dialog. */
export const ROLE_DESC_KEY: Readonly<Record<AgentRoleTemplateKey, string>> = {
  general: 'chat.agent.roleDesc.general',
  screenwriter: 'chat.agent.roleDesc.screenwriter',
  director: 'chat.agent.roleDesc.director',
  art_director: 'chat.agent.roleDesc.art_director',
  storyboard_artist: 'chat.agent.roleDesc.storyboard_artist',
  character: 'chat.agent.roleDesc.character',
};
