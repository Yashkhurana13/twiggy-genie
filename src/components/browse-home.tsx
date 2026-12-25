'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import type { BrowseOut } from '@/core/schemas';
import { CITIES } from '@/core/types';
import { useStore } from './store';
import { ErrorNotice, Price, Skeleton, VegMark } from './ui';
import { DishAction } from './dish-action';
import { searchExplanation, useBrowseResource } from './browse-resource';
import styles from './browse-home.module.css';

const cuisines = ['South Indian', 'North Indian', 'Biryani', 'Chinese', 'Street Food', 'Seafood', 'Desserts', 'Healthy'];
const tiles = [
  { background: '#f0e8f3', color: '#673b70', path: 'M4 13h16M6 13a6 6 0 0 0 12 0M8 7v2m4-4v4m4-2v2' },
  { background: '#f8e9dc', color: '#824b24', path: 'M4 16h16M6 16a6 6 0 0 1 12 0M12 8V6m-2 0h4' },
  { background: '#f4ecd9', color: '#775b1b', path: 'M4 11h16l-2 8H6l-2-8Zm4-4 1 2m3-3v3m3-2-1 2' },
  { background: '#f4e4e1', color: '#8a4036', path: 'm5 3 8 12M10 3l6 12M4 15h16l-3 5H7l-3-5Z' },
  { background: '#f5e5ed', color: '#873b60', path: 'm5 9 7-5 7 5-2 11H7L5 9Zm0 0h14M9 13h6' },
  { background: '#e3eff4', color: '#36617a', path: 'M3 12c5-8 10-8 14 0-4 8-9 8-14 0Zm14 0 4-4v8l-4-4Zm-9-2h.1' },
  { background: '#eee6f5', color: '#6e4a89', path: 'M5 11h14v9H5v-9Zm0 4h14M8 11V8m4 3V6m4 5V8' },
  { background: '#e2f0e7', color: '#27613f', path: 'M5 19C3 9 10 4 20 4c0 10-5 15-15 15Zm0 0L15 9' },
];
function CuisineTile({ cuisine }: { cuisine: string }) {
  const index = cuisines.findIndex(name => cuisine.toLowerCase().includes(name.toLowerCase()));
  const tile = tiles[Math.max(index, 0)];
  return <span className={styles.tile} style={{ background: tile.background, color: tile.color }}><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={tile.path} /></svg></span>;
}

export default function BrowseHome() {
  const params = useSearchParams();
  const router = useRouter();
  const { user, ready, openGenie } = useStore();
  const selectedCity = CITIES.find(city => city === params.get('city')) ?? 'Bengaluru';
  const city = user?.city ?? selectedCity;
  const q = params.get('q')?.trim().slice(0, 100) ?? '';
  const cuisine = cuisines.find(name => name === params.get('cuisine')) ?? '';
  const query = new URLSearchParams({ city });
  if (q) query.set('q', q);
  if (cuisine) query.set('cuisine', cuisine);
  for (const [key, value] of [['veg_only', 'true'], ['min_rating', '4'], ['max_eta_minutes', '30']]) {
    if (params.get(key) === value) query.set(key, value);
  }
  const queryString = query.toString();
  const resource = useBrowseResource<BrowseOut>(`/api/browse?${queryString}`, JSON.stringify(user), ready);
  const update = (key: string, value: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value); else next.delete(key);
    router.push(`/?${next.toString()}`, { scroll: false });
  };
  const results = [...(resource.data?.restaurants ?? [])].sort((a, b) => Number(b.restaurant.is_open) - Number(a.restaurant.is_open));
  const reason = searchExplanation(resource.data?.reason ?? null, results.length > 0);
  const returnPath = `/?${queryString}`;
  return <main id="main" className={`page-content ${styles.page}`}>
    <div className={styles.heading}>
      <div><h1>{q ? `Results for “${q}”` : `Order food in ${city}`}</h1>{user && <p className="muted">Delivering to {city} · <Link href="/account">Change</Link></p>}</div>
      {ready && !user && <label className={styles.city}>City<select value={city} onChange={event => update('city', event.target.value)}>{CITIES.map(name => <option key={name}>{name}</option>)}</select></label>}
    </div>
    <div className={styles.cuisines} tabIndex={0} role="group" aria-label="Cuisines">{cuisines.map(name => <button key={name} className={styles.chip} aria-pressed={cuisine === name} onClick={() => update('cuisine', cuisine === name ? null : name)}>{name}</button>)}</div>
    {!q && <button className={styles.banner} aria-label="Ask Genie" onClick={() => openGenie('something spicy under ₹300')}><span><strong>Can&apos;t decide? Ask Genie</strong><span className={styles.bannerDescription}>Try “something spicy under ₹300”.</span></span><span aria-hidden="true">↗</span></button>}
    <div className={styles.filters} tabIndex={0} role="group" aria-label="Restaurant filters">{[
      ['veg_only', 'true', 'Pure veg dishes'], ['min_rating', '4', 'Rating 4 or higher'], ['max_eta_minutes', '30', 'Under 30 minutes'],
    ].map(([key, value, label]) => <button key={key} className={styles.chip} aria-pressed={query.get(key) === value} onClick={() => update(key, query.get(key) === value ? null : value)}>{label}</button>)}</div>
    {resource.loading ? <Skeleton label="Loading restaurants" /> : resource.error ? <div><ErrorNotice message="Restaurants couldn't load. Check your connection and try again." /><button className="button secondary" onClick={resource.retry}>Try again</button></div> : <>
      {reason && <p className={styles.reason} role="status">{reason}</p>}
      {!results.length ? <div className="notice"><p>No restaurants match your choices. Try a different search, city or filter.</p><Link href="/" className="button secondary">Clear search and filters</Link></div> : [true, false].map(isOpen => {
        const group = results.filter(({ restaurant }) => restaurant.is_open === isOpen);
        return group.length > 0 && <section key={String(isOpen)} className={styles.section} aria-labelledby={isOpen ? 'open-restaurants' : 'closed-restaurants'}>
          <h2 id={isOpen ? 'open-restaurants' : 'closed-restaurants'}>{isOpen ? 'Restaurants open now' : 'Closed now'}</h2>
          <div className={styles.grid}>{group.map(({ restaurant: r, eta_minutes, from_price, matches }) => <article key={r.id} className={`${styles.result} ${!r.is_open ? styles.closed : ''}`}>
            <Link className={styles.restaurant} href={`/restaurants/${encodeURIComponent(r.id)}?from=${encodeURIComponent(returnPath)}`}>
              <CuisineTile cuisine={r.cuisine} /><div className={styles.restaurantInfo}><h3>{r.name}</h3><p className="muted">{r.cuisine}</p><div className={styles.details}><span className={styles.rating}>★ {r.rating}</span><span><span aria-hidden="true">{eta_minutes} min</span><span className="sr-only">{eta_minutes} minutes</span></span><span className={styles.from}>from <Price value={from_price} /></span></div>{!r.is_open && <span className={styles.closedLabel}>Closed</span>}</div>
            </Link>
            {user && r.deliverable === false && <div className="notice"><p>{r.name} doesn&apos;t deliver to your address in {user.city}.</p><Link href="/">See restaurants in {user.city}</Link></div>}
            {q && matches.length > 0 && <ul className={styles.matches}>{matches.map(d => <li key={d.id}><div><VegMark type={d.veg_type} /> <strong>{d.name}</strong><div><Price value={d.price} /></div></div><DishAction dish={d} isOpen={r.is_open} deliverable={r.deliverable} signInNext={`/restaurants/${encodeURIComponent(r.id)}`} /></li>)}</ul>}
          </article>)}</div>
        </section>;
      })}
      {q && <p className={styles.askAfter}><button className="text-button" onClick={() => openGenie(q)}>Not what you wanted? Ask Genie</button></p>}
    </>}
  </main>;
}
