import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { PdfPage } from '../types/index.js';
import { ApiError } from '../utils/apiError.js';

const require = createRequire(import.meta.url);
const pdfjsPackagePath = dirname(require.resolve('pdfjs-dist/package.json'));

/** True if the buffer starts with the PDF magic bytes ("%PDF-"), allowing a little leading junk. */
export function hasPdfSignature(buffer: Buffer): boolean {
  return buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'));
}

/** Normalises text extracted from a PDF page. */
export function cleanText(raw: string): string {
  return raw
    .replace(/\u0000/g, '')
    .replace(/\r/g, '')
    .replace(/(\w)-\n(\w)/g, '$1$2') // re-join words hyphenated across lines
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n\n') // keep paragraph breaks
    .replace(/(?<!\n)\n(?!\n)/g, ' ') // single line breaks -> space
    .trim();
}

/**
 * Extracts text page by page, preserving 1-based page numbers.
 * Throws ApiError for password-protected, corrupt or text-less (scanned) PDFs.
 */
export async function extractPdfText(buffer: Buffer): Promise<PdfPage[]> {
  let doc: pdfjs.PDFDocumentProxy;
  try {
    doc = await pdfjs.getDocument({
      data: new Uint8Array(buffer), // copy: pdf.js wants a plain Uint8Array
      useSystemFonts: true,
      cMapUrl: join(pdfjsPackagePath, 'cmaps') + '/',
      standardFontDataUrl: join(pdfjsPackagePath, 'standard_fonts') + '/',
      isEvalSupported: false,
      disableFontFace: true,
      verbosity: 0,
    }).promise;
  } catch (err) {
    if ((err as { name?: string })?.name === 'PasswordException') {
      throw new ApiError(422, 'PDF_PASSWORD_PROTECTED', 'This PDF is password-protected. Remove the password and upload it again.');
    }
    // eslint-disable-next-line no-console
    console.error('[pdf] parse failed:', {
      name: (err as Error)?.name,
      message: (err as Error)?.message,
      stack: (err as Error)?.stack,
      bytes: buffer.byteLength,
      header: buffer.subarray(0, 32).toString('latin1'),
    });
    throw new ApiError(422, 'PDF_PARSE_FAILED', 'This file could not be read as a valid PDF.');
  }

  const pages: PdfPage[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      const raw = content.items
        .map((item) => {
          if (!('str' in item)) return '';
          return item.str + (item.hasEOL ? '\n' : ' ');
        })
        .join('');
      page.cleanup();
      pages.push({ pageNumber, text: cleanText(raw) });
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[pdf] extraction failed:', (err as Error)?.message);
    throw new ApiError(422, 'PDF_PARSE_FAILED', 'Text could not be extracted from this PDF.');
  } finally {
    await doc.destroy().catch(() => undefined);
  }

  if (pages.every((p) => p.text.length === 0)) {
    throw new ApiError(
      422,
      'PDF_NO_TEXT',
      'No extractable text was found. Scanned/image-only PDFs are not supported (no OCR in this version).',
    );
  }
  return pages;
}
