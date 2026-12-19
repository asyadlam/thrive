/*
  POST /api/delete-account — permanently deletes the CALLER's own Thrive account: their cloud backup (their row in
  cloud_backups) and their Supabase Auth user. The copy of their journal on their device is untouched here (the app
  clears it itself, only if the person chose to).

  Order matters: the backup row goes FIRST (retried, then checked to really be gone), then the login. So a failure
  never leaves a backup that nobody can reach or delete: if the backup can't be removed, the login is kept and the
  person can simply try again; if only the login fails afterwards, the person is told and a second try finishes it.

  - Needs the caller's own login token (Authorization: Bearer <access token>); it's checked with Supabase first,
    and only the user it belongs to is ever deleted. No user id is ever taken from the request.
  - Uses the Supabase secret (service role) key, which is read ONLY here, on the server, from
    SUPABASE_SERVICE_ROLE_KEY. It is never sent to the browser and never logged.
  - Only my own app may call this (same Origin check as the other endpoints).

  Environment variables (Vercel → Settings → Environment Variables):
    SUPABASE_SERVICE_ROLE_KEY   server-only secret key (never a VITE_ variable)
    VITE_SUPABASE_URL           the project URL (already set for the app; read here too)
    ALLOWED_ORIGINS             optional extra sites allowed to call this, comma-separated
*/

const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;

type ErrorCode = 'method_not_allowed' | 'forbidden_origin' | 'not_logged_in' | 'not_configured' | 'delete_failed' | 'delete_partial';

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
      request.headers.get('host'),
      env.VERCEL_PROJECT_PRODUCTION_URL,
      env.VERCEL_BRANCH_URL,
      env.VERCEL_URL,
      ...(env.ALLOWED_ORIGINS || '').split(','),
    ]
      .map((v) => hostOf(v?.trim()))
      .filter(Boolean),
  );
  return allowed.has(from);
}

/** Runs a request up to 3 times (a short wait between), until `ok` likes the status. Never throws. */
async function retry(run: () => Promise<Response>, ok: (status: number) => boolean): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await run();
      if (ok(res.status)) return true;
      if (res.status >= 400 && res.status < 500 && res.status !== 429) return false; // won't get better by asking again
    } catch {
      /* network blip: try again */
    }
    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
  return false;
}

export async function POST(request: Request): Promise<Response> {
  if (!isFromMyApp(request)) return fail('forbidden_origin', 403);

  const base = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
  const secret = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !secret) return fail('not_configured', 503);

  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return fail('not_logged_in', 401);

  const admin = { apikey: secret, Authorization: `Bearer ${secret}` };

  try {
    // 1. Who is calling? Supabase checks the token; we only ever act on the user it belongs to.
    const who = await fetch(`${base}/auth/v1/user`, { headers: { apikey: secret, Authorization: `Bearer ${token}` } });
    if (!who.ok) return fail('not_logged_in', 401);
    const user = (await who.json()) as { id?: string };
    if (!user.id || !/^[0-9a-f-]{36}$/i.test(user.id)) return fail('not_logged_in', 401);

    // 2. The cloud backup goes first: deleted (retried a few times), then checked to really be gone.
    const backupGone = await retry(
      async () => {
        const del = await fetch(`${base}/rest/v1/cloud_backups?user_id=eq.${user.id}`, { method: 'DELETE', headers: { ...admin, Prefer: 'return=minimal' } });
        if (!del.ok) return del;
        const check = await fetch(`${base}/rest/v1/cloud_backups?user_id=eq.${user.id}&select=user_id`, { headers: admin });
        if (!check.ok) return check;
        const left = (await check.json().catch(() => null)) as unknown;
        return Array.isArray(left) && left.length === 0 ? del : new Response(null, { status: 500 });
      },
      (status) => status >= 200 && status < 300,
    );
    if (!backupGone) {
      console.error('delete-account: cloud backup could not be removed'); // nothing else was changed; the login is kept
      return fail('delete_failed', 502);
    }

    // 3. Then the login itself (already-gone counts as done). If this fails the backup is already deleted: say so.
    const loginGone = await retry(
      () => fetch(`${base}/auth/v1/admin/users/${user.id}`, { method: 'DELETE', headers: admin }),
      (status) => (status >= 200 && status < 300) || status === 404,
    );
    if (!loginGone) {
      console.error('delete-account: login could not be removed after the backup was deleted');
      return fail('delete_partial', 502);
    }

    return json({ ok: true });
  } catch {
    console.error('delete-account: could not reach Supabase');
    return fail('delete_failed', 502);
  }
}

export function GET(): Response {
  return fail('method_not_allowed', 405);
}
