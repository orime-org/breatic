// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { AGENT_ROLE_PROMPT_MAX_CHARS, CONVERSATION_TITLE_MAX_CHARS } from '@breatic/shared';
import type { AgentAvatar as AgentAvatarValue, AgentAvatarColor, AgentRole } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@web/components/ui/dialog';
import { Input } from '@web/components/ui/input';
import { Label } from '@web/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@web/components/ui/popover';
import { RadioGroup, RadioGroupItem } from '@web/components/ui/radio-group';
import { Textarea } from '@web/components/ui/textarea';
import type { AgentPatch, ConversationOnTheWire } from '@web/data/api/chat';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
import { conversationRuntime, useStartingNew } from '@web/stores/conversation-runtime';
import { AgentAvatar } from '@web/pages/project/chrome/agent-rail/AgentAvatar';
import { AvatarFilePicker, type AvatarFilePickerHandle } from '@web/pages/project/chrome/agent-rail/AvatarFilePicker';
import { AvatarPicker, randomEmoji } from '@web/pages/project/chrome/agent-rail/AvatarPicker';
import {
  AGENT_ROLE_CHOICES,
  ROLE_DESC_KEY,
  ROLE_NAME_KEY,
  roleChoiceOf,
  type AgentRoleChoice,
} from '@web/pages/project/chrome/agent-rail/agent-role';

/** The avatar chosen in the dialog, before it is sent. */
type DraftAvatar = { kind: 'default' } | { kind: 'emoji'; emoji: string } | { kind: 'image'; picture: Blob };

interface AgentDialogProps {
  projectId: string;
  /** The Agent being edited; absent to create one. */
  editing?: ConversationOnTheWire;
  /** The colour the default avatar is previewed on. */
  color: AgentAvatarColor;
  onClose: () => void;
}

/**
 * The role a choice and the user's own words make.
 * @param choice - The card picked.
 * @param prompt - The words typed for a role of the user's own.
 * @returns The role to send.
 */
function roleOf(choice: AgentRoleChoice, prompt: string): AgentRole {
  if (choice === 'general') return { kind: 'general' };
  if (choice === 'custom') return { kind: 'custom', prompt: prompt.trim() };
  return { kind: 'preset', key: choice };
}

/**
 * The dialog that creates an Agent from "+" and edits one from its menu
 * (inner#2250, design 3): a name, an avatar and a role.
 *
 * A picture chosen while creating is held on the page and uploaded once the
 * conversation exists to name on the ticket; while editing it is uploaded at
 * once. Emoji and the default avatar are sent with the create or the save.
 * @param root0 - The component props.
 * @param root0.projectId - The Project the Agent is in.
 * @param root0.editing - The Agent being edited, if any.
 * @param root0.color - The default avatar's colour.
 * @param root0.onClose - Called when the dialog closes.
 * @returns The dialog.
 */
export function AgentDialog({ projectId, editing, color, onClose }: AgentDialogProps): React.JSX.Element {
  const t = useTranslation();
  const initialRole = editing?.role ?? { kind: 'general' };
  const [name, setName] = React.useState(editing?.title ?? '');
  const [choice, setChoice] = React.useState<AgentRoleChoice>(roleChoiceOf(initialRole));
  const [prompt, setPrompt] = React.useState(initialRole.kind === 'custom' ? initialRole.prompt : '');
  // Null until the user picks one here: an edit then keeps showing the Agent's own.
  const [avatar, setAvatar] = React.useState<DraftAvatar | null>(null);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const creating = useStartingNew(projectId);
  const filePicker = React.useRef<AvatarFilePickerHandle>(null);

  // A held picture is previewed from an object URL, let go when it changes.
  const picture = avatar?.kind === 'image' ? avatar.picture : null;
  const [pictureUrl, setPictureUrl] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (picture === null) {
      setPictureUrl(null);
      return undefined;
    }
    const url = URL.createObjectURL(picture);
    setPictureUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [picture]);

  const preview: AgentAvatarValue =
    avatar === null
      ? (editing?.avatar ?? { kind: 'default' })
      : avatar.kind === 'image'
        ? pictureUrl === null ? { kind: 'default' } : { kind: 'image', url: pictureUrl }
        : avatar;
  const shownEmoji = preview.kind === 'emoji' ? preview.emoji : undefined;
  const canSubmit = choice !== 'custom' || prompt.trim().length > 0;

  /**
   * Take an avatar chosen in the picker.
   * @param next - The avatar.
   * @param close - Close the picker after it.
   */
  const pick = (next: DraftAvatar, close = true): void => {
    setAvatar(next);
    if (close) setPickerOpen(false);
  };

  const cropped = React.useCallback(
    (blob: Blob): void => {
      // Editing: the Agent exists, so the picture goes up now, as from the rail.
      if (editing) void conversationRuntime.uploadAvatar(projectId, editing.id, blob);
      else setAvatar({ kind: 'image', picture: blob });
    },
    [editing, projectId],
  );

  /**
   * Create the Agent, or save what changed, and close once the server has it.
   * @param event - The form's submit, kept from reloading the page.
   */
  const submit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!canSubmit) return;
    const title = name.trim();
    const role = roleOf(choice, prompt);
    if (!editing) {
      const made = await conversationRuntime.startNew(projectId, {
        ...(title !== '' && { title }),
        role,
        ...(avatar?.kind === 'emoji' && { avatarEmoji: avatar.emoji }),
        ...(avatar?.kind === 'image' && { avatarImage: avatar.picture }),
      });
      if (made) onClose();
      return;
    }
    const patch: AgentPatch = {
      // The name cannot be emptied: a blank box keeps the one it has.
      ...(title !== '' && title !== editing.title && { title }),
      ...(JSON.stringify(role) !== JSON.stringify(editing.role) && { role }),
      ...(avatar !== null && avatar.kind !== 'image' && { avatarEmoji: avatar.kind === 'emoji' ? avatar.emoji : null }),
    };
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      await conversationRuntime.updateProfile(projectId, editing.id, patch);
      onClose();
    } catch {
      // Said in a toast where it failed; the dialog stays for another try.
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid='agent-dialog' className='max-w-[480px]'>
        <DialogHeader>
          <DialogTitle>{editing ? t('chat.agent.edit') : t('chat.agent.new')}</DialogTitle>
          <DialogDescription>{t('chat.agent.dialog.description')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void submit(event)} noValidate>
          <DialogBody className='flex flex-col gap-4'>
            <div className='flex items-center gap-3'>
              <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
                <PopoverTrigger asChild>
                  <Button type='button' variant={null} size={null} data-testid='dialog-avatar' className='rounded-full'>
                    <AgentAvatar avatar={preview} name={name} color={editing?.avatarColor ?? color} size='xl' uploading={editing?.uploadingAvatar} />
                  </Button>
                </PopoverTrigger>
                <PopoverContent side='bottom' align='start'>
                  <AvatarPicker
                    current={shownEmoji}
                    onEmoji={(emoji) => pick({ kind: 'emoji', emoji })}
                    onRandom={() => pick({ kind: 'emoji', emoji: randomEmoji(shownEmoji) }, false)}
                    onReset={() => pick({ kind: 'default' })}
                    onUpload={() => {
                      setPickerOpen(false);
                      filePicker.current?.open();
                    }}
                  />
                </PopoverContent>
              </Popover>
              <div className='flex min-w-0 flex-1 flex-col gap-1.5'>
                <Label htmlFor='agent-dialog-name'>{t('chat.agent.dialog.name')}</Label>
                <Input
                  id='agent-dialog-name'
                  data-testid='dialog-name'
                  autoComplete='off'
                  value={name}
                  maxLength={CONVERSATION_TITLE_MAX_CHARS}
                  placeholder={t('chat.agent.dialog.namePlaceholder')}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
            </div>
            <div className='flex flex-col gap-1.5'>
              <Label>{t('chat.agent.dialog.role')}</Label>
              <RadioGroup
                value={choice}
                onValueChange={(next) => setChoice(next as AgentRoleChoice)}
                className='grid grid-cols-2 gap-2'
              >
                {AGENT_ROLE_CHOICES.map((key) => (
                  <Label
                    key={key}
                    className={cn(
                      'flex cursor-pointer items-start gap-2 rounded-chrome border px-3 py-2 transition-colors',
                      choice === key ? 'border-active-border bg-accent' : 'border-border hover:bg-accent',
                    )}
                  >
                    <RadioGroupItem value={key} data-testid={`role-${key}`} className='mt-0.5' />
                    <span className='flex min-w-0 flex-col gap-0.5'>
                      <span className='text-sm font-medium'>{t(ROLE_NAME_KEY[key])}</span>
                      <span className='text-xs font-normal text-muted-foreground'>{t(ROLE_DESC_KEY[key])}</span>
                    </span>
                  </Label>
                ))}
              </RadioGroup>
              {choice === 'custom' ? (
                <Textarea
                  data-testid='role-prompt'
                  autoComplete='off'
                  rows={4}
                  value={prompt}
                  maxLength={AGENT_ROLE_PROMPT_MAX_CHARS}
                  placeholder={t('chat.agent.dialog.rolePromptPlaceholder')}
                  onChange={(event) => setPrompt(event.target.value)}
                  className='resize-none'
                />
              ) : null}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type='submit' data-testid='dialog-submit' disabled={!canSubmit} loading={editing ? saving : creating}>
              {editing ? t('chat.agent.dialog.save') : t('chat.agent.dialog.create')}
            </Button>
          </DialogFooter>
        </form>
        <AvatarFilePicker ref={filePicker} onCropped={cropped} />
      </DialogContent>
    </Dialog>
  );
}
