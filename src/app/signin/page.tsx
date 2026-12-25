import SignIn from '@/components/landing';
export const metadata = { title: 'Sign in · Twiggy' };
export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return <SignIn next={next} />;
}
