// lib/tax/pdfTextExtract.ts
// Client-side PDF text extraction for tax documents (TRACES Form 16, payslips).
// Frontend-only helper: reuses the exact pdfjs-dist dynamic-import + worker
// setup from lib/gpayPdf.ts so the main bundle stays small and no CDN is used.
// Reading order is preserved per page — text items are grouped into visual
// lines by Y-coordinate so label-to-amount pairs stay on the same line, which
// is critical for Form 16 tables and 2-column payslips.
//
// Password-protected PDFs (typical for TRACES Form 16 downloads) throw a typed
// PdfPasswordError so the UI can prompt for the password inline. The password
// is passed straight to pdf.js and never stored or logged.

export class PdfPasswordError extends Error {
  /** 'needed' = document is encrypted and no password was supplied;
   *  'incorrect' = a password was supplied but the document rejected it. */
  readonly reason: 'needed' | 'incorrect';

  constructor(reason: 'needed' | 'incorrect') {
    super(
      reason === 'needed'
        ? 'This PDF is password-protected. Enter the password to continue.'
        : 'The password for this PDF is incorrect.',
    );
    this.name = 'PdfPasswordError';
    this.reason = reason;
  }
}

export interface PdfExtractResult {
  /** Reconstructed text lines, document order (page by page, top to bottom). */
  lines: string[];
  pageCount: number;
}

interface RawItem {
  str: string;
  x: number;
  y: number;
  endX: number;
}

/**
 * Reconstruct page text lines from pdf.js text items. Mirrors the grouping in
 * lib/gpayPdf.ts: cluster items into rows by Y position (1.5pt tolerance, top
 * to bottom), sort each row by X, and insert a space only when the horizontal
 * gap between two items is large enough to be a visual gap.
 */
function linesFromTextContent(items: readonly unknown[]): string[] {
  const collected: RawItem[] = [];
  for (const it of items) {
    const cand = it as { str?: unknown; transform?: number[]; width?: number };
    if (typeof cand.str !== 'string' || !cand.str) continue;
    const t = cand.transform;
    if (!Array.isArray(t) || t.length < 6) continue;
    const x = t[4];
    const y = t[5];
    const scaleX = t[0] || 1;
    const endX = x + (cand.width ?? 0) * scaleX;
    collected.push({ str: cand.str, x, y, endX });
  }
  // Cluster rows by Y (PDF points; 1.5pt tolerance), top to bottom.
  collected.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: RawItem[][] = [];
  let currentRow: RawItem[] | null = null;
  let currentY = Number.NaN;
  for (const item of collected) {
    if (currentRow && Math.abs(item.y - currentY) <= 1.5) {
      currentRow.push(item);
      currentY = (currentY + item.y) / 2;
    } else {
      currentRow = [item];
      currentY = item.y;
      rows.push(currentRow);
    }
  }
  const out: string[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    let text = '';
    let prevEnd = Number.NaN;
    for (const item of row) {
      if (Number.isNaN(prevEnd)) {
        text = item.str;
      } else if (item.x - prevEnd > 0.75) {
        text += ` ${item.str}`;
      } else {
        text += item.str;
      }
      prevEnd = item.endX;
    }
    // Normalize leftover whitespace, but keep collapsed-label words intact.
    const line = text.replace(/\s+/g, ' ').trim();
    if (line.length > 0) out.push(line);
  }
  return out;
}

/** Map a pdf.js load failure to a typed error. pdf.js rejects encrypted
 *  documents with a PasswordException (code 1 = password needed,
 *  2 = incorrect password — see pdfjs PasswordResponses). */
function toTypedError(err: unknown): Error {
  const e = err as { name?: string; code?: number } | null;
  if (e && e.name === 'PasswordException') {
    if (e.code === 2) return new PdfPasswordError('incorrect');
    if (e.code === 1) return new PdfPasswordError('needed');
  }
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Extract reading-order text lines from every page of a PDF (Form 16 /
 * payslip). pdf.js is imported dynamically so the main bundle stays small.
 *
 * @param file     The user-picked PDF file. Bytes never leave the browser.
 * @param password Optional password for encrypted PDFs (TRACES Form 16).
 */
export async function extractPdfLines(
  file: File,
  password?: string,
): Promise<PdfExtractResult> {
  // Fail loudly and early: an empty or unreadable file must never look like
  // a successful parse with zero lines.
  if (file.size === 0) {
    throw new Error('The selected file is empty — please choose a valid PDF.');
  }

  let pdfjs: typeof import('pdfjs-dist');
  try {
    pdfjs = await import('pdfjs-dist');
    // Bundle the module worker for Next.js / Turbopack without a CDN dependency.
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/build/pdf.worker.min.mjs',
      import.meta.url,
    ).toString();
  } catch (err) {
    throw err instanceof Error
      ? new Error(`Could not load the PDF reader: ${err.message}`)
      : new Error('Could not load the PDF reader.');
  }

  let data: Uint8Array;
  try {
    data = new Uint8Array(await file.arrayBuffer());
  } catch (err) {
    throw err instanceof Error
      ? new Error(`Could not read the file from disk: ${err.message}`)
      : new Error('Could not read the file from disk.');
  }
  if (data.byteLength === 0) {
    throw new Error('The selected file is empty — please choose a valid PDF.');
  }

  const task = pdfjs.getDocument(password ? { data, password } : { data });

  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    throw toTypedError(err);
  }

  const lines: string[] = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      lines.push(...linesFromTextContent(content.items));
    }
  } catch (err) {
    throw err instanceof Error
      ? new Error(`Could not extract text from the PDF: ${err.message}`)
      : new Error('Could not extract text from the PDF.');
  }

  return { lines, pageCount: doc.numPages };
}
