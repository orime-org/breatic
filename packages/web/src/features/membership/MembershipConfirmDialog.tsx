// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { Button } from '@web/components/ui/button';
import { Checkbox } from '@web/components/ui/checkbox';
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
import { withEmphasis } from '@web/lib/emphasis';

/** What the two sentences a membership is agreed to are called in the page. */
type ConsentName = 'start' | 'renew';

/** What the confirmation shows and reports. */
interface MembershipConfirmDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** What is being bought. */
  title: string;
  /** The choices the purchase still has, above what it states. */
  options?: React.ReactNode;
  /** What the purchase states. */
  children: React.ReactNode;
  /** The sentences to agree to, each with a box of its own; `**` marks bold. Empty while there is nothing to agree to yet. */
  consents: ReadonlyArray<{ readonly name: ConsentName; readonly text: string }>;
  /** What is being agreed to: a new one clears every box. */
  consentKey: unknown;
  /** The words on the pay button. */
  payLabel: string;
  /** Whether the purchase is on its way. */
  working: boolean;
  /** Whether money may be being taken this moment: the dialog cannot be left meanwhile. */
  charging?: boolean;
  /** Called on pay, with every box ticked. */
  onConfirm: () => void;
  /** Called when the dialog closes itself. */
  onOpenChange: (open: boolean) => void;
}

/**
 * The step between choosing a membership and paying for it (inner#1058): what
 * the purchase states, then each sentence agreed to behind a box of its own,
 * as the credit pack confirmation does (`BuyConfirmDialog.tsx`). It cannot be
 * left while money may be being taken, and takes no press while it fades out.
 * @param props - The purchase, the sentences and the callbacks.
 * @returns The dialog.
 */
export function MembershipConfirmDialog(props: MembershipConfirmDialogProps): React.JSX.Element {
  const { open, charging = false, onOpenChange } = props;
  const changeOpen = React.useCallback(
    (next: boolean) => {
      if (!charging) onOpenChange(next);
    },
    [charging, onOpenChange],
  );

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className='sm:max-w-md' inert={!open}>
        <ConfirmContent {...props} onOpenChange={changeOpen} />
      </DialogContent>
    </Dialog>
  );
}

/**
 * What the open dialog holds. The boxes start unticked, and paying waits for
 * all of them. Closed, it is not drawn again: the dialog fades out after the
 * purchase is gone from the panel, showing what it showed.
 * @param props - What the dialog was given.
 * @param props.title - What is being bought.
 * @param props.options - The choices the purchase still has.
 * @param props.children - What the purchase states.
 * @param props.consents - The sentences to agree to.
 * @param props.consentKey - What is being agreed to.
 * @param props.payLabel - The words on the pay button.
 * @param props.working - Whether the purchase is on its way.
 * @param props.charging - Whether money may be being taken this moment.
 * @param props.onConfirm - Called on pay, with every box ticked.
 * @param props.onOpenChange - Called to close the dialog.
 * @returns The dialog's content.
 */
const ConfirmContent = React.memo(function ConfirmContent({
  title,
  options,
  children,
  consents,
  consentKey,
  payLabel,
  working,
  charging = false,
  onConfirm,
  onOpenChange,
}: MembershipConfirmDialogProps): React.JSX.Element {
  const t = useTranslation();
  const [ticked, setTicked] = React.useState<readonly ConsentName[]>([]);

  React.useEffect(() => {
    setTicked([]);
  }, [consentKey]);

  const cancel = React.useCallback(() => {
    onOpenChange(false);
  }, [onOpenChange]);

  const agreed = consents.length > 0 && consents.every(({ name }) => ticked.includes(name));

  return (
    <>
      <DialogHeader hideClose={charging}>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      <DialogBody className='gap-4 [word-break:auto-phrase] [&:lang(ko)]:break-keep'>
        {options}
        <DialogDescription asChild>
          <div className='flex flex-col gap-4 text-sm'>{children}</div>
        </DialogDescription>
        {consents.length === 0 ? null : (
          <div className='flex flex-col gap-3'>
            {consents.map(({ name, text }) => (
              <label key={name} className='flex items-start gap-2 text-sm'>
                <Checkbox
                  data-testid={`membership-consent-${name}`}
                  checked={ticked.includes(name)}
                  // What is being paid for stays what was agreed to.
                  disabled={working}
                  onCheckedChange={(next) => {
                    setTicked((names) => (next === true ? [...names, name] : names.filter((other) => other !== name)));
                  }}
                />
                <span className={working ? 'opacity-50' : undefined}>{withEmphasis(text)}</span>
              </label>
            ))}
          </div>
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant='outline' disabled={charging} onClick={cancel}>
          {t('common.cancel')}
        </Button>
        {/* Wide enough for a prepaid term's amount over either period, so
          choosing the other period leaves both buttons where they are. */}
        <Button
          data-testid='membership-pay'
          className='min-w-36'
          disabled={!agreed || working}
          loading={working}
          onClick={onConfirm}
        >
          {payLabel}
        </Button>
      </DialogFooter>
    </>
  );
}, (_shown, next) => !next.open);
