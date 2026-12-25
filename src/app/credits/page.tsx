import credits from '@/lib/food-credits.json';
import { FoodPhoto } from '@/components/food-photo';

export const metadata = { title: 'Photo credits · Twiggy' };
type Credit = { slug: string; food: string; title: string; author: string; license: string; licenseUrl: string; sourceUrl: string };

export default function CreditsPage() {
  return <main id="main" className="page-content credits-page"><h1>Photo credits</h1><p>Photos show the kind of food, not the exact plate. They were resized and cropped for this site.</p><ul className="credits-list">{(credits as Credit[]).map(credit => <li key={credit.slug}><FoodPhoto food={credit.slug} ratio="1 / 1" sizes="96px" /><div><h2>{credit.food}</h2><p>{credit.title} · {credit.author}</p><div className="credits-links"><a href={credit.licenseUrl}>{credit.license}</a><a href={credit.sourceUrl}>Source</a></div></div></li>)}</ul></main>;
}
