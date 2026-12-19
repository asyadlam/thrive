import { Link } from 'react-router-dom';
import PageShell from '../components/PageShell';
import { CONTACT_EMAIL, LEGAL_EFFECTIVE_DATE, MIN_AGE } from '../lib/legal';

/** /terms: the short, plain-words rules for using Thrive. Reachable next to the Privacy link and from the sign-up checkbox. */
export default function Terms({ fromWelcome = false }: { fromWelcome?: boolean }) {
  return (
    <PageShell title="Terms" subtitle="The few ground rules, in plain words." back={fromWelcome ? { to: '/', label: 'Back' } : { to: '/settings', label: 'Settings' }}>
      <div className="card privacy-card">
        <p className="legal-date">Effective {LEGAL_EFFECTIVE_DATE}</p>
        <section>
          <h2>A journal, not a medical or crisis service</h2>
          <p>
            Thrive is a journal, not a medical or crisis service. It cannot diagnose, treat or give medical, mental health or emergency advice,
            and the lessons and companion replies are general encouragement only. If you are in danger or thinking about hurting yourself, use
            the Get Help button at the top of the app, or call your local emergency number.
          </p>
        </section>
        <section>
          <h2>Who can have an account</h2>
          <p>
            Accounts are for people {MIN_AGE} and over. By creating an account you are telling us you are {MIN_AGE} or older. Using Thrive on your
            device without an account is optional and needs nothing from you.
          </p>
        </section>
        <section>
          <h2>Your words are yours</h2>
          <p>
            What you write stays yours. We do not claim any rights to it. We only handle it as the{' '}
            <Link to="/privacy">Privacy page</Link> describes, to run the features you choose to use.
          </p>
        </section>
        <section>
          <h2>AI features can be wrong</h2>
          <p>
            Replies, food estimates and the way Ask Thrive places what you say come from AI and can be mistaken. Please check them, and never
            rely on them for medical decisions, such as calories for a medical diet or medication timing. Your doctor or pharmacist knows better.
          </p>
        </section>
        <section>
          <h2>Using Thrive well</h2>
          <p>
            Please don't try to break, overload or misuse Thrive or its AI features, and don't use another person's account. We may limit or
            pause features, or an account, to protect the app and the people using it.
          </p>
        </section>
        <section>
          <h2>Your account</h2>
          <p>You can delete your account at any time in Settings → Account. Keep a downloaded backup if you want a copy of your journal.</p>
        </section>
        <section>
          <h2>Changes and availability</h2>
          <p>
            Thrive is provided as it is, and features may change, pause or stop (for example when an AI service is resting). We may update these
            terms, and the date above will change when we do. To the fullest extent the law allows, we are not responsible for losses that come
            from using or not being able to use Thrive, so please keep your own backup of anything important.
          </p>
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
