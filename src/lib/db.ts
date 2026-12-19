// Minimal promise wrapper around IndexedDB (no extra dependencies).
import { foldIntoJourneys } from './journeyParts';
import { ensureBuiltInLists, foldIntoLists } from './listParts';
import { asLengthKind } from './measureParts';
const DB_NAME = 'thrive';
const DB_VERSION = 20; // 20: Food memory (saved foods with my exact numbers, three seeded). 19: Wishlist and Bucket list are built in (added back if missing). 18: Health Journey (days + medications). 17: every measurement is a length (cm). 16: Wishlist + Bucket list move into My Life lists, with starter lists. 15: Dreams & Nightmares journal (its own store). 10: talk summaries became a list (see the migration below). 11: companion memory notes. 12: My Life profile. 13: bucket list. 14: goals + habit swaps move into journeys

/** All journal entries (quick and talk) live in this one store, keyed by `id`. */
export const JOURNAL_STORE = 'journal';
/** Dreams & Nightmares entries (added in version 15): same shape and index as the journal, kept apart. */
export const DREAMS_STORE = 'dreams';
/** Index over [type, date] so we can ask for e.g. all "talk" entries on a given day. */
export const TYPE_DATE_INDEX = 'type_date';
/** Goals (added in version 3), keyed by `id`. */
export const GOALS_STORE = 'goals';
/** Positives saved on their own, outside a journal entry (added in version 4), keyed by `id`. */
export const POSITIVES_STORE = 'positives';
/** Time Capsule letters (added in version 5), keyed by `id`. */
export const LETTERS_STORE = 'letters';
/** My own affirmations (added in version 6), keyed by `id`. Built-in ones live in code. */
export const AFFIRMATIONS_STORE = 'affirmations';
/** Habit swaps (added in version 7), keyed by `id`. */
export const HABITS_STORE = 'habits';
/** My lists, each holding its own items (added in version 8), keyed by `id`. */
export const LISTS_STORE = 'lists';
/** Companion memory: short notes I approved for the "Talk about this" companion (added in version 11), keyed by `id`. */
export const MEMORIES_STORE = 'memories';
/** My Life profile (added in version 12), each keyed by `id`: measurement kinds (each holding its logged values), */
export const MEASUREMENTS_STORE = 'measurements';
/** …my routine ("when → what" reference entries), */
export const ROUTINE_STORE = 'routine';
/** …my wishlist, */
export const WISHLIST_STORE = 'wishlist';
/** …and my bucket list (added in version 13). */
export const BUCKETLIST_STORE = 'bucketlist';
/** Health Journey (added in version 18): one record per logged day, keyed by `id` ("health-YYYY-MM-DD"), */
export const HEALTH_STORE = 'health';
/** …and my own medication list, keyed by `id`. */
export const MEDICATIONS_STORE = 'medications';
/** Food memory (added in version 20): foods I have often, with my exact numbers, keyed by `id`. */
export const FOOD_MEMORY_STORE = 'foodMemory';
/** Fear & Confidence journeys, each holding its ladder of steps (added in version 9), keyed by `id`. */
export const JOURNEYS_STORE = 'journeys';
/** Version 1 kept quick entries in "entries", keyed by date. */
const LEGACY_ENTRIES_STORE = 'entries';

const SEEDED_AT = '2026-12-01T00:00:00.000Z';
const FOOD_MEMORY_SEEDS = [
  { id: 'food-seed-barebells', name: 'Barebells bar', portion: '1 bar', calories: 200, protein: 20, sugar: 0, addedSugar: 0 },
  { id: 'food-seed-shortbread', name: 'Homemade allulose shortbread', portion: '1 cookie', calories: 80, protein: null, sugar: 0, addedSugar: 0 },
  { id: 'food-seed-mezcla', name: 'Mezcla bar', portion: '1 bar', calories: 160, protein: 11, sugar: 7, addedSugar: 6 },
].map((f) => ({ ...f, createdAt: SEEDED_AT, updatedAt: SEEDED_AT }));

let dbPromise: Promise<IDBDatabase> | null = null;
let current: IDBDatabase | null = null;

/** Errors that mean the connection was closed under us (worth reopening and trying again). */
function isClosedConnection(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name ?? '';
  const message = String((err as { message?: string } | null)?.message ?? '').toLowerCase();
  return name === 'InvalidStateError' || name === 'TransactionInactiveError' || message.includes('closing') || message.includes('closed');
}

const RETRIES = 3;

/**
 * Runs some work on the database. If it fails because the connection closed, the connection is reopened and the
 * work is tried again, up to 3 more times, before the error is passed on.
 */
async function withDb<T>(work: (db: IDBDatabase) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work(await openDb());
    } catch (err) {
      if (attempt >= RETRIES || !isClosedConnection(err)) throw err;
      try {
        current?.close();
      } catch {
        /* already closed */
      }
      current = null;
      dbPromise = null;
      await new Promise((r) => setTimeout(r, 60 * (attempt + 1)));
    }
  }
}

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('This browser does not support on-device storage.'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = req.result;
        const tx = req.transaction!;
        if (!db.objectStoreNames.contains(JOURNAL_STORE)) {
          const store = db.createObjectStore(JOURNAL_STORE, { keyPath: 'id' });
          store.createIndex(TYPE_DATE_INDEX, ['type', 'date']);
        }
        if (!db.objectStoreNames.contains(DREAMS_STORE)) {
          const store = db.createObjectStore(DREAMS_STORE, { keyPath: 'id' });
          store.createIndex(TYPE_DATE_INDEX, ['type', 'date']);
        }
        if (!db.objectStoreNames.contains(GOALS_STORE)) {
          db.createObjectStore(GOALS_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(POSITIVES_STORE)) {
          db.createObjectStore(POSITIVES_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(LETTERS_STORE)) {
          db.createObjectStore(LETTERS_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(AFFIRMATIONS_STORE)) {
          db.createObjectStore(AFFIRMATIONS_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(HABITS_STORE)) {
          db.createObjectStore(HABITS_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(LISTS_STORE)) {
          db.createObjectStore(LISTS_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(JOURNEYS_STORE)) {
          db.createObjectStore(JOURNEYS_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(MEMORIES_STORE)) {
          db.createObjectStore(MEMORIES_STORE, { keyPath: 'id' });
        }
        for (const name of [MEASUREMENTS_STORE, ROUTINE_STORE, WISHLIST_STORE, BUCKETLIST_STORE, HEALTH_STORE, MEDICATIONS_STORE]) {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
        }
        // Version 20: Food memory, starting with three foods and their exact numbers (fixed ids and an early
        // time, so two devices never make doubles and any later edit or delete of them wins in sync).
        if (!db.objectStoreNames.contains(FOOD_MEMORY_STORE)) {
          const foods = db.createObjectStore(FOOD_MEMORY_STORE, { keyPath: 'id' });
          for (const seed of FOOD_MEMORY_SEEDS) foods.put(seed);
        }
        // Version 10: a journal page's single talk summary becomes the first item of its summaries list.
        // (Same id and shape as talkSummariesOf in journal.ts, so backups and merges line up.)
        if (event.oldVersion >= 1 && event.oldVersion < 10 && db.objectStoreNames.contains(JOURNAL_STORE)) {
          const journal = tx.objectStore(JOURNAL_STORE);
          const cursorReq = journal.openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (!cursor) return;
            const entry = cursor.value as {
              id: string;
              type: string;
              updatedAt: string;
              talkSummary?: unknown;
              talkSummaries?: { id: string; text: string; createdAt: string }[];
            };
            if (entry.type === 'talk' && 'talkSummary' in entry) {
              const { talkSummary, ...rest } = entry;
              const list = Array.isArray(entry.talkSummaries) ? [...entry.talkSummaries] : [];
              const legacyId = `summary-${entry.id}-legacy`;
              if (typeof talkSummary === 'string' && talkSummary.trim() && !list.some((s) => s.id === legacyId)) {
                list.unshift({ id: legacyId, text: talkSummary.trim(), createdAt: entry.updatedAt });
              }
              cursor.update(list.length ? { ...rest, talkSummaries: list } : rest);
            }
            cursor.continue();
          };
        }
        // Version 14: Growth's journeys now hold a goal, steps and habit swaps. Every ladder gets its aim as its goal,
        // and every standalone goal / habit swap moves into a journey of its own (see journeyParts.ts). Nothing is
        // lost: the records are moved into journeys, then the old goals and habits stores are emptied.
        if (event.oldVersion >= 1 && event.oldVersion < 14) {
          const read = (name: string, done: (rows: never[]) => void) => {
            if (!db.objectStoreNames.contains(name)) return done([]);
            const r = tx.objectStore(name).getAll();
            r.onsuccess = () => done(r.result as never[]);
          };
          read(JOURNEYS_STORE, (journeys) =>
            read(GOALS_STORE, (goals) =>
              read(HABITS_STORE, (habits) => {
                const store = tx.objectStore(JOURNEYS_STORE);
                for (const j of foldIntoJourneys(journeys, goals, habits)) store.put(j);
                tx.objectStore(GOALS_STORE).clear();
                tx.objectStore(HABITS_STORE).clear();
              }),
            ),
          );
        }
        // Version 16: My Life has one Lists section. Everyone gets the starter lists (To do, Wishlist, Bucket list,
        // Groceries); the old Wishlist and Bucket list items move into those lists with the same ids, keeping their
        // "Got it" / "Did it" dates (see listParts.ts). Then the old wishlist and bucket list stores are emptied.
        if (event.oldVersion < 16) {
          const read = (name: string, done: (rows: never[]) => void) => {
            if (!db.objectStoreNames.contains(name)) return done([]);
            const r = tx.objectStore(name).getAll();
            r.onsuccess = () => done(r.result as never[]);
          };
          read(LISTS_STORE, (lists) =>
            read(WISHLIST_STORE, (wishes) =>
              read(BUCKETLIST_STORE, (buckets) => {
                const store = tx.objectStore(LISTS_STORE);
                const before = new Map((lists as { id: string }[]).map((l) => [l.id, l]));
                for (const l of foldIntoLists(lists, wishes, buckets, { addStarters: true, stamp: new Date().toISOString() })) {
                  if (before.get(l.id) !== l) store.put(l); // only lists that are new or changed
                }
                tx.objectStore(WISHLIST_STORE).clear();
                tx.objectStore(BUCKETLIST_STORE).clear();
              }),
            ),
          );
        }
        // Version 19: the Wishlist and Bucket list are built in. If either was deleted (or renamed) before, it comes
        // back (empty, or with its own name); every item and every other list stays exactly as it was.
        if (event.oldVersion >= 16 && event.oldVersion < 19 && db.objectStoreNames.contains(LISTS_STORE)) {
          const store = tx.objectStore(LISTS_STORE);
          const r = store.getAll();
          r.onsuccess = () => {
            const before = r.result as { id: string }[];
            const byId = new Map(before.map((l) => [l.id, l]));
            for (const l of ensureBuiltInLists(r.result, new Date().toISOString())) if (byId.get(l.id) !== l) store.put(l);
          };
        }
        // Version 17: Measurements no longer have a type: every kind is a length in cm. A weight or plain-number kind
        // keeps all its numbers exactly as they were and notes its old type and unit (formerType / formerUnit).
        if (event.oldVersion >= 1 && event.oldVersion < 17 && db.objectStoreNames.contains(MEASUREMENTS_STORE)) {
          const store = tx.objectStore(MEASUREMENTS_STORE);
          const r = store.getAll();
          r.onsuccess = () => {
            for (const k of r.result as Parameters<typeof asLengthKind>[0][]) {
              const converted = asLengthKind(k);
              if (JSON.stringify(converted) !== JSON.stringify(k)) store.put(converted);
            }
          };
        }
        // Move quick entries saved by version 1 into the new store, then drop the old one.
        if (event.oldVersion < 2 && db.objectStoreNames.contains(LEGACY_ENTRIES_STORE)) {
          const all = tx.objectStore(LEGACY_ENTRIES_STORE).getAll();
          all.onsuccess = () => {
            const journal = tx.objectStore(JOURNAL_STORE);
            for (const old of all.result as { date: string }[]) {
              journal.put({ ...old, id: `quick-${old.date}`, type: 'quick' });
            }
            db.deleteObjectStore(LEGACY_ENTRIES_STORE);
          };
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        // If the browser (or a newer Thrive in another tab) closes this connection, forget it so the next
        // save opens a fresh one instead of failing.
        const forget = () => {
          if (current === db) {
            current = null;
            dbPromise = null;
          }
        };
        db.onversionchange = () => {
          db.close();
          forget();
        };
        db.onclose = forget;
        current = db;
        resolve(db);
      };
      req.onerror = () => reject(req.error ?? new Error('Could not open on-device storage.'));
    });
    dbPromise.catch(() => {
      dbPromise = null;
    });
  }
  return dbPromise;
}

/*
  Deleted records, remembered (store, id and when) so automatic sync can carry a deletion to other devices
  instead of another device's copy bringing the record back. Kept in this browser's storage (newest ones only);
  each backup carries them. Putting a record with the same id again forgets its deletion.
*/
export type Tombstone = { store: string; id: string; at: string };
const TOMBSTONES_KEY = 'thrive.deleted';
const TOMBSTONES_MAX = 2000;
export function readTombstones(): Tombstone[] {
  try {
    const v = JSON.parse(localStorage.getItem(TOMBSTONES_KEY) ?? '[]') as unknown;
    return Array.isArray(v)
      ? v.filter((t): t is Tombstone => !!t && typeof t.store === 'string' && typeof t.id === 'string' && typeof t.at === 'string')
      : [];
  } catch {
    return [];
  }
}
function writeTombstones(list: Tombstone[]) {
  try {
    localStorage.setItem(TOMBSTONES_KEY, JSON.stringify(list.slice(-TOMBSTONES_MAX)));
  } catch {
    /* only a convenience for sync */
  }
}
/** Adds deletions (from here, or from another device's backup); the newest time wins per record. */
export function addTombstones(more: Tombstone[]): void {
  if (!more.length) return;
  const byKey = new Map(readTombstones().map((t) => [`${t.store}\u0000${t.id}`, t]));
  for (const t of more) {
    const k = `${t.store}\u0000${t.id}`;
    const had = byKey.get(k);
    if (!had || had.at < t.at) {
      byKey.delete(k);
      byKey.set(k, t);
    }
  }
  writeTombstones([...byKey.values()]);
}
function forgetTombstones(store: string, ids: string[]) {
  const list = readTombstones();
  if (!list.length || !ids.length) return;
  const gone = new Set(ids);
  const next = list.filter((t) => t.store !== store || !gone.has(t.id));
  if (next.length !== list.length) writeTombstones(next);
}
const idOf = (v: unknown) => (v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string' ? (v as { id: string }).id : null);

/* A quiet "something was saved" signal, so the automatic cloud backup knows when to run (lib/autoSync.ts). */
const writeListeners = new Set<() => void>();
export function onLocalWrite(cb: () => void): () => void {
  writeListeners.add(cb);
  return () => writeListeners.delete(cb);
}
function wrote() {
  for (const cb of writeListeners) {
    try {
      cb();
    } catch {
      /* a listener never breaks saving */
    }
  }
}

function run<T>(
  storeName: string,
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest,
): Promise<T> {
  return withDb(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const req = action(tx.objectStore(storeName));
        tx.oncomplete = () => {
          resolve(req.result as T);
          if (mode === 'readwrite') wrote();
        };
        tx.onerror = () => reject(tx.error ?? req.error);
        tx.onabort = () => reject(tx.error ?? new Error('Saving was interrupted.'));
      }),
  );
}

export const idbGet = <T>(storeName: string, key: IDBValidKey) =>
  run<T | undefined>(storeName, 'readonly', (s) => s.get(key));

export const idbPut = <T>(storeName: string, value: T) =>
  run<IDBValidKey>(storeName, 'readwrite', (s) => s.put(value)).then((key) => {
    const id = idOf(value);
    if (id) forgetTombstones(storeName, [id]); // here again: no longer deleted
    return key;
  });

export const idbGetAllFromIndex = <T>(storeName: string, indexName: string, query: IDBValidKey | IDBKeyRange) =>
  run<T[]>(storeName, 'readonly', (s) => s.index(indexName).getAll(query));

export const idbDelete = (storeName: string, key: IDBValidKey) =>
  run<undefined>(storeName, 'readwrite', (s) => s.delete(key)).then((r) => {
    if (typeof key === 'string') addTombstones([{ store: storeName, id: key, at: new Date().toISOString() }]);
    return r;
  });

export const idbGetAll = <T>(storeName: string) => run<T[]>(storeName, 'readonly', (s) => s.getAll());

/**
 * Deletes this device's whole local journal database (only used by "Also clear my journal from this device" when
 * an account is deleted). Closes Thrive's own connection first; if another open Thrive tab keeps it from finishing
 * within a few seconds, this says so (rejects) instead of hanging.
 */
export async function deleteLocalDatabase(): Promise<void> {
  try {
    (await dbPromise)?.close();
  } catch {
    /* it never opened */
  }
  current?.close();
  current = null;
  dbPromise = null;
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('blocked')), 5000);
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => (window.clearTimeout(timer), resolve());
    req.onerror = () => (window.clearTimeout(timer), reject(req.error ?? new Error('failed')));
  });
}

/** Replace everything in a store in ONE transaction: if any write fails, nothing changes. */
export function idbReplaceAll<T>(storeName: string, values: T[]): Promise<void> {
  return withDb(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        store.clear();
        for (const v of values) store.put(v);
        tx.oncomplete = () => {
          forgetTombstones(storeName, values.map(idOf).filter((x): x is string => !!x)); // restored: not deleted
          resolve();
          wrote();
        };
        tx.onerror = () => reject(tx.error ?? new Error('Restoring was interrupted.'));
        tx.onabort = () => reject(tx.error ?? new Error('Restoring was interrupted.'));
      }),
  );
}

/** Replace the contents of several stores in ONE transaction: all succeed, or nothing changes. */
export function idbReplaceStores(contents: Record<string, unknown[]>): Promise<void> {
  const names = Object.keys(contents);
  return withDb(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(names, 'readwrite');
        for (const name of names) {
          const store = tx.objectStore(name);
          store.clear();
          for (const v of contents[name]) store.put(v);
        }
        tx.oncomplete = () => {
          for (const name of names) forgetTombstones(name, contents[name].map(idOf).filter((x): x is string => !!x)); // restored
          resolve();
          wrote();
        };
        tx.onerror = () => reject(tx.error ?? new Error('Restoring was interrupted.'));
        tx.onabort = () => reject(tx.error ?? new Error('Restoring was interrupted.'));
      }),
  );
}

/** Add/put records into several stores in ONE transaction (nothing is cleared): all succeed, or nothing changes. */
export function idbPutMany(contents: Record<string, unknown[]>): Promise<void> {
  const names = Object.keys(contents).filter((n) => contents[n].length > 0);
  if (names.length === 0) return Promise.resolve();
  return withDb(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(names, 'readwrite');
        for (const name of names) {
          const store = tx.objectStore(name);
          for (const v of contents[name]) store.put(v);
        }
        tx.oncomplete = () => {
          for (const name of names) forgetTombstones(name, contents[name].map(idOf).filter((x): x is string => !!x));
          resolve();
          wrote();
        };
        tx.onerror = () => reject(tx.error ?? new Error('Adding was interrupted.'));
        tx.onabort = () => reject(tx.error ?? new Error('Adding was interrupted.'));
      }),
  );
}
