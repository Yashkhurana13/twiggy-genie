'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { BrowseMenuOut } from '@/core/schemas';
import type { Allergen, Diet } from '@/core/types';
import { ApiError, rupees } from '@/lib/chat-client';
import { useStore } from './store';
import { ErrorNotice, Price, Skeleton, VegMark } from './ui';
import { useBrowseResource } from './browse-resource';
import { DishAction } from './dish-action';
import styles from './restaurant-menu.module.css';

const allergens: Record<Allergen, string> = { peanut: 'peanuts', tree_nut: 'tree nuts', dairy: 'dairy', gluten: 'gluten', soy: 'soy', egg: 'egg', shellfish: 'shellfish', fish: 'fish' };
const diets: Record<Diet, string> = { veg: 'vegetarian', jain: 'Jain', eggetarian: 'vegetarian and egg', nonveg: 'all diets' };
function profileDescription(rules: NonNullable<BrowseMenuOut['profile_rules']>) {
  return [diets[rules.diet], ...rules.allergens.map(allergen => `no ${allergens[allergen]}`)].join(', ');
}

export default function RestaurantMenu({ id }: { id: string }) {
  const { user, ready, cart } = useStore();
  const params = useSearchParams();
  const from = params.get('from');
  const back = from === '/' || from?.startsWith('/?') ? from : '/';
  const resource = useBrowseResource<BrowseMenuOut>(`/api/browse/${encodeURIComponent(id)}`, JSON.stringify(user), ready);
  const [query, setQuery] = useState('');
  const [vegOnly, setVegOnly] = useState(false);
  const [sort, setSort] = useState('recommended');
  const clearFilters = () => { setQuery(''); setVegOnly(false); setSort('recommended'); };
  const count = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  const data = resource.data;
  const hidden = data ? data.hidden_by_reason.DIET_BLOCKED + data.hidden_by_reason.ALLERGEN_BLOCKED : 0;
  // A dish can occur in both reason counts; the API does not supply the union.
  const hiddenMinimum = data ? Math.max(data.hidden_by_reason.DIET_BLOCKED, data.hidden_by_reason.ALLERGEN_BLOCKED) : 0;
  const hiddenLabel = hiddenMinimum !== hidden ? 'Some dishes are hidden' : `${hidden} ${hidden === 1 ? 'dish is' : 'dishes are'} hidden`;
  const closingTime = data?.restaurant.open_hours.match(/^(?:[01]\d|2[0-3]):[0-5]\d-((?:[01]\d|2[0-3]):[0-5]\d)$/)?.[1];
  const eta = data?.dishes.length ? Math.min(...data.dishes.map(dish => dish.eta_minutes)) : null;
  const name = data?.restaurant.name;
  useEffect(() => { if (name) document.title = `${name} · Twiggy`; }, [name]);
  const dishes = (data?.dishes ?? []).filter(dish => (!vegOnly || dish.veg_type === 'veg') && dish.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => sort === 'price' ? a.price - b.price : sort === 'fastest' ? a.eta_minutes - b.eta_minutes : b.rating - a.rating);
  const missing = resource.error instanceof ApiError && resource.error.status === 404;
  return <main id="main" className={`page-content ${styles.page}`}>
    <Link href={back} className={styles.back}><span aria-hidden="true">←&nbsp;</span>Back to results</Link>
    {resource.loading ? <Skeleton label="Loading menu" /> : missing ? <section className={styles.empty}><h1>Restaurant not found</h1><p>This restaurant is unavailable. Choose another place to order from.</p><Link className="button primary" href="/">Browse restaurants</Link></section>
      : resource.error || !data ? <div><h1>Menu unavailable</h1><ErrorNotice message="The menu couldn't load. Check your connection and try again." /><button className="button secondary" onClick={resource.retry}>Try again</button></div> : <>
        <header className={styles.restaurant}><h1>{data.restaurant.name}</h1><p className={styles.details}>{data.restaurant.cuisine} · <span className={styles.rating}>★ {data.restaurant.rating}</span>{eta !== null && <> · <span><span aria-hidden="true">{eta} min</span><span className="sr-only">{eta} minutes</span></span></>} · {data.restaurant.is_open ? closingTime ? `Open until ${closingTime}` : data.restaurant.open_hours : `Closed now · ${data.restaurant.open_hours}`}</p></header>
        {user && data.restaurant.deliverable === false && <div className="notice"><p>{data.restaurant.name} doesn&apos;t deliver to your address in {user.city}.</p><Link href="/">See restaurants in {user.city}</Link></div>}
        {data.signed_in && data.profile_rules ? <div className={styles.safety}><p>Showing dishes that fit: {profileDescription(data.profile_rules)}</p>{hidden > 0 && <p>{hiddenLabel} because of your diet or allergies</p>}</div> : <p className={styles.guest}>Sign in to hide dishes that don&apos;t fit your diet or allergies.</p>}
        <div className={styles.controls}>
          <label className={styles.search}><span className="sr-only">Search within the menu</span><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Find a dish" /></label>
          <label className={styles.veg}><input className="sr-only" type="checkbox" checked={vegOnly} onChange={event => setVegOnly(event.target.checked)} />Veg only</label>
          <label className={styles.sort}><span className="sr-only">Sort dishes</span><select value={sort} onChange={event => setSort(event.target.value)}><option value="recommended">Recommended</option><option value="price">Price low to high</option><option value="fastest">Fastest</option></select></label>
        </div>
        {!dishes.length ? <div className={styles.empty}><h2>No dishes match your choices</h2><p>{data.dishes.length ? 'Try a different menu search or turn off Veg only.' : 'No dishes are available for your current preferences. Browse another restaurant or check back later.'}</p>{data.dishes.length ? <button className="button secondary" onClick={clearFilters}>Clear menu filters</button> : <Link className="button secondary" href="/">Browse restaurants</Link>}</div> : <div className={styles.menu}>{dishes.map(dish => <article key={dish.id} className={styles.dish} aria-label={`${dish.name}, ${rupees(dish.price)}, rated ${dish.rating}`}>
          <div className={styles.dishInfo}><div className={styles.dishName}><VegMark type={dish.veg_type} /><h2>{dish.name}</h2></div><div className={styles.dishDetails}><Price value={dish.price} /><span className={styles.rating}>★ {dish.rating}</span><span><span aria-hidden="true">{dish.eta_minutes} min</span><span className="sr-only">{dish.eta_minutes} minutes</span></span>{dish.spice_level >= 3 && <span>{dish.spice_level === 3 ? 'Spicy' : dish.spice_level === 4 ? 'Very spicy' : 'Extra hot'}</span>}</div>{dish.allergens.length > 0 && <p className={styles.allergens}>Contains {dish.allergens.map(allergen => allergens[allergen]).join(', ')}</p>}</div>
          <DishAction dish={dish} isOpen={data.restaurant.is_open} deliverable={data.restaurant.deliverable} signInNext={`/restaurants/${encodeURIComponent(id)}`} />
        </article>)}</div>}
      </>}
    {user && count > 0 && cart && <div className={styles.cartBar}><Link href="/cart"><strong>{count} {count === 1 ? 'item' : 'items'} · {rupees(cart.total)}</strong><span>View cart →</span></Link></div>}
  </main>;
}
