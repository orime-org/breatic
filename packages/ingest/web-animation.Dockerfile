# The web-animation container (inner#1711 design §6): the DeepSeek Harness
# writes a HyperFrames composition, our runner packs it with the runtime, the
# frame-ready bridge and the font set, checks it in Chromium and writes it back
# through the Worker. The container has no internet; model calls go through the
# Worker's model.local relay, which adds the key.
#
# Built from the repository root, like the media container: every
# `[[containers]]` block naming this file carries `image_build_context = "../.."`.
# Record the digest of every image deployed (inner#1711 V6).

# Each pinned download is its own stage, so a change to the runner's source
# rebuilds only the runner and never fetches them again.

# ── The font sets ─────────────────────────────────────────────────────────
# Every released version, laid out by the same script and from the same pinned
# package versions as the Worker's static assets (the @fontsource-variable
# packages, and fontkit, which reads each slice's glyphs for glyphs.json), so
# the stylesheet a package embeds names exactly the files the preview serves.
FROM node:24-bookworm-slim AS fonts
# A package another of ours uses too has its version in the workspace catalog.
COPY packages/ingest/package.json /tmp/ingest-package.json
COPY pnpm-workspace.yaml /tmp/pnpm-workspace.yaml
COPY packages/ingest/scripts/web-animation-fonts.mjs /fonts/packages/ingest/scripts/web-animation-fonts.mjs
COPY config/timeline.yaml /fonts/config/timeline.yaml
RUN set -eu; \
  pinned=$(node -e 'const d = require("/tmp/ingest-package.json").devDependencies; const w = require("fs").readFileSync("/tmp/pnpm-workspace.yaml", "utf8"); console.log(Object.entries(d).filter(([n]) => n.startsWith("@fontsource-variable/") || n === "fontkit").map(([n, v]) => `${n}@${v === "catalog:" ? w.split(`\n  "${n}": `)[1].split("\n")[0] : v}`).join(" "))'); \
  cd /fonts/packages/ingest; \
  npm install --no-audit --no-fund --ignore-scripts --no-save $pinned; \
  node scripts/web-animation-fonts.mjs /out/fonts

# ── The HyperFrames runtime ───────────────────────────────────────────────
# At the version every Manifest names (WEB_ANIMATION_RUNTIME in shared), with
# its Apache-2.0 licence.
FROM node:24-bookworm-slim AS runtime
COPY packages/shared/src/timeline/web-animation-runtime.ts /shared/src/timeline/web-animation-runtime.ts
RUN set -eu; \
  version=$(sed -n 's/.*version: "\([0-9.]*\)".*/\1/p' /shared/src/timeline/web-animation-runtime.ts); \
  mkdir -p /tmp/hyperframes /out/runtime; \
  cd /tmp/hyperframes; \
  npm pack --silent "@hyperframes/core@$version"; \
  tar -xzf "hyperframes-core-$version.tgz" package/dist/hyperframe.runtime.iife.js package/LICENSE; \
  cp package/dist/hyperframe.runtime.iife.js /out/runtime/; \
  cp package/LICENSE /out/runtime/LICENSE

# ── dsh ───────────────────────────────────────────────────────────────────
# The DeepSeek Harness at its exact release candidate. Two parts of its closure
# are removed: the LibreOffice kit (MPL-2.0, only the office skill uses it) and
# sharp's native packages under @img (libvips is LGPL-3.0, only image
# attachments use it). dsh boots and runs our profile without either.
FROM node:24-bookworm-slim AS dsh
RUN set -eu; \
  npm install --prefix /opt/dsh --no-audit --no-fund --ignore-scripts @deepseek-ai/dsh@0.2.2-rc.1; \
  rm -rf /opt/dsh/node_modules/@deepseek-ai/libreoffice-kit* /opt/dsh/node_modules/@img

# ── The runner ────────────────────────────────────────────────────────────
FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY scripts/release.mjs /src/scripts/release.mjs
ARG RELEASE_VERSION=0.0.0-dev
ARG VCS_REF=unknown
RUN mkdir -p /out && node scripts/release.mjs build-info "$RELEASE_VERSION" "$VCS_REF" /out/build-info.json

# The runner, bundled into one file with the Worker's shared agreement and the
# three shared modules it reads (frame time, the runtime version and the
# frame-ready bridge), resolved through tsconfig's paths.
COPY packages/ingest/tsconfig.json ./
COPY packages/ingest/src ./src
COPY packages/ingest/container ./container
COPY packages/shared/src/timeline/time.ts /shared/src/timeline/time.ts
COPY packages/shared/src/timeline/web-animation-runtime.ts /shared/src/timeline/web-animation-runtime.ts
COPY packages/shared/src/timeline/web-animation-bridge.ts /shared/src/timeline/web-animation-bridge.ts
# Pinned for the same reason as in the media container's Dockerfile.
RUN npm install --no-audit --no-fund --global esbuild@0.25.12 \
  && esbuild container/web-animation-server.ts \
    --bundle --platform=node --format=esm --target=node24 \
    --tsconfig=tsconfig.json \
    --outfile=/out/server.mjs

# ── The image that runs ──────────────────────────────────────────────────
# Node 24 (dsh needs >=24.9 and node:sqlite) and Debian's Chromium, which only
# the check drives. No font package: Chromium sees the font set only through
# the package's own @font-face rules, so a system font fails the check.
FROM node:24-bookworm-slim
ARG RELEASE_VERSION=0.0.0-dev
ARG VCS_REF=unknown
LABEL org.opencontainers.image.version=$RELEASE_VERSION \
      org.opencontainers.image.revision=$VCS_REF
RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium \
  && rm -rf /var/lib/apt/lists/*

# Chromium is a separate program the runner starts; its licence and the
# package's own copyright file stay where Debian puts them, and SOURCE records
# the exact version and where its source is fetched from.
RUN set -eu; \
  version=$(dpkg-query -W -f='${Version}' chromium); \
  mkdir -p /usr/share/chromium-source; \
  { \
    echo "chromium $version, as packaged by Debian bookworm."; \
    echo "Licences: /usr/share/doc/chromium/copyright."; \
    echo "Source: https://snapshot.debian.org/package/chromium/$version/"; \
  } > /usr/share/chromium-source/SOURCE

COPY THIRD-PARTY.md /usr/share/doc/breatic/THIRD-PARTY.md
COPY LICENSE /usr/share/doc/breatic/LICENSE
COPY TRADEMARKS.md /usr/share/doc/breatic/TRADEMARKS.md

RUN useradd --create-home --home-dir /home/runner runner
COPY --from=dsh /opt/dsh /opt/dsh
COPY --from=fonts /out/fonts /app/fonts
COPY --from=runtime /out/runtime /app/runtime
COPY --from=build /out/server.mjs /app/server.mjs
COPY --from=build /out/build-info.json /app/build-info.json
COPY --chown=runner:runner packages/ingest/container/web-animation-dsh-profile /home/runner/.dsh/profiles/breatic-web-animation

ENV WEB_ANIMATION_FONTS_DIR=/app/fonts \
    WEB_ANIMATION_RUNTIME_FILE=/app/runtime/hyperframe.runtime.iife.js \
    WEB_ANIMATION_DSH_BIN=/opt/dsh/node_modules/.bin/dsh \
    WEB_ANIMATION_DSH_PROFILE=breatic-web-animation \
    WEB_ANIMATION_CHROMIUM_BIN=/usr/bin/chromium \
    WEB_ANIMATION_HOME=/home/runner
USER runner
EXPOSE 8080
CMD ["node", "/app/server.mjs"]

# Which copy of the repository built this image; see the media container's
# Dockerfile. Last, so every layer above stays shared.
ARG DEV_COPY=
LABEL org.breatic.dev-copy=$DEV_COPY
