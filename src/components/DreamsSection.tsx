import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import EmptyState from './EmptyState';
import { SeeMore, useSectionAnchor } from './ListPreview';
import { DREAMS_BASE } from '../lib/book';
import { formatShortDay, kindOf, listAllEntries, talkEntryLabel, type Book, type JournalEntry } from '../lib/journal';
import { KindPill } from './EntryKind';

type Dream = JournalEntry & { book: Book };

/** Newest first: by the day it was written, then by time. */
const newest = (a: Dream, b: Dream) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt);

/**
 * Dreams & Nightmares on the Journal tab: dream entries (stored apart from journal entries) and a way to write one.
 * Each opens the same writing page as a journal page, with the same opt-in "Talk about this".
 */
export default function DreamsSection({ full = false }: { full?: boolean }) {
  const [dreams, setDreams] = useState<Dream[] | null>(null);
  const [failed, setFailed] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  useSectionAnchor('dreams', sectionRef);

  useEffect(() => {
    let active = true;
    // Every entry marked Dream or Nightmare: from here, and journal pages re-marked as one. (A dream re-marked
    // as Journal shows in the journal instead.)
    Promise.all([listAllEntries('dreams'), listAllEntries()])
      .then(([dreamStore, journal]) => {
        if (!active) return;
        const all: Dream[] = [
          ...dreamStore.filter((e) => kindOf(e, 'dreams') !== 'journal').map((e) => ({ ...e, book: 'dreams' as Book })),
          ...journal.filter((e) => e.type === 'talk' && kindOf(e, 'journal') !== 'journal').map((e) => ({ ...e, book: 'journal' as Book })),
        ];
        setDreams(all.sort(newest));
      })
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
  }, []);

  return (
    <section className="dreams" aria-labelledby="dreams-heading" ref={sectionRef}>
      <div className="goals-header">
        <h2 id="dreams-heading" className={full ? 'sr-only' : 'section-title'}>
          Dreams &amp; Nightmares
        </h2>
        <Link to={`${DREAMS_BASE}/talk`} className="btn-secondary btn-small">
          + Write a dream
        </Link>
      </div>
      {!full && <p className="hint habits-hint">What your nights bring you.</p>}

      {failed && (
        <p className="form-error" role="alert">
          Couldn't read your dreams on this device.
        </p>
      )}
      {dreams && dreams.length === 0 && <EmptyState>Nothing here yet. When a dream stays with you, write it down here.</EmptyState>}
      {dreams && dreams.length > 0 && (
        <ul className="list-index">
          {(full ? dreams : dreams.slice(0, 1)).map((d) => ( // on the Journal tab: just the latest
            <li key={d.id}>
              <Link
                to={`${d.book === 'dreams' ? DREAMS_BASE : '/journal'}/${d.type === 'talk' ? 'talk' : 'entry'}/${d.id}`}
                className="list-link"
              >
                <span className="list-link-main">
                  <span className="list-link-title">{d.type === 'talk' ? talkEntryLabel(d) : 'Quick entry'}</span>
                  <span className="list-link-meta kind-meta">
                    {formatShortDay(d.date)}
                    <KindPill kind={kindOf(d, d.book)} />
                  </span>
                </span>
                <span className="quick-action-arrow" aria-hidden="true">›</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {!full && dreams && dreams.length > 1 && (
        <SeeMore to={DREAMS_BASE} label={`See all ${dreams.length}`} a11yLabel="See all your dreams" />
      )}
    </section>
  );
}
