/*
  Typed-but-not-saved values. A field with an explicit Save button keeps what was typed here, on this device only,
  so leaving the page and coming back finds it again. It is removed the moment the value is saved (or put back to
  what is saved), and never saved by itself.
*/
const PREFIX = 'thrive.draft.';

export function readDraft(key: string): string | null {
  try {
    return localStorage.getItem(PREFIX + key);
  } catch {
    return null;
  }
}

export function writeDraft(key: string, value: string): void {
  try {
    localStorage.setItem(PREFIX + key, value);
  } catch {
    /* no storage: the value just isn't kept across leaving the page */
  }
}

export function clearDraft(key: string): void {
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    /* nothing to do */
  }
}

/** Every draft of a given kind, e.g. all the ones for a day. */
export function clearDraftsWithPrefix(start: string): void {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX + start)) localStorage.removeItem(k);
  } catch {
    /* nothing to do */
  }
}
