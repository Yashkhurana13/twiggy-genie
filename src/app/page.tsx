import Landing from '@/components/landing';
export const metadata = { title: 'Twiggy · Good food, sorted' };
export default async function Home({ searchParams }: { searchParams: Promise<{ signin?: string }> }) {
  const params = await searchParams;
  return <Landing pleaseSignIn={params.signin === '1'} />;
}
