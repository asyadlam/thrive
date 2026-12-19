/*
  The Estimate button on the food forms: numbers for one typical portion of a food, from the same estimator Ask Thrive
  uses (sugars split into total and added, a typical single portion, no invented precision). Nothing is saved here.
*/
import { loginHeader } from './aiAuth';

export type FoodEstimate = { calories: number; protein: number | null; sugar: number | null; addedSugar: number | null; portion: string };

/** The estimate, 'unknown' when the food can't be recognised, 'signin' when there's no account, 'paused' when the AI helper is resting (spending cap), or null when it couldn't be reached. */
export async function estimateOnePortion(name: string): Promise<FoodEstimate | 'unknown' | 'signin' | 'paused' | null> {
  try {
    const login = await loginHeader();
    if (!login) return 'signin';
    const res = await fetch('/api/assistant', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...login },
      body: JSON.stringify({ estimate: { name: name.trim().slice(0, 80), portion: '' } }),
      signal: AbortSignal.timeout(15_000),
    });
    const v = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.status === 401) return 'signin';
    if (v?.error === 'service_paused') return 'paused';
    if (!res.ok || !v) return null;
    if (v.known === false) return 'unknown';
    const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.round(x * 10) / 10 : null);
    const calories = n(v.calories);
    if (calories === null) return null;
    const sugar = n(v.sugar);
    let added = n(v.addedSugar);
    if (sugar !== null && added !== null && added > sugar) added = sugar;
    return { calories: Math.round(calories), protein: n(v.protein), sugar, addedSugar: added, portion: typeof v.portion === 'string' ? v.portion.slice(0, 60) : '' };
  } catch {
    return null;
  }
}
