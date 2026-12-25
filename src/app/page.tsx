import Link from 'next/link';
import { redirect } from 'next/navigation';
export const metadata = { title: 'Twiggy · Food ordering' };
export default async function Home({ searchParams }: { searchParams: Promise<{ signin?: string }> }) {
  const params = await searchParams;
  if (params.signin === '1') redirect('/signin');
  return <main id="main" className="page-content"><h1>Order food with Twiggy</h1><Link className="button genie-button" href="/?genie=1">Ask Genie</Link></main>;
}
