/*
  The floating voice assistant, on the device side. It sends the short chat plus a small picture of the relevant
  days to /api/assistant, then carries out the actions that come back through the very same functions the Daily
  Sprout buttons use (so every screen shows the change at once), and writes the confirmation from what actually
  happened. Nothing here is saved: the chat lives only in the open panel.
*/
import { isValidDayKey } from './calendar';
import { loginHeader, signInNote } from './aiAuth';
import { ONE_YEAR_DAYS, daysBetween, fullDate, resolvePastDate, resolveSpokenDate } from './spokenDate';
import { amendUndo, beginUndo, endUndo, noteCreated, noteRecord, type UndoSnapshot } from './undo';
import { closest, kShorthand, likeness, negated, numbersIn, ordinal, spelledAlike } from './voiceText';
import { FOOD_MEMORY_STORE, HEALTH_STORE, MEDICATIONS_STORE } from './db';
import { findSavedFood, listSavedFoods, saveFood, type SavedFood } from './foodMemory';
import { LIMITS, MOODS, getQuickEntry, newId, todayKey, type Mood } from './journal';
import { INTENTION_MAX, MED_NAME_MAX, MED_TIMING_MAX, addAskLog, addMedication, getHealthDay, healthId, listMedications, numbersFor, portionOf, type FoodLog, type Medication } from './health';
import { notifyDataChanged } from './dataEvents';
import {
  addFood,
  addTodo,
  addWater,
  dayName,
  allFoodNames,
  foodKey,
  deleteFood,
  deleteTodo,
  moveTodo,
  moveTodosById,
  renameTodo,
  replaceFood,
  setExercise,
  setIntention,
  setMedTaken,
  updateQuickEntry,
  setStretch,
  setSteps,
  setTodoDone,
  setWater,
  shiftDay,
} from './sprout';

export type AssistantMessage = { role: 'user' | 'assistant'; content: string };

export class AssistantError extends Error {}

/**
 * The days Ask Thrive works with: the day on screen ("today") and the day after it can be changed; the day before
 * can only be read (to answer, or to copy from). Nothing further away is sent or changed.
 */
/** Something the last recording added or changed, so "that" and "it" in the next one can find it. Memory only. */
export type RecentItem = { kind: 'food' | 'todo'; date: string; id: string };

async function buildContext(page: string, day: string, recent: RecentItem[]) {
  const today = todayKey();
  const yesterday = shiftDay(day, -1);
  const tomorrow = shiftDay(day, 1);
  const days: Record<string, unknown> = {};
  for (const key of [yesterday, day, tomorrow]) {
    const d = await getHealthDay(key);
    const quick = await getQuickEntry(key);
    days[key] = {
      name: key === day ? 'today (the day on screen)' : key === tomorrow ? 'tomorrow' : 'yesterday',
      weekday: new Date(`${key}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' }),
      canChange: key !== yesterday,
      mood: quick?.mood ?? null,
      intention: d?.intention ?? '',
      todos: (d?.todos ?? []).map((t) => ({ id: t.id, text: t.text, done: t.done })),
      foods: (d?.foods ?? []).map((f) => ({
        id: f.id,
        name: f.name || 'something',
        calories: f.calories,
        protein: f.protein,
        sugar: f.sugar,
        addedSugar: f.addedSugar,
        ...(f.count && f.count > 1 ? { count: f.count } : {}),
        ...(f.estimate ? { estimate: true } : {}),
      })),
      water: d?.water ?? 0,
      steps: d?.steps ?? null,
      exercise: d?.exercise ?? '',
      stretch: !!d?.stretch,
      medsTaken: (d?.meds ?? []).map((m) => m.id),
    };
  }
  // What the last recording added or changed (newest last), with each one's details, wherever it landed.
  const recentItems: unknown[] = [];
  for (const item of recent) {
    const d = await getHealthDay(item.date);
    if (item.kind === 'food') {
      const f = d?.foods?.find((x) => x.id === item.id);
      if (f) recentItems.push({ kind: 'food', date: item.date, id: f.id, name: f.name, count: f.count ?? 1, calories: f.calories, protein: f.protein, sugar: f.sugar, addedSugar: f.addedSugar, estimate: !!f.estimate, portion: f.portion ?? '' });
    } else {
      const t = d?.todos?.find((x) => x.id === item.id);
      if (t) recentItems.push({ kind: 'todo', date: item.date, id: t.id, text: t.text, done: t.done });
    }
  }
  // The week before yesterday, names only: so "the same as on Monday" / "delete the pasta from Tuesday" can name it.
  const earlierDays: unknown[] = [];
  for (let i = 2; i <= 8; i++) {
    const key = shiftDay(day, -i);
    const foods = ((await getHealthDay(key))?.foods ?? []).map((f) => f.name).filter(Boolean);
    if (foods.length) earlierDays.push({ date: key, weekday: new Date(`${key}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' }), foods });
  }
  const meds = await listMedications();
  // Food memory: my saved foods with my exact numbers for one portion (never learned from estimates).
  const known = (await listSavedFoods().catch(() => [] as SavedFood[])).map(asKnown);
  const foodNames = await allFoodNames().catch(() => [] as string[]);
  return {
    context: {
      page,
      realToday: today,
      realTodayWeekday: new Date(`${today}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' }),
      contextDay: day,
      tomorrowOfContext: tomorrow,
      yesterdayOfContext: yesterday,
      days,
      earlierDays,
      medications: meds.map((m) => ({ id: m.id, name: m.name, usualTime: m.timing })),
      knownFoods: known.map((f) => ({ name: f.name, portion: f.portion ?? '', calories: f.calories, protein: f.protein, sugar: f.sugar, addedSugar: f.addedSugar })),
      recent: recentItems,
      foodNamesBefore: foodNames,
    },
    medications: meds,
    known,
    foodNames,
  };
}

/** One turn: returns the assistant's question/answer, or what was done. */
/** Quick-entry words waiting for a mood (a quick entry can't be saved without one); kept in memory only. */
export type HeldEntry = { date: string; note: string; intention: string };

/** What one spoken request produced: one line per toast, whether the last line is a question to answer, and any note waiting for a mood. */
export type AssistantResult = {
  lines: string[];
  question: string | null;
  held: HeldEntry | null;
  /** How to put back everything this recording changed (null if it changed nothing). */
  undo: UndoSnapshot | null;
  /** The foods and to-dos this recording added or changed, for "that" in the next one (null: keep the earlier ones). */
  recent: RecentItem[] | null;
  /** The language they spoke ("en", "es"…), so later toasts (like "Undone") can follow it. */
  lang: string;
  /** How long the sorting request took (ms), for the timing line in the console. */
  sortMs: number;
  /** This recording's entry in the day's working memory, so Undo can take it out too. */
  logged: { date: string; id: string } | null;
};

/** "14:02" for a moment, on this device's clock. */
const clockTime = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * Ask Thrive's own last few recordings today (what was said, what it did), newest last: compact lines for the
 * RECENT CONTEXT block, so follow-ups like "you forgot one" or "add that to tomorrow too" can be understood.
 */
async function recentContext(): Promise<{ time: string; said: string; did: string }[]> {
  const log = (await getHealthDay(todayKey()).catch(() => undefined))?.askLog ?? [];
  return log.map((e) => ({ time: clockTime(e.at), said: e.said.slice(0, 300), did: e.did.slice(0, 400) }));
}

/** One line saying what a recording did, from its confirmations: "Added Edamame 150 kcal est.; Copied 3 to-dos…". */
function didLine(lines: string[]): string {
  const parts = lines.map((l) => l.replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '')).filter(Boolean);
  return (parts.join('; ') || 'nothing').slice(0, 600);
}

/** Letters and digits only, for "is this already in the note?" checks. */
const wordsOnly = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * What follows "note:", "write down…", "jot down…", "make a note…" in what they said — to the end of that sentence.
 * The assistant is told to put these in the note; this makes sure it happens even if it didn't.
 */
export function explicitNotes(said: string): string[] {
  const out: string[] = [];
  const re = /(?:^|[.!?]\s+|,\s*(?:and|also)\s+|\band\s+)(?:please\s+)?(?:note(?:\s+that)?|write\s+(?:this\s+)?down(?:\s+that)?|jot\s+(?:this\s+)?down(?:\s+that)?|make\s+a\s+note(?:\s+that)?|add\s+(?:a\s+note|to\s+my\s+note)(?:\s+that)?|put\s+in\s+my\s+note(?:\s+that)?)\s*[:,\-–—]?\s+([^.!?]+[.!?]?)/gi;
  for (const m of said.matchAll(re)) {
    const text = m[1].trim().replace(/^["“']|["”']$/g, '');
    if (wordsOnly(text).length >= 3) out.push(text.charAt(0).toUpperCase() + text.slice(1));
  }
  return out;
}

/** "Added to today's note." (and a word if the note was full). */
const noteLine = (date: string, trimmed: boolean) => `Added to ${onDay(date)}’s note${trimmed ? ' (the note was full, so the end was cut off)' : ''}.`;
const needMoodLine = (date: string) => `I’ve kept your note ready. How did ${onDay(date)} feel overall? Tell me and I’ll save it.`;

/** Adds to a day's quick entry; returns the lines to show, or the words to hold if the day has no mood yet. */
async function addToEntry(date: string, note: string, intention: string): Promise<{ lines: string[]; held: HeldEntry | null }> {
  const result = await updateQuickEntry(date, { note, intention });
  if (!result.saved) return { lines: [], held: { date, note, intention } };
  const lines: string[] = [];
  if (result.note) lines.push(noteLine(date, result.trimmed));
  if (result.intention) lines.push(`Set ${onDay(date)}’s intention for tomorrow: ${intention.replace(/[.!]+$/, '')}.`);
  return { lines, held: null };
}

const joinHeld = (a: HeldEntry | null, b: HeldEntry | null): HeldEntry | null =>
  !a ? b : !b ? a : a.date !== b.date ? b : { date: a.date, note: [a.note, b.note].filter(Boolean).join(' '), intention: b.intention || a.intention };

/** One turn: carries out what was asked and returns a line for each thing done or not done. */
export async function askAssistant(
  page: string,
  day: string,
  chat: AssistantMessage[],
  signal?: AbortSignal,
  heldBefore: HeldEntry | null = null,
  recent: RecentItem[] = [],
): Promise<AssistantResult> {
  screenIsToday = day === todayKey();
  const latestWords = chat.at(-1)?.content ?? '';
  const quoted = `“${str(latestWords, 120)}${latestWords.length > 120 ? '…' : ''}”`;
  const { context, medications, known, foodNames } = await buildContext(page, day, recent);
  (context as Record<string, unknown>).recentContext = await recentContext();
  let res: Response;
  const askedAt = Date.now();
  const login = await loginHeader();
  if (!login) throw new AssistantError(signInNote('Ask Thrive'));
  try {
    res = await fetch('/api/assistant', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...login },
      body: JSON.stringify({ messages: chat, context }),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    console.warn('[Ask Thrive] could not reach /api/assistant', { said: latestWords, error: err });
    throw new AssistantError(`Couldn’t do: ${quoted}, because I couldn’t connect just now. Nothing was changed, so try again in a moment.`);
  }
  const data = (await res.json().catch(() => null)) as { say?: unknown; actions?: unknown; ask?: unknown; unplaced?: unknown; cannot?: unknown; lang?: unknown; error?: unknown; debug?: unknown } | null;
  const sortMs = Date.now() - askedAt;
  if (!res.ok || !data) {
    // The real reason goes to this device's console (for debugging); the toast says what couldn't be done.
    console.warn('[Ask Thrive] request failed', { said: latestWords, status: res.status, error: data?.error ?? 'no reply', modelOutput: data?.debug ?? null });
    throw new AssistantError(
      res.status === 401 || data?.error === 'not_logged_in'
        ? signInNote('Ask Thrive')
        : data?.error === 'auth_unavailable'
          ? 'Couldn’t check your login just now. Nothing was changed, so try again in a moment.'
          : data?.error === 'daily_limit'
        ? 'That’s all the help I can give today. Everything still works by hand.'
        : data?.error === 'service_paused'
          ? 'Thrive’s helper is resting for now, so nothing was changed. It will be back later, and everything still works by hand.'
          : data?.error === 'rate_limited' || data?.error === 'provider_busy'
          ? `Couldn’t do: ${quoted}, because the AI service is rate limited right now (too many requests in a short time). I tried again once. Nothing was changed, so try again in a minute.`
          : data?.error === 'unreadable'
            ? `Couldn’t place: ${quoted}. Nothing was changed. Try saying it another way, or one part at a time.`
            : `Couldn’t do: ${quoted} just now. Nothing was changed, so try again in a moment.`,
    );
  }
  const actions = Array.isArray(data.actions) ? data.actions : [];
  const say = typeof data.say === 'string' ? data.say.trim() : '';
  const asking = !!say && (data.ask === true || /\?\s*$/.test(say));
  const said = chat.filter((m) => m.role === 'user').map((m) => m.content).join(' ');
  const latest = chat.at(-1)?.content ?? '';
  // Every record written from here on is copied first, so the whole recording can be undone in one tap.
  beginUndo();
  let run: Awaited<ReturnType<typeof runActions>> = { lines: [], held: null, touched: [] };
  try {
    if (actions.length) run = await runActions(actions, said, medications, day, known, recent, foodNames, latest);
  } catch (err) {
    // Never reached normally (each action catches its own problems); whatever was saved before this stays saved.
    console.error('[Ask Thrive] running the actions failed', { said: latest, actions, error: err });
    run.lines.push(`Couldn’t do: part of ${quoted}. Anything above this was saved.`);
  }
  const lines = run.lines;
  let held = run.held;
  try {

  // "note: …" / "write down …" always reach the note, even if the assistant missed one.
  const noteNow = (await getQuickEntry(day))?.note ?? '';
  const inNote = (t: string) => wordsOnly(noteNow).includes(wordsOnly(t)) || (!!held && wordsOnly(held.note).includes(wordsOnly(t)));
  const missed = explicitNotes(latest).filter((t) => !inNote(t));
  if (missed.length) {
    const r = await addToEntry(day, missed.join(' '), '');
    if (r.lines.length && !lines.some((l) => l.startsWith(`Added to ${onDay(day)}’s note`))) lines.push(...r.lines);
    held = joinHeld(held, r.held);
  }

  // Words held from an earlier question about the mood: saved as soon as that day has a mood.
  if (heldBefore) {
    if ((await getQuickEntry(heldBefore.date))?.mood) {
      const r = await addToEntry(heldBefore.date, heldBefore.note, heldBefore.intention);
      for (const l of r.lines) if (!lines.includes(l)) lines.push(l);
    } else held = joinHeld(heldBefore, held);
  }

  } catch (err) {
    console.error('[Ask Thrive] adding to the note failed', { said: latest, error: err });
  }
  const undo = await endUndo().catch((err) => {
    console.error('[Ask Thrive] preparing Undo failed', err);
    return null;
  });

  // Anything heard that fits no field, or asked that can't be done here, is shown — nothing is dropped without a word.
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((u): u is string => typeof u === 'string' && !!u.trim()).slice(0, 10) : []);
  for (const u of strings(data.unplaced)) lines.push(`Couldn’t place: “${str(u, 200).replace(/^["“]|["”]$/g, '')}”`);
  for (const c of strings(data.cannot)) lines.push(`Couldn’t do: ${str(c, 200).replace(/[.!]+$/, '')}.`);
  if (say) lines.push(say); // the question it needs answered, or a problem to explain
  if (!lines.length && !held) lines.push(latest.trim() ? `Couldn’t place: “${str(latest, 200)}”` : 'Sorry, I didn’t catch that. Could you say it another way?');

  // This recording goes into today's working memory (what was said, what was done), for the next ones' follow-ups.
  // When it changed something, Undo takes the memory entry back out with the rest.
  let logged: AssistantResult['logged'] = null;
  try {
    const entry = { id: `ask-${newId()}`, at: new Date().toISOString(), said: latest.trim(), did: didLine(lines) };
    const logDay = todayKey();
    const write = () => addAskLog(logDay, entry);
    if (undo) await amendUndo(undo, HEALTH_STORE, healthId(logDay), write);
    else await write();
    logged = { date: logDay, id: entry.id };
  } catch (err) {
    console.warn('[Ask Thrive] could not note this recording for follow-ups', err);
  }

  let question = asking ? say : null;
  if (held && !question) {
    question = needMoodLine(held.date);
    lines.push(question);
  }
  // They spoke another language: the confirmations follow it (names, quotes and numbers stay as they are).
  const lang = typeof data.lang === 'string' && /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/i.test(data.lang) ? data.lang.toLowerCase() : 'en';
  let shown = [...new Set(lines)]; // the same line twice (e.g. an action and a "cannot" about one thing) shows once
  if (!lang.startsWith('en')) {
    const english = shown;
    shown = await translateLines(english, lang, signal);
    if (question) question = shown[english.indexOf(question)] ?? question;
  }
  return { lines: shown, question, held, undo, recent: run.touched.length ? run.touched : null, lang, sortMs, logged };
}

/** The confirmation lines in another language; the English lines if that doesn't work (they're never lost). */
export async function translateLines(lines: string[], lang: string, signal?: AbortSignal): Promise<string[]> {
  if (!lines.length || lang.startsWith('en')) return lines;
  try {
    const login = await loginHeader();
    if (!login) return lines;
    const res = await fetch('/api/assistant', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...login },
      body: JSON.stringify({ translate: { lang, lines } }),
      signal,
    });
    const data = (await res.json().catch(() => null)) as { lines?: unknown } | null;
    const out = res.ok && Array.isArray(data?.lines) ? data.lines.filter((l): l is string => typeof l === 'string' && !!l.trim()) : [];
    return out.length === lines.length ? out : lines;
  } catch {
    return lines;
  }
}

/* -------------------------------------------- carrying out actions -------------------------------------------- */

const str = (v: unknown, max = 140) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);

/** A date the assistant gave, if it's real and within about a year of today. */
function dateOf(v: unknown): string | null {
  if (typeof v !== 'string' || !isValidDayKey(v)) return null;
  const diff = Math.abs(Date.parse(`${v}T12:00:00`) - Date.parse(`${todayKey()}T12:00:00`)) / 864e5;
  return diff <= 400 ? v : null;
}

/**
 * Whether the day on screen is the real today. What they SAY is read from the day on screen ("yesterday" = the day
 * before the one they're looking at), so when they're looking at another day, a confirmation that said "today" or
 * "tomorrow" by the real calendar would read as the wrong day. Then every confirmation names the day in full.
 */
let screenIsToday = true;
const fullDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

/** "today", "tomorrow", or "Monday, November 23" (always the full day when they're on another day). */
const onDay = (d: string) => {
  if (!screenIsToday) return fullDay(d);
  const n = dayName(d);
  return ['Today', 'Tomorrow', 'Yesterday'].includes(n) ? n.toLowerCase() : n;
};
const forDay = (d: string) => `for ${onDay(d)}`;

/**
 * Every number the person actually said — digits, "5k", and number words ("eight thousand five hundred") — so
 * nothing is ever invented.
 */
function numbersSaid(text: string): Set<number> {
  const out = numbersIn(text);
  if (/\b(no|none|zero|without)\b|\bfree\b/i.test(text)) out.add(0); // "no sugar", "sugar-free"
  if (/\btwice\b/i.test(text)) out.add(2); // "same pasta as yesterday, twice"
  return out;
}

/**
 * The medication they meant: by id, by its exact name, or — for a misheard name ("magnesian") — the one name on
 * their list that's clearly closest. `heard` is set when the words weren't the exact name, so the toast can say so.
 */
function findMed(meds: Medication[], id: unknown, name: unknown): { med: Medication | null; heard: string | null } {
  const byId = meds.find((m) => m.id === id);
  const spoken = str(name, 60);
  if (byId) return { med: byId, heard: spoken && spoken.toLowerCase() !== byId.name.toLowerCase() && likeness(spoken, byId.name) < 0.9 ? spoken : null };
  if (!spoken) return { med: null, heard: null };
  const exact = meds.find((m) => m.name.toLowerCase() === spoken.toLowerCase());
  if (exact) return { med: exact, heard: null };
  const near = closest(spoken, meds, (m) => m.name, 0.75);
  return { med: near, heard: near && likeness(spoken, near.name) < 0.9 ? spoken : null };
}

async function findTodo(date: string, id: unknown, text: unknown) {
  const todos = (await getHealthDay(date))?.todos ?? [];
  const byId = todos.find((t) => t.id === id);
  if (byId) return byId;
  const n = str(text || id).toLowerCase();
  const hits = n ? todos.filter((t) => t.text.toLowerCase().includes(n)) : [];
  return hits.length === 1 ? hits[0] : null;
}

/** The day's quick-entry mood from what the assistant sent ("good" → "Good"), or null. */
const moodOf = (v: unknown): Mood | null => MOODS.find((m) => m.toLowerCase() === str(v, 20).toLowerCase()) ?? null;

/** Numbers said right next to their nutrient ("200 calories", "20 grams of protein"): these are used exactly. */
function statedNutrients(text: string): { calories: number | null; protein: number | null } {
  const t = text.replace(/(\d),(\d{3})/g, '$1$2');
  const cal = t.match(/(\d+(?:\.\d+)?)\s*-?\s*(?:k?cals?|kcals?|calories?|calor[ií]as?|kalorien|calorie|kalori|калори\w*)(?![\p{L}])/iu);
  const pro = t.match(/(\d+(?:\.\d+)?)\s*-?\s*(?:g|grams?|gramos?|grammes?|gramm|grammi|gramas?)\s*(?:of\s+|de\s+|di\s+|d['’]\s*)?(?:protein|prote[ií]nas?|prot[eé]ines?|proteine|proteína)(?![\p{L}])/iu);
  return { calories: cal ? Number(cal[1]) : null, protein: pro ? Number(pro[1]) : null };
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** The part of the request an action was about, in plain words ("the pasta", "“call grandma”"), for its toast. */
function partName(a: Record<string, unknown>): string {
  const food = str(a.name, 60) || str(a.oldName, 60);
  if (food) return `the ${food.toLowerCase()}`;
  const text = str(a.text, 60) || str(a.oldText, 60);
  return text ? `“${text}”` : '';
}

/* ------------------------------------------ portion math ------------------------------------------ */

/** Units that can be compared, in a base unit per kind (weight in grams, volume in ml). */
const UNITS: Record<string, { kind: 'weight' | 'volume'; factor: number; label: string }> = {
  g: { kind: 'weight', factor: 1, label: 'g' }, gram: { kind: 'weight', factor: 1, label: 'g' }, grams: { kind: 'weight', factor: 1, label: 'g' },
  kg: { kind: 'weight', factor: 1000, label: 'kg' }, oz: { kind: 'weight', factor: 28.349523125, label: 'oz' }, ounce: { kind: 'weight', factor: 28.349523125, label: 'oz' }, ounces: { kind: 'weight', factor: 28.349523125, label: 'oz' },
  lb: { kind: 'weight', factor: 453.59237, label: 'lb' }, ml: { kind: 'volume', factor: 1, label: 'ml' }, l: { kind: 'volume', factor: 1000, label: 'l' }, cl: { kind: 'volume', factor: 10, label: 'cl' },
  'fl oz': { kind: 'volume', factor: 29.5735295625, label: 'fl oz' },
};

/** Fractions said in words or as a percentage: "half" 1/2, "a third" 1/3, "80 percent" 0.8 (exact, never rounded). */
function fractionsSaid(text: string): Map<number, string> {
  const t = text.toLowerCase();
  const out = new Map<number, string>();
  const add = (re: RegExp, v: number, label: string) => re.test(t) && out.set(v, label);
  add(/\bhalf\b|\bhalves\b/, 1 / 2, 'half');
  add(/\b(a|one|1)\s+third\b|\b1\/3\b/, 1 / 3, 'a third');
  add(/\b(two|2)\s+thirds\b|\b2\/3\b/, 2 / 3, 'two thirds');
  add(/\b(a|one|1)\s+quarter\b|\b1\/4\b|\ba fourth\b/, 1 / 4, 'a quarter');
  add(/\b(three|3)\s+quarters\b|\b3\/4\b/, 3 / 4, 'three quarters');
  add(/\b(a|one|1)\s+fifth\b|\b1\/5\b/, 1 / 5, 'a fifth');
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)\s*(?:%|percent\b|per cent\b)/g)) out.set(Number(m[1]) / 100, `${m[1]}%`);
  return out;
}

type Base = { calories: number | null; protein: number | null; sugar: number | null; addedSugar: number | null };

/**
 * Works out how much of the stated amount was eaten, and the numbers it scales. My numbers must be ones I said
 * (or my remembered numbers for that food); the amounts too. Anything that doesn't add up is said, not guessed.
 */
function portionMath(
  a: Record<string, unknown>,
  said: string,
  numbers: Set<number>,
  knownFood: FoodLog | null,
): { ratio: number; base: Base; eatenLabel: string; fromLabel: string; name?: string; amount?: { n: number; unit: string } } | { error: string } {
  const about = /\b(about|around|roughly|approximately|approx|nearly|almost|like)\b/i.test(said) ? 'about ' : '';
  const said1 = (v: unknown) => {
    const n = num(v);
    return n !== null && numbers.has(n) ? n : null;
  };
  // The base numbers: the ones I said now, or my usual numbers for this food.
  const spoken: Base = { calories: said1(a.calories), protein: said1(a.protein), sugar: said1(a.sugar), addedSugar: said1(a.addedSugar) };
  const saidAny = Object.values(spoken).some((v) => v !== null);
  const base: Base = saidAny
    ? spoken
    : knownFood
      ? { calories: knownFood.calories, protein: knownFood.protein, sugar: knownFood.sugar, addedSugar: knownFood.addedSugar }
      : spoken;
  if (!saidAny && !knownFood) return { error: 'I didn’t hear the numbers to scale from' };

  // A share of it ("half", "a third", "80 percent", or "two of them").
  if (a.fraction !== undefined && a.fraction !== null && !a.eaten) {
    const f = num(a.fraction);
    if (f === null || f <= 0 || f > 20) return { error: 'I couldn’t tell how much of it you had' };
    const words = fractionsSaid(said);
    const match = [...words.entries()].find(([v]) => Math.abs(v - f) < 0.011);
    const whole = Number.isInteger(f) && numbers.has(f) ? f : null;
    if (!match && whole === null) return { error: 'I couldn’t tell how much of it you had' };
    const ratio = match ? match[0] : whole!;
    const eatenLabel = match ? `, ${about}${match[1]}` : ` × ${whole}`;
    return { ratio, base, eatenLabel, fromLabel: saidAny ? 'the whole' : `your usual ${knownFood!.portion || knownFood!.name}`, ...(saidAny ? {} : { name: knownFood!.name }) };
  }

  // Amounts: "150 g … I had 135 g", "per 100 g … I had 250 g".
  const amount = (v: unknown) => {
    const o = (v ?? {}) as Record<string, unknown>;
    const n = num(o.amount);
    const unitWord = str(o.unit, 12).toLowerCase().replace(/\.$/, '');
    return { n: n !== null && numbers.has(n) ? n : null, unitWord, unit: UNITS[unitWord] ?? null };
  };
  const eaten = amount(a.eaten);
  const of = amount(a.base);
  if (eaten.n === null || eaten.n <= 0) return { error: 'I didn’t catch how much you had' };
  if (!saidAny) return { error: `I only know your usual ${knownFood!.name}, not how much it weighs, so I can’t scale it by weight` };
  if (of.n === null || of.n <= 0) return { error: 'I didn’t catch the amount your numbers are for' };
  let ratio: number;
  if (eaten.unit && of.unit) {
    if (eaten.unit.kind !== of.unit.kind) return { error: `I can’t compare ${eaten.unitWord} with ${of.unitWord}` };
    ratio = (eaten.n * eaten.unit.factor) / (of.n * of.unit.factor);
  } else if (eaten.unitWord && eaten.unitWord === of.unitWord) {
    ratio = eaten.n / of.n; // pieces, slices, cups… the same unit on both sides
  } else if (!eaten.unitWord && !of.unitWord) {
    ratio = eaten.n / of.n;
  } else return { error: `I can’t compare ${eaten.unitWord || 'that'} with ${of.unitWord || 'that'}` };
  if (!(ratio > 0) || ratio > 50) return { error: 'the amounts didn’t add up' };
  const label = (x: { n: number | null; unitWord: string; unit: (typeof UNITS)[string] | null }) =>
    `${x.n}${x.unit ? (x.unit.label.length <= 2 ? x.unit.label : ` ${x.unit.label}`) : x.unitWord ? ` ${x.unitWord}` : ''}`;
  return { ratio, base, eatenLabel: ` ${about}${label(eaten)}`, fromLabel: label(of), amount: { n: eaten.n, unit: eaten.unit ? eaten.unit.label : eaten.unitWord } };
}
const kcalText = (n: number) => n.toLocaleString();

/** A saved food in the shape Ask Thrive works with (a food entry with my exact numbers for its portion). */
const asKnown = (f: SavedFood): FoodLog & { updatedAt: string } => ({
  id: f.id,
  name: f.name,
  calories: f.calories,
  protein: f.protein,
  sugar: f.sugar,
  addedSugar: f.addedSugar,
  ...(f.portion ? { portion: f.portion } : {}),
  createdAt: f.createdAt,
  updatedAt: f.updatedAt,
});
/** "Remember this instead", "use that from now on": the saved food's numbers may change. */
const REMEMBER_WORDS = /\b(remember (this|that|it|these)( one| numbers)?( instead)?|from now on|(that'?s|it'?s|make (it|that)) my usual( now)?|save (it|this|that) (as|to) (my )?(usual|food memory))\b/i;

/** Did they say the portion themselves ("a bowl of…", "two slices")? Else it was a typical serving I assumed. */
function portionWasSaid(portion: string, said: string, flag: unknown): boolean {
  if (flag === true) return true;
  const t = said.toLowerCase();
  const generic = new Set(['about', 'typical', 'serving', 'medium', 'regular', 'standard', 'cooked', 'with', 'cups', 'grams', 'one', 'piece']);
  return portion
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 3 && !generic.has(w))
    .some((w) => new RegExp(`\\b${w.replace(/(e?s)$/, '')}`).test(t));
}

/**
 * A backup estimate for a food the main reply left without numbers (one portion). 'unknown' when it really
 * can't tell what the food is; null when it couldn't be reached (then the food is logged and that's said).
 */
async function backupEstimate(name: string, portion: string): Promise<(Base & { portion: string }) | 'unknown' | null> {
  try {
    const login = await loginHeader();
    if (!login) return null;
    const res = await fetch('/api/assistant', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...login },
      body: JSON.stringify({ estimate: { name, portion } }),
      signal: AbortSignal.timeout(10_000), // a slow backup never holds the recording up
    });
    const v = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || !v) return null;
    if (v.known === false) return 'unknown';
    const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null);
    const calories = n(v.calories);
    if (calories === null) return null;
    return { calories: Math.round(calories), protein: n(v.protein), sugar: n(v.sugar), addedSugar: n(v.addedSugar), portion: typeof v.portion === 'string' ? v.portion.slice(0, 60) : '' };
  } catch {
    return null;
  }
}

/* ------------------------------------------ finding foods by name ------------------------------------------ */

/** A food name for comparing: no "a/my/the", no "entry"/"one" at the end, and plurals as singulars ("cookies" = "cookie"). */
const foodWords = (name: string) =>
  foodKey(name)
    .replace(/\s+(entry|entries|one|ones|thing|item)$/, '')
    .split(' ')
    .filter(Boolean)
    .map((w) => (w.length > 3 ? w.replace(/(ch|sh|x|ss)es$/, '$1').replace(/oes$/, 'o').replace(/([^s])s$/, '$1').replace(/ie$/, 'y') : w));
const sameFood = (a: string, b: string) => {
  const x = foodWords(a).join(' ');
  return !!x && x === foodWords(b).join(' ');
};

/**
 * The foods on a day that a spoken name means, best match first and — among equally good ones — the most recently
 * logged first: the same name ("cookies" = "Cookie"), then a name made of the same words ("pasta" ↔ "Pasta and
 * pesto"), then a close spelling ("chocolat cookie"). Nothing that's merely a bit alike.
 */
function matchFoods(list: FoodLog[], spoken: string): FoodLog[] {
  const said = foodWords(spoken);
  if (!said.length) return [];
  const score = (f: FoodLog) => {
    const name = foodWords(f.name);
    if (!name.length) return 0;
    if (name.join(' ') === said.join(' ')) return 1;
    if (said.every((w) => name.includes(w)) || name.every((w) => said.includes(w))) return 0.9;
    return likeness(said.join(' '), name.join(' '));
  };
  const scored = list.map((f) => ({ f, s: score(f) })).filter((x) => x.s >= 0.7);
  if (!scored.length) return [];
  const best = Math.max(...scored.map((x) => x.s));
  return scored
    .filter((x) => x.s >= best - 0.001)
    .map((x) => x.f)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** "about 520 cal, 18g protein (est.)" / "400 cal" / "no calories". */
function foodNumbers(f: { calories: number | null; protein: number | null; estimate?: boolean }, withProtein = true): string {
  if (f.calories === null && (f.protein === null || !withProtein)) return 'no numbers';
  const about = f.estimate ? 'about ' : '';
  const parts = [f.calories === null ? null : `${about}${kcalText(f.calories)} cal`, withProtein && f.protein !== null ? `${f.calories === null ? about : ''}${f.protein}g protein` : null].filter(Boolean);
  return `${parts.join(', ')}${f.estimate ? ' (est.)' : ''}`;
}

/** Can these numbers be my usual ones for this food? (my own numbers, one of it, not scaled or changed) */
const isUsual = (f: FoodLog) => f.calories !== null && !f.estimate && !f.scaled && !f.edited && !(f.count && f.count > 1);

/**
 * Runs every action and returns one short line for each: what was done, or — when an action can't be done —
 * "Couldn't do: …". Nothing is ever skipped silently. Only the day on screen and the day after it are changed;
 * the day before is only read.
 */
async function runActions(
  actions: unknown[],
  said: string,
  meds: Medication[],
  day: string,
  known: FoodLog[],
  recent: RecentItem[] = [],
  foodNames: string[] = [],
  latest = said,
): Promise<{ lines: string[]; held: HeldEntry | null; touched: RecentItem[] }> {
  const touched: RecentItem[] = [];
  const touch = (kind: RecentItem['kind'], date: string, id: string) => {
    const i = touched.findIndex((t) => t.id === id);
    if (i >= 0) touched.splice(i, 1);
    touched.push({ kind, date, id });
  };
  const numbers = numbersSaid(said);
  const tomorrow = shiftDay(day, 1);
  const canChange = new Set([day, tomorrow]);
  let held: HeldEntry | null = null;
  const out: string[] = [];
  const foods: Record<string, string[]> = {};
  const foodActions = actions.filter((x) => (x as { type?: unknown } | null)?.type === 'add_food').length;
  const stated = foodActions === 1 ? statedNutrients(said) : { calories: null, protein: null };

  const realToday = todayKey();
  /** "today, Thursday, November 26" / "tomorrow, Friday, November 27" / "Tuesday, December 15": always the full date. */
  const dateLabel = (d: string) => {
    const full = fullDate(d, realToday);
    if (!screenIsToday) return full;
    return d === realToday ? `today, ${full}` : d === shiftDay(realToday, 1) ? `tomorrow, ${full}` : full;
  };
  /**
   * For to-dos and the Little sprout: any day from today up to a year ahead (and the day on screen). The words they
   * used ("December 15th", "next Friday") are read here on the device; the AI's own date is only a fallback.
   * A day in the past or too far away is said back and nothing is written.
   */
  const anyDay = (dateValue: unknown, whenValue: unknown): string | null => {
    const when = str(whenValue, 80);
    const fromWords = when ? resolveSpokenDate(when, realToday, day) : null;
    const date = fromWords ?? (typeof dateValue === 'string' && isValidDayKey(dateValue) ? dateValue : null);
    if (!date) {
      out.push(when ? `Couldn’t do: I couldn’t work out which day “${when}” is.` : 'Couldn’t do: one part, because I couldn’t tell which day you meant.');
      return null;
    }
    if (date === day) return date;
    if (date < realToday) { out.push(`Couldn’t do: ${fullDate(date, realToday)} is in the past.`); return null; }
    if (daysBetween(realToday, date) > ONE_YEAR_DAYS) { out.push(`Couldn’t do: ${fullDate(date, realToday)} is more than a year away.`); return null; }
    return date;
  };

  /**
   * For corrections and "the same as…": the day on screen, a day they named ("yesterday", "on Monday", "November
   * 20th") up to a year back, or any day the last recording landed on. Said back when it can't be used.
   */
  const correctable = new Set([day, ...recent.map((x) => x.date)]);
  const pastOrRecent = (dateValue: unknown, whenValue: unknown, what: string): string | null => {
    const when = str(whenValue, 80);
    const fromWords = when ? resolvePastDate(when, realToday, day) : null;
    if (when && !fromWords && !(typeof dateValue === 'string' && isValidDayKey(dateValue))) {
      out.push(`Couldn’t do: ${what}, because I couldn’t work out which day “${when}” is.`);
      return null;
    }
    const date = fromWords ?? (typeof dateValue === 'string' && isValidDayKey(dateValue) ? dateValue : day);
    if (correctable.has(date)) return date;
    if (date > shiftDay(realToday, 1)) { out.push(`Couldn’t do: ${what} on ${dateLabel(date)}, because that day hasn’t happened yet.`); return null; }
    if (daysBetween(date, realToday) > ONE_YEAR_DAYS) { out.push(`Couldn’t do: ${what} on ${dateLabel(date)}, because that’s more than a year ago.`); return null; }
    return date;
  };
  const correctDay = (a: Record<string, unknown>, what: string) => pastOrRecent(a.date, a.when, what);
  /**
   * The food(s) a correction means on a day: by id, else by name (see matchFoods). With no day named and nothing
   * matching on the day on screen, the days the last recording landed on are looked at too.
   */
  const findFoods = async (date: string, a: Record<string, unknown>, nameValue: unknown) => {
    const look = async (d: string) => {
      const list = (await getHealthDay(d))?.foods ?? [];
      const byId = list.find((f) => f.id === a.id);
      return byId ? [byId] : matchFoods(list, str(nameValue, 60));
    };
    let matches = await look(date);
    let on = date;
    if (!matches.length && !str(a.when) && date === day) {
      for (const d of [...new Set(recent.map((x) => x.date))].reverse()) {
        if (d === date) continue;
        const m = await look(d);
        if (m.length) { matches = m; on = d; break; }
      }
    }
    return { matches, date: on };
  };
  /** To-dos can be on days ahead too: the day they named (ahead or past, within a year), else the day sent or on screen. */
  const todoDay = (a: Record<string, unknown>, what: string): string | null => {
    const when = str(a.when, 80);
    const ahead = when ? resolveSpokenDate(when, realToday, day) : null;
    const date = !when
      ? typeof a.date === 'string' && isValidDayKey(a.date) ? a.date : day
      : ahead && ahead >= realToday ? ahead : resolvePastDate(when, realToday, day) ?? ahead;
    if (!date) { out.push(`Couldn’t do: ${what}, because I couldn’t work out which day “${when}” is.`); return null; }
    if (Math.abs(daysBetween(realToday, date)) > ONE_YEAR_DAYS) { out.push(`Couldn’t do: ${what} on ${dateLabel(date)}, because that’s more than a year away.`); return null; }
    return date;
  };
  /**
   * The day to-dos come FROM: any day within a year either way. "Yesterday", "from Monday" (the most recent
   * Monday), "November 20th" are read as past days; "next Friday", "in two weeks" as days ahead.
   */
  const sourceDay = (a: Record<string, unknown>, what: string): string | null => {
    const when = str(a.fromWhen, 80);
    const fromDate = typeof a.from === 'string' && isValidDayKey(a.from) ? a.from : null;
    let date: string | null;
    if (!when) date = fromDate ?? day;
    else {
      const ahead = /\b(next|coming|upcoming|in (a|an|one|two|three|four|\d+)|from now)\b/i.test(when) ? resolveSpokenDate(when, realToday, day) : null;
      date = ahead ?? resolvePastDate(when, realToday, day) ?? resolveSpokenDate(when, realToday, day) ?? fromDate;
    }
    if (!date) { out.push(`Couldn’t do: ${what}, because I couldn’t work out which day “${when}” is.`); return null; }
    if (Math.abs(daysBetween(realToday, date)) > ONE_YEAR_DAYS) { out.push(`Couldn’t do: ${what} from ${fullDate(date, realToday)}, because that’s more than a year away.`); return null; }
    return date;
  };
  /**
   * What the sentence itself says about moving or copying to-dos between days. "copy my to-dos from today to
   * tomorrow", "move them to Friday", "I didn't get to these, put them tomorrow", "push everything from Monday to
   * Wednesday". `from` is left out when the sentence names no source day (the day on screen is meant).
   */
  const spokenTransfer = (text: string): { from?: string; to: string } | null => {
    const t = ` ${text.toLowerCase().replace(/[’`]/g, "'").replace(/[.,!?]/g, ' ')} `;
    if (!/\b(to-?dos?|todos?|tasks?|things|them|these|those|everything|list)\b/.test(t)) return null;
    const DAY = String.raw`(?:the day after tomorrow|tomorrow|today|tonight|yesterday|(?:next |this |last |coming )?(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday|week)|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?) \d{1,2}(?:st|nd|rd|th)?|\d{1,2}(?:st|nd|rd|th)? (?:of )?(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)|in \d+ days?)`;
    const both = t.match(new RegExp(String.raw`\bfrom (${DAY}) (?:over )?(?:on )?to (${DAY})\b`));
    if (both) return { from: both[1], to: both[2] };
    const reverse = t.match(new RegExp(String.raw`\b(?:to|onto|on|for|into) (${DAY})\b.*\bfrom (${DAY})\b`));
    if (reverse) return { from: reverse[2], to: reverse[1] };
    const target = t.match(new RegExp(String.raw`\b(?:to|onto|on|for|into|until|till|over to)(?: the)? (${DAY})\b`)) ?? t.match(new RegExp(String.raw`\b(?:them|these|those|everything|it|all of (?:them|it)) (?:over )?(?:to |on |for )?(${DAY})\b`));
    if (!target) return null;
    const source = t.match(new RegExp(String.raw`\bfrom (${DAY})\b`));
    return { ...(source ? { from: source[1] } : {}), to: target[1] };
  };
  /** The to-do(s) a name means ("the dentist one"): words in common, or a close spelling. */
  const namedTodos = (list: { id: string; text: string; done: boolean }[], spoken: string) => {
    const key = spoken.toLowerCase().replace(/\b(the|my|one|to-?do|thing)\b/g, ' ').replace(/[^\p{L}\p{N} ]+/gu, ' ').trim().replace(/\s+/g, ' ');
    if (!key) return [];
    const hits = list.filter((t) => t.text.toLowerCase().includes(key) || key.split(' ').every((w) => w.length > 2 && t.text.toLowerCase().includes(w)));
    if (hits.length) return hits.slice(0, 1);
    const near = closest(spoken, list, (t) => t.text, 0.6);
    return near ? [near] : [];
  };
  /** "Cookie, about 160 cal" / "Cookie × 2, 300 cal". */
  const foodShort = (f: FoodLog) =>
    `${cap(f.name || 'a food')}${f.count && f.count > 1 ? ` × ${f.count}` : ''}, ${f.calories === null ? 'no calories' : `${f.estimate ? 'about ' : ''}${kcalText(f.calories)} cal`}`;
  /** When several entries matched and only the newest is changed: which one it was. */
  const whichOne = (f: FoodLog, n: number, date: string) =>
    n > 1 ? ` (the most recent of ${n}, logged at ${timeOf(f.createdAt)}${date === realToday ? ' today' : ''})` : '';
  /** "same as yesterday" / "same as earlier today" / "same as on Monday, November 23". */
  const sameAs = (from: string) =>
    screenIsToday && from === shiftDay(day, -1) ? 'same as yesterday' : screenIsToday && from === day ? 'same as earlier today' : `same as on ${fullDate(from, realToday)}`;
  /** "both" / "all of them" / "all 3": every match, not only the newest. */
  const wantsAll = (v: unknown) => v === true || /\b(both|all of them|all the|every one|each of them|all \d+|all (two|three|four|five))\b/i.test(latest);
  /**
   * Copies a food from an earlier day ("the same pasta as yesterday"): its numbers exactly (an estimate stays
   * marked), or scaled for "but half" / "but only two of them". The toast says the numbers and where they came from.
   */
  const copyFood = async (from: string, to: string, spoken: string, a: Record<string, unknown>): Promise<boolean> => {
    const list = (await getHealthDay(from))?.foods ?? [];
    const byId = list.find((f) => f.id === a.id);
    const matches = byId ? [byId] : matchFoods(list, spoken);
    const food = matches[0];
    if (!food) return false;
    const was = food.count && food.count > 1 ? food.count : 1;
    const count = num(a.count) ?? (/\b(twice|double)\b/i.test(latest) ? 2 * was : null);
    const saidCount = count !== null && Number.isInteger(count) && count >= 1 && count <= 500 && (numbers.has(count) || /\b(twice|double)\b/i.test(latest)) ? count : null;
    // "but half", "twice": from what was sent, or straight from their words if it was left out.
    const said = fractionsSaid(latest);
    const f = num(a.fraction) ?? (said.size === 1 && saidCount === null && /\b(but|only|just)\b/i.test(latest) ? [...said.keys()][0] : null);
    const share = f !== null && f > 0 && f < 1 ? [...said.entries()].find(([v]) => Math.abs(v - f) < 0.011) ?? null : null;
    const ratio = share ? share[0] : saidCount !== null ? saidCount / was : 1;
    const scale = (v: number | null, whole: boolean) => (v === null ? null : whole ? Math.round(v * ratio) : g1(v * ratio));
    // A whole-number count: the new numbers come from the single portion times the count (never a scaled total).
    const newCount = share ? 1 : saidCount ?? was;
    const fromPortion = !share ? numbersFor(portionOf(food), newCount) : null;
    const copy = {
      name: food.name,
      calories: fromPortion ? fromPortion.calories : scale(food.calories, true),
      protein: fromPortion ? fromPortion.protein : scale(food.protein, false),
      sugar: fromPortion ? fromPortion.sugar : scale(food.sugar, false),
      addedSugar: fromPortion ? fromPortion.addedSugar : scale(food.addedSugar, false),
      ...(fromPortion && newCount > 1 ? { per: portionOf(food) } : {}),
      estimate: !!food.estimate,
      portion: share ? '' : food.portion ?? '',
      count: newCount,
      ...(share ? { scaled: `${share[1]} (scaled from ${food.calories === null ? 'the whole' : `${kcalText(food.calories)} cal`})` } : food.scaled ? { scaled: food.scaled } : {}),
      ...(food.amount ? { amount: { n: g1(food.amount.n * (share ? ratio : 1)), unit: food.amount.unit } } : {}),
      ...(food.edited || (ratio !== 1 && !share && !food.estimate) ? { edited: true } : {}),
    };
    const saved = await addFood(to, copy);
    if (saved?.foods?.length) touch('food', to, saved.foods.at(-1)!.id);
    await countSame(to, copy.name);
    const several = matches.length > 1 && from !== to ? `; you had ${matches.length} that day, so I used the latest` : '';
    const where = to === day ? '' : ` ${forDay(to)}`;
    if (share) {
      out.push(`Copied: ${cap(copy.name)}, ${share[1]}: ${foodNumbers(copy)}${where} (${sameAs(from)}${rep(to, copy.name)}, scaled from ${food.calories === null ? 'the whole' : `${food.estimate ? 'about ' : ''}${kcalText(food.calories)} cal`}${several}).`);
    } else {
      const countLabel = copy.count > 1 ? ` × ${copy.count}` : '';
      const each = food.calories === null ? null : Math.round(food.calories / was);
      const fromLabel = ratio !== 1 && each !== null ? `, ${copy.count} × ${food.estimate ? 'about ' : ''}${kcalText(each)} cal` : '';
      out.push(`Copied: ${cap(copy.name)}${countLabel}, ${foodNumbers(copy)}${where} (${sameAs(from)}${fromLabel}${rep(to, copy.name)}${several}).`);
    }
    return true;
  };
  const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const g1 = (n: number) => Math.round(n * 10) / 10;
  /** ", 2nd today" when the same food is on that day more than once (logged normally — people do eat twice). */
  const rep = (date: string, name: string) => {
    const n = repeats.get(`${date}|${foodKey(name)}`) ?? 0;
    return n > 1 ? `, ${ordinal(n)} ${screenIsToday && date === realToday ? 'today' : screenIsToday && date === shiftDay(realToday, 1) ? 'for tomorrow' : `on ${dateLabel(date)}`}` : '';
  };
  const repeats = new Map<string, number>();
  const countSame = async (date: string, name: string) => {
    const n = ((await getHealthDay(date))?.foods ?? []).filter((f) => foodKey(f.name) === foodKey(name)).length;
    repeats.set(`${date}|${foodKey(name)}`, n);
    return n;
  };
  const talkedAboutSugar = /sugar/i.test(latest);
  /**
   * Food memory learns ONLY numbers they said: a new food with its stated numbers (blank stays blank), or — for
   * "remember this instead" — new numbers for a saved one. Never an estimate. Undo covers it like any change.
   */
  const learn = async (name: string, portion: string, nums: Base, existing: FoodLog | null): Promise<SavedFood | null> => {
    if (nums.calories === null && nums.protein === null && nums.sugar === null && nums.addedSugar === null) return null;
    if (existing) {
      await noteRecord(FOOD_MEMORY_STORE, existing.id);
      const saved = await saveFood(
        {
          name: existing.name,
          portion: portion || existing.portion || '',
          calories: nums.calories ?? existing.calories,
          protein: nums.protein ?? existing.protein,
          sugar: nums.sugar ?? existing.sugar,
          addedSugar: nums.addedSugar ?? existing.addedSugar,
        },
        existing.id,
      );
      const i = known.findIndex((k) => k.id === existing.id);
      if (i >= 0) known[i] = asKnown(saved);
      return saved;
    }
    const saved = await saveFood({ name: cap(name), portion, ...nums });
    noteCreated(FOOD_MEMORY_STORE, saved.id);
    known.push(asKnown(saved));
    return saved;
  };

  /** A day that may be changed, or null after saying why not. */
  const writable = (v: unknown): string | null => {
    const date = dateOf(v);
    if (!date) out.push('Couldn’t do: one part, because I couldn’t tell which day you meant.');
    else if (!canChange.has(date)) out.push(`Couldn’t do: the part for ${dateLabel(date)}. I can only log that for today or tomorrow.`);
    else return date;
    return null;
  };
  for (const raw of actions) {
    const a = (raw ?? {}) as Record<string, unknown>;
    try {
      switch (a.type) {
        case 'add_todo': {
          const text = str(a.text);
          if (!text) { out.push('Couldn’t do: add that to-do, because I didn’t catch its words.'); break; }
          const date = anyDay(a.date, a.when);
          if (!date) break;
          // Already there (or a near miss of one that is)? Use that one instead of adding a near-duplicate.
          const open = ((await getHealthDay(date))?.todos ?? []).filter((x) => !x.done);
          const existing = closest(text, open, (x) => x.text, 0.85);
          if (existing) {
            touch('todo', date, existing.id);
            out.push(`“${existing.text}” is already on the to-dos for ${dateLabel(date)}, so I didn’t add it again.`);
            break;
          }
          const savedDay = await addTodo(date, text);
          const added = savedDay?.todos?.at(-1);
          if (added) touch('todo', date, added.id);
          out.push(`Added “${text}” to ${dateLabel(date)}.`);
          break;
        }
        case 'set_todo_done': {
          const date = anyDay(a.date, a.when);
          if (!date) break;
          const todo = await findTodo(date, a.id, a.text);
          if (!todo) { out.push(`Couldn’t do: find that to-do on ${onDay(date)}’s list.`); break; }
          const done = bool(a.done, true);
          await setTodoDone(date, todo.id, done);
          out.push(done ? `Checked off “${todo.text}”.` : `Unchecked “${todo.text}”.`);
          break;
        }
        case 'move_todos':
        case 'copy_todos': {
          // Bringing to-dos to another day. Copy (copy, bring over, carry over…) leaves the first day exactly as it
          // is; move takes them off it. Unfinished ones only, unless "including the done ones"; or just the named
          // one(s). Anything already on the target day is skipped, never doubled.
          const moving = a.type === 'move_todos';
          const verb = moving ? 'move' : 'copy';
          // The sentence itself is read too: "from today to tomorrow", "put them tomorrow", "I didn't get to these, move
          // them to Friday". When the answer from the model leaves the target out, or names the same day on both
          // sides, the day the person actually said wins. The target is never assumed to be the day on screen.
          const said = spokenTransfer(latest);
          const aa: Record<string, unknown> = { ...a };
          const noTarget = (aa.to === undefined || aa.to === null || aa.to === '') && !str(aa.when);
          const sameSides = !noTarget && (aa.to === aa.from || (str(aa.fromWhen) !== '' && str(aa.fromWhen) === str(aa.when)));
          if (said && (noTarget || sameSides)) {
            aa.to = null;
            aa.when = said.to;
            if (said.from) { aa.fromWhen = said.from; aa.from = null; }
          } else if (said?.from && !str(aa.fromWhen) && !(typeof aa.from === 'string' && aa.from)) aa.fromWhen = said.from;
          const from = sourceDay(aa, `${verb} the to-dos`);
          if (!from) break;
          const toRaw = noTarget && !said ? null : anyDay(aa.to, aa.when);
          if (noTarget && !said) { out.push(`Couldn’t do: ${verb} the to-dos, because I didn’t catch which day to put them on. Say it again with the day, like “to tomorrow”.`); break; }
          const to = toRaw;
          if (!to) break;
          if (from === to) { out.push(`Couldn’t do: ${verb} the to-dos, because ${fullDate(to, realToday)} is both the day they’re on and the day to put them on. Tell me the other day.`); break; }
          const all = a.which === 'all';
          const fromName = fullDate(from, realToday); // always the full date, for both days
          const onFrom = `on ${fromName}`;
          const onSource = ((await getHealthDay(from))?.todos ?? []).filter((t) => t.text.trim());
          const named = str(a.text, 140);
          let picked = named ? namedTodos(onSource, named) : onSource.filter((t) => all || !t.done);
          if (!picked.length) {
            out.push(
              named
                ? `Couldn’t do: there’s no “${named}” to-do ${onFrom} to ${verb}.`
                : `Couldn’t do: there are no ${all ? '' : 'unfinished '}to-dos ${onFrom} to ${verb}.`,
            );
            break;
          }
          const target = [...((await getHealthDay(to))?.todos ?? [])];
          const already = (text: string) => target.some((x) => x.text.trim().toLowerCase() === text.trim().toLowerCase()) || !!closest(text, target, (x) => x.text, 0.85);
          const skipped = picked.filter((t) => already(t.text));
          picked = picked.filter((t) => !already(t.text));
          let done = 0;
          if (moving) {
            done = await moveTodosById(from, to, picked.map((t) => t.id));
            for (const t of picked) touch('todo', to, t.id);
          } else {
            for (const t of picked) {
              const savedDay = await addTodo(to, t.text);
              const made = savedDay?.todos?.at(-1);
              if (made) { touch('todo', to, made.id); target.push(made); }
              done += 1;
            }
          }
          const n = (k: number) => `${k} ${k === 1 ? 'to-do' : 'to-dos'}`;
          const skip = skipped.length ? ` ${skipped.length} ${skipped.length === 1 ? 'was' : 'were'} already here, skipped.` : '';
          const stayed = !moving || all || named ? 0 : onSource.filter((t) => t.done).length;
          const rest = moving
            ? stayed ? ` The ${stayed === 1 ? 'finished one stays' : `${stayed} finished ones stay`} ${onFrom}.` : ''
            : '';
          out.push(
            done
              ? `${moving ? 'Moved' : 'Copied'} ${named && done === 1 ? `“${picked[0].text}”` : n(done)} from ${fromName} to ${fullDate(to, realToday)}${moving ? `, and took ${done === 1 ? 'it' : 'them'} off ${fromName}` : ''}.${skip}${rest}`
              : `Nothing new to ${verb} from ${fromName}: ${skipped.length === 1 ? 'it’s' : `all ${skipped.length} are`} already on ${fullDate(to, realToday)}, so nothing changed.`,
          );
          break;
        }
        case 'move_todo': {
          const from = sourceDay(a, 'move that to-do');
          const to = from && ((a.to === undefined || a.to === null) && !str(a.when) ? day : anyDay(a.to, a.when));
          if (!from || !to) break;
          const todo = await findTodo(from, a.id, a.text);
          if (!todo) {
            out.push(`Couldn’t do: find ${str(a.text) ? `“${str(a.text)}”` : 'that to-do'} on ${onDay(from)}’s list, so nothing moved.`);
            break;
          }
          if (from === to) { out.push(`“${todo.text}” is already on ${onDay(to)}’s list.`); break; }
          await moveTodo(from, to, todo.id);
          touch('todo', to, todo.id);
          out.push(`Moved “${todo.text}” from ${dateLabel(from)} to ${dateLabel(to)}.`);
          break;
        }
        case 'add_food': {
          const date = writable(a.date);
          if (!date) break;
          const spokenName = str(a.name, 60);
          if (!spokenName) { out.push('Which food was that? I couldn’t tell, so I didn’t log it. Say it again and I’ll add it.'); break; }
          // "I skipped lunch", "no coffee": a negated food is never logged.
          if (negated(latest, spokenName)) { out.push(`Didn’t log ${spokenName.toLowerCase()}, because you said you didn’t have it.`); break; }
          // A name already used before keeps its exact wording; a near miss ("barbells bar") becomes that name.
          // "The same pasta as yesterday", "carry over yesterday's pasta", "the pasta from yesterday, again": a copy of
          // that entry with its exact numbers, even when it came through as a new food. Nothing like it there: said, never guessed.
          const copyWords = /\b(same|copy|copied|carry|carried|bring|brought|repeat|repeated|again|that|those|leftovers?)\b|\b\w+'s\b/i;
          // "…from yesterday", "…from Monday", "…from 3 days ago": a specific day's entry, which wins over Food memory.
          const fromDay = /\bfrom (the day before yesterday|yesterday|last night|this morning|earlier( today)?|(last |this past )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)|\w+ days? ago|last week)\b/i;
          const refDay = copyWords.test(latest.replace(/[’`]/g, "'")) || fromDay.test(latest) ? resolvePastDate(latest, realToday, day) : null;
          if (refDay && date === day && (refDay < day || (refDay === day && /\b(earlier|this morning|at (breakfast|lunch))\b/i.test(latest)))) {
            if (await copyFood(refDay, date, spokenName, a)) break;
            out.push(`Couldn’t place: ${spokenName.toLowerCase()} from ${onDay(refDay)}. Nothing like it was logged on ${dateLabel(refDay)}, so nothing was copied.`);
            break;
          }
          // "Put quadratini again, same numbers as before", "another one of those": a clone of the matching food already
          // on that day, with its exact numbers (and its est. mark if it has one). A repeat is flagged, never blocked.
          const saidAnyNumber =
            stated.calories !== null || stated.protein !== null || [a.calories, a.protein, a.sugar, a.addedSugar].some((v) => numbers.has(num(v) ?? NaN));
          if (!refDay && !saidAnyNumber && /\b(again|same|another|one more|repeat|as before|like before|like earlier)\b/i.test(latest)) {
            if (await copyFood(date, date, spokenName, a)) break;
          }
          const sameName = foodNames.find((n) => foodKey(n) === foodKey(spokenName));
          // A near miss is a mishearing ("barbells bar"); "cookie" vs "cookies" is just the number, so it stays as said.
          const nearName = sameName || foodNames.some((n) => sameFood(n, spokenName)) ? null : closest(spokenName, foodNames, (n) => n, 0.85, spelledAlike);
          // Food memory first, forgiving: "Bear Bell" = "Barebells bar", "my shortbread" = "Homemade allulose shortbread".
          const knownFood = findSavedFood(known, spokenName) ?? findSavedFood(known, sameName ?? nearName ?? spokenName);
          const name = knownFood?.name ?? sameName ?? nearName ?? spokenName;
          const matchedNote = !knownFood && nearName ? ` (matched to your “${nearName}”)` : '';
          // Portion math: my numbers are for one amount, I ate another ("150 g is 60 cal, I had 135 g",
          // "half a Barebells bar"). Every number is scaled by the same ratio — exact, never an estimate.
          if (a.eaten || a.fraction !== undefined && a.fraction !== null) {
            const math = portionMath(a, latest, numbers, knownFood);
            if ('error' in math) { out.push(`Couldn’t do: log ${name.toLowerCase()} — ${math.error}.`); break; }
            const { ratio, base, eatenLabel, fromLabel, amount } = math;
            const scale = (v: number | null, whole: boolean) => (v === null ? null : whole ? Math.round(v * ratio) : Math.round(v * ratio * 10) / 10);
            const food = {
              name: math.name ?? name,
              calories: scale(base.calories, true),
              protein: scale(base.protein, false),
              sugar: scale(base.sugar, false),
              addedSugar: scale(base.addedSugar, false),
              scaled: `${eatenLabel.replace(/^,?\s*/, '')} (scaled from ${fromLabel})`,
              ...(amount ? { amount } : {}),
            };
            if (food.sugar !== null && food.addedSugar !== null && food.addedSugar > food.sugar) food.addedSugar = food.sugar;
            const saved = await addFood(date, food);
            if (saved?.foods?.length) touch('food', date, saved.foods.at(-1)!.id);
            await countSame(date, food.name);
            const nums = [
              food.calories === null ? null : `${kcalText(food.calories)} cal`,
              food.protein === null ? null : `${food.protein}g protein`,
              food.sugar === null ? null : `${food.sugar}g sugar`,
              food.addedSugar === null || food.sugar === null ? (food.addedSugar === null ? null : `${food.addedSugar}g added sugar`) : `(${food.addedSugar}g added)`,
            ].filter(Boolean);
            const again = rep(date, food.name);
            out.push(
              `${cap(food.name)}${eatenLabel}: ${nums.length ? nums.join(', ').replace(', (', ' (') : 'no numbers'} (scaled from ${fromLabel}${again})${date === day ? '' : ` ${forDay(date)}`}.`,
            );
            // Their numbers for the stated amount ("150 g is 60 cal") are exact: kept in Food memory for next time.
            if (!knownFood && fromLabel !== 'the whole' && (await learn(name, fromLabel, base, null))) out.push(`Saved ${cap(name)} (${fromLabel}) to your Food memory.`);
            break;
          }
          // A number of them ("three shortbread", "twelve cookies", "a dozen"): the numbers for ONE, times the count.
          const countSaid = num(a.count);
          const count = countSaid !== null && Number.isInteger(countSaid) && countSaid >= 2 && countSaid <= 500 && numbers.has(countSaid) ? countSaid : null;
          if (count !== null) {
            const saidNum = (v: unknown) => {
              const n = num(v);
              return n !== null && numbers.has(n) ? n : null;
            };
            const statedNow = { calories: stated.calories ?? saidNum(a.calories), protein: stated.protein ?? saidNum(a.protein), sugar: saidNum(a.sugar), addedSugar: saidNum(a.addedSugar) };
            const anyStated = Object.values(statedNow).some((v) => v !== null);
            // Numbers they said: for each one ("80 calories each", "my 80 calorie shortbread") or for all of them.
            const each = /\b(each|apiece|a piece|per (?:one|piece|item|cookie|bar|slice|\w+))\b/i.test(latest)
              ? true
              : /\b(total|in total|altogether|all together|combined|for all|for the lot)\b/i.test(latest)
                ? false
                : a.numbersAre === 'each';
            let per: Base;
            let how: string;
            let est = false;
            if (!anyStated && knownFood) {
              per = { calories: knownFood.calories, protein: knownFood.protein, sugar: knownFood.sugar, addedSugar: knownFood.addedSugar };
              how = `your usual, ${count} × ${knownFood.calories === null ? `${knownFood.portion || 'one'}` : `${kcalText(knownFood.calories)} cal`}`;
            } else {
              const one = (v: unknown, max: number) => {
                const n = num(v);
                if (n === null || n < 0 || n > max) return null;
                est = true;
                return n;
              };
              const perOf = (k: keyof Base, max: number) => {
                const v = statedNow[k];
                if (v !== null) return each ? v : g1(v / count);
                return one(a[k], max);
              };
              per = { calories: perOf('calories', 3000), protein: perOf('protein', 300), sugar: perOf('sugar', 300), addedSugar: perOf('addedSugar', 300) };
              if (Object.values(per).some((v) => v === null)) {
                const backup = await backupEstimate(name, str(a.portion, 60) || `1 ${name.toLowerCase().replace(/s$/, '')}`);
                if (backup && backup !== 'unknown') {
                  for (const k of ['calories', 'protein', 'sugar', 'addedSugar'] as const) if (per[k] === null && backup[k] !== null) { per[k] = backup[k]; est = true; }
                }
              }
              if (per.sugar !== null && per.addedSugar !== null && per.addedSugar > per.sugar) per.addedSugar = per.sugar;
              how = per.calories === null ? '' : `${est && statedNow.calories === null ? 'about ' : ''}${kcalText(Math.round(per.calories))} cal each`;
            }
            const times = (v: number | null, whole: boolean) => (v === null ? null : whole ? Math.round(v * count) : g1(v * count));
            const caloriesTotal = statedNow.calories !== null && !each ? statedNow.calories : times(per.calories, true);
            const est2 = est && statedNow.calories === null;
            const food = {
              name: knownFood && !anyStated ? knownFood.name : name,
              calories: caloriesTotal,
              protein: statedNow.protein !== null && !each ? statedNow.protein : times(per.protein, false),
              sugar: times(per.sugar, false),
              addedSugar: times(per.addedSugar, false),
              estimate: est,
              portion: est ? str(a.portion, 60).replace(/^\(|\)$/g, '') : '',
              count,
              // the single portion is kept, so the stepper on the entry can go up and down from it
              per,
            };
            const savedMany = await addFood(date, food);
            if (savedMany?.foods?.length) touch('food', date, savedMany.foods.at(-1)!.id);
            await countSame(date, food.name);
            const calText = food.calories === null ? 'no calories' : `${est2 ? 'about ' : ''}${kcalText(food.calories)} cal`;
            const note = [est2 ? 'est.' : est ? 'the rest estimated' : '', how].filter(Boolean).join('; ');
            out.push(`${cap(food.name)} × ${count}, ${calText}${note ? ` (${note})` : ''}${rep(date, food.name)}${date === day ? '' : ` ${forDay(date)}`}${matchedNote}.`);
            break;
          }
          const saidNum = (v: unknown) => {
            const n = num(v);
            return n !== null && numbers.has(n) ? n : null;
          };
          // My own numbers for this food, said now (kept exactly, never "est.").
          const mine: Base = {
            calories: stated.calories ?? saidNum(a.calories),
            protein: stated.protein ?? saidNum(a.protein),
            sugar: saidNum(a.sugar),
            addedSugar: saidNum(a.addedSugar),
          };
          const saidSome = Object.values(mine).some((v) => v !== null);
          // A food in Food memory, no numbers said now: the saved numbers for the saved portion, exactly.
          if (knownFood && !saidSome) {
            const { calories, protein, sugar, addedSugar } = knownFood;
            const k = await addFood(date, { name: knownFood.name, calories, protein, sugar, addedSugar });
            if (k?.foods?.length) touch('food', date, k.foods.at(-1)!.id);
            await countSame(date, knownFood.name);
            const sugarBit = talkedAboutSugar && (sugar !== null || addedSugar !== null) ? `, ${sugar ?? '—'} g sugar (${addedSugar ?? '—'} g added)` : '';
            out.push(`${knownFood.name}${knownFood.portion ? `, ${knownFood.portion}` : ''}, ${calories === null ? 'no calories' : `${kcalText(calories)} cal`}${sugarBit} (your usual${rep(date, knownFood.name)})${date === day ? '' : ` ${forDay(date)}`}.`);
            break;
          }
          // Everything I didn't say is estimated: from the reply, else from a backup estimate. Never left blank.
          const fill = (k: keyof Base, max: number): number | null => {
            if (mine[k] !== null) return mine[k];
            if (knownFood && knownFood[k] !== null) return knownFood[k]; // the rest of my usual numbers
            const n = num(a[k]);
            return n !== null && n >= 0 && n <= max ? n : null;
          };
          const got: Base = { calories: fill('calories', 3000), protein: fill('protein', 300), sugar: fill('sugar', 300), addedSugar: fill('addedSugar', 300) };
          let portion = str(a.portion, 60).replace(/^\(|\)$/g, '');
          if (Object.values(got).some((v) => v === null)) {
            const backup = await backupEstimate(name, portion);
            if (backup === 'unknown') {
              out.push(`Which food was “${spokenName}”? I couldn’t tell, so I didn’t log it. Say it again and I’ll add it.`);
              break;
            }
            if (backup) {
              for (const k of ['calories', 'protein', 'sugar', 'addedSugar'] as const) if (got[k] === null) got[k] = backup[k];
              portion ||= backup.portion;
            }
          }
          const { calories, protein, sugar } = got;
          let { addedSugar } = got;
          const estimated = (['calories', 'protein', 'sugar', 'addedSugar'] as const).some((k) => got[k] !== null && got[k] !== mine[k] && !(knownFood && got[k] === knownFood[k]));
          if (estimated && sugar !== null && addedSugar !== null && addedSugar > sugar && mine.addedSugar === null) addedSugar = sugar;
          if (!estimated) portion = '';
          const savedFood = await addFood(date, { name, calories, protein, sugar, addedSugar, estimate: estimated, portion });
          if (savedFood?.foods?.length) touch('food', date, savedFood.foods.at(-1)!.id);
          // Learning: a new food with numbers they said goes into Food memory (only their numbers; blanks stay
          // blank). A saved food only changes for "remember this instead".
          let learnedLine = '';
          if (saidSome && mine.calories !== null && !knownFood) {
            const kept = await learn(name, portion && portionWasSaid(portion, latest, a.portionSaid) ? portion : '', mine, null);
            if (kept) learnedLine = `Saved ${kept.name} to your Food memory with your numbers.`;
          } else if (saidSome && knownFood && REMEMBER_WORDS.test(latest)) {
            const kept = await learn(name, '', mine, knownFood);
            if (kept) learnedLine = `Updated ${kept.name} in your Food memory: ${kept.calories === null ? 'no calories' : `${kcalText(kept.calories)} cal`} from now on.`;
          }
          const times = await countSame(date, name);
          const sugarNote = talkedAboutSugar && (sugar !== null || addedSugar !== null) ? `, ${sugar ?? '—'} g sugar (${addedSugar ?? '—'} g added)` : '';
          if (estimated) {
            const when = date === day ? '' : ` ${forDay(date)}`;
            const again = times > 1 ? ` (${rep(date, name).slice(2)})` : '';
            // The portion I said, or one typical serving (said so).
            const portionText = portion ? `${portion}${portionWasSaid(portion, latest, a.portionSaid) ? '' : ' (a typical serving)'}` : '1 typical serving';
            const calText = calories === null ? 'no calories' : mine.calories !== null ? `${kcalText(calories)} cal (yours)` : `about ${kcalText(calories)} cal`;
            const guessed = mine.calories !== null ? (['protein', 'sugar'] as const).filter((k) => mine[k] === null && got[k] !== null) : [];
            const restNote = guessed.length ? `, ${guessed.join(' and ')} estimated` : '';
            out.push(`${cap(name)}${again}, ${portionText}, ${calText}${restNote} (est.)${sugarNote}${when}${matchedNote}.`);
            if (learnedLine) out.push(learnedLine);
          } else {
            if (learnedLine) out.push(learnedLine);
            (foods[date] ??= []).push(
              (calories === null ? `${name} (no numbers yet${rep(date, name)}: I couldn’t estimate it just now, so you can add them by hand)` : `${name} (${kcalText(calories)} cal${rep(date, name)})`) + sugarNote + matchedNote,
            );
          }
          break;
        }
        case 'copy_food': {
          // "the same pasta as yesterday", "same as on Monday but half": from any earlier day, by name.
          const whenText = str(a.fromWhen ?? a.when, 80);
          const sameDay = !!whenText && !resolvePastDate(whenText, realToday, day) && /\b(before|earlier|already|again|just now|today)\b/i.test(whenText);
          const from = sameDay ? day : pastOrRecent(a.from, a.fromWhen ?? a.when, 'copy that food');
          if (!from) break;
          const to = a.to === undefined || a.to === null ? day : writable(a.to);
          if (!to) break;
          const spoken = str(a.name, 60);
          if (!(await copyFood(from, to, spoken, a))) {
            const what = spoken ? `${spoken.toLowerCase()} from ${onDay(from)}` : `that food from ${onDay(from)}`;
            out.push(`Couldn’t place: ${what}. Nothing like it was logged on ${dateLabel(from)}, so nothing was copied.`);
          }
          break;
        }
        case 'update_food': {
          // "that was two cookies", "fix the pasta, it was 400 calories", "the yogurt was 100 grams": the same
          // entry, new numbers. Numbers they say are exact (no "est." any more); a new count scales the numbers.
          const date = correctDay(a, 'change a food');
          if (!date) break;
          const found = await findFoods(date, a, a.name);
          const on = found.date;
          if (!found.matches.length) { out.push(`Couldn’t find: ${str(a.name) ? `“${str(a.name)}”` : 'that food'} in the foods for ${dateLabel(on)}, so nothing was changed.`); break; }
          const targets = wantsAll(a.all) ? found.matches : found.matches.slice(0, 1);
          const saidNum = (v: unknown) => {
            const n = num(v);
            return n !== null && numbers.has(n) ? n : null;
          };
          // "remember this instead" / "that's my usual now": these numbers become the remembered ones.
          const remember = (a.remember === true && /\b(remember|from now on|my usual|usual one|always)\b/i.test(latest)) || /\bremember (this|that|it)( one)? instead\b/i.test(latest);
          for (const food of targets) {
            const count = saidNum(a.count);
            const prev = food.count ?? 1;
            let factor = count && count > 0 && count <= 500 ? count / prev : 1;
            let amount = food.amount;
            let scaledLabel = food.scaled;
            // A new amount eaten ("it was 100 grams"): only for an entry that knows its amount.
            const eatenSaid = a.eaten && typeof a.eaten === 'object' ? (a.eaten as Record<string, unknown>) : null;
            if (eatenSaid) {
              const n = saidNum(eatenSaid.amount);
              const unitWord = str(eatenSaid.unit, 12).toLowerCase().replace(/\.$/, '');
              const unit = UNITS[unitWord] ?? null;
              const old = food.amount ? UNITS[food.amount.unit] ?? null : null;
              if (n === null || n <= 0) { out.push(`Couldn’t do: change ${foodShort(food)}, because I didn’t catch the new amount.`); continue; }
              if (!food.amount) { out.push(`Couldn’t do: change ${foodShort(food)} to ${n}${unitWord ? ` ${unitWord}` : ''} — I don’t know how much the logged one was, so I can’t scale it. Say the new numbers instead.`); continue; }
              if (unit && old && unit.kind !== old.kind) { out.push(`Couldn’t do: change ${foodShort(food)} — I can’t compare ${unitWord} with ${food.amount.unit}.`); continue; }
              const r = unit && old ? (n * unit.factor) / (food.amount.n * old.factor) : unitWord === food.amount.unit || !unitWord ? n / food.amount.n : NaN;
              if (!(r > 0) || r > 50) { out.push(`Couldn’t do: change ${foodShort(food)}, because the amounts didn’t add up.`); continue; }
              factor = r;
              amount = { n, unit: unit ? unit.label : unitWord || food.amount.unit };
              scaledLabel = food.scaled ? food.scaled.replace(/^[^()]*/, `${n}${unit && unit.label.length <= 2 ? unit.label : ` ${amount.unit}`} `) : food.scaled;
            }
            const scale = (v: number | null, whole: boolean) => (v === null ? null : whole ? Math.round(v * factor) : g1(v * factor));
            const said = { calories: stated.calories ?? saidNum(a.calories), protein: stated.protein ?? saidNum(a.protein), sugar: saidNum(a.sugar), addedSugar: saidNum(a.addedSugar) };
            const anySaid = Object.values(said).some((v) => v !== null);
            // "that was two cookies": the numbers are the single portion times the new count, not the old total scaled.
            const countOnly = count && count > 0 && count <= 500 && !eatenSaid;
            const fromPortion = countOnly ? numbersFor(portionOf(food), Math.round(count)) : null;
            const calories = said.calories ?? (fromPortion ? fromPortion.calories : scale(food.calories, true));
            const protein = said.protein ?? (fromPortion ? fromPortion.protein : scale(food.protein, false));
            const sugar = said.sugar ?? (fromPortion ? fromPortion.sugar : scale(food.sugar, false));
            let addedSugar = said.addedSugar ?? (fromPortion ? fromPortion.addedSugar : scale(food.addedSugar, false));
            if (sugar !== null && addedSugar !== null && addedSugar > sugar) addedSugar = sugar;
            const nothing = factor === 1 && !remember && calories === food.calories && protein === food.protein && sugar === food.sugar && addedSugar === food.addedSugar;
            if (nothing) { out.push(`Couldn’t do: work out what to change about ${foodShort(food)}.`); continue; }
            const newCount = count && count > 0 && count <= 500 ? Math.round(count) : prev;
            // Numbers they said are theirs: exact, no "est." — the estimated ones left over are said in the toast.
            const estimate = anySaid ? false : !!food.estimate;
            const keptEstimates = anySaid && food.estimate
              ? (['protein', 'sugar'] as const).filter((k) => said[k] === null && food[k] !== null)
              : [];
            const portion = estimate ? (str(a.portion, 60).replace(/^\(|\)$/g, '') || food.portion || '') : '';
            // My usual numbers for this food are never changed by a correction — unless I said to remember these.
            const usual = remember ? undefined : food.usual ?? (isUsual(food) ? { calories: food.calories, protein: food.protein, sugar: food.sugar, addedSugar: food.addedSugar } : undefined);
            // Calories they said replace the maths, so the "scaled from…" label goes (it would no longer be true).
            if (said.calories !== null) scaledLabel = undefined;
            await replaceFood(on, food.id, {
              name: food.name, calories, protein, sugar, addedSugar, estimate, portion, count: newCount,
              ...(fromPortion && !anySaid && newCount > 1 ? { per: portionOf(food) } : {}),
              ...(scaledLabel ? { scaled: scaledLabel } : {}),
              ...(amount ? { amount } : {}),
              ...(remember ? { remember: new Date().toISOString() } : { edited: true, ...(usual ? { usual } : {}) }),
            });
            touch('food', on, food.id);
            const after = { calories, protein, estimate };
            const what = factor !== 1 && !anySaid
              ? eatenSaid
                ? `${cap(food.name)} changed to ${amount!.n}${amount!.unit.length <= 2 ? amount!.unit : ` ${amount!.unit}`}: ${foodNumbers(after)} (scaled from ${foodNumbers({ ...food, protein: null })})`
                : `${cap(food.name)} updated to ${newCount}: ${foodNumbers(after)}`
              : `${cap(food.name)}${newCount > 1 ? ` × ${newCount}` : ''} updated to ${foodNumbers(after, said.protein !== null || !food.estimate)}${food.estimate && !estimate ? ', exact now' : ''}`;
            const kept = keptEstimates.length ? ` (${keptEstimates.join(' and ')} still estimated)` : '';
            const savedOne = findSavedFood(known, food.name);
            let mem = '';
            if (remember && anySaid) {
              const per = (v: number | null, whole: boolean) => (v === null ? null : whole ? Math.round(v / newCount) : g1(v / newCount));
              const kept = await learn(food.name, savedOne ? '' : food.portion ?? '', { calories: per(calories, true), protein: per(protein, false), sugar: per(sugar, false), addedSugar: per(addedSugar, false) }, savedOne);
              if (kept) mem = ` Saved in your Food memory: ${kept.name}, ${kept.calories === null ? 'no calories' : `${kcalText(kept.calories)} cal`} from now on.`;
            } else if (savedOne && anySaid) mem = ` Your Food memory for ${savedOne.name.toLowerCase()} stays as it is.`;
            out.push(`${what}${kept}${whichOne(food, targets.length === 1 ? found.matches.length : 1, on)}${on === day ? '' : ` on ${dateLabel(on)}`}.${mem}`);
          }
          break;
        }
        case 'replace_food': {
          // "it was tea, not coffee": the same entry becomes the corrected food (its numbers as for any new food).
          const date = correctDay(a, 'change a food');
          if (!date) break;
          const found = await findFoods(date, a, a.oldName ?? a.name);
          const food = found.matches[0];
          const on = found.date;
          const name = str(a.name, 60);
          if (!food) { out.push(`Couldn’t find: ${str(a.oldName) ? `“${str(a.oldName)}”` : 'that food'} in the foods for ${dateLabel(on)}, so nothing was swapped.`); break; }
          if (!name) { out.push(`Couldn’t do: swap ${foodShort(food)}, because I didn’t catch what it should be.`); break; }
          const knownFood = findSavedFood(known, name);
          let estimated = false;
          const pick = (v: unknown, max: number) => {
            const n = num(v);
            if (n === null) return null;
            if (numbers.has(n) || (knownFood && [knownFood.calories, knownFood.protein, knownFood.sugar, knownFood.addedSugar].includes(n))) return n;
            if (n < 0 || n > max) return null;
            estimated = true;
            return n;
          };
          const said = { calories: stated.calories ?? (numbers.has(num(a.calories) ?? NaN) ? num(a.calories) : null) };
          const next = knownFood && said.calories === null
            ? { name: knownFood.name, calories: knownFood.calories, protein: knownFood.protein, sugar: knownFood.sugar, addedSugar: knownFood.addedSugar }
            : { name, calories: said.calories ?? pick(a.calories, 3000), protein: stated.protein ?? pick(a.protein, 300), sugar: pick(a.sugar, 300), addedSugar: pick(a.addedSugar, 300) };
          if (next.sugar !== null && next.addedSugar !== null && next.addedSugar > next.sugar) next.addedSugar = next.sugar;
          const portion = estimated ? str(a.portion, 60).replace(/^\(|\)$/g, '') : '';
          await replaceFood(on, food.id, { ...next, estimate: estimated, portion });
          touch('food', on, food.id);
          out.push(`Changed ${foodShort(food)}${whichOne(food, found.matches.length, on)} to ${next.name}, ${foodNumbers({ ...next, estimate: estimated }, false)}${portion ? ` (${portion})` : ''}${on === day ? '' : ` on ${dateLabel(on)}`}.`);
          break;
        }
        case 'remove_food': {
          // "delete the cookie entry", "take off the pasta from Monday", "delete both cookies".
          const date = correctDay(a, 'delete a food');
          if (!date) break;
          const found = await findFoods(date, a, a.name);
          const on = found.date;
          if (!found.matches.length) { out.push(`Couldn’t find: ${str(a.name) ? `“${str(a.name)}”` : 'that food'} in the foods for ${dateLabel(on)}, so nothing was deleted.`); break; }
          const all = wantsAll(a.all) && found.matches.length > 1;
          const targets = all ? found.matches : found.matches.slice(0, 1);
          for (const f of targets) await deleteFood(on, f.id);
          const where = on === day ? '' : ` from ${dateLabel(on)}`;
          out.push(
            all
              ? `Deleted ${targets.length === 2 ? 'both' : `all ${targets.length}`}${where}: ${targets.map((f) => `${foodShort(f)} (${timeOf(f.createdAt)})`).join(' and ')}.`
              : `Deleted: ${foodShort(targets[0])}${whichOne(targets[0], found.matches.length, on)}${where}.`,
          );
          break;
        }
        case 'remove_todo': {
          const date = todoDay(a, 'delete a to-do');
          if (!date) break;
          const todo = await findTodo(date, a.id, a.text);
          if (!todo) { out.push(`Couldn’t do: find ${str(a.text) ? `“${str(a.text)}”` : 'that to-do'} in the to-dos for ${dateLabel(date)}, so nothing was taken off.`); break; }
          await deleteTodo(date, todo.id);
          out.push(`Removed: “${todo.text}” from ${dateLabel(date)}.`);
          break;
        }
        case 'update_todo': {
          const date = todoDay(a, 'change a to-do');
          if (!date) break;
          const todo = await findTodo(date, a.id, a.oldText);
          const text = str(a.text);
          if (!todo) { out.push(`Couldn’t do: find ${str(a.oldText) ? `“${str(a.oldText)}”` : 'that to-do'} in the to-dos for ${dateLabel(date)}, so nothing was changed.`); break; }
          if (!text) { out.push(`Couldn’t do: change “${todo.text}”, because I didn’t catch the new words.`); break; }
          await renameTodo(date, todo.id, text);
          touch('todo', date, todo.id);
          out.push(`Changed “${todo.text}” to “${text}” on ${dateLabel(date)}.`);
          break;
        }
        case 'add_water':
        case 'set_water': {
          const date = writable(a.date);
          if (!date) break;
          const n = num(a.glasses);
          if (n === null || n < -30 || n > 30) { out.push('Couldn’t do: log the water, because I didn’t catch how many glasses.'); break; }
          const saidIt = numbers.has(Math.abs(n));
          // Setting a total needs the number they said; adding with no amount said counts 1 — and says so.
          if (a.type === 'set_water' && !saidIt) { out.push('Couldn’t do: set the water, because I didn’t catch how many glasses.'); break; }
          const glasses = a.type === 'add_water' && !saidIt ? 1 : n;
          const saved = a.type === 'add_water' ? await addWater(date, glasses) : await setWater(date, glasses);
          const total = saved?.water ?? 0;
          const g = (k: number) => `${k.toLocaleString()} ${Math.abs(k) === 1 ? 'glass' : 'glasses'}`;
          out.push(
            a.type === 'add_water'
              ? `Water ${glasses >= 0 ? '+' : '−'}${g(Math.abs(glasses))}${saidIt ? '' : ' (no amount said, so I counted 1)'}. ${g(total)} ${forDay(date)}.`
              : `Set water to ${g(total)} ${forDay(date)}.`,
          );
          break;
        }
        case 'set_steps': {
          const date = writable(a.date);
          if (!date) break;
          const n = num(a.steps);
          if (n === null || n < 0 || n > 1_000_000 || !numbers.has(n)) { out.push('Couldn’t do: log the steps, because I didn’t catch the number.'); break; }
          const km = latest.match(/(\d+(?:\.\d+)?)\s*(?:km|kilomet(?:er|re)s?)\b/i);
          if (km && Number(km[1]) === n) { out.push(`Couldn’t do: log ${km[0]} as steps. Say how many steps, or I can log it as exercise.`); break; }
          await setSteps(date, Math.round(n));
          const k = kShorthand(latest);
          const kNote = k && numbersIn(k).has(n) ? ` (“${k}” read as ${n.toLocaleString()} steps, not kilometers)` : '';
          out.push(`Logged ${Math.round(n).toLocaleString()} steps ${forDay(date)}${kNote}.`);
          break;
        }
        case 'set_exercise': {
          const date = writable(a.date);
          if (!date) break;
          let text = str(a.exercise, 80);
          let why = '';
          // "I didn't go to the gym" / "skipped dance": that's a rest day, never the activity itself.
          if (text && text.toLowerCase() !== 'rest' && negated(latest, text)) {
            why = ` (you said you didn’t ${text.toLowerCase() === 'gym' ? 'go to the gym' : `do ${text.toLowerCase()}`})`;
            text = 'Rest';
          }
          const chip = ['Gym', 'Dance', 'Rest'].find((c) => c.toLowerCase() === text.toLowerCase());
          const before = (await getHealthDay(date))?.exercise ?? '';
          await setExercise(date, chip ?? text);
          const was = before && before.toLowerCase() === (chip ?? text).toLowerCase() ? ' (it was already that)' : '';
          out.push(text ? `Set exercise to ${chip ?? `“${text}”`} ${forDay(date)}${why}${was}.` : `Cleared the exercise ${forDay(date)}.`);
          break;
        }
        case 'set_stretch': {
          const date = writable(a.date);
          if (!date) break;
          // "didn't stretch" always leaves it unticked, whatever was sent.
          const done = bool(a.done, true) && !negated(latest, 'stretch');
          const wasDone = !!(await getHealthDay(date))?.stretch;
          await setStretch(date, done);
          out.push(done ? `Ticked “I stretched” ${forDay(date)}.` : wasDone ? `Unticked “I stretched” ${forDay(date)}.` : `“I stretched” stays unticked ${forDay(date)}.`);
          break;
        }
        case 'add_medication': {
          const name = str(a.name, MED_NAME_MAX);
          if (!name) { out.push('Couldn’t do: add the medication, because I didn’t catch its name.'); break; }
          const already = meds.find((m) => m.name.toLowerCase() === name.toLowerCase()) ?? closest(name, meds, (m) => m.name, 0.75);
          if (already) {
            const heard = already.name.toLowerCase() === name.toLowerCase() ? '' : ` (heard “${name}”)`;
            out.push(`${already.name} is already on your medications${heard}, so I didn’t add it again.`);
            break;
          }
          const med = await addMedication(name, str(a.timing, MED_TIMING_MAX));
          noteCreated(MEDICATIONS_STORE, med.id); // Undo takes it off the list again
          meds.push(med); // so a "and I took it" in the same message can tick it
          notifyDataChanged();
          out.push(`Added ${med.name} to your medications${med.timing ? ` (${med.timing})` : ''}.`);
          break;
        }
        case 'set_med_taken': {
          const date = writable(a.date);
          if (!date) break;
          const { med, heard } = findMed(meds, a.id, a.name);
          if (!med) { out.push(`Couldn’t do: tick ${str(a.name) ? `“${str(a.name)}”` : 'that one'}, because it isn’t on your medications.`); break; }
          const notTaken = negated(latest, med.name) || (!!str(a.name) && negated(latest, str(a.name)));
          const taken = bool(a.taken, true) && !notTaken;
          await setMedTaken(date, med, taken);
          const heardNote = heard ? ` (heard “${heard}”)` : '';
          out.push(
            taken
              ? `Checked off ${med.name} ${forDay(date)}${heardNote}.`
              : notTaken
                ? `Left ${med.name} unticked ${forDay(date)}${heardNote}, since you said you didn’t take it.`
                : `Unchecked ${med.name} ${forDay(date)}${heardNote}.`,
          );
          break;
        }
        case 'set_mood': // older name: mood (and note) only
        case 'set_quick_entry': {
          const date = writable(a.date);
          if (!date) break;
          const mood = moodOf(a.mood);
          if (str(a.mood, 20) && !mood) out.push('Couldn’t do: match that feeling to one of the moods.');
          const note = str(a.note, LIMITS.note);
          const intention = str(a.intention, LIMITS.intention).replace(/^(tomorrow\s*)?i('|’)ll try\s*/i, '');
          if (!mood && !note && !intention) break;
          const result = await updateQuickEntry(date, { mood, note, intention });
          if (!result.saved) {
            // A quick entry needs a mood first: the words are held (in memory) and saved once they say how the day felt.
            held = joinHeld(held, { date, note, intention });
            break;
          }
          const moodWords = str(a.moodWords, 60);
          const from = moodWords && mood && moodWords.toLowerCase() !== mood.toLowerCase() ? ` (from “${moodWords}”)` : '';
          if (result.mood && mood) out.push(`Set ${onDay(date)}’s mood to ${mood}${from}.`);
          if (result.note) out.push(noteLine(date, result.trimmed));
          if (result.intention) out.push(`Set ${onDay(date)}’s quick entry intention for tomorrow: ${intention.replace(/[.!]+$/, '')}.`);
          break;
        }
        case 'set_intention': {
          const date = anyDay(a.date, a.when);
          if (!date) break;
          const text = str(a.text, INTENTION_MAX).replace(/^(today|tomorrow)?\s*,?\s*i('|’)ll try\s*/i, '').replace(/^(today|tomorrow)\s*,?\s*/i, '');
          if (!text) { out.push('Couldn’t do: set the little sprout, because I didn’t catch what you’d like to try.'); break; }
          await setIntention(date, text);
          out.push(`Set the little sprout for ${dateLabel(date)}: I’ll try ${text.replace(/[.!]+$/, '')}.`);
          break;
        }
        case 'add_positive':
          // Ask Thrive only fills Daily Sprout: positives are only ever added by hand.
          out.push('Couldn’t do: positives are added by hand in Growth.');
          break;
        default:
          console.warn('[Ask Thrive] unknown action', a);
          out.push(`Couldn’t do: ${partName(a) || 'one part'}, because that isn’t something I can do here.`);
      }
    } catch (err) {
      // Only this part failed; everything before and after it still happens.
      console.error('[Ask Thrive] one action failed', { action: a, said: latest, error: err });
      out.push(`Couldn’t do: ${partName(a) || 'one part'} didn’t save. Please try that bit again.`);
    }
  }
  for (const [date, list] of Object.entries(foods)) {
    out.push(`Logged ${list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`} ${forDay(date)}.`);
  }
  return { lines: out, held, touched };
}
