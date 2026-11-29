/*
  Sharing the wishlist: as clean plain text (for WhatsApp, Messages, email) or as one small, pretty page.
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
export function wishlistText(items: ListItem[], name = ''): string | null {
  const list = sharedList(items, name);
  if (!list) return null;
  const lines: string[] = [list.title];
  for (const band of list.bands) {
    lines.push('', band.title);
    band.items.forEach((item, k) => {
      if (k > 0) lines.push(''); // the list breathes: never two items directly on top of each other
      lines.push(`♡ ${item.name}${item.price ? ` — ${item.price}` : ''}${item.note ? ` (${item.note})` : ''}`);
      if (item.link) lines.push(`   ${item.link}`);
    });
  }
  return lines.join('\n');
}

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * One small page in Thrive's style (cream, sage, white rounded cards): the title, the same bands, and each item's
 * name, price and note. The name is the link (opening in a new tab); no web address is shown anywhere.
 */
export function wishlistPage(items: ListItem[], name = ''): string | null {
  const list = sharedList(items, name);
  if (!list) return null;
  const sections = list.bands
    .map(
      (band) => `
    <section>
      <h2>${esc(band.title)}</h2>
      <ul>${band.items
        .map(
          (item) => `
        <li>
          <div class="row">
            ${item.link ? `<a class="name" href="${esc(item.link)}" target="_blank" rel="noopener noreferrer">${esc(item.name)}<span class="go" aria-hidden="true">↗</span></a>` : `<span class="name">${esc(item.name)}</span>`}
            ${item.price ? `<span class="price">${esc(item.price)}</span>` : ''}
          </div>
          ${item.note ? `<p class="note">${esc(item.note)}</p>` : ''}
        </li>`,
        )
        .join('')}
      </ul>
    </section>`,
    )
    .join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(list.title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Nunito:wght@400;600;700;800&display=swap" rel="stylesheet">
<style>
  :root { --cream: #FAF6EF; --ink: #43523C; --soft: #7A8A72; --sage: #6B9E7A; --deep: #4A7356; --tint: #E4EDDC; --stone: #E8DCC8; }
  * { box-sizing: border-box; }
  html, body { margin: 0; background: var(--cream); color: var(--ink); }
  body { font-family: Nunito, ui-rounded, system-ui, -apple-system, "Segoe UI", sans-serif; line-height: 1.45; -webkit-text-size-adjust: 100%; }
  main { max-width: 560px; margin: 0 auto; padding: 40px 16px 56px; }
  h1 { margin: 0 0 6px; font-size: 1.9rem; font-weight: 800; letter-spacing: -0.01em; }
  .lead { margin: 0 0 28px; color: var(--soft); }
  h2 { margin: 28px 0 12px; font-size: 1rem; font-weight: 800; color: var(--deep); text-transform: uppercase; letter-spacing: 0.06em; }
  ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
  li { background: #fff; border-radius: 18px; padding: 14px 16px; box-shadow: 0 4px 18px rgba(67, 82, 60, 0.06), 0 1px 3px rgba(67, 82, 60, 0.05); }
  .row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
  .name { font-size: 1.05rem; font-weight: 700; color: var(--ink); overflow-wrap: anywhere; }
  a.name { color: var(--deep); text-decoration: underline; text-decoration-color: var(--sage); text-decoration-thickness: 2px; text-underline-offset: 3px; }
  a.name:hover, a.name:focus-visible { color: var(--ink); }
  .go { font-size: 0.85em; margin-left: 4px; text-decoration: none; display: inline-block; color: var(--sage); }
  .price { flex: none; font-weight: 800; color: var(--deep); background: var(--tint); border-radius: 999px; padding: 2px 10px; }
  .note { margin: 6px 0 0; color: var(--soft); font-size: 0.95rem; }
  footer { margin-top: 36px; text-align: center; color: var(--soft); font-size: 0.85rem; }
</style>
</head>
<body>
<main>
  <h1>${esc(list.title)}</h1>
  <p class="lead">Tap a name to see the item.</p>${sections}
  <footer>♡</footer>
</main>
</body>
</html>
`;
}

/** A file name for the page: "asyas-wishlist.html" / "my-wishlist.html". */
export function wishlistPageName(name: string): string {
  const base = name.trim() ? `${name.trim()}s-wishlist` : 'my-wishlist';
  return `${base.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'my-wishlist'}.html`;
}
