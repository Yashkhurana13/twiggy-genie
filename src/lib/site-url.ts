import { headers } from 'next/headers';

function origin(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
      && url.pathname === '/' && !url.search && !url.hash) return url.origin;
  } catch { /* Invalid deployment or request hosts fall back below. */ }
}

export async function siteUrl(): Promise<string> {
  const production = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const canonical = production && origin(production.includes('://') ? production : `https://${production}`);
  if (canonical) return canonical;
  const request = await headers();
  const host = request.get('host');
  const protocol = request.get('x-forwarded-proto') === 'http' || host?.startsWith('localhost') || host?.startsWith('127.0.0.1') ? 'http' : 'https';
  return (host && origin(`${protocol}://${host}`)) || 'http://localhost:3000';
}
