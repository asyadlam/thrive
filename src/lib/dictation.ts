/*
  Dictation helpers. The recording lives only in memory: it's sent once to /api/transcribe
  (our own server function), and nothing about it is saved by the app.
*/

import { loginHeader } from './aiAuth';

export const MAX_RECORDING_MS = 5 * 60 * 1000; // one recording is at most 5 minutes

/** Recording formats to try, best first (Chrome/Firefox record webm/ogg, Safari records mp4). */
const FORMATS = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'];

/** Can this browser record audio at all? If not, the mic button simply isn't shown. */
export function canDictate(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.MediaRecorder !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia
  );
}

/** The first format this browser can record, or '' to let the browser choose. */
export function pickFormat(): string {
  return FORMATS.find((f) => window.MediaRecorder.isTypeSupported?.(f)) ?? '';
}

/** Adds dictated words after what's already written, with a space or line break as needed. */
export function appendDictation(existing: string, dictated: string): string {
  const words = dictated.trim();
  if (!words) return existing;
  if (!existing.trim()) return existing + words;
  if (/\s$/.test(existing)) return existing + words;
  return `${existing} ${words}`;
}

export type DictationError = 'daily_limit' | 'failed' | 'signin' | 'paused';

/**
 * Sends one recording to our server for transcription. Throws a DictationError code on failure.
 * `raw`: the words exactly as transcribed, without the formatting pass (Ask Thrive sorts from these; text that's
 * shown to you — journal, Talk, the Quick entry note — keeps the formatting).
 */
export async function transcribe(audio: Blob, signal?: AbortSignal, raw = false): Promise<string> {
  const ext = audio.type.includes('mp4') ? 'm4a' : audio.type.includes('ogg') ? 'ogg' : 'webm';
  const form = new FormData();
  form.append('file', audio, `dictation.${ext}`);
  if (raw) form.append('format', 'raw');
  let res: Response;
  const login = await loginHeader();
  if (!login) throw 'signin' satisfies DictationError;
  try {
    res = await fetch('/api/transcribe', { method: 'POST', body: form, headers: login, signal });
  } catch {
    throw 'failed' satisfies DictationError;
  }
  const data = (await res.json().catch(() => null)) as { text?: unknown; error?: unknown } | null;
  if (!res.ok || !data) throw (data?.error === 'daily_limit' ? 'daily_limit' : data?.error === 'service_paused' ? 'paused' : res.status === 401 || data?.error === 'not_logged_in' ? 'signin' : 'failed') satisfies DictationError;
  if (typeof data.text !== 'string') throw 'failed' satisfies DictationError; // e.g. no server function running
  return data.text;
}

/* ------------------------------ staying awake, and noticing when it didn't ------------------------------ */

/** The message after a recording was cut short by the screen locking or leaving the app. */
export const INTERRUPTED_NOTE = 'Recording stopped when your screen locked or you left Thrive. I kept what you said up to then. Tap the mic to continue.';
/** …and when nothing had been caught before that. */
export const INTERRUPTED_EMPTY_NOTE = 'Recording stopped when your screen locked or you left Thrive, before I caught any words. Tap the mic to try again.';

type WakeLockSentinelLike = { released: boolean; release: () => Promise<void>; addEventListener: (type: 'release', fn: () => void) => void };

/**
 * Keeps the screen awake while one recording is running (Screen Wake Lock API, where the browser has it).
 * Returns the function that lets it go. If the system drops the lock while the recording is still running and the
 * page is visible again, it's taken again. Never shows an error: without it, recording simply works as before.
 */
export function keepScreenAwake(): () => void {
  const wakeLock = (navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> } }).wakeLock;
  if (!wakeLock) return () => undefined;
  let active = true;
  let sentinel: WakeLockSentinelLike | null = null;
  const take = () => {
    if (!active || document.visibilityState !== 'visible' || (sentinel && !sentinel.released)) return;
    wakeLock
      .request('screen')
      .then((s) => {
        if (!active) {
          void s.release().catch(() => undefined);
          return;
        }
        sentinel = s;
        s.addEventListener('release', () => {
          if (active && document.visibilityState === 'visible') take();
        });
      })
      .catch(() => undefined); // not allowed right now (battery saver, not visible…): recording carries on
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') take();
  };
  document.addEventListener('visibilitychange', onVisible);
  take();
  return () => {
    active = false;
    document.removeEventListener('visibilitychange', onVisible);
    const s = sentinel;
    sentinel = null;
    if (s && !s.released) void s.release().catch(() => undefined);
  };
}

/**
 * Calls `onInterrupted` once if the page is hidden during a recording (screen locked, app or tab switched): phones
 * stop capturing audio then, so the recording must end there rather than seem to carry on. Returns the unwatch.
 */
export function watchForInterruption(onInterrupted: () => void): () => void {
  let done = false;
  const fire = () => {
    if (done) return;
    done = true;
    stopWatching();
    onInterrupted();
  };
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') fire();
  };
  const stopWatching = () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', fire);
  };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', fire);
  return () => {
    done = true;
    stopWatching();
  };
}
