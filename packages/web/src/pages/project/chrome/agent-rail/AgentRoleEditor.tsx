// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { RotateCcw } from 'lucide-react';
import * as React from 'react';
import { AGENT_ROLE_PROMPT_MAX_CHARS, AGENT_ROLE_TEMPLATE_KEYS, getLocale } from '@breatic/shared';
import type { AgentRole, AgentRoleTemplateKey } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { Label } from '@web/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@web/components/ui/radio-group';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Skeleton } from '@web/components/ui/skeleton';
import { Textarea } from '@web/components/ui/textarea';
import { useTranslation } from '@web/i18n/use-translation';
import { useAutosizeTextarea } from '@web/lib/use-autosize-textarea';
import { cn } from '@web/lib/utils';
import { ROLE_DESC_KEY, ROLE_NAME_KEY } from '@web/pages/project/chrome/agent-rail/agent-role';
import { loadRoleTemplates, useRoleTemplates, type RoleTemplates } from '@web/pages/project/chrome/agent-rail/agent-role-templates';

/** The role being edited in a dialog: the template picked, and the text written under each template so far. */
export interface RoleDraft {
  choice: AgentRoleTemplateKey;
  setChoice: (next: AgentRoleTemplateKey) => void;
  /** The text in the box; undefined while the picked template's text is still on its way. */
  text: string | undefined;
  setText: (next: string) => void;
  /** The templates in the interface language; undefined while loading, null when they could not be had. */
  templates: RoleTemplates | null | undefined;
  /** Put the picked template's text back. */
  restore: () => void;
  /**
   * The role to send, waiting for the templates when the box has not shown
   * the picked one yet; null when the page has no text for the picked
   * template (its catalog could not be loaded).
   */
  resolve: () => Promise<AgentRole | null>;
}

/**
 * The role a dialog edits (inner#2250 design 9, 10.4). Each template keeps
 * its own draft while the dialog is open, so picking another one and coming
 * back finds what was typed; a template never typed under shows its text in
 * the interface language.
 * @param initial - The Agent's own role when editing; absent for a new Agent, which starts on General.
 * @returns The draft.
 */
export function useRoleDraft(initial: AgentRole | undefined): RoleDraft {
  const templates = useRoleTemplates();
  const [choice, setChoice] = React.useState<AgentRoleTemplateKey>(initial?.template ?? 'general');
  const [drafts, setDrafts] = React.useState<Readonly<Partial<Record<AgentRoleTemplateKey, string>>>>(
    initial === undefined ? {} : { [initial.template]: initial.prompt },
  );
  const text = drafts[choice] ?? templates?.[choice];
  const setText = React.useCallback((next: string) => setDrafts((was) => ({ ...was, [choice]: next })), [choice]);
  const restore = React.useCallback(() => {
    if (templates) setDrafts((was) => ({ ...was, [choice]: templates[choice] }));
  }, [templates, choice]);
  const resolve = React.useCallback(async (): Promise<AgentRole | null> => {
    const held = drafts[choice] ?? (await loadRoleTemplates(getLocale()))?.[choice];
    return held === undefined ? null : { template: choice, prompt: held.trim() };
  }, [drafts, choice]);
  return { choice, setChoice, text, setText, templates, restore, resolve };
}

interface AgentRoleEditorProps {
  draft: RoleDraft;
  /** Cards with a line about each template, or a row of names. */
  layout: 'cards' | 'chips';
  /** The box's height, a Tailwind class. */
  boxHeight: string;
}

/**
 * The role part of the create and edit dialog and of the role dialog
 * (inner#2250 design 9): the five templates, and below them the box that
 * always shows the role. "Restore template" puts the picked template back in
 * the interface language and is off while the box already holds it; the box
 * may be emptied, and counts its characters against the limit.
 * @param root0 - The component props.
 * @param root0.draft - The role being edited.
 * @param root0.layout - How the templates are laid out.
 * @param root0.boxHeight - The box's height.
 * @returns The editor.
 */
export function AgentRoleEditor({ draft, layout, boxHeight }: AgentRoleEditorProps): React.JSX.Element {
  const t = useTranslation();
  const { choice, setChoice, text, setText, templates, restore } = draft;
  const box = React.useRef<HTMLTextAreaElement>(null);
  useAutosizeTextarea(box, text ?? '');
  const canRestore = templates !== undefined && templates !== null && text !== undefined && text !== templates[choice];
  return (
    <div className='flex flex-col gap-1.5'>
      <RadioGroup
        value={choice}
        disabled={templates === undefined}
        onValueChange={(next) => setChoice(next as AgentRoleTemplateKey)}
        className={layout === 'cards' ? 'grid grid-cols-2 gap-2' : 'flex flex-wrap gap-1.5'}
      >
        {AGENT_ROLE_TEMPLATE_KEYS.map((key) => (
          <Label
            key={key}
            className={cn(
              'flex cursor-pointer gap-2 rounded-chrome border transition-colors',
              layout === 'cards' ? 'items-start px-3 py-2' : 'items-center px-2.5 py-1',
              // Picked as a questionnaire option is: the border alone, since a
              // fill takes the grey description below 4.5:1.
              choice === key ? 'border-active-border' : 'border-border hover:bg-accent',
            )}
          >
            <RadioGroupItem value={key} data-testid={`role-${key}`} className={layout === 'cards' ? 'mt-0.5' : undefined} />
            {layout === 'cards' ? (
              <span className='flex min-w-0 flex-col gap-0.5'>
                <span className='text-sm font-medium'>{t(ROLE_NAME_KEY[key])}</span>
                <span className='text-xs font-normal text-muted-foreground'>{t(ROLE_DESC_KEY[key])}</span>
              </span>
            ) : (
              <span className='whitespace-nowrap text-xs'>{t(ROLE_NAME_KEY[key])}</span>
            )}
          </Label>
        ))}
      </RadioGroup>
      <div className='mt-1.5 flex items-center justify-between gap-2'>
        <span className='text-xs text-muted-foreground'>{t('chat.agent.roleEditor.content')}</span>
        <Button
          type='button'
          variant='outline'
          size='compact'
          data-testid='role-restore'
          disabled={!canRestore}
          onClick={restore}
          icon={<RotateCcw className='size-3.5' />}
          className='text-xs'
        >
          {t('chat.agent.roleEditor.restore')}
        </Button>
      </div>
      <div className={cn('flex rounded-chrome border border-border focus-within:border-active-border', boxHeight)}>
        <ScrollArea scrollbars='vertical' className='min-h-0 flex-1'>
          {text === undefined && templates === null ? (
            <p data-testid='role-load-failed' className='p-2 text-sm text-muted-foreground'>
              {t('chat.agent.roleEditor.loadFailed')}
            </p>
          ) : text === undefined ? (
            <div className='p-2'>
              <Skeleton className='h-24 w-full' />
            </div>
          ) : (
            <Textarea
              ref={box}
              data-testid='role-prompt'
              autoComplete='off'
              spellCheck={false}
              value={text}
              maxLength={AGENT_ROLE_PROMPT_MAX_CHARS}
              onChange={(event) => setText(event.target.value)}
              className='min-h-full resize-none overflow-hidden rounded-none border-0 bg-transparent px-2 py-1.5 text-xs leading-5 shadow-none focus-visible:ring-0'
            />
          )}
        </ScrollArea>
      </div>
      <div data-testid='role-count' className='text-right text-2xs text-muted-foreground'>
        {`${(text ?? '').length} / ${AGENT_ROLE_PROMPT_MAX_CHARS}`}
      </div>
    </div>
  );
}
