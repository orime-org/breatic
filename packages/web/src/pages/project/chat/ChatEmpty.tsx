// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import type { AgentRoleTemplateKey } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { withNames } from '@web/lib/slotted-text';
import { LocalHomeContext } from '@web/pages/project/chat/local-home';
import { useCurrentUserStore } from '@web/stores';
import { useTranslation } from '@web/i18n/use-translation';

interface QuickAction {
  id: string;
  labelKey: 'findReference' | 'writeScript' | 'buildWorkflow' | 'annotateDocument' | 'writePrompt';
}

/**
 * One suggestion for each thing the line above them says the agent can do
 * (find material, write long text, propose a generation flow on the canvas,
 * propose edits to an open Document), plus writing prompts.
 */
const QUICK_ACTIONS: ReadonlyArray<QuickAction> = [
  { id: 'find-reference', labelKey: 'findReference' },
  { id: 'write-script', labelKey: 'writeScript' },
  { id: 'build-workflow', labelKey: 'buildWorkflow' },
  { id: 'annotate-document', labelKey: 'annotateDocument' },
  { id: 'write-prompt', labelKey: 'writePrompt' },
];

/** The four suggestions each role template other than General shows (inner#2323). */
const ROLE_QUICK = ['q1', 'q2', 'q3', 'q4'] as const;

interface ChatEmptyProps {
  onQuickAction?: (label: string) => void;
  /**
   * The panel is on its way to another conversation.
   *
   * These write into the composer, and the composer is held still for that
   * window. Left live they would put their sentence into the conversation
   * being left behind, where the user watches it vanish as the new one
   * lands.
   */
  frozen?: boolean;
  /** The template this Agent's role came from; its own line and suggestions show, General's when none. */
  template?: AgentRoleTemplateKey;
}

/**
 * New conversation empty state — shown when the active conversation has
 * zero messages. Mirrors the chrome-baseline mock `chat-empty`:
 *
 *   Hi, <name>!                              ← bold foreground greeting
 *   I can find material, write articles …    ← muted line naming what it can do
 *   [Find …] [Write a script …] …            ← quick actions, see QUICK_ACTIONS
 *
 * Greeting uses the current user's name (`useCurrentUserStore`); falls
 * back to a plain greeting when unauthenticated (dev / pre-login). All
 * strings come from `chat.empty.*` so the surface localizes through
 * the LangSwitcher.
 * @param root0 - The component props.
 * @param root0.onQuickAction - Called with a quick-action label when one is picked.
 * @param root0.frozen - The panel is on its way to another conversation.
 * @param root0.template - The template this Agent's role came from.
 * @returns The empty-conversation greeting, the line saying what the agent can do, and the quick-action buttons.
 */
export function ChatEmpty({
  onQuickAction,
  frozen = false,
  template = 'general',
}: ChatEmptyProps): React.JSX.Element {
  const t = useTranslation();
  const userName = useCurrentUserStore((s) => s.user?.name);
  const greeting = userName
    ? withNames(t, 'chat.empty.greetingWithName', { name: userName })
    : t('chat.empty.greetingDefault');
  const local = React.useContext(LocalHomeContext) !== null;
  const intro = template === 'general' ? t(local ? 'chat.local.empty' : 'chat.empty.capabilities') : t(`chat.empty.role.${template}.intro`);
  const actions = template === 'general'
    ? QUICK_ACTIONS.map((qa) => ({ id: qa.id, label: t(`chat.empty.quick.${qa.labelKey}`) }))
    : ROLE_QUICK.map((key) => ({ id: `${template}-${key}`, label: t(`chat.empty.role.${template}.quick.${key}`) }));

  return (
    <div
      data-testid='chat-empty'
      className='flex h-full flex-col items-center justify-center px-4 py-8 text-center text-sm leading-relaxed text-muted-foreground'
    >
      <strong className='mb-2 block text-foreground'>{greeting}</strong>
      {/* Japanese breaks between phrases in the language the page declares. */}
      <p className='text-balance leading-relaxed [word-break:auto-phrase]'>
        {intro}
      </p>
      <div className='mt-4 flex flex-wrap items-center justify-center gap-2'>
        {actions.map(({ id, label }) => {
          return (
            <Button
              key={id}
              type='button'
              variant={null}
              size={null}
              disabled={frozen}
              onClick={() => onQuickAction?.(label)}
              className='flex min-h-[var(--btn-inline)] items-center whitespace-normal rounded-full border border-border bg-transparent px-3 py-1 text-xs text-foreground transition-colors hover-enabled:bg-accent [word-break:auto-phrase]'
              data-testid={`chat-empty-qa-${id}`}
            >
              {label}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
