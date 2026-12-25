import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = (file: string) => readFileSync(`src/components/${file}`, 'utf8');

it('sizes the shell container to the page remaining beside Genie without layout or paint containment', () => {
  const source = css('shell.module.css');
  expect(source).toMatch(/\.page\s*\{[^}]*container-type:\s*inline-size/);
  expect(source).toMatch(/\.page\s*\{[^}]*container-name:\s*site/);
  // Inline-size containment leaves fixed cart bars, Menu and dialogs viewport-relative.
  expect(source).not.toMatch(/contain:\s*(?:layout|paint|strict|content)|container-type:\s*size\b/);
  expect(source).toMatch(/@container\s+site\s*\(max-width:\s*1100px\)/);
  expect(source).not.toMatch(/max-width:\s*(?:1520|1320|1180|1020)px/);
});

it.each(['cart.module.css', 'order-detail.module.css', 'orders.module.css', 'settings.module.css'])(
  '%s responds to available page width', file => {
    const source = css(file);
    expect(source).toMatch(/@container\s+site\s*\(max-width:\s*760px\)/);
  },
);

it('stacks the cart and account columns using content width and protects narrow cart rows', () => {
  expect(css('cart.module.css')).toMatch(/@container\s+site\s*\(max-width:\s*760px\)\s*\{\s*\.columns\s*\{\s*grid-template-columns:\s*minmax\(0,1fr\)/);
  expect(css('cart.module.css')).toMatch(/@container\s+site\s*\(max-width:\s*360px\)/);
  expect(css('settings.module.css')).toMatch(/@container\s+site\s*\(max-width:\s*760px\)[\s\S]*?\.layout\s*\{\s*grid-template-columns:\s*minmax\(0,1fr\)/);
});

it('stacks account diet choices in narrow desktop content as well as on phones', () => {
  expect(css('settings.module.css')).toMatch(/@container\s+site\s*\(max-width:\s*400px\)[\s\S]*?\.page\s+fieldset\[aria-label="Diet"\]\s*>\s*div\s*\{\s*grid-template-columns:\s*minmax\(0,1fr\)/);
});

it('uses content queries for browse grids, menu layout and shared food cards', () => {
  const source = css('twiggy.css');
  for (const width of [1100, 900, 760, 600]) {
    expect(source).toMatch(new RegExp(`@container\\s+site\\s*\\(max-width:\\s*${width}px\\)`));
  }
  expect(source).toMatch(/@container\s+site\s*\(max-width:\s*760px\)[\s\S]*?\.menu-layout\s*\{\s*display:\s*block/);
  expect(source).toMatch(/@container\s+site\s*\(max-width:\s*760px\)[\s\S]*?\.dish-card\s*\{/);
  expect(source).not.toMatch(/flex-basis:\s*calc\(100vw/);
});
