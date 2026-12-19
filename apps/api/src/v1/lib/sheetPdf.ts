// 2026-12-19 (A253): a PDF as an external station's schedule, read as a spreadsheet of another kind.
// A PDF has no rows or cells, only text placed on a page, so the table is rebuilt from where its
// words sit, and lib/sheetSchedule.ts reads it as it reads any sheet (a week grid, a grid with a
// column of times, a list). Words on one baseline are a row; words close together in a row are one
// cell; the columns are the gaps that run down the table between text, so a column lines up through
// every page whether its cells are left-aligned, centred or right-aligned. A title wrapped onto a
// second line in its cell joins it (the line without a time, in the same column, nearer that cell
// than the row beyond, and closer than the rows are to each other). Pages run on: a page's header
// rows repeated at the top of the next are dropped, and so is a page number alone at a page's top or
// bottom. Read with pdf.js (unpdf's build, in this process): no scripts, no fonts or files fetched,
// nothing drawn, only the text and where it is; 50 pages and 2 MB at most. A scan (a picture of the
// schedule) has no text to read and says so: there's no OCR. A password-locked PDF isn't opened.
// Text set sideways is left out. Merged cells can't be told from a PDF: none run on (`continues` is empty).

import { getDocument } from "unpdf/pdfjs";
import { SHEET_FILE_MAX_BYTES } from "@opencast/contracts";
import { MAX_COLS, MAX_ROWS, SheetError, type SheetTable } from "./sheetFiles.js";
import { cellTime, isHeaderRow } from "./sheetSchedule.js";

/** Pages read at most: a month of weekly grids is well inside it. */
export const MAX_PAGES = 50;
/** How long a PDF may take to read, all of it. */
const READ_MS = 15_000;
/** Words in a row closer than this (in font sizes) are one cell. */
const SAME_CELL = 0.6;

/** A PDF's bytes: `%PDF-` near the start (a few bytes of junk before it are allowed, as readers allow them). */
export function isPdf(bytes: Uint8Array): boolean {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  return head.includes("%PDF-");
}

export const PDF_WORDS = {
  scan: "This PDF is a picture of the schedule (a scan), so there's no text to read. Ask for the PDF the schedule was made from, or a spreadsheet.",
  locked: "This PDF is locked with a password, so it can't be read. Ask for a copy without a password, or a spreadsheet.",
  damaged: "This PDF couldn't be opened: it may be damaged, or not a PDF. Download it again, or ask for a spreadsheet.",
  slow: "This PDF took too long to read. Ask for a simpler one, or a spreadsheet.",
  tooBig: "This PDF is over 2 MB, too big to read as a schedule. Ask for a smaller one, or a spreadsheet.",
  pages: `This PDF has more than ${MAX_PAGES} pages, too many to read as a schedule. Ask for just the pages of the weeks you need, or a spreadsheet.`
};

/** A run of text on the page, in the page's own top-down points (its rotation applied). */
interface Word {
  text: string;
  x: number;
  right: number;
  y: number;
  size: number;
}

/** Words on one baseline, then the cells they make. */
interface Line {
  y: number;
  /** A line rebuilt from several (a wrapped cell): its first and last baselines. */
  top: number;
  bottom: number;
  size: number;
  words: Word[];
  cells: string[];
}

const median = (xs: number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

/** A pdf.js promise, given up on at the deadline. */
async function within<T>(p: Promise<T>, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SheetError("damaged_pdf", PDF_WORDS.slow)), Math.max(0, deadline - Date.now()));
  });
  try {
    return await Promise.race([p, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A PDF's schedule table: its text, rebuilt into rows and cells. */
export async function readPdf(bytes: Uint8Array): Promise<SheetTable> {
  if (bytes.byteLength > SHEET_FILE_MAX_BYTES) throw new SheetError("too_big", PDF_WORDS.tooBig);
  if (!isPdf(bytes)) {
    const head = new TextDecoder().decode(bytes.subarray(0, 300)).trimStart();
    if (/^<(!doctype\s+html|html[\s>]|head[\s>]|body[\s>])/i.test(head)) throw new SheetError("web_page", "That address answered with a web page, not a PDF.");
    throw new SheetError("damaged_pdf", PDF_WORDS.damaged);
  }
  const deadline = Date.now() + READ_MS;
  // pdf.js takes the bytes for itself: a copy. Its own work runs here (no worker), and nothing is
  // fetched: no font or character map addresses are given, and fonts aren't loaded or drawn.
  const task = getDocument({
    data: bytes.slice(),
    useSystemFonts: false,
    disableFontFace: true,
    useWasm: false,
    useWorkerFetch: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    enableXfa: false,
    disableRange: true,
    disableStream: true,
    disableAutoFetch: true,
    stopAtErrors: false,
    verbosity: 0
  });
  try {
    let doc: Awaited<typeof task.promise>;
    try {
      doc = await within(task.promise, deadline);
    } catch (e) {
      if (e instanceof SheetError) throw e;
      if ((e as Error | null)?.name === "PasswordException") throw new SheetError("locked_pdf", PDF_WORDS.locked);
      throw new SheetError("damaged_pdf", PDF_WORDS.damaged);
    }
    if (doc.numPages > MAX_PAGES) throw new SheetError("too_many_pages", PDF_WORDS.pages);
    const pages: Word[][] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      try {
        const page = await within(doc.getPage(n), deadline);
        const view = page.getViewport({ scale: 1 }).transform as number[];
        const content = await within(page.getTextContent(), deadline);
        pages.push(wordsOf(content.items, view));
        page.cleanup();
      } catch (e) {
        if (e instanceof SheetError) throw e;
        throw new SheetError("damaged_pdf", PDF_WORDS.damaged);
      }
    }
    if (!pages.some((p) => p.length)) throw new SheetError("scanned_pdf", PDF_WORDS.scan);
    return { kind: "pdf", tab: null, tabs: [], rows: tableOf(pages), continues: new Set() };
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

/** A page's text runs as words in top-down points, sideways and upside-down text left out. */
function wordsOf(items: unknown[], view: number[]): Word[] {
  const [a, b, c, d, e, f] = view as [number, number, number, number, number, number];
  const out: Word[] = [];
  for (const item of items) {
    const it = item as { str?: unknown; transform?: number[]; width?: number; height?: number };
    if (typeof it.str !== "string" || !Array.isArray(it.transform) || !it.str.trim()) continue;
    const [t0, t1, t2, t3, t4, t5] = it.transform as [number, number, number, number, number, number];
    // Its direction on the page: across, left to right, or it isn't read.
    const dx = a * t0 + c * t1;
    const dy = b * t0 + d * t1;
    if (!(dx > 0) || Math.abs(dy) > 0.2 * dx) continue;
    const size = Math.hypot(t2, t3) || it.height || 10;
    const x = a * t4 + c * t5 + e;
    const y = b * t4 + d * t5 + f;
    // Leading spaces move the word along.
    const lead = it.str.length - it.str.trimStart().length;
    const width = Math.max(0, it.width ?? 0);
    const perChar = it.str.length ? width / it.str.length : 0;
    out.push({ text: it.str.trim().replace(/\s+/g, " "), x: x + lead * perChar, right: x + width, y, size });
  }
  return out;
}

/** A page's words in lines: one baseline each (within a third of the type's size). */
function linesOf(words: Word[]): Line[] {
  const sorted = [...words].sort((p, q) => p.y - q.y || p.x - q.x);
  const lines: Line[] = [];
  for (const w of sorted) {
    const line = lines.at(-1);
    if (line && Math.abs(w.y - line.y) <= 0.35 * Math.min(w.size, line.size)) line.words.push(w);
    else lines.push({ y: w.y, top: w.y, bottom: w.y, size: w.size, words: [w], cells: [] });
  }
  for (const line of lines) {
    line.words.sort((p, q) => p.x - q.x);
    line.size = median(line.words.map((w) => w.size));
  }
  return lines;
}

/** A line's words joined where they're close (one cell's words), each with where it starts and ends. */
function chunksOf(line: Line): Word[] {
  const chunks: Word[] = [];
  for (const w of line.words) {
    const last = chunks.at(-1);
    const gap = last ? w.x - last.right : Infinity;
    if (last && gap <= SAME_CELL * Math.max(w.size, last.size)) {
      last.text += gap > 0.12 * w.size ? ` ${w.text}` : w.text;
      last.right = Math.max(last.right, w.right);
    } else chunks.push({ ...w });
  }
  return chunks;
}

/**
 * The column edges: the gaps down the table that no text crosses, from the lines with two cells or
 * more (a title across the top doesn't close a gap). In a long table, a line or two running over
 * one (an overlong cell spilling into an empty one beside it) doesn't close it either.
 */
function columnEdges(chunked: Word[][]): number[] {
  const multi = chunked.filter((c) => c.length >= 2);
  const lines = multi.length ? multi : chunked;
  const spans = lines.flat().map((w) => [w.x, Math.max(w.right, w.x + 0.1)] as const);
  if (!spans.length) return [];
  const allowed = lines.length >= 20 ? Math.floor(lines.length * 0.05) : 0;
  const events = spans.flatMap(([s, e]) => [[s, 1], [e, -1]] as const).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const edges: number[] = [];
  let depth = 0;
  let openAt: number | null = null;
  for (const [x, step] of events) {
    const before = depth;
    depth += step;
    if (before > allowed && depth <= allowed) openAt = x;
    else if (before <= allowed && depth > allowed && openAt !== null) {
      if (x - openAt >= 1) edges.push((openAt + x) / 2);
      openAt = null;
    }
  }
  return edges.slice(0, MAX_COLS - 1);
}

/** Which column a cell starting at `x` is in. */
const columnAt = (edges: number[], x: number) => {
  let c = 0;
  while (c < edges.length && x >= edges[c]!) c++;
  return c;
};

const hasTime = (cells: string[]) => cells.some((cell) => cell && cellTime(cell));
/** Joined as one cell's lines: "Drive-" and "In" are "Drive-In". */
const joinCell = (upper: string, lower: string) => (/[\p{L}]-$/u.test(upper) ? `${upper}${lower}` : `${upper} ${lower}`);

/**
 * Lines that are a wrapped cell's other line joined to it: a line with no time, no header, each of
 * its cells under (or over) a cell of the line it joins, nearer that line than the one on its other
 * side, and closer than a line and a half of type and than the table's rows are apart. A cell joined
 * must still read: "Office Dogs 6:25 AM" doesn't take "Night at the" after its time.
 */
function joinWrapped(lines: Line[]): Line[] {
  // How far apart rows are: the gaps into lines with a time (a show's row starts with one).
  const pitch = median(lines.slice(1).flatMap((l, i) => (hasTime(l.cells) ? [l.top - lines[i]!.bottom] : [])));
  const close = (gap: number, size: number) => gap <= 1.5 * size && (!(pitch > 0) || gap < 0.95 * pitch);
  const fits = (fragment: Line, into: Line, below: boolean) =>
    fragment.cells.every((cell, c) => {
      if (!cell) return true;
      const other = into.cells[c];
      if (!other) return false;
      const joined = below ? joinCell(cell, other) : joinCell(other, cell);
      return !cellTime(other) || !!cellTime(joined);
    });
  const out: Line[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const up = out.at(-1);
    const down = lines[i + 1];
    const gapUp = up ? line.top - up.bottom : Infinity;
    // A header over two lines ("Monday" over "10/05") is one header.
    const header = isHeaderRow(line.cells);
    if (header && up && isHeaderRow(up.cells) && close(gapUp, Math.max(line.size, up.size)) && fits(line, up, false)) {
      up.cells = up.cells.map((cell, c) => (line.cells[c] ? joinCell(cell, line.cells[c]!) : cell));
      up.bottom = line.bottom;
      continue;
    }
    if (hasTime(line.cells) || header) {
      out.push(line);
      continue;
    }
    const gapDown = down ? down.top - line.bottom : Infinity;
    const canUp = !!up && close(gapUp, Math.max(line.size, up.size)) && fits(line, up, false);
    const canDown = !!down && !isHeaderRow(down.cells) && close(gapDown, Math.max(line.size, down.size)) && fits(line, down, true);
    if (canUp && (!canDown || gapUp <= gapDown)) {
      up!.cells = up!.cells.map((cell, c) => (line.cells[c] ? joinCell(cell, line.cells[c]!) : cell));
      up!.bottom = line.bottom;
    } else if (canDown) {
      down!.cells = down!.cells.map((cell, c) => (line.cells[c] ? joinCell(line.cells[c]!, cell) : cell));
      down!.top = line.top;
    } else out.push(line);
  }
  return out;
}

/** A page number alone: "3", "Page 3", "3 of 4", "- 3 -", "Page 3/4". */
const PAGE_NUMBER = /^[-–—\s]*(?:page|p\.|pg\.?)?\s*\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?[-–—\s]*$/i;
const filled = (cells: string[]) => cells.filter((c) => c.trim());
const rowKey = (cells: string[]) => cells.map((c) => c.trim().toLowerCase()).join("\u0001").replace(/\u0001+$/, "");

/** The pages' words as one table: rows of cell text, page after page. */
export function tableOf(pages: Word[][]): string[][] {
  const pageLines = pages.map(linesOf);
  const chunked = pageLines.map((lines) => lines.map(chunksOf));
  const edges = columnEdges(chunked.flat());
  const pageRows = pageLines.map((lines, p) => {
    lines.forEach((line, i) => {
      const cells: string[] = [];
      for (const chunk of chunked[p]![i]!) {
        const c = columnAt(edges, chunk.x);
        cells[c] = cells[c] ? `${cells[c]} ${chunk.text}` : chunk.text;
      }
      line.cells = Array.from({ length: cells.length }, (_, c) => cells[c] ?? "");
    });
    const rows = joinWrapped(lines);
    // A page number alone at the page's top or bottom.
    while (rows.length && filled(rows[0]!.cells).length === 1 && PAGE_NUMBER.test(filled(rows[0]!.cells)[0]!)) rows.shift();
    while (rows.length && filled(rows.at(-1)!.cells).length === 1 && PAGE_NUMBER.test(filled(rows.at(-1)!.cells)[0]!)) rows.pop();
    return rows;
  });
  // The first page's rows down to its header (the title and the row of days or column names): at
  // the top of a later page, the same rows again are the page's header, repeated.
  const first = pageRows[0] ?? [];
  const headerAt = first.findIndex((l) => isHeaderRow(l.cells));
  const top = new Set(first.slice(0, headerAt >= 0 ? headerAt + 1 : Math.min(3, first.length)).map((l) => rowKey(l.cells)));
  // A last row the same on every page (two or more) is a footer.
  const lastKeys = pageRows.map((rows) => (rows.length ? rowKey(rows.at(-1)!.cells) : null));
  const footer = pageRows.length > 1 && lastKeys[0] && lastKeys.every((k) => k === lastKeys[0]) ? lastKeys[0] : null;
  const out: string[][] = [];
  pageRows.forEach((rows, p) => {
    let from = 0;
    if (p > 0) while (from < rows.length && top.has(rowKey(rows[from]!.cells))) from++;
    const to = footer ? rows.length - 1 : rows.length;
    // A gap of nearly two rows or more between rows on a page is a blank row (as a sheet's would be).
    const gaps = rows.slice(1).map((l, i) => l.top - rows[i]!.bottom);
    const pitch = median(gaps);
    for (let i = from; i < to; i++) {
      if (i > from && gaps.length >= 3 && gaps[i - 1]! > 1.8 * pitch) out.push([]);
      out.push(rows[i]!.cells);
    }
  });
  return out.slice(0, MAX_ROWS);
}
