import { knownSignedOut, signInNote } from '../lib/aiAuth';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  INTERRUPTED_EMPTY_NOTE,
  INTERRUPTED_NOTE,
  MAX_RECORDING_MS,
  appendDictation,
  canDictate,
  keepScreenAwake,
  pickFormat,
  transcribe,
  watchForInterruption,
  type DictationError,
} from '../lib/dictation';
import { closeMicrophone, micMessage, openMicrophone } from '../lib/microphone';

type Props = {
  /** The field's current text: dictated words are added after it. */
  value: string;
  /** Called with the field's new text (what was there + the dictated words). */
  onChange: (next: string) => void;
  /** The field's character limit, if it has one. */
  maxLength?: number;
  /** What's being dictated into, for screen readers (e.g. "your note"). */
  label: string;
  /** The field's own label, shown on the same row as the mic (optional). */
  children?: ReactNode;
  /**
   * A small round mic that sits inside a message box (Talk about this): no label row; while it listens the
   * status ("Listening… 0:12") floats just above the box.
   */
  compact?: boolean;
};

type Phase = 'idle' | 'starting' | 'recording' | 'writing';

const SORRY = 'Dictation didn’t work this time — typing still works!';

function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * A small mic button for a text field: tap to record, tap Stop, and the words are added to the field.
 * Hidden if the browser can't record. Never touches text that's already there.
 */
export default function DictationButton({ value, onChange, maxLength, label, children, compact = false }: Props) {
  const [supported] = useState(canDictate);
  const [phase, setPhase] = useState<Phase>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [note, setNote] = useState('');

  // Always append to the latest text, even if it was edited while we were transcribing.
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };

  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timers = useRef<number[]>([]);
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  /** Lets go of the screen wake lock and stops watching for the screen locking (only held while recording). */
  const letGo = useRef<() => void>(() => undefined);
  /** The recording was cut short by the screen locking or leaving the app. */
  const interrupted = useRef(false);

  function clearTimers() {
    timers.current.forEach((t) => window.clearInterval(t));
    timers.current = [];
  }
  function releaseMic() {
    closeMicrophone(stream.current);
    stream.current = null;
  }

  // Leaving the page mid-recording: stop the mic, drop the audio, cancel any upload.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      letGo.current();
      clearTimers();
      request.current?.abort();
      const r = recorder.current;
      if (r && r.state !== 'inactive') {
        r.onstop = null;
        r.stop();
      }
      chunks.current = [];
      releaseMic();
    };
  }, []);

  if (!supported) return <>{children}</>; // no recording in this browser: just the field's label, no mic

  function gentleFail(reason: DictationError | 'failed' = 'failed') {
    if (!mounted.current) return;
    setPhase('idle');
    setNote(reason === 'daily_limit' ? 'That’s all the dictation for today — typing still works!' : reason === 'paused' ? 'Dictation is resting for now. Typing still works, and it will be back later.' : reason === 'signin' ? signInNote('Dictation') : SORRY);
  }

  async function start() {
    setNote('');
    // No account: say so before anyone records (checked at once, so the microphone prompt still comes from this tap).
    if (knownSignedOut()) return setNote(signInNote('Dictation'));
    setPhase('starting');
    try {
      // The one shared way Thrive asks for the microphone, straight from this tap.
      stream.current = await openMicrophone();
    } catch (e) {
      releaseMic();
      if (!mounted.current) return;
      setPhase('idle');
      setNote(micMessage(e)); // switched off, or no microphone: said once, calmly; no asking again by itself
      return;
    }
    if (!mounted.current) return releaseMic();

    let r: MediaRecorder;
    try {
      const mimeType = pickFormat();
      r = new MediaRecorder(stream.current, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 });
    } catch {
      releaseMic();
      gentleFail();
      return;
    }
    chunks.current = [];
    r.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.current.push(e.data);
    };
    r.onstop = () => void finish(r.mimeType);
    r.onerror = () => {
      letGo.current();
      clearTimers();
      releaseMic();
      chunks.current = [];
      gentleFail();
    };
    recorder.current = r;
    r.start(1000); // in 1-second pieces, so an interruption loses as little as possible
    interrupted.current = false;
    // Keep the screen awake while recording; if it locks (or they leave the app) anyway, end the recording there
    // and keep what was said until then: a phone doesn't record while Thrive is hidden.
    const release = keepScreenAwake();
    const unwatch = watchForInterruption(() => {
      interrupted.current = true;
      if (mounted.current) setPhase('writing');
      stop();
    });
    letGo.current = () => {
      release();
      unwatch();
      letGo.current = () => undefined;
    };

    const began = Date.now();
    setElapsed(0);
    setPhase('recording');
    timers.current.push(window.setInterval(() => setElapsed(Date.now() - began), 250));
    timers.current.push(window.setTimeout(stop, MAX_RECORDING_MS)); // the 5-minute cap
  }

  function stop() {
    letGo.current();
    clearTimers();
    const r = recorder.current;
    if (r && r.state !== 'inactive') r.stop(); // → finish(), with what was recorded
    releaseMic(); // let the microphone go right here, not later in a callback
  }

  async function finish(mimeType: string) {
    releaseMic();
    const audio = new Blob(chunks.current, { type: mimeType || chunks.current[0]?.type || 'audio/webm' });
    chunks.current = []; // the app keeps no copy
    recorder.current = null;
    if (!mounted.current) return;
    const wasInterrupted = interrupted.current;
    interrupted.current = false;
    if (audio.size === 0) {
      if (!wasInterrupted) return gentleFail();
      setPhase('idle');
      setNote(INTERRUPTED_EMPTY_NOTE);
      return;
    }

    setPhase('writing');
    const controller = new AbortController();
    request.current = controller;
    try {
      const text = await transcribe(audio, controller.signal);
      if (!mounted.current) return;
      setPhase('idle');
      if (!text.trim()) {
        setNote(wasInterrupted ? INTERRUPTED_EMPTY_NOTE : 'I didn’t catch any words that time.');
        return;
      }
      const { value: current, onChange: change } = latest.current;
      let next = appendDictation(current, text);
      if (maxLength && next.length > maxLength) {
        next = next.slice(0, maxLength);
        setNote('Some of it didn’t fit in this field.');
      }
      change(next);
      // Never pretend the whole thing was caught: say plainly that it stopped when the screen locked.
      if (wasInterrupted) setNote(INTERRUPTED_NOTE);
    } catch (e) {
      gentleFail(e === 'daily_limit' ? 'daily_limit' : e === 'signin' ? 'signin' : e === 'paused' ? 'paused' : 'failed');
    } finally {
      request.current = null;
    }
  }

  const recording = phase === 'recording';
  const busy = phase === 'starting' || phase === 'writing';

  if (compact) {
    return (
      <>
        <p className="chat-dictation-status" role="status" aria-live="polite">
          {recording && (
            <span className="dictation-recording">
              <span className="dictation-dot" aria-hidden="true" />
              Listening… {clock(elapsed)} · tap ■ when you’re done
            </span>
          )}
          {phase === 'writing' && <span className="dictation-writing">Writing that down…</span>}
          {phase === 'idle' && note && <span className="dictation-note">{note}</span>}
        </p>
        <button
          type="button"
          className={`chat-mic${recording ? ' listening' : ''}`}
          onClick={recording ? stop : () => void start()}
          disabled={busy}
          aria-label={recording ? 'Stop and put the words in the box' : `Dictate ${label}`}
          aria-pressed={recording}
          title={recording ? 'Stop' : 'Dictate'}
        >
          {recording ? (
            <span className="dictation-stop-square" aria-hidden="true" />
          ) : (
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="9" y="3" width="6" height="11" rx="3" />
              <path d="M5.5 11a6.5 6.5 0 0 0 13 0" />
              <path d="M12 17.5V21" />
            </svg>
          )}
        </button>
      </>
    );
  }

  return (
    <div className="dictation">
      {children}
      <p className="dictation-status" role="status" aria-live="polite">
        {recording && (
          <span className="dictation-recording">
            <span className="dictation-dot" aria-hidden="true" />
            Recording… {clock(elapsed)}
          </span>
        )}
        {phase === 'writing' && <span className="dictation-writing">Writing that down…</span>}
        {phase === 'idle' && note && <span className="dictation-note">{note}</span>}
      </p>
      {recording ? (
        <button type="button" className="dictation-btn dictation-stop" onClick={stop} aria-label="Stop recording">
          <span className="dictation-stop-square" aria-hidden="true" />
          Stop
        </button>
      ) : (
        <button
          type="button"
          className="dictation-btn"
          onClick={start}
          disabled={busy}
          aria-label={`Dictate ${label}`}
          title="Dictate"
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5.5 11a6.5 6.5 0 0 0 13 0" />
            <path d="M12 17.5V21" />
          </svg>
        </button>
      )}
    </div>
  );
}
