// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import type { Check } from "#repo-lint/check";
import { agentRuleFiles } from "#repo-lint/checks/agent-rule-files";
import { aiSdkWarningsBridged } from "#repo-lint/checks/ai-sdk-warnings-bridged";
import { dependenciesDeclareWhatShips } from "#repo-lint/checks/dependencies-declare-what-ships";
import { eofNewline } from "#repo-lint/checks/eof-newline";
import { eslintRulesEnabled } from "#repo-lint/checks/eslint-rules-enabled";
import { everyDockerfileCopiesTheOverview } from "#repo-lint/checks/every-dockerfile-copies-the-overview";
import { fastCheckSetupLoaded } from "#repo-lint/checks/fast-check-setup-loaded";
import { i18nKeysNamespaced } from "#repo-lint/checks/i18n-keys-namespaced";
import { i18nNoDeadKeys } from "#repo-lint/checks/i18n-no-dead-keys";
import { i18nNoMissingKeys } from "#repo-lint/checks/i18n-no-missing-keys";
import { lintCoverage } from "#repo-lint/checks/lint-coverage";
import { migrationJournal } from "#repo-lint/checks/migration-journal";
import { migrationStyle } from "#repo-lint/checks/migration-style";
import { noAuthBypassResidue } from "#repo-lint/checks/no-auth-bypass-residue";
import { noBrandUsage } from "#repo-lint/checks/no-brand-usage";
import { noCjk } from "#repo-lint/checks/no-cjk";
import { noDisabledInvariant } from "#repo-lint/checks/no-disabled-invariant";
import { noFfmpegBindingDeps } from "#repo-lint/checks/no-ffmpeg-binding-deps";
import { noGplBlocknoteAddons } from "#repo-lint/checks/no-gpl-blocknote-addons";
import { noHardcodedSecrets } from "#repo-lint/checks/no-hardcoded-secrets";
import { noOverlayReference } from "#repo-lint/checks/no-overlay-reference";
import { noPrivateRepoPath } from "#repo-lint/checks/no-private-repo-path";
import { noBillingInProduct } from "#repo-lint/checks/no-billing-in-product";
import { noticeCoversDependencies } from "#repo-lint/checks/notice-covers-dependencies";
import { noticeTravelsWithTheBundle } from "#repo-lint/checks/notice-travels-with-the-bundle";
import { publicEditionOnly } from "#repo-lint/checks/public-edition-only";
import { noSilentSkip } from "#repo-lint/checks/no-silent-skip";
import { noSubagentResidue } from "#repo-lint/checks/no-subagent-residue";
import { translatedCatalogReadsInItsLanguage } from "#repo-lint/checks/translated-catalog-reads-in-its-language";
import { translatedCatalogUsesTheTermbase } from "#repo-lint/checks/translated-catalog-uses-the-termbase";
import { noPreviousLicenceHeader } from "#repo-lint/checks/no-previous-licence-header";
import { noTrojanSource } from "#repo-lint/checks/no-trojan-source";
import { noUpstreamFieldInCatalog } from "#repo-lint/checks/no-upstream-field-in-catalog";
import { noUnresolvedAliasInDist } from "#repo-lint/checks/no-unresolved-alias-in-dist";
import { serviceEntriesPresent } from "#repo-lint/checks/service-entries-present";
import { sharedDepsInCatalog } from "#repo-lint/checks/shared-deps-in-catalog";
import { storageKeyPrefixHtml } from "#repo-lint/checks/storage-key-prefix-html";
import { tokenValues } from "#repo-lint/checks/token-values";

/**
 * Every repository-wide check, run as one CI step.
 *
 * These are the invariants ESLint structurally cannot hold: they are about
 * files it never parses (SQL, YAML, shell, build output) or about the
 * repository itself rather than any one file's contents.
 */
export const CHECKS: readonly Check[] = [
  agentRuleFiles,
  aiSdkWarningsBridged,
  dependenciesDeclareWhatShips,
  eofNewline,
  eslintRulesEnabled,
  everyDockerfileCopiesTheOverview,
  fastCheckSetupLoaded,
  i18nKeysNamespaced,
  i18nNoDeadKeys,
  i18nNoMissingKeys,
  lintCoverage,
  migrationJournal,
  migrationStyle,
  noAuthBypassResidue,
  noBrandUsage,
  noCjk,
  noDisabledInvariant,
  noFfmpegBindingDeps,
  noGplBlocknoteAddons,
  noHardcodedSecrets,
  noOverlayReference,
  noPrivateRepoPath,
  noBillingInProduct,
  noticeCoversDependencies,
  noticeTravelsWithTheBundle,
  noSilentSkip,
  noSubagentResidue,
  translatedCatalogReadsInItsLanguage,
  translatedCatalogUsesTheTermbase,
  noPreviousLicenceHeader,
  noTrojanSource,
  noUpstreamFieldInCatalog,
  noUnresolvedAliasInDist,
  publicEditionOnly,
  serviceEntriesPresent,
  sharedDepsInCatalog,
  storageKeyPrefixHtml,
  tokenValues,
];
