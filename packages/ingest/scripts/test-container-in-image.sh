#!/usr/bin/env bash
# Copyright (c) 2026 Orime, Inc.
# SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
#
# Run the media container's Node tests inside the image built from packages/ingest/Dockerfile, so FFmpeg is the
# production build (8.0 on Alpine) rather than the developer's local one (inner#1306 test plan §91 D-5).
#
# The image under test is built unchanged; the tests run in a throwaway container started from it, which adds npm and
# pnpm to install the workspace's test dependencies for Linux. Nothing is pushed and the checkout is mounted read-only.
#
# Usage (from the repository root):
#   packages/ingest/scripts/test-container-in-image.sh [vitest file filters...]
# Defaults to the tests that run real FFmpeg (MEDIA_TESTS in vitest.config.ts): container/__tests__ and the seek
# landing read. Needs Docker and network access for the install.
# IMAGE names the image (default breatic-ingest-media-test:local); BUILD=0 skips the build and uses IMAGE as it is.
# DOCKERFILE picks the Dockerfile to build (default packages/ingest/Dockerfile).
# SHARD=N/M runs the Nth of M shards of the selected files (vitest --shard), as the CI media job does.
#
# GL=1 runs the tests in the MiniToolContainerGl image: it builds the `gl` variant of the Dockerfile (VARIANT=gl) into
# IMAGE (default breatic-ingest-gl-test:local), sets MINI_TOOL_CONTAINER_GL=1 so the GL-only cases run instead of
# skipping, starts Xvfb on :99 for the headless-gl renderer (xvfb-run hangs on Alpine), and installs the test
# dependencies without running their build scripts, so the image's prebuilt native `gl` module is not rebuilt (the
# runtime image has no builder toolchain).
set -euo pipefail

root=$(git rev-parse --show-toplevel)
platform=${PLATFORM:-linux/amd64}
gl=${GL:-0}
dockerfile=${DOCKERFILE:-$root/packages/ingest/Dockerfile}
if [[ "$gl" == 1 ]]; then
  image=${IMAGE:-breatic-ingest-gl-test:local}
  variant=gl
else
  image=${IMAGE:-breatic-ingest-media-test:local}
  variant=standard
fi
pnpm_version=$(node -p "require('$root/package.json').packageManager.split('@')[1]")
filters=("$@")
[[ ${#filters[@]} -gt 0 ]] || filters=(container/__tests__ src/__tests__/seek-landing-read.node.test.ts)
[[ -z "${SHARD:-}" ]] || filters+=("--shard=$SHARD")

# BUILD=0 reuses an image already built from this Dockerfile (the OpenCV stage takes long under emulation).
[[ "${BUILD:-1}" == 0 ]] || docker build --platform "$platform" -f "$dockerfile" --build-arg VARIANT="$variant" -t "$image" "$root"

# Reap orphaned Chromium helpers after process-group shutdown so exited children do not remain zombies.
# The file list comes from git here: a worktree's .git names a directory outside the mount, which git in the container cannot open.
git -C "$root" ls-files -z --cached --others --exclude-standard | docker run -i --rm --init --platform "$platform" -v "$root:/repo:ro" -e PNPM_VERSION="$pnpm_version" -e MINI_TOOL_CONTAINER_GL="$([[ "$gl" == 1 ]] && echo 1 || echo)" \
  --entrypoint /bin/sh "$image" -c '
  set -eu
  ffmpeg -hide_banner -version | head -1
  install_flags=""
  if [ -n "$MINI_TOOL_CONTAINER_GL" ]; then
    Xvfb :99 -screen 0 1280x720x24 >/dev/null 2>&1 &
    export DISPLAY=:99
    install_flags="--ignore-scripts"
  fi
  apk add --no-cache npm tar </dev/null >/dev/null
  npm install -g "pnpm@${PNPM_VERSION}" </dev/null >/dev/null
  mkdir /work
  cd /repo && tar --null -T - -cf - | tar -xf - -C /work
  cd /work
  pnpm install --frozen-lockfile $install_flags --filter @breatic/ingest... >/dev/null
  cd packages/ingest
  # A fontkit build and FFmpeg encodes share the runner CPU. Run one file at a time so a font setup hook does not
  # compete with concurrent media jobs; retain every selected file and its existing hook and test deadlines.
  pnpm exec vitest run --project node --no-file-parallelism "$@"
' sh "${filters[@]}"
