// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { useSearchParams } from 'react-router-dom';

import { Button } from '@web/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@web/components/ui/dialog';
import { useTierLimitPrompt, type TierLimitPrompt } from '@web/data/tier-limit/tier-limit-prompt';
import { MEMBERSHIP_PANEL_PARAM } from '@web/features/membership/membership-query';
import { MembershipPanel } from '@web/features/membership/MembershipPanel';
import { TierLimitAction, tierLimitWords } from '@web/features/membership/TierLimitNotice';
import { useMembershipCheckoutReturn } from '@web/features/membership/use-membership-checkout-return';
import { useTranslation } from '@web/i18n/use-translation';
import { INTERRUPTS, keepTypingUnderInterruption, useReturnFocus } from '@web/lib/overlay-focus';
import { useMembershipPanel } from '@web/stores/membership-panel';

/** Close the prompt. */
function closePrompt(): void {
  useTierLimitPrompt.setState({ prompt: null });
}

/**
 * Follow the membership panel closing or opening.
 * @param open - The panel's next state.
 */
function setPanel(open: boolean): void {
  useMembershipPanel.setState({ open });
}

/**
 * Every signed-in page's one place for a reached plan ceiling (inner#1040 §4.3): the prompt that says which ceiling
 * and what can be done, and the membership panel, both over the page and whatever form is open on it.
 *
 * The panel also opens from `?panel=membership`: where the prepaid expiry reminder and the automatic charge reminder
 * lead, from the bell and the mail (inner#2158, inner#1058). The parameter is taken off once read, so a refresh does
 * not reopen it. What a membership checkout came to is reported here too, on whichever page it was started from.
 * @returns The prompt and the panel.
 */
export default function TierLimitHost(): React.JSX.Element {
  const t = useTranslation();
  const prompt = useTierLimitPrompt((s) => s.prompt);
  const panelOpen = useMembershipPanel((s) => s.open);
  const [params, setParams] = useSearchParams();
  useMembershipCheckoutReturn();
  React.useEffect(keepTypingUnderInterruption, []);
  // The prompt can come up while the user types, and the panel after it: the caret goes back to where it was. One that
  // comes up over the open panel, for a file refused only now, leaves it to the dialog, which goes back to the panel.
  const returnFocus = useReturnFocus(prompt !== null || panelOpen);

  const fromAddress = params.get(MEMBERSHIP_PANEL_PARAM) === 'membership';
  React.useEffect(() => {
    if (!fromAddress) return;
    setPanel(true);
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.delete(MEMBERSHIP_PANEL_PARAM);
      return next;
    }, { replace: true });
  }, [fromAddress, setParams]);

  // What the prompt last said stays drawn while it fades out.
  const [shown, setShown] = React.useState<TierLimitPrompt | null>(prompt);
  if (prompt !== null && prompt !== shown) setShown(prompt);
  const onOpenChange = React.useCallback((open: boolean): void => { if (!open) closePrompt(); }, []);
  const words = shown === null ? null : tierLimitWords(shown, t);
  const remedy = shown?.reached.remedy ?? 'none';
  const steps = remedy === 'upgrade' || remedy === 'contact';
  return (
    <>
      <Dialog open={prompt !== null} onOpenChange={onOpenChange}>
        <DialogContent {...INTERRUPTS} className='max-w-[420px]' data-testid='tier-limit-dialog' onCloseAutoFocus={panelOpen ? undefined : returnFocus}>
          <DialogHeader>
            <DialogTitle>{words?.title}</DialogTitle>
          </DialogHeader>
          <DialogBody className='pt-0'>
            <DialogDescription className='text-pretty'>{words?.body}</DialogDescription>
          </DialogBody>
          <DialogFooter>
            <Button type='button' variant={steps ? 'outline' : 'default'} onClick={closePrompt}>
              {steps ? t('membership.close') : t('membership.limit.gotIt')}
            </Button>
            <TierLimitAction remedy={remedy} onPress={closePrompt} />
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <MembershipPanel open={panelOpen} onOpenChange={setPanel} onCloseAutoFocus={returnFocus} />
    </>
  );
}
