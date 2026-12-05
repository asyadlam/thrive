import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import PageShell from '../components/PageShell';
import DreamsSection from '../components/DreamsSection';
import HealthSection from '../components/HealthSection';
import { loadSettings } from '../lib/settings';
import { CalendarIcon, LetterIcon, MyLifeIcon } from '../components/icons';
import { formatTime, kindOf, listTalkEntries, talkEntryLabel, todayKey, type Book, type TalkEntry } from '../lib/journal';
import { DREAMS_BASE } from '../lib/book';
import { KindPill } from '../components/EntryKind';

export default function Journal() {
  const date = useMemo(() => todayKey(), []);
  const [talkEntries, setTalkEntries] = useState<(TalkEntry & { book: Book })[]>([]);
  const [{ showHealth, showDreams }] = useState(loadSettings);

  useEffect(() => {
    let active = true;
    // Today's journal pages, plus any page from Dreams & Nightmares that was re-marked as Journal.
    Promise.all([listTalkEntries(date), listTalkEntries(date, 'dreams').catch(() => [])])
      .then(([talks, dreams]) => {
        if (!active) return;
        const all = [
          ...talks.map((t) => ({ ...t, book: 'journal' as Book })),
          ...dreams.filter((d) => kindOf(d, 'dreams') === 'journal').map((d) => ({ ...d, book: 'dreams' as Book })),
        ];
        setTalkEntries(all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
      })
      .catch(() => undefined); // the entry pages themselves explain storage problems
    return () => {
      active = false;
    };
  }, [date]);

  return (
    <PageShell title="Journal" subtitle="A space for your thoughts and reflections." pet>
      <h2 className="section-title">What would help right now?</h2>

      {/* "Need to talk about it", with today's pages inside the same card (like Dreams & Nightmares). */}
      <section className="card journal-talk" aria-labelledby="journal-talk-title">
        <Link to="/journal/talk" className="choice-card journal-talk-head">
          <span className="quick-action-icon talk-icon">
            <MyLifeIcon />
          </span>
          <span className="quick-action-text">
            <strong id="journal-talk-title">Need to talk about it</strong>
            <span>A blank page to write as much as you need.</span>
          </span>
          <span className="quick-action-arrow" aria-hidden="true">›</span>
        </Link>
        {talkEntries.length > 0 && (
          <div className="journal-talk-today">
            <h3 className="journal-talk-label">Written today</h3>
            <ul className="list-index">
              {talkEntries.map((t) => (
                <li key={t.id}>
                  <Link to={`${t.book === 'dreams' ? DREAMS_BASE : '/journal'}/talk/${t.id}`} className="list-link">
                    <span className="list-link-main">
                      <span className="list-link-title">{talkEntryLabel(t)}</span>
                      <span className="list-link-meta kind-meta">
                        {formatTime(t.updatedAt)}
                        <KindPill kind={kindOf(t, t.book)} />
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

      {showDreams && <DreamsSection />}

      <Link to="/journal/look-back" className="card choice-card look-back-card">
        <span className="quick-action-icon look-back-icon">
          <CalendarIcon />
        </span>
        <span className="quick-action-text">
          <strong>Look back</strong>
          <span>See past entries on a calendar.</span>
        </span>
        <span className="quick-action-arrow" aria-hidden="true">›</span>
      </Link>

      <hr className="journal-divider" />

      {showHealth && <HealthSection />}
      <Link to="/journal/time-capsule" className="card choice-card look-back-card time-capsule-card">
        <span className="quick-action-icon look-back-icon">
          <LetterIcon />
        </span>
        <span className="quick-action-text">
          <strong>Time Capsule</strong>
          <span>Write a letter to future me.</span>
        </span>
        <span className="quick-action-arrow" aria-hidden="true">›</span>
      </Link>
    </PageShell>
  );
}
