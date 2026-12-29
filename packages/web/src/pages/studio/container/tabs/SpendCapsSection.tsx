// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getLocale, SPEND_LIMIT_MAX_CREDITS } from '@breatic/shared';

import { formatDecimal } from '@web/lib/format-decimal';
import { Badge } from '@web/components/ui/badge';
import { Button } from '@web/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@web/components/ui/dialog';
import { Input } from '@web/components/ui/input';
import { Progress } from '@web/components/ui/progress';
import { Skeleton } from '@web/components/ui/skeleton';
import { RadioGroup, RadioGroupItem } from '@web/components/ui/radio-group';
import {
  fetchSpendLimits,
  removeMemberSpendLimit,
  saveMemberSpendLimit,
  saveSpendLimits,
  spendLimitsQueryKey,
  type SpendLimitMember,
} from '@web/data/api/spend-limits';
import { serverMessage } from '@web/data/api/server-message';
import { ApiException } from '@web/data/api/types';
import { usersApi } from '@web/data/api/users';
import { useTranslation } from '@web/i18n/use-translation';
import { formatCreditAmount, formatCreditColumnAmount } from '@web/lib/format-credit-amount';
import { parseAmount } from '@web/lib/parse-decimal';
import { shownNumber, typedNumber, type TypedNumber } from '@web/lib/typed-number';
import { withNames } from '@web/lib/slotted-text';
import { toast } from '@web/lib/toast';
import { useCurrentUserStore } from '@web/stores/current-user';
import { latestRead } from '@web/lib/latest-read';
import { cn } from '@web/lib/utils';
import { TabCard } from '@web/pages/studio/container/tabs/TabCard';
import { LoadFailed } from '@web/ui/LoadFailed';
import { PersonName } from '@web/ui/PersonName';

/** A limit as the admin edits it: none, or an amount still being typed. */
type Draft = { kind: 'none' } | { kind: 'amount' } & TypedNumber;

/**
 * The draft a stored limit opens as.
 * @param value - The stored limit, or null for none.
 * @returns The draft.
 */
function draftOf(value: string | null): Draft {
  return value === null ? { kind: 'none' } : { kind: 'amount', ...typedNumber(formatDecimal(Number(value), 2)) };
}

/**
 * The amount a draft sends, or undefined while it is not a usable number.
 * @param draft - The draft.
 * @returns The credits, null for none, undefined when unusable.
 */
function valueOf(draft: Draft): number | null | undefined {
  if (draft.kind === 'none') return null;
  // At most two decimals, the cents a limit is kept in, so what is saved is
  // what the box shows.
  const credits = parseAmount(draft.text, draft.locale);
  return credits !== null && credits <= SPEND_LIMIT_MAX_CREDITS ? credits : undefined;
}

/**
 * One limit: none, or an amount per month.
 * @param props - The limit.
 * @param props.label - What it limits.
 * @param props.hint - How it applies.
 * @param props.draft - Its draft.
 * @param props.onChange - Takes the next draft.
 * @returns The control.
 */
function CapInput({ label, hint, draft, onChange }: { label: string; hint: string; draft: Draft; onChange: (next: Draft) => void }): React.JSX.Element {
  const t = useTranslation();
  const id = React.useId();
  const amount = draft.kind === 'amount' ? shownNumber(draft, parseAmount) : '';
  return (
    <div className='flex flex-col gap-2'>
      <div className='text-sm font-medium'>{label}</div>
      <div className='text-xs text-muted-foreground'>{hint}</div>
      <RadioGroup
        value={draft.kind}
        onValueChange={(kind) => onChange(kind === 'none' ? { kind: 'none' } : { kind: 'amount', ...typedNumber(amount === '' ? '0' : amount) })}
        className='gap-2'
        aria-label={label}
      >
        <label htmlFor={`${id}-none`} className='flex items-center gap-1.5 text-sm'>
          <RadioGroupItem id={`${id}-none`} value='none' />
          {t('studio.container.credits.spendCap.unlimited')}
        </label>
        <label htmlFor={`${id}-amount`} className='flex items-center gap-1.5 text-sm'>
          <RadioGroupItem id={`${id}-amount`} value='amount' />
          {t('studio.container.credits.spendCap.perMonth')}
          <Input
            value={amount}
            inputMode='decimal'
            autoComplete='off'
            disabled={draft.kind !== 'amount'}
            aria-label={label}
            onChange={(event) => onChange({ kind: 'amount', ...typedNumber(event.target.value) })}
            className='h-7 w-24 text-sm tabular-nums'
          />
          {t('studio.container.credits.unit')}
        </label>
      </RadioGroup>
    </div>
  );
}

/**
 * The limit in force, in words: none, zero, or an amount.
 * @param value - The limit, or null for none.
 * @param t - The translate function.
 * @returns The words.
 */
function limitText(value: string | null, t: ReturnType<typeof useTranslation>): string {
  if (value === null) return t('studio.container.credits.spendCap.unlimited');
  if (Number(value) === 0) return t('studio.container.credits.spendCap.zero');
  return t('studio.container.credits.spendCap.amount', { amount: formatCreditAmount(value) });
}

/**
 * A team Studio's monthly spend limits on its credits tab (inner#1968, design
 * 3.10): the Studio's total against what was spent this month, the per-person
 * default, when they reset, and everyone who can spend here with what they
 * spent and the limit in force; each is changed in a dialog of its own. Only the admin reads it; the server's 403 for
 * anyone else, and its 404 for a personal Studio or a deployment that charges
 * no credits, leave the section out.
 * @param props - The Studio.
 * @param props.slug - The Studio's slug.
 * @returns The section, or nothing for anyone but a team Studio's admin.
 */
export function SpendCapsSection({ slug }: { slug: string }): React.JSX.Element | null {
  const t = useTranslation();
  const query = useQuery({ queryKey: spendLimitsQueryKey(slug), queryFn: () => fetchSpendLimits(slug), staleTime: 0, retry: false });
  const [editing, setEditing] = React.useState<SpendLimitMember | 'studio' | null>(null);
  // While a dialog is open what it was opened on stays: what an admin is typing is not taken away.
  const { data: view, failed } = editing === null ? latestRead(query) : { data: query.data, failed: false };
  const ids = React.useMemo(() => view?.members.map((member) => member.userId) ?? [], [view]);
  const people = useQuery({
    queryKey: ['users-by-ids', ...ids],
    queryFn: () => usersApi.getByIds(ids),
    enabled: ids.length > 0,
    retry: false,
  }).data;
  const personOf = React.useMemo(() => new Map((people ?? []).map((person) => [person.id, person])), [people]);
  const selfId = useCurrentUserStore((state) => state.user?.id);
  const close = React.useCallback((): void => setEditing(null), []);
  const { refetch } = query;
  const [retried, setRetried] = React.useState(false);
  const retry = React.useCallback((): void => {
    setRetried(true);
    void refetch();
  }, [refetch]);

  if (view === undefined) {
    // A personal Studio or a deployment that charges no credits (404), or a user who is not its admin (403), has no such section; any other failure says so.
    const absent = query.error instanceof ApiException && (query.error.status === 403 || query.error.status === 404);
    if (absent) return null;
    // Whether there is a section at all is not known before the first answer; after a failure there is one to wait for.
    if (!failed) return retried ? <Skeleton data-testid='studio-spend-caps-loading' className='h-40 w-full' /> : null;
    return <LoadFailed testId='studio-spend-caps-error' message={t('studio.container.credits.spendCap.loadError')} onRetry={retry} />;
  }
  const resetsAt = new Date(view.nextResetAt).toLocaleString(getLocale(), { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const total = view.studioMonthly;
  const capped = total !== null && Number(view.studioSpent) >= Number(total);

  return (
    <TabCard
      testId='studio-spend-caps'
      title={t('studio.container.credits.spendCap.title')}
      note={t('studio.container.credits.spendCap.resetsAt', { time: resetsAt })}
      action={<Button variant='outline' onClick={() => setEditing('studio')}>{t('studio.container.credits.spendCap.edit')}</Button>}
    >
      <div className='mb-4 grid grid-cols-2 gap-6 text-sm'>
        <div>
          <p className='text-xs text-muted-foreground'>{t('studio.container.credits.spendCap.studioMonthly')}</p>
          <p className={cn('mt-0.5 tabular-nums', capped && 'text-status-error')}>
            {total === null
              ? t('studio.container.credits.spendCap.spentNoLimit', { spent: formatCreditAmount(view.studioSpent) })
              : t('studio.container.credits.spendCap.spentOfLimit', { spent: formatCreditAmount(view.studioSpent), limit: formatCreditAmount(total) })}
          </p>
          {total === null ? null : (
            <Progress
              className='mt-2'
              value={capped ? 100 : (Number(view.studioSpent) / Number(total)) * 100}
              indicatorClassName={capped ? 'bg-status-error' : 'bg-muted-foreground'}
            />
          )}
        </div>
        <div>
          <p className='text-xs text-muted-foreground'>{t('studio.container.credits.spendCap.memberDefault')}</p>
          <p className='mt-0.5 tabular-nums'>{limitText(view.memberDefault, t)}</p>
        </div>
      </div>
      <table className='w-full table-fixed text-start text-sm'>
        <thead className='text-xs text-muted-foreground'>
          <tr>
            <th className='pb-2 font-medium'>{t('studio.container.credits.spendCap.colMember')}</th>
            <th className='w-28 pb-2 text-end font-medium'>{t('studio.container.credits.spendCap.colSpent')}</th>
            <th className='w-56 pb-2 ps-6 font-medium'>{t('studio.container.credits.spendCap.colEffective')}</th>
            <th className='w-32 pb-2' />
          </tr>
        </thead>
        <tbody>
          {view.members.map((member) => {
            const former = member.relation === 'former';
            const atCap = !former && member.effective !== null && Number(member.spent) >= Number(member.effective);
            const person = personOf.get(member.userId);
            return (
              <tr key={member.userId} className={cn('border-t border-border', former && 'text-muted-foreground')}>
                <td className='py-2 pe-3'>
                  <PersonName name={person?.name ?? null} avatarUrl={person?.avatarUrl ?? null}>
                    {member.userId === selfId ? <span className='shrink-0 text-xs text-muted-foreground'>{t('members.modal.isMe')}</span> : null}
                    {member.relation === 'studio_member' ? null : (
                      <Badge variant='secondary' className='shrink-0 px-1.5 py-0 text-2xs leading-5 font-normal text-muted-foreground'>
                        {t(former ? 'usage.former' : 'studio.container.credits.spendCap.relationProjectCollaborator')}
                      </Badge>
                    )}
                  </PersonName>
                </td>
                <td className='text-end tabular-nums'>{formatCreditColumnAmount(member.spent)}</td>
                <td className='ps-6'>
                  {former ? '—' : (
                    <span className='flex flex-wrap items-center gap-x-1.5 tabular-nums'>
                      {limitText(member.effective, t)}
                      {member.override === null ? null : <span className='text-xs text-muted-foreground'>{t('studio.container.credits.spendCap.sourceOverride')}</span>}
                      {atCap ? <Badge variant='destructive' className='shrink-0 whitespace-nowrap'>{t('studio.container.credits.spendCap.atCap')}</Badge> : null}
                    </span>
                  )}
                </td>
                <td className='text-end'>
                  {former ? null : <Button size='compact' variant='outline' onClick={() => setEditing(member)}>{t('studio.container.credits.spendCap.override')}</Button>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {editing === null ? null : editing === 'studio' ? (
        <StudioLimitsDialog slug={slug} studioMonthly={view.studioMonthly} memberDefault={view.memberDefault} onClose={close} />
      ) : (
        <OverrideDialog
          slug={slug}
          member={editing}
          name={personOf.get(editing.userId)?.name ?? '—'}
          fallback={limitText(view.memberDefault, t)}
          onClose={close}
        />
      )}
    </TabCard>
  );
}

/**
 * Set the Studio's monthly total and the per-person default.
 * @param props - The two limits.
 * @param props.slug - The Studio.
 * @param props.studioMonthly - Its stored total, or null for none.
 * @param props.memberDefault - The stored default, or null for none.
 * @param props.onClose - Closes the dialog.
 * @returns The dialog.
 */
function StudioLimitsDialog({ slug, studioMonthly, memberDefault, onClose }: { slug: string; studioMonthly: string | null; memberDefault: string | null; onClose: () => void }): React.JSX.Element {
  const t = useTranslation();
  const queryClient = useQueryClient();
  const [studioDraft, setStudioDraft] = React.useState<Draft>(() => draftOf(studioMonthly));
  const [memberDraft, setMemberDraft] = React.useState<Draft>(() => draftOf(memberDefault));
  const [saving, setSaving] = React.useState(false);
  const saveFailed = t('studio.container.credits.spendCap.saveFailed');
  const savedLine = t('studio.container.credits.spendCap.saved');
  const invalidLine = t('studio.container.credits.spendCap.invalidAmount', { max: formatCreditAmount(SPEND_LIMIT_MAX_CREDITS) });
  const studioValue = valueOf(studioDraft);
  const memberValue = valueOf(memberDraft);
  const invalid = studioValue === undefined || memberValue === undefined;
  // Changed by value: "100.0" for a stored 100 is no change; an unusable entry is one.
  /**
   * A stored limit as the number a draft is compared with.
   * @param value - The stored limit, or null for none.
   * @returns The number, or null.
   */
  const stored = (value: string | null): number | null => (value === null ? null : Number(value));
  const dirty = studioValue !== stored(studioMonthly) || memberValue !== stored(memberDefault);
  const save = React.useCallback(async (): Promise<void> => {
    if (studioValue === undefined || memberValue === undefined) {
      toast.warning(invalidLine);
      return;
    }
    setSaving(true);
    try {
      await saveSpendLimits(slug, { studioMonthly: studioValue, memberDefault: memberValue });
      await queryClient.invalidateQueries({ queryKey: spendLimitsQueryKey(slug) });
      toast.success(savedLine);
      onClose();
    } catch (err) {
      toast.error(serverMessage(err, saveFailed));
    } finally {
      setSaving(false);
    }
  }, [slug, studioValue, memberValue, queryClient, savedLine, saveFailed, invalidLine, onClose]);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader><DialogTitle>{t('studio.container.credits.spendCap.title')}</DialogTitle></DialogHeader>
        <DialogBody className='gap-5'>
          <CapInput label={t('studio.container.credits.spendCap.studioMonthly')} hint={t('studio.container.credits.spendCap.studioMonthlyHint')} draft={studioDraft} onChange={setStudioDraft} />
          <CapInput label={t('studio.container.credits.spendCap.memberDefault')} hint={t('studio.container.credits.spendCap.memberDefaultHint')} draft={memberDraft} onChange={setMemberDraft} />
        </DialogBody>
        <DialogFooter>
          <Button variant='outline' onClick={onClose}>{t('common.cancel')}</Button>
          <Button disabled={!dirty} aria-disabled={invalid || undefined} loading={saving} onClick={() => void save()}>{t('studio.container.credits.spendCap.save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What one person's own limit is set to in the dialog. */
type OverrideMode = 'default' | 'amount' | 'none' | 'zero';

/**
 * Set one person's own monthly limit: an amount, none, or zero.
 * @param props - The person.
 * @param props.slug - The Studio.
 * @param props.member - Their row.
 * @param props.name - Their name.
 * @param props.fallback - The per-person default in words, which this overrides.
 * @param props.onClose - Closes the dialog.
 * @returns The dialog.
 */
function OverrideDialog({ slug, member, name, fallback, onClose }: { slug: string; member: SpendLimitMember; name: string; fallback: string; onClose: () => void }): React.JSX.Element {
  const t = useTranslation();
  const queryClient = useQueryClient();
  const id = React.useId();
  const start = member.effective;
  const own = member.override === null ? null : member.override.monthlyCredits;
  const [mode, setMode] = React.useState<OverrideMode>(member.override === null ? 'default' : own === null ? 'none' : Number(own) === 0 ? 'zero' : 'amount');
  const [typed, setTyped] = React.useState(() => typedNumber(start !== null && Number(start) > 0 ? formatDecimal(Number(start), 2) : ''));
  const [saving, setSaving] = React.useState(false);
  const amount = valueOf({ kind: 'amount', ...typed });
  const credits = mode === 'default' ? null : mode === 'none' ? null : mode === 'zero' ? 0 : amount;
  const saveFailed = t('studio.container.credits.spendCap.saveFailed');
  const invalidLine = t('studio.container.credits.spendCap.invalidAmount', { max: formatCreditAmount(SPEND_LIMIT_MAX_CREDITS) });
  const save = React.useCallback(async (): Promise<void> => {
    if (credits === undefined) {
      toast.warning(invalidLine);
      return;
    }
    // A person already on the default has nothing to remove.
    if (mode === 'default' && member.override === null) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      await (mode === 'default' ? removeMemberSpendLimit(slug, member.userId) : saveMemberSpendLimit(slug, member.userId, credits));
      await queryClient.invalidateQueries({ queryKey: spendLimitsQueryKey(slug) });
      onClose();
    } catch (err) {
      toast.error(serverMessage(err, saveFailed));
    } finally {
      setSaving(false);
    }
  }, [credits, mode, slug, member.userId, member.override, queryClient, onClose, saveFailed, invalidLine]);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{withNames(t, 'studio.container.credits.spendCap.overrideTitle', { name })}</DialogTitle>
          <DialogDescription>{t('studio.container.credits.spendCap.overrideHint', { fallback })}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <RadioGroup value={mode} onValueChange={(next) => setMode(next as OverrideMode)} className='gap-2'>
            <label htmlFor={`${id}-default`} className='flex items-center gap-1.5 text-sm'>
              <RadioGroupItem id={`${id}-default`} value='default' />
              {t('studio.container.credits.spendCap.useDefault', { fallback })}
            </label>
            <label htmlFor={`${id}-amount`} className='flex items-center gap-1.5 text-sm'>
              <RadioGroupItem id={`${id}-amount`} value='amount' />
              {t('studio.container.credits.spendCap.perMonth')}
              <Input
                value={shownNumber(typed, parseAmount)}
                inputMode='decimal'
                autoComplete='off'
                disabled={mode !== 'amount'}
                aria-label={t('studio.container.credits.spendCap.perMonth')}
                onChange={(event) => setTyped(typedNumber(event.target.value))}
                className='h-7 w-24 text-sm tabular-nums'
              />
              {t('studio.container.credits.unit')}
            </label>
            <label htmlFor={`${id}-none`} className='flex items-center gap-1.5 text-sm'>
              <RadioGroupItem id={`${id}-none`} value='none' />
              {t('studio.container.credits.spendCap.unlimited')}
            </label>
            <label htmlFor={`${id}-zero`} className='flex items-center gap-1.5 text-sm'>
              <RadioGroupItem id={`${id}-zero`} value='zero' />
              {t('studio.container.credits.spendCap.zero')}
            </label>
          </RadioGroup>
        </DialogBody>
        <DialogFooter>
          <Button variant='outline' onClick={onClose}>{t('common.cancel')}</Button>
          <Button aria-disabled={credits === undefined || undefined} loading={saving} onClick={() => void save()}>{t('studio.container.credits.spendCap.save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
