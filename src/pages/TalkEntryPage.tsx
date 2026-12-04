import { useEffect, useState, type FormEvent } from 'react';
import { READ_FAILED, SAVE_FAILED } from '../lib/messages';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import PageShell from '../components/PageShell';
import { LIMITS, formatDay, formatTime, getTalkEntry, kindOf, saveTalkEntry, talkSummariesOf, todayKey, type EntryKind, type TalkEntry } from '../lib/journal';
import { KindBubbles } from '../components/EntryKind';
import { useBook } from '../lib/book';
import DictationButton from '../components/DictationButton';
import TalkSummaries from '../components/TalkSummaries';

type Status = 'loading' | 'ready' | 'not-found' | 'error';

export default function TalkEntryPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from;
  const { book, base, home, page, writeTitle } = useBook();
  const back = from ? { to: from, label: 'Back' } : home;

  const [status, setStatus] = useState<Status>(id ? 'loading' : 'ready');
  const [loadError, setLoadError] = useState('');
  const [entry, setEntry] = useState<TalkEntry | undefined>();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  // Journal by default here; a new page in Dreams & Nightmares starts as a Dream.
  const [kind, setKind] = useState<EntryKind>(book === 'dreams' ? 'dream' : 'journal');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);

  useEffect(() => {
    if (!id || entry?.id === id) return; // new page, or the entry we just saved
    let active = true;
    setStatus('loading');
    getTalkEntry(id, book)
      .then((saved) => {
        if (!active) return;
        if (!saved) {
          setStatus('not-found');
          return;
        }
        setEntry(saved);
        setTitle(saved.title);
        setBody(saved.body);
        setKind(kindOf(saved, book));
        setStatus('ready');
      })
      .catch((err: unknown) => {
        if (!active) return;
        void err;
        setLoadError(READ_FAILED);
        setStatus('error');
      });
    return () => {
      active = false;
    };
  }, [id, entry?.id, book]);

  const savedKind: EntryKind = entry ? kindOf(entry, book) : book === 'dreams' ? 'dream' : 'journal';
  const dirty = title !== (entry?.title ?? '') || body !== (entry?.body ?? '') || (!!entry && kind !== savedKind);

  /** Saves the page; returns the saved entry, or null if it couldn't be saved. */
  async function persist(): Promise<TalkEntry | null> {
    if (!body.trim()) {
      setError('Write something to save this page.');
      return null;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await saveTalkEntry({ title, body, kind }, entry, book);
      setEntry(saved);
      setTitle(saved.title);
      setKind(kindOf(saved, book));
      setJustSaved(true);
      if (!id) navigate(`${base}/talk/${saved.id}`, { replace: true, state: from ? { from } : null });
      return saved;
    } catch (err) {
      void err;
      setError(SAVE_FAILED);
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    await persist();
  }

  /** "Talk about this": a blank page goes straight to a friendly chat; written words are saved first. */
  async function talk() {
    const chatState = from ? { from } : null;
    if (!body.trim()) {
      navigate(`${base}/chat`, { state: chatState });
      return;
    }
    const saved = entry && !dirty ? entry : await persist();
    if (saved) navigate(`${base}/chat/${saved.id}`, { state: chatState });
  }

  const subtitle = formatDay(entry?.date ?? todayKey());

  return (
    <PageShell title={writeTitle} subtitle={subtitle} back={back}>
      {status === 'loading' && <div className="card placeholder">Loading…</div>}

      {status === 'not-found' && <div className="card placeholder">This {page.toLowerCase()} couldn't be found on this device.</div>}

      {status === 'error' && (
        <div className="card form-error" role="alert">
          {loadError}
        </div>
      )}

      {status === 'ready' && (
        <form className="card talk-form" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="talk-title" className="talk-title-label">
              Title <span className="optional">(optional)</span>
            </label>
            <input
              id="talk-title"
              type="text"
              className="input input-small"
              value={title}
              maxLength={LIMITS.title}
              placeholder="Give it a name, if you like"
              onChange={(e) => {
                setTitle(e.target.value);
                setJustSaved(false);
              }}
            />
          </div>

          {/* Dream / Nightmare: only on Dreams & Nightmares pages, not on "Need to talk about it". */}
          {book === 'dreams' && (
            <KindBubbles
              value={kind}
              onChange={(k) => {
                setKind(k);
                setJustSaved(false);
              }}
            />
          )}

          <div className="field">
            <label htmlFor="talk-body" className="sr-only">
              What's on your mind
            </label>
            <DictationButton
              value={body}
              onChange={(next) => {
                setBody(next);
                setJustSaved(false);
                if (error) setError(null);
              }}
              label="what's on your mind"
            />
            <textarea
              id="talk-body"
              className="input talk-body"
              value={body}
              placeholder="Write freely. There's no limit and no wrong way to do this."
              onChange={(e) => {
                setBody(e.target.value);
                setJustSaved(false);
                if (error) setError(null);
              }}
            />
          </div>

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          <div className="talk-save-row">
            <p className="save-status talk-status" role="status">
              {justSaved && !dirty
                ? 'Saved on this device.'
                : entry && !dirty
                  ? `Last saved at ${formatTime(entry.updatedAt)}`
                  : ''}
            </p>
            <button type="submit" className="btn-primary" disabled={saving || (!!entry && !dirty)}>
              {saving ? 'Saving…' : entry ? 'Save changes' : 'Save'}
            </button>
          </div>

          <div className="talk-reserved">
            <button type="button" className="btn-talk" onClick={() => void talk()} disabled={saving} aria-describedby="talk-about-hint">
              Talk about this
            </button>
            <p id="talk-about-hint" className="hint">
              {body.trim() && (!entry || dirty)
                ? 'Talk it through with your companion. This page is saved first.'
                : 'Talk it through with your companion.'}
            </p>
          </div>
        </form>
      )}

      {status === 'ready' && entry && talkSummariesOf(entry).length > 0 && (
        <div className="card talk-summary-card">
          <TalkSummaries entry={entry} />
        </div>
      )}
    </PageShell>
  );
}
