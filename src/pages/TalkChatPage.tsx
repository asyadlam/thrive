import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import PageShell from '../components/PageShell';
import ConfirmDialog from '../components/ConfirmDialog';
import DictationButton from '../components/DictationButton';
import { PET_ART, useCelebration } from '../components/PetCompanion';
import { getTalkEntry, saveTalkSummary, talkEntryLabel, type TalkEntry } from '../lib/journal';
import { useBook } from '../lib/book';
import { loadSettings } from '../lib/settings';
import { getHealthDay, INTENTION_MAX } from '../lib/health';
import { setIntention, shiftDay } from '../lib/sprout';
import { useAppShell } from '../lib/appShell';
import { todayKey } from '../lib/journal';
import { MEMORY_MAX, addMemory, listMemories, repeatsExistingNote } from '../lib/memory';
import {
  MAX_CHAT_MESSAGES,
  TalkFailure,
  askCompanion,
  type BridgeWords,
  openingRequest,
  rememberOpening,
  toTranscript,
  soundsLikeCrisis,
  type ChatMessage,
  type TalkMode,
} from '../lib/talk';
import { signInNote } from '../lib/aiAuth';

/** One chat bubble. `crisis` shows the Get Help card under it. Kept only in memory, never saved. */
type Bubble = ChatMessage & { crisis?: boolean };
type Phase = 'loading' | 'missing' | 'consent' | 'chatting' | 'ended';
type Summary =
  | { state: 'idle' }
  | { state: 'writing' }
  | { state: 'shown'; text: string; proposals: Proposal[] }
  | { state: 'saving'; text: string; proposals: Proposal[] }
  | { state: 'saved'; notesSaved: number }
  | { state: 'declined' };

/**
 * The talk-to-tomorrow bridge: when the goodbye offers something to try tomorrow, the companion asks once whether
 * to make it tomorrow's little sprout. Nothing is saved unless I say yes.
 */
type Bridge = { state: 'none' } | { state: 'asking'; sprout: string; words: BridgeWords } | { state: 'saving'; sprout: string; words: BridgeWords } | { state: 'done' };
const BRIDGE_QUESTION = 'Want that as tomorrow’s little sprout?';
/** The bridge in English, when the goodbye didn't bring its own words. */
const ENGLISH_BRIDGE: BridgeWords = { lang: 'en', ask: BRIDGE_QUESTION, declined: 'All good, nothing saved. Sleep on it.', saved: 'Done. Tomorrow’s little sprout: I’ll try' };

/** A memory note the companion suggested after a talk: kept only if it stays checked when I save. */
type Proposal = { text: string; keep: boolean };

const CONSENT =
  'The companion will read only this entry to talk it through with you. The text of this entry and your messages are processed by OpenAI to write the replies, and OpenAI doesn’t train on them. If you use the mic, Groq turns your voice into text; the audio is never stored. The chat itself isn’t saved unless you choose to save a summary. If you save a summary, that chat’s transcript is kept on the entry (on this device only) so you can download it later.';

/** Shown if the companion can't send its goodbye: ending always works from your side. */
const LOCAL_CLOSING = 'Thank you for talking it through. Be gentle with yourself, and here’s to a softer tomorrow.';

function sorry(e: unknown): string {
  if (e instanceof TalkFailure && e.code === 'signin') return `${signInNote('Talk')} Your entry is safe.`;
  if (e instanceof TalkFailure && e.code === 'paused') return 'Your companion is resting for now. Your entry is safe, and it will be back later.';
  return e instanceof TalkFailure && e.code === 'daily_limit'
    ? 'That’s all the talking for today. Your entry is safe, and the companion will be here tomorrow.'
    : 'I couldn’t reply just now. Your words are still here, so try again in a moment.';
}

/** While debugging: what went wrong, in short (status codes only, never any of your words). */
const debugDetail = (e: unknown) => (e instanceof TalkFailure && e.detail ? e.detail : '');

/** "Talk about this": a calm chat about one journal page. Leaving the page discards the chat. */
export default function TalkChatPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { book, base, page } = useBook();
  const [{ companion, companionMemory }] = useState(loadSettings);
  // Companion memory: the notes I approved earlier (only read when memory is on in Settings).
  const [memoryNotes, setMemoryNotes] = useState<string[] | null>(companionMemory ? null : []);
  const [includeMemory, setIncludeMemory] = useState(true);
  const petSrc = companion === 'none' ? null : PET_ART[companion].src;

  const [phase, setPhase] = useState<Phase>(id ? 'loading' : 'consent');
  const [entry, setEntry] = useState<TalkEntry | null>(null);
  const [messages, setMessages] = useState<Bubble[]>([]);
  const [draft, setDraft] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<{ text: string; retry: TalkMode | null; detail?: string } | null>(null);
  const [summary, setSummary] = useState<Summary>({ state: 'idle' });
  const [bridge, setBridge] = useState<Bridge>({ state: 'none' });
  // Header pet: listening while the chat is open, thinking while a reply is on its way, a short celebration after saving a summary.
  const [restPose, celebrate] = useCelebration('listening');

  const request = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  /** Is the message list scrolled to (nearly) the bottom? Then it stays there when it shrinks or grows. */
  const atBottom = useRef(true);

  // A saved page is read from this device; a blank new page has no entry yet.
  useEffect(() => {
    if (!id) return;
    let active = true;
    getTalkEntry(id, book)
      .then((e) => {
        if (!active) return;
        if (!e) return setPhase('missing');
        setEntry(e);
        setPhase('consent');
      })
      .catch(() => active && setPhase('missing'));
    return () => {
      active = false;
    };
  }, [id]);

  useEffect(() => {
    if (!companionMemory) return;
    let active = true;
    listMemories()
      .then((notes) => active && setMemoryNotes(notes.map((n) => n.text)))
      .catch(() => active && setMemoryNotes([]));
    return () => {
      active = false;
    };
  }, [companionMemory]);

  useEffect(() => () => request.current?.abort(), []);

  // While chatting, the screen is a fixed shell: only the messages scroll, the typing bar never moves.
  useAppShell(phase === 'chatting');

  // Keep the newest message in view: inside the message list while chatting, the page after the chat ends.
  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const list = listRef.current;
    if (phase === 'chatting' && list) {
      const row = list.lastElementChild as HTMLElement | null;
      const end = list.scrollHeight - list.clientHeight;
      // A reply just arrived: show it from its first line, so it can be read straight away instead of being
      // scrolled past to its end. (A short reply fits on screen, so this is the bottom anyway.) Your own message
      // and the "writing…" dots still go to the bottom.
      if (!waiting && messages.at(-1)?.role === 'assistant' && row) {
        const top = list.scrollTop + row.getBoundingClientRect().top - list.getBoundingClientRect().top - 8;
        if (top < end - 4) {
          list.scrollTo({ top: Math.max(0, top), behavior: reduce ? 'auto' : 'smooth' });
          atBottom.current = false;
          return;
        }
      }
      list.scrollTo({ top: list.scrollHeight, behavior: reduce ? 'auto' : 'smooth' });
      atBottom.current = true;
      return;
    }
    endRef.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'end' });
  }, [messages.length, waiting, phase, summary.state]);

  // The list shrinks when the keyboard opens (and grows when it closes): if you were at the newest message, stay there.
  useEffect(() => {
    const list = listRef.current;
    if (phase !== 'chatting' || !list || typeof ResizeObserver === 'undefined') return;
    const onScroll = () => {
      atBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
    };
    const keep = new ResizeObserver(() => {
      if (atBottom.current) list.scrollTop = list.scrollHeight;
    });
    keep.observe(list);
    list.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      keep.disconnect();
      list.removeEventListener('scroll', onScroll);
    };
  }, [phase]);

  const backTo = id ? `${base}/talk/${id}` : `${base}/talk`;
  const backState = (location.state as { from?: string } | null)?.from ? { from: (location.state as { from: string }).from } : null;
  const entryText = { title: entry?.title ?? '', body: entry?.body ?? '' };
  const toApi = (list: Bubble[]): ChatMessage[] => list.map(({ role, content }) => ({ role, content }));
  // What this chat sends besides the entry: memory notes only if memory is on, there are some, and I kept them included.
  const memoryForChat = { notes: includeMemory && memoryNotes ? memoryNotes : [] };

  async function ask(mode: TalkMode, history: Bubble[]) {
    setWaiting(true);
    setProblem(null);
    const controller = new AbortController();
    request.current = controller;
    try {
      const opening = mode === 'open' ? openingRequest() : undefined;
      const { reply, crisis, builtIn, sprout, bridge: words } = await askCompanion(mode, entryText, toApi(history), controller.signal, opening, memoryForChat);
      if (opening) rememberOpening(opening, reply, builtIn);
      const lastUser = [...history].reverse().find((m) => m.role === 'user');
      const showHelp = mode !== 'open' && (crisis || (!!lastUser && soundsLikeCrisis(lastUser.content)));
      const closingAsk = mode === 'close' && sprout && bridge.state === 'none' && !showHelp;
      // The goodbye is ONE message: the kind word and, when it offers something, the little sprout question with it.
      // One message, one language: the question comes in the goodbye's own language.
      const bridgeWords = words ?? ENGLISH_BRIDGE;
      setMessages([...history, { role: 'assistant', content: closingAsk ? `${reply}\n\n${bridgeWords.ask}` : reply, crisis: showHelp }]);
      if (closingAsk) setBridge({ state: 'asking', sprout, words: bridgeWords });
      if (mode === 'close') setPhase('ended');
    } catch (e) {
      if (controller.signal.aborted) return;
      const lastUser = [...history].reverse().find((m) => m.role === 'user');
      const crisis = !!lastUser && soundsLikeCrisis(lastUser.content);
      if (mode === 'close') {
        // Ending never depends on the server: close with a built-in goodbye and carry on.
        setMessages([...history, { role: 'assistant', content: LOCAL_CLOSING, crisis }]);
        setPhase('ended');
        setProblem({ text: '', retry: null, detail: debugDetail(e) });
        return;
      }
      // Even if the companion can't answer, someone in crisis still sees where to get help.
      if (crisis) setMessages(history.map((m) => (m === lastUser ? { ...m, crisis: true } : m)));
      const limit = e instanceof TalkFailure && (e.code === 'daily_limit' || e.code === 'signin' || e.code === 'paused');
      setProblem({ text: sorry(e), retry: limit ? null : mode, detail: debugDetail(e) });
    } finally {
      // Only the newest request may clear the "waiting" state (End can replace a slow reply).
      if (request.current === controller) {
        setWaiting(false);
        request.current = null;
      }
    }
  }

  function start() {
    setPhase('chatting');
    void ask('open', []);
  }

  function send(e?: FormEvent) {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || waiting || phase !== 'chatting') return;
    const history: Bubble[] = [...messages, { role: 'user', content: text }];
    setMessages(history);
    setDraft('');
    // At about 40 messages the companion wraps up kindly instead of carrying on.
    void ask(history.length + 1 >= MAX_CHAT_MESSAGES ? 'close' : 'reply', history);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter sends on a keyboard; Shift+Enter makes a new line.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  }

  /** Always works: stops a reply that's still on its way, then says goodbye (locally if it has to). */
  function end() {
    request.current?.abort();
    if (messages.length === 0) return navigate(backTo, { state: backState });
    void ask('close', messages);
  }

  /** Yes: tomorrow's little sprout becomes the closing's intention (in their words). No: nothing is saved. */
  async function answerBridge(yes: boolean) {
    if (bridge.state !== 'asking') return;
    const { sprout, words } = bridge;
    setMessages((m) => [...m, { role: 'user', content: yes ? 'Yes' : 'No thanks' }]);
    if (!yes) {
      setBridge({ state: 'done' });
      setMessages((m) => [...m, { role: 'assistant', content: words.declined }]);
      return;
    }
    setBridge({ state: 'saving', sprout, words });
    try {
      const tomorrow = shiftDay(todayKey(), 1);
      const before = (await getHealthDay(tomorrow))?.intention?.trim() ?? '';
      const text = sprout.slice(0, INTENTION_MAX);
      await setIntention(tomorrow, text);
      const replaced = before && before !== text && words.lang.startsWith('en') ? ` (it replaced “${before}”)` : '';
      setMessages((m) => [...m, { role: 'assistant', content: `${words.saved} ${text.replace(/[.!]+$/, '')}.${replaced}` }]);
    } catch {
      setMessages((m) => [...m, { role: 'assistant', content: 'That didn’t save just now. You can add it on tomorrow’s Daily Sprout page.' }]);
    }
    setBridge({ state: 'done' });
  }

  async function writeSummary() {
    setSummary({ state: 'writing' });
    try {
      const { reply, notes } = await askCompanion('summary', entryText, toApi(messages), undefined, undefined, {
        ...memoryForChat,
        proposeNotes: companionMemory, // suggested notes only when memory is on in Settings
      });
      // Also checked here against every note on this device (even if this chat didn't include memory).
      const fresh = notes.filter((n) => !repeatsExistingNote(n, memoryNotes ?? []));
      setSummary({ state: 'shown', text: reply, proposals: fresh.map((text) => ({ text, keep: true })) });
    } catch (e) {
      setSummary({ state: 'idle' });
      setProblem({
        text: 'The summary couldn’t be written just now. You can try again, or simply head back. Nothing is lost.',
        retry: null,
        detail: debugDetail(e),
      });
    }
  }

  async function keepSummary(text: string, proposals: Proposal[]) {
    if (!id) return;
    setSummary({ state: 'saving', text, proposals });
    try {
      await saveTalkSummary(id, text, toTranscript(messages), book); // the chat is kept only now, with its summary
      // Only the notes I left checked become memory.
      const approved = proposals.filter((p) => p.keep && p.text.trim());
      for (const p of approved) await addMemory(p.text);
      setSummary({ state: 'saved', notesSaved: approved.length });
      celebrate();
    } catch {
      setSummary({ state: 'shown', text, proposals });
      setProblem({ text: 'Couldn’t save the summary on this device. Please try again.', retry: null });
    }
  }

  function editProposal(index: number, change: Partial<Proposal>) {
    setSummary((s) =>
      s.state === 'shown' ? { ...s, proposals: s.proposals.map((p, i) => (i === index ? { ...p, ...change } : p)) } : s,
    );
  }

  const memoryCount = memoryNotes?.length ?? 0;

  const title = entry ? talkEntryLabel(entry) : 'A blank page';

  return (
    <PageShell
      title="Talk about this"
      subtitle={title}
      back={{ to: backTo, label: 'Back to your entry' }}
      pet
      petPose={waiting || summary.state === 'writing' ? 'thinking' : restPose}
    >
      {phase === 'loading' && <div className="card placeholder">Loading…</div>}
      {phase === 'missing' && <div className="card placeholder">This {page.toLowerCase()} couldn't be found on this device.</div>}

      {phase === 'consent' && memoryNotes !== null && (
        <ConfirmDialog
          title="Talk about this entry?"
          message={CONSENT}
          confirmLabel="Start talking"
          cancelLabel="Not now"
          tone="gentle"
          onConfirm={start}
          onCancel={() => navigate(backTo, { replace: true, state: backState })}
        >
          {companionMemory && memoryCount > 0 && (
            <div className="consent-memory">
              <p>
                This chat will also include your companion memory ({memoryCount} {memoryCount === 1 ? 'note' : 'notes'}) so it can
                remember your story.
              </p>
              <label className="memory-toggle">
                <input type="checkbox" checked={includeMemory} onChange={(e) => setIncludeMemory(e.target.checked)} />
                <span>Include memory in this chat</span>
              </label>
            </div>
          )}
        </ConfirmDialog>
      )}

      {(phase === 'chatting' || phase === 'ended') && (
        <div className="chat">
          <p className="chat-note">This chat isn’t saved.</p>

          <ol className="chat-list" ref={listRef} aria-live="polite" aria-label="Conversation">
            {messages.map((m, i) => (
              <li key={i} className={`chat-row ${m.role === 'user' ? 'from-me' : 'from-companion'}`}>
                {m.role === 'assistant' &&
                  (petSrc ? (
                    <img className="chat-pet" src={petSrc} alt="" width={36} height={36} />
                  ) : (
                    <span className="chat-pet chat-pet-none" aria-hidden="true" />
                  ))}
                <div className="chat-bubble">
                  <span className="sr-only">{m.role === 'user' ? 'You: ' : 'Companion: '}</span>
                  {m.content}
                </div>
                {m.crisis && (
                  <div className="chat-help" role="note">
                    <p>You deserve support right now. Please reach out to someone you trust, or get help today.</p>
                    <p className="hint">
                      In the US you can call or text 988 at any time. If you’re in immediate danger, call 911 or your local
                      emergency number.
                    </p>
                    <Link to="/help" className="chat-help-link">
                      Open Get Help
                    </Link>
                  </div>
                )}
              </li>
            ))}
            {waiting && (
              <li className="chat-row from-companion">
                {petSrc ? <img className="chat-pet" src={petSrc} alt="" width={36} height={36} /> : <span className="chat-pet chat-pet-none" aria-hidden="true" />}
                <div className="chat-bubble chat-typing" aria-label="The companion is writing">
                  <span />
                  <span />
                  <span />
                </div>
              </li>
            )}
          </ol>

          {problem && (problem.text || problem.detail) && (
            <div className="chat-problem" role="status">
              {problem.text && <span>{problem.text}</span>}
              {problem.detail && <small className="chat-debug">Details for debugging: {problem.detail}</small>}
              {problem.retry && (
                <button type="button" className="btn-secondary btn-small" onClick={() => void ask(problem.retry!, messages)}>
                  Try again
                </button>
              )}
            </div>
          )}

          {phase === 'chatting' && (
            <form className="chat-composer" onSubmit={send}>
              <label htmlFor="chat-input" className="sr-only">
                Your message
              </label>
              <textarea
                id="chat-input"
                className="input chat-input"
                rows={1}
                value={draft}
                maxLength={2000}
                placeholder="Write a reply…"
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={onKeyDown}
              />
              {/* Voice in, text out: the words land in the box to read and edit; nothing is sent until Send. */}
              <DictationButton value={draft} onChange={setDraft} maxLength={2000} label="your message" compact />
              <button type="submit" className="chat-send" disabled={!draft.trim() || waiting} aria-label="Send">
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5 12h13M13 6l6 6-6 6" />
                </svg>
              </button>
            </form>
          )}
          {phase === 'chatting' && (
            <button type="button" className="btn-secondary chat-end" onClick={end}>
              End conversation
            </button>
          )}

          {phase === 'ended' && (bridge.state === 'asking' || bridge.state === 'saving') && (
            <div className="chat-bridge" role="group" aria-label={bridge.state === "asking" || bridge.state === "saving" ? bridge.words.ask : BRIDGE_QUESTION}>
              <button type="button" className="btn-primary btn-small" disabled={bridge.state === 'saving'} onClick={() => void answerBridge(true)}>
                {bridge.state === 'saving' ? 'Saving…' : 'Yes, add it'}
              </button>
              <button type="button" className="btn-secondary btn-small" disabled={bridge.state === 'saving'} onClick={() => void answerBridge(false)}>
                No thanks
              </button>
            </div>
          )}
          {phase === 'ended' && (
            <div className="chat-after">
              {id && summary.state === 'idle' && (
                <button type="button" className="btn-primary" onClick={() => void writeSummary()}>
                  Save a short summary to this entry
                </button>
              )}
              {summary.state === 'writing' && <p className="hint">Writing a short summary…</p>}
              {(summary.state === 'shown' || summary.state === 'saving') && (
                <div className="card chat-summary">
                  <span className="saved-label">Your summary</span>
                  <p>{summary.text}</p>
                  {summary.proposals.length > 0 && (
                    <fieldset className="memory-proposals" disabled={summary.state === 'saving'}>
                      <legend className="saved-label">Remember for next time?</legend>
                      <p className="hint">Only the notes you leave checked are saved to your companion’s memory.</p>
                      {summary.proposals.map((p, i) => (
                        <div key={i} className={`memory-proposal${p.keep ? '' : ' off'}`}>
                          <input
                            type="checkbox"
                            id={`proposal-${i}`}
                            checked={p.keep}
                            onChange={(e) => editProposal(i, { keep: e.target.checked })}
                            aria-label={`Remember this note: ${p.text}`}
                          />
                          <label htmlFor={`proposal-text-${i}`} className="sr-only">
                            Note {i + 1}
                          </label>
                          <textarea
                            id={`proposal-text-${i}`}
                            className="input memory-proposal-text"
                            rows={2}
                            maxLength={MEMORY_MAX}
                            value={p.text}
                            onChange={(e) => editProposal(i, { text: e.target.value })}
                          />
                        </div>
                      ))}
                    </fieldset>
                  )}
                  <div className="form-actions">
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={summary.state === 'saving'}
                      onClick={() => void keepSummary(summary.text, summary.proposals)}
                    >
                      {summary.state === 'saving' ? 'Saving…' : 'Save to this entry'}
                    </button>
                    <button type="button" className="btn-secondary" disabled={summary.state === 'saving'} onClick={() => setSummary({ state: 'declined' })}>
                      Not now
                    </button>
                  </div>
                </div>
              )}
              {summary.state === 'saved' && (
                <p className="save-status">
                  Saved to your entry, under “From your talk”.
                  {summary.notesSaved > 0 &&
                    ` ${summary.notesSaved === 1 ? 'One note was' : `${summary.notesSaved} notes were`} added to your companion’s memory.`}
                </p>
              )}
              {!id && <p className="hint">This page wasn’t saved, so there’s nowhere to keep a summary this time.</p>}
              <Link to={backTo} state={backState} className="btn-secondary chat-back">
                Back to your entry
              </Link>
            </div>
          )}
          <div ref={endRef} />
        </div>
      )}
    </PageShell>
  );
}
