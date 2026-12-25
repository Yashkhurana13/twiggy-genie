// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import * as layout from '@/app/layout';

vi.mock('next/font/google', () => ({
  Bricolage_Grotesque: () => ({ variable: '--font-heading' }),
  Figtree: () => ({ variable: '--font-body' }),
}));

describe('site metadata', () => {
  it('describes food ordering and Genie in page and sharing metadata', () => {
    const description = 'Order food online from restaurants in your city, with Genie to help you choose.';
    expect(layout).toMatchObject({
      dynamic: 'force-dynamic',
      metadata: { description, openGraph: { title: 'Order food online · Twiggy', description } },
      viewport: { themeColor: '#4A2052' },
    });
  });

  it('provides a valid SVG icon without scripts or external hrefs', () => {
    const source = readFileSync('src/app/icon.svg', 'utf8');
    const svg = new DOMParser().parseFromString(source, 'image/svg+xml');
    expect(svg.documentElement.localName).toBe('svg');
    expect(svg.querySelector('parsererror, script')).toBeNull();
    for (const element of svg.querySelectorAll('*')) {
      for (const attribute of element.attributes) {
        if (attribute.localName.toLowerCase() === 'href') {
          expect(attribute.value).toMatch(/^#/);
        }
      }
    }
  });
});
