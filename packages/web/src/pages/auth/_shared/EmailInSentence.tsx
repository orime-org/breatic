// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { useTranslation } from '@web/i18n/use-translation';
import { renderSlottedText, slotMarker } from '@web/lib/slotted-text';

/**
 * A sentence with an email address in it, the address in bold and in one
 * piece wherever the language puts it.
 * @param root0 - component props
 * @param root0.message - the message's key, its address in `email`
 * @param root0.email - the address to set in bold
 * @returns the sentence with the address emphasised.
 */
export function EmailInSentence({ message, email }: { message: string; email: string }): React.JSX.Element {
  const t = useTranslation();
  return <>{renderSlottedText(t(message, { email: slotMarker('email') }), { email: <bdi className='font-medium text-foreground'>{email}</bdi> })}</>;
}
