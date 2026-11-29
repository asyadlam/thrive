/*
  Sharing the wishlist: as clean plain text (for WhatsApp, Messages, email) or as a link to one small, pretty page.
  Both show only what I still want (anything marked "Got it" is left out), grouped by price band —
  Under $100, $100 to $200, Over $200, No price yet — cheapest first inside each band (no-price ones A to Z).
  Links are cleaned for sharing only (tracking bits removed, Amazon shortened); the stored link never changes.
*/
import { dollars, priceAmount } from './lists';
import type { ListItem } from './listParts';

/** The price bands, in this order (only bands with items are shared). $100 and $200 themselves are "100 to 200". */
const BANDS = [
  { title: 'Under $100', has: (n: number | null) => n !== null && n < 100 },
  { title: '$100 to $200', has: (n: number | null) => n !== null && n >= 100 && n <= 200 },
  { title: 'Over $200', has: (n: number | null) => n !== null && n > 200 },
  { title: 'No price yet', has: (n: number | null) => n === null },
];

/** "Asya's wishlist 🎁" when I've set a name, otherwise "My wishlist 🎁". */
export function wishlistTitle(name: string): string {
  const n = name.trim();
  if (!n) return 'My wishlist 🎁';
  return `${n}${/s$/i.test(n) ? "'" : "'s"} wishlist 🎁`;
}

/* ---------------------------------------------- clean links ---------------------------------------------- */

/** Parameters that only track where a click came from (never which product it is). */
const TRACKING = new Set([
  'ref', 'ref_', 'srsltid', 'qid', 'crid', 'dib', 'dib_tag', 'sprefix', '_pos', '_sid', '_ss', 'sr', 'keywords', 'th', 'psc',
  'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'yclid', 'twclid', 'ttclid', 'igshid', 'igsh', 'si',
  'mc_cid', 'mc_eid', 'mkt_tok', '_ga', '_gl', '_hsenc', '_hsmi', 'hsctatracking', 'spm', 'scm', 'pvid', 'algo_pvid',
  'algo_exp_id', 'aff_platform', 'aff_trace_key', 'aff_fcid', 'aff_fsk', 'terminal_id', 'gatewayadapt',
  'content-id', 'linkcode', 'linkid', 'tag', 'ascsubtag', 'camp', 'creative', 'creativeasin', 'smid', 'social_share',
  'campaign', 'medium', 'cmpid', 'icid', 'irclickid', 'irgwc', 'clickid', 'affid', 'affiliate',
  '_trkparms', '_trksid', 'mkevt', 'mkcid', 'mkrid', 'campid', 'customid', 'toolid', 'epik', 'share_id', 'utm',
]);
/** Families of tracking parameters, by how they start. */
const TRACKING_PREFIXES = ['utm_', 'pd_rd_', 'pf_rd_', 'ref_', 'mc_', 'hs_', 'ga_', 'fb_', 'aff_', 'trk'];

const isTracking = (key: string) => {
  const k = key.toLowerCase();
  return TRACKING.has(k) || TRACKING_PREFIXES.some((p) => k.startsWith(p));
};

/**
 * The shortest link that still opens the same product: tracking parameters and the "#…" part are removed,
 * product and variant ones (variant, pid, size, color…) are kept, and an Amazon product link becomes
 * amazon.com/dp/ASIN (on the same country's Amazon). Anything that isn't a web link is shared as it is.
 */
export function cleanLink(link: string): string {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return link.trim();
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return link.trim();
  const host = url.hostname.toLowerCase();
  // Amazon: /dp/ASIN, /gp/product/ASIN, /gp/aw/d/ASIN, /Some-Name/dp/ASIN/ref=… → amazon.<country>/dp/ASIN
  const amazon = host.match(/(^|\.)amazon\.([a-z.]+)$/);
  if (amazon) {
    const asin = url.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d|exec\/obidos\/asin|o\/asin)\/([A-Z0-9]{10})(?=[/?]|$)/i)?.[1];
    if (asin) return `https://www.amazon.${amazon[2]}/dp/${asin.toUpperCase()}`;
  }
  for (const key of [...url.searchParams.keys()]) if (isTracking(key)) url.searchParams.delete(key);
  url.hash = '';
  // Amazon-style "/ref=…" path endings are tracking too.
  url.pathname = url.pathname.replace(/\/ref=[^/]*$/i, '');
  let out = url.toString();
  if (out.endsWith('?')) out = out.slice(0, -1);
  return out;
}

/* ------------------------------------------- the shared list ------------------------------------------- */

type Shared = { title: string; bands: { title: string; items: { name: string; price: string; note: string; link: string }[] }[] };

/** What gets shared, in order — or null if there's nothing I still want. */
function sharedList(items: ListItem[], name: string): Shared | null {
  const wanted = items.filter((i) => !i.checked && i.text.trim());
  if (!wanted.length) return null;
  const priced = wanted.map((i) => ({ i, n: priceAmount(i.price) }));
  const bands = BANDS.map((band) => ({
    title: band.title,
    items: priced
      .filter((p) => band.has(p.n))
      .sort((a, b) => (a.n ?? 0) - (b.n ?? 0) || a.i.text.localeCompare(b.i.text, undefined, { sensitivity: 'base' }))
      .map(({ i, n }) => ({
        name: i.text.trim(),
        price: n !== null ? dollars(n) : i.price?.trim() || '',
        note: i.note?.trim() || '',
        link: i.link?.trim() ? cleanLink(i.link) : '',
      })),
  })).filter((b) => b.items.length);
  return { title: wishlistTitle(name), bands };
}

/**
 * Plain text: the title, then each band with a blank line before it, each item as "♡ Name — $45 (note)" with its
 * cleaned link alone on the next line (so it stays tappable), and a blank line between items.
 */
/** The little sparkles on either side of each price band's name in the shared text. */
const BAND_SPARKLES = '✨✨';

export function wishlistText(items: ListItem[], name = ''): string | null {
  const list = sharedList(items, name);
  if (!list) return null;
  const lines: string[] = [list.title];
  for (const band of list.bands) {
    // Each price band: its name framed by sparkles ("✨✨ Under $100 ✨✨"), a blank line, then its items.
    lines.push('', '', `${BAND_SPARKLES} ${band.title} ${BAND_SPARKLES}`, '');
    band.items.forEach((item, k) => {
      if (k > 0) lines.push(''); // the list breathes: never two items directly on top of each other
      lines.push(`♡ ${item.name}${item.price ? ` — ${item.price}` : ''}${item.note ? ` (${item.note})` : ''}`);
      if (item.link) lines.push(`   ${item.link}`);
    });
  }
  return lines.join('\n');
}

/* ------------------------------------------- a link to a page ------------------------------------------- */

/*
  The page link carries the wishlist inside it (after the "#"), squeezed small: nothing is stored on a server
  and nobody needs an account to open it. The part after "#" never even leaves the browser that opens it.
  It's a snapshot: a change to the wishlist needs a new link.
*/

/** What the link carries (short keys keep it short). */
export type SharedPage = { t: string; b: [string, [string, string, string, string][]][] };

const toB64url = (bytes: Uint8Array) => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64url = (text: string) => {
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

async function squeeze(bytes: Uint8Array, mode: 'deflate' | 'inflate'): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(mode === 'deflate' ? new CompressionStream('deflate-raw') : new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The link to a page showing the wishlist (null if there's nothing I still want). */
export async function wishlistLink(items: ListItem[], name = ''): Promise<string | null> {
  const list = sharedList(items, name);
  if (!list) return null;
  const data: SharedPage = { t: list.title, b: list.bands.map((band) => [band.title, band.items.map((i) => [i.name, i.price, i.note, i.link])]) };
  const raw = new TextEncoder().encode(JSON.stringify(data));
  let payload: string;
  try {
    payload = `z${toB64url(await squeeze(raw, 'deflate'))}`; // squeezed (most browsers)
  } catch {
    payload = `p${toB64url(raw)}`; // a browser without compression: plain
  }
  return `${window.location.origin}/w#${payload}`;
}

/** Reads a page link's "#…" back into the wishlist; null if it isn't a valid one. Links stay http(s) only. */
export async function readWishlistLink(hash: string): Promise<SharedPage | null> {
  try {
    const h = hash.replace(/^#/, '');
    const bytes = h[0] === 'z' ? await squeeze(fromB64url(h.slice(1)), 'inflate') : h[0] === 'p' ? fromB64url(h.slice(1)) : null;
    if (!bytes) return null;
    const v = JSON.parse(new TextDecoder().decode(bytes)) as Partial<SharedPage>;
    if (typeof v.t !== 'string' || !Array.isArray(v.b)) return null;
    const text = (x: unknown, max: number) => (typeof x === 'string' ? x.slice(0, max) : '');
    const safeLink = (x: unknown) => {
      const t = text(x, 600);
      try {
        const u = new URL(t);
        return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : '';
      } catch {
        return '';
      }
    };
    return {
      t: text(v.t, 80),
      b: v.b.slice(0, 4).flatMap((band) =>
        Array.isArray(band) && Array.isArray(band[1])
          ? [[text(band[0], 40), band[1].slice(0, 300).filter(Array.isArray).map((i) => [text(i[0], 140), text(i[1], 30), text(i[2], 200), safeLink(i[3])] as [string, string, string, string])] as [string, [string, string, string, string][]]]
          : [],
      ),
    };
  } catch {
    return null;
  }
}
