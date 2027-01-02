// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { Pencil } from 'lucide-react';
import * as React from 'react';
import { CONVERSATION_TITLE_MAX_CHARS } from '@breatic/shared';
import type { AgentAvatar as AgentAvatarValue, AgentAvatarColor } from '@breatic/shared';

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
import { ScrollArea } from '@web/components/ui/scroll-area';
import type { AgentPatch, ConversationOnTheWire } from '@web/data/api/chat';
import { useTranslation } from '@web/i18n/use-translation';
import { toast } from '@web/lib/toast';
import { useCurrentUserStore } from '@web/stores';
import { conversationRuntime, useStartingNew } from '@web/stores/conversation-runtime';
import { AgentAvatar } from '@web/features/agent-profile/AgentAvatar';
import { LocalAgentsDialog } from '@web/features/local-agents/LocalAgentsDialog';
import { getLocalAgents, useChosenProgram, useProjectFolder, useThisComputer } from '@web/features/local-agents/local-agents-query';
import { AgentHomePicker } from '@web/pages/project/chrome/agent-rail/AgentHomePicker';
import { AvatarFilePicker, type AvatarFilePickerHandle } from '@web/pages/project/chrome/agent-rail/AvatarFilePicker';
import { AvatarPicker, randomEmoji } from '@web/pages/project/chrome/agent-rail/AvatarPicker';
import { AgentRoleEditor, useRoleDraft } from '@web/pages/project/chrome/agent-rail/AgentRoleEditor';

/** The avatar chosen in the dialog, before it is sent. */
type DraftAvatar = { kind: 'default' } | { kind: 'emoji'; emoji: string } | { kind: 'image'; picture: Blob };

interface AgentDialogProps {
  projectId: string;
  projectName: string;
  /** The Agent being edited; absent to create one. */
  editing?: ConversationOnTheWire;
  /** The colour the default avatar is previewed on. */
  color: AgentAvatarColor;
  onClose: () => void;
}

/**
 * The dialog that creates an Agent from "+" and edits one from its menu
 * (inner#2250, design 3): a name, an avatar, where it runs (inner#2487; fixed
 * once it is made) and a role. The role is a copy
 * of a template in the interface language, which the user may change before
 * creating; editing shows the Agent's own copy.
 *
 * A picture chosen while creating is held on the page and uploaded once the
 * conversation exists to name on the ticket; while editing it is uploaded at
 * once. Emoji and the default avatar are sent with the create or the save.
 * @param root0 - The component props.
 * @param root0.projectId - The Project the Agent is in.
 * @param root0.projectName - Its name.
 * @param root0.editing - The Agent being edited, if any.
 * @param root0.color - The default avatar's colour.
 * @param root0.onClose - Called when the dialog closes.
 * @returns The dialog.
 */
export function AgentDialog({ projectId, projectName, editing, color, onClose }: AgentDialogProps): React.JSX.Element {
  const t = useTranslation();
  const [name, setName] = React.useState(editing?.title ?? '');
  const role = useRoleDraft(editing?.role);
  // Null until the user picks one here: an edit then keeps showing the Agent's own.
  const [avatar, setAvatar] = React.useState<DraftAvatar | null>(null);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const creating = useStartingNew(projectId);
  const [picked, setPicked] = React.useState<boolean | null>(null);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const computer = useThisComputer().data;
  const program = useChosenProgram().data;
  // Whoever chose a program on this computer means to work with it; where an Agent runs cannot be changed later.
  const local = !editing && (picked ?? Boolean(program));
  const userId = useCurrentUserStore((s) => s.user?.id) ?? '';
  const project = React.useMemo(() => ({ userId, projectId, name: projectName }), [userId, projectId, projectName]);
  const folderMissing = useProjectFolder(project).data?.missing === true;
  // A local Agent is made in the client, once a program is there to run it and its folder is where it was.
  const homeless = local && (computer === undefined || !program || folderMissing);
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
      // An emoji picked before it is dropped: the upload is the latest pick.
      if (editing) {
        setAvatar(null);
        void conversationRuntime.uploadAvatar(projectId, editing.id, blob);
      } else setAvatar({ kind: 'image', picture: blob });
    },
    [editing, projectId],
  );

  /**
   * Create the Agent, or save what changed, and close once the server has it.
   * @param event - The form's submit, kept from reloading the page.
   */
  const submit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const title = name.trim();
    const chosen = await role.resolve();
    // A template whose text the page does not have is never sent as another
    // one; General is the exception on create, which the server copies.
    if (chosen === null && (editing || role.choice !== 'general')) {
      toast.error(t('chat.agent.roleEditor.loadFailed'));
      return;
    }
    if (!editing) {
      if (local) {
        try {
          await getLocalAgents()!.makeFolder(project);
        } catch {
          toast.error(t('chat.agent.home.folderFailed'));
          return;
        }
      }
      const made = await conversationRuntime.startNew(projectId, {
        ...(title !== '' && { title }),
        ...(chosen !== null && { role: chosen }),
        ...(local && computer !== undefined && { computer }),
        ...(avatar?.kind === 'emoji' && { avatarEmoji: avatar.emoji }),
        ...(avatar?.kind === 'image' && { avatarImage: avatar.picture }),
      });
      if (made) onClose();
      return;
    }
    const patch: AgentPatch = {
      // The name cannot be emptied: a blank box keeps the one it has.
      ...(title !== '' && title !== editing.title && { title }),
      ...(chosen !== null &&
        (chosen.template !== editing.role.template || chosen.prompt !== editing.role.prompt) && { role: chosen }),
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
      <DialogContent data-testid='agent-dialog' className='max-w-[520px]'>
        <DialogHeader>
          <DialogTitle>{editing ? t('chat.agent.edit') : t('chat.agent.new')}</DialogTitle>
          <DialogDescription>{t('chat.agent.dialog.description')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void submit(event)} noValidate>
          <ScrollArea viewportClassName='max-h-[calc(100dvh-200px)]'>
            <DialogBody className='flex flex-col gap-4'>
              <div className='flex items-center gap-3'>
                <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
                  <PopoverTrigger asChild>
                    <Button type='button' variant={null} size={null} data-testid='dialog-avatar' className='group/avatar relative rounded-full'>
                      <AgentAvatar avatar={preview} name={name} color={editing?.avatarColor ?? color} size='xl' uploading={editing?.uploadingAvatar} />
                      {/* Black over a picture reads the same in both themes, as the
                          upload spinner's dimming does. */}
                      <span
                        data-testid='dialog-avatar-hover'
                        aria-hidden
                        className='absolute inset-0 flex items-center justify-center rounded-full bg-black/40 text-xs text-white opacity-0 transition-opacity group-hover/avatar:opacity-100'
                      >
                        {t('chat.agent.avatar.change')}
                      </span>
                      {/* Always shown, so the avatar reads as something to change. */}
                      <span
                        data-testid='dialog-avatar-edit'
                        aria-hidden
                        className='absolute -bottom-0.5 -inset-e-0.5 flex size-6 items-center justify-center rounded-full border border-border bg-popover text-muted-foreground transition-colors group-hover/avatar:text-foreground'
                      >
                        <Pencil className='size-3.5' />
                      </span>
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
              {editing ? null : <AgentHomePicker local={local} project={project} onChange={setPicked} onSettings={() => setSettingsOpen(true)} />}
              <div className='flex flex-col gap-1.5'>
                <Label>{t('chat.agent.dialog.role')}</Label>
                <AgentRoleEditor draft={role} />
              </div>
            </DialogBody>
          </ScrollArea>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type='submit' data-testid='dialog-submit' disabled={homeless} loading={editing ? saving : creating}>
              {editing ? t('chat.agent.dialog.save') : t('chat.agent.dialog.create')}
            </Button>
          </DialogFooter>
        </form>
        <AvatarFilePicker ref={filePicker} projectId={projectId} onCropped={cropped} />
        <LocalAgentsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      </DialogContent>
    </Dialog>
  );
}
