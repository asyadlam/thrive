import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { bookMaterial, bookPeriod, loadBookContent, saveBookContent, type BookContent, type BookMaterial, type PeriodChoice } from '../lib/bookData';
import { todayKey } from '../lib/journal';
import { loadSettings } from '../lib/settings';
import { PET_ART } from './PetCompanion';
import type { BookPage, LaidOutBook } from '../lib/bookLayout';

/*
  "Make my book" on Look back: pick a period, tick what goes in (journal entries, quick entries, dreams and
  nightmares, a health journey summary), then flip through a little book made from it and download it as a PDF.
  All on this device, no AI.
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
  const [material, setMaterial] = useState<BookMaterial | null>(null);
  const [content, setContent] = useState<BookContent>(() => loadBookContent());
  const [state, setState] = useState<'idle' | 'building' | 'error'>('idle');
  const [book, setBook] = useState<LaidOutBook | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setMaterial(null);
    bookMaterial(period)
      .then((m) => active && setMaterial(m))
      .catch(() => active && setMaterial({ journal: [], quick: [], dreams: [], healthDays: [] }));
    return () => {
      active = false;
    };
  }, [open, period]);

  // How many of each the period has; an option with none can't be ticked (and doesn't count as ticked).
  const counts = { journal: material?.journal.length ?? 0, quick: material?.quick.length ?? 0, dreams: material?.dreams.length ?? 0, health: material?.healthDays.length ?? 0 };
  const ticked = (k: keyof BookContent) => content[k] && counts[k] > 0;
  const anyTicked = ticked('journal') || ticked('quick') || ticked('dreams') || ticked('health');
  const toggle = (k: keyof BookContent) => {
    const next = { ...content, [k]: !ticked(k) };
    setContent(next);
    saveBookContent(next);
  };

  async function build() {
    if (!material || !anyTicked) return;
    setState('building');
    try {
      const { layoutBook } = await import('../lib/bookLayout');
      const settings = loadSettings();
      const pet = settings.companion !== 'none' ? { src: PET_ART[settings.companion].pickerImage, label: settings.petName.trim() || PET_ART[settings.companion].label } : null;
      setBook(
        await layoutBook({
          period,
          journal: ticked('journal') ? material.journal : [],
          quick: ticked('quick') ? material.quick : [],
          dreams: ticked('dreams') ? material.dreams : [],
          health: ticked('health') ? { days: material.healthDays, calorieTarget: settings.calorieTarget } : null,
          userName: settings.userName,
          pet,
          today,
        }),
      );
      setState('idle');
    } catch (err) {
      console.error('[Thrive Book] could not make the book', err);
      setState('error');
    }
  }

  const nothing = material !== null && !counts.journal && !counts.quick && !counts.dreams && !counts.health;
  const options: { key: keyof BookContent; label: string; sub?: string }[] = [
    { key: 'journal', label: `Journal entries (${counts.journal})` },
    { key: 'quick', label: `Quick entries (${counts.quick})` },
    { key: 'dreams', label: `Dreams and nightmares (${counts.dreams})` },
    { key: 'health', label: 'Health journey summary', sub: `A page of your numbers and a calories curve · ${counts.health} ${counts.health === 1 ? 'day' : 'days'} logged` },
  ];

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
          {(material === null || nothing) && (
            <p className="book-count" role="status">
              {material === null
                ? 'Counting…'
                : `There's nothing from ${period.shape === 'all' ? 'your Thrive' : period.label} to put in a book yet. When you've written a few entries, come back and make one.`}
            </p>
          )}
          {material !== null && !nothing && (
            <>
              <fieldset className="book-content">
                <legend>What goes in your book</legend>
                {options.map((o) => (
                  <label key={o.key} className={`book-option${counts[o.key] === 0 ? ' empty' : ''}`}>
                    <input type="checkbox" checked={ticked(o.key)} disabled={counts[o.key] === 0} onChange={() => toggle(o.key)} />
                    <span>
                      <span className="book-option-label">{o.label}</span>
                      {o.sub && <span className="book-option-sub">{o.sub}</span>}
                    </span>
                  </label>
                ))}
              </fieldset>
              {!anyTicked && <p className="book-pick-one">Pick at least one thing to include.</p>}
              <button type="button" className="btn-primary book-make" onClick={() => void build()} disabled={state === 'building' || !anyTicked}>
                {state === 'building' ? 'Making your book…' : 'Make the book'}
              </button>
            </>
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
    <div className="book-sheet" style={{ width: PAGE_W, height: PAGE_H, background: page.bg }}>
      {page.items.map((it, i) => {
        if (it.kind === 'rect')
          return <span key={i} className="book-rect" style={{ left: it.x, top: it.y, width: it.w, height: Math.max(it.h, 0.8), borderRadius: it.r, background: it.fill, opacity: it.opacity }} />;
        if (it.kind === 'text')
          return (
            <span key={i} className="book-text" style={{ left: it.x, top: it.y, fontSize: it.size, fontWeight: it.bold ? 700 : 400, color: it.color }}>
              {it.text}
            </span>
          );
        if (it.kind === 'line') {
          // All the lines of a page share one drawing, at the place of the first (so later dots sit on top).
          if (page.items.findIndex((o) => o.kind === 'line') !== i) return null;
          return (
            <svg key={i} className="book-lines" width={PAGE_W} height={PAGE_H} viewBox={`0 0 ${PAGE_W} ${PAGE_H}`} aria-hidden="true">
              {page.items.map((l, j) =>
                l.kind === 'line' ? (
                  <line key={j} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} stroke={l.color} strokeWidth={l.width} strokeLinecap={l.dash ? 'butt' : 'round'} strokeDasharray={l.dash?.join(' ')} />
                ) : null,
              )}
            </svg>
          );
        }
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
