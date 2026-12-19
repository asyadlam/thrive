import PageShell from '../components/PageShell';
import { CONTACT_EMAIL, LEGAL_EFFECTIVE_DATE, MIN_AGE } from '../lib/legal';

/**
 * /privacy: a plain-words privacy page. Reachable from the Welcome screen footer (shown on its own, before any
 * choice is made), from the bottom of Settings (inside the app), and from the sign-up checkbox.
 * Keep it true to the code: if a service or a piece of data is added to the app, this page changes in the same commit.
 */
export default function Privacy({ fromWelcome = false }: { fromWelcome?: boolean }) {
  return (
    <PageShell title="Privacy" subtitle="What happens with your Thrive, in plain words." back={fromWelcome ? { to: '/', label: 'Back' } : { to: '/settings', label: 'Settings' }}>
      <div className="card privacy-card">
        <p className="legal-date">Effective {LEGAL_EFFECTIVE_DATE}</p>
        <section>
          <h2>Your journal</h2>
          <p>Your journal lives on your device. Thrive works fully without an account, and in that mode nothing you write leaves your device.</p>
        </section>
        <section>
          <h2>Accounts</h2>
          <p>
            If you create an account, we keep your email address (and, if you use Google sign-in, the name and photo Google shares with the
            sign-in service) so you can log in. Accounts and sign-in are run by Supabase, which also sends the confirmation and password
            reset emails.
          </p>
        </section>
        <section>
          <h2>Information you choose to add</h2>
          <p>
            Thrive has places for things about you and your day, all optional: your name, birthday, birth year, blood type, height and
            weight, a few words about yourself, measurements, and what you log in Daily Sprout such as foods, medications, steps, water and
            mood. Nobody has to fill any of it in. It is stored on your device, and it goes into your cloud backup if you choose to back up.
          </p>
        </section>
        <section>
          <h2>Cloud backup</h2>
          <p>
            If you back up, one copy of your journal is stored in Thrive's Supabase database, and only your account can read it. It is never
            sold or used for ads. Supabase also keeps its own short-term backups of its database.
          </p>
        </section>
        <section>
          <h2>AI features</h2>
          <p>
            Talk about this, Ask Thrive, food estimates and dictation are optional, and they need you to be logged in. Only when you use one,
            the words or audio for it are sent to our AI providers: OpenAI (Talk, Ask Thrive, estimates) and Groq (turning dictation audio
            into text). Ask Thrive also sends that day's foods, to-dos, mood, intention and medication names so it can put what you say in
            the right place. Your companion's memory notes go into a talk only if you turned memory on. Thrive does not store any of this on
            its servers. These providers have their own rules about how long they keep what they receive.
          </p>
        </section>
        <section>
          <h2>Hosting and limits</h2>
          <p>
            Thrive runs on Vercel, which keeps standard server logs (the time, the result, never your journal text). To stop any one person
            from using the AI features too many times a day, a small counter service called Upstash keeps a count tied to your account, or to
            a scrambled form of your network address, for about a day.
          </p>
        </section>
        <section>
          <h2>No tracking</h2>
          <p>No ads, no analytics, no tracking, and no cookies beyond staying logged in.</p>
        </section>
        <section>
          <h2>Deleting</h2>
          <p>
            In Settings → Account → Delete account, you can remove your login and your cloud backup, and you can also choose to clear the
            journal on your device. Supabase's own short-term backups clear out on their normal schedule. If you only delete the account,
            the copy on your device stays.
          </p>
        </section>
        <section>
          <h2>Who it's for</h2>
          <p>Thrive accounts are for people {MIN_AGE} and over.</p>
        </section>
        <section>
          <h2>Questions</h2>
          <p>
            <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
          </p>
        </section>
      </div>
    </PageShell>
  );
}
