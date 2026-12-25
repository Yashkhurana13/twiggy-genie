import type { MetadataRoute } from 'next';
import { siteUrl } from '@/lib/site-url';

export default async function robots(): Promise<MetadataRoute.Robots> {
  return {
    rules: { userAgent: '*', allow: '/', disallow: ['/api', '/mcp', '/cart', '/orders', '/account', '/signin'] },
    sitemap: `${await siteUrl()}/sitemap.xml`,
  };
}
