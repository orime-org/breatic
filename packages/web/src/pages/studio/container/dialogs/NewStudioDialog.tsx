// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { FieldError } from '@web/components/FieldError';
import { Button } from '@web/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@web/components/ui/dialog';
import { Input } from '@web/components/ui/input';
import { Label } from '@web/components/ui/label';
import { ApiException } from '@web/data/api/types';
import { isTierLimitRefusal } from '@web/data/tier-limit/tier-limit-prompt';
import { useTranslation } from '@web/i18n/use-translation';
import { SlugField } from '@web/pages/studio/container/dialogs/SlugField';
import { STUDIO_SLUG_BOUNDS } from '@web/pages/studio/container/dialogs/slug-util';
import { useCreateStudio } from '@web/pages/studio/container/dialogs/use-create-studio';
import {
  slugFieldShowsConflict,
  useSlugAvailability,
  useSlugFieldShown,
} from '@web/pages/studio/container/dialogs/use-slug-availability';
import { useWaitForSlugCheck } from '@web/pages/studio/container/dialogs/use-wait-for-slug-check';

interface NewStudioDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * The create-team-studio dialog (rail segment ③ / spec §3.12). Two independent
 * hand-typed fields — display name + globally-unique slug (option C) — with the
 * slug checked live (debounced) via `useSlugAvailability`: the SlugField shows
 * checking / available / format / length / reserved / taken as you type. Create
 * stays pressable (inner#1652): a press names every field in the way under it,
 * and one that beats the slug check waits for it. On submit `useCreateStudio`
 * creates the studio, refreshes the rail list and navigates into it; a server
 * error (taken slug lost a race, rate limit) surfaces inline, and a full plan is
 * told by the plan prompt.
 * The personal/team type radio and the synchronous `takenSlugs` set the old stub
 * carried are gone: a personal studio is created at registration, never here,
 * and global uniqueness can only be a server check, not a client-side set.
 * @param props the open state + change handler.
 * @param props.open whether the dialog is open.
 * @param props.onOpenChange called when the open state should change.
 * @returns the create-studio dialog.
 */
export function NewStudioDialog({
  open,
  onOpenChange,
}: NewStudioDialogProps): React.JSX.Element {
  const t = useTranslation();
  const [name, setName] = React.useState('');
  const [slug, setSlug] = React.useState('');
  const [formError, setFormError] = React.useState<string | null>(null);
  const [nameError, setNameError] = React.useState<string | null>(null);
  const [slugError, setSlugError] = React.useState<string | null>(null);
  const availability = useSlugAvailability(slug);
  const createStudio = useCreateStudio();
  const queryClient = useQueryClient();
  const fieldShows = useSlugFieldShown(open, slug);

  /** Clear the form back to empty (on close). */
  const reset = (): void => {
    setName('');
    setSlug('');
    setFormError(null);
    setNameError(null);
    setSlugError(null);
  };

  /**
   * Propagate the open change, resetting the form when closing.
   * @param next the next open value.
   */
  const handleOpenChange = (next: boolean): void => {
    onOpenChange(next);
    if (!next) {
      reset();
    }
  };

  /**
   * Put a refused create where the user will look for it: a slug taken in
   * the meantime on the slug line while the dialog is open, anything else
   * under the form.
   * @param err - What the create threw.
   * @param submitted - The trimmed slug that was submitted.
   */
  const reportCreateError = async (
    err: unknown,
    submitted: string,
  ): Promise<void> => {
    // The prompt over this dialog tells it; what was typed stays.
    if (isTierLimitRefusal(err)) return;
    if (
      await slugFieldShowsConflict(queryClient, err, submitted, () =>
        fieldShows(submitted),
      )
    ) {
      return;
    }
    setFormError(
      err instanceof ApiException
        ? err.message
        : t('studio.container.dialog.createStudioError'),
    );
  };

  /**
   * Create the studio from what is on screen, or say under each field what is
   * in the way and focus the first. Runs again once a check it waited on
   * settles.
   */
  const attempt = (): void => {
    setFormError(null);
    const trimmedName = name.trim();
    const trimmedSlug = slug.trim();
    const nameBad = trimmedName === '';
    setNameError(nameBad ? t('studio.container.dialog.nameRequired') : null);
    setSlugError(trimmedSlug === '' ? t('studio.container.dialog.slugRequired') : null);
    const slugBad = trimmedSlug === '' || availability.state === 'invalid';
    if (nameBad || slugBad) {
      document.getElementById(nameBad ? 'new-studio-name' : 'new-studio-slug')?.focus();
      return;
    }
    if (availability.state === 'checking') {
      wait.start();
      return;
    }
    createStudio.mutate(
      { name: trimmedName, slug: trimmedSlug },
      {
        onSuccess: () => handleOpenChange(false),
        onError: (err) => {
          void reportCreateError(err, trimmedSlug);
        },
      },
    );
  };
  const wait = useWaitForSlugCheck(availability, slug, open, attempt);

  /**
   * Press of Create.
   * @param event the form submit event.
   */
  const submit = (event: React.FormEvent): void => {
    event.preventDefault();
    attempt();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent data-testid='new-studio-dialog' aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('studio.container.dialog.newStudioTitle')}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} noValidate>
          <DialogBody className='flex flex-col gap-4'>
            <div className='flex flex-col gap-1.5'>
              <Label htmlFor='new-studio-name'>
                {t('studio.container.dialog.nameLabel')}
              </Label>
              <Input
                id='new-studio-name'
                autoComplete='off'
                placeholder={t('studio.container.dialog.namePlaceholderStudio')}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setNameError(null);
                }}
                readOnly={createStudio.isPending}
                aria-invalid={nameError !== null}
                aria-describedby={nameError !== null ? 'new-studio-name-error' : undefined}
              />
              {nameError !== null ? (
                <FieldError id='new-studio-name-error' className='text-xs'>{nameError}</FieldError>
              ) : null}
            </div>
            <SlugField
              id='new-studio-slug'
              label={t('studio.container.dialog.slugLabel')}
              placeholder={t('studio.container.dialog.slugPlaceholderStudio')}
              value={slug}
              onChange={(next) => {
                setSlug(next);
                setSlugError(null);
              }}
              readOnly={createStudio.isPending}
              check={availability}
              error={slugError}
              bounds={STUDIO_SLUG_BOUNDS}
              helper={t('studio.container.dialog.slugHelperStudio', STUDIO_SLUG_BOUNDS)}
            />
            {formError ? (
              <p className='text-xs text-status-error-foreground' role='alert'>
                {formError}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button
              type='button'
              variant='outline'
              onClick={() => handleOpenChange(false)}
            >
              {t('studio.container.dialog.cancel')}
            </Button>
            <Button type='submit' loading={createStudio.isPending || wait.waiting}>
              {t('studio.container.dialog.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
