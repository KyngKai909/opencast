// A253: PDFs made here for the tests (pdf-lib), so no binary file is kept: text placed where a
// spreadsheet's "Save as PDF" (or a word processor's table) would put it, a page with only a
// picture on it (a scan), a password-locked one written out by hand, and bytes that aren't one.
import { degrees, PDFDocument, StandardFonts, type PDFFont } from "pdf-lib";

export interface Placed {
  text: string;
  x: number;
  /** From the top of the page, to the baseline. */
  y: number;
  size?: number;
  /** Set sideways (90°). */
  sideways?: boolean;
}

/** A PDF of US Letter pages, each its text as placed. `rotate`: the pages' /Rotate. */
export async function pdfOf(pages: Placed[][], opts: { rotate?: number } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const placed of pages) {
    const page = doc.addPage([612, 792]);
    if (opts.rotate) page.setRotation(degrees(opts.rotate));
    for (const p of placed) page.drawText(p.text, { x: p.x, y: 792 - p.y, size: p.size ?? 9, font, ...(p.sideways ? { rotate: degrees(90) } : {}) });
  }
  return doc.save({ useObjectStreams: false });
}

export interface GridOptions {
  /** Each column's left edge, and its width (for centring). */
  left?: number;
  widths?: number[];
  top?: number;
  /** Baseline to baseline, row to row (a one-line row). */
  pitch?: number;
  /** Baseline to baseline inside a cell of several lines. */
  leading?: number;
  size?: number;
  align?: "left" | "center" | "right";
  /** Where a cell of several lines sits in a taller row: at its top (a word processor) or its bottom (Excel, Google Sheets). */
  valign?: "top" | "bottom";
}

/**
 * A table's cells placed as a spreadsheet prints them: each row as tall as its tallest cell (a cell
 * is lines separated by "\n"), columns of fixed width. Returns the text and where the next row would go.
 */
export function gridText(rows: string[][], o: GridOptions = {}, font?: PDFFont): { placed: Placed[]; bottom: number } {
  const size = o.size ?? 9;
  const left = o.left ?? 36;
  const widths = o.widths ?? rows[0]!.map(() => 76);
  const pitch = o.pitch ?? size * 1.9;
  const leading = o.leading ?? size * 1.15;
  const placed: Placed[] = [];
  let y = o.top ?? 72;
  const width = (t: string) => (font ? font.widthOfTextAtSize(t, size) : t.length * size * 0.5);
  for (const row of rows) {
    const lines = row.map((c) => (c ? c.split("\n") : []));
    const tall = Math.max(1, ...lines.map((l) => l.length));
    lines.forEach((cell, c) => {
      const x0 = left + widths.slice(0, c).reduce((a, b) => a + b, 0);
      const shift = o.valign === "bottom" ? (tall - cell.length) * leading : 0;
      cell.forEach((text, k) => {
        const w = width(text);
        const x = o.align === "center" ? x0 + (widths[c]! - w) / 2 : o.align === "right" ? x0 + widths[c]! - 4 - w : x0 + 3;
        placed.push({ text, x, y: y + shift + k * leading, size });
      });
    });
    y += pitch + (tall - 1) * leading;
  }
  return { placed, bottom: y };
}

/** Helvetica, for measuring text when centring it. */
export async function helvetica(): Promise<PDFFont> {
  const doc = await PDFDocument.create();
  return doc.embedFont(StandardFonts.Helvetica);
}

/** A 2×2 grey PNG: the picture on a scan's page. */
const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAAAAABX3VL4AAAADklEQVR4nGNgYGD4DwABBAEAcCBlCwAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0)
);

/** A scan: a page with a picture on it and no text, and an empty page after it. */
export async function scannedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const image = await doc.embedPng(PNG);
  doc.addPage([612, 792]).drawImage(image, { x: 36, y: 36, width: 540, height: 720 });
  doc.addPage([612, 792]);
  return doc.save();
}

/** A PDF of `n` empty pages. */
export async function pagesPdf(n: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < n; i++) doc.addPage([612, 792]).drawText(`Page ${i + 1}`, { x: 300, y: 30, size: 8, font });
  return doc.save();
}

/**
 * A PDF locked with a password (the standard security handler, RC4 40-bit), written out by hand:
 * its /U entry doesn't match the empty password, so a reader asks for one.
 */
export function lockedPdf(): Uint8Array {
  const hex32 = "28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
    `<< /Filter /Standard /V 1 /R 2 /Length 40 /P -44 /O <${hex32}> /U <${hex32.split("").reverse().join("")}> >>`
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt 4 0 R /ID [<0123456789ABCDEF0123456789ABCDEF> <0123456789ABCDEF0123456789ABCDEF>] >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}
