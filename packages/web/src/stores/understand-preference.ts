// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The understand panel's prompts (inner#2234), one per kind of media.
 *
 * One set for the whole page, until it reloads: a user who asks the same
 * thing of several pictures writes it once, in whichever canvas they are.
 * A kind with no entry is untouched, so its box shows the default prompt in
 * the current language; an empty text is a box the user cleared.
 */

import { create } from 'zustand';

/** The kinds of media a prompt is held for. */
type MediaKind = 'image' | 'video' | 'audio';

interface UnderstandPreference {
  /** What the user wrote for each kind they touched. */
  prompts: Partial<Record<MediaKind, string>>;
  /** Hold what the box of one kind shows. */
  setPrompt: (kind: MediaKind, prompt: string) => void;
}

export const useUnderstandPreference = create<UnderstandPreference>((set) => ({
  prompts: {},
  setPrompt: (kind, prompt) => set((s) => ({ prompts: { ...s.prompts, [kind]: prompt } })),
}));
