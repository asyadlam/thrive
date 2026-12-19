import { knownSignedOut, signInNote } from '../lib/aiAuth';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { MicIcon } from './icons';
import { AssistantError, askAssistant, translateLines, type AssistantMessage, type HeldEntry, type RecentItem } from '../lib/assistant';
import { applyUndo, type UndoSnapshot } from '../lib/undo';
import { notifyDataChanged } from '../lib/dataEvents';
import { getAssistantDay } from '../lib/assistantContext';
import { INTERRUPTED_EMPTY_NOTE, INTERRUPTED_NOTE, MAX_RECORDING_MS, canDictate, keepScreenAwake, pickFormat, transcribe, watchForInterruption } from '../lib/dictation';
import { closeMicrophone, micMessage, openMicrophone } from '../lib/microphone';
import { todayKey } from '../lib/journal';
import { removeAskLog } from '../lib/health';

/** The assistant lives on Daily Sprout only (every day view of it); null on every other page. */
export function mainPageName(pathname: string): string | null {
  return pathname === '/sprout' || pathname.startsWith('/sprout/') ? 'Daily Sprout' : null;
}

const TOAST_MS = 5000;
/** A question stays a little longer, so there's time to read it before answering. */
const QUESTION_MS = 8000;
/** A question is only "open" for a short while; after that the next recording starts fresh. */
const QUESTION_OPEN_MS = 3 * 60 * 1000;
/** A recording still being worked on after this long is stale: its lock is ignored and cleared. */
const STALE_MS = 30_000;
/** Turning the words into actions gives up after this long, with a "Couldn't do" toast (and no changes). */
const REQUEST_TIMEOUT_MS = 28_000;
/** Undo stays this long after the last toast of a recording has faded. */
const UNDO_AFTER_MS = 10_000;
/** Listening only stops by itself after this long without any speech (people pause to think). */
const SILENCE_MS = 3000;
/** …or after this long if nothing at all was said. */
const NO_SPEECH_MS = 15000;
/** "That" in a later recording can refer to what the last one added, for this long. */
const RECENT_MS = 30 * 60 * 1000;

type Toast = { id: number; text: string; question?: boolean };
type Phase = 'idle' | 'starting' | 'listening' | 'working';

/**
 * Ask Thrive, voice only: tap the mic to start listening, tap again to send. Everything asked is carried out,
 * and each result (or anything that couldn't be done, or a question) shows as a small toast that fades by itself.
 * Nothing is kept: the audio, the words and the toasts live only in memory and are gone once the toasts fade —
 * apart from an open question, which is remembered (in memory) just long enough for the next recording to answer it.
 */
export default function VoiceAssistant() {
  const { pathname } = useLocation();
  const page = mainPageName(pathname);
  const [supported] = useState(canDictate);
  const [phase, setPhase] = useState<Phase>('idle');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());
  // The question just asked (and the request it was about), so the next recording can answer it.
  // A note waiting for the day's mood travels with it, so the answer saves it.
  const pending = useRef<{ chat: AssistantMessage[]; at: number; held: HeldEntry | null } | null>(null);
  // Undo for the most recent recording only (memory only; a new recording replaces it).
  const [undo, setUndo] = useState<UndoSnapshot | null>(null);
  // Which working-memory entry that Undo belongs to (Undo takes it out of the recent log too).
  const undoLogged = useRef<{ date: string; id: string } | null>(null);
  const undoTimer = useRef<number>();
  // What the most recent recording added or changed, so "that was two cookies" finds it.
  const recent = useRef<{ items: RecentItem[]; at: number }>({ items: [], at: 0 });
  // The language of the last recording, so "Undone" follows it too.
  const lastLang = useRef('en');

  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const capTimer = useRef<number>();
  const request = useRef<AbortController | null>(null);
  /** When the recording now being worked on was sent (0 = nothing running). The "busy" lock. */
  const busySince = useRef(0);
  const alive = useRef(true);
  /** Lets go of the screen wake lock and stops watching for the screen locking (only held while listening). */
  const letGo = useRef<() => void>(() => undefined);
  /** This recording was cut short by the screen locking or leaving the app. */
  const interrupted = useRef(false);
  const hush = useRef<{ timer: number; ctx: AudioContext } | null>(null);

  /** Stops watching for silence. */
  function stopHush() {
    const h = hush.current;
    hush.current = null;
    if (!h) return;
    window.clearInterval(h.timer);
    void h.ctx.close().catch(() => undefined);
  }

  /**
   * Watches the microphone's loudness (never the words; nothing is kept) and stops listening only after about
   * 3 seconds of quiet following speech. If loudness can't be read on this device, it never stops by itself —
   * a tap always does.
   */
  function watchSilence(s: MediaStream) {
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      void ctx.resume().catch(() => undefined);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaStreamSource(s).connect(analyser);
      const buf = new Float32Array(analyser.fftSize);
      const began = Date.now();
      let floor = Infinity;
      let anySound = false;
      let spokeAt = 0;
      const timer = window.setInterval(() => {
        if (ctx.state !== 'running') return; // can't hear levels: leave it to the tap
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        const level = Math.sqrt(sum / buf.length);
        if (level > 0) anySound = true;
        floor = Math.min(floor * 1.002 + 1e-5, Math.max(level, 1e-5)); // the room's quiet level, slowly adapting
        if (Date.now() - began < 500 || !anySound) return;
        if (level > Math.max(0.01, floor * 3)) spokeAt = Date.now();
        const quietFor = Date.now() - (spokeAt || began);
        if ((spokeAt && quietFor > SILENCE_MS) || (!spokeAt && quietFor > NO_SPEECH_MS)) {
          stopHush();
          stop();
        }
      }, 100);
      hush.current = { timer, ctx };
    } catch {
      stopHush(); // no auto-stop on this device; tapping still sends
    }
  }

  const dismiss = useCallback((id: number) => {
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setToasts((t) => t.filter((x) => x.id !== id));
  }, []);

  const show = useCallback(
    (lines: string[], question?: string | null) => {
      const fresh = lines.map((text) => ({ id: nextId.current++, text, question: !!question && text === question }));
      setToasts((t) => [...t, ...fresh]);
      for (const toast of fresh) timers.current.set(toast.id, window.setTimeout(() => dismiss(toast.id), toast.question ? QUESTION_MS : TOAST_MS));
    },
    [dismiss],
  );

  function releaseMic() {
    closeMicrophone(stream.current);
    stream.current = null;
  }

  // Leaving Daily Sprout: stop listening, drop any audio, cancel any request, forget everything.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      letGo.current();
      window.clearTimeout(capTimer.current);
      request.current?.abort();
      const r = recorder.current;
      if (r && r.state !== 'inactive') {
        r.onstop = null;
        r.stop();
      }
      chunks.current = [];
      stopHush();
      releaseMic();
      timers.current.forEach((t) => window.clearTimeout(t));
      timers.current.clear();
      window.clearTimeout(undoTimer.current);
    };
  }, []);
  useEffect(() => {
    if (!page) {
      pending.current = null;
      setToasts([]);
      setUndo(null);
      recent.current = { items: [], at: 0 };
    }
  }, [page]);

  /** The mic button: busy only while another recording is really still being worked on (a stale one is cleared). */
  function tap() {
    if (busySince.current) {
      if (Date.now() - busySince.current < STALE_MS) {
        show(['Still working on your last one. Give it a moment, then try again.']);
        return;
      }
      // Stuck for over 30 seconds: let it go and carry on with this one.
      request.current?.abort();
      request.current = null;
      busySince.current = 0;
    }
    void start();
  }

  async function start() {
    // No account: say so before anyone speaks (checked at once, so the microphone prompt still comes from this tap).
    if (knownSignedOut()) {
      setPhase('idle');
      show([signInNote('Ask Thrive')]);
      return;
    }
    setPhase('starting');
    try {
      // The one shared way Thrive asks for the microphone, straight from this tap.
      stream.current = await openMicrophone();
    } catch (e) {
      releaseMic();
      if (!alive.current) return;
      setPhase('idle');
      show([micMessage(e)]); // switched off, or no microphone: said once, calmly; no asking again by itself
      return;
    }
    if (!alive.current) return releaseMic();
    let r: MediaRecorder;
    try {
      const mimeType = pickFormat();
      r = new MediaRecorder(stream.current, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 });
    } catch {
      releaseMic();
      setPhase('idle');
      show(['I couldn’t start listening this time. Please try again.']);
      return;
    }
    chunks.current = [];
    r.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.current.push(e.data);
    };
    r.onstop = () => void finish(r.mimeType);
    recorder.current = r;
    r.start(1000); // in 1-second pieces, so an interruption loses as little as possible
    interrupted.current = false;
    // Keep the screen awake while listening. If it locks (or they leave the app) anyway, listening ends right
    // there: a phone doesn't record while Thrive is hidden. What was said until then is still used.
    const release = keepScreenAwake();
    const unwatch = watchForInterruption(() => {
      interrupted.current = true;
      if (alive.current) setPhase('working');
      stop();
    });
    letGo.current = () => {
      release();
      unwatch();
      letGo.current = () => undefined;
    };
    setPhase('listening');
    watchSilence(stream.current);
    capTimer.current = window.setTimeout(stop, MAX_RECORDING_MS);
  }

  function stop() {
    letGo.current();
    window.clearTimeout(capTimer.current);
    stopHush();
    const r = recorder.current;
    if (r && r.state !== 'inactive') r.stop(); // → finish(), with what was heard
    releaseMic(); // let the microphone go right here, not later in a callback
  }

  async function finish(mimeType: string) {
    releaseMic();
    const audio = new Blob(chunks.current, { type: mimeType || chunks.current[0]?.type || 'audio/webm' });
    chunks.current = []; // no copy of the recording is kept
    recorder.current = null;
    if (!alive.current) return;
    const wasInterrupted = interrupted.current;
    interrupted.current = false;
    if (audio.size === 0) {
      setPhase('idle');
      show([wasInterrupted ? INTERRUPTED_EMPTY_NOTE : 'I didn’t hear anything that time. Tap the mic and try again.']);
      return;
    }
    setPhase('working');
    const controller = new AbortController();
    request.current = controller;
    busySince.current = Date.now();
    // A hung request never keeps the lock: it's cut off and said plainly.
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);
    let words = '';
    try {
      const heardAt = Date.now();
      words = (await transcribe(audio, controller.signal, true)).trim(); // raw words: no formatting pass before sorting
      const transcribeMs = Date.now() - heardAt;
      if (!words) {
        show([wasInterrupted ? INTERRUPTED_EMPTY_NOTE : 'I didn’t catch any words that time. Tap the mic and try again.']);
        return;
      }
      // An open question? Then this recording is the answer to it.
      const fresh = pending.current && Date.now() - pending.current.at < QUESTION_OPEN_MS ? pending.current : null;
      const chat: AssistantMessage[] = [...(fresh?.chat ?? []), { role: 'user', content: words.slice(0, 1000) }];
      const recentItems = Date.now() - recent.current.at < RECENT_MS ? recent.current.items : [];
      const sortAt = Date.now();
      const result = await askAssistant(page ?? 'Daily Sprout', getAssistantDay() ?? todayKey(), chat, controller.signal, fresh?.held ?? null, recentItems);
      // Timing for this request, in this device's console only.
      console.info(`[Ask Thrive] timing: transcription ${transcribeMs} ms · sorting ${Date.now() - sortAt} ms (of which waiting for the AI ${result.sortMs} ms)`);
      if (result.recent) recent.current = { items: result.recent, at: Date.now() };
      lastLang.current = result.lang;
      // This recording's Undo replaces the last one; it stays until a while after the toasts have faded.
      window.clearTimeout(undoTimer.current);
      setUndo(result.undo);
      undoLogged.current = result.undo ? result.logged : null;
      if (result.undo) {
        const longest = result.question ? QUESTION_MS : TOAST_MS;
        undoTimer.current = window.setTimeout(() => setUndo(null), longest + UNDO_AFTER_MS);
      }
      pending.current = result.question
        ? { chat: [...chat, { role: 'assistant', content: result.question }], at: Date.now(), held: result.held }
        : null;
      // Never pretend the whole thing was heard: say plainly that it stopped when the screen locked.
      if (alive.current) show(wasInterrupted ? [...result.lines, INTERRUPTED_NOTE] : result.lines, result.question);
    } catch (e) {
      if (!alive.current) return;
      if (timedOut) {
        show([
          words
            ? `Couldn’t do: “${words.slice(0, 120)}”, because it took too long to answer. Nothing was changed, so try again.`
            : 'Couldn’t do that one, because it took too long to turn into words. Nothing was changed, so try again.',
        ]);
        return;
      }
      if (controller.signal.aborted) return; // left the page, or a newer recording took over
      // The real reason stays in this device's console; the toast says plainly what couldn't be done.
      if (!(e instanceof AssistantError)) console.warn('[Ask Thrive] recording failed', e);
      show([
        e instanceof AssistantError
          ? e.message
          : e === 'daily_limit'
            ? 'That’s all the listening I can do today. Everything still works by hand.'
            : e === 'paused'
              ? 'Thrive’s helper is resting for now, so nothing was changed. It will be back later, and everything still works by hand.'
            : e === 'signin'
              ? signInNote('Ask Thrive')
              : e === 'failed'
              ? 'Couldn’t turn that recording into words just now, so nothing was changed. Tap the mic and try again.'
              : 'Couldn’t finish that one, so nothing was changed. Tap the mic and try again.',
      ]);
    } finally {
      // Always released: finished, failed, timed out or cancelled. (Only this recording's own lock.)
      window.clearTimeout(timeout);
      if (request.current === controller) {
        request.current = null;
        busySince.current = 0;
        if (alive.current) setPhase('idle');
      }
    }
  }

  async function undoLast() {
    const snapshot = undo;
    if (!snapshot) return;
    window.clearTimeout(undoTimer.current);
    setUndo(null);
    try {
      const { skipped } = await applyUndo(snapshot);
      // That recording is gone from the working memory too (even if part of the day was left as it is).
      const logged = undoLogged.current;
      undoLogged.current = null;
      if (logged) await removeAskLog(logged.date, logged.id).catch(() => undefined);
      recent.current = { items: [], at: 0 };
      pending.current = null;
      notifyDataChanged();
      setToasts([]);
      const line = skipped ? 'Undone. One part was changed by hand since, so it was left as it is.' : 'Undone';
      show(await translateLines([line], lastLang.current));
    } catch {
      show(['Couldn’t do: undo that just now. Please check the page.']);
    }
  }

  if (!page) return null;

  const listening = phase === 'listening';
  const label = listening ? 'Listening… tap when you’re done' : phase === 'working' ? 'Working on it…' : phase === 'starting' ? 'Starting…' : '';

  return (
    <>
      <ol className="assistant-toasts" aria-live="polite" aria-label="Ask Thrive">
        {toasts.map((t) => (
          <li key={t.id}>
            <button type="button" className={`assistant-toast${t.question ? ' question' : ''}`} onClick={() => dismiss(t.id)}>
              {t.text}
            </button>
          </li>
        ))}
        {undo && (
          <li>
            <button type="button" className="assistant-undo" onClick={() => void undoLast()} disabled={phase === 'working'}>
              Undo
            </button>
          </li>
        )}
      </ol>
      {supported && (
        <div className="assistant-dock">
          {label && (
            <span className="assistant-state" role="status">
              {label}
            </span>
          )}
          <button
            type="button"
            className={`assistant-fab${listening ? ' listening' : ''}${phase === 'working' ? ' working' : ''}`}
            aria-label={listening ? 'Stop and send' : 'Ask Thrive: tap and speak'}
            aria-pressed={listening}
            disabled={phase === 'starting'}
            onClick={() => (listening ? stop() : tap())}
          >
            <MicIcon />
          </button>
        </div>
      )}
    </>
  );
}
