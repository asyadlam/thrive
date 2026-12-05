import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import EmptyState from './EmptyState';
import { useSectionAnchor } from './ListPreview';
import { DREAMS_BASE } from '../lib/book';
import { formatShortDay, formatTime, kindOf, listAllEntries, talkEntryLabel, todayKey, type Book, type JournalEntry } from '../lib/journal';
import { MoonIcon } from './icons';
import { KindPill } from './EntryKind';

type Dream = JournalEntry & { book: Book };

/** Newest first: by the day it was written, then by time. */
const newest = (a: Dream, b: Dream) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt);

/**
 * Dreams & Nightmares. On the Journal tab: one card like "Need to talk about it" (tap it to write a dream), with
 * today's dreams inside it when there are any. On its own page (full): every dream, newest first.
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

  const link = (d: Dream) => `${d.book === 'dreams' ? DREAMS_BASE : '/journal'}/${d.type === 'talk' ? 'talk' : 'entry'}/${d.id}`;

  if (!full) {
    // The Journal tab: the card itself is the way to write a dream; today's dreams sit inside it, if there are any.
    const today = todayKey();
    const todays = (dreams ?? []).filter((d) => d.date === today);
    return (
      <section className="card journal-talk dreams-card" aria-labelledby="dreams-heading" ref={sectionRef}>
        <Link to={`${DREAMS_BASE}/talk`} className="choice-card journal-talk-head">
          <span className="quick-action-icon dreams-icon">
            <MoonIcon />
          </span>
          <span className="quick-action-text">
            <strong id="dreams-heading">Dreams &amp; Nightmares</strong>
            <span>What your nights bring you.</span>
          </span>
          <span className="quick-action-arrow" aria-hidden="true">›</span>
        </Link>
        {failed && (
          <p className="form-error journal-talk-today" role="alert">
            Couldn't read your dreams on this device.
          </p>
        )}
        {todays.length > 0 && (
          <div className="journal-talk-today">
            <h3 className="journal-talk-label">Written today</h3>
            <ul className="list-index">
              {todays.map((d) => (
                <li key={d.id}>
                  <Link to={link(d)} className="list-link">
                    <span className="list-link-main">
                      <span className="list-link-title">{d.type === 'talk' ? talkEntryLabel(d) : 'Quick entry'}</span>
                      <span className="list-link-meta kind-meta">
                        {formatTime(d.updatedAt)}
                        <KindPill kind={kindOf(d, d.book)} />
                      </span>
                    </span>
                    <span className="quick-action-arrow" aria-hidden="true">›</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="dreams" aria-labelledby="dreams-heading" ref={sectionRef}>
      <div className="goals-header">
        <h2 id="dreams-heading" className="sr-only">
          Dreams &amp; Nightmares
        </h2>
        <Link to={`${DREAMS_BASE}/talk`} className="btn-secondary btn-small">
          + Write a dream
        </Link>
      </div>

      {failed && (
        <p className="form-error" role="alert">
          Couldn't read your dreams on this device.
        </p>
      )}
      {dreams && dreams.length === 0 && <EmptyState>Nothing here yet. When a dream stays with you, write it down here.</EmptyState>}
      {dreams && dreams.length > 0 && (
        <ul className="list-index">
          {dreams.map((d) => (
            <li key={d.id}>
              <Link to={link(d)} className="list-link">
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
    </section>
  );
}
