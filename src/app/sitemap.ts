import type { MetadataRoute } from 'next';
import { publicPages } from '@/lib/public-pages';
import { siteUrl } from '@/lib/site-url';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = await siteUrl();
  return publicPages
    .map(path => ({ url: `${base}${path}` }));
}
