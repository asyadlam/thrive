import { useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import Welcome from './pages/Welcome';
import ResetPassword from './pages/ResetPassword';
import SharedWishlist from './pages/SharedWishlist';
import { SETTINGS_SYNCED } from './lib/settings';
import { SYNCED_IN } from './lib/autoSync';
import { WELCOME_EVENT, completeGoogleSignIn, finishRecovery, hasGooglePending, needsWelcome, recoveryAtLaunch } from './lib/cloud';
import Layout from './components/Layout';
import Home from './pages/Home';
import Journal from './pages/Journal';
import TalkEntryPage from './pages/TalkEntryPage';
import TalkChatPage from './pages/TalkChatPage';
import LookBackPage from './pages/LookBackPage';
import EntryDetailPage from './pages/EntryDetailPage';
import TimeCapsulePage from './pages/TimeCapsulePage';
import LetterPage from './pages/LetterPage';
import ListPage from './pages/ListPage';
import LessonPage from './pages/LessonPage';
import JourneyPage from './pages/JourneyPage';
import Growth from './pages/Growth';
import { HealthDayPage, HealthDaysPage, MedicationsPage } from './pages/HealthPages';
import { AllDreamsPage, AllListsPage, JourneysPage, PositivesPage } from './pages/FullListPages';
import AffirmationsPage from './pages/AffirmationsPage';
import MyLife from './pages/MyLife';
import DailySprout from './pages/DailySprout';
import Learn from './pages/Learn';
import Settings from './pages/Settings';
import MemoryPage from './pages/MemoryPage';
import FoodMemoryPage from './pages/FoodMemoryPage';
import Help from './pages/Help';
import Privacy from './pages/Privacy';
import Terms from './pages/Terms';

export default function App() {
  // One-time Welcome: only until the person logs in or chooses local-only use on this device.
  const [welcome, setWelcome] = useState(needsWelcome);
  // Coming back from "Continue with Google": wait for the result before showing anything (no flash of Welcome).
  const [returning, setReturning] = useState(() => !recoveryAtLaunch() && hasGooglePending());
  // Opened from a "Forgot password?" email: the reset screen comes first, before Welcome or Home.
  const [recovery, setRecovery] = useState(recoveryAtLaunch);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  useEffect(() => {
    if (!returning) return;
    void completeGoogleSignIn().then((result) => {
      if (result === 'signed-in') setWelcome(false);
      else setWelcome(needsWelcome()); // didn't finish: back to the form it came from, with a plain message
      setReturning(false);
    });
  }, [returning]);
  // Settings that arrived from another device (name, pet, targets…): pages re-read them quietly.
  const [settingsVersion, setSettingsVersion] = useState(0);
  // Changes merged in from another device: the same quiet re-read — but never while I'm typing (it waits until
  // I leave the box, so nothing half-written is lost).
  useEffect(() => {
    let waiting = false;
    const bump = () => {
      const el = document.activeElement as HTMLElement | null;
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
      // Ask Thrive listening or working: try again in a moment.
      if (document.querySelector('.assistant-fab.listening, .assistant-fab.working')) {
        window.setTimeout(bump, 3000);
        return;
      }
      if (!typing) return setSettingsVersion((v) => v + 1);
      if (waiting) return;
      waiting = true;
      el.addEventListener(
        'blur',
        () => {
          waiting = false;
          window.setTimeout(() => setSettingsVersion((v) => v + 1), 300);
        },
        { once: true },
      );
    };
    window.addEventListener(SETTINGS_SYNCED, bump);
    window.addEventListener(SYNCED_IN, bump);
    return () => {
      window.removeEventListener(SETTINGS_SYNCED, bump);
      window.removeEventListener(SYNCED_IN, bump);
    };
  }, []);
  // Log out / Delete account bring the Welcome screen back straight away (local data untouched).
  useEffect(() => {
    const show = () => {
      window.scrollTo(0, 0);
      setWelcome(true);
    };
    window.addEventListener(WELCOME_EVENT, show);
    return () => window.removeEventListener(WELCOME_EVENT, show);
  }, []);
  // A shared wishlist link (/w#…) is for anyone: just the page, never the Welcome screen or the app around it.
  if (pathname === '/w') return <SharedWishlist />;
  if (recovery) {
    return (
      <ResetPassword
        initial={recovery}
        onDone={(signedIn) => {
          finishRecovery();
          setRecovery(null);
          setWelcome(signedIn ? false : needsWelcome());
          window.scrollTo(0, 0);
          navigate('/', { replace: true });
        }}
      />
    );
  }
  if (returning) return <div className="app-returning" aria-busy="true" />;
  if (welcome && (pathname === '/privacy' || pathname === '/terms')) {
    // Opened from the Welcome screen footer or the sign-up checkbox: shown on its own, before any choice is made.
    return (
      <main className="welcome">
        <div className="welcome-inner">{pathname === '/terms' ? <Terms fromWelcome /> : <Privacy fromWelcome />}</div>
      </main>
    );
  }
  if (welcome) {
    return (
      <Welcome
        onDone={() => {
          setWelcome(false);
          navigate('/', { replace: true });
        }}
      />
    );
  }
  return (
    <Routes key={settingsVersion}>
      <Route element={<Layout />}>
        <Route index element={<Home />} />
        <Route path="journal" element={<Journal />} />
        {/* quick entries are made on Daily Sprout now */}
        <Route path="journal/quick" element={<Navigate to="/sprout" replace />} />
        <Route path="journal/talk/:id?" element={<TalkEntryPage />} />
        <Route path="journal/chat/:id?" element={<TalkChatPage />} />
        <Route path="journal/look-back" element={<LookBackPage />} />
        <Route path="journal/entry/:id" element={<EntryDetailPage />} />
        <Route path="journal/dreams" element={<AllDreamsPage />} />
        <Route path="journal/dreams/talk/:id?" element={<TalkEntryPage />} />
        <Route path="journal/dreams/chat/:id?" element={<TalkChatPage />} />
        <Route path="journal/dreams/look-back" element={<Navigate to="/journal/look-back" replace />} />
        <Route path="journal/dreams/entry/:id" element={<EntryDetailPage />} />
        <Route path="journal/health" element={<HealthDaysPage />} />
        <Route path="journal/health/day/:date" element={<HealthDayPage />} />
        <Route path="journal/health/medications" element={<MedicationsPage />} />
        <Route path="journal/time-capsule" element={<TimeCapsulePage />} />
        <Route path="journal/time-capsule/:id" element={<LetterPage />} />
        <Route path="growth" element={<Growth />} />
        <Route path="growth/positives" element={<PositivesPage />} />
        <Route path="affirmations" element={<AffirmationsPage />} />
        {/* goals and habit swaps now live inside journeys */}
        <Route path="growth/goals" element={<Navigate to="/growth" replace />} />
        <Route path="growth/habits" element={<Navigate to="/growth" replace />} />
        {/* old addresses from before goals/habits moved to Growth and affirmations moved to Home */}
        <Route path="growth/affirmations" element={<Navigate to="/affirmations" replace />} />
        <Route path="growth/journeys" element={<JourneysPage />} />
        <Route path="growth/journeys/:id" element={<JourneyPage />} />
        <Route path="my-life" element={<MyLife />} />
        <Route path="my-life/goals" element={<Navigate to="/growth" replace />} />
        <Route path="my-life/habits" element={<Navigate to="/growth" replace />} />
        <Route path="my-life/lists" element={<AllListsPage />} />
        <Route path="my-life/lists/:id" element={<ListPage />} />
        <Route path="sprout" element={<DailySprout />} />
        <Route path="sprout/:date" element={<DailySprout />} />
        <Route path="learn" element={<Learn />} />
        <Route path="learn/:id" element={<LessonPage />} />
        <Route path="settings" element={<Settings />} />
        <Route path="settings/memory" element={<MemoryPage />} />
        <Route path="settings/food-memory" element={<FoodMemoryPage />} />
        <Route path="help" element={<Help />} />
        <Route path="privacy" element={<Privacy />} />
        <Route path="terms" element={<Terms />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
