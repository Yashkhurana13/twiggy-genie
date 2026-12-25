'use client';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import type { BrowseOut } from '@/core/schemas';
import { CITIES } from '@/core/types';
import { useStore } from './store';
import { Button, Chip, EmptyState, ErrorNotice, RatingBadge, Skeleton } from './ui';
import { FoodPhoto } from './food-photo';
import { RestaurantCard } from './restaurant-card';
import { DishCard } from './dish-card';
import { Icon } from './icons';
import { searchExplanation, useBrowseResource } from './browse-resource';

const cuisines = ['South Indian', 'North Indian', 'Biryani', 'Chinese', 'Street Food', 'Seafood', 'Desserts', 'Healthy'];
// These flags describe the pictured food in our catalogue, including egg and Jain suitability.
const cravings = [
  { label: 'Dosa', food: 'Masala Dosa', q: 'dosa', veg: true },
  { label: 'Biryani', food: 'Paneer Biryani', q: 'biryani', veg: true },
  { label: 'Pav Bhaji', food: 'Pav Bhaji', q: 'pav bhaji', veg: true },
  { label: 'Noodles', food: 'Veg Hakka Noodles', q: 'noodles', veg: true },
  { label: 'Paneer', food: 'Chilli Paneer', q: 'paneer', veg: true },
  { label: 'Pani Puri', food: 'Pani Puri', q: 'pani puri', veg: true },
  { label: 'Idli', food: 'Idli Sambar', q: 'idli', veg: true, jain: true },
  { label: 'Butter Chicken', food: 'Butter Chicken', q: 'butter chicken', veg: false },
  { label: 'Thali', food: 'Veg Thali (Coastal)', q: 'thali', veg: true },
  { label: 'Chole Bhature', food: 'Chole Bhature', q: 'chole bhature', veg: true },
  { label: 'Fried Rice', food: 'Schezwan Fried Rice', q: 'fried rice', veg: true },
  { label: 'Fish', food: 'Fish Fry', q: 'fish', veg: false },
  { label: 'Salad', food: 'Paneer Tikka Salad', q: 'salad', veg: true },
  { label: 'Gulab Jamun', food: 'Gulab Jamun', q: 'gulab jamun', veg: true },
  { label: 'Brownie', food: 'Chocolate Brownie', q: 'brownie', veg: false, egg: true },
  { label: 'Rasmalai', food: 'Rasmalai', q: 'rasmalai', veg: true, jain: true },
];

export default function BrowseHome() {
  const params = useSearchParams();
  const router = useRouter();
  const { user, ready, openGenie } = useStore();
  const [draft, setDraft] = useState('');
  const cravingRow = useRef<HTMLDivElement>(null);
  const city = user?.city ?? CITIES.find(city => city === params.get('city')) ?? 'Bengaluru';
  const q = params.get('q')?.trim().slice(0, 100) ?? '';
  const cuisine = cuisines.find(name => name === params.get('cuisine')) ?? '';
  const sort = params.get('sort') ?? 'recommended';
  const query = new URLSearchParams({ city });
  if (q) query.set('q', q);
  if (cuisine) query.set('cuisine', cuisine);
  for (const [key, value] of [['veg_only', 'true'], ['min_rating', '4'], ['max_eta_minutes', '30']]) {
    if (params.get(key) === value) query.set(key, value);
  }
  const resource = useBrowseResource<BrowseOut>(`/api/browse?${query}`, JSON.stringify(user), ready);
  const update = (key: string, value: string | null) => {
    const next = new URLSearchParams(params.toString());
    next.set('city', city);
    if (value) next.set(key, value); else next.delete(key);
    router.push(`/?${next}`, { scroll: false });
  };
  const results = [...(resource.data?.restaurants ?? [])].sort((a, b) => Number(b.restaurant.is_open) - Number(a.restaurant.is_open) ||
    (sort === 'rating' ? b.restaurant.rating - a.restaurant.rating : sort === 'fastest' ? a.eta_minutes - b.eta_minutes : sort === 'price' ? a.from_price - b.from_price : 0));
  const open = results.filter(item => item.restaurant.is_open);
  const closed = results.filter(item => !item.restaurant.is_open);
  const top = [...open].sort((a, b) => b.restaurant.rating - a.restaurant.rating).slice(0, 8);
  const reason = searchExplanation(resource.data?.reason ?? null, results.length > 0);
  const backParams = new URLSearchParams(params.toString());
  backParams.set('city', city);
  const returnPath = `/?${backParams}`;
  const menuHref = (id: string) => `/restaurants/${encodeURIComponent(id)}?city=${encodeURIComponent(city)}&from=${encodeURIComponent(returnPath)}`;
  const filters = <div className="browse-filters" tabIndex={0} role="group" aria-label="Restaurant filters">
    <div className={`browse-sort ${sort !== 'recommended' ? 'browse-sort--selected' : ''}`}><select aria-label="Sort restaurants" value={sort} onChange={event => update('sort', event.target.value === 'recommended' ? null : event.target.value)}><option value="recommended">Sort: Recommended</option><option value="rating">Rating</option><option value="fastest">Delivery time</option><option value="price">Price low to high</option></select>{sort !== 'recommended' && <Button variant="text" aria-label="Clear sort" onClick={() => update('sort', null)}><Icon name="close" size={12} /></Button>}</div>
    {[
      ['veg_only', 'true', 'Pure veg'], ['min_rating', '4', 'Rated 4.0+'], ['max_eta_minutes', '30', 'Under 30 min'],
    ].map(([key, value, label]) => <Chip key={key} selected={query.get(key) === value} onClick={() => update(key, query.get(key) === value ? null : value)}>{label}</Chip>)}
    <details className="browse-cuisines" onKeyDown={event => { if (event.key === 'Escape') { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus(); } }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}>
      <summary className={`chip ${cuisine ? 'chip--selected' : ''}`}>Cuisines{cuisine && <><span className="sr-only">: {cuisine}</span><Icon name="close" size={12} /></>}<Icon name="chevron-down" size={16} /></summary>
      <div className="browse-cuisine-menu" tabIndex={0} role="group" aria-label="Cuisines">{cuisines.map(name => <Chip key={name} selected={cuisine === name} onClick={() => update('cuisine', cuisine === name ? null : name)}>{name}</Chip>)}</div>
    </details>
  </div>;
  const deliveryNote = (item: BrowseOut['restaurants'][number]) => user && !item.restaurant.deliverable && <div className="notice"><p>{item.restaurant.name} doesn&apos;t deliver to your address in {user.city}.</p><Link href="/">See restaurants in {user.city}</Link></div>;
  const searchBlock = (item: BrowseOut['restaurants'][number]) => <article key={item.restaurant.id} className={`browse-search-block ${item.restaurant.is_open ? '' : 'browse-search-block--closed'}`}>
    <Link className="browse-restaurant-line" href={menuHref(item.restaurant.id)}><FoodPhoto restaurantId={item.restaurant.id} ratio="1 / 1" sizes="64px" /><div><h3>{item.restaurant.name}</h3><p><RatingBadge rating={item.restaurant.rating} /><span>{item.restaurant.is_open ? `${item.eta_minutes} min` : `Closed now · Opens ${item.restaurant.open_hours.split(/[-–]/)[0]}`}</span><span>{item.restaurant.cuisine}</span></p></div><span className="browse-view-menu">View menu<Icon name="chevron-right" size={16} /></span></Link>
    {deliveryNote(item)}
    {item.matches.length > 0 && <div className="browse-matching-dishes">{item.matches.map(dish => <DishCard key={dish.id} dish={dish} restaurant={item.restaurant} layout="row" signInNext={`/restaurants/${encodeURIComponent(item.restaurant.id)}`} />)}</div>}
  </article>;
  return <main id="main" className="page-content browse-page">
    <div className="browse-heading"><div><h1 className={!q ? 'home-greeting' : undefined}>{q ? `Results for “${q}”` : `Order food in ${city}`}</h1>{user && <p className="muted">Delivering to {city} · <Link href="/account">Change</Link></p>}</div>{ready && !user && <label className="browse-city">City<select value={city} onChange={event => update('city', event.target.value)}>{CITIES.map(name => <option key={name}>{name}</option>)}</select></label>}</div>
    {!q && <>
      <section aria-labelledby="cravings-title"><div className="browse-section-title"><h2 id="cravings-title">What&apos;s on your mind?</h2><div className="browse-rail-arrows"><Button variant="secondary" aria-label="Previous foods" onClick={() => cravingRow.current?.scrollBy({ left: -cravingRow.current.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })}><Icon name="arrow-left" /></Button><Button variant="secondary" aria-label="Next foods" onClick={() => cravingRow.current?.scrollBy({ left: cravingRow.current.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })}><Icon name="chevron-right" /></Button></div></div>
        <div ref={cravingRow} className="browse-cravings" tabIndex={0} aria-label="Food cravings">{cravings.filter(food => !user || (user.diet === 'jain' ? food.jain : user.diet === 'veg' ? food.veg : user.diet === 'eggetarian' ? food.veg || food.egg : true)).map((food, i) => <Link key={food.label} href={`/?${new URLSearchParams({ city, q: food.q })}`}><FoodPhoto food={food.food} ratio="1 / 1" sizes="(max-width: 760px) 76px, 112px" priority={i < 8} /><span>{food.label}</span></Link>)}</div>
      </section>
      <section aria-labelledby="top-rated-title"><div className="browse-section-title"><h2 id="top-rated-title">Top rated in {city}</h2></div><div className="browse-restaurant-rail" tabIndex={0} aria-label="Top rated restaurants">{resource.loading ? Array.from({ length: 4 }, (_, i) => <Skeleton key={i} variant="restaurant-card" label="Loading top rated restaurants" />) : top.map((item, i) => <RestaurantCard key={item.restaurant.id} item={item} href={menuHref(item.restaurant.id)} layout="rail" priority={i < 4} />)}{!resource.loading && !top.length && <p className="muted">No open restaurants match your choices right now.</p>}</div></section>
      <section className="browse-genie" aria-labelledby="genie-band-title"><div className="browse-genie-title"><Icon name="spark" /><h2 id="genie-band-title">Tell Genie what you feel like</h2></div><form onSubmit={event => { event.preventDefault(); if (draft.trim()) openGenie(draft.trim()); }}><label className="sr-only" htmlFor="genie-craving">Tell Genie what you feel like</label><input id="genie-craving" value={draft} onChange={event => setDraft(event.target.value)} placeholder="Something spicy under ₹300" maxLength={1000} /><Button variant="genie" type="submit" aria-label="Ask Genie" disabled={!draft.trim()}><Icon name="send" /></Button></form><div className="browse-genie-examples">{['Something spicy under ₹300', 'A quick vegetarian lunch', 'Something sweet'].map(example => <Chip key={example} onClick={() => openGenie(example)}>{example}</Chip>)}</div><p>Genie only suggests food that fits your diet, allergies and budget.</p></section>
    </>}
    <section aria-labelledby={q ? 'search-results-title' : 'open-restaurants'}>
      <div className="browse-section-title"><h2 id={q ? 'search-results-title' : 'open-restaurants'}>{q ? 'Matching restaurants' : 'Restaurants open now'}</h2>{!resource.loading && <span className="muted">{q ? results.length : open.length} {((q ? results : open).length === 1) ? 'restaurant' : 'restaurants'}</span>}</div>
      {filters}
      {resource.loading ? <div className={q ? 'browse-search-loading' : 'browse-restaurant-grid'}>{Array.from({ length: q ? 3 : 8 }, (_, i) => <Skeleton key={i} label="Loading restaurants" variant={q ? 'dish-card' : 'restaurant-card'} />)}</div> : resource.error ? <div><ErrorNotice message="Restaurants couldn't load. Check your connection and try again." /><Button variant="secondary" onClick={resource.retry}>Try again</Button></div> : <>
        {reason && <p className="notice" role="status">{reason}</p>}
        {!results.length ? <EmptyState title="No restaurants match your choices. Try dosa, biryani or a different city or filter." action={<><Button variant="genie" onClick={() => openGenie(q || undefined)}>Ask Genie</Button><Link href={`/?${new URLSearchParams({ city })}`} className="button secondary">Clear search and filters</Link></>} /> : q ? results.map(searchBlock) : <div className="browse-restaurant-grid">{open.map(item => <div key={item.restaurant.id}><RestaurantCard item={item} href={menuHref(item.restaurant.id)} layout="grid" />{deliveryNote(item)}</div>)}</div>}
      </>}
    </section>
    {!q && !resource.loading && closed.length > 0 && <section className="browse-closed" aria-labelledby="closed-restaurants"><h2 id="closed-restaurants">Closed now</h2><div className="browse-restaurant-grid">{closed.map(item => <RestaurantCard key={item.restaurant.id} item={item} href={menuHref(item.restaurant.id)} layout="grid" />)}</div></section>}
    {q && !resource.loading && !resource.error && <p><Button variant="text" onClick={() => openGenie(q)}>Not what you wanted? Ask Genie</Button></p>}
  </main>;
}
