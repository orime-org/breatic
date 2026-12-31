// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Copy, Mail } from 'lucide-react';

import { Button } from '@web/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@web/components/ui/dialog';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { useKeyPlan } from '@web/features/byok/byok-query';
import { SALES_EMAIL } from '@web/features/membership/pricing';
import { useTranslation } from '@web/i18n/use-translation';
import { withNames } from '@web/lib/slotted-text';
import { toast } from '@web/lib/toast';
import { useCurrentUserStore } from '@web/stores/current-user';
import { useRelaxedModerationDialog } from '@web/stores/relaxed-moderation-dialog';

/**
 * How to get relaxed moderation (inner#2376), for someone whose Project's payer has no enterprise agreement: the
 * email applying for one, written for them to send.
 * @param root0 - Props.
 * @param root0.projectId - The Project, whose key plan says whose account pays.
 * @param root0.studio - The URL handle of the Project's Studio, named in the email.
 * @returns The dialog.
 */
export function RelaxedModerationDialog({ projectId, studio }: { projectId: string; studio: string }): React.JSX.Element {
  const t = useTranslation();
  const open = useRelaxedModerationDialog((s) => s.open);
  const email = useCurrentUserStore((s) => s.user?.email ?? '');
  const payer = useKeyPlan(projectId).data?.payer;
  const setOpen = React.useCallback((next: boolean): void => useRelaxedModerationDialog.setState({ open: next }), []);
  const subject = t('canvas.generatePanel.relaxedModeration.mailSubject');
  // The account that pays is the one that needs the plan; a member writing for the Studio Admin's asks as its contact.
  const bodyKey = `canvas.generatePanel.relaxedModeration.${payer === 'admin' ? 'mailBodyAdmin' : 'mailBody'}`;
  const body = t(bodyKey, { email, studio }); // direction:allow -- the text that is sent, which holds no invisible marks
  const rows = [
    [t('canvas.generatePanel.relaxedModeration.to'), SALES_EMAIL],
    [t('canvas.generatePanel.relaxedModeration.subject'), subject],
  ] as const;
  /** Copies the whole email. */
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(`${rows.map(([name, value]) => `${name}: ${value}`).join('\n')}\n\n${body}`);
      toast.success(t('canvas.generatePanel.relaxedModeration.copied'));
    } catch {
      // No clipboard outside a secure page, or the browser refused the write.
      toast.error(t('promoter.copyFailed'));
    }
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className='max-w-[520px]'>
        <DialogHeader>
          <DialogTitle>{t('canvas.generatePanel.relaxedModeration.title')}</DialogTitle>
        </DialogHeader>
        <ScrollArea viewportClassName='max-h-[calc(100dvh-200px)]'>
          <DialogBody className='gap-3'>
            <DialogDescription>
              {payer === 'admin' ? t('canvas.generatePanel.relaxedModeration.bodyAdmin') : t('canvas.generatePanel.relaxedModeration.bodySelf')}
            </DialogDescription>
            <div className='rounded-content-sm border border-border text-sm'>
              {rows.map(([name, value]) => (
                <div key={name} className='flex gap-3 border-b border-border px-3 py-2'>
                  <span className='w-14 shrink-0 text-muted-foreground'>{name}</span>
                  <span className='select-text'>{value}</span>
                </div>
              ))}
              <p className='select-text whitespace-pre-wrap px-3 py-2 leading-6'>{withNames(t, bodyKey, { email, studio })}</p>
            </div>
          </DialogBody>
        </ScrollArea>
        <DialogFooter>
          <Button type='button' variant='outline' className='gap-1.5' icon={<Copy className='h-3.5 w-3.5' />} onClick={() => void copy()}>
            {t('canvas.generatePanel.relaxedModeration.copy')}
          </Button>
          <Button asChild className='gap-1.5'>
            <a href={`mailto:${SALES_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`} target='_blank' rel='noopener noreferrer'>
              <Mail className='h-3.5 w-3.5' />
              {t('canvas.generatePanel.relaxedModeration.write')}
            </a>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
