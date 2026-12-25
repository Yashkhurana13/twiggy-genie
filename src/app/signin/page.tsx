import SignIn from '@/components/landing';
import { DEMO_ACCOUNT } from '@/core/demo-account';
export const metadata = { title: 'Sign in · Twiggy' };
export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return <SignIn next={next} demoAccount={DEMO_ACCOUNT} />;
}
