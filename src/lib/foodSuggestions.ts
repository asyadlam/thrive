/*
  Type-ahead suggestions for the food forms on Daily Sprout: foods she has already, with their numbers, so one tap
  fills the form. All local (Food memory and her past days); no AI, no waiting.
  Order: Food memory first (her stated usuals), then foods from past days (the most recent entry for a name wins).
  One row per name, Food memory winning. A food known only from estimates is offered with its est. mark kept.
*/
import { listSavedFoods } from './foodMemory';
import { listHealthDays, type FoodLog } from './health';
import { foodKey } from './sprout';

export type FoodSuggestion = {
  name: string;
  calories: number | null;
  protein: number | null;
  sugar: number | null;
  addedSugar: number | null;
  /** Only ever logged as an estimate: a filled entry keeps its est. mark. */
  estimate: boolean;
  source: 'memory' | 'history';
};

/** Every food she could pick, Food memory first, then past days (newest first). */
export async function loadFoodSuggestions(): Promise<FoodSuggestion[]> {
  const out = new Map<string, FoodSuggestion>();
  for (const f of await listSavedFoods().catch(() => [])) {
    const key = foodKey(f.name);
    if (key && !out.has(key)) out.set(key, { name: f.name, calories: f.calories, protein: f.protein, sugar: f.sugar, addedSugar: f.addedSugar, estimate: false, source: 'memory' });
  }
  // Past days: one portion of each food (not a "× 3" or a scaled share), newest first; exact numbers beat estimates.
  const logs: FoodLog[] = (await listHealthDays().catch(() => []))
    .flatMap((d) => d.foods ?? [])
    .filter((f) => f.name.trim() && f.calories !== null && !f.scaled && !(f.count && f.count > 1))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const best = new Map<string, { exact?: FoodLog; est?: FoodLog }>();
  for (const f of logs) {
    const key = foodKey(f.name);
    if (!key || out.has(key)) continue;
    const slot = best.get(key) ?? {};
    if (f.estimate) slot.est ??= f;
    else slot.exact ??= f;
    best.set(key, slot);
  }
  for (const [key, slot] of best) {
    const f = slot.exact ?? slot.est!;
    out.set(key, { name: f.name, calories: f.calories, protein: f.protein, sugar: f.sugar, addedSugar: f.addedSugar, estimate: !slot.exact, source: 'history' });
  }
  return [...out.values()];
}

/** Up to `max` foods matching what's typed (from 2 letters; any part of the name), best first. */
export function matchFoodSuggestions(list: FoodSuggestion[], typed: string, max = 5): FoodSuggestion[] {
  const q = typed.trim().toLowerCase().replace(/\s+/g, ' ');
  if (q.length < 2) return [];
  const words = q.split(' ');
  const scored = list
    .map((s, i) => {
      const name = s.name.toLowerCase();
      if (name === q) return null; // already typed in full: nothing to suggest
      const rank = name.startsWith(q) ? 0 : name.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(q)) ? 1 : name.includes(q) ? 2 : words.every((w) => name.includes(w)) ? 3 : -1;
      return rank < 0 ? null : { s, rank, i };
    })
    .filter((x): x is { s: FoodSuggestion; rank: number; i: number } => !!x);
  scored.sort((a, b) => a.rank - b.rank || a.i - b.i); // within a rank: Food memory first, then most recent
  return scored.slice(0, max).map((x) => x.s);
}

/** "150 kcal · 14g protein" (blank numbers left out). */
export function suggestionPreview(s: FoodSuggestion): string {
  return [s.calories !== null ? `${s.calories.toLocaleString()} kcal` : '', s.protein !== null ? `${s.protein}g protein` : '', s.estimate ? 'est.' : '']
    .filter(Boolean)
    .join(' · ');
}
