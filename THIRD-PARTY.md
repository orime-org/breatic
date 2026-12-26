# Third-Party Notices

Breatic itself is distributed under the Breatic Source-Available License 2.0
(`LicenseRef-Breatic-Source-Available-2.0`, see [LICENSE](./LICENSE)). This file lists third-party components we ship, the
licence each one carries, and where to obtain its source.

A component is listed here when we distribute it — in a published container
image, inside a front-end bundle served to a browser, or in a desktop client
installer. Components used only
to build or test Breatic are listed separately at the end, because copyleft
obligations attach to distribution.

This file is the overview. The full machine-generated list, with every
package in the front-end bundle and the text of every licence, is served
beside the bundle at `/third-party-licences.txt`. The attribution for the built-in
3D figure and the pose bone names is served at `/model-import-third-party-licences.txt`,
and the one for the film styles of the generation templates at
`/template-styles-third-party-licences.txt`. The desktop client's installers
carry their own list; see [the desktop client installers](#the-desktop-client-installers).

## Programs in our container images

We publish seven images: the backend, the web front-end, the media container, the
MiniToolContainerGl image built on it, the page reader, the web-animation container
and the web-animation render container. The media container carries FFmpeg, vips,
SoX and an isolated Python analysis runtime, and the MiniToolContainerGl image adds
the transition renderer; the page reader carries a Chromium headless shell and the FFmpeg build
Playwright installs beside it; the web-animation container carries Chromium and
the DeepSeek Harness; the render container carries a Chromium headless shell,
FFmpeg and the HyperFrames producer:

| Image | Built from | Base | Carries FFmpeg |
|---|---|---|---|
| `ghcr.io/<owner>/breatic` | [Dockerfile](./Dockerfile) | `node:24-bookworm-slim` | no |
| the media container | [packages/ingest/Dockerfile](./packages/ingest/Dockerfile) | `alpine:3.23` | yes |
| the MiniToolContainerGl image | [packages/ingest/Dockerfile](./packages/ingest/Dockerfile) with `VARIANT=gl` | the media container | yes |
| the page reader | [packages/ingest/web-reader/Dockerfile](./packages/ingest/web-reader/Dockerfile) | `node:24-bookworm-slim` | yes — Playwright's LGPL build, which the reader never runs |
| `ghcr.io/<owner>/breatic-web` | [Dockerfile.web](./Dockerfile.web) | `nginx:1.27-alpine` | no — it serves the built front-end and nothing else |
| the web-animation container | [packages/ingest/web-animation.Dockerfile](./packages/ingest/web-animation.Dockerfile) | `node:24-bookworm-slim` | no — see [Web animation](#web-animation) |
| the web-animation render container | [packages/ingest/web-animation-render.Dockerfile](./packages/ingest/web-animation-render.Dockerfile) | `node:24-bookworm-slim` | yes — Debian's build, see [Web animation](#web-animation) |

Breatic invokes the `ffmpeg` executable as a separate process and does not link
against its libraries. The program and Breatic are separate works that happen to
travel in the same image. The `no-ffmpeg-binding-deps` check in `repo-lint` and
the `breatic/no-ffmpeg-bindings` ESLint rule hold that apart: the first reads
our manifests and the lockfile, the second reads every module specifier, so a
package **whose name carries one of FFmpeg's library names** is reported from
whichever of the three it arrives through. A binding named otherwise —
`beamcoder` is one — is caught by the licence review this project requires of
every new dependency, which is what that review is for.

### FFmpeg in the media container

| | |
|---|---|
| Version | `8.0.1-r1` |
| Origin | Alpine 3.23, installed with `apk add ffmpeg=~8.0` ([packages/ingest/Dockerfile](./packages/ingest/Dockerfile)) |
| Licence | **GPL-3.0-or-later** |
| Source | `https://ffmpeg.org/releases/ffmpeg-8.0.1.tar.xz` for the program, and `https://gitlab.alpinelinux.org/alpine/aports/-/tree/8623c9968f3fca48863eb9d3a355c2baaba7b20b/community/ffmpeg` for the recipe Alpine built it with |

It reads media numbers, cuts cover frames, and runs the mini-tools' video
operations: crop, speed, cut, join, colour adjustment, audio denoise,
stabilisation (`libvidstab`) and HDR conversion (`zimg` and `libx265`), and the
audio operations: denoise, loudness, speed, cut, join, equaliser, compressor,
pan and voice enhance.

Version 3 of the GPL: Alpine configures this build with `--enable-gpl` **and**
`--enable-version3`, and asked directly it answers
"either version 3 of the License, or (at your option) any later version"
(`ffmpeg -L`). Alpine's own package metadata says `GPL-2.0-or-later AND
LGPL-2.1-or-later`, which is where the or-later chain starts rather than where
this build lands.

This image carries all four licence texts as upstream ships them, and a
`SOURCE` file naming the version, both addresses, and both licence readings, at
`/usr/share/ffmpeg-source/`. Every value in it is read out of the installed
package and the binary while the image is built, so a rebuild that resolves
`=~8.0` to a later release writes the later one rather than repeating what is
written here. The aports commit above names the recipe exactly; a branch name
would move on and stop describing this build.

The image is the whole of `packages/ingest/Dockerfile` plus this repository, so
anyone holding it can rebuild it from source.

### vips in the media container

| Package | Version | Licence | Source |
|---|---|---|---|
| `vips` (libvips and the `vips` program) | `8.17.3-r1` | LGPL-2.1-or-later | `https://gitlab.alpinelinux.org/alpine/aports/-/tree/3c360412cd7cd4680165e445716d654b91b27eee/community/vips` |
| `libimagequant`, linked by libvips | `4.2.2-r0` | **GPL-3.0-or-later** | `https://gitlab.alpinelinux.org/alpine/aports/-/tree/4ecf0c93ff3dfb56a98f9c9f501a5923c96544db/community/libimagequant` |
| `fftw-double-libs`, linked by libvips | `3.3.10-r7` | **GPL-2.0-or-later** | `https://gitlab.alpinelinux.org/alpine/aports/-/tree/66e8eb37f5d223bd623b0573c36480e08619add9/main/fftw` |

Installed from Alpine 3.23 with `apk add vips-tools=~8.17`
([packages/ingest/Dockerfile](./packages/ingest/Dockerfile)). Each source link is
the recipe Alpine built the package from, and its APKBUILD names the upstream
source. Because Alpine links the two GPL libraries into libvips, the `vips`
program in this image is carried under GPL-3.0-or-later.

The container's service runs `vips` as a separate program, handing it the
picture on stdin and reading the preview from stdout, and loads none of its
libraries: the `breatic/media-container-own-code-only` ESLint rule allows the
service only Node builtins and this repository's modules that the container's
`tsconfig.json` names. The image carries the licence
texts and a `SOURCE` file at `/usr/share/vips-source/`, written from the
installed packages while the image is built, as the FFmpeg one above is, so a
rebuild that resolves `=~8.17` to a later release writes the later one rather
than repeating what is written here.

### SoX in the media container

| | |
|---|---|
| Version | `14.4.2-r14` |
| Origin | Alpine 3.23, installed with `apk add sox=~14.4` ([packages/ingest/Dockerfile](./packages/ingest/Dockerfile)) |
| Licence | **GPL-2.0-or-later AND LGPL-2.1-or-later** (Alpine's package metadata) |
| Source | `https://downloads.sourceforge.net/project/sox/sox/14.4.2/sox-14.4.2.tar.bz2` for the program, and `https://gitlab.alpinelinux.org/alpine/aports/-/tree/41db20bd083f5123b2d88808f935e7bba0f0a914/community/sox` for the recipe Alpine built it with |

It runs the audio mini-tools' reverb and pitch shift. The container's service
runs `sox` as a separate program, piping the decoded sound through it, and
loads none of its libraries. The image carries the licence texts and a
`SOURCE` file at `/usr/share/sox-source/`, written from the installed package
while the image is built, as the FFmpeg one above is.

### Isolated analysis in the media container

The media container also carries Python 3.12.16, NumPy 2.3.5, OpenCV
4.12.0, PySceneDetect 0.7.2 and the YuNet 2023mar face detector, with
PySceneDetect's Python dependencies click 8.1.8, platformdirs 4.5.0 and
tqdm 4.67.1 from Alpine. The Node
service invokes our Python analysis program as a separate process and hands
it raw BGR frames. Python does not decode media: OpenCV is built from source
with FFmpeg, GStreamer, GUI and dynamic backend plugins disabled. The
existing FFmpeg program supplies decoded frames through a separate process.

| Component | Licence | Source |
|---|---|---|
| Python 3.12.16 | Python-2.0 | https://www.python.org/ftp/python/3.12.16/Python-3.12.16.tar.xz |
| NumPy 2.3.5 | BSD-3-Clause and its bundled notices | https://github.com/numpy/numpy/tree/v2.3.5 |
| OpenBLAS 0.3.30 | BSD-3-Clause | https://github.com/OpenMathLib/OpenBLAS/tree/v0.3.30 |
| GCC runtime libraries | GPL-3.0-or-later WITH GCC-exception-3.1 | https://gcc.gnu.org/pub/gcc/releases/gcc-15.2.0/gcc-15.2.0.tar.xz |
| Limited OpenCV 4.12.0 | Apache-2.0 and its bundled notices, including Protobuf, SoftFloat and MSCR | https://github.com/opencv/opencv/tree/4.12.0 |
| PySceneDetect 0.7.2 | BSD-3-Clause | https://github.com/Breakthrough/PySceneDetect/tree/v0.7.2 |
| click 8.1.8 | BSD-3-Clause | https://github.com/pallets/click/tree/8.1.8 |
| platformdirs 4.5.0 | MIT | https://github.com/tox-dev/platformdirs/tree/4.5.0 |
| tqdm 4.67.1 | MIT | https://github.com/tqdm/tqdm/tree/v4.67.1 |
| YuNet 2023mar weights | MIT | https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet |

The image retains upstream licence texts and a `SOURCE` declaration under
`/usr/share/analysis-source/`. That declaration includes the fixed upstream
archive and weight hashes and the installed Alpine package metadata.
OpenCV's generated CMake cache, install manifest and build/runtime package
lists are retained under `/opt/opencv/build-record/`. Python package notices
also remain in their installed `dist-info` directories. This separate
analysis runtime leaves the existing media programs' notices in place.

### The transition renderer in the MiniToolContainerGl image

The transitions export renders each overlap window with the same `gl-transitions`
shaders the browser preview draws. It runs in its own image, the `gl` variant of
[packages/ingest/Dockerfile](./packages/ingest/Dockerfile), which is the media
container above plus the renderer, so FFmpeg, x264 and libvpx are the same. That image adds
one separate program, `container/gl-renderer/render.mjs`, which the container's
service starts as a process and hands raw frames through files; the service
loads none of these modules into its own process.

| Component | Licence | Source |
|---|---|---|
| headless-gl (`gl`) 8.1.6, with its bundled ANGLE | BSD-2-Clause; ANGLE BSD-3-Clause | https://github.com/stackgl/headless-gl/tree/v8.1.6 |
| `gl-transition` 2.1.0 | MIT | https://github.com/gre/gl-transition-libs |
| `gl-transitions` 1.76.1 (the shaders; the same versions `packages/web/package.json` pins) | MIT | https://github.com/gl-transitions/gl-transitions |
| Mesa 25.2 (`mesa-gl`, `mesa-dri-gallium`, the llvmpipe software renderer) | MIT AND SGI-B-2.0 AND BSL-1.0 | Alpine 3.23 `main/mesa` |
| LLVM 21 libraries, pulled in by llvmpipe | Apache-2.0 (Alpine's package metadata) | Alpine 3.23 `main/llvm21` |
| Xvfb 21.1 (the X display headless-gl draws through) and its X libraries | MIT, X11 | Alpine 3.23 `community/xorg-server`, `main/libx11` and siblings |

Three libraries those packages link carry a GPL choice: `libelf` (elfutils,
linked by Mesa), `nettle` and `gmp` (linked by Xvfb) are each offered under
GPL-2.0-or-later **or** LGPL-3.0-or-later. **Our election: LGPL-3.0-or-later**,
which lets the renderer and Xvfb load them as the shared libraries Alpine ships,
replaceable by the recipient. Alpine's metadata for `libelf` also names
GPL-3.0-or-later, which covers the elfutils programs, none of which this image
runs. The rest are permissive.

The image carries each module's licence files and a
`SOURCE` file at `/usr/share/gl-renderer-source/`, written while the image is
built: every module's version and declared licence, and every Alpine package the
image adds to its base with its version, licence and the aports commit it was
built from.

### Chromium and its libraries in the page reader

| Component | Version | Licence | Source |
|---|---|---|---|
| Chrome Headless Shell (Chrome for Testing) | `151.0.7922.34`, Playwright browser revision `1234` | **BSD-3-Clause** for Chromium, with each bundled third-party component under its own licence | `https://chromium.googlesource.com/chromium/src/+/refs/tags/151.0.7922.34` |
| Playwright's FFmpeg | `n7.0.1-playwright-build-1011` | **LGPL-2.1-or-later** (`ffmpeg -L`); built without `--enable-gpl`, statically linked with libvpx (BSD-3-Clause) and zlib | `https://ffmpeg.org/releases/ffmpeg-7.0.1.tar.xz`; the full `configure` line is printed by `ffmpeg-linux -version` in the image |
| Debian 12 packages installed by `playwright-core install --with-deps` | the versions Debian 12 serves when the image is built | each package's own, mostly MIT, BSD, LGPL and MPL; three fonts (`fonts-freefont-ttf`, `fonts-wqy-zenhei`, `fonts-tlwg-loma-otf`) are **GPL with a font exception**, `fonts-unifont` is **GPL-2.0-or-later**, and `fonts-ipafont-gothic` is under the **IPA Font License** | `https://sources.debian.org/` |

`npx playwright-core install --with-deps --only-shell chromium`
([packages/ingest/web-reader/Dockerfile](./packages/ingest/web-reader/Dockerfile))
installs all three: the browser and FFmpeg under `/ms-playwright/`, and about 110
Debian packages of shared libraries, fonts and X11 parts the browser loads.
The browser carries its full notices in
`/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-linux64/LICENSE.headless_shell`,
FFmpeg carries `COPYING.LGPLv2.1` beside its binary, and each Debian package
carries its copyright file at `/usr/share/doc/<package>/copyright`.

The reader's service drives the browser as a separate process over the
DevTools protocol and loads none of these libraries; Playwright runs its FFmpeg
only to record video, which the reader never does. The service's own process
loads the five npm packages listed in the next section.

### Web animation

The web-animation container, the render container, the ingest Worker and the web
preview carry these for web-animation execution and export:

| Component | Version | Licence | How it ships | Source |
|---|---|---|---|---|
| Chromium | Debian bookworm's `chromium` package; the image's `/usr/share/chromium-source/SOURCE` records the exact version | **BSD-3-Clause** and the licences of the components it bundles, listed in the image at `/usr/share/doc/chromium/copyright` | A separate program the runner starts to check a package; none of its libraries is loaded into our process | `https://snapshot.debian.org/package/chromium/` at the recorded version |
| `@deepseek-ai/dsh` (DeepSeek Harness) and its `node_modules` | `0.2.2-rc.1`, installed with `--ignore-scripts` | **MIT**; within its closure, besides MIT, Apache-2.0, BSD and ISC: `argparse` (**Python-2.0**), `fast-sha256` (**Unlicense**), `lru-cache` (**BlueOak-1.0.0**), `tslib` (**0BSD**), `type-fest` (**MIT OR CC0-1.0**). `@deepseek-ai/libreoffice-kit*` (MPL-2.0) and sharp's native `@img/*` packages (libvips is LGPL-3.0) are removed while the image is built | A separate program the runner starts; our service imports none of it | https://github.com/deepseek-ai/deepseek-harness |
| `@hyperframes/core` runtime (`dist/hyperframe.runtime.iife.js`) | `0.8.186` | **Apache-2.0**, per the tarball's `LICENSE`, copied to `/app/runtime/LICENSE` in the image | Inlined into every web-animation package, which is served to browsers | https://github.com/heygen-com/hyperframes |
| `@hyperframes/player` | `0.8.186` | Reported as **Unknown**, because its `package.json` names no licence; the tarball's `LICENSE` is **Apache-2.0** | Bundled into the web app as its own chunk, loaded the first time a web-animation copy is shown in a Timeline preview or a result is shown in a Motion Space | https://github.com/heygen-com/hyperframes |
| Chromium headless shell (render container) | `157.0.8103.78`, fetched by `@puppeteer/browsers` 3.2.2; `/opt/chs/SOURCE` in the image records it | **BSD-3-Clause** and the licences of the components it bundles | A separate program the HyperFrames producer starts to capture frames | https://chromium.googlesource.com/chromium/src/+/refs/tags/157.0.8103.78 |
| FFmpeg (render container) | Debian bookworm's `ffmpeg` package; the image's `/usr/share/ffmpeg-source/SOURCE` records the exact version | **GPL-2.0-or-later** as Debian builds it, with its licences at `/usr/share/doc/ffmpeg/copyright` | A separate program the producer and the runner start to encode, measure and cut the cover; none of its libraries is loaded into our process | `https://snapshot.debian.org/package/ffmpeg/` at the recorded version |
| `@hyperframes/producer` and its `@hyperframes/*` packages (`core`, `engine`, `lint`, `parsers`, `studio-server`) | `0.8.186` | Reported as **Unknown**, because their `package.json` names no licence; each tarball's `LICENSE` is **Apache-2.0** | Installed beside the render container's bundled service, which imports the producer | https://github.com/heygen-com/hyperframes |
| The producer's other dependencies | as installed by `npm install @hyperframes/producer@0.8.186` | MIT, Apache-2.0, ISC, BSD-2-Clause, BSD-3-Clause and 0BSD, and `argparse` (**Python-2.0**); `sharp` and its native `@img/*` packages (libvips is LGPL-3.0) are removed while the image is built | Installed beside the bundled service | — |
| `@fontsource-variable/noto-sans-sc`, `@fontsource-variable/noto-serif-sc`, `@fontsource-variable/inter`, `@fontsource-variable/noto-sans-kr`, `@fontsource-variable/noto-sans-jp`, `@fontsource-variable/noto-sans-tc`, `@fontsource-variable/noto-sans-thai`, `@fontsource-variable/noto-sans-arabic` | `5.3.1`, `5.3.1`, `5.3.0`, `5.3.1`, `5.3.1`, `5.3.1`, `5.3.1`, `5.3.1` | **OFL-1.1** | Their `wght-normal` woff2 files are served as the ingest Worker's static assets and carried by the image; each package's licence text travels beside the files as `<package>-OFL.txt` | https://github.com/notofonts/noto-cjk, https://github.com/rsms/inter, https://github.com/notofonts/thai, https://github.com/notofonts/arabic |

The runner bundles nothing but Node and our own code
(`breatic/media-container-own-code-only` holds it to that, as for the media
container). The render container's service is bundled the same way and imports
only the producer installed beside it; the producer reaches `sharp` only through
`@hyperframes/studio-server`'s thumbnails, which a render never loads, so the
image ships without it. The OFL's one prohibition, selling the fonts on their own, is not
something Breatic does, and none of the eight copyright lines declares a
Reserved Font Name.

`@hyperframes/player` 0.8.186 declares `@hyperframes/core` as a dependency
although its published file imports nothing from it; the only mention is the
CDN address of a runtime fallback our pages never reach, because every package
inlines the runtime. The `pnpm.overrides` entry
`"@hyperframes/player@0.8.186>@hyperframes/core": "-"` in the root
`package.json` keeps that tree out of the install.
Delete the entry once the player stops declaring `@hyperframes/core`. The
web-animation image takes the runtime file from the `@hyperframes/core` tarball
with `npm pack`, which installs none of its dependencies.

## Packages in our container images

The `breatic` image carries the production `node_modules` of `server`, `worker`
and `collab` beside our own code, so every production dependency of those three
is distributed with it. These are the ones whose licence is not one of the four
permissive ones. The media container carries no `node_modules` at all — its
service is bundled into a single file — and the `breatic-web` image carries the
front-end bundle covered by the next section. The page reader's service is
bundled the same way and runs beside five installed packages, all under
permissive licences: `playwright-core` 1.62.1 and `@mozilla/readability` 0.6.0
(Apache-2.0), `turndown` 7.2.0 and `unpdf` 1.1.0 (MIT), and `@mixmark-io/domino`
2.2.0 (BSD-2-Clause), which `turndown` depends on.
The MiniToolContainerGl image adds
the transition renderer's `node_modules`, installed with `npm ci` from
[packages/ingest/container/gl-renderer/package-lock.json](./packages/ingest/container/gl-renderer/package-lock.json);
its packages under other licences are listed after the server-side ones.

### Server-side packages under other licences

| Package | Version | Reached through | Licence | Source |
|---|---|---|---|---|
| `@sesamecare-oss/redlock` | `1.4.0` | `packages/collab` → `@hocuspocus/extension-redis` | Reported as **UNLICENSED**, which is what its `package.json` declares. The published tarball carries a `LICENSE.md`, and that file is the MIT licence. The metadata is wrong about the package, not the other way round | https://github.com/sesamecare/redlock |
| `@blocknote/core` | `0.58.0` | Declared by `packages/collab`, which writes annotation threads with its `YjsThreadStore` | **MPL-2.0**, file-level copyleft; installed with the same patch the front end uses, `patches/@blocknote__core@0.58.0.patch`, offered under MPL-2.0 like the files it changes (see BlockNote below) | https://github.com/TypeCellOS/BlockNote |
| `json-schema` | `0.4.0` | `packages/provider` → `@ai-sdk/*` → `@ai-sdk/provider` | AFL-2.1 **or** BSD-3-Clause, at the recipient's option. **Our election: BSD-3-Clause** | https://github.com/kriszyp/json-schema |
| `postgres` | `4.1.0` | Declared by `packages/core`; also the peer `drizzle-orm` resolves | **Unlicense**, a dedication to the public domain, which asks nothing of us | https://github.com/porsager/postgres |
| `argparse` | `2.0.1` | `packages/server` → `mjml` → `mjml-core` → `htmlnano` → `cosmiconfig` | **Python-2.0**; the tarball's `LICENSE` is the PSF licence text | https://github.com/nodeca/argparse |
| `caniuse-lite` | `1.0.30001809` | `packages/server` → `mjml` → `mjml-core` → `cssnano` | **CC-BY-4.0**; this entry is the attribution the licence asks for | https://github.com/browserslist/caniuse-lite |
| `glob` | `13.0.6` | `packages/server` → `mjml` → `mjml-cli`; also `mjml-core` → `js-beautify` | **BlueOak-1.0.0**, per the tarball's `LICENSE.md` | https://github.com/isaacs/node-glob |
| `lru-cache` | `11.5.2` | `packages/server` → `mjml` → `mjml-cli` → `glob` → `path-scurry` | **BlueOak-1.0.0**, per the tarball's `LICENSE.md` | https://github.com/isaacs/node-lru-cache |
| `mdn-data` | `2.0.28`, `2.27.1` | `packages/server` → `mjml` → `mjml-core` → `htmlnano` → `svgo` | **CC0-1.0**, a dedication to the public domain, which asks nothing of us | https://github.com/mdn/data |
| `minimatch` | `10.2.6` | `packages/server` → `mjml` → `mjml-cli`; also through `glob` | **BlueOak-1.0.0**, per the tarball's `LICENSE.md` | https://github.com/isaacs/minimatch |
| `minipass` | `7.1.3` | `packages/server` → `mjml` → `mjml-cli` → `glob` | **BlueOak-1.0.0**, per the tarball's `LICENSE.md` | https://github.com/isaacs/minipass |
| `path-scurry` | `2.0.2` | `packages/server` → `mjml` → `mjml-cli` → `glob` | **BlueOak-1.0.0**, per the tarball's `LICENSE.md` | https://github.com/isaacs/path-scurry |
| `sax` | `1.6.1` | `packages/server` → `mjml` → `mjml-core` → `htmlnano` → `svgo` | **BlueOak-1.0.0**, per the tarball's `LICENSE.md` | https://github.com/isaacs/sax-js |
| `sentry` | `0.45.0` | `packages/server`, `packages/worker`, `packages/collab` → `@sentry/node` → `@sentry/bundler-plugins` | **FSL-1.1-Apache-2.0** (Functional Source License 1.1), per the tarball's `LICENSE.md`: use and redistribution for any purpose other than a product competing with Sentry, becoming Apache-2.0 two years after each release. It is Sentry's command-line tool; `@sentry/node` imports it only from its bundler-plugin entry points (`/vite`, `/rollup`, `/webpack`, `/esbuild`), which none of our services load, so it sits in the image without running | https://github.com/getsentry/cli |
| `slick` | `1.12.2` | `packages/server` → `mjml` → `mjml-core` → `juice` | Reported as `MIT (http://mootools.net/license.txt)`, which is what its `package.json` declares. Neither the published tarball nor the upstream repository carries a licence file, and that address no longer serves the licence text. We use it under the author's MIT declaration | https://github.com/kamicane/slick |

### Transition renderer packages under other licences

| Package | Version | Reached through | Licence | Source |
|---|---|---|---|---|
| `expand-template` | `2.0.3` | `gl` → `prebuild-install` | MIT **or** WTFPL, at the recipient's option. **Our election: MIT** | https://github.com/ralphtheninja/expand-template |
| `gl-format-compiler-error` | `1.0.3` | `gl-transition` → `gl-shader` | **Unlicense**, a dedication to the public domain, which asks nothing of us | https://github.com/wwwtyro/gl-format-compiler-error |
| `isexe` | `3.1.5` | `gl` → `node-gyp` → `which` | **BlueOak-1.0.0**, as its `package.json` declares | https://github.com/isaacs/isexe |
| `jackspeak` | `3.4.3` | `gl` → `node-gyp` → `glob` | **BlueOak-1.0.0**, as its `package.json` declares | https://github.com/isaacs/jackspeak |
| `minipass` | `7.1.3` | `gl` → `node-gyp` → `glob` | **BlueOak-1.0.0**, as its `package.json` declares | https://github.com/isaacs/minipass |
| `minipass-flush` | `1.0.7` | `gl` → `node-gyp` → `make-fetch-happen` | **BlueOak-1.0.0**, as its `package.json` declares | https://github.com/isaacs/minipass-flush |
| `package-json-from-dist` | `1.0.1` | `gl` → `node-gyp` → `glob` | **BlueOak-1.0.0**, as its `package.json` declares | https://github.com/isaacs/package-json-from-dist |
| `path-scurry` | `1.11.1` | `gl` → `node-gyp` → `glob` | **BlueOak-1.0.0**, as its `package.json` declares | https://github.com/isaacs/path-scurry |
| `rc` | `1.2.8` | `gl` → `prebuild-install` | BSD-2-Clause **or** MIT **or** Apache-2.0, at the recipient's option. **Our election: MIT** | https://github.com/dominictarr/rc |
| `weakmap-shim` | `1.1.1` | `gl-transition` → `gl-shader` | Its `package.json` declares no licence; the repository's `LICENCE` is the MIT licence | https://github.com/Raynos/weakmap-shim |

## Source copied into our own files

### OpenCode's context-overflow wording list

| | |
|---|---|
| What | The `patterns` and `exclusions` regular-expression lists that recognise a provider's "prompt is over the context window" error |
| Where it lives here | [packages/provider/src/llm/context-overflow.ts](./packages/provider/src/llm/context-overflow.ts), between the comment that names the source and the one that ends the copy; the full licence text is repeated there |
| Copied from | `packages/ai/src/provider-error.ts` of https://github.com/anomalyco/opencode at commit `16cd50db2278fc9b780808e44d40d1ceaf2f5e80` |
| Changes | The `request_too_large` entry is left out (it is a byte limit, which shortening the conversation cannot fix); the one entry carrying Chinese characters is written with `\u` escapes |
| Licence | **MIT**, Copyright (c) 2025 opencode |

```
MIT License

Copyright (c) 2025 opencode

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Gitleaks' rule set

| | |
|---|---|
| What | The credential rules of the Gitleaks default config (regular expressions, keywords, entropy thresholds and allowlists) that recognise provider keys and tokens in free text |
| Where it lives here | [packages/shared/vendor/gitleaks/gitleaks.toml](./packages/shared/vendor/gitleaks/gitleaks.toml), unchanged, with its licence beside it; [packages/shared/src/secret-rules/gitleaks-rules.generated.ts](./packages/shared/src/secret-rules/gitleaks-rules.generated.ts) is generated from it by `pnpm secret-rules:generate` and repeats the licence in a comment that bundles keep; [packages/shared/src/secret-rules/__tests__/gitleaks-samples.json](./packages/shared/src/secret-rules/__tests__/gitleaks-samples.json) holds the true and false positives the same release validates its rules with |
| Copied from | `config/gitleaks.toml` and `cmd/generate/config/rules/*.go` of https://github.com/gitleaks/gitleaks at tag `v8.30.1` |
| Changes | The generated file keeps the rules with an own shape and no file path, with their RE2 regular expressions exactly as Gitleaks writes them; they run on re2js |
| Licence | **MIT**, Copyright (c) 2019 Zachary Rice |

```
MIT License

Copyright (c) 2019 Zachary Rice

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Lemo-Opuscar's film style descriptions

| | |
|---|---|
| What | The style names and descriptions of the film style set the generation templates pick from: each style's look, its camera and its sound |
| Where it lives here | [locales/template-styles/](./locales/template-styles/), under `canvas.template.styleSet.film-styles`; the browser receives the notice below in [packages/web/public/template-styles-third-party-licences.txt](./packages/web/public/template-styles-third-party-licences.txt) |
| Copied from | `styleboard/opuscar98_styles.json` and `styles/<slug>/STYLE.md` of https://github.com/lemomo-ai/lemo-opuscar at commit `8814b84c4e0f2c02884ea815eb43b67334aedeb1` |
| Changes | Rewritten as generic medium-and-technique descriptions, the names of people, films, publications, companies, brands and characters left out, and translated into the interface languages |
| Licence | **MIT**, Copyright (c) 2026 LemoLab |

```
MIT License

Copyright (c) 2026 LemoLab

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### GDQuest Mannequiny, the built-in 3D figure

| | |
|---|---|
| What | The rigged mannequin a 3D Space adds as its built-in figure |
| Where it lives here | [packages/web/src/spaces/three-d/viewport/assets/figure.glb](./packages/web/src/spaces/three-d/viewport/assets/figure.glb) |
| Copied from | `godot/assets/3d/mannequiny/mannequiny-0.3.0.glb` of https://github.com/GDQuest/godot-3d-mannequin at commit `d48a4fdb49a3930f38cdbeb854cf5be3ae4b6b2a` (SHA-256 `8005cc2ab9221ad605be2d1cbb89eea894583e72bd5f50a5fbe40243a64f0493`) |
| Changes | Animations, vertex colours and texture coordinates removed and the mesh quantized (`KHR_mesh_quantization`) with `@gltf-transform`; each joint's transform set to its bind pose from the skin's inverse bind matrices, and the root scaled to 1.75 m tall with the soles at the origin; geometry, skin weights and bone hierarchy unchanged |
| Licence | The project's art assets are **CC-BY-4.0**, attributed to "GDQuest and contributors (https://www.gdquest.com/)"; its code is **MIT**. This entry is the attribution CC-BY-4.0 asks for, and the MIT notice follows |

```
MIT License

Copyright (c) 2020 GDQuest

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### three-vrm's Mixamo bone-name map

| | |
|---|---|
| What | The Mixamo bone names and the VRM humanoid bone each stands for, used to recognise a Mixamo rig when posing a 3D model |
| Where it lives here | [packages/web/src/spaces/three-d/viewport/pose-bone-names.ts](./packages/web/src/spaces/three-d/viewport/pose-bone-names.ts) |
| Copied from | `packages/three-vrm/examples/humanoidAnimation/mixamoVRMRigMap.js` of https://github.com/pixiv/three-vrm at commit `b6f3d136577f200652a87d57b320c59598b1d418` |
| Changes | The name pairs are folded into shared lookup tables: a name loses its `mixamorig` prefix and its side, and the rest is looked up as a VRM 1.0 bone name |
| Licence | **MIT**, Copyright (c) 2019-2026 pixiv Inc. |

```
Copyright (c) 2019-2026 pixiv Inc.

MIT License

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## Packages reachable from the front-end bundle

### Transition preview shaders

| Package | Version | Licence | Source |
|---|---|---|---|
| `gl-transition` | `2.1.0` | MIT | https://github.com/gre/gl-transition-libs |
| `gl-format-compiler-error` | `1.0.3` | Unlicense; the WebGL compiler diagnostic formatter reached through `gl-transition` | https://github.com/wwwtyro/gl-format-compiler-error |
| `gl-transitions` | `1.76.1` | MIT for the shipped fade, wipeLeft and wipeRight shaders | https://github.com/gl-transitions/gl-transitions |

The three transition shaders retain their upstream author and licence notices.
The full dependency notices travel with the generated front-end licence file.

### BlockNote

| | |
|---|---|
| Version | `0.58.0` |
| Packages | `@blocknote/core`, `@blocknote/react` |
| Reached through | Declared by `packages/web`; the editor a Document Space runs in |
| Licence | **MPL-2.0** |
| Source | https://github.com/TypeCellOS/BlockNote |

MPL-2.0's copyleft is per file: the condition attaches to the files the licence
covers and to modifications of those files, and a larger work that merely
includes them is licensed on its own terms. `@blocknote/react` reaches the
bundle as published. `@blocknote/core` reaches it with five of its built
files modified, `dist/blocknote.js`, `dist/blocks-Bj3Zt5ca.js`,
`dist/extensions-iHXD90Xc.js`, `dist/getDefaultSlashMenuItems-t8yEKfLJ.js` and
`dist/src-DSFx1Cz4.js`, and the three type files that declare what they export; the modification is `patches/@blocknote__core@0.58.0.patch` in this
repository, offered under MPL-2.0 like the files it changes. What is left is
to say what is in there, under which licence, and where the source is — which
this entry does, and this file travels with
every image we publish. The `breatic` image and the media container carry it at
`/usr/share/doc/breatic/THIRD-PARTY.md`; the front end serves it, so a browser
fetches it at `/THIRD-PARTY.md`, beside the generated `/third-party-licences.txt`
that carries the text of every package in the bundle.

Upstream also publishes a second half under the `@blocknote/xl-` prefix, each
package offered as a copyleft licence or a proprietary one at the recipient's
choice: `GPL-3.0 OR PROPRIETARY` for six of them, and `AGPL-3.0 OR PROPRIETARY`
for `xl-ai-server`. Taking any of them under the copyleft option would place
every bundle it reaches under that licence, and the AGPL one reaches further
still — it carries the same terms over a network. The
`no-gpl-blocknote-addons` check in `repo-lint` reads both our manifests and the
lockfile for that prefix, so one arriving through a dependency of something
else is reported as well.

### @fontsource/inter

| | |
|---|---|
| Version | `5.3.0` |
| Reached through | Declared by `packages/web`; `packages/web/src/index.tsx` imports five weights |
| Licence | **OFL-1.1** (SIL Open Font License 1.1) |
| Source | https://github.com/rsms/inter |

The font files are served to the browser as published. Inter's copyright line
declares no Reserved Font Name, so the licence's naming restriction has nothing
to bite on, and its one prohibition — selling the font files on their own — is
not something Breatic does. What OFL-1.1 does ask is that the copyright notice
and licence travel with the fonts, and they do: the bundle carries
`third-party-licences.txt`, generated from the installed packages, and the
browser fetches it at `/third-party-licences.txt`. The same file carries
BlockNote's MPL-2.0 above, and this one is served beside it.

### @fontsource/google-sans

| | |
|---|---|
| Version | `5.3.2` |
| Reached through | Declared by `packages/web`; the Google sign-in button imports its 500 weight |
| Licence | **OFL-1.1** (SIL Open Font License 1.1) |
| Source | https://github.com/fontsource/font-files |

The font files are served to the browser as published, for the sign-in
button's label as Google's branding guidelines set it. The copyright line
declares no Reserved Font Name, and Breatic does not sell the font files on
their own. The copyright notice and licence travel with the fonts in
`third-party-licences.txt`, which the browser fetches at
`/third-party-licences.txt`, as for Inter above.

### @fontsource-variable/noto-sans-arabic, @fontsource-variable/noto-sans-thai

| | |
|---|---|
| Version | `5.3.1` |
| Reached through | Declared by `packages/web`; `packages/web/src/theme/script-fonts.css` loads the Arabic and the Thai subset |
| Licence | **OFL-1.1** (SIL Open Font License 1.1) |
| Source | https://github.com/notofonts/arabic, https://github.com/notofonts/thai |

The font files are served to the browser as published, on a page that shows the
script. Neither copyright line declares a Reserved Font Name, and Breatic does
not sell the font files on their own. The copyright notices and licences travel
with the fonts in `third-party-licences.txt`, which the browser fetches at
`/third-party-licences.txt`, as for Inter above.

### jszip

| | |
|---|---|
| Version | `3.10.1` |
| Reached through | `packages/web` → `mammoth` 1.12.1, which reads `.docx` archives |
| Offered under | MIT **or** GPL-3.0-or-later, at the recipient's option |
| **Our election** | **MIT** |
| Source | https://github.com/Stuk/jszip |

Taking the GPL-3.0-or-later half would carry that licence to every bundle this
package reaches. We take the MIT half, and recording the election here fixes
it.

### Other packages in the bundle

| Package | Version | Reached through | Licence | Source |
|---|---|---|---|---|
| `pako` | `1.0.11` | `mammoth` → `jszip` | **MIT AND Zlib** — its own code under MIT, the parts ported from zlib under Zlib. Both ask only that the notice travel along | https://github.com/nodeca/pako |

## The desktop client installers

The desktop client (`packages/desktop`) is packaged with Electron for macOS,
Windows and Linux. Each installer carries Electron's licence
(`LICENSE.electron.txt`) and the licences of everything Chromium bundles
(`LICENSES.chromium.html`), in the app's resources folder on macOS and next to
the executable on Windows and Linux. In the resources folder on every platform
it carries the machine-generated list of the npm packages in the client's main
process with their licence texts (`third-party-licences.txt`, generated into
`packages/desktop/resources/third-party-licences.txt`).

| Component | Version | Licence | Source |
|---|---|---|---|
| Electron | `45.3.2` | **MIT** | https://github.com/electron/electron |
| Chromium, inside Electron | `156.0.8078.100` | **BSD-3-Clause** and the licences of the components it bundles, listed in `LICENSES.chromium.html` | https://chromium.googlesource.com/chromium/src |
| Node.js, inside Electron | `24.22.2` | **MIT** | https://github.com/nodejs/node |
| FFmpeg, inside Electron | Chromium's FFmpeg at that Chromium version | **LGPL-2.1-or-later**; built without the optional GPL parts. It ships as its own shared library (`libffmpeg.dylib`, `ffmpeg.dll`, `libffmpeg.so`), so it can be replaced | https://chromium.googlesource.com/chromium/third_party/ffmpeg |

## Reported as production, not distributed

`@sentry/cloudflare`, a dependency of `packages/ingest`, names `wrangler` as an
optional peer, and the workspace resolves that peer to the `wrangler` the
package already has as a devDependency. `pnpm licenses list --prod` follows the
peer, so `wrangler`'s own tree is reported as production. None of it reaches the
deployed Worker: wrangler bundles only what `packages/ingest/src` imports.

| Package | Version | Reached through | Licence | Source |
|---|---|---|---|---|
| `@img/sharp-libvips-darwin-arm64` | `1.3.4` | `packages/ingest` → `@sentry/cloudflare` → `wrangler` (peer) → `miniflare` → `sharp`; one per platform, and each machine installs its own | **LGPL-3.0-or-later**; the libvips binary sharp loads during local Worker emulation | https://github.com/lovell/sharp-libvips |
| `@img/sharp-libvips-darwin-x64` | `1.3.4` | `packages/ingest` → `@sentry/cloudflare` → `wrangler` (peer) → `miniflare` → `sharp`; one per platform, and each machine installs its own | **LGPL-3.0-or-later**; the libvips binary sharp loads during local Worker emulation | https://github.com/lovell/sharp-libvips |
| `@img/sharp-libvips-linux-arm` | `1.3.4` | `packages/ingest` → `@sentry/cloudflare` → `wrangler` (peer) → `miniflare` → `sharp`; one per platform, and each machine installs its own | **LGPL-3.0-or-later**; the libvips binary sharp loads during local Worker emulation | https://github.com/lovell/sharp-libvips |
| `@img/sharp-libvips-linux-arm64` | `1.3.4` | `packages/ingest` → `@sentry/cloudflare` → `wrangler` (peer) → `miniflare` → `sharp`; one per platform, and each machine installs its own | **LGPL-3.0-or-later**; the libvips binary sharp loads during local Worker emulation | https://github.com/lovell/sharp-libvips |
| `@img/sharp-libvips-linux-ppc64` | `1.3.4` | `packages/ingest` → `@sentry/cloudflare` → `wrangler` (peer) → `miniflare` → `sharp`; one per platform, and each machine installs its own | **LGPL-3.0-or-later**; the libvips binary sharp loads during local Worker emulation | https://github.com/lovell/sharp-libvips |
| `@img/sharp-libvips-linux-riscv64` | `1.3.4` | `packages/ingest` → `@sentry/cloudflare` → `wrangler` (peer) → `miniflare` → `sharp`; one per platform, and each machine installs its own | **LGPL-3.0-or-later**; the libvips binary sharp loads during local Worker emulation | https://github.com/lovell/sharp-libvips |
| `@img/sharp-libvips-linux-s390x` | `1.3.4` | `packages/ingest` → `@sentry/cloudflare` → `wrangler` (peer) → `miniflare` → `sharp`; one per platform, and each machine installs its own | **LGPL-3.0-or-later**; the libvips binary sharp loads during local Worker emulation | https://github.com/lovell/sharp-libvips |
| `@img/sharp-libvips-linux-x64` | `1.3.4` | `packages/ingest` → `@sentry/cloudflare` → `wrangler` (peer) → `miniflare` → `sharp`; one per platform, and each machine installs its own | **LGPL-3.0-or-later**; the libvips binary sharp loads during local Worker emulation | https://github.com/lovell/sharp-libvips |
| `@img/sharp-libvips-linuxmusl-arm64` | `1.3.4` | `packages/ingest` → `@sentry/cloudflare` → `wrangler` (peer) → `miniflare` → `sharp`; one per platform, and each machine installs its own | **LGPL-3.0-or-later**; the libvips binary sharp loads during local Worker emulation | https://github.com/lovell/sharp-libvips |
| `@img/sharp-libvips-linuxmusl-x64` | `1.3.4` | `packages/ingest` → `@sentry/cloudflare` → `wrangler` (peer) → `miniflare` → `sharp`; one per platform, and each machine installs its own | **LGPL-3.0-or-later**; the libvips binary sharp loads during local Worker emulation | https://github.com/lovell/sharp-libvips |
| `@speed-highlight/core` | `1.2.24` | `packages/ingest` → `@sentry/cloudflare` → `wrangler` (peer) → `miniflare` → `youch` | **CC0-1.0**, a dedication to the public domain, which asks nothing of us | https://github.com/speed-highlight/core |

## Build and development tools

These never reach a published artefact, so none of them creates an obligation
on anyone who receives Breatic. The dev-only tree holds 29 packages under a
licence that is not one of the four permissive ones; the three below are
recorded because they are the ones a reader is most likely to stop on. The rest
are not transcribed here — the command in the next section lists them, and what
that list is for is catching a licence the project may not take at all.

| Package | Version | Licence | Role | Source |
|---|---|---|---|---|
| `lightningcss` | `1.32.0` | MPL-2.0 | CSS compiler behind `@tailwindcss/node` and `vite`. It compiles our CSS; its own code is not part of the output | https://github.com/parcel-bundler/lightningcss |
| `lightningcss-<platform>` | `1.32.0` | MPL-2.0 | Platform binaries for the above | same |
| `axe-core` | `4.13.0` | MPL-2.0 | Accessibility assertions, a `devDependency` of `packages/web` | https://github.com/dequelabs/axe-core |

## Keeping this file current

Add an entry whenever a dependency that reaches a published artefact carries a
licence other than MIT, Apache-2.0, BSD or ISC — those four are permissive
enough that listing every one of them would bury the entries that matter. The
project's rule on which licences may be taken at all, and which need a decision
first, lives in the collaboration spec.

The npm half of that rule is a check rather than a habit: the
`notice-covers-dependencies` check in `repo-lint` runs `pnpm licenses list
--json --prod`, and reports any package under a licence that is not wholly
permissive unless this file names it above the "Build and development tools"
heading and states the same licence. The transition renderer's packages are
installed by npm from their own lockfile, outside the workspace, so that check
never sees them; they are read by hand. There are four reads, one per part of
this file.

Two further checks keep the front-end half honest. `dependencies-declare-what-ships`
reports a package the shipped source imports while the manifest declares it a
devDependency, because
`--prod` is the window the reads below look through and a devDependency whose
code ships is invisible to it — it reads stylesheets too, which is how
`tailwindcss` and `tw-animate-css` arrive. `notice-travels-with-the-bundle`
regenerates `packages/web/public/third-party-licences.txt` from the installed
packages and fails when the committed copy has drifted; run
`pnpm --filter @breatic/repo-lint licences` to put it right. That generated
file, not this one, is what carries full licence texts to a browser.

| Part | How it is read |
|---|---|
| The distributed npm packages | `pnpm licenses list --json --prod` — the same source the check reads |
| The transition renderer's packages | The `license` field of every entry in [packages/ingest/container/gl-renderer/package-lock.json](./packages/ingest/container/gl-renderer/package-lock.json), which is what `npm ci` installs into the MiniToolContainerGl image; the dependency path comes from `npm ls --all --json` in that directory after `npm ci`. An entry with no `license` field is read from the licence file in its own tarball, as `weakmap-shim` was |
| The build and development tools | `pnpm licenses list --json` without `--prod`, minus the packages the line above reports. Read it for a licence the project may not take, not to transcribe it — nothing here is distributed |
| The FFmpeg build | The version comes from the package: `awk '/^P:ffmpeg$/,/^$/' /lib/apk/db/installed` in the media container. **The licence comes from the binary**: `ffmpeg -hide_banner -L`, which names the version of the GPL that build actually landed on. Both readings go into the media container's own `SOURCE` file |

A package reported under `Unknown` or `UNLICENSED` means its `package.json`
says nothing usable, not that the package is unlicensed. Open the licence file
in its own tarball before writing the entry; two of the entries above exist
because that file said MIT where the metadata said otherwise.

The same holds for the FFmpeg build, and it is not hypothetical: Alpine's
package metadata says GPL-2.0-or-later while the binary it installed answers
version 3. Metadata describes the source a package was built from; only the
binary knows which optional components were compiled into it.

Last verified: 2026-09-12.
