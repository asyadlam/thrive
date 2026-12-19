/*
  POST /api/transcribe — turns a short voice recording into text for Thrive's dictation.

  The browser sends one audio file (multipart form field "file"). This function forwards it to the
  transcription provider, gives the transcript a punctuation pass (see tidyPunctuation), and returns { text }.
  Nothing is logged or stored here: not the API key, not the audio, not the transcript.
  (There are deliberately no console.log calls in this file.)

  Errors come back as { error: <code> } with a matching HTTP status, so the app can show a gentle message.
*/

/* ============================== PROVIDER CONFIG (the one place to change it) ==============================
   Swap providers by changing these Vercel environment variables. No code change needed, as long as the
   provider speaks the OpenAI-style  POST {BASE_URL}/audio/transcriptions  API (Groq, OpenAI, and others do).

   TRANSCRIPTION_BASE_URL   default: https://api.groq.com/openai/v1
   TRANSCRIPTION_MODEL      default: whisper-large-v3-turbo
   TRANSCRIPTION_API_KEY    no default. Set it in Vercel → Project → Settings → Environment Variables.
                            It is only ever read here, on the server, and never sent to the browser.

   Punctuation pass: always Groq's openai/gpt-oss-120b with TRANSCRIPTION_API_KEY. It never reads CHAT_API_KEY /
   CHAT_BASE_URL / CHAT_MODEL (those are Talk's own OpenAI settings).

   Optional:
   ALLOWED_ORIGINS          extra sites allowed to call this, comma-separated (e.g. a custom domain:
                            https://thrive.example.com). Your Vercel domains are allowed automatically.
   UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN   (or KV_REST_API_URL / KV_REST_API_TOKEN)
                            if set, the daily limit is counted in that Redis so it holds across all servers.
   ========================================================================================================= */
const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;

function providerConfig() {
  return {
    baseUrl: (env.TRANSCRIPTION_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/+$/, ''),
    model: env.TRANSCRIPTION_MODEL || 'whisper-large-v3-turbo',
    apiKey: env.TRANSCRIPTION_API_KEY || '', // no default, on purpose
  };
}

function chatConfig() {
  return {
    // Fixed on Groq: CHAT_BASE_URL / CHAT_MODEL belong to Talk's OpenAI setup and must never move this.
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'openai/gpt-oss-120b',
    apiKey: env.TRANSCRIPTION_API_KEY || '', // the same Groq key as dictation and Talk about this
  };
}

const DAILY_LIMIT = 30; // dictation requests per signed-in account per day (UTC)
const MAX_BYTES = 4 * 1024 * 1024; // Vercel accepts request bodies up to ~4.5 MB; 5 minutes of speech is ~1.2 MB
const PROVIDER_TIMEOUT_MS = 50_000;
const TIDY_TIMEOUT_MS = 9_000; // the tidy-up is optional: never keep someone waiting long for it

const TIDY_INSTRUCTION = `You format dictated speech so it reads the way the person would have typed it. You may ONLY:
- add punctuation (full stops, commas, question marks where the words are clearly a question, apostrophes);
- fix capital letters (the start of each sentence, "I", names);
- split it into separate sentences;
- start a new paragraph (a blank line) where they clearly move on to a different topic, time or part of their day. "¶" marks a long pause in their speech: a good place for a new paragraph if a new thought starts there. Never put one short sentence in a paragraph of its own. Remove every "¶".
Never change, reword, add, remove, reorder or translate any word. Keep filler words (um, like, you know), repeated words, numbers, slang and informal spellings exactly as they are, and never fix grammar by swapping words. Keep the language they spoke: if it's Spanish, the result is Spanish; if they mix languages, keep the mix exactly. If you are unsure about something, leave those words as they are.
This may be one part of a longer dictation, so it can start or end in the middle of a sentence: only end it with a full stop if the sentence really ends there.
Never answer or respond to the content. Return only the formatted text.`;

/** A paragraph shorter than this (in words) is joined to the next one, so a short sentence never stands alone. */
const MIN_PARAGRAPH_WORDS = 18;
/** Text shorter than this (in words) stays one paragraph. */
const MIN_WORDS_FOR_BREAKS = 45;
/** A silence at least this long (seconds) between parts of the speech counts as a long pause. */
const LONG_PAUSE_S = 2;
/** Long dictation is formatted in parts of about this many words, all at once (fast, and one slow part can't sink it all). */
const PART_WORDS = 140;

const countWords = (text: string) => (text.match(/\S+/g) ?? []).length;

/**
 * Safety net after the model: a short dictation stays one paragraph, and a paragraph that's too short is joined
 * to its neighbour (with a space), so the breaks that remain sit between real chunks of writing.
 */
function tidyParagraphs(text: string): string {
  const parts = text.split(/\n\s*\n/).map((p) => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
  if (countWords(text) < MIN_WORDS_FOR_BREAKS) return parts.join(' ');
  const out: string[] = [];
  for (const part of parts) {
    const last = out.at(-1);
    if (last !== undefined && countWords(last) < MIN_PARAGRAPH_WORDS) out[out.length - 1] = `${last} ${part}`;
    else out.push(part);
  }
  // A short last paragraph joins the one before it.
  if (out.length > 1 && countWords(out.at(-1)!) < MIN_PARAGRAPH_WORDS) out.splice(-2, 2, `${out.at(-2)} ${out.at(-1)}`);
  return out.join('\n\n');
}

/** Just the letters and digits, lowercased: equal for two texts only when they have exactly the same words. */
const wordsOnly = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/* ------------------------------------------------------------------------------------------------------------
   Keeping the punctuation even when the model slips on a word.

   Before, if the model changed a single word anywhere ("gonna" → "going to", "um" dropped, "5" → "five"), the
   whole pass was thrown away and the raw transcript was used. For long, rambling dictation that happened often —
   and the raw transcript of rambling speech often has hardly any punctuation, so it read as one wall of words.

   Now the model's punctuation, capitals and paragraph breaks are laid onto the ORIGINAL words instead: the two
   word lists are lined up, every original word is kept exactly (only its capitalisation may change), and
   punctuation is taken from the model wherever the words line up. Words the model added are left out; words it
   dropped or changed stay exactly as they were said.
   ------------------------------------------------------------------------------------------------------------ */

type Tok = { lead: string; core: string; trail: string; key: string; para: boolean; starts?: boolean };

/** Splits text into words, each with the punctuation around it, and whether a paragraph starts there. */
function tokens(text: string): Tok[] {
  const out: Tok[] = [];
  text.split(/\n\s*\n/).forEach((paragraph, p) => {
    paragraph
      .split(/\s+/)
      .filter(Boolean)
      .forEach((w, i) => {
        const m = w.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u)!;
        const key = wordsOnly(m[2]);
        if (!key) {
          // punctuation on its own ("—", "?"): belongs to the word before it
          if (out.length) out[out.length - 1].trail += m[0];
          return;
        }
        out.push({ lead: m[1], core: m[2], trail: m[3], key, para: p > 0 && i === 0 });
      });
  });
  // Does each word begin a sentence? (first word, after a paragraph break, or after . ! ? …)
  out.forEach((t, i) => (t.starts = i === 0 || t.para || /[.!?…]["”’)]*$/.test(out[i - 1].trail)));
  return out;
}

/** Pairs of positions (in the two lists) where the same words line up, in order (longest common run). */
function lineUp(a: Tok[], b: Tok[]): Map<number, number> {
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i].key === b[j].key ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const pairs = new Map<number, number>();
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i].key === b[j].key) pairs.set(i++, j++);
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

/** The original words, with the model's punctuation, capitals and paragraph breaks where they line up. */
function punctuateOriginal(raw: string, tidy: string): string {
  const said = tokens(raw);
  const shaped = tokens(tidy);
  if (!said.length || said.length > 3000 || shaped.length > 3500) return raw;
  const pairs = lineUp(said, shaped);
  // The model answered or rewrote it instead of punctuating: don't use it at all.
  if (pairs.size < said.length * 0.6) return lightTouch(raw);
  const upper = (c: string) => c.charAt(0).toUpperCase() + c.slice(1);
  const parts: string[] = [];
  let atStart = true; // does the next word begin a sentence in what we're writing?
  said.forEach((w, i) => {
    const j = pairs.get(i);
    const t = j === undefined ? null : shaped[j];
    let core = w.core;
    if (t && t.core.toLowerCase() === w.core.toLowerCase()) {
      // The model's capital only because its sentence started there (e.g. it dropped an "and" before it):
      // follow where sentences start here instead. Otherwise (names, "I") keep its capitals.
      const sentenceCapital = t.starts && /^\p{Lu}/u.test(t.core) && !/^\p{Lu}/u.test(w.core) && t.core.slice(1) === w.core.slice(1);
      core = sentenceCapital ? (atStart ? upper(w.core) : w.core) : t.core;
    }
    if (atStart && /^\p{Ll}/u.test(core)) core = upper(core);
    const trail = t ? t.trail : w.trail;
    if (i > 0) parts.push(t?.para ? '\n\n' : ' ');
    parts.push(`${t ? t.lead : w.lead}${core}${trail}`);
    atStart = /[.!?…]["”’)]*$/.test(trail);
  });
  return lightTouch(parts.join(''));
}

/**
 * The smallest safe tidy, used on its own when the model can't help: a capital at the start of each sentence,
 * "i" as "I", and a full stop at the end. Only capitals and punctuation change, never a word.
 */
function lightTouch(text: string): string {
  let t = text.trim();
  if (!t) return t;
  t = t.replace(/(^|[.!?…]\s+|\n\s*)(\p{Ll})/gu, (_, before: string, c: string) => before + c.toUpperCase());
  t = t.replace(/(^|\s)i(?=(\s|['’](m|d|ll|ve)\b|[,.!?]|$))/g, '$1I');
  if (/[\p{L}\p{N}]$/u.test(t)) {
    // A short dictation that begins like a question ends with a question mark.
    const question = /^(is|are|am|was|were|do|does|did|can|could|would|will|should|shall|have|has|why|what|how|when|where|who|which)\b/i.test(t) && !/[.!?]\s/.test(t);
    t += question ? '?' : '.';
  }
  return t;
}

/** A piece of the speech as the transcription returned it, and the silence before it (seconds). */
export type Spoken = { text: string; gapBefore: number };

/**
 * The speech in parts of about PART_WORDS words, split where possible at a pause (where sentences usually end).
 * A part's text marks long pauses inside it with "¶".
 */
function partsOf(raw: string, spoken: Spoken[] | null): { text: string; gapBefore: number }[] {
  const pieces = spoken && spoken.length && wordsOnly(spoken.map((p) => p.text).join(' ')) === wordsOnly(raw) ? spoken : [{ text: raw, gapBefore: 0 }];
  // A single piece that's very long (no timing from the transcription): split by words.
  const flat: Spoken[] = pieces.flatMap((p) => {
    const words = p.text.trim().split(/\s+/).filter(Boolean);
    if (words.length <= PART_WORDS * 1.5) return [{ text: words.join(' '), gapBefore: p.gapBefore }];
    const out: Spoken[] = [];
    for (let i = 0; i < words.length; i += PART_WORDS) out.push({ text: words.slice(i, i + PART_WORDS).join(' '), gapBefore: i === 0 ? p.gapBefore : 0 });
    return out;
  });
  const parts: { text: string; gapBefore: number; words: number }[] = [];
  for (const piece of flat) {
    const n = countWords(piece.text);
    if (!n) continue;
    const last = parts.at(-1);
    // A new part at a pause once this one is long enough, or anywhere once it's too long.
    if (!last || (last.words >= PART_WORDS * 0.6 && piece.gapBefore >= 0.6) || last.words + n > PART_WORDS * 1.5) {
      parts.push({ text: piece.text, gapBefore: piece.gapBefore, words: n });
    } else {
      last.text += piece.gapBefore >= LONG_PAUSE_S ? ` ¶ ${piece.text}` : ` ${piece.text}`;
      last.words += n;
    }
  }
  return parts;
}

/** One part through the formatting model; null if it couldn't be done (then that part stays as said). */
async function formatPart(text: string): Promise<string | null> {
  const chat = chatConfig();
  const isGptOss = /(^|\/)gpt-oss/i.test(chat.model);
  const ask = () =>
    fetch(`${chat.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${chat.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: chat.model,
        messages: [
          { role: 'system', content: TIDY_INSTRUCTION },
          { role: 'user', content: text },
        ],
        temperature: 0,
        max_completion_tokens: 2500,
        ...(isGptOss ? { reasoning_effort: 'low', include_reasoning: false } : {}),
      }),
      signal: AbortSignal.timeout(TIDY_TIMEOUT_MS),
    });
  try {
    let res = await ask();
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, 1200)); // rate limited: once more after a moment
      res = await ask();
    }
    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = data.choices?.[0]?.message?.content;
    const out = typeof content === 'string' ? content.replace(/\s*¶\s*/g, ' ').trim().replace(/\n{3,}/g, '\n\n') : '';
    return out || null;
  } catch {
    return null;
  }
}

/**
 * The light formatting pass: punctuation, capitals, sentence breaks, question marks and paragraph breaks, in the
 * language spoken, and NOTHING else. The words are always the person's own: the model's formatting is laid onto
 * the words exactly as said (punctuateOriginal), and a last check makes sure not one word changed. If formatting
 * fails, the transcript is used as said (with only a capital at the start of each sentence and a closing mark).
 */
export async function tidyPunctuation(raw: string, spoken: Spoken[] | null = null): Promise<string> {
  if (!raw) return raw;
  if (!chatConfig().apiKey) return lightTouch(raw);
  try {
    const parts = partsOf(raw, spoken);
    const formatted = await Promise.all(parts.map((p) => formatPart(p.text)));
    if (formatted.every((f) => f === null)) return lightTouch(raw);
    // A part that couldn't be formatted stays as said; a long pause before a part may start a paragraph.
    const joined = parts
      .map((p, i) => ({ text: formatted[i] ?? p.text.replace(/\s*¶\s*/g, ' '), gap: p.gapBefore }))
      .map((p, i) => (i === 0 ? p.text : `${p.gap >= LONG_PAUSE_S ? '\n\n' : ' '}${p.text}`))
      .join('');
    // Exactly the same words: use it as it is. Otherwise lay its punctuation onto the words as said.
    const shaped = wordsOnly(joined) === wordsOnly(raw) ? joined : punctuateOriginal(raw, joined);
    const result = tidyParagraphs(shaped);
    return wordsOnly(result) === wordsOnly(raw) ? result : lightTouch(raw); // a last check: never a changed word
  } catch {
    return lightTouch(raw);
  }
}

// ---------------------------------------------------------------------------------------------------------

type ErrorCode =
  | 'forbidden'
  | 'not_logged_in'
  | 'auth_unavailable'
  | 'daily_limit'
  | 'bad_audio'
  | 'too_large'
  | 'not_configured'
  | 'provider_busy'
  | 'service_paused'
  | 'provider_error';

/** True when a provider's 429 means the spending cap or credit is used up (not just "too many requests right now"). */
const quotaGone = (body: string) => /insufficient_quota|billing_hard_limit|exceeded your current quota|spend(ing)? limit|hard limit|out of credit|credits? (have been )?(exhausted|depleted)/i.test(body);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
const fail = (error: ErrorCode, status: number) => json({ error }, status);

/** Host part of a URL or bare host ("https://a.b/x" → "a.b"), or '' if it isn't one. */
function hostOf(value: string | null | undefined): string {
  if (!value) return '';
  try {
    return new URL(value.includes('://') ? value : `https://${value}`).host.toLowerCase();
  } catch {
    return '';
  }
}

/** Only my own app may call this: the page's Origin (or Referer) must be this site or one of my Vercel domains. */
function isFromMyApp(request: Request): boolean {
  const from = hostOf(request.headers.get('origin')) || hostOf(request.headers.get('referer'));
  if (!from) return false;
  const allowed = new Set(
    [
      request.headers.get('host'), // the domain this function is being served on
      env.VERCEL_PROJECT_PRODUCTION_URL, // Vercel's own system variables: production, branch and deployment domains
      env.VERCEL_BRANCH_URL,
      env.VERCEL_URL,
      ...(env.ALLOWED_ORIGINS || '').split(','),
    ]
      .map((v) => hostOf(v?.trim()))
      .filter(Boolean),
  );
  return allowed.has(from);
}

function visitorIp(request: Request): string {
  const forwarded =
    request.headers.get('x-vercel-forwarded-for') || request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip');
  return forwarded?.split(',')[0].trim() || 'unknown';
}

/** The IP is only ever kept as a one-way hash, and only to count requests for today. */
async function hashIp(ip: string, day: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`thrive-dictation:${day}:${ip}`));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

// Best-effort fallback when no Redis is configured: counts per running server instance.
const memoryCounts = new Map<string, number>();
let warnedNoStore = false;

/** Adds one to today's count for this visitor and returns the new count. */
async function countRequest(key: string): Promise<number> {
  const url = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN;
  if (url && token) {
    try {
      const res = await fetch(`${url.replace(/\/+$/, '')}/pipeline`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify([
          ['INCR', key],
          ['EXPIRE', key, '90000'], // a little over a day, then it's gone
        ]),
      });
      if (res.ok) {
        const out = (await res.json()) as Array<{ result?: number }>;
        if (typeof out[0]?.result === 'number') return out[0].result;
      }
    } catch {
      /* fall through to the in-memory count */
    }
  }
  if (!warnedNoStore) {
    warnedNoStore = true;
    console.warn('[limits] no persistent counter is set up (Upstash Redis / Vercel KV): daily limits restart with the server');
  }
  if (memoryCounts.size > 10_000) memoryCounts.clear(); // keep memory small
  const next = (memoryCounts.get(key) ?? 0) + 1;
  memoryCounts.set(key, next);
  return next;
}

const EXTENSIONS: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/aac': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'video/webm': 'webm', // some browsers label audio-only recordings this way
  'video/mp4': 'mp4',
};

/** Spelling hint for Ask Thrive recordings (vocabulary only: no sentences someone might really say). */
const ASSISTANT_HINT = 'Thrive, Daily Sprout, to-do list, to-dos, calories, protein, added sugar, Barebells, magnesium, December 31st, 12 glasses of water, 8,000 steps.';
const squash = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** On silence or noise, a speech model can write its own hint back out; that is never what they said. */
const echoesHint = (text: string) => {
  const a = squash(text);
  const h = squash(ASSISTANT_HINT);
  return a.length >= 12 && (h.includes(a) || a.startsWith(h.slice(0, 24)));
};

/* ------------------------------ sign-in: the caller's Supabase login, checked here on the server ------------------------------ */
// (The same block is in /api/assistant, /api/talk and /api/transcribe; each route stays one self-contained file.)

/** Verified logins remembered for a couple of minutes (keyed by a hash of the token, never the token), so each recording isn't a trip to Supabase. */
const verifiedLogins = new Map<string, { id: string; until: number }>();
const LOGIN_CACHE_MS = 2 * 60 * 1000;

/**
 * Who is calling? The Supabase login token in "Authorization: Bearer …" is checked with Supabase itself, and the user
 * id comes only from that answer, never from the request's body or address. Returns the user id, or the response to
 * send back (401 when not signed in; 503 when Supabase can't be reached, which never lets anyone through).
 */
async function requireUser(request: Request): Promise<string | Response> {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token || token.length > 4096) return fail('not_logged_in', 401);
  const base = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const anon = (env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || '').trim();
  if (!base || !anon) return fail('not_configured', 503);
  const cacheKey = await hashIp(token, 'login');
  const known = verifiedLogins.get(cacheKey);
  if (known && known.until > Date.now()) return known.id;
  try {
    const who = await fetch(`${base}/auth/v1/user`, { headers: { apikey: anon, Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
    if (who.status === 401 || who.status === 403) return fail('not_logged_in', 401);
    if (!who.ok) return fail('auth_unavailable', 503);
    const user = (await who.json()) as { id?: string };
    if (!user.id || !/^[0-9a-f-]{36}$/i.test(user.id)) return fail('not_logged_in', 401);
    if (verifiedLogins.size > 2000) verifiedLogins.clear();
    verifiedLogins.set(cacheKey, { id: user.id, until: Date.now() + LOGIN_CACHE_MS });
    return user.id;
  } catch {
    return fail('auth_unavailable', 503);
  }
}

/** Over today's limit? Each signed-in account has its own count; a looser per-IP count stays as a backstop. */
async function overLimit(request: Request, userId: string, bucket: string, day: string, perUser: number): Promise<boolean> {
  if ((await countRequest(`${bucket}:user:${day}:${await hashIp(userId, day)}`)) > perUser) return true;
  return (await countRequest(`${bucket}:${day}:${await hashIp(visitorIp(request), day)}`)) > perUser * 3;
}

export async function POST(request: Request): Promise<Response> {
  // 1. Only my own app, and only a signed-in account (the id comes from the verified login)
  if (!isFromMyApp(request)) return fail('forbidden', 403);
  const caller = await requireUser(request);
  if (caller instanceof Response) return caller;

  // 2. The provider must be set up
  const provider = providerConfig();
  if (!provider.apiKey) return fail('not_configured', 503);

  // 3. A real, reasonably sized audio file
  const declaredSize = Number(request.headers.get('content-length') || 0);
  if (declaredSize > MAX_BYTES + 64 * 1024) return fail('too_large', 413);
  let audio: File;
  let raw = false;
  try {
    const form = await request.formData();
    raw = form.get('format') === 'raw';
    const file = form.get('file');
    if (!(file instanceof File) || file.size === 0) return fail('bad_audio', 400);
    audio = file;
  } catch {
    return fail('bad_audio', 400);
  }
  if (audio.size > MAX_BYTES) return fail('too_large', 413);
  const type = audio.type.split(';')[0].trim().toLowerCase();
  const ext = EXTENSIONS[type];
  if (!ext) return fail('bad_audio', 415);

  // 4. At most DAILY_LIMIT per visitor per day
  const day = new Date().toISOString().slice(0, 10);
  if (await overLimit(request, caller, 'dictation', day, DAILY_LIMIT)) return fail('daily_limit', 429);

  // 5. Forward to the provider (the audio only passes through; it isn't saved)
  const upstream = new FormData();
  upstream.append('file', audio, `dictation.${ext}`);
  upstream.append('model', provider.model);
  // The transcription endpoint (never translation) and no "language": the speech model detects the language
  // spoken and writes it in that language. verbose_json adds the timing of each part, for pauses.
  upstream.append('response_format', 'verbose_json');
  // Ask Thrive only: a short list of words it hears often, so the speech model writes "to-do", "Barebells" or
  // "December 31st" the way the app expects. It is a spelling hint, not text to write; dictation is untouched.
  if (raw) upstream.append('prompt', ASSISTANT_HINT);
  let res: Response;
  try {
    res = await fetch(`${provider.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${provider.apiKey}` },
      body: upstream,
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
  } catch {
    return fail('provider_error', 502);
  }
  if (res.status === 429) return quotaGone(await res.text().catch(() => '')) ? fail('service_paused', 503) : fail('provider_busy', 503);
  if (!res.ok) return fail('provider_error', 502);

  try {
    const data = (await res.json()) as { text?: unknown; segments?: unknown };
    const text = typeof data.text === 'string' ? data.text.trim() : '';
    // Ask Thrive sorts from the words as said: no formatting pass (it would only add waiting).
    if (raw) return json({ text: echoesHint(text) ? '' : text });
    // The parts of the speech with the silence before each (only used to find long pauses).
    let spoken: Spoken[] | null = null;
    if (Array.isArray(data.segments)) {
      let lastEnd = 0;
      spoken = data.segments
        .filter((g): g is { text: string; start: number; end: number } => !!g && typeof g.text === 'string' && typeof g.start === 'number' && typeof g.end === 'number')
        .map((g) => {
          const piece = { text: g.text.trim(), gapBefore: Math.max(0, g.start - lastEnd) };
          lastEnd = g.end;
          return piece;
        })
        .filter((g) => g.text);
    }
    return json({ text: await tidyPunctuation(text, spoken) });
  } catch {
    return fail('provider_error', 502);
  }
}
