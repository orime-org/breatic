// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

/** Whether the user may edit what the region shows; undefined outside any such region. */
const EditRightContext = React.createContext<boolean | undefined>(undefined);

/** Marks a region whose content the user may or may not edit (inner#2291 design 7.2). */
export const EditRightProvider = EditRightContext.Provider;
