// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The record a prompt paragraph keeps of the template style it holds
 * (inner#2196): which template, set, style and part, and whether the user
 * has changed its words since. It lives in the paragraph's `templateStyle`
 * attribute, written by the template menu, an Agent proposal and collab's
 * load-time upgrade, and read on every use: a value of any other shape reads
 * as no record.
 */
import { GENERATION_TEMPLATES, templateStylesOf, type TemplateStyleIdentity } from '@breatic/shared';

/** The paragraph attribute the record lives in. */
export const TEMPLATE_STYLE_ATTR = 'templateStyle';

/** A paragraph's style record. */
export interface TemplateStyleRecord extends TemplateStyleIdentity {
  /** Whether the user has changed the style's words since it was picked. */
  edited: boolean;
}

/**
 * A stored value read as a style record, checked against the registry.
 * @param value - The attribute's value.
 * @returns The record, or null when the value names no style a template node takes.
 * @throws {never} Never.
 */
export function readTemplateStyle(value: unknown): TemplateStyleRecord | null {
  if (value === null || typeof value !== 'object') return null;
  const { template, set, style, part, edited } = value as Record<string, unknown>;
  if (typeof template !== 'string' || typeof set !== 'string' || typeof style !== 'string' || typeof part !== 'string' || typeof edited !== 'boolean') return null;
  const found = GENERATION_TEMPLATES.find((one) => one.id === template);
  const styles = found === undefined ? undefined : templateStylesOf(found);
  if (found === undefined || styles?.id !== set || !styles.styles.some((one) => one.id === style)) return null;
  if (!found.nodes.some((node) => node.role === 'generate' && node.styleWords === part)) return null;
  return { template, set, style, part, edited };
}
