/*
  The microphone: the one and only place Thrive asks for it. Every recording feature (Ask Thrive, dictation in
  journal fields, the Talk mic) calls openMicrophone() straight from the tap that starts a recording, and
  closeMicrophone() the moment that recording stops.

  On purpose, and for iPhone in particular:
  - Nothing asks on page load or navigation, and nothing probes: no Permissions API (navigator.permissions.query is
    unsupported for the microphone on iOS Safari and can multiply prompts), no enumerateDevices, no test streams.
    iOS decides whether to show its prompt when getUserMedia is called from the tap; within one launch it asks once.
  - Two quick taps never make two requests: a request already on its way is shared.
  - Tracks are stopped right away when a recording ends, so the mic is fully let go (untidy cleanup is a known
    cause of iOS asking again).
  - What this can't change: a home screen web app on iOS doesn't keep the permission across a full close of the
    app, so the first recording after a fresh launch may still show one prompt. Never more than that one.
*/

export type MicProblem = 'denied' | 'unavailable' | 'failed';

/** Why the microphone couldn't be opened. */
export class MicError extends Error {
  constructor(readonly problem: MicProblem) {
    super(problem);
  }
}

let opening: Promise<MediaStream> | null = null;
/** The calm explanation of a microphone that's switched off is given once a session; after that, a short reminder. */
let explainedDenied = false;

/** The microphone, from the user's tap. Throws a MicError if it can't be opened. */
export function openMicrophone(): Promise<MediaStream> {
  if (opening) return opening;
  const devices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!devices?.getUserMedia) return Promise.reject(new MicError('unavailable'));
  opening = devices
    .getUserMedia({ audio: true })
    .catch((e: unknown) => {
      const name = (e as { name?: string } | null)?.name ?? '';
      if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') throw new MicError('denied');
      if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') throw new MicError('unavailable');
      throw new MicError('failed');
    })
    .finally(() => {
      opening = null;
    });
  return opening;
}

/** Lets the microphone go completely: every track stopped, now. Safe to call twice, or with nothing. */
export function closeMicrophone(stream: MediaStream | null | undefined): void {
  stream?.getTracks().forEach((t) => {
    try {
      t.stop();
    } catch {
      /* already stopped */
    }
  });
}

/** What to say when the microphone couldn't be opened ("Couldn't do" style, calm, typing always still works). */
export function micMessage(e: unknown): string {
  const problem: MicProblem = e instanceof MicError ? e.problem : 'failed';
  if (problem === 'denied') {
    if (explainedDenied) return 'Couldn’t listen, because the microphone is still off for Thrive. Typing still works.';
    explainedDenied = true;
    return 'Couldn’t listen, because the microphone is off for Thrive. To turn it on, open your phone’s Settings, then Safari › Microphone, and choose Ask or Allow. Typing still works.';
  }
  if (problem === 'unavailable') return 'Couldn’t find a microphone to listen with. Typing still works.';
  return 'Couldn’t start the microphone this time. Please try again, or type instead.';
}
