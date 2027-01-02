// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Lay out what electron-builder packs (inner#2041). The build bundles every
 * dependency except Electron, so the app directory holds only the built files
 * and a manifest naming no dependencies. electron-builder is told to collect
 * no node_modules, and packed-files.mjs checks that the packed app holds only
 * what is laid out here (electron-builder.config.mjs). The manifest's name and
 * productName are the brand's: Electron derives the data directory and the
 * single-instance lock from them, and electron-builder the Debian package name
 * and the updater cache (design §9.1.1). Source maps stay out of the
 * installers: they are uploaded to Sentry, matched by the debug ids
 * `sentry-cli sourcemaps inject` wrote into the code (design §9.4).
 */

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { currentBrand } from "../brand.mjs";
import { appVersion } from "./version.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const app = join(root, "build", "app");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const brand = currentBrand();

rmSync(app, { recursive: true, force: true });
mkdirSync(app, { recursive: true });
cpSync(join(root, "dist"), join(app, "dist"), { recursive: true, filter: (source) => !source.endsWith(".map") });
writeFileSync(
  join(app, "package.json"),
  `${JSON.stringify(
    {
      name: brand.packageName,
      productName: brand.productName,
      version: appVersion(process.env, manifest.version),
      // Linux launchers show it as the app's comment.
      description: `${brand.productName} desktop client`,
      author: "Orime, Inc.",
      license: "LicenseRef-Breatic-Source-Available-2.0",
      // The Debian package requires a homepage.
      homepage: "https://github.com/orime-org/breatic",
      // Electron takes the Linux window class from it, so the taskbar matches the window to the brand's launcher entry.
      desktopName: `${brand.executableName}.desktop`,
      main: "dist/main/index.cjs",
    },
    null,
    2,
  )}\n`,
);
process.stdout.write(`staged ${brand.id} in ${app}\n`);
