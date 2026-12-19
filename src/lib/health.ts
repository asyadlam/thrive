/*
  The day record behind both Daily Sprout and the Health Journey: one record per date (foods, exercise, steps,
  water, medications checked off, stretch, to-dos), so editing either place edits the same data. My medication list
  is kept separately. Everything stays on this device and goes into backups like the rest of Thrive.
*/
import { HEALTH_STORE, MEDICATIONS_STORE, idbDelete, idbGet, idbGetAll, idbPut } from './db';
import { isIsoTime, newId } from './journal';
import { noteRecord } from './undo';

/** The default water target (glasses). The real target is a setting (see dailyTargets in settings.ts). */
export const WATER_GLASSES = 8;
/** Most glasses a day can hold, whatever the target. */
export const WATER_MAX = 30;
export const TODO_MAX = 140;
export const INTENTION_MAX = 140;
export const EXERCISE_MAX = 80;
export const MED_NAME_MAX = 60;
export const MED_TIMING_MAX = 60;
export const EXERCISE_CHIPS = ['Gym', 'Dance', 'Rest'];
export const FOOD_NAME_MAX = 60;
export const FOOD_CALORIES_MAX = 20_000;
export const NUTRIENT_MAX = 2_000; // grams

/**
 * One food ("Oatmeal", 320 kcal), with optional grams of sugar, added sugar and protein. Calories can be unknown
 * (null) when a food is logged without numbers. When a day has foods, its calorie total is worked out from them.
 */
export type FoodLog = {
  id: string;
  name: string;
  calories: number | null;
  sugar: number | null;
  addedSugar: number | null;
  protein: number | null;
  createdAt: string;
  /**
   * How many of it, when more than one ("Cookie x4"). `calories`, `protein`, `sugar` and `addedSugar` above are always
   * the single-portion numbers (`per`) times this count, so the day's totals and ring need nothing special.
   */
  count?: number;
  /**
   * The single-portion numbers, kept whenever `count` is more than one so the count can go up and down without ever
   * scaling from an already multiplied total (exact label numbers stay exact at every count). Missing on one portion.
   */
  per?: PortionNumbers;
  /** True when Ask Thrive estimated some of the numbers (shown with a small "est." tag). Never set for numbers I gave. */
  estimate?: true;
  /** For an estimate: the portion it assumed, e.g. "1 medium cookie". */
  portion?: string;
  /**
   * Worked out from my own numbers for a different amount ("150 g is 60 cal, I had 135 g"): exact, not an
   * estimate, but not my usual portion either, so it's never remembered as this food's numbers.
   */
  scaled?: string;
  /** How much was eaten, when it's known as an amount (portion maths): lets a later "make it 100 grams" rescale. */
  amount?: { n: number; unit: string };
  /** Changed afterwards by a correction: its numbers aren't remembered as this food's usual ones. */
  edited?: true;
  /** Its numbers from before a correction, when they were my usual ones for this food (those stay remembered). */
  usual?: { calories: number | null; protein: number | null; sugar: number | null; addedSugar: number | null };
  /** "Remember this instead": these numbers become this food's usual ones. */
  remember?: string;
};

export const PORTION_MAX = 60;
/** Most of one food a single entry can hold. */
export const FOOD_COUNT_MAX = 500;

/** The four numbers of ONE portion of a food. */
export type PortionNumbers = { calories: number | null; protein: number | null; sugar: number | null; addedSugar: number | null };

const oneDecimal = (v: number) => Math.round(v * 10) / 10;

/**
 * The single-portion numbers of a food: the saved ones when it has them, otherwise (a count from before they were
 * kept) its total divided by the count.
 */
export function portionOf(f: Pick<FoodLog, 'calories' | 'protein' | 'sugar' | 'addedSugar' | 'count' | 'per'>): PortionNumbers {
  const n = f.count && f.count > 1 ? f.count : 1;
  if (n === 1) return { calories: f.calories, protein: f.protein, sugar: f.sugar, addedSugar: f.addedSugar };
  if (f.per) return { ...f.per };
  const each = (v: number | null) => (v === null ? null : oneDecimal(v / n));
  return { calories: each(f.calories), protein: each(f.protein), sugar: each(f.sugar), addedSugar: each(f.addedSugar) };
}

/** A portion's numbers times a count: calories whole, grams to one decimal. Always worked out from the portion. */
export function numbersFor(per: PortionNumbers, count: number): PortionNumbers {
  const times = (v: number | null, whole: boolean) => (v === null ? null : whole ? Math.round(v * count) : oneDecimal(v * count));
  const sugar = times(per.sugar, false);
  let added = times(per.addedSugar, false);
  if (sugar !== null && added !== null && added > sugar) added = sugar;
  return { calories: times(per.calories, true), protein: times(per.protein, false), sugar, addedSugar: added };
}

/** This food at another count: its numbers come from the single portion, never from the previous total. */
export function foodAtCount(f: FoodLog, count: number): FoodLog {
  const n = Math.max(1, Math.min(FOOD_COUNT_MAX, Math.round(count)));
  const per = portionOf(f);
  const { count: _c, per: _p, ...rest } = f;
  void _c;
  void _p;
  return { ...rest, ...numbersFor(per, n), ...(n > 1 ? { count: n, per } : {}) };
}

/** Totals for a day's logs; a nutrient total is null when no log has that nutrient. */
export function foodTotals(foods: FoodLog[]) {
  const sum = (key: 'sugar' | 'addedSugar' | 'protein') => {
    const have = foods.filter((f) => f[key] !== null);
    return have.length ? Math.round(have.reduce((t, f) => t + (f[key] as number), 0) * 10) / 10 : null;
  };
  return { calories: foods.reduce((t, f) => t + (f.calories ?? 0), 0), sugar: sum('sugar'), addedSugar: sum('addedSugar'), protein: sum('protein') };
}

export const newFoodLog = (draft: Omit<FoodLog, 'id' | 'createdAt'>): FoodLog => ({
  id: `food-${newId()}`,
  ...draft,
  name: draft.name.trim().slice(0, FOOD_NAME_MAX),
  createdAt: new Date().toISOString(),
});

/** One to-do on a day. */
export type Todo = { id: string; text: string; done: boolean; createdAt: string };

export const newTodo = (text: string, id?: string): Todo => ({
  id: id ?? `todo-${newId()}`,
  text: text.trim().slice(0, TODO_MAX),
  done: false,
  createdAt: new Date().toISOString(),
});

/** One medication on my list ("Vitamin D", "after dinner"). */
export type Medication = { id: string; name: string; timing: string; createdAt: string; updatedAt: string };

/**
 * One logged day. Every field is optional. `meds` are the medications I checked off that day, with their names as
 * they were then (so a past day still reads right after a medication is renamed or removed from the list).
 */
export type HealthDay = {
  id: string; // "health-YYYY-MM-DD"
  date: string; // YYYY-MM-DD
  /** The day's calories: the sum of `foods` when there are logs, otherwise the one number I typed (or null). */
  calories: number | null;
  /** Individual calorie logs, in the order added (missing on days saved before logs existed). */
  foods?: FoodLog[];
  exercise: string;
  steps: number | null;
  water: number; // glasses, 0–WATER_GLASSES
  meds: { id: string; name: string }[];
  /** Daily Sprout: did I stretch? (missing on older days) */
  stretch?: boolean;
  /** Daily Sprout: the day's to-dos, in the order added (missing on older days). */
  todos?: Todo[];
  /** Daily Sprout: "Little sprout for the day" — the rest of "Today I'll try…" ('' or missing if none). */
  intention?: string;
  /**
   * Ids of foods and to-dos taken off this day (deleted, or moved to another day). Automatic sync between devices
   * uses it so a removal travels too, instead of the other device's older copy bringing the item back.
   */
  removedIds?: string[];
  /**
   * Ask Thrive's working memory for this day: its last few recordings (what was said, what it did), newest last.
   * Only for sorting follow-ups ("you forgot one", "add that to tomorrow too"); never shown, never copied anywhere.
   */
  askLog?: AskLogEntry[];
  createdAt: string;
  updatedAt: string;
};

/** One Ask Thrive recording in the day's working memory. */
export type AskLogEntry = { id: string; at: string; said: string; did: string };
/** How many recordings the working memory keeps (the newest ones). */
export const ASK_LOG_MAX = 8;
const ASK_SAID_MAX = 600;
const ASK_DID_MAX = 600;

/**
 * What a day editor saves. `stretch` and `todos` are optional: an editor that doesn't show them (the Health
 * Journey day page) leaves the saved ones exactly as they are.
 */
export type HealthDraft = Pick<HealthDay, 'calories' | 'exercise' | 'steps' | 'water' | 'meds'> & {
  foods: FoodLog[];
  stretch?: boolean;
  todos?: Todo[];
  intention?: string;
};

const now = () => new Date().toISOString();
/** How many removed ids a day remembers (the newest ones). */
export const REMOVED_IDS_MAX = 300;
export const healthId = (date: string) => `health-${date}`;
const isDayKey = (v: unknown): v is string =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00`));
const wholeOrNull = (v: unknown, max: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v) : null;

export const emptyDraft = (): HealthDraft => ({ calories: null, foods: [], exercise: '', steps: null, water: 0, meds: [], stretch: false, todos: [], intention: '' });

/** A saved day as a draft to edit (all fields). */
export const draftOf = (d: HealthDay | undefined): Required<HealthDraft> =>
  d
    ? { calories: d.calories, foods: d.foods ?? [], exercise: d.exercise, steps: d.steps, water: d.water, meds: d.meds, stretch: !!d.stretch, todos: d.todos ?? [], intention: d.intention ?? '' }
    : (emptyDraft() as Required<HealthDraft>);

/** True when nothing at all is filled in. */
export const isEmptyDay = (d: HealthDraft) =>
  d.calories === null &&
  d.foods.length === 0 &&
  !d.exercise.trim() &&
  d.steps === null &&
  d.water === 0 &&
  d.meds.length === 0 &&
  !d.stretch &&
  !(d.todos && d.todos.length) &&
  !d.intention?.trim();

/* ---------- Days ---------- */

export const getHealthDay = (date: string) => idbGet<HealthDay>(HEALTH_STORE, healthId(date));

/**
 * Writes to one day happen one at a time. Every change reads the day fresh, changes one thing and saves; without
 * this, two changes close together (tapping away from the steps box onto a glass of water, two quick taps on a
 * plus button, a recording landing while a field saves) could both read the same old copy, and the second save would
 * quietly put the first one's change back.
 */
const dayQueue = new Map<string, Promise<unknown>>();
function inOrder<T>(date: string, job: () => Promise<T>): Promise<T> {
  const run = (dayQueue.get(date) ?? Promise.resolve()).catch(() => undefined).then(job);
  const tail = run.catch(() => undefined);
  dayQueue.set(date, tail);
  void tail.then(() => dayQueue.get(date) === tail && dayQueue.delete(date));
  return run;
}

/** Logged days, newest first. */
export async function listHealthDays(opts: { withWorkingMemoryOnly?: boolean } = {}): Promise<HealthDay[]> {
  const all = await idbGetAll<HealthDay>(HEALTH_STORE);
  // A day that holds only Ask Thrive's working memory has nothing logged: it's left out of every list and count
  // (backups ask for it, so the memory travels with the day's data).
  const shown = opts.withWorkingMemoryOnly ? all : all.filter(hasLoggedData);
  return shown.sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * Saves a day. A day with nothing filled in is removed, so the day list only shows days with something logged.
 * Stretch and to-dos the draft doesn't include are kept from what's saved now (read fresh, so nothing is lost).
 */
export const saveHealthDay = (date: string, draft: HealthDraft, existing?: HealthDay): Promise<HealthDay | null> =>
  inOrder(date, () => writeHealthDay(date, draft, existing));

async function writeHealthDay(date: string, draft: HealthDraft, existing?: HealthDay): Promise<HealthDay | null> {
  if (draft.stretch === undefined || draft.todos === undefined || draft.intention === undefined) {
    const current = await getHealthDay(date);
    existing = existing ?? current;
    draft = {
      ...draft,
      stretch: draft.stretch ?? !!current?.stretch,
      todos: draft.todos ?? current?.todos ?? [],
      intention: draft.intention ?? current?.intention ?? '',
    };
  }
  // Ask Thrive's working memory for the day is kept through every save (it isn't part of the draft).
  const before = existing ?? (await getHealthDay(date));
  const askLog = before?.askLog?.length ? { askLog: before.askLog } : {};
  if (isEmptyDay(draft)) {
    if (askLog.askLog) {
      const t = now();
      await idbPut(HEALTH_STORE, { ...emptyRecord(date, before?.createdAt ?? t), ...askLog, updatedAt: t });
    } else if (before) await idbDelete(HEALTH_STORE, healthId(date));
    return null;
  }
  // Foods and to-dos that were on this day and aren't any more: remembered, so sync doesn't bring them back.
  const keepIds = new Set([...draft.foods, ...(draft.todos ?? [])].map((x) => x.id));
  const gone = [...(before?.foods ?? []), ...(before?.todos ?? [])].map((x) => x.id).filter((id) => !keepIds.has(id));
  const removedIds = [...new Set([...(before?.removedIds ?? []), ...gone])].filter((id) => !keepIds.has(id)).slice(-REMOVED_IDS_MAX);
  const t = now();
  const day: HealthDay = {
    id: healthId(date),
    date,
    // With logs, the total is always worked out from them.
    calories: draft.foods.length ? foodTotals(draft.foods).calories : draft.calories,
    ...(draft.foods.length ? { foods: draft.foods } : {}),
    exercise: draft.exercise.trim().slice(0, EXERCISE_MAX),
    steps: draft.steps,
    water: Math.max(0, Math.min(WATER_MAX, Math.round(draft.water))),
    meds: draft.meds,
    ...(draft.stretch ? { stretch: true } : {}),
    ...(draft.todos && draft.todos.length ? { todos: draft.todos } : {}),
    ...(draft.intention?.trim() ? { intention: draft.intention.trim().slice(0, INTENTION_MAX) } : {}),
    ...(removedIds.length ? { removedIds } : {}),
    ...askLog,
    createdAt: existing?.createdAt ?? t,
    updatedAt: t,
  };
  await idbPut(HEALTH_STORE, day);
  return day;
}

/** A day record with nothing logged (holds only Ask Thrive's working memory). */
const emptyRecord = (date: string, createdAt: string): HealthDay => ({
  id: healthId(date),
  date,
  calories: null,
  exercise: '',
  steps: null,
  water: 0,
  meds: [],
  createdAt,
  updatedAt: createdAt,
});

/** True when a saved day has something actually logged (not only Ask Thrive's working memory). */
export const hasLoggedData = (d: HealthDay) => !isEmptyDay(draftOf(d));

/** Adds one recording to the day's Ask Thrive working memory, keeping the newest ASK_LOG_MAX. */
export const addAskLog = (date: string, entry: AskLogEntry): Promise<void> => inOrder(date, () => writeAskLog(date, entry));
async function writeAskLog(date: string, entry: AskLogEntry): Promise<void> {
  const current = await getHealthDay(date);
  const t = now();
  const base = current ?? emptyRecord(date, t);
  const clean: AskLogEntry = { id: entry.id, at: entry.at, said: entry.said.slice(0, ASK_SAID_MAX), did: entry.did.slice(0, ASK_DID_MAX) };
  await idbPut(HEALTH_STORE, { ...base, askLog: [...(base.askLog ?? []), clean].slice(-ASK_LOG_MAX), updatedAt: t });
}

/** Takes one recording out of the day's working memory (Undo). Nothing happens if it isn't there. */
export const removeAskLog = (date: string, id: string): Promise<void> => inOrder(date, () => dropAskLog(date, id));
async function dropAskLog(date: string, id: string): Promise<void> {
  const current = await getHealthDay(date);
  if (!current?.askLog?.some((e) => e.id === id)) return;
  const askLog = current.askLog.filter((e) => e.id !== id);
  const next: HealthDay = { ...current, updatedAt: now() };
  if (askLog.length) next.askLog = askLog;
  else delete next.askLog;
  if (!askLog.length && !hasLoggedData(next)) await idbDelete(HEALTH_STORE, healthId(date));
  else await idbPut(HEALTH_STORE, next);
}

/**
 * Changes one day in place: reads it fresh, applies `change`, saves. Daily Sprout and the assistant both write
 * through this, so every place showing the day sees the same data.
 */
export const updateHealthDay = (date: string, change: (d: Required<HealthDraft>) => Required<HealthDraft>): Promise<HealthDay | null> =>
  inOrder(date, async () => {
    await noteRecord(HEALTH_STORE, healthId(date)); // for Ask Thrive's Undo (does nothing outside a recording)
    const current = await getHealthDay(date);
    return writeHealthDay(date, change(draftOf(current)), current);
  });

export function healthDayFromBackup(raw: unknown): HealthDay | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  if (!isDayKey(d.date)) return null;
  const created = isIsoTime(d.createdAt) ? d.createdAt : isIsoTime(d.updatedAt) ? d.updatedAt : new Date(`${d.date}T12:00:00`).toISOString();
  const meds = Array.isArray(d.meds)
    ? d.meds
        .filter((m): m is { id: string; name: string } => !!m && typeof m.id === 'string' && typeof m.name === 'string')
        .map((m) => ({ id: m.id, name: m.name.slice(0, MED_NAME_MAX) }))
    : [];
  const grams = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= NUTRIENT_MAX ? Math.round(v * 10) / 10 : null);
  const foods: FoodLog[] = Array.isArray(d.foods)
    ? d.foods.flatMap((raw) => {
        const f = (raw ?? {}) as Record<string, unknown>;
        const kcal = wholeOrNull(f.calories, FOOD_CALORIES_MAX);
        const name = typeof f.name === 'string' ? f.name.slice(0, FOOD_NAME_MAX) : '';
        if (kcal === null && !name.trim()) return []; // a food needs a name or a number
        return [
          {
            id: typeof f.id === 'string' && f.id.startsWith('food-') ? f.id : `food-${newId()}`,
            name,
            calories: kcal,
            sugar: grams(f.sugar),
            addedSugar: grams(f.addedSugar),
            protein: grams(f.protein),
            createdAt: isIsoTime(f.createdAt) ? f.createdAt : created,
            ...(typeof f.count === 'number' && Number.isInteger(f.count) && f.count > 1 && f.count <= FOOD_COUNT_MAX ? { count: f.count } : {}),
            ...(typeof f.count === 'number' && f.count > 1 && f.per && typeof f.per === 'object'
              ? { per: ((u: Record<string, unknown>) => ({ calories: typeof u.calories === 'number' && Number.isFinite(u.calories) && u.calories >= 0 && u.calories <= FOOD_CALORIES_MAX ? Math.round(u.calories * 10) / 10 : null, protein: grams(u.protein), sugar: grams(u.sugar), addedSugar: grams(u.addedSugar) }))(f.per as Record<string, unknown>) }
              : {}),
            ...(typeof f.scaled === 'string' && f.scaled.trim() ? { scaled: f.scaled.trim().slice(0, PORTION_MAX) } : {}),
            ...(f.amount && typeof f.amount === 'object' && typeof (f.amount as { n?: unknown }).n === 'number' && typeof (f.amount as { unit?: unknown }).unit === 'string'
              ? { amount: { n: (f.amount as { n: number }).n, unit: (f.amount as { unit: string }).unit.slice(0, 12) } }
              : {}),
            ...(f.edited === true ? { edited: true as const } : {}),
            ...(f.usual && typeof f.usual === 'object' && typeof (f.usual as { calories?: unknown }).calories === 'number'
              ? { usual: ((u: Record<string, unknown>) => ({ calories: u.calories as number, protein: typeof u.protein === 'number' ? u.protein : null, sugar: typeof u.sugar === 'number' ? u.sugar : null, addedSugar: typeof u.addedSugar === 'number' ? u.addedSugar : null }))(f.usual as Record<string, unknown>) }
              : {}),
            ...(f.remember === true || (typeof f.remember === 'string' && f.remember) ? { remember: typeof f.remember === 'string' ? f.remember.slice(0, 40) : '1970-01-01T00:00:00.000Z' } : {}),
            ...(f.estimate === true
              ? { estimate: true as const, ...(typeof f.portion === 'string' && f.portion.trim() ? { portion: f.portion.trim().slice(0, PORTION_MAX) } : {}) }
              : {}),
          },
        ];
      })
    : [];
  const todos: Todo[] = Array.isArray(d.todos)
    ? d.todos.flatMap((raw) => {
        const t = (raw ?? {}) as Record<string, unknown>;
        if (typeof t.text !== 'string' || !t.text.trim()) return [];
        return [
          {
            id: typeof t.id === 'string' && t.id ? t.id.slice(0, 80) : `todo-${newId()}`,
            text: t.text.trim().slice(0, TODO_MAX),
            done: t.done === true,
            createdAt: isIsoTime(t.createdAt) ? t.createdAt : created,
          },
        ];
      })
    : [];
  return {
    id: healthId(d.date),
    date: d.date,
    ...(foods.length ? { foods } : {}),
    calories: foods.length ? foodTotals(foods).calories : wholeOrNull(d.calories, 100_000),
    exercise: typeof d.exercise === 'string' ? d.exercise.slice(0, EXERCISE_MAX) : '',
    steps: wholeOrNull(d.steps, 1_000_000),
    water: wholeOrNull(d.water, WATER_MAX) ?? 0,
    meds,
    ...(d.stretch === true ? { stretch: true } : {}),
    ...(typeof d.intention === 'string' && d.intention.trim() ? { intention: d.intention.trim().slice(0, INTENTION_MAX) } : {}),
    ...(todos.length ? { todos } : {}),
    ...(Array.isArray(d.askLog) && d.askLog.length
      ? {
          askLog: d.askLog
            .filter((e): e is AskLogEntry => !!e && typeof e.id === 'string' && typeof e.at === 'string' && typeof e.said === 'string' && typeof e.did === 'string')
            .map((e) => ({ id: e.id.slice(0, 80), at: isIsoTime(e.at) ? e.at : created, said: e.said.slice(0, ASK_SAID_MAX), did: e.did.slice(0, ASK_DID_MAX) }))
            .slice(-ASK_LOG_MAX),
        }
      : {}),
    ...(Array.isArray(d.removedIds) && d.removedIds.length
      ? { removedIds: d.removedIds.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 80)).slice(-REMOVED_IDS_MAX) }
      : {}),
    createdAt: created,
    updatedAt: isIsoTime(d.updatedAt) ? d.updatedAt : created,
  };
}

/* ---------- Medication list ---------- */

/** My medications, in the order I added them. */
export async function listMedications(): Promise<Medication[]> {
  const all = await idbGetAll<Medication>(MEDICATIONS_STORE);
  return all.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function addMedication(name: string, timing: string): Promise<Medication> {
  const t = now();
  const med: Medication = {
    id: `med-${newId()}`,
    name: name.trim().slice(0, MED_NAME_MAX),
    timing: timing.trim().slice(0, MED_TIMING_MAX),
    createdAt: t,
    updatedAt: t,
  };
  await idbPut(MEDICATIONS_STORE, med);
  return med;
}

/** Removes a medication from my list. Days that already checked it off keep it (with its name). */
export const deleteMedication = (id: string) => idbDelete(MEDICATIONS_STORE, id);

export function medicationFromBackup(raw: unknown): Medication | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (typeof m.name !== 'string' || !m.name.trim()) return null;
  const created = isIsoTime(m.createdAt) ? m.createdAt : isIsoTime(m.updatedAt) ? m.updatedAt : now();
  return {
    id: typeof m.id === 'string' && m.id.startsWith('med-') ? m.id : `med-${newId()}`,
    name: m.name.trim().slice(0, MED_NAME_MAX),
    timing: typeof m.timing === 'string' ? m.timing.trim().slice(0, MED_TIMING_MAX) : '',
    createdAt: created,
    updatedAt: isIsoTime(m.updatedAt) ? m.updatedAt : created,
  };
}
