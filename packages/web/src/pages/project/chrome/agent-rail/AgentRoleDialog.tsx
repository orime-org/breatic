// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import type { AgentRole } from '@breatic/shared';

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
import { useTranslation } from '@web/i18n/use-translation';
import { toast } from '@web/lib/toast';
import { conversationRuntime } from '@web/stores/conversation-runtime';
import { AgentRoleEditor, useRoleDraft } from '@web/pages/project/chrome/agent-rail/AgentRoleEditor';

interface AgentRoleDialogProps {
  projectId: string;
  conversationId: string;
  /** The Agent's own copy as it stands. */
  role: AgentRole;
  onClose: () => void;
}

/**
 * The role dialog the header's role tag opens (inner#2250 design 3, 9): the
 * templates above, this Agent's own copy below. Saving replaces this Agent's
 * copy only and takes effect from its next answer; nothing changes on screen
 * until the server has it. A failed save says so in a toast (at the source,
 * `conversationRuntime.updateProfile`) and leaves the dialog open with the
 * draft.
 * @param root0 - The component props.
 * @param root0.projectId - The Project the Agent is in.
 * @param root0.conversationId - The Agent.
 * @param root0.role - Its role as stored.
 * @param root0.onClose - Called when the dialog closes.
 * @returns The dialog.
 */
export function AgentRoleDialog({ projectId, conversationId, role, onClose }: AgentRoleDialogProps): React.JSX.Element {
  const t = useTranslation();
  const draft = useRoleDraft(role);
  const [saving, setSaving] = React.useState(false);

  /** Save the role and close once the server has it. */
  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      const next = await draft.resolve();
      if (next === null) {
        toast.error(t('chat.agent.roleEditor.loadFailed'));
        return;
      }
      if (next.template !== role.template || next.prompt !== role.prompt) {
        await conversationRuntime.updateProfile(projectId, conversationId, { role: next });
      }
      onClose();
    } catch {
      // Said in a toast where it failed; the dialog and the draft stay for another try.
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid='agent-role-dialog' className='max-w-[640px]'>
        <DialogHeader>
          <DialogTitle>{t('chat.agent.roleEditor.title')}</DialogTitle>
          <DialogDescription>{t('chat.agent.roleEditor.description')}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <AgentRoleEditor draft={draft} layout='chips' boxHeight='h-80' />
        </DialogBody>
        <DialogFooter>
          <Button type='button' variant='outline' onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type='button' data-testid='role-save' loading={saving} onClick={() => void save()}>
            {t('chat.agent.dialog.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
