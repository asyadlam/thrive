/*
  Thrive Book layout: turns entries into fixed-size pages (A5, in points), once, so the in-app viewer and the PDF
  show exactly the same pages with the same page numbers. Text is measured with the same Nunito font files the
  PDF embeds, so a line that fits on screen fits in the PDF too. Loaded only when a book is made (it brings jsPDF).

  Order: cover, contents, then only what was ticked, in this order: journal entries (a divider page per month, each
  entry starting on a new page), quick entries (a chapter of their own, several to a page), dreams and nightmares
  (a chapter of their own, each on a new page), the health journey summary (a chapter page and one page of
  numbers and a curve), then "The End". The whole body is laid out first; the contents pages are then written
  with the real page numbers (counting the cover and the contents pages themselves), repeated until the number
  of contents pages is stable.
*/
import { jsPDF } from 'jspdf';
import regularUrl from '../assets/fonts/Nunito_400Regular.ttf?url';
import boldUrl from '../assets/fonts/Nunito_700Bold.ttf?url';
import { formatLongDay, talkSummariesOf, type JournalEntry } from './journal';
import { foodTotals, type HealthDay } from './health';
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
  | { kind: 'link'; x: number; y: number; w: number; h: number; toPage: number }
  /** A straight line (the health curve and its target line); `dash` is [on, off] in points. */
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; color: string; width: number; dash?: [number, number] };

export type BookPage = { items: BookItem[] };

export type BookInput = {
  period: BookPeriod;
  /** Only what was ticked: an empty list (or null health) leaves that part out of the book. */
  journal: JournalEntry[];
  quick: JournalEntry[];
  dreams: JournalEntry[];
  health: { days: HealthDay[]; calorieTarget: number } | null;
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

/** The parts a book can have, in book order ("end" is The End page: a boundary, never a row of its own). */
type Part = 'journal' | 'quick' | 'dreams' | 'health' | 'end';
const PART_TITLE: Record<Exclude<Part, 'end'>, string> = {
  journal: 'Journal entries',
  quick: 'Quick entries',
  dreams: 'Dreams and nightmares',
  health: 'My health journey',
};

/**
 * Where things start in the body (index into the body's pages), for the contents: a part, a month inside a part,
 * or one entry. `fresh` is false when it starts partway down a page another month shares (quick entries).
 */
type Mark = { part: Part; level: 0 | 1 | 2; label: string; detail: string; bodyIndex: number; fresh: boolean; date?: string };

/** A dream is a "Nightmare" when its own words say so; otherwise a "Dream". (Dreams have no field for this.) */
export const dreamKind = (e: JournalEntry) =>
  /nightmare/i.test(e.type === 'talk' ? `${e.title} ${e.body}` : `${e.note} ${e.positives.join(' ')} ${e.intention}`) ? 'Nightmare' : 'Dream';

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

/** A day's calories, or null when none were logged (foods without numbers count as not logged). */
function dayCalories(d: HealthDay): number | null {
  if (d.foods?.length) return d.foods.some((f) => f.calories !== null) ? foodTotals(d.foods).calories : null;
  return d.calories;
}

/** The health numbers for a period, from logged days only. */
export function healthStats(days: HealthDay[]) {
  const avg = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
  const calories = days.map(dayCalories).filter((c): c is number => c !== null);
  const totals = days.map((d) => (d.foods?.length ? foodTotals(d.foods) : null));
  const protein = totals.map((t) => t?.protein ?? null).filter((v): v is number => v !== null);
  const added = totals.map((t) => t?.addedSugar ?? null).filter((v): v is number => v !== null);
  const steps = days.map((d) => d.steps).filter((v): v is number => v !== null);
  return {
    days: days.length,
    calories: { avg: avg(calories), days: calories.length },
    protein: { avg: avg(protein), days: protein.length },
    addedSugar: { avg: avg(added), days: added.length },
    steps: { total: steps.reduce((a, b) => a + b, 0), days: steps.length },
    gym: days.filter((d) => /\bgym\b/i.test(d.exercise)).length,
    dance: days.filter((d) => /\bdanc/i.test(d.exercise)).length,
    stretch: days.filter((d) => d.stretch).length,
  };
}

/** Calendar maths on "YYYY-MM-DD" keys (local noon, so daylight saving never shifts a day). */
const dayMs = (key: string) => new Date(`${key}T12:00:00`).getTime();
const keyOf = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const DAY = 86_400_000;

/** The points of the calories curve: each day (month book) or each week's average (year and all time). Null = gap. */
export function caloriePoints(input: BookInput, days: HealthDay[]): { points: { key: string; value: number | null }[]; weekly: boolean } {
  const byDay = new Map<string, number>();
  for (const d of days) {
    const c = dayCalories(d);
    if (c !== null) byDay.set(d.date, c);
  }
  const { period } = input;
  if (period.shape === 'month') {
    const points: { key: string; value: number | null }[] = [];
    for (let t = dayMs(period.start); keyOf(t) <= period.end; t += DAY) points.push({ key: keyOf(t), value: byDay.get(keyOf(t)) ?? null });
    return { points, weekly: false };
  }
  const first = period.shape === 'year' ? period.start : (days[0]?.date ?? input.today);
  const last = period.shape === 'year' ? period.end : (days.at(-1)?.date ?? input.today);
  const points: { key: string; value: number | null }[] = [];
  for (let t = dayMs(first); keyOf(t) <= last; t += 7 * DAY) {
    const week: number[] = [];
    for (let i = 0; i < 7; i++) {
      const v = byDay.get(keyOf(t + i * DAY));
      if (v !== undefined) week.push(v);
    }
    points.push({ key: keyOf(t), value: week.length ? week.reduce((a, b) => a + b, 0) / week.length : null });
  }
  return { points, weekly: true };
}

function layoutBody(measure: Measure, input: BookInput): { pages: BookPage[]; marks: Mark[] } {
  const pages: BookPage[] = [];
  const marks: Mark[] = [];
  let page: BookPage = { items: [] };
  let y = TOP;
  /** The small line at the top of a page something runs onto ("Nov 3 · continued", "Quick entries"). */
  let continued = '';
  const startPage = () => {
    page = { items: [] };
    pages.push(page);
    y = TOP;
  };
  const mark = (part: Part, level: Mark['level'], label: string, detail = '', date?: string) =>
    marks.push({ part, level, label, detail, bodyIndex: pages.length - 1, fresh: y <= TOP + 30, date });
  const text = (t: string, x: number, size: number, color: string, bold = false) => page.items.push({ kind: 'text', x, y, text: t, size, bold, color });
  const center = (t: string, ty: number, size: number, color: string, bold = false) =>
    page.items.push({ kind: 'text', x: PAGE_W / 2 - measure(t, size, bold) / 2, y: ty, text: t, size, bold, color });
  /** Room for `h` more points on this page, or a fresh page (with the running line if something continues). */
  const room = (h: number, onBreak?: () => void) => {
    if (y + h <= BOTTOM) return false;
    onBreak?.();
    startPage();
    if (continued) {
      text(continued, L, 8.5, COLORS.inkFaint, true);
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
  const pill = (label: string, x: number, fill: string, color: string) => {
    const w = measure(label, 9.5, true) + 18;
    page.items.push({ kind: 'rect', x, y, w, h: 19, r: 9.5, fill });
    page.items.push({ kind: 'text', x: x + 9, y: y + 4.5, text: label, size: 9.5, bold: true, color });
    return w;
  };
  /** A divider page: a sage bar, a big title, and small lines under it. */
  const divider = (title: string, sub: string, line: string) => {
    continued = '';
    startPage();
    page.items.push({ kind: 'rect', x: PAGE_W / 2 - 22, y: 218, w: 44, h: 4, r: 2, fill: COLORS.green500 });
    let ty = 238;
    for (const t of wrapAll(measure, title, WIDTH - 20, 30, true)) {
      center(t, ty, 30, COLORS.ink, true);
      ty += 38;
    }
    if (sub) center(sub, ty + 4, 14, COLORS.inkSoft, true);
    if (line) center(line, ty + 34, 11, COLORS.green700);
  };
  const byMonth = (list: JournalEntry[]) => {
    const months: { key: string; entries: JournalEntry[] }[] = [];
    for (const e of list) {
      const k = monthKey(e.date);
      if (months.at(-1)?.key !== k) months.push({ key: k, entries: [] });
      months.at(-1)!.entries.push(e);
    }
    return months;
  };
  const monthLabel = (key: string) => {
    const [yy, mm] = key.split('-').map(Number);
    return input.period.shape === 'all' ? `${monthName(yy, mm - 1)} ${yy}` : monthName(yy, mm - 1);
  };
  const periodLine = input.period.shape === 'all' ? 'All time' : input.period.label;

  /** One entry on its own page(s): date, an optional label pill, title or mood, the words, its talk summaries. */
  const fullEntry = (entry: JournalEntry, onStart: () => void, label?: { text: string; fill: string; color: string }) => {
    continued = '';
    startPage();
    onStart();
    continued = `${shortDay(entry.date)} · continued`;
    text(dayLabel(entry.date), L, 9.5, COLORS.inkSoft, true);
    y += 20;
    if (label || (entry.type === 'quick' && entry.mood)) {
      let x = L;
      if (label) x += pill(label.text, x, label.fill, label.color) + 6;
      if (entry.type === 'quick' && entry.mood) pill(entry.mood, x, COLORS.green100, COLORS.green700);
      y += 31;
    }
    if (entry.type === 'talk' && entry.title) {
      lines(wrapAll(measure, entry.title, WIDTH, 17, true), 17, 22, COLORS.ink, true);
      y += 6;
    }
    // The entry, exactly as written.
    const body = (heading: string | null, content: string[]) => {
      if (heading) {
        room(34);
        text(heading, L, 8.5, COLORS.inkSoft, true);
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
  };

  /* ---------- Journal entries: a divider page per month, then each entry ---------- */
  let firstJournal = true;
  for (const m of byMonth(input.journal)) {
    const [yy, mm] = m.key.split('-').map(Number);
    const talks = talkCount(m.entries);
    divider(monthName(yy, mm - 1), String(yy), `${plural(m.entries.length, 'entry', 'entries')}${talks ? ` · ${plural(talks, 'talk')}` : ''}`);
    if (firstJournal) mark('journal', 0, PART_TITLE.journal, plural(input.journal.length, 'entry', 'entries'));
    firstJournal = false;
    mark('journal', 1, monthLabel(m.key), plural(m.entries.length, 'entry', 'entries'));
    for (const entry of m.entries) {
      fullEntry(entry, () => mark('journal', 2, `${shortDay(entry.date)} · ${entry.type === 'talk' ? entry.title || 'Untitled' : 'Quick entry'}`, '', entry.date));
    }
  }

  /* ---------- Quick entries: lighter, several to a page, in date order ---------- */
  if (input.quick.length) {
    divider(PART_TITLE.quick, periodLine, plural(input.quick.length, 'quick entry', 'quick entries'));
    mark('quick', 0, PART_TITLE.quick, plural(input.quick.length, 'entry', 'entries'));
    startPage();
    continued = PART_TITLE.quick;
    text(PART_TITLE.quick, L, 8.5, COLORS.inkFaint, true);
    y += 22;
    for (const m of byMonth(input.quick)) {
      // A small month heading (not a page of its own), kept with at least the first entry under it.
      if (input.period.shape !== 'month') {
        room(90);
        mark('quick', 1, monthLabel(m.key), plural(m.entries.length, 'entry', 'entries'));
        text(monthLabel(m.key), L, 12.5, COLORS.green700, true);
        y += 26;
      }
      for (const e of m.entries) {
        if (e.type !== 'quick') continue;
        const note = e.note ? wrapAll(measure, e.note, WIDTH, 10.5) : [];
        const positives = e.positives.map((p) => wrapAll(measure, p, WIDTH - 13, 10.5));
        const intention = e.intention ? wrapAll(measure, e.intention, WIDTH, 10.5) : [];
        const height =
          24 + note.length * 15.5 + positives.flat().length * 15.5 + (positives.length ? 4 : 0) + (intention.length ? 14 + intention.length * 15.5 : 0) + 22;
        // Kept whole on one page when it fits on one; a very long one flows on.
        if (height <= BOTTOM - TOP - 22) room(height);
        else room(60);
        mark('quick', 2, `${shortDay(e.date)} · Quick entry${e.mood ? ` · ${e.mood}` : ''}`, '', e.date);
        text(dayLabel(e.date), L, 9.5, COLORS.inkSoft, true);
        if (e.mood) {
          const w = measure(e.mood, 9, true) + 16;
          page.items.push({ kind: 'rect', x: R - w, y: y - 3.5, w, h: 17, r: 8.5, fill: COLORS.green100 });
          page.items.push({ kind: 'text', x: R - w + 8, y: y + 0.5, text: e.mood, size: 9, bold: true, color: COLORS.green700 });
        }
        y += 24;
        lines(note, 10.5, 15.5, COLORS.ink);
        if (positives.length) {
          for (const p of positives) {
            room(15.5);
            text('•', L, 10.5, COLORS.green500, true);
            lines(p, 10.5, 15.5, COLORS.ink, false, L + 13);
          }
          y += 4;
        }
        if (intention.length) {
          room(30);
          text("Tomorrow's intention", L, 8, COLORS.inkSoft, true);
          y += 14;
          lines(intention, 10.5, 15.5, COLORS.ink);
        }
        y += 8;
        page.items.push({ kind: 'rect', x: L, y, w: WIDTH, h: 0.8, r: 0, fill: COLORS.sand });
        y += 14;
      }
    }
  }

  /* ---------- Dreams and nightmares: a chapter of their own, each on a new page ---------- */
  if (input.dreams.length) {
    const nightmares = input.dreams.filter((d) => dreamKind(d) === 'Nightmare').length;
    const dreams = input.dreams.length - nightmares;
    const counts = [dreams ? plural(dreams, 'dream') : '', nightmares ? plural(nightmares, 'nightmare') : ''].filter(Boolean).join(' · ');
    divider(PART_TITLE.dreams, periodLine, counts);
    mark('dreams', 0, PART_TITLE.dreams, plural(input.dreams.length, 'entry', 'entries'));
    for (const m of byMonth(input.dreams)) {
      let first = true;
      for (const d of m.entries) {
        const kind = dreamKind(d);
        const onStart = () => {
          if (first && input.period.shape !== 'month') mark('dreams', 1, monthLabel(m.key), plural(m.entries.length, 'entry', 'entries'));
          first = false;
          mark('dreams', 2, `${shortDay(d.date)} · ${kind}${d.type === 'talk' && d.title ? `: ${d.title}` : ''}`, '', d.date);
        };
        fullEntry(d, onStart, kind === 'Nightmare' ? { text: kind, fill: COLORS.sand, color: COLORS.ink } : { text: kind, fill: COLORS.tintSage, color: COLORS.green700 });
      }
    }
  }

  /* ---------- My health journey: a chapter page, then one page of numbers and a curve ---------- */
  if (input.health && input.health.days.length) {
    const { days, calorieTarget } = input.health;
    const st = healthStats(days);
    divider(PART_TITLE.health, periodLine, `${plural(st.days, 'day')} logged`);
    mark('health', 0, PART_TITLE.health, '');
    continued = '';
    startPage();
    text(PART_TITLE.health, L, 17, COLORS.ink, true);
    y += 24;
    text(`${periodLine} · over ${plural(st.days, 'day')} logged`, L, 9.5, COLORS.inkSoft, true);
    y += 24;

    // The numbers: two tiles a row, each worked out only from the days that have it.
    const over = (n: number) => `over ${plural(n, 'day')} logged`;
    const tiles: { label: string; value: string; sub: string }[] = [
      { label: 'Days logged', value: fmt(st.days), sub: input.period.shape === 'all' ? 'so far' : `in ${input.period.label}` },
      {
        label: 'Average calories',
        value: st.calories.avg === null ? 'Not logged' : fmt(st.calories.avg),
        sub: `target ${fmt(calorieTarget)}${st.calories.days ? ` · ${over(st.calories.days)}` : ''}`,
      },
      { label: 'Average protein', value: st.protein.avg === null ? 'Not logged' : `${fmt(st.protein.avg)} g`, sub: st.protein.days ? over(st.protein.days) : '' },
      { label: 'Average added sugar', value: st.addedSugar.avg === null ? 'Not logged' : `${fmt(st.addedSugar.avg)} g`, sub: st.addedSugar.days ? over(st.addedSugar.days) : '' },
      { label: 'Total steps', value: st.steps.days ? fmt(st.steps.total) : 'Not logged', sub: st.steps.days ? over(st.steps.days) : '' },
      { label: 'Gym days', value: fmt(st.gym), sub: '' },
      { label: 'Dance days', value: fmt(st.dance), sub: '' },
      { label: 'Stretch days', value: fmt(st.stretch), sub: '' },
    ];
    const gap = 8;
    const tw = (WIDTH - gap) / 2;
    const th = 50;
    tiles.forEach((t, i) => {
      const x = L + (i % 2) * (tw + gap);
      const ty = y + Math.floor(i / 2) * (th + gap);
      page.items.push({ kind: 'rect', x, y: ty, w: tw, h: th, r: 12, fill: COLORS.tintSage });
      page.items.push({ kind: 'text', x: x + 11, y: ty + 8, text: t.label, size: 8.5, bold: true, color: COLORS.inkSoft });
      const small = t.value === 'Not logged';
      page.items.push({ kind: 'text', x: x + 11, y: ty + (small ? 22 : 20), text: t.value, size: small ? 11 : 15, bold: true, color: small ? COLORS.inkSoft : COLORS.ink });
      if (t.sub) {
        let sub = t.sub;
        while (measure(sub, 7.5) > tw - 22 && sub.length > 4) sub = `${sub.slice(0, -2).trimEnd()}…`;
        page.items.push({ kind: 'text', x: x + 11, y: ty + 37, text: sub, size: 7.5, color: COLORS.inkSoft });
      }
    });
    y += Math.ceil(tiles.length / 2) * (th + gap) + 14;

    // The calories curve: a sage line, a dashed line at the target, gaps where nothing was logged.
    const { points, weekly } = caloriePoints(input, days);
    text(weekly ? 'Calories, weekly averages' : 'Calories each day', L, 10, COLORS.green700, true);
    y += 18;
    const values = points.map((p) => p.value).filter((v): v is number => v !== null);
    if (!values.length) {
      text('No calories logged in this period.', L, 10, COLORS.inkSoft);
      y += 20;
    } else {
      const top = y + 4;
      const ch = 118;
      const left = L + 34;
      const right = R - 4;
      const step = 500;
      const yMax = Math.max(step, Math.ceil((Math.max(...values, calorieTarget) * 1.1) / step) * step);
      const yOf = (v: number) => top + ch - (v / yMax) * ch;
      const xOf = (i: number) => (points.length === 1 ? (left + right) / 2 : left + (i / (points.length - 1)) * (right - left));
      // Quiet guides at 0, half and the top, labelled at the left.
      for (const v of [0, yMax / 2, yMax]) {
        page.items.push({ kind: 'rect', x: left, y: yOf(v), w: right - left, h: 0.6, r: 0, fill: COLORS.sand });
        const t = fmt(v);
        page.items.push({ kind: 'text', x: left - 6 - measure(t, 7.5), y: yOf(v) - 3.5, text: t, size: 7.5, color: COLORS.inkFaint });
      }
      // The target, dashed, with its label just above at the right.
      const ty = yOf(calorieTarget);
      page.items.push({ kind: 'line', x1: left, y1: ty, x2: right, y2: ty, color: COLORS.inkSoft, width: 1, dash: [4, 3] });
      const tl = `Target ${fmt(calorieTarget)}`;
      page.items.push({ kind: 'text', x: right - measure(tl, 7.5, true), y: ty - 11, text: tl, size: 7.5, bold: true, color: COLORS.inkSoft });
      // The line itself: joined only between neighbours that both have a number.
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1].value;
        const b = points[i].value;
        if (a !== null && b !== null) page.items.push({ kind: 'line', x1: xOf(i - 1), y1: yOf(a), x2: xOf(i), y2: yOf(b), color: COLORS.green500, width: 1.8 });
      }
      points.forEach((p, i) => {
        if (p.value !== null) page.items.push({ kind: 'rect', x: xOf(i) - 2, y: yOf(p.value) - 2, w: 4, h: 4, r: 2, fill: COLORS.green700 });
      });
      // Dates along the bottom.
      const ticks: { i: number; label: string }[] = [];
      if (!weekly) {
        for (const d of [1, 8, 15, 22]) ticks.push({ i: d - 1, label: d === 1 ? shortDay(points[0].key) : String(d) });
        ticks.push({ i: points.length - 1, label: String(points.length) });
      } else {
        const count = Math.min(5, points.length);
        for (let k = 0; k < count; k++) {
          const i = count === 1 ? 0 : Math.round((k / (count - 1)) * (points.length - 1));
          const [py, pm, pd] = points[i].key.split('-').map(Number);
          const label = input.period.shape === 'all'
            ? new Date(py, pm - 1, pd).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
            : shortDay(points[i].key);
          ticks.push({ i, label });
        }
      }
      for (const t of ticks) {
        const w = measure(t.label, 7.5);
        const x = Math.min(Math.max(xOf(t.i) - w / 2, left - 6), right - w + 4);
        page.items.push({ kind: 'text', x, y: top + ch + 6, text: t.label, size: 7.5, color: COLORS.inkFaint });
      }
      y = top + ch + 24;
      const note = weekly
        ? 'Each point is the average of the days logged that week. Weeks with nothing logged are left as gaps.'
        : 'Days with nothing logged are left as gaps.';
      for (const ln of wrapAll(measure, note, WIDTH, 8.5)) {
        text(ln, L, 8.5, COLORS.inkSoft);
        y += 13;
      }
    }
  }

  // The End.
  continued = '';
  startPage();
  mark('end', 0, '', '');
  center('The End', 250, 30, COLORS.ink, true);
  page.items.push({ kind: 'rect', x: PAGE_W / 2 - 22, y: 296, w: 44, h: 4, r: 2, fill: COLORS.green500 });
  center(input.period.shape === 'all' ? 'Everything you wrote in Thrive, so far.' : `Your ${input.period.label} in Thrive.`, 316, 11, COLORS.inkSoft);
  return { pages, marks };
}

/** "2026-11-02T21:41:00Z" → that moment's day on this device ("2026-11-02"). */
function toLocalDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* ------------------------------------------------ contents ------------------------------------------------ */

type Row = { label: string; detail: string; pages: string; toPage: number; heading?: boolean };

/**
 * The contents rows. Each part that's in the book gets a heading row (with its pages) when the book has more than
 * one part, then: a month book lists each entry; a year or all-time book lists each month. The health journey is
 * one row. "The End" is never a row, and no range runs into it.
 */
function contentsRows(input: BookInput, marks: Mark[], firstBody: number): Row[] {
  const startOf = (m: Mark) => firstBody + m.bodyIndex; // 0-based page index
  const range = (i: number) => {
    const m = marks[i];
    const start = startOf(m);
    let j = i + 1;
    while (j < marks.length && marks[j].level > m.level) j++;
    const next = marks[j];
    // Ends on the page before the next one starts, or on that same page when the next starts partway down it.
    const end = next ? Math.max(start, startOf(next) - (next.fresh ? 1 : 0)) : start;
    return end > start ? `${start + 1}–${end + 1}` : String(start + 1);
  };
  const parts = marks.filter((m) => m.level === 0 && m.part !== 'end');
  const several = parts.length > 1;
  const rows: Row[] = [];
  marks.forEach((m, i) => {
    if (m.part === 'end') return;
    if (m.level === 0) {
      if (several || m.part === 'health') rows.push({ label: m.label, detail: m.part === 'health' ? '' : m.detail, pages: range(i), toPage: startOf(m), heading: true });
      return;
    }
    const wanted = input.period.shape === 'month' ? 2 : 1;
    if (m.level !== wanted) return;
    rows.push({ label: m.label, detail: m.detail, pages: m.level === 2 ? String(startOf(m) + 1) : range(i), toPage: startOf(m) });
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
  rows.forEach((row, i) => {
    const h = row.heading ? 32 : 26;
    // A heading never sits alone at the foot of a page.
    const keep = row.heading && rows[i + 1] && !rows[i + 1].heading ? 26 : 0;
    if (y + h + keep > BOTTOM) start(false);
    const size = row.heading ? 12 : 11;
    const color = row.heading ? COLORS.green700 : COLORS.ink;
    const ty = y + (row.heading ? 8 : 5);
    const pagesW = row.pages ? measure(row.pages, 10.5, true) : 0;
    const detailW = row.detail ? measure(row.detail, 9.5) + 10 : 0;
    // A long label is shortened so the page number always shows.
    let label = row.label;
    while (measure(label, size, row.heading) > WIDTH - pagesW - detailW - 18 && label.length > 4) label = `${label.slice(0, -2).trimEnd()}…`;
    page.items.push({ kind: 'text', x: L, y: ty, text: label, size, bold: row.heading, color });
    if (row.detail) page.items.push({ kind: 'text', x: L + measure(label, size, row.heading) + 10, y: ty + 1.5, text: row.detail, size: 9.5, color: COLORS.inkSoft });
    if (row.pages) page.items.push({ kind: 'text', x: R - pagesW, y: ty + (row.heading ? 1 : 0), text: row.pages, size: 10.5, bold: true, color: COLORS.green700 });
    if (!row.heading) page.items.push({ kind: 'rect', x: L, y: y + h - 2, w: WIDTH, h: 0.8, r: 0, fill: COLORS.sand });
    page.items.push({ kind: 'link', x: L - 6, y: y + (row.heading ? 4 : 0), w: WIDTH + 12, h: row.heading ? h - 4 : h, toPage: row.toPage });
    y += h;
  });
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
  // The dates it covers (for All time: from the first thing in the book to the last).
  const dates = [...input.journal, ...input.quick, ...input.dreams].map((e) => e.date).concat(input.health?.days.map((d) => d.date) ?? []).sort();
  const first = dates[0] ?? input.today;
  const last = dates.at(-1) ?? input.today;
  const from = input.period.shape === 'all' ? first : input.period.start;
  const to = input.period.shape === 'all' ? last : input.period.end < input.today ? input.period.end : input.today;
  const range = from === to ? formatLongDay(from) : `${formatLongDay(from).replace(/^\w+, /, '')} – ${formatLongDay(to).replace(/^\w+, /, '')}`;
  let cy = Math.max(y, 430);
  center(range, cy, 10.5, COLORS.ink);
  cy += 20;
  // What's inside, only what was ticked: "12 journal entries · 30 quick entries · 4 dreams · 64 pages".
  const dreamCount = input.dreams.length;
  const parts = [
    input.journal.length ? plural(input.journal.length, 'journal entry', 'journal entries') : '',
    input.quick.length ? plural(input.quick.length, 'quick entry', 'quick entries') : '',
    dreamCount ? plural(dreamCount, 'dream') : '',
    input.health?.days.length ? 'health journey' : '',
    plural(total, 'page'),
  ].filter(Boolean);
  // Wrapped only between the parts, so "15 pages" never splits.
  const lines: string[] = [];
  for (const part of parts) {
    const joined = lines.length ? `${lines.at(-1)} · ${part}` : part;
    if (lines.length && measure(joined, 10.5) <= WIDTH - 20) lines[lines.length - 1] = joined;
    else lines.push(part);
  }
  for (const line of lines) {
    center(line, cy, 10.5, COLORS.inkSoft);
    cy += 16;
  }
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
    contents = layoutContents(measure, contentsRows(input, body.marks, 1 + k));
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
      } else if (it.kind === 'line') {
        doc.setDrawColor(it.color);
        doc.setLineWidth(it.width);
        doc.setLineCap(it.dash ? 'butt' : 'round');
        doc.setLineDashPattern(it.dash ?? [], 0);
        doc.line(it.x1, it.y1, it.x2, it.y2);
        doc.setLineDashPattern([], 0);
      }
    }
  });
  doc.setProperties({ title: book.title, creator: 'Thrive' });
  return doc.output('blob');
}
