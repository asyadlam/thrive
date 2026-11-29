import { useEffect, useState } from 'react';
import { readWishlistLink, type SharedPage } from '../lib/wishShare';

/**
 * The page a wishlist link opens (/w#…), for anyone — no account, no app around it. Everything shown comes from
 * the link itself; nothing is fetched or stored. Names are the links (opening in a new tab); no addresses show.
 */
export default function SharedWishlist() {
  const [page, setPage] = useState<SharedPage | null | 'loading'>('loading');
  useEffect(() => {
    const read = () => void readWishlistLink(window.location.hash).then(setPage);
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  useEffect(() => {
    if (page && page !== 'loading') document.title = page.t;
  }, [page]);

  if (page === 'loading') return <main className="shared-wish" aria-busy="true" />;
  if (!page) {
    return (
      <main className="shared-wish">
        <h1>This wishlist link doesn’t open</h1>
        <p className="shared-wish-lead">It may have been cut short when it was copied. Ask for the link again.</p>
      </main>
    );
  }
  const hasLinks = page.b.some(([, items]) => items.some((i) => i[3]));
  return (
    <main className="shared-wish">
      <h1>{page.t}</h1>
      {hasLinks && <p className="shared-wish-lead">Tap a name to see the item.</p>}
      {page.b.map(([title, items]) => (
        <section key={title}>
          <h2>{title}</h2>
          <ul>
            {items.map(([name, price, note, link], k) => (
              <li key={`${name}-${k}`}>
                <div className="shared-wish-row">
                  {link ? (
                    <a className="shared-wish-name" href={link} target="_blank" rel="noopener noreferrer">
                      {name}
                      <span className="shared-wish-go" aria-hidden="true">
                        ↗
                      </span>
                    </a>
                  ) : (
                    <span className="shared-wish-name">{name}</span>
                  )}
                  {price && <span className="shared-wish-price">{price}</span>}
                </div>
                {note && <p className="shared-wish-note">{note}</p>}
              </li>
            ))}
          </ul>
        </section>
      ))}
      <footer className="shared-wish-foot" aria-hidden="true">
        ♡
      </footer>
    </main>
  );
}
