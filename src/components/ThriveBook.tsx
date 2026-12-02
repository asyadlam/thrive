import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { bookEntries, bookPeriod, talkCount, type PeriodChoice } from '../lib/bookData';
import type { JournalEntry } from '../lib/journal';
import { todayKey } from '../lib/journal';
import { loadSettings } from '../lib/settings';
import { PET_ART } from './PetCompanion';
import type { BookPage, LaidOutBook } from '../lib/bookLayout';

/*
  "Make my book" on Look back: pick a period, see how many entries it has, then flip through a little book made
  from those entries and their saved talk summaries, and download it as a PDF. All on this device, no AI.
*/

const CHOICES: { id: PeriodChoice; label: string }[] = [
  { id: 'thisMonth', label: 'This month' },
  { id: 'pickMonth', label: 'Pick a month' },
  { id: 'thisYear', label: 'This year' },
  { id: 'lastYear', label: 'Last year' },
  { id: 'all', label: 'All time' },
];

/** The page geometry the layout uses (kept here so the viewer doesn't load the PDF code to show the card). */
const PAGE_W = 420;
const PAGE_H = 595;
const TURN_MS = 300;

export default function MakeBookCard() {
  const today = useMemo(() => todayKey(), []);
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<PeriodChoice>('thisYear');
  const [picked, setPicked] = useState(today.slice(0, 7));
  const period = useMemo(() => bookPeriod(choice, picked, today), [choice, picked, today]);
  const [entries, setEntries] = useState<JournalEntry[] | null>(null);
  const [state, setState] = useState<'idle' | 'building' | 'error'>('idle');
  const [book, setBook] = useState<LaidOutBook | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setEntries(null);
    bookEntries(period)
      .then((list) => active && setEntries(list))
      .catch(() => active && setEntries([]));
    return () => {
      active = false;
    };
  }, [open, period]);

  async function build() {
    if (!entries?.length) return;
    setState('building');
    try {
      const { layoutBook } = await import('../lib/bookLayout');
      const settings = loadSettings();
      const pet = settings.companion !== 'none' ? { src: PET_ART[settings.companion].pickerImage, label: settings.petName.trim() || PET_ART[settings.companion].label } : null;
      setBook(await layoutBook({ period, entries, userName: settings.userName, pet, today }));
      setState('idle');
    } catch (err) {
      console.error('[Thrive Book] could not make the book', err);
      setState('error');
    }
  }

  const count = entries?.length ?? 0;
  const talks = entries ? talkCount(entries) : 0;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  return (
    <section className="card book-card" aria-labelledby="book-heading">
      <button type="button" className="book-card-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span>
          <span id="book-heading" className="book-card-title">
            Make my book
          </span>
          <span className="book-card-line">Turn your entries into a little book you can flip through and download.</span>
        </span>
        <span className="quick-action-arrow" aria-hidden="true">
          {open ? '⌄' : '›'}
        </span>
      </button>

      {open && (
        <div className="book-setup">
          <div className="book-chips" role="radiogroup" aria-label="Which period">
            {CHOICES.map((c) => (
              <button key={c.id} type="button" role="radio" aria-checked={choice === c.id} className={`book-chip${choice === c.id ? ' on' : ''}`} onClick={() => setChoice(c.id)}>
                {c.label}
              </button>
            ))}
          </div>
          {choice === 'pickMonth' && (
            <label className="book-month">
              <span>Month</span>
              <input type="month" className="input" value={picked} max={today.slice(0, 7)} onChange={(e) => e.target.value && setPicked(e.target.value)} />
            </label>
          )}
          <p className="book-count" role="status">
            {entries === null
              ? 'Counting…'
              : count === 0
                ? `There are no entries in ${period.shape === 'all' ? 'your journal' : period.label} yet, so there's nothing to put in a book. When you've written a few, come back and make one.`
                : `${period.shape === 'all' ? 'All time' : period.label}: ${plural(count, 'entry', 'entries')}${talks ? ` and ${plural(talks, 'talk', 'talks')}` : ''}.`}
          </p>
          {count > 0 && (
            <button type="button" className="btn-primary book-make" onClick={() => void build()} disabled={state === 'building'}>
              {state === 'building' ? 'Making your book…' : 'Make the book'}
            </button>
          )}
          {state === 'error' && (
            <p className="form-error" role="alert">
              Couldn't make the book just now. Please try again.
            </p>
          )}
        </div>
      )}

      {book && <BookViewer book={book} onClose={() => setBook(null)} />}
    </section>
  );
}

/* ------------------------------------------------ one page ------------------------------------------------ */

function Page({ page, onJump }: { page: BookPage; onJump: (to: number) => void }) {
  return (
    <div className="book-sheet" style={{ width: PAGE_W, height: PAGE_H }}>
      <div className="book-paper" />
      {page.items.map((it, i) => {
        if (it.kind === 'rect')
          return <span key={i} className="book-rect" style={{ left: it.x, top: it.y, width: it.w, height: Math.max(it.h, 0.8), borderRadius: it.r, background: it.fill }} />;
        if (it.kind === 'text')
          return (
            <span key={i} className="book-text" style={{ left: it.x, top: it.y, fontSize: it.size, fontWeight: it.bold ? 700 : 400, color: it.color }}>
              {it.text}
            </span>
          );
        if (it.kind === 'image') return <img key={i} className="book-image" src={it.src} alt="" style={{ left: it.x, top: it.y, width: it.w, height: it.h }} />;
        return <button key={i} type="button" className="book-link" aria-label={`Go to page ${it.toPage + 1}`} style={{ left: it.x, top: it.y, width: it.w, height: it.h }} onClick={() => onJump(it.toPage)} />;
      })}
    </div>
  );
}

/* ------------------------------------------------ the viewer ------------------------------------------------ */

function BookViewer({ book, onClose }: { book: LaidOutBook; onClose: () => void }) {
  const total = book.pages.length;
  const [index, setIndex] = useState(0);
  const [turn, setTurn] = useState<{ to: number; dir: 'next' | 'prev' } | null>(null);
  const [scale, setScale] = useState(1);
  const [saving, setSaving] = useState<'idle' | 'saving' | 'error'>('idle');
  const stage = useRef<HTMLDivElement>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const reduced = useMemo(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false, []);

  // The page is laid out at a fixed size and scaled to fit the screen.
  useEffect(() => {
    const fit = () => {
      const el = stage.current;
      if (!el) return;
      setScale(Math.min(el.clientWidth / PAGE_W, el.clientHeight / PAGE_H));
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  // While the book is open, the page behind doesn't scroll; Escape closes it.
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight') go(index + 1);
      if (e.key === 'ArrowLeft') go(index - 1);
    };
    window.addEventListener('keydown', key);
    return () => {
      document.body.style.overflow = before;
      window.removeEventListener('keydown', key);
    };
  });

  /** Turns to a page with one animation (a contents jump too); ignored while a turn is running. */
  const go = useCallback(
    (to: number) => {
      if (turn || to === index || to < 0 || to >= total) return;
      setTurn({ to, dir: to > index ? 'next' : 'prev' });
    },
    [turn, index, total],
  );
  const finishTurn = () => {
    if (!turn) return;
    setIndex(turn.to);
    setTurn(null);
  };
  // Safety net: the turn always completes, even if an animation event never arrives.
  useEffect(() => {
    if (!turn) return;
    const t = window.setTimeout(finishTurn, TURN_MS + 150);
    return () => window.clearTimeout(t);
  });

  const onDown = (e: ReactPointerEvent) => {
    swipe.current = { x: e.clientX, y: e.clientY };
  };
  const onUp = (e: ReactPointerEvent) => {
    const s = swipe.current;
    swipe.current = null;
    if (!s) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy)) return;
    go(dx < 0 ? index + 1 : index - 1); // right to left: next page; left to right: previous
  };

  async function download() {
    setSaving('saving');
    try {
      const { bookPdf } = await import('../lib/bookLayout');
      const blob = await bookPdf(book);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = book.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setSaving('idle');
    } catch (err) {
      console.error('[Thrive Book] could not make the PDF', err);
      setSaving('error');
    }
  }

  const shown = turn ? turn.to : index;
  const anim = turn ? (reduced ? 'book-fade' : turn.dir === 'next' ? 'book-in-next' : 'book-in-prev') : '';

  return createPortal(
    <div className="book-viewer" role="dialog" aria-modal="true" aria-label={book.title}>
      <div className="book-bar">
        <button type="button" className="btn-secondary btn-small" onClick={onClose}>
          Close
        </button>
        <span className="book-position" aria-live="polite">
          Page {shown + 1} of {total}
        </span>
        <button type="button" className="btn-primary btn-small book-download" onClick={() => void download()} disabled={saving === 'saving'}>
          {saving === 'saving' ? 'Making PDF…' : 'Download'}
        </button>
      </div>
      {saving === 'error' && (
        <p className="form-error book-error" role="alert">
          Couldn't make the PDF just now. Please try again.
        </p>
      )}
      <div className="book-stage" ref={stage} onPointerDown={onDown} onPointerUp={onUp} onPointerCancel={() => (swipe.current = null)}>
        <div className="book-frame" style={{ width: PAGE_W * scale, height: PAGE_H * scale }}>
          <div className="book-scale" style={{ transform: `scale(${scale})` }}>
            <div className="book-layer">
              <Page page={book.pages[index]} onJump={go} />
            </div>
            {turn && (
              <div className={`book-layer book-incoming ${anim} ${turn.dir}`} onAnimationEnd={finishTurn}>
                <Page page={book.pages[turn.to]} onJump={go} />
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="book-arrows">
        <button type="button" className="book-arrow" aria-label="Previous page" onClick={() => go(index - 1)} disabled={index === 0 || !!turn}>
          ‹
        </button>
        <button type="button" className="book-arrow" aria-label="Next page" onClick={() => go(index + 1)} disabled={index === total - 1 || !!turn}>
          ›
        </button>
      </div>
    </div>,
    document.body,
  );
}
