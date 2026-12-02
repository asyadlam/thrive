/*
  Thrive Book layout: turns entries into fixed-size pages (A5, in points), once, so the in-app viewer and the PDF
  show exactly the same pages with the same page numbers. Text is measured with the same Nunito font files the
  PDF embeds, so a line that fits on screen fits in the PDF too. Loaded only when a book is made (it brings jsPDF).

  Order: cover, contents, then for each month a divider page and its entries (each entry starts on a new page and
  may run over several), then "The End". The whole body is laid out first; the contents pages are then written
  with the real page numbers (counting the cover and the contents pages themselves), repeated until the number
  of contents pages is stable.
*/
import { jsPDF } from 'jspdf';
import regularUrl from '../assets/fonts/Nunito_400Regular.ttf?url';
import boldUrl from '../assets/fonts/Nunito_700Bold.ttf?url';
import { formatLongDay, talkSummariesOf, type JournalEntry } from './journal';
import { monthName, talkCount, type BookPeriod } from './bookData';

/* ------------------------------------------------ the page ------------------------------------------------ */

export const PAGE_W = 420;
export const PAGE_H = 595;
const PANEL = 14; // the white rounded page sits this far inside the cream sheet
const L = 46;
const R = PAGE_W - 46;
const WIDTH = R - L;
const TOP = 54;
const BOTTOM = 526;
const FOOTER_Y = 548;

export const COLORS = {
  cream: '#FAF6EF',
  white: '#FFFFFF',
  ink: '#43523C',
  inkSoft: '#7A8A72',
  inkFaint: '#93A58A',
  green100: '#DDEADF',
  green500: '#6B9E7A',
  green700: '#4A7356',
  tintSage: '#E4EDDC',
  sand: '#F0E8DC',
};

export type BookItem =
  | { kind: 'text'; x: number; y: number; text: string; size: number; bold?: boolean; color: string }
  | { kind: 'rect'; x: number; y: number; w: number; h: number; r: number; fill: string }
  | { kind: 'image'; x: number; y: number; w: number; h: number; src: string }
  | { kind: 'link'; x: number; y: number; w: number; h: number; toPage: number };

export type BookPage = { items: BookItem[] };

export type BookInput = {
  period: BookPeriod;
  entries: JournalEntry[];
  userName: string;
  /** The pet's picture (a /pets/… image) and its name, if they chose one. */
  pet: { src: string; label: string } | null;
  today: string;
};

export type LaidOutBook = { pages: BookPage[]; title: string; fileName: string };

/* ------------------------------------------------ fonts ------------------------------------------------ */

let fontData: Promise<{ regular: string; bold: string }> | null = null;
async function base64Of(url: string): Promise<string> {
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const loadFonts = () => (fontData ??= Promise.all([base64Of(regularUrl), base64Of(boldUrl)]).then(([regular, bold]) => ({ regular, bold })));

/** A new A5 document with Nunito (regular and bold) ready to measure and write with. */
async function newDoc(): Promise<jsPDF> {
  const { regular, bold } = await loadFonts();
  const doc = new jsPDF({ unit: 'pt', format: [PAGE_W, PAGE_H], orientation: 'portrait', compress: true });
  doc.addFileToVFS('Nunito-Regular.ttf', regular);
  doc.addFont('Nunito-Regular.ttf', 'Nunito', 'normal');
  doc.addFileToVFS('Nunito-Bold.ttf', bold);
  doc.addFont('Nunito-Bold.ttf', 'Nunito', 'bold');
  doc.setFont('Nunito', 'normal');
  return doc;
}

/* ------------------------------------------------ text ------------------------------------------------ */

type Measure = (text: string, size: number, bold?: boolean) => number;

/** One paragraph broken into lines that fit `width` (words kept whole unless a single word is wider than a line). */
function wrap(measure: Measure, text: string, width: number, size: number, bold = false): string[] {
  if (!text) return [''];
  const parts = text.replace(/\t/g, '    ').split(/(\s+)/).filter((p) => p !== '');
  const lines: string[] = [];
  let line = '';
  const push = () => {
    lines.push(line.replace(/\s+$/, ''));
    line = '';
  };
  for (const part of parts) {
    if (measure(line + part, size, bold) <= width) {
      line += part;
      continue;
    }
    if (/^\s+$/.test(part)) {
      push();
      continue;
    }
    if (line.trim()) push();
    else line = '';
    if (measure(part, size, bold) <= width) {
      line = part;
      continue;
    }
    // A very long word: broken across lines, letter by letter.
    for (const ch of Array.from(part)) {
      if (measure(line + ch, size, bold) > width && line) push();
      line += ch;
    }
  }
  if (line || !lines.length) push();
  return lines;
}

/** Text split at its own line breaks, each paragraph wrapped. */
const wrapAll = (measure: Measure, text: string, width: number, size: number, bold = false) =>
  text.replace(/\r\n?/g, '\n').split('\n').flatMap((p) => wrap(measure, p, width, size, bold));

/* ------------------------------------------------ the writer ------------------------------------------------ */

const dayLabel = (key: string) => formatLongDay(key);
const shortDay = (key: string) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const monthKey = (date: string) => date.slice(0, 7);

/** Where each part of the body starts (index into the body's pages), for the contents. */
type Section = { kind: 'month'; key: string; entries: number; talks: number; bodyIndex: number } | { kind: 'entry'; entry: JournalEntry; bodyIndex: number };

function layoutBody(measure: Measure, input: BookInput): { pages: BookPage[]; sections: Section[] } {
  const pages: BookPage[] = [];
  const sections: Section[] = [];
  let page: BookPage = { items: [] };
  let y = TOP;
  let continued = '';
  const startPage = () => {
    page = { items: [] };
    pages.push(page);
    y = TOP;
  };
  const text = (t: string, x: number, size: number, color: string, bold = false) => page.items.push({ kind: 'text', x, y, text: t, size, bold, color });
  const center = (t: string, ty: number, size: number, color: string, bold = false) =>
    page.items.push({ kind: 'text', x: PAGE_W / 2 - measure(t, size, bold) / 2, y: ty, text: t, size, bold, color });
  /** Room for `h` more points on this page, or a fresh page (marked as the entry continuing). */
  const room = (h: number, onBreak?: () => void) => {
    if (y + h <= BOTTOM) return false;
    onBreak?.();
    startPage();
    if (continued) {
      text(`${continued} · continued`, L, 8.5, COLORS.inkFaint, true);
      y += 22;
    }
    return true;
  };
  /** Lines of text at the left margin, flowing onto new pages as needed. */
  const lines = (list: string[], size: number, lh: number, color: string, bold = false, x = L, onBreak?: () => void, onNewPage?: () => void) => {
    for (const ln of list) {
      if (room(lh, onBreak)) onNewPage?.();
      if (ln) text(ln, x, size, color, bold);
      y += lh;
    }
  };

  // Group by month, in order.
  const months: { key: string; entries: JournalEntry[] }[] = [];
  for (const e of input.entries) {
    const k = monthKey(e.date);
    if (months.at(-1)?.key !== k) months.push({ key: k, entries: [] });
    months.at(-1)!.entries.push(e);
  }

  for (const m of months) {
    // The month's divider page.
    continued = '';
    startPage();
    const [yy, mm] = m.key.split('-').map(Number);
    const talks = talkCount(m.entries);
    sections.push({ kind: 'month', key: m.key, entries: m.entries.length, talks, bodyIndex: pages.length - 1 });
    page.items.push({ kind: 'rect', x: PAGE_W / 2 - 22, y: 218, w: 44, h: 4, r: 2, fill: COLORS.green500 });
    center(monthName(yy, mm - 1), 238, 30, COLORS.ink, true);
    center(String(yy), 280, 14, COLORS.inkSoft, true);
    center(`${plural(m.entries.length, 'entry', 'entries')}${talks ? ` · ${plural(talks, 'talk')}` : ''}`, 310, 11, COLORS.green700);

    for (const entry of m.entries) {
      continued = '';
      startPage();
      sections.push({ kind: 'entry', entry, bodyIndex: pages.length - 1 });
      continued = shortDay(entry.date);
      // Date, title, mood.
      text(dayLabel(entry.date), L, 9.5, COLORS.inkSoft, true);
      y += 20;
      if (entry.type === 'talk' && entry.title) {
        lines(wrapAll(measure, entry.title, WIDTH, 17, true), 17, 22, COLORS.ink, true);
        y += 6;
      }
      if (entry.type === 'quick' && entry.mood) {
        const w = measure(entry.mood, 9.5, true) + 18;
        page.items.push({ kind: 'rect', x: L, y, w, h: 19, r: 9.5, fill: COLORS.green100 });
        page.items.push({ kind: 'text', x: L + 9, y: y + 4.5, text: entry.mood, size: 9.5, bold: true, color: COLORS.green700 });
        y += 31;
      }
      // The entry, exactly as written.
      const body = (label: string | null, content: string[]) => {
        if (label) {
          room(34);
          text(label, L, 8.5, COLORS.inkSoft, true);
          y += 15;
        }
        lines(content, 11, 16.5, COLORS.ink);
        y += 10;
      };
      if (entry.type === 'quick') {
        if (entry.positives.length) {
          room(34);
          text(entry.positives.length === 1 ? 'Positive' : 'Positives', L, 8.5, COLORS.inkSoft, true);
          y += 15;
          for (const p of entry.positives) {
            const wrapped = wrapAll(measure, p, WIDTH - 14, 11);
            room(16.5);
            text('•', L, 11, COLORS.green500, true);
            lines(wrapped, 11, 16.5, COLORS.ink, false, L + 14);
          }
          y += 10;
        }
        if (entry.note) body('Short note', wrapAll(measure, entry.note, WIDTH, 11));
        if (entry.intention) body("Tomorrow's intention", wrapAll(measure, entry.intention, WIDTH, 11));
      } else if (entry.body) {
        body(null, wrapAll(measure, entry.body, WIDTH, 11));
      }
      // "From your talk": each saved summary in a quiet sage box, newest first as on the entry.
      const summaries = entry.type === 'talk' ? [...talkSummariesOf(entry)].reverse() : [];
      if (summaries.length) {
        room(70);
        y += 4;
        text('From your talk', L, 10, COLORS.green700, true);
        y += 18;
        for (const s of summaries) {
          const pad = 11;
          const inner = WIDTH - pad * 2;
          const dateLine = formatLongDay(toLocalDay(s.createdAt));
          const content = wrapAll(measure, s.text, inner, 10.5);
          room(pad * 2 + 14 + 15.5 * Math.min(2, content.length));
          let box: Extract<BookItem, { kind: 'rect' }> = { kind: 'rect', x: L, y, w: WIDTH, h: 0, r: 12, fill: COLORS.tintSage };
          page.items.push(box);
          const closeBox = () => {
            box.h = y - box.y + pad - 4;
          };
          // A summary running onto the next page continues in a new box there (drawn before its text).
          const openBox = () => {
            box = { kind: 'rect', x: L, y: y - pad + 2, w: WIDTH, h: 0, r: 12, fill: COLORS.tintSage };
            page.items.push(box);
          };
          y += pad;
          text(dateLine, L + pad, 8.5, COLORS.inkSoft, true);
          y += 15;
          lines(content, 10.5, 15.5, COLORS.ink, false, L + pad, closeBox, () => {
            y += pad - 2;
            openBox();
          });
          closeBox();
          y += pad + 8;
        }
      }
    }
  }
  // The End.
  continued = '';
  startPage();
  sections.push({ kind: 'month', key: 'end', entries: 0, talks: 0, bodyIndex: pages.length - 1 });
  center('The End', 250, 30, COLORS.ink, true);
  page.items.push({ kind: 'rect', x: PAGE_W / 2 - 22, y: 296, w: 44, h: 4, r: 2, fill: COLORS.green500 });
  center(input.period.shape === 'all' ? 'Everything you wrote in Thrive, so far.' : `Your ${input.period.label} in Thrive.`, 316, 11, COLORS.inkSoft);
  return { pages, sections };
}

/** "2026-11-02T21:41:00Z" → that moment's day on this device ("2026-11-02"). */
function toLocalDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* ------------------------------------------------ contents ------------------------------------------------ */

type Row = { label: string; detail: string; pages: string; toPage: number; heading?: boolean };

function contentsRows(input: BookInput, sections: Section[], firstBody: number, total: number): Row[] {
  const startOf = (s: Section) => firstBody + s.bodyIndex; // 0-based page index
  const range = (i: number, list: Section[]) => {
    const start = startOf(list[i]);
    const next = list[i + 1];
    const end = next ? startOf(next) - 1 : total - 1;
    return end > start ? `${start + 1}–${end + 1}` : String(start + 1);
  };
  // "The End" isn't a section of its own: the last month runs to the final page.
  const months = sections.filter((s) => s.kind === 'month' && s.key !== 'end');
  const rows: Row[] = [];
  if (input.period.shape === 'month') {
    // One row per entry: date and title, and the page it starts on.
    for (const s of sections) {
      if (s.kind !== 'entry') continue;
      const e = s.entry;
      const title = e.type === 'talk' ? e.title || 'Untitled' : 'Quick entry';
      rows.push({ label: `${shortDay(e.date)} · ${title}`, detail: '', pages: String(startOf(s) + 1), toPage: startOf(s) });
    }
    return rows;
  }
  // One row per month (with a year heading for All time); the range runs to the page before the next month.
  let year = '';
  months.forEach((s, i) => {
    if (s.kind !== 'month' || s.key === 'end') return;
    const [yy, mm] = s.key.split('-').map(Number);
    if (input.period.shape === 'all' && String(yy) !== year) {
      year = String(yy);
      rows.push({ label: year, detail: '', pages: '', toPage: startOf(s), heading: true });
    }
    rows.push({ label: monthName(yy, mm - 1), detail: plural(s.entries, 'entry', 'entries'), pages: range(i, months), toPage: startOf(s) });
  });
  return rows;
}

function layoutContents(measure: Measure, rows: Row[]): BookPage[] {
  const pages: BookPage[] = [];
  let page: BookPage = { items: [] };
  let y = TOP;
  const start = (first: boolean) => {
    page = { items: [] };
    pages.push(page);
    y = TOP;
    const title = first ? 'Contents' : 'Contents, continued';
    page.items.push({ kind: 'text', x: L, y, text: title, size: first ? 22 : 12, bold: true, color: COLORS.ink });
    y += first ? 42 : 28;
  };
  start(true);
  for (const row of rows) {
    const h = row.heading ? 30 : 26;
    if (y + h > BOTTOM) start(false);
    if (row.heading) {
      page.items.push({ kind: 'text', x: L, y: y + 6, text: row.label, size: 12, bold: true, color: COLORS.green700 });
      page.items.push({ kind: 'link', x: L - 6, y: y + 2, w: WIDTH + 12, h: 24, toPage: row.toPage });
      y += h;
      continue;
    }
    const pagesW = measure(row.pages, 10.5, true);
    const detailW = row.detail ? measure(row.detail, 9.5) + 10 : 0;
    // A long label is shortened so the page number always shows.
    let label = row.label;
    while (measure(label, 11, false) > WIDTH - pagesW - detailW - 18 && label.length > 4) label = `${label.slice(0, -2).trimEnd()}…`;
    page.items.push({ kind: 'text', x: L, y: y + 5, text: label, size: 11, color: COLORS.ink });
    if (row.detail) page.items.push({ kind: 'text', x: L + measure(label, 11) + 10, y: y + 6, text: row.detail, size: 9.5, color: COLORS.inkSoft });
    page.items.push({ kind: 'text', x: R - pagesW, y: y + 5, text: row.pages, size: 10.5, bold: true, color: COLORS.green700 });
    page.items.push({ kind: 'rect', x: L, y: y + h - 2, w: WIDTH, h: 0.8, r: 0, fill: COLORS.sand });
    page.items.push({ kind: 'link', x: L - 6, y, w: WIDTH + 12, h, toPage: row.toPage });
    y += h;
  }
  return pages;
}

/* ------------------------------------------------ the cover ------------------------------------------------ */

function layoutCover(measure: Measure, input: BookInput, total: number): BookPage {
  const items: BookItem[] = [];
  const center = (t: string, y: number, size: number, color: string, bold = false) => items.push({ kind: 'text', x: PAGE_W / 2 - measure(t, size, bold) / 2, y, text: t, size, bold, color });
  let y = 92;
  items.push({ kind: 'rect', x: PAGE_W / 2 - 22, y, w: 44, h: 4, r: 2, fill: COLORS.green500 });
  y += 26;
  for (const line of wrapAll(measure, input.period.title, WIDTH - 20, 28, true)) {
    center(line, y, 28, COLORS.ink, true);
    y += 36;
  }
  y += 8;
  if (input.userName.trim()) {
    center(input.userName.trim(), y, 14, COLORS.green700, true);
    y += 28;
  }
  if (input.pet) {
    items.push({ kind: 'image', x: PAGE_W / 2 - 70, y: y + 6, w: 140, h: 140, src: input.pet.src });
    y += 152;
    center(input.pet.label, y, 10, COLORS.inkSoft, true);
    y += 26;
  } else y += 40;
  const first = input.entries[0]?.date ?? input.period.start;
  const last = input.entries.at(-1)?.date ?? input.period.end;
  const from = input.period.shape === 'all' ? first : input.period.start;
  const to = input.period.shape === 'all' ? last : input.period.end < input.today ? input.period.end : input.today;
  const range = from === to ? formatLongDay(from) : `${formatLongDay(from).replace(/^\w+, /, '')} – ${formatLongDay(to).replace(/^\w+, /, '')}`;
  center(range, Math.max(y, 430), 10.5, COLORS.ink);
  center(`${plural(input.entries.length, 'entry', 'entries')} · ${plural(total, 'page')}`, Math.max(y, 430) + 20, 10.5, COLORS.inkSoft);
  return { items };
}

/* ------------------------------------------------ the whole book ------------------------------------------------ */

/** Every page of the book, numbered, with working contents links. */
export async function layoutBook(input: BookInput): Promise<LaidOutBook> {
  const doc = await newDoc();
  const measure: Measure = (t, size, bold) => {
    doc.setFont('Nunito', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    return doc.getTextWidth(t);
  };
  const body = layoutBody(measure, input);
  // Contents: written with real page numbers; repeated until its own length stops changing.
  let k = 1;
  let contents: BookPage[] = [];
  for (let i = 0; i < 6; i++) {
    const total = 1 + k + body.pages.length;
    contents = layoutContents(measure, contentsRows(input, body.sections, 1 + k, total));
    if (contents.length === k) break;
    k = contents.length;
  }
  const total = 1 + contents.length + body.pages.length;
  const pages = [layoutCover(measure, input, total), ...contents, ...body.pages];
  // The printed page number, at the foot of every page.
  pages.forEach((p, i) => {
    const t = String(i + 1);
    p.items.push({ kind: 'text', x: PAGE_W / 2 - measure(t, 9) / 2, y: FOOTER_Y, text: t, size: 9, color: COLORS.inkFaint });
  });
  return { pages, title: input.period.title, fileName: `thrive-book-${input.period.slug}.pdf` };
}

/* ------------------------------------------------ the PDF ------------------------------------------------ */

async function imageData(src: string): Promise<string | null> {
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = src;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 420;
    canvas.height = Math.round((420 * img.naturalHeight) / img.naturalWidth) || 420;
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

/** The same pages as a PDF: same cover, contents (with page links), order and styling. Returns the file. */
export async function bookPdf(book: LaidOutBook): Promise<Blob> {
  const doc = await newDoc();
  const images = new Map<string, string | null>();
  for (const p of book.pages) for (const it of p.items) if (it.kind === 'image' && !images.has(it.src)) images.set(it.src, await imageData(it.src));
  book.pages.forEach((p, i) => {
    if (i > 0) doc.addPage([PAGE_W, PAGE_H], 'portrait');
    doc.setFillColor(COLORS.cream);
    doc.rect(0, 0, PAGE_W, PAGE_H, 'F');
    doc.setFillColor(COLORS.white);
    doc.roundedRect(PANEL, PANEL, PAGE_W - PANEL * 2, PAGE_H - PANEL * 2, 22, 22, 'F');
    for (const it of p.items) {
      if (it.kind === 'rect') {
        doc.setFillColor(it.fill);
        if (it.r > 0) doc.roundedRect(it.x, it.y, it.w, it.h, it.r, it.r, 'F');
        else doc.rect(it.x, it.y, it.w, it.h, 'F');
      } else if (it.kind === 'text') {
        doc.setFont('Nunito', it.bold ? 'bold' : 'normal');
        doc.setFontSize(it.size);
        doc.setTextColor(it.color);
        doc.text(it.text, it.x, it.y, { baseline: 'top' });
      } else if (it.kind === 'image') {
        const data = images.get(it.src);
        if (data) doc.addImage(data, 'PNG', it.x, it.y, it.w, it.h);
      } else if (it.kind === 'link') {
        doc.link(it.x, it.y, it.w, it.h, { pageNumber: it.toPage + 1 });
      }
    }
  });
  doc.setProperties({ title: book.title, creator: 'Thrive' });
  return doc.output('blob');
}
