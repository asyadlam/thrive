/*
  Thrive Book layout: turns entries into fixed-size pages (A5, in points), once, so the in-app viewer and the PDF
  show exactly the same pages with the same page numbers. Text is measured with the same Nunito font files the
  PDF embeds, so a line that fits on screen fits in the PDF too. Loaded only when a book is made (it brings jsPDF).

  Order, always the same: cover, contents (with a color key), then only the sections whose content was ticked:
  the Journal (a title page, then journal entries, dreams and nightmares mixed by day like one diary, each on its
  own page, a small month banner card on the first page of each month), Quick entries (a divider, then a card
  each, several to a page, in date order), the health journey summary (a divider and one page of number cards and
  a curve card), then "The End". Every page is a light wash of its section's color with the content on white
  cards ("Cozy cards"); the viewer and the PDF draw exactly the same items. The whole body is laid out first; the contents pages are then written
  with the real page numbers (counting the cover and the contents pages themselves), repeated until the number
  of contents pages is stable.
*/
import { GState, jsPDF } from 'jspdf';
import regularUrl from '../assets/fonts/Nunito_400Regular.ttf?url';
import boldUrl from '../assets/fonts/Nunito_700Bold.ttf?url';
import { formatLongDay, formatTalkSummaryDate, talkSummariesOf, type JournalEntry } from './journal';
import { foodTotals, type HealthDay } from './health';
import { monthName, type BookPeriod } from './bookData';

/* ------------------------------------------------ the page ------------------------------------------------ */

export const PAGE_W = 420;
export const PAGE_H = 595;
/* "Cozy cards": each page is a soft wash of its section's color, with the content on white rounded cards. */
const CARD_X = 30; // cards span the page between these margins
const CARD_W = PAGE_W - CARD_X * 2;
const CARD_TOP = 34; // where the first card on a page starts
const CARD_PAD = 18; // a card's content starts this far below its top edge
const CARD_GAP = 12; // between stacked cards
const L = CARD_X + 16; // text inside a card
const R = PAGE_W - L;
const WIDTH = R - L;
const BOTTOM = 524; // the last line of a card ends above this, so the page number sits on the tint below
const FOOTER_Y = 550;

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
  sand: '#E4E9E1', // thin rules and quiet chips: a cool sage-grey, no warm tones
};

export type BookItem =
  | { kind: 'text'; x: number; y: number; text: string; size: number; bold?: boolean; color: string }
  | { kind: 'rect'; x: number; y: number; w: number; h: number; r: number; fill: string; opacity?: number }
  | { kind: 'image'; x: number; y: number; w: number; h: number; src: string }
  | { kind: 'link'; x: number; y: number; w: number; h: number; toPage: number }
  /** A straight line (the health curve and its target line); `dash` is [on, off] in points. */
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; color: string; width: number; dash?: [number, number] };

/** One page: its background (the wash of its section's color) and what's on it. */
export type BookPage = { items: BookItem[]; bg: string };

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

const shortDay = (key: string) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const monthKey = (date: string) => date.slice(0, 7);

/**
 * A soft color for every kind of page. Color is only ever an accent (a band at the top, a thin strip down the
 * spine side, a small chip naming the kind, a tinted box): pages stay cream and white, text stays dark ink, and
 * every kind is also named in words, so the book reads the same printed in black and white.
 */
export const KINDS = {
  journal: { label: 'Journal entry', tint: '#DDEADF', accent: '#7FA98A' },
  quick: { label: 'Quick entry', tint: '#DDEBF6', accent: '#8DB3D4' }, // soft sky blue
  talk: { label: 'From your talk', tint: '#F6DEE8', accent: '#D78FAB' }, // soft rose, no orange in it
  dream: { label: 'Dream', tint: '#E6E0F1', accent: '#A99CC9' },
  nightmare: { label: 'Nightmare', tint: '#DCC8D8', accent: '#86627F' },
  health: { label: 'Health journey', tint: '#D9EBE8', accent: '#6E9F99' }, // dusty teal
} as const;
export type Kind = keyof typeof KINDS;

/** Each section's page background: a very light wash of its color, atmosphere only, never competing with text. */
export const WASH: Record<Kind, string> = {
  journal: '#EEF4ED',
  quick: '#ECF3FA',
  talk: '#F8EEF2',
  dream: '#F1EEF8',
  nightmare: '#F4ECF2',
  health: '#EAF4F2',
};

/**
 * The sections of a book, in this fixed order: the Journal (journal entries, dreams and nightmares, one diary in
 * date order), Quick entries, the health journey, then The End (a boundary, never a contents row).
 */
type Part = 'journal' | 'quick' | 'health' | 'end';
const JOURNAL_TITLE = 'Journal';
const QUICK_TITLE = 'Quick entries';
const HEALTH_TITLE = 'My health journey';

/**
 * Where things start in the body (index into the body's pages), for the contents: a part, a month, or one entry.
 * `fresh` is false when it starts partway down a page (quick entries share pages).
 */
type Mark = { part: Part; level: 0 | 1 | 2; label: string; detail: string; bodyIndex: number; fresh: boolean; kind?: Kind };

/** A dream or a nightmare, by the kind it was marked with (the bubbles on the writing page). */
export const dreamKind = (e: JournalEntry) => (e.kind === 'nightmare' ? 'Nightmare' : 'Dream');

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
    steps: { avg: avg(steps), days: steps.length },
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

/* ------------------------------------------------ cards ------------------------------------------------ */

/**
 * A white rounded card with a soft shadow, as rect items: three faint, slightly larger ink layers under the white
 * (so the viewer and the PDF draw the same shadow), then the card itself. Its height can be set later (resizeCard)
 * when the card is opened before its content is known.
 */
const SHADOW = [
  { d: 3, o: 0.025 },
  { d: 2, o: 0.035 },
  { d: 1, o: 0.05 },
];
type Rect = Extract<BookItem, { kind: 'rect' }>;
function cardRects(x: number, y: number, w: number, h: number, r = 16): Rect[] {
  const out: Rect[] = SHADOW.map(({ d, o }) => ({ kind: 'rect', x: x - d, y: y - d + 1.5, w: w + 2 * d, h: h + 2 * d, r: r + d, fill: COLORS.ink, opacity: o }));
  out.push({ kind: 'rect', x, y, w, h, r, fill: COLORS.white });
  return out;
}
const resizeCard = (rects: Rect[], h: number) => rects.forEach((rc, i) => (rc.h = h + (i < SHADOW.length ? 2 * SHADOW[i].d : 0)));

/** "Tuesday, November 24" (with the year in an all-time book). */
function cardDate(key: string, withYear: boolean): string {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}) });
}

function layoutBody(measure: Measure, input: BookInput): { pages: BookPage[]; marks: Mark[] } {
  const pages: BookPage[] = [];
  const marks: Mark[] = [];
  let page: BookPage = { items: [], bg: WASH.journal };
  let y = CARD_TOP;
  /** The card being filled, if any (closed at the foot of a page, and when its content ends). */
  let open: { rects: Rect[]; top: number } | null = null;
  /** How a card carries on when its content runs onto the next page (opens a "(continued)" card), if it does. */
  let carryOn: (() => void) | null = null;
  const startPage = (k: Kind) => {
    page = { items: [], bg: WASH[k] };
    pages.push(page);
    y = CARD_TOP;
  };
  const mark = (part: Part, level: Mark['level'], label: string, detail = '', k?: Kind) =>
    marks.push({ part, level, label, detail, bodyIndex: pages.length - 1, fresh: y <= CARD_TOP + 30, kind: k });
  const text = (t: string, x: number, size: number, color: string, bold = false) => page.items.push({ kind: 'text', x, y, text: t, size, bold, color });
  const center = (t: string, ty: number, size: number, color: string, bold = false) =>
    page.items.push({ kind: 'text', x: PAGE_W / 2 - measure(t, size, bold) / 2, y: ty, text: t, size, bold, color });
  /** Opens a card here (its padding included: content starts below its top edge). */
  const openCard = (x = CARD_X, w = CARD_W) => {
    const rects = cardRects(x, y, w, 0);
    page.items.push(...rects);
    open = { rects, top: y };
    y += CARD_PAD;
  };
  /** Closes the open card just under its last line; the next thing starts a gap below it. */
  const closeCard = () => {
    if (!open) return;
    resizeCard(open.rects, y - open.top + 6);
    y = open.top + open.rects[open.rects.length - 1].h + CARD_GAP;
    open = null;
  };
  /** The section color of the pages being written (a page that runs on keeps it). */
  let pageKind: Kind = 'journal';
  /** Room for `h` more points on this page; otherwise the card closes and carries on on a fresh page. */
  const room = (h: number) => {
    if (y + h <= BOTTOM) return false;
    const go = carryOn;
    const k = pageKind;
    closeCard();
    startPage(k);
    go?.();
    return true;
  };
  /** Lines of text, flowing onto new pages (in "(continued)" cards) as needed. Nothing is cut or shrunk. */
  const lines = (list: string[], size: number, lh: number, color: string, bold = false, x = L) => {
    for (const ln of list) {
      room(lh);
      if (ln) text(ln, x, size, color, bold);
      y += lh;
    }
  };
  /** A small chip naming something, in a kind's tint, with dark text. Returns its width. */
  const chip = (label: string, x: number, fill: string, size = 9.5) => {
    const w = measure(label, size, true) + 18;
    page.items.push({ kind: 'rect', x, y, w, h: size * 2, r: size, fill });
    page.items.push({ kind: 'text', x: x + 9, y: y + size * 0.47, text: label, size, bold: true, color: COLORS.ink });
    return w;
  };
  /** A card's heading, and on a carried-on card the quiet "(continued)" after it. */
  const heading = (t: string, size: number, x = L, cont = false) => {
    text(t, x, size, COLORS.ink, true);
    if (cont) page.items.push({ kind: 'text', x: x + measure(t, size, true) + 8, y: y + size * 0.3, text: '(continued)', size: 9, color: COLORS.inkFaint });
  };
  /** A centered white card: a short accent bar, a big title, a quiet line or two (dividers and The End). */
  const centerCard = (title: string, sub: string, line: string, accent: string) => {
    const titles = wrapAll(measure, title, CARD_W - 80, 30, true);
    const rows: string[] = [];
    for (const part of line ? line.split(' · ') : []) {
      const joined = rows.length ? `${rows.at(-1)} · ${part}` : part;
      if (rows.length && measure(joined, 11) <= CARD_W - 80) rows[rows.length - 1] = joined;
      else rows.push(part);
    }
    const h = 34 + titles.length * 38 + (sub ? 26 : 0) + rows.length * 16 + 30;
    const top = Math.round(PAGE_H / 2 - h / 2 - 20);
    page.items.push(...cardRects(CARD_X + 24, top, CARD_W - 48, h, 20));
    page.items.push({ kind: 'rect', x: PAGE_W / 2 - 22, y: top + 26, w: 44, h: 4, r: 2, fill: accent });
    let ty = top + 44;
    for (const t of titles) {
      center(t, ty, 30, COLORS.ink, true);
      ty += 38;
    }
    if (sub) {
      center(sub, ty, 14, COLORS.inkSoft, true);
      ty += 26;
    }
    for (const r of rows) {
      center(r, ty + 4, 11, COLORS.inkSoft);
      ty += 16;
    }
  };
  /** A divider page: the section's (or month's) tint, and its name on a white card. */
  const divider = (title: string, sub: string, line: string, k: Kind) => {
    carryOn = null;
    pageKind = k;
    startPage(k);
    centerCard(title, sub, line, KINDS[k].accent);
  };
  const monthLabel = (key: string) => {
    const [yy, mm] = key.split('-').map(Number);
    return input.period.shape === 'all' ? `${monthName(yy, mm - 1)} ${yy}` : monthName(yy, mm - 1);
  };
  const periodLine = input.period.shape === 'all' ? 'All time' : input.period.label;
  const withYear = input.period.shape === 'all';

  /** One entry on its own page(s): a white card (date, chips, title, the words), then its talk notes as cards. */
  const fullEntry = (entry: JournalEntry, k: Kind, onStart: () => void, banner?: { title: string; line: string; kind: Kind }) => {
    carryOn = null;
    pageKind = k;
    startPage(k);
    onStart();
    // A new month: a small white card across the top of its first page (instead of a page of its own).
    if (banner) {
      page.items.push(...cardRects(CARD_X, y, CARD_W, 62));
      page.items.push({ kind: 'rect', x: L, y: y + 15, w: 4, h: 32, r: 2, fill: KINDS[banner.kind].accent });
      page.items.push({ kind: 'text', x: L + 14, y: y + 13, text: banner.title, size: 19, bold: true, color: COLORS.ink });
      page.items.push({ kind: 'text', x: L + 14, y: y + 38, text: banner.line, size: 9.5, color: COLORS.inkSoft });
      y += 62 + CARD_GAP;
    }
    // The entry's card.
    const date = cardDate(entry.date, withYear);
    openCard();
    heading(date, 14);
    y += 24;
    carryOn = () => {
      openCard();
      heading(date, 14, L, true);
      y += 26;
    };
    {
      let x = L + chip(KINDS[k].label, L, KINDS[k].tint) + 6;
      if (entry.type === 'quick' && entry.mood) x += chip(entry.mood, x, COLORS.sand);
      y += 30;
    }
    if (entry.type === 'talk' && entry.title) {
      lines(wrapAll(measure, entry.title, WIDTH, 16, true), 16, 21, COLORS.ink, true);
      y += 6;
    }
    // The entry, exactly as written.
    const body = (label: string | null, content: string[]) => {
      if (label) {
        room(34);
        text(label, L, 8.5, COLORS.inkSoft, true);
        y += 15;
      }
      lines(content, 11, 16.5, COLORS.ink);
      y += 8;
    };
    if (entry.type === 'quick') {
      if (entry.positives.length) {
        room(34);
        text(entry.positives.length === 1 ? 'Positive' : 'Positives', L, 8.5, COLORS.inkSoft, true);
        y += 15;
        for (const p of entry.positives) {
          const wrapped = wrapAll(measure, p, WIDTH - 14, 11);
          room(16.5);
          text('•', L, 11, COLORS.inkSoft, true);
          lines(wrapped, 11, 16.5, COLORS.ink, false, L + 14);
        }
        y += 8;
      }
      if (entry.note) body('Short note', wrapAll(measure, entry.note, WIDTH, 11));
      if (entry.intention) body("Tomorrow's intention", wrapAll(measure, entry.intention, WIDTH, 11));
    } else if (entry.body) {
      body(null, wrapAll(measure, entry.body, WIDTH, 11));
    }
    carryOn = null;
    closeCard();

    // "From your talk": each saved summary its own smaller card under the entry, newest first as on the entry.
    const summaries = entry.type === 'talk' ? [...talkSummariesOf(entry)].reverse() : [];
    const nx = CARD_X + 18;
    const nw = CARD_W - 18;
    const inner = nw - 32;
    for (const s of summaries) {
      const content = wrapAll(measure, s.text, inner, 10.5);
      if (y + CARD_PAD + 44 + 15.5 * Math.min(2, content.length) > BOTTOM) {
        carryOn = null;
        startPage(k);
      }
      const dateLine = formatTalkSummaryDate(s.createdAt);
      openCard(nx, nw);
      chip(KINDS.talk.label, nx + 16, KINDS.talk.tint, 9);
      page.items.push({ kind: 'text', x: nx + 16 + measure(KINDS.talk.label, 9, true) + 26, y: y + 4.5, text: dateLine, size: 8.5, color: COLORS.inkSoft });
      y += 28;
      carryOn = () => {
        openCard(nx, nw);
        chip(KINDS.talk.label, nx + 16, KINDS.talk.tint, 9);
        page.items.push({ kind: 'text', x: nx + 16 + measure(KINDS.talk.label, 9, true) + 26, y: y + 4.5, text: '(continued)', size: 9, color: COLORS.inkFaint });
        y += 28;
      };
      lines(content, 10.5, 15.5, COLORS.ink, false, nx + 16);
      carryOn = null;
      closeCard();
    }
  };

  /* ---------- The Journal: journal entries, dreams and nightmares, one diary in date order ---------- */
  // Mixed by day, then by when each was written; each starts a page of its own and keeps its own colors and
  // label. Each month opens with a small banner card, in the tint of what the month mostly holds.
  type Item = { entry: JournalEntry; kind: Kind };
  const flow: Item[] = [
    ...input.journal.map((entry) => ({ entry, kind: 'journal' as Kind })),
    ...input.dreams.map((entry) => ({ entry, kind: (dreamKind(entry) === 'Nightmare' ? 'nightmare' : 'dream') as Kind })),
  ].sort((p, q) => p.entry.date.localeCompare(q.entry.date) || (p.entry.createdAt ?? '').localeCompare(q.entry.createdAt ?? ''));
  const months: { key: string; items: Item[] }[] = [];
  for (const it of flow) {
    const k = monthKey(it.entry.date);
    if (months.at(-1)?.key !== k) months.push({ key: k, items: [] });
    months.at(-1)!.items.push(it);
  }
  const countLine = (items: Item[]) => {
    const n = (k: Kind) => items.filter((i) => i.kind === k).length;
    return [
      n('journal') ? plural(n('journal'), 'journal entry', 'journal entries') : '',
      n('dream') ? plural(n('dream'), 'dream') : '',
      n('nightmare') ? plural(n('nightmare'), 'nightmare') : '',
    ]
      .filter(Boolean)
      .join(' · ');
  };
  /** What a month mostly holds (dreams and nightmares count together; the darker one only when it leads). */
  const monthKind = (items: Item[]): Kind => {
    const n = (k: Kind) => items.filter((i) => i.kind === k).length;
    const dreams = n('dream') + n('nightmare');
    if (n('journal') >= dreams) return 'journal';
    return n('nightmare') > n('dream') ? 'nightmare' : 'dream';
  };

  // The section's title page, like Quick entries and My health journey.
  if (flow.length) {
    divider(JOURNAL_TITLE, periodLine, countLine(flow), 'journal');
    mark('journal', 0, JOURNAL_TITLE, plural(flow.length, 'entry', 'entries'), 'journal');
  }
  for (const m of months) {
    const [yy, mm] = m.key.split('-').map(Number);
    // Each month opens with a banner on its first entry's page (a month book's title page already names it).
    const banner = input.period.shape === 'month' ? undefined : { title: `${monthName(yy, mm - 1)} ${yy}`, line: countLine(m.items), kind: monthKind(m.items) };
    let first = true;
    for (const it of m.items) {
      const e = it.entry;
      const title = e.type === 'talk' && e.title ? e.title : '';
      const label =
        it.kind === 'journal'
          ? `${shortDay(e.date)} · ${e.type === 'talk' ? title || 'Untitled' : 'Quick entry'}`
          : `${shortDay(e.date)} · ${KINDS[it.kind].label}${title ? `: ${title}` : ''}`;
      const opening = first;
      first = false;
      fullEntry(
        e,
        it.kind,
        () => {
          if (opening && banner) mark('journal', 1, monthLabel(m.key), plural(m.items.length, 'entry', 'entries'));
          mark('journal', 2, label, '', it.kind);
        },
        opening ? banner : undefined,
      );
    }
  }

  /* ---------- Quick entries: their own section after the Journal, a card each, several to a page ---------- */
  const quicks = input.quick.filter((e): e is Extract<JournalEntry, { type: 'quick' }> => e.type === 'quick');
  if (quicks.length) {
    divider(QUICK_TITLE, periodLine, plural(quicks.length, 'quick entry', 'quick entries'), 'quick');
    mark('quick', 0, QUICK_TITLE, plural(quicks.length, 'entry', 'entries'), 'quick');
    startPage('quick');
    let month = '';
    for (const e of quicks) {
      // In a year or all-time book, a small month heading on the tint (kept with at least the first card under it).
      if (input.period.shape !== 'month' && monthKey(e.date) !== month) {
        month = monthKey(e.date);
        carryOn = null;
        room(120);
        mark('quick', 1, monthLabel(month), plural(quicks.filter((q) => monthKey(q.date) === month).length, 'entry', 'entries'));
        text(monthLabel(month), L - 8, 13, COLORS.ink, true);
        y += 26;
      }
      const note = e.note ? wrapAll(measure, e.note, WIDTH, 10.5) : [];
      const positives = e.positives.map((p) => wrapAll(measure, p, WIDTH - 13, 10.5));
      const intention = e.intention ? wrapAll(measure, e.intention, WIDTH, 10.5) : [];
      const height =
        CARD_PAD + 22 + 28 + note.length * 15.5 + positives.flat().length * 15.5 + (positives.length ? 4 : 0) + (intention.length ? 14 + intention.length * 15.5 : 0) + 6;
      // Kept whole on one page when it fits on one; a very long one carries on in a "(continued)" card.
      carryOn = null;
      if (height <= BOTTOM - CARD_TOP) room(height);
      else room(120);
      mark('quick', 2, `${shortDay(e.date)} · Quick entry${e.mood ? ` · ${e.mood}` : ''}`, '', 'quick');
      const date = cardDate(e.date, withYear);
      openCard();
      heading(date, 13);
      y += 22;
      carryOn = () => {
        openCard();
        heading(date, 13, L, true);
        y += 24;
      };
      {
        const x = L + chip('Quick entry', L, KINDS.quick.tint, 9) + 6;
        if (e.mood) chip(e.mood, x, COLORS.sand, 9);
        y += 28;
      }
      lines(note, 10.5, 15.5, COLORS.ink);
      if (positives.length) {
        for (const p of positives) {
          room(15.5);
          text('•', L, 10.5, COLORS.inkSoft, true);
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
      carryOn = null;
      closeCard();
    }
  }

  /* ---------- My health journey: a chapter page, then one page of number cards and a curve card ---------- */
  if (input.health && input.health.days.length) {
    const { days, calorieTarget } = input.health;
    const st = healthStats(days);
    divider(HEALTH_TITLE, periodLine, `${plural(st.days, 'day')} logged`, 'health');
    mark('health', 0, HEALTH_TITLE, '', 'health');
    pageKind = 'health';
    startPage('health');
    y = 38;
    text(HEALTH_TITLE, L - 8, 17, COLORS.ink, true);
    y += 24;
    text(`${periodLine} · over ${plural(st.days, 'day')} logged`, L - 8, 9.5, COLORS.inkSoft, true);
    y += 24;

    // The numbers: two small cards a row, each worked out only from the days that have it.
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
      { label: 'Average steps', value: st.steps.avg === null ? 'Not logged' : fmt(st.steps.avg), sub: st.steps.days ? over(st.steps.days) : '' },
      { label: 'Gym days', value: fmt(st.gym), sub: '' },
      { label: 'Dance days', value: fmt(st.dance), sub: '' },
      { label: 'Stretch days', value: fmt(st.stretch), sub: '' },
    ];
    const gap = 10;
    const tw = (CARD_W - gap) / 2;
    const th = 46;
    tiles.forEach((t, i) => {
      const x = CARD_X + (i % 2) * (tw + gap);
      const ty = y + Math.floor(i / 2) * (th + gap);
      page.items.push(...cardRects(x, ty, tw, th, 12));
      page.items.push({ kind: 'text', x: x + 12, y: ty + 8, text: t.label, size: 8.5, bold: true, color: COLORS.inkSoft });
      const small = t.value === 'Not logged';
      page.items.push({ kind: 'text', x: x + 12, y: ty + (small ? 20 : 18), text: t.value, size: small ? 11 : 15, bold: true, color: small ? COLORS.inkSoft : COLORS.ink });
      if (t.sub) {
        let sub = t.sub;
        while (measure(sub, 7.5) > tw - 24 && sub.length > 4) sub = `${sub.slice(0, -2).trimEnd()}…`;
        page.items.push({ kind: 'text', x: x + 12, y: ty + 34, text: sub, size: 7.5, color: COLORS.inkSoft });
      }
    });
    y += Math.ceil(tiles.length / 2) * (th + gap) + 4;

    // The calories curve, in one wide card: a sage line, a dashed line at the target, gaps where nothing was logged.
    const { points, weekly } = caloriePoints(input, days);
    openCard();
    text(weekly ? 'Calories, weekly averages' : 'Calories each day', L, 10, COLORS.ink, true);
    y += 18;
    const values = points.map((p) => p.value).filter((v): v is number => v !== null);
    if (!values.length) {
      text('No calories logged in this period.', L, 10, COLORS.inkSoft);
      y += 16;
    } else {
      const top = y + 4;
      const ch = 100;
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
          const label =
            input.period.shape === 'all' ? new Date(py, pm - 1, pd).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : shortDay(points[i].key);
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
    closeCard();
  }

  // The End: one white card on the sage tint, the cover's twin.
  carryOn = null;
  startPage('journal');
  mark('end', 0, '', '');
  centerCard('The End', '', input.period.shape === 'all' ? 'Everything you wrote in Thrive, so far.' : `Your ${input.period.label} in Thrive.`, KINDS.journal.accent);
  return { pages, marks };
}

/* ------------------------------------------------ contents ------------------------------------------------ */

type Row = { label: string; detail: string; pages: string; toPage: number; heading?: boolean; kind?: Kind };

/**
 * The contents rows: one heading row per section in the book (Journal, Quick entries, My health journey) with
 * its page range, and under the Journal and Quick entries, each entry (month book) or each month (year and all
 * time). "The End" is never a row, and no range runs into it.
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
  const rows: Row[] = [];
  marks.forEach((m, i) => {
    if (m.part === 'end') return;
    if (m.level === 0) {
      rows.push({ label: m.label, detail: m.detail, pages: range(i), toPage: startOf(m), heading: true, kind: m.kind });
      return;
    }
    if (m.part === 'health') return;
    const wanted = input.period.shape === 'month' ? 2 : 1;
    if (m.level !== wanted) return;
    rows.push({ label: m.label, detail: m.detail, pages: m.level === 2 ? String(startOf(m) + 1) : range(i), toPage: startOf(m), kind: m.kind });
  });
  return rows;
}

/** "What the colors mean": one line per kind with its dot, in two columns. */
const LEGEND: Kind[] = ['journal', 'quick', 'talk', 'dream', 'nightmare', 'health'];
const LEGEND_H = 96;

/** Contents on the sage tint: a white card per section (its rows inside), then the color key in its own card. */
function layoutContents(measure: Measure, rows: Row[]): BookPage[] {
  const pages: BookPage[] = [];
  let page: BookPage = { items: [], bg: WASH.journal };
  let y = CARD_TOP;
  let open: { rects: Rect[]; top: number } | null = null;
  const start = (first: boolean) => {
    page = { items: [], bg: WASH.journal };
    pages.push(page);
    y = CARD_TOP + 4;
    const title = first ? 'Contents' : 'Contents, continued';
    page.items.push({ kind: 'text', x: L - 8, y, text: title, size: first ? 22 : 12, bold: true, color: COLORS.ink });
    y += first ? 40 : 26;
  };
  const openCard = () => {
    const rects = cardRects(CARD_X, y, CARD_W, 0);
    page.items.push(...rects);
    open = { rects, top: y };
    y += 8;
  };
  const closeCard = () => {
    if (!open) return;
    resizeCard(open.rects, y - open.top + 8);
    y = open.top + open.rects[open.rects.length - 1].h + CARD_GAP;
    open = null;
  };
  start(true);
  rows.forEach((row, i) => {
    const h = row.heading ? 34 : 26;
    // A section heading never sits alone at the foot of a page.
    const keep = row.heading && rows[i + 1] && !rows[i + 1].heading ? 26 : 0;
    if (row.heading) closeCard();
    if (y + 8 + h + keep + 8 > BOTTOM) {
      closeCard();
      start(false);
    }
    if (!open) openCard();
    const size = row.heading ? 12.5 : 11;
    const ty = y + (row.heading ? 9 : 5);
    const dot = row.kind ? 14 : 0;
    if (row.kind) page.items.push({ kind: 'rect', x: L, y: ty + size / 2 - 3.5, w: 7, h: 7, r: 3.5, fill: KINDS[row.kind].accent });
    const pagesW = row.pages ? measure(row.pages, 10.5, true) : 0;
    const detailW = row.detail ? measure(row.detail, 9.5) + 10 : 0;
    // A long label is shortened so the page number always shows.
    let label = row.label;
    while (measure(label, size, row.heading) > WIDTH - dot - pagesW - detailW - 18 && label.length > 4) label = `${label.slice(0, -2).trimEnd()}…`;
    page.items.push({ kind: 'text', x: L + dot, y: ty, text: label, size, bold: row.heading, color: COLORS.ink });
    if (row.detail) page.items.push({ kind: 'text', x: L + dot + measure(label, size, row.heading) + 10, y: ty + 2, text: row.detail, size: 9.5, color: COLORS.inkSoft });
    if (row.pages) page.items.push({ kind: 'text', x: R - pagesW, y: ty + (row.heading ? 1.5 : 0), text: row.pages, size: 10.5, bold: true, color: COLORS.green700 });
    // A thin rule above each row under the heading.
    if (!row.heading) page.items.push({ kind: 'rect', x: L, y, w: WIDTH, h: 0.8, r: 0, fill: COLORS.sand });
    page.items.push({ kind: 'link', x: CARD_X, y, w: CARD_W, h, toPage: row.toPage });
    y += h;
  });
  closeCard();
  // The color key, in its own card under the sections.
  if (y + LEGEND_H > BOTTOM) start(false);
  page.items.push(...cardRects(CARD_X, y, CARD_W, LEGEND_H));
  page.items.push({ kind: 'text', x: L, y: y + 16, text: 'What the colors mean', size: 9.5, bold: true, color: COLORS.inkSoft });
  LEGEND.forEach((k, i) => {
    const x = L + (i % 2) * (WIDTH / 2);
    const ly = y + 38 + Math.floor(i / 2) * 16;
    page.items.push({ kind: 'rect', x, y: ly + 1, w: 8, h: 8, r: 4, fill: KINDS[k].accent });
    page.items.push({ kind: 'text', x: x + 14, y: ly, text: KINDS[k].label, size: 9.5, color: COLORS.ink });
  });
  return pages;
}

/* ------------------------------------------------ the cover ------------------------------------------------ */

/** The cover on the sage tint: the title, name, pet, dates and counts inside one large white card. */
function layoutCover(measure: Measure, input: BookInput, total: number): BookPage {
  const items: BookItem[] = [...cardRects(CARD_X, 40, CARD_W, 488, 22)];
  const center = (t: string, y: number, size: number, color: string, bold = false) => items.push({ kind: 'text', x: PAGE_W / 2 - measure(t, size, bold) / 2, y, text: t, size, bold, color });
  let y = 92;
  items.push({ kind: 'rect', x: PAGE_W / 2 - 22, y, w: 44, h: 4, r: 2, fill: KINDS.journal.accent });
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
  // What's inside, only what was ticked: "4 journal entries · 1 dream · 1 quick entry · 10 pages".
  const nightmares = input.dreams.filter((d) => dreamKind(d) === 'Nightmare').length;
  const dreamCount = input.dreams.length - nightmares;
  const parts = [
    input.journal.length ? plural(input.journal.length, 'journal entry', 'journal entries') : '',
    dreamCount ? plural(dreamCount, 'dream') : '',
    nightmares ? plural(nightmares, 'nightmare') : '',
    input.quick.length ? plural(input.quick.length, 'quick entry', 'quick entries') : '',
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
  return { items, bg: WASH.journal };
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
    doc.setFillColor(p.bg);
    doc.rect(0, 0, PAGE_W, PAGE_H, 'F');
    for (const it of p.items) {
      if (it.kind === 'rect') {
        doc.setFillColor(it.fill);
        if (it.opacity !== undefined) doc.setGState(new GState({ opacity: it.opacity }));
        const r = Math.min(it.r, it.w / 2, it.h / 2);
        if (r > 0) doc.roundedRect(it.x, it.y, it.w, it.h, r, r, 'F');
        else doc.rect(it.x, it.y, it.w, it.h, 'F');
        if (it.opacity !== undefined) doc.setGState(new GState({ opacity: 1 }));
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
