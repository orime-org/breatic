// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import {
  Box,
  FileText,
  Globe,
  Image as ImageIcon,
  Music,
  Video,
} from 'lucide-react';

import { t } from '@breatic/shared';
import type { Modality } from '@web/data/yjs/node-view';

/** Lucide icon per content modality — shared by the placeholder + name header. */
export const MODALITY_ICONS: Record<Modality, typeof FileText> = {
  text: FileText,
  image: ImageIcon,
  audio: Music,
  video: Video,
  '3d': Box,
  web: Globe,
};

/** The catalog key of each modality's name, as the create-node menu shows it. */
const MODALITY_NAME_KEY: Record<Modality, string> = {
  text: 'canvas.handle.nodeText',
  image: 'canvas.handle.nodeImage',
  audio: 'canvas.handle.nodeAudio',
  video: 'canvas.handle.nodeVideo',
  '3d': 'canvas.handle.node3d',
  web: 'canvas.handle.nodeWeb',
};

/**
 * A modality's name in the interface language: the default name of a new node
 * of that kind (stored as data, so it stays in its creator's language) and the
 * name header's fallback when a node's name is blank (inner#2384).
 * @param modality - The node's modality.
 * @returns Its name.
 */
export function modalityName(modality: Modality): string {
  return t(MODALITY_NAME_KEY[modality]);
}
