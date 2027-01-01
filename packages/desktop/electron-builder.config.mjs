// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Packaging for the desktop client (inner#2041, design §9). Every name comes from
 * the brand the build is for (brand.mjs). Signing turns on only when its
 * credentials are in the environment, so a build without them is an unsigned
 * build of the same app.
 *
 * macOS: CSC_LINK and CSC_KEY_PASSWORD (Developer ID Application) sign;
 * APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER notarize.
 * Windows: AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET plus the
 * Artifact Signing account (AZURE_SIGNING_ENDPOINT, AZURE_SIGNING_ACCOUNT,
 * AZURE_SIGNING_PROFILE) sign the installer; AZURE_PUBLISHER_NAME is the
 * certificate's subject, which installed clients require of every update.
 *
 * Updates (design §9.1.2): BREATIC_UPDATE_BASE_URL turns the feed on in a
 * release build (BREATIC_RELEASE_BUILD=1), under one directory per brand.
 * macOS and Windows get it only when signed, Windows also only with
 * AZURE_PUBLISHER_NAME: Squirrel.Mac cannot install an unsigned update, and
 * an unsigned Windows build has no publisher to check updates against.
 */

import { join } from "node:path";
import ar from "../../locales/ar.json" with { type: "json" };
import de from "../../locales/de.json" with { type: "json" };
import en from "../../locales/en.json" with { type: "json" };
import es from "../../locales/es.json" with { type: "json" };
import fr from "../../locales/fr.json" with { type: "json" };
import ja from "../../locales/ja.json" with { type: "json" };
import ko from "../../locales/ko.json" with { type: "json" };
import ptBR from "../../locales/pt-BR.json" with { type: "json" };
import ru from "../../locales/ru.json" with { type: "json" };
import th from "../../locales/th.json" with { type: "json" };
import tr from "../../locales/tr.json" with { type: "json" };
import uk from "../../locales/uk.json" with { type: "json" };
import zhCN from "../../locales/zh-CN.json" with { type: "json" };
import zhTW from "../../locales/zh-TW.json" with { type: "json" };
import { currentBrand } from "./brand.mjs";
import { assertOnlyStagedFiles } from "./scripts/packed-files.mjs";

/** Under the hardened runtime macOS hands the microphone only to an app signed with that entitlement (inner#1697). */
const MAC_ENTITLEMENTS = join(import.meta.dirname, "resources", "entitlements.mac.plist");

/**
 * electron-builder's configuration for an environment.
 * @param {Record<string, string | undefined>} env - The environment the build runs in.
 * @returns {import("electron-builder").Configuration} The configuration.
 */
export function builderConfig(env) {
  const brand = currentBrand(env);
  const azure = Boolean(env.AZURE_SIGNING_ENDPOINT && env.AZURE_SIGNING_ACCOUNT && env.AZURE_SIGNING_PROFILE);
  // Installed clients check an update's signer against this name; without it they could not.
  const windowsFeed = azure && Boolean(env.AZURE_PUBLISHER_NAME?.trim());
  const notarize = Boolean(env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER);
  // Only a release has a version updates are published for (scripts/version.mjs).
  const base = env.BREATIC_RELEASE_BUILD === "1" ? env.BREATIC_UPDATE_BASE_URL?.trim().replace(/\/+$/, "") : undefined;
  const feed = base ? [{ provider: "generic", url: `${base}/${brand.id}/` }] : null;
  const newWindow = (locale) => locale.desktop.menu.newWindow;
  return {
    appId: brand.appId,
    productName: brand.productName,
    copyright: "Copyright © 2026 Orime, Inc.",
    directories: { app: "build/app", output: "release" },
    // False means node_modules are not electron-builder's to handle. Left to it, it finds none in the
    // staged app, searches on up to the repository's root and packs what it finds there (inner#2538).
    beforeBuild: async () => false,
    afterPack: async ({ appOutDir, packager }) => assertOnlyStagedFiles(join(packager.getResourcesDir(appOutDir), "app.asar"), packager.info.appDir),
    icon: brand.icon,
    extraResources: [{ from: "resources/third-party-licences.txt", to: "third-party-licences.txt" }],
    protocols: [{ name: brand.productName, schemes: [brand.scheme] }],
    artifactName: brand.artifactName,
    publish: null,
    mac: {
      target: [
        { target: "dmg", arch: ["arm64", "x64"] },
        { target: "zip", arch: ["arm64", "x64"] },
      ],
      category: "public.app-category.graphics-design",
      hardenedRuntime: true,
      entitlements: MAC_ENTITLEMENTS,
      entitlementsInherit: MAC_ENTITLEMENTS,
      notarize,
      identity: env.CSC_LINK ? undefined : null,
      publish: env.CSC_LINK ? feed : null,
    },
    win: {
      target: [{ target: "nsis", arch: ["x64"] }],
      ...(azure
        ? {
            azureSignOptions: {
              endpoint: env.AZURE_SIGNING_ENDPOINT,
              codeSigningAccountName: env.AZURE_SIGNING_ACCOUNT,
              certificateProfileName: env.AZURE_SIGNING_PROFILE,
              publisherName: env.AZURE_PUBLISHER_NAME,
            },
          }
        : {}),
      publish: windowsFeed ? feed : null,
    },
    nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true },
    // A right-click on the installed launcher icon opens another window (design §5.1).
    // The AppImage writes its own hidden entry for the scheme and has no launcher icon.
    deb: {
      // electron-builder's own list, which this one replaces, the two packages that hold a
      // local Agent's commands to the Project's folder, and what the makers' installers download with.
      depends: ["libgtk-3-0", "libnotify4", "libnss3", "libxss1", "libxtst6", "xdg-utils", "libatspi2.0-0", "libuuid1", "libsecret-1-0", "bubblewrap", "socat", "curl"],
      desktop: {
        entry: { Actions: "NewWindow;" },
        desktopActions: {
          NewWindow: {
            Name: newWindow(en),
            "Name[zh_CN]": newWindow(zhCN),
            "Name[zh_TW]": newWindow(zhTW),
            "Name[ja]": newWindow(ja),
            "Name[ko]": newWindow(ko),
            "Name[es]": newWindow(es),
            "Name[pt_BR]": newWindow(ptBR),
            "Name[de]": newWindow(de),
            "Name[fr]": newWindow(fr),
            "Name[ar]": newWindow(ar),
            "Name[ru]": newWindow(ru),
            "Name[uk]": newWindow(uk),
            "Name[tr]": newWindow(tr),
            "Name[th]": newWindow(th),
            Exec: brand.newWindowExec,
          },
        },
      },
    },
    linux: {
      target: ["AppImage", "deb"],
      category: "Graphics",
      executableName: brand.executableName,
      maintainer: "Orime, Inc.",
      publish: feed,
    },
  };
}

export default builderConfig(process.env);
