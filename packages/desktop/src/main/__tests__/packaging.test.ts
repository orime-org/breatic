// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What electron-builder is told for a brand (inner#2041, design §9.1, §9.1.1,
 * §9.1.2): the brand's names, its scheme, a Debian launcher action that
 * starts this brand's executable, macOS zip next to the dmg, and an update
 * feed under the brand's directory only on builds whose platform can prove
 * who made the update: macOS and Windows only when signed, Linux whenever a
 * feed is set; a build that is no release carries none.
 */

import { createPackage } from "@electron/asar";
import { describe, it, expect, onTestFinished } from "vitest";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { INTERFACE_LOCALE_CODES } from "@breatic/shared";
import type { AfterPackContext, BeforeBuildContext, Configuration } from "electron-builder";

import { NEW_WINDOW_ARG } from "@desktop/main/new-window.js";
import { desktopText } from "@desktop/main/strings.js";

const PACKAGE = join(import.meta.dirname, "..", "..", "..");
const ACME = join(import.meta.dirname, "fixtures", "acme");
const FEED = "https://updates.example.test/desktop";
/** A release build that is told where updates are. */
const RELEASE_FEED = { BREATIC_RELEASE_BUILD: "1", BREATIC_UPDATE_BASE_URL: FEED };
const SIGNED_WINDOWS = { AZURE_SIGNING_ENDPOINT: "e", AZURE_SIGNING_ACCOUNT: "a", AZURE_SIGNING_PROFILE: "p", AZURE_PUBLISHER_NAME: "Orime, Inc." };

/**
 * The configuration for an environment.
 * @param env - The environment the build runs in.
 * @returns electron-builder's configuration.
 */
async function configFor(env: Record<string, string>): Promise<Configuration> {
  const module = (await import(join(PACKAGE, "electron-builder.config.mjs"))) as { builderConfig: (env: Record<string, string>) => Configuration };
  return module.builderConfig(env);
}

describe("electron-builder configuration", () => {
  it("names the official app and registers its scheme", async () => {
    const config = await configFor({});
    expect(config).toMatchObject({ appId: "ai.breatic.desktop", productName: "Breatic", artifactName: "breatic-${version}-${os}-${arch}.${ext}" });
    expect(config.protocols).toEqual([{ name: "Breatic", schemes: ["ai.breatic.desktop"] }]);
    expect(config.linux?.executableName).toBe("breatic");
  });

  it("builds a partner brand under the partner's names", async () => {
    const config = await configFor({ BREATIC_BRAND_DIR: ACME });
    expect(config).toMatchObject({ appId: "com.acme.studio", productName: "Acme Studio", artifactName: "acme-${version}-${os}-${arch}.${ext}" });
    expect(config.protocols).toEqual([{ name: "Acme Studio", schemes: ["com.acme.studio"] }]);
    expect(config.linux?.executableName).toBe("acme");
    expect(config.icon).toBe(join(ACME, "icon.png"));
    expect(config.deb?.desktop?.desktopActions?.NewWindow?.Exec).toBe(`"/opt/Acme Studio/acme" ${NEW_WINDOW_ARG}`);
  });

  it("gives the Debian launcher entry a New Window action in every language", async () => {
    const desktop = (await configFor({})).deb?.desktop;
    expect(desktop?.entry?.Actions).toBe("NewWindow;");
    expect(desktop?.desktopActions?.NewWindow).toEqual({
      ...Object.fromEntries(INTERFACE_LOCALE_CODES.map((code) => [
        code === "en" ? "Name" : `Name[${code.replace("-", "_")}]`,
        desktopText(code, "breatic")["desktop.menu.newWindow"],
      ])),
      Exec: `/opt/Breatic/breatic ${NEW_WINDOW_ARG}`,
    });
  });

  // inner#2487: without these two, Claude Code refuses to run a local Agent on Linux.
  it("has the Debian package bring what holds a local Agent to its folder, beside what Electron needs", async () => {
    expect((await configFor({})).deb?.depends).toEqual(expect.arrayContaining(["bubblewrap", "socat", "libgtk-3-0", "libnss3", "xdg-utils"]));
  });

  it("builds the zip macOS updates need beside the dmg", async () => {
    expect((await configFor({})).mac?.target).toEqual([{ target: "dmg", arch: ["arm64", "x64"] }, { target: "zip", arch: ["arm64", "x64"] }]);
  });

  // inner#1697: under the hardened runtime macOS refuses the microphone to an app whose signature does not ask for it.
  it("signs the macOS app and its helpers with the microphone entitlement beside the ones Electron needs", async () => {
    const mac = (await configFor({})).mac;
    expect(mac?.entitlementsInherit).toBe(mac?.entitlements);
    const plist = readFileSync(mac?.entitlements ?? "", "utf8");
    const granted = [...plist.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((match) => match[1]);
    expect(granted.sort()).toEqual([
      "com.apple.security.cs.allow-jit",
      "com.apple.security.cs.allow-unsigned-executable-memory",
      "com.apple.security.cs.disable-library-validation",
      "com.apple.security.device.audio-input",
    ]);
  });

  it("writes no update feed without BREATIC_UPDATE_BASE_URL, or with a blank one", async () => {
    for (const env of [{ BREATIC_RELEASE_BUILD: "1" }, { ...RELEASE_FEED, BREATIC_UPDATE_BASE_URL: "  " }] as Record<string, string>[]) {
      const config = await configFor({ ...env, CSC_LINK: "cert", ...SIGNED_WINDOWS });
      expect([config.mac?.publish, config.win?.publish, config.linux?.publish]).toEqual([null, null, null]);
    }
  });

  it("writes the feed under the brand's directory, on macOS and Windows only when signed", async () => {
    const entry = [{ provider: "generic", url: `${FEED}/acme/` }];
    const unsigned = await configFor({ BREATIC_BRAND_DIR: ACME, ...RELEASE_FEED });
    expect([unsigned.mac?.publish, unsigned.win?.publish, unsigned.linux?.publish]).toEqual([null, null, entry]);
    const signed = await configFor({ BREATIC_BRAND_DIR: ACME, ...RELEASE_FEED, BREATIC_UPDATE_BASE_URL: `${FEED}/`, CSC_LINK: "cert", ...SIGNED_WINDOWS });
    expect([signed.mac?.publish, signed.win?.publish, signed.linux?.publish]).toEqual([entry, entry, entry]);
  });

  it("writes no Windows feed when the publisher name is missing: installed clients could not check who signed an update", async () => {
    const { AZURE_PUBLISHER_NAME: _name, ...withoutName } = SIGNED_WINDOWS;
    const config = await configFor({ ...withoutName, ...RELEASE_FEED });
    expect(config.win?.publish).toBeNull();
  });

  // Its version is 0.0.0-dev, for which a client would ask the feed for a dev manifest that nobody publishes.
  it("writes no feed into a build that is no release", async () => {
    const config = await configFor({ BREATIC_UPDATE_BASE_URL: FEED, CSC_LINK: "cert", ...SIGNED_WINDOWS });
    expect([config.mac?.publish, config.win?.publish, config.linux?.publish]).toEqual([null, null, null]);
  });

  it("names the Windows publisher so an update signed by anyone else is refused", async () => {
    const config = await configFor(SIGNED_WINDOWS);
    expect(config.win?.azureSignOptions?.publisherName).toBe("Orime, Inc.");
  });

  // inner#2538: electron-builder otherwise looks for them up to the repository's root, whatever the staged manifest names.
  it("keeps electron-builder from collecting node_modules", async () => {
    const beforeBuild = (await configFor({})).beforeBuild as (context: BeforeBuildContext) => Promise<boolean>;
    expect(await beforeBuild({} as BeforeBuildContext)).toBe(false);
  });

  it("fails a build whose app holds a file that was not staged", async () => {
    const afterPack = (await configFor({})).afterPack as (context: AfterPackContext) => Promise<void>;
    const root = mkdtempSync(join(tmpdir(), "packed-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const write = (path: string): void => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "x");
    };
    const [staged, packed] = [join(root, "staged"), join(root, "packed")];
    for (const file of ["package.json", "dist/main/index.cjs"]) write(join(staged, file));
    cpSync(staged, packed, { recursive: true });
    const pack = async (): Promise<void> => {
      // A directory of its own each time: the archive reader keeps what it has read by path.
      const out = mkdtempSync(join(root, "out-"));
      await createPackage(packed, join(out, "app.asar"));
      await afterPack({ appOutDir: out, packager: { info: { appDir: staged }, getResourcesDir: (dir: string) => dir } } as unknown as AfterPackContext);
    };
    await expect(pack()).resolves.toBeUndefined();
    write(join(packed, "node_modules", "left", "index.js"));
    await expect(pack()).rejects.toThrow("node_modules/left/index.js");
  });
});
