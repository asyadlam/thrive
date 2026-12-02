/*
  Thrive Book: which entries go in a book, for which period. Everything comes from the journal already on this
  device (regular journal only, not Dreams & Nightmares); nothing is sent anywhere and no AI is used.
*/
import { listAllEntries, listEntriesBetween, talkSummariesOf, todayKey, type JournalEntry } from './journal';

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
export async function bookEntries(period: BookPeriod): Promise<JournalEntry[]> {
  const list = period.shape === 'all' ? await listAllEntries() : await listEntriesBetween(period.start, period.end);
  return [...list].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
}

/** How many saved Talk summaries these entries hold. */
export const talkCount = (entries: JournalEntry[]) => entries.reduce((n, e) => n + (e.type === 'talk' ? talkSummariesOf(e).length : 0), 0);
