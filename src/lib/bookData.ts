/*
  Thrive Book: what goes in a book, for which period. Everything comes from what's already on this device (the
  journal, Dreams & Nightmares, Health Journey days); nothing is sent anywhere and no AI is used.
*/
import { kindOf, listAllEntries, listEntriesBetween, talkSummariesOf, todayKey, type Book, type JournalEntry } from './journal';
import { listHealthDays, type HealthDay } from './health';

export type PeriodChoice = 'thisMonth' | 'pickMonth' | 'thisYear' | 'lastYear' | 'all';

export type BookPeriod = {
  /** A month book, a year book, or everything. */
  shape: 'month' | 'year' | 'all';
  /** First and last day it covers (inclusive); for All time, '' until the entries are known. */
  start: string;
  end: string;
  /** "My 2026 in Thrive", "My November 2026 in Thrive", "My Thrive, all of it". */
  title: string;
  /** "2026", "November 2026", "all time": for "The End" and messages. */
  label: string;
  /** For the file name: "2026", "2026-11", "all-time". */
  slug: string;
};

const pad = (n: number) => String(n).padStart(2, '0');
const lastDay = (year: number, month: number) => new Date(year, month + 1, 0).getDate();
export const monthName = (year: number, month: number) => new Date(year, month, 1).toLocaleDateString('en-US', { month: 'long' });

/** The period a choice means. `picked` is "YYYY-MM" for Pick a month. */
export function bookPeriod(choice: PeriodChoice, picked: string, today = todayKey()): BookPeriod {
  const [ty, tm] = today.split('-').map(Number);
  const month = (y: number, m: number): BookPeriod => {
    const name = `${monthName(y, m - 1)} ${y}`;
    return { shape: 'month', start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-${pad(lastDay(y, m - 1))}`, title: `My ${name} in Thrive`, label: name, slug: `${y}-${pad(m)}` };
  };
  const year = (y: number): BookPeriod => ({ shape: 'year', start: `${y}-01-01`, end: `${y}-12-31`, title: `My ${y} in Thrive`, label: String(y), slug: String(y) });
  switch (choice) {
    case 'thisMonth':
      return month(ty, tm);
    case 'pickMonth': {
      const m = /^(\d{4})-(\d{2})$/.exec(picked);
      return m ? month(Number(m[1]), Number(m[2])) : month(ty, tm);
    }
    case 'thisYear':
      return year(ty);
    case 'lastYear':
      return year(ty - 1);
    default:
      return { shape: 'all', start: '', end: '', title: 'My Thrive, all of it', label: 'all time', slug: 'all-time' };
  }
}

/** A period's entries, oldest first (by day, then by when each was written). */
export async function bookEntries(period: BookPeriod, book: Book = 'journal'): Promise<JournalEntry[]> {
  const list = period.shape === 'all' ? await listAllEntries(book) : await listEntriesBetween(period.start, period.end, book);
  return [...list].sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
}

/* ---------- What goes in the book ---------- */

export type BookContent = { journal: boolean; quick: boolean; dreams: boolean; health: boolean };
export const DEFAULT_CONTENT: BookContent = { journal: true, quick: true, dreams: true, health: false };
const CONTENT_KEY = 'thrive.bookContent';

/** The ticks from the last book made on this device (or the defaults). */
export function loadBookContent(): BookContent {
  try {
    const raw = JSON.parse(localStorage.getItem(CONTENT_KEY) ?? 'null') as Partial<BookContent> | null;
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_CONTENT };
    const pick = (k: keyof BookContent) => (typeof raw[k] === 'boolean' ? (raw[k] as boolean) : DEFAULT_CONTENT[k]);
    return { journal: pick('journal'), quick: pick('quick'), dreams: pick('dreams'), health: pick('health') };
  } catch {
    return { ...DEFAULT_CONTENT };
  }
}
export function saveBookContent(content: BookContent) {
  try {
    localStorage.setItem(CONTENT_KEY, JSON.stringify(content));
  } catch {
    /* fine: next time starts from the defaults */
  }
}

/** A day with something health-related logged (foods, calories, steps, exercise, stretch, water or medications). */
export const isLoggedHealthDay = (d: HealthDay) =>
  d.calories !== null || !!d.foods?.length || d.steps !== null || !!d.exercise.trim() || !!d.stretch || d.water > 0 || d.meds.length > 0;

/** Everything a period has to offer, sorted oldest first, for the counts and for the book itself. */
export type BookMaterial = { journal: JournalEntry[]; quick: JournalEntry[]; dreams: JournalEntry[]; healthDays: HealthDay[] };

export async function bookMaterial(period: BookPeriod): Promise<BookMaterial> {
  const [entries, dreamStore, days] = await Promise.all([bookEntries(period), bookEntries(period, 'dreams').catch(() => []), listHealthDays().catch(() => [])]);
  const inPeriod = (date: string) => period.shape === 'all' || (date >= period.start && date <= period.end);
  // Each entry goes by its kind (Journal, Dream, Nightmare), wherever it's kept; the kind is written onto it here
  // so the book never has to guess. Quick entries from the journal stay quick entries.
  const all = [
    ...entries.map((e) => ({ ...e, kind: kindOf(e, 'journal') })),
    ...dreamStore.map((e) => ({ ...e, kind: kindOf(e, 'dreams') })),
  ].sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
  return {
    journal: all.filter((e) => e.type === 'talk' && e.kind === 'journal'),
    quick: entries.filter((e) => e.type === 'quick' && kindOf(e, 'journal') === 'journal'),
    dreams: all.filter((e) => e.kind === 'dream' || e.kind === 'nightmare'),
    healthDays: days.filter((d) => inPeriod(d.date) && isLoggedHealthDay(d)).sort((a, b) => a.date.localeCompare(b.date)),
  };
}

/** How many saved Talk summaries these entries hold. */
export const talkCount = (entries: JournalEntry[]) => entries.reduce((n, e) => n + (e.type === 'talk' ? talkSummariesOf(e).length : 0), 0);
