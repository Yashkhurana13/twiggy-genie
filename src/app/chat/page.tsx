import Chat from '@/components/chat';
export const metadata = { title: 'Genie · Twiggy' };
export default async function ChatPage({ searchParams }: { searchParams: Promise<{ mock?: string }> }) {
  const params = await searchParams;
  const mock = process.env.NODE_ENV === 'development' && params.mock === '1';
  return <Chat key={mock ? 'fixture' : 'live'} mock={mock} />;
}
