/*
  The three AI features (Ask Thrive, Talk, dictation) need a signed-in account: the server checks the login token on
  every request. Everything else (journaling, Daily Sprout, the Book) works as a guest, with no account.
  This keeps one quiet answer to "am I signed in?" that can be read instantly (a microphone permission has to be
  asked for straight from the tap, so nothing here may be awaited before it), and builds the login header.
*/
import { cloudAvailable, getSession, onSessionChange } from './cloud';

/** true / false once known; null for the first moments after the app opens. */
let signedIn: boolean | null = cloudAvailable() ? null : false;

if (cloudAvailable()) {
  void getSession()
    .then((s) => {
      signedIn = !!s;
    })
    .catch(() => {
      signedIn = false;
    });
  onSessionChange((s) => {
    signedIn = !!s;
  });
}

/** Known to be signed out? (Unknown counts as "go ahead": the server decides, and a 401 shows the same prompt.) */
export const knownSignedOut = () => signedIn === false;

/** The calm note shown in place of an AI feature when there's no account. */
export const signInNote = (feature: string) =>
  cloudAvailable()
    ? `${feature} needs a free Thrive account, which keeps the AI just for you. Log in or create one in Settings, under Account. Journaling, Daily Sprout and the Book all keep working without one.`
    : `${feature} isn’t available here, because accounts aren’t set up for this app. Journaling, Daily Sprout and the Book all work as usual.`;

/** The Authorization header for the current login, or null when signed out. */
export async function loginHeader(): Promise<Record<string, string> | null> {
  try {
    const session = await getSession();
    return session ? { authorization: `Bearer ${session.access_token}` } : null;
  } catch {
    return null;
  }
}
