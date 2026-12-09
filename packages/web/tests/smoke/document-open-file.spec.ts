// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Opening a file into a Document from the rail (inner#2351): the button opens
 * the file picker, the file is read in the browser, and the user puts it at
 * the end or over the whole body, each taken back by one undo. A Word file's
 * picture uploads like any picture; a file that cannot be read leaves the body
 * as it was. The Word and PDF files are built here, byte by byte.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { crc32 } from 'node:zlib';

import { expect, type Page } from 'playwright/test';

import { openFreshDocument, test } from '../helpers/bubble-bar';
import { DOCUMENT_EDITOR as EDITOR, visibleSpace } from '../helpers/space';

/** An upload goes to the real ingest Worker and back. */
const UPLOAD_TIMEOUT = 60_000;

/** A file as the file picker hands it over. */
interface PickedFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/**
 * A zip archive with every entry stored as it is.
 * @param entries - Each entry's name and bytes.
 * @returns The archive.
 */
function storedZip(entries: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(33, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/**
 * A Word file holding a heading, a line and a picture.
 * @returns The file.
 */
function wordFile(): PickedFile {
  const xml = (body: string): Buffer => Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${body}`);
  const picture =
    '<w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="714375"/><wp:docPr id="1" name="Picture 1"/>' +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
    '<pic:nvPicPr><pic:cNvPr id="1" name="still.png"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="rId2"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
  const buffer = storedZip([
    {
      name: '[Content_Types].xml',
      data: xml(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
      ),
    },
    {
      name: '_rels/.rels',
      data: xml(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ),
    },
    {
      name: 'word/_rels/document.xml.rels',
      data: xml(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
          '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>',
      ),
    },
    {
      name: 'word/styles.xml',
      data: xml(`<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`),
    },
    {
      name: 'word/document.xml',
      data: xml(
        `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ` +
          'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>' +
          '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Rain Night</w:t></w:r></w:p>' +
          '<w:p><w:r><w:t>Lin Xia opens the door.</w:t></w:r></w:p>' +
          `<w:p>${picture}</w:p></w:body></w:document>`,
      ),
    },
    // 1024 x 768 with an EXIF turn: the stored copy stands upright, 768 wide.
    { name: 'word/media/image1.png', data: readFileSync(resolve(__dirname, '../fixtures/exif6-red-top.png')) },
  ]);
  return { name: 'Q4_campaign_script_final_v2_approved_by_client_revised_for_legal_and_localisation_review_round_3.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer };
}

/**
 * A one-page PDF: a title line, a wide gap, then a paragraph of two lines.
 * @returns The file.
 */
function pdfFile(): PickedFile {
  const content = 'BT /F1 14 Tf 72 720 Td (Chapter One) Tj 0 -60 Td (The rain came early) Tj 0 -18 Td (that year.) Tj ET';
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>',
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
    `<</Length ${content.length}>>\nstream\n${content}\nendstream`,
  ];
  let text = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(text.length);
    text += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) text += `${String(at).padStart(10, '0')} 00000 n \n`;
  text += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return { name: 'chapter.pdf', mimeType: 'application/pdf', buffer: Buffer.from(text, 'latin1') };
}

/**
 * Opens a file from the rail's button, through the file picker.
 * @param page - The page.
 * @param file - The file.
 */
async function openFile(page: Page, file: PickedFile): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await visibleSpace(page).getByTestId('doc-rail-open').click();
  await (await chooser).setFiles(file);
}

/**
 * The text of every top-level block, in order.
 * @param page - The page.
 * @returns Each block's type and text.
 */
async function blocks(page: Page): Promise<string[]> {
  return page
    .locator(`${EDITOR} .bn-block-group > .bn-block-outer > .bn-block > .bn-block-content`)
    .evaluateAll((nodes) => nodes.map((node) => `${node.getAttribute('data-content-type') ?? ''}:${(node.textContent ?? '').trim()}`));
}

test('a Markdown file goes in at the end, the first new block shown, and one undo takes it all away', async ({ page }) => {
  await openFreshDocument(page);
  await page.keyboard.type('Opening line');

  await openFile(page, { name: 'outline.md', mimeType: 'text/markdown', buffer: Buffer.from('# Scene list\n\n- Rain night\n- Old photo\n') });
  const choose = page.getByTestId('doc-open-choose');
  await expect(choose).toContainText('outline.md');
  // The dialog fades out still naming the file.
  const fadingTitle = await choose.evaluate(async (dialog) => {
    (dialog.querySelector('[data-testid="doc-open-insert"]') as HTMLElement).click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return dialog.isConnected ? dialog.querySelector('h2')?.textContent ?? null : null;
  });
  expect(fadingTitle).toContain('outline.md');

  await expect(choose).toHaveCount(0);
  await expect.poll(() => blocks(page)).toEqual(['paragraph:Opening line', 'heading:Scene list', 'bulletListItem:Rain night', 'bulletListItem:Old photo']);
  // The first new block is outlined for a moment, as a landed proposal is.
  const mark = page.getByTestId('document-proposal-landed');
  await expect(mark).toBeVisible();
  const heading = await page.locator(`${EDITOR} [data-content-type="heading"]`).boundingBox();
  const around = await mark.boundingBox();
  expect(heading !== null && around !== null && around.y <= heading.y && around.y + around.height >= heading.y + heading.height).toBe(true);
  await expect(mark).toHaveCount(0, { timeout: 5_000 });

  // The caret is back in the body, so the undo the notice names works at once.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => blocks(page)).toEqual(['paragraph:Opening line']);
});

test('a Word file replaces the body at once, its picture uploading like any other', async ({ page }) => {
  test.setTimeout(120_000);
  await openFreshDocument(page);
  await page.keyboard.type('Old draft');

  const file = wordFile();
  await openFile(page, file);
  // A long name wraps in the title, all of it readable inside the dialog.
  const title = page.getByTestId('doc-open-choose').getByRole('heading');
  await expect(title).toContainText(file.name);
  expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // The choice is the user's decision: the body is replaced at once.
  await page.getByTestId('doc-open-replace').click();

  // The notice shortens the name in the middle; the first block is shown as after an insert.
  await expect(page.getByText('Replaced with “Q4_campaign_script_final\u2026ew_round_3.docx”')).toBeVisible();
  await expect(page.getByTestId('document-proposal-landed')).toBeVisible();
  await expect(page.locator(EDITOR)).not.toContainText('Old draft');
  await expect.poll(async () => (await blocks(page)).slice(0, 2)).toEqual(['heading:Rain Night', 'paragraph:Lin Xia opens the door.']);
  const picture = page.locator(`${EDITOR} [data-content-type="image"] img`);
  await expect(picture).toBeVisible({ timeout: UPLOAD_TIMEOUT });
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: UPLOAD_TIMEOUT }).toBe(768);

  // The caret is back in the body, so the undo the notice names works at once.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => blocks(page)).toEqual(['paragraph:Old draft']);
});

test('a PDF goes in as its paragraphs', async ({ page }) => {
  await openFreshDocument(page);

  await openFile(page, pdfFile());
  await page.getByTestId('doc-open-insert').click();

  await expect.poll(() => blocks(page)).toEqual(['paragraph:Chapter One', 'paragraph:The rain came early that year.']);
});

test('a file of another kind, an empty one, one of only a picture beside it and a damaged one are refused with a message, the body kept', async ({ page }) => {
  await openFreshDocument(page);
  await page.keyboard.type('Kept as it is');

  await openFile(page, { name: 'poster.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff]) });
  await expect(page.getByText('This kind of file can’t be opened.', { exact: false })).toBeVisible();

  await openFile(page, { name: 'blank.txt', mimeType: 'text/plain', buffer: Buffer.from(' \n\n ') });
  await expect(page.getByText('No text was found in “blank.txt”.')).toBeVisible();

  // Only a picture beside the file, which a picked file cannot bring along:
  // no choice is offered, and the picture left out is counted.
  await openFile(page, { name: 'cover.md', mimeType: 'text/markdown', buffer: Buffer.from('![](images/cover.png)\n') });
  await expect(page.getByText('No text was found in “cover.md”.')).toBeVisible();
  await expect(page.getByText('1 image, video or audio was not pasted.', { exact: false })).toBeVisible();

  await openFile(page, { name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a pdf at all') });
  await expect(page.getByText('“broken.pdf” can’t be opened.', { exact: false })).toBeVisible({ timeout: 15_000 });

  await expect(page.getByTestId('doc-open-choose')).toHaveCount(0);
  expect(await blocks(page)).toEqual(['paragraph:Kept as it is']);
});
