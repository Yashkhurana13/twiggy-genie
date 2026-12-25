import { redirect } from 'next/navigation';
export const metadata = { title: 'Genie · Twiggy' };
export default async function ChatPage({ searchParams }: { searchParams: Promise<{ mock?: string }> }) {
  const params = await searchParams;
  const mock = process.env.NODE_ENV === 'development' && params.mock === '1';
  redirect(mock ? '/?genie=1&mock=1' : '/?genie=1');
}
