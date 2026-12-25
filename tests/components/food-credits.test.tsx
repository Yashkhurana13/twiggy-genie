// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import CreditsPage from '@/app/credits/page';

vi.mock('@/lib/food-credits.json', () => ({ default: [{ slug: 'masala-dosa', food: 'Masala Dosa', title: 'Breakfast dosa', author: 'Example photographer', license: 'CC BY-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/', sourceUrl: 'https://commons.wikimedia.org/wiki/File:Example.jpg' }] }));
afterEach(cleanup);

it('renders photo attribution from the credits data with both licence and source links', () => {
  const view = render(<CreditsPage />);
  expect(screen.getByRole('heading', { name: 'Photo credits' })).toBeTruthy();
  expect(screen.getByText('Photos show the kind of food, not the exact plate. They were resized and cropped for this site.')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Masala Dosa' })).toBeTruthy();
  expect(screen.getByText('Breakfast dosa · Example photographer')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'CC BY-SA 4.0' }).getAttribute('href')).toBe('https://creativecommons.org/licenses/by-sa/4.0/');
  expect(screen.getByRole('link', { name: 'Source' }).getAttribute('href')).toBe('https://commons.wikimedia.org/wiki/File:Example.jpg');
  expect(view.container.querySelector('img')?.getAttribute('src')).toBe('/food/masala-dosa-800.webp');
});
