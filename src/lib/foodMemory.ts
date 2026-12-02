/*
  Food memory: foods I have often, with MY exact numbers for one portion ("Barebells bar, 1 bar, 200 cal…").
  Ask Thrive uses these numbers exactly (never "est."), scales them for amounts ("two shortbread", "half the
  pasta"), and only ever learns from numbers I said myself — never from its own estimates.
  A blank field stays blank: nothing here is ever filled in by a guess.
*/
import { FOOD_MEMORY_STORE, idbDelete, idbGetAll, idbPut } from './db';
import { isIsoTime, newId } from './journal';
import { foodKey } from './sprout';
import { likeness } from './voiceText';

export const FOOD_NAME_MAX = 60;
export const FOOD_PORTION_MAX = 40;

export type SavedFood = {
  id: string;
  name: string;
  /** "1 bar", "1 cookie", "1 bowl", "150g" ('' if not given). */
  portion: string;
  calories: number | null;
  protein: number | null;
  /** Total sugar, grams. */
  sugar: number | null;
  /** Added sugar only, grams (never more than total sugar). */
  addedSugar: number | null;
  createdAt: string;
  updatedAt: string;
};

export type SavedFoodDraft = Pick<SavedFood, 'name' | 'portion' | 'calories' | 'protein' | 'sugar' | 'addedSugar'>;

/** Every saved food, A to Z. */
export async function listSavedFoods(): Promise<SavedFood[]> {
  const all = await idbGetAll<SavedFood>(FOOD_MEMORY_STORE);
  return all.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

const cleanNumber = (v: unknown, max: number, whole: boolean): number | null => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > max) return null;
  return whole ? Math.round(v) : Math.round(v * 10) / 10;
};

function clean(d: SavedFoodDraft): SavedFoodDraft {
  const sugar = cleanNumber(d.sugar, 500, false);
  let addedSugar = cleanNumber(d.addedSugar, 500, false);
  if (sugar !== null && addedSugar !== null && addedSugar > sugar) addedSugar = sugar;
  return {
    name: d.name.trim().replace(/\s+/g, ' ').slice(0, FOOD_NAME_MAX),
    portion: d.portion.trim().replace(/\s+/g, ' ').slice(0, FOOD_PORTION_MAX),
    calories: cleanNumber(d.calories, 10000, true),
    protein: cleanNumber(d.protein, 500, false),
    sugar,
    addedSugar,
  };
}

/** Adds a food, or changes the one with this id. Returns what was saved. */
export async function saveFood(draft: SavedFoodDraft, id?: string): Promise<SavedFood> {
  const now = new Date().toISOString();
  const existing = id ? (await idbGetAll<SavedFood>(FOOD_MEMORY_STORE)).find((f) => f.id === id) : undefined;
  const food: SavedFood = { ...clean(draft), id: existing?.id ?? `food-${newId()}`, createdAt: existing?.createdAt ?? now, updatedAt: now };
  await idbPut(FOOD_MEMORY_STORE, food);
  return food;
}

export const deleteSavedFood = (id: string) => idbDelete(FOOD_MEMORY_STORE, id);

/* ---------- forgiving names: "Bear Bell" = "Barebells bar", "my shortbread" = "Homemade allulose shortbread" ---------- */

/** Words that don't tell foods apart ("a bar", "my cookie", "homemade"). */
const GENERIC = new Set(['a', 'an', 'the', 'my', 'some', 'one', 'of', 'usual', 'homemade', 'home', 'made', 'bar', 'bars', 'cookie', 'cookies', 'piece', 'pieces', 'thing']);

const words = (name: string) =>
  foodKey(name)
    .split(' ')
    .filter(Boolean)
    .map((w) => (w.length > 3 ? w.replace(/(ch|sh|x|ss)es$/, '$1').replace(/oes$/, 'o').replace(/([^s])s$/, '$1').replace(/ie$/, 'y') : w));
const telling = (name: string) => words(name).filter((w) => !GENERIC.has(w));

/** How well a spoken name fits a saved one, 0–1. */
export function savedNameScore(spoken: string, saved: string): number {
  const a = words(spoken);
  const b = words(saved);
  if (!a.length || !b.length) return 0;
  if (a.join(' ') === b.join(' ')) return 1;
  const ta = telling(spoken);
  const tb = telling(saved);
  if (!ta.length || !tb.length) return 0; // "a bar" alone is no food in particular
  if (ta.every((w) => tb.includes(w)) || tb.every((w) => ta.includes(w))) return 0.9;
  // Mishearings: "bear bell" ≈ "barebells", compared letter by letter without the generic words.
  return Math.max(likeness(ta.join(''), tb.join('')), likeness(a.join(''), b.join('')));
}

/** The saved food a spoken name means (the best fit, if it fits well enough), or null. */
export function findSavedFood<T extends { name: string; updatedAt?: string }>(list: T[], spoken: string): T | null {
  if (!spoken.trim()) return null;
  const scored = list.map((f) => ({ f, s: savedNameScore(spoken, f.name) })).filter((x) => x.s >= 0.72);
  scored.sort((x, y) => y.s - x.s || (y.f.updatedAt ?? '').localeCompare(x.f.updatedAt ?? ''));
  return scored[0]?.f ?? null;
}

/** One line for the list: "1 bar · 200 cal · 20g protein · 0g sugar (0g added)". Blank fields are left out. */
export function savedFoodLine(f: Pick<SavedFood, 'portion' | 'calories' | 'protein' | 'sugar' | 'addedSugar'>): string {
  const sugar = f.sugar !== null ? `${f.sugar}g sugar${f.addedSugar !== null ? ` (${f.addedSugar}g added)` : ''}` : f.addedSugar !== null ? `${f.addedSugar}g added sugar` : '';
  return [f.portion, f.calories !== null ? `${f.calories.toLocaleString()} cal` : '', f.protein !== null ? `${f.protein}g protein` : '', sugar].filter(Boolean).join(' · ') || 'No numbers yet';
}

/** Check one saved food from a backup file; null if unusable. */
export function savedFoodFromBackup(raw: unknown): SavedFood | null {
  if (!raw || typeof raw !== 'object') return null;
  const f = raw as Record<string, unknown>;
  if (typeof f.name !== 'string' || !f.name.trim()) return null;
  const createdAt = isIsoTime(f.createdAt) ? f.createdAt : isIsoTime(f.updatedAt) ? f.updatedAt : new Date().toISOString();
  return {
    ...clean({
      name: f.name,
      portion: typeof f.portion === 'string' ? f.portion : '',
      calories: f.calories as number | null,
      protein: f.protein as number | null,
      sugar: f.sugar as number | null,
      addedSugar: f.addedSugar as number | null,
    }),
    id: typeof f.id === 'string' && f.id.startsWith('food-') ? f.id.slice(0, 80) : `food-${newId()}`,
    createdAt,
    updatedAt: isIsoTime(f.updatedAt) ? f.updatedAt : createdAt,
  };
}
