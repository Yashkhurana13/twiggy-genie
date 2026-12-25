'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { BrowseMenuOut } from '@/core/schemas';
import type { Allergen, Diet } from '@/core/types';
import { ApiError, rupees } from '@/lib/chat-client';
import { foodSlug, groupFoods, recommendedFoods, variantName } from '@/lib/food';
import { useStore } from './store';
import { Button, Chip, EmptyState, ErrorNotice, Price, RailArrows, RatingBadge, Skeleton, VegMark } from './ui';
import { useBrowseResource } from './browse-resource';
import { DishAction } from './dish-action';
import { DishCard } from './dish-card';
import { FoodPhoto } from './food-photo';
import { Icon } from './icons';

const allergens: Record<Allergen, string> = { peanut: 'peanuts', tree_nut: 'tree nuts', dairy: 'dairy', gluten: 'gluten', soy: 'soy', egg: 'egg', shellfish: 'shellfish', fish: 'fish' };
const diets: Record<Diet, string> = { veg: 'vegetarian', jain: 'Jain', eggetarian: 'vegetarian and egg', nonveg: '' };
function profileDescription(rules: NonNullable<BrowseMenuOut['profile_rules']>) {
  return [diets[rules.diet], ...rules.allergens.map(allergen => `no ${allergens[allergen]}`)].filter(Boolean).join(', ');
}

export default function RestaurantMenu({ id }: { id: string }) {
  const { user, ready, cart, signInPath } = useStore();
  const params = useSearchParams();
  const from = params.get('from');
  const back = from === '/' || from?.startsWith('/?') ? from : '/';
  const resource = useBrowseResource<BrowseMenuOut>(`/api/browse/${encodeURIComponent(id)}`, JSON.stringify(user), ready);
  const [query, setQuery] = useState('');
  const [vegOnly, setVegOnly] = useState(false);
  const [sort, setSort] = useState('recommended');
  const [activeFood, setActiveFood] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const menuDialog = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const recommendedRow = useRef<HTMLDivElement>(null);
  const clearFilters = () => { setQuery(''); setVegOnly(false); setSort('recommended'); };
  const count = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  const data = resource.data;
  const checkedFor = data?.signed_in && data.profile_rules ? profileDescription(data.profile_rules) : '';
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
  const groups = groupFoods(dishes).map((group, index) => ({ ...group, id: `food-${foodSlug(group.name)}-${index}` }));
  const groupIds = groups.map(group => group.id).join('|');
  const firstFood = groups[0]?.id;
  const filtering = Boolean(query.trim() || vegOnly || sort !== 'recommended');
  const recommended = recommendedFoods(data?.dishes ?? []);
  const signInNext = `/restaurants/${encodeURIComponent(id)}`;
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      const current = entries.filter(entry => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (current) setActiveFood(current.target.id);
    }, { rootMargin: '-20% 0px -60% 0px', threshold: 0 });
    for (const id of groupIds.split('|')) { const section = document.getElementById(id); if (section) observer.observe(section); }
    return () => observer.disconnect();
  }, [groupIds]);
  useEffect(() => {
    if (!menuOpen || resource.loading) return;
    const previous = document.activeElement;
    const dialog = menuDialog.current;
    dialog?.querySelector<HTMLElement>('button,a')?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setMenuOpen(false); }
      if (event.key !== 'Tab') return;
      const items = [...(dialog?.querySelectorAll<HTMLElement>('button,a') ?? [])];
      const first = items[0], last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    const contain = (event: FocusEvent) => { if (event.target instanceof Node && !dialog?.contains(event.target)) dialog?.querySelector<HTMLElement>('button,a')?.focus(); };
    document.addEventListener('keydown', trap);
    document.addEventListener('focusin', contain);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', trap);
      document.removeEventListener('focusin', contain);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [menuOpen, resource.loading]);
  const foodLinks = groups.map(group => <a key={group.id} href={`#${group.id}`} aria-current={(groups.some(group => group.id === activeFood) ? activeFood : firstFood) === group.id ? 'location' : undefined} onClick={() => {
    setActiveFood(group.id); setMenuOpen(false);
    // Focus the chosen section after the modal restores the trigger's focus.
    requestAnimationFrame(() => document.getElementById(`${group.id}-title`)?.focus());
  }}><span>{group.name}</span><span>{group.dishes.length}</span></a>);
  const missing = resource.error instanceof ApiError && resource.error.status === 404;
  return <main id="main" className={`page-content menu-page ${count > 0 ? 'menu-page--with-cart' : ''}`}>
    <Link href={back} className="menu-back"><Icon name="arrow-left" />Back to results</Link>
    {resource.loading ? <div><div className="menu-header-skeleton"><Skeleton label="Loading restaurant" variant="restaurant-header" /></div>{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} label="Loading menu" variant="dish-card" />)}</div> : missing ? <section><h1>Restaurant not found</h1><EmptyState title="This restaurant is unavailable. Choose another place to order from." action={<Link className="button primary" href="/">Browse restaurants</Link>} /></section>
      : resource.error || !data ? <div><h1>Menu unavailable</h1><ErrorNotice message="The menu couldn't load. Check your connection and try again." /><Button variant="secondary" onClick={resource.retry}>Try again</Button></div> : <>
        <header className="menu-restaurant-header"><FoodPhoto restaurantId={id} ratio="4 / 3" sizes="(max-width: 760px) 100vw, 380px" priority /><div className="menu-restaurant-description"><h1>{data.restaurant.name}</h1><p className="menu-restaurant-details"><span>{data.restaurant.cuisine}</span><RatingBadge rating={data.restaurant.rating} />{eta !== null && <span><Icon name="clock" size={16} /><span aria-hidden="true">{eta} min</span><span className="sr-only">{eta} minutes</span></span>}<span>{data.restaurant.is_open ? closingTime ? `Open until ${closingTime}` : data.restaurant.open_hours : `Closed now · ${data.restaurant.open_hours}`}</span></p>{data.signed_in && data.profile_rules ? (checkedFor || hidden > 0) && <div className="menu-safety"><Icon name="shield-check" /><div>{checkedFor && <p>Checked for: {checkedFor}</p>}{hidden > 0 && <p>{hiddenLabel} because of your diet or allergies</p>}</div></div> : <p className="menu-guest"><Link href={signInPath(signInNext)}>Sign in</Link> to hide dishes that don&apos;t fit your diet or allergies.</p>}</div></header>
        {user && data.restaurant.deliverable === false && <div className="notice"><p>{data.restaurant.name} doesn&apos;t deliver to your address in {user.city}.</p><Link href="/">See restaurants in {user.city}</Link></div>}

        <div className="menu-tools"><label className="menu-search"><span className="sr-only">Search within the menu</span><Icon name="search" /><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Find a dish" /></label><Chip selected={vegOnly} onClick={() => setVegOnly(value => !value)}>Veg only</Chip><label className="menu-sort"><span className="sr-only">Sort dishes</span><select value={sort} onChange={event => setSort(event.target.value)}><option value="recommended">Recommended</option><option value="rating">Rating</option><option value="price">Price low to high</option><option value="fastest">Delivery time</option></select></label></div>
        {!filtering && recommended.length > 0 && <section className="menu-recommended" aria-labelledby="recommended-title"><div className="browse-section-title"><h2 id="recommended-title">Recommended</h2><RailArrows rail={recommendedRow} label="recommended dishes" /></div><div ref={recommendedRow} className="menu-recommended-rail" tabIndex={0} aria-label="Recommended dishes">{recommended.map(dish => <DishCard key={dish.id} dish={dish} restaurant={data.restaurant} layout="row" signInNext={signInNext} />)}</div></section>}
        <section className="menu-full" aria-labelledby="full-menu-title"><h2 id="full-menu-title">Full menu</h2>{!dishes.length ? <EmptyState title={data.dishes.length ? 'No dishes match your choices. Try a different menu search or turn off Veg only.' : 'No dishes are available for your current preferences. Browse another restaurant or check back later.'} action={data.dishes.length ? <Button variant="secondary" onClick={clearFilters}>Clear menu filters</Button> : <Link className="button secondary" href="/">Browse restaurants</Link>} /> : <div className="menu-layout">
          <nav className="menu-food-nav" aria-label="Foods in this menu">{foodLinks}</nav>
          <div className="menu-foods">{groups.map(group => {
            const commonAllergens = group.dishes.every(dish => [...dish.allergens].sort().join() === [...group.dishes[0].allergens].sort().join());
            const sameVeg = group.dishes.every(dish => dish.veg_type === group.dishes[0].veg_type);
            return <section key={group.id} id={group.id} className="menu-food-group" aria-labelledby={`${group.id}-title`}>
              {group.dishes.length === 1 ? <DishCard dish={group.dishes[0]} restaurant={data.restaurant} layout="row" signInNext={signInNext} headingId={`${group.id}-title`} /> : <>
                <header className="menu-food-header"><FoodPhoto food={group.name} ratio="1 / 1" sizes="96px" /><div><div className="menu-food-name">{sameVeg && <VegMark type={group.dishes[0].veg_type} />}<h3 id={`${group.id}-title`} tabIndex={-1}>{group.name}</h3></div><p>{group.dishes.length} options</p>{commonAllergens && group.dishes[0].allergens.length > 0 && <p className="menu-allergens">Contains {group.dishes[0].allergens.map(allergen => allergens[allergen]).join(', ')}</p>}</div></header>
                {group.dishes.map(dish => <article key={dish.id} className="menu-variant" aria-label={`${dish.name}, ${rupees(dish.price)}, rated ${dish.rating}`}><div className="menu-variant-info"><div className="menu-food-name">{!sameVeg && <VegMark type={dish.veg_type} />}<h4>{variantName(dish.name) ?? dish.name}</h4></div><div className="dish-card-meta"><RatingBadge rating={dish.rating} /><span><Icon name="clock" size={16} />{dish.eta_minutes} min</span>{dish.spice_level >= 3 && <span><Icon name="flame" size={16} />{dish.spice_level === 3 ? 'Spicy' : dish.spice_level === 4 ? 'Very spicy' : 'Extra hot'}</span>}</div>{!commonAllergens && dish.allergens.length > 0 && <p className="menu-allergens">Contains {dish.allergens.map(allergen => allergens[allergen]).join(', ')}</p>}</div><div className="menu-variant-action"><Price value={dish.price} /><DishAction dish={dish} isOpen={data.restaurant.is_open} deliverable={data.restaurant.deliverable} signInNext={signInNext} /></div></article>)}
              </>}
            </section>;
          })}</div>
        </div>}</section>
        {groups.length > 0 && <button ref={menuButton} className={`button primary menu-mobile-button ${count > 0 ? 'menu-mobile-button--with-cart' : ''}`} aria-expanded={menuOpen} aria-haspopup="dialog" onClick={() => setMenuOpen(true)}><Icon name="chef-hat" />Menu</button>}
        {menuOpen && <div className="menu-dialog-backdrop" onClick={event => { if (event.target === event.currentTarget) setMenuOpen(false); }}><div ref={menuDialog} className="menu-dialog" role="dialog" aria-modal="true" aria-labelledby="menu-dialog-title"><div className="browse-section-title"><h2 id="menu-dialog-title">Menu</h2><Button variant="text" aria-label="Close menu" onClick={() => setMenuOpen(false)}><Icon name="close" /></Button></div><nav aria-label="Choose a food">{foodLinks}</nav></div></div>}
      </>}
    {user && count > 0 && cart && <div className="browse-cart-bar"><Link href="/cart"><strong>{count} {count === 1 ? 'item' : 'items'} · {rupees(cart.total)}</strong><span>View cart<Icon name="chevron-right" /></span></Link></div>}
  </main>;
}
