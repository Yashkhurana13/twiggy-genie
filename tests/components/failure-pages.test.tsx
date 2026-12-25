// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import NotFound from '@/app/not-found';
import ErrorPage from '@/app/error';
import GlobalError from '@/app/global-error';

vi.mock('next/font/google', () => ({
  Bricolage_Grotesque: () => ({ variable: 'heading-font' }),
  Figtree: () => ({ variable: 'body-font' }),
}));

afterEach(cleanup);

it('explains a missing page and provides a Home link', () => {
  render(<NotFound />);
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Page not found');
  expect(screen.getByText('This page may have moved, or the link may be incorrect.')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Home' }).getAttribute('href')).toBe('/');
});

it('recovers a failed segment without displaying error details', () => {
  const retry = vi.fn();
  const view = render(<ErrorPage error={new Error('password: secret@example.test')} retry={retry} />);
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('We couldn’t load this page');
  expect(screen.getByRole('link', { name: 'Home' }).getAttribute('href')).toBe('/');
  expect(view.container.textContent).not.toContain('secret');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(retry).toHaveBeenCalledOnce();
});

it('provides an independent document and working retry after a root failure', () => {
  const retry = vi.fn();
  const props = { error: { message: 'private details', digest: 'private-digest' }, retry };
  const markup = renderToStaticMarkup(<GlobalError {...props} />);
  expect(markup).toContain('<html lang="en"');
  expect(markup).toContain('<body>');
  expect(markup).not.toContain('private');
  // Render the document in its proper container so React can attach the retry handler.
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const doc = frame.contentDocument!;
  const view = render(<GlobalError {...props} />, { container: doc, baseElement: doc.documentElement });
  const page = within(doc.documentElement);
  expect(doc.documentElement.className).toContain('body-font');
  expect(doc.documentElement.className).toContain('heading-font');
  expect(page.getByRole('heading', { level: 1 }).textContent).toBe('Twiggy couldn’t load');
  expect(page.getByRole('link', { name: 'Home' }).getAttribute('href')).toBe('/');
  fireEvent.click(page.getByRole('button', { name: 'Try again' }));
  expect(retry).toHaveBeenCalledOnce();
  view.unmount();
  frame.remove();
});
