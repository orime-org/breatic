// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Handing a file to the browser to download: a stored asset by its address,
 * or bytes the page made.
 *
 * A link the page clicks for the user, so the request is the browser's own
 * navigation and the file lands in its download list. The element is removed
 * straight after: a page that downloads several things would otherwise
 * accumulate one dead anchor per file.
 */

import { ASSET_DOWNLOAD_PARAM } from '@breatic/shared';

/**
 * Start a download of one asset: its own public URL with `download=1`.
 *
 * Whether the answer becomes a download or a navigation is decided by the
 * response: the resource domain answers that query with
 * `Content-Disposition: attachment`. A deployment whose file domain has no
 * such rule (an `r2.dev` address, a bucket's own domain) opens the file in
 * the new tab instead.
 * Nothing here waits to find out — once the browser has the address, this is
 * done.
 * @param assetUrl - The asset's public URL, as a node holds it.
 * @throws {TypeError} When `assetUrl` is not an absolute URL.
 */
export function downloadAsset(assetUrl: string): void {
  const url = new URL(assetUrl);
  url.searchParams.set(ASSET_DOWNLOAD_PARAM, '1');
  const link = document.createElement('a');
  link.href = url.toString();
  // Aimed away from this document. A navigation of the current one runs its
  // `beforeunload` listeners before the request goes out — before anything
  // could know the answer is a file — so a page guarding unsaved work would
  // put "Leave site?" in front of a plain download, and Cancel would leave
  // the user with nothing and no explanation. The context opened here holds
  // no document of its own and closes itself once the answer turns out to be
  // an attachment.
  link.target = '_blank';
  // No opener for the context this opens: it has nothing to say back to this
  // page, and the address it carries names one of our own objects.
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** How long an object URL handed to a download stays valid, as FileSaver.js keeps it. */
const OBJECT_URL_LIFETIME_MS = 40_000;

/**
 * Hand bytes made in the page to the browser as a file to save.
 * @param blob - The bytes.
 * @param fileName - The name the file is saved under.
 */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // WebKit starts the download after `click()` returns, and an address
  // revoked by then saves nothing; FileSaver.js waits as long before letting go.
  setTimeout(() => URL.revokeObjectURL(url), OBJECT_URL_LIFETIME_MS);
}
