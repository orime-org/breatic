// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { activeBorder } from "#rules/rules/active-border";
import { hoverPattern } from "#rules/rules/hover-pattern";
import { logicalDirection } from "#rules/rules/logical-direction";
import { mediaContainerOwnCodeOnly } from "#rules/rules/media-container-own-code-only";
import { noBorrowedProject } from "#rules/rules/no-borrowed-project";
import { noCollabAuthPrimitives } from "#rules/rules/no-collab-auth-primitives";
import { noCorsWildcardCredentials } from "#rules/rules/no-cors-wildcard-credentials";
import { noDeployedHost } from "#rules/rules/no-deployed-host";
import { noUpstreamLiteral } from "#rules/rules/no-upstream-literal";
import { noDrizzleTypeLeak } from "#rules/rules/no-drizzle-type-leak";
import { noHardcodedRequestTtl } from "#rules/rules/no-hardcoded-request-ttl";
import { noInlineScrollbar } from "#rules/rules/no-inline-scrollbar";
import { noFfmpegBindings } from "#rules/rules/no-ffmpeg-bindings";
import { noIoredisOutsideCore } from "#rules/rules/no-ioredis-outside-core";
import { noNakedFetch } from "#rules/rules/no-naked-fetch";
import { noLibraryEnvAccess } from "#rules/rules/no-library-env-access";
import { noLibraryLogger } from "#rules/rules/no-library-logger";
import { noLibraryProcessExit } from "#rules/rules/no-library-process-exit";
import { noMissingLicenseHeader } from "#rules/rules/no-missing-license-header";
import { noNativeRenderedUi } from "#rules/rules/no-native-rendered-ui";
import { noRawBodyParse } from "#rules/rules/no-raw-body-parse";
import { noUntranslatedErrorMessage } from "#rules/rules/no-untranslated-error-message";
import { noHandWrittenButtonSpinner } from "#rules/rules/no-hand-written-button-spinner";
import { noRawButton } from "#rules/rules/no-raw-button";
import { noParamAsString } from "#rules/rules/no-param-as-string";
import { noPostgresOutsideCore } from "#rules/rules/no-postgres-outside-core";
import { noRawDesignValues } from "#rules/rules/no-raw-design-values";
import { noRawHexColor } from "#rules/rules/no-raw-hex-color";
import { noRelativeImport } from "#rules/rules/no-relative-import";
import { noRuntimeTestSkip } from "#rules/rules/no-runtime-test-skip";
import { noSerialTests } from "#rules/rules/no-serial-tests";
import { noSyncInRequestPath } from "#rules/rules/no-sync-in-request-path";
import { declaredScenarioTags } from "#rules/rules/declared-scenario-tags";
import { noUntaggedPublicHost } from "#rules/rules/no-untagged-public-host";
import { docLinkResolves } from "#rules/rules/doc-link-resolves";
import { noRawSqlOutsideRepo } from "#rules/rules/no-raw-sql-outside-repo";
import { noYjsDocumentsOutsideRepo } from "#rules/rules/no-yjs-documents-outside-repo";
import { schemaTimestamps } from "#rules/rules/schema-timestamps";
import { onePxBorder } from "#rules/rules/one-px-border";
import { overlaySurface } from "#rules/rules/overlay-surface";
import { storageKeyPrefix } from "#rules/rules/storage-key-prefix";
import { serviceObservability } from "#rules/rules/service-observability";
import { singleToastEntry } from "#rules/rules/single-toast-entry";
import { singleTooltipProvider } from "#rules/rules/single-tooltip-provider";
import { testFileLocation } from "#rules/rules/test-file-location";
import { noHelperModuleHooks } from "#rules/rules/no-helper-module-hooks";
import { spaceDocWriteGateway } from "#rules/rules/space-doc-write-gateway";

/**
 * The repository's own ESLint plugin.
 *
 * One entry per repository invariant, each under its own rule id. Both the
 * root config and the web package's separate config import this same object,
 * so a rule cannot silently exist on one side and not the other — the two
 * configs previously restated shared rules by hand.
 */
export { FFMPEG_BINDING_WORDS } from "#rules/rules/no-ffmpeg-bindings";
export { upstreamLiteralOptions } from "#rules/upstream-literal-options";
export {
  DRIZZLE_WHERE_RULES,
  FUNCTION_FORMAT_PLUGINS,
  FUNCTION_FORMAT_RULES,
  RAW_SQL_OUTSIDE_REPO_IGNORES,
  SYNC_IN_REQUEST_PATH_IGNORES,
  backendConfig,
  type BackendConfigOptions,
} from "#rules/backend-config";
export { drizzlePlugin } from "#rules/drizzle-plugin";

export const breaticPlugin = {
  meta: { name: "@breatic/eslint-rules", version: "0.1.0" },
  rules: {
    "active-border": activeBorder,
    "hover-pattern": hoverPattern,
    "media-container-own-code-only": mediaContainerOwnCodeOnly,
    "logical-direction": logicalDirection,
    "no-borrowed-project": noBorrowedProject,
    "no-collab-auth-primitives": noCollabAuthPrimitives,
    "no-cors-wildcard-credentials": noCorsWildcardCredentials,
    "no-deployed-host": noDeployedHost,
    "no-upstream-literal": noUpstreamLiteral,
    "no-drizzle-type-leak": noDrizzleTypeLeak,
    "no-hardcoded-request-ttl": noHardcodedRequestTtl,
    "no-inline-scrollbar": noInlineScrollbar,
    "no-ffmpeg-bindings": noFfmpegBindings,
    "no-ioredis-outside-core": noIoredisOutsideCore,
    "no-naked-fetch": noNakedFetch,
    "no-library-env-access": noLibraryEnvAccess,
    "no-library-logger": noLibraryLogger,
    "no-library-process-exit": noLibraryProcessExit,
    "no-missing-license-header": noMissingLicenseHeader,
    "no-native-rendered-ui": noNativeRenderedUi,
    "no-raw-body-parse": noRawBodyParse,
    "no-untranslated-error-message": noUntranslatedErrorMessage,
    "no-hand-written-button-spinner": noHandWrittenButtonSpinner,
    "no-raw-button": noRawButton,
    "no-param-as-string": noParamAsString,
    "no-postgres-outside-core": noPostgresOutsideCore,
    "no-raw-design-values": noRawDesignValues,
    "no-raw-hex-color": noRawHexColor,
    "no-relative-import": noRelativeImport,
    "no-runtime-test-skip": noRuntimeTestSkip,
    "no-serial-tests": noSerialTests,
    "no-sync-in-request-path": noSyncInRequestPath,
    "declared-scenario-tags": declaredScenarioTags,
    "no-untagged-public-host": noUntaggedPublicHost,
    "doc-link-resolves": docLinkResolves,
    "no-raw-sql-outside-repo": noRawSqlOutsideRepo,
    "no-yjs-documents-outside-repo": noYjsDocumentsOutsideRepo,
    "one-px-border": onePxBorder,
    "schema-timestamps": schemaTimestamps,
    "overlay-surface": overlaySurface,
    "service-observability": serviceObservability,
    "single-toast-entry": singleToastEntry,
    "storage-key-prefix": storageKeyPrefix,
    "single-tooltip-provider": singleTooltipProvider,
    "test-file-location": testFileLocation,
    "no-helper-module-hooks": noHelperModuleHooks,
    "space-doc-write-gateway": spaceDocWriteGateway,
  },
} as const;
