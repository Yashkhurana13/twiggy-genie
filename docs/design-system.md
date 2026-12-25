# Twiggy design system

Twiggy looks and works like the food apps people in India already use. Food photos sell the food, one tap adds a dish, and the bill is always one step away. This file is the single source for how it looks. Pages use these tokens and parts; they never invent their own colours, sizes or spacing.

What we learned from other apps, without copying their brand, artwork or offers:

| Pattern | Used for |
|---|---|
| Round food photos under "What's on your mind?" | Start from a craving, not a form |
| Large photo cards with a green rating badge and time | Compare restaurants at a glance |
| Add button sitting on the dish photo | Add with one tap |
| Cart bar that stays on screen | Never lose the order |
| Trust marks next to the food | "Checked for your diet and allergies", which our code really does |

Never show invented offers, discounts, reviews, order counts, delivery partners or fees.

## Tokens

All tokens live in `src/components/twiggy.css` under `:root`. Component CSS may use only these. Raw hex colours, raw font sizes and spacing off the scale are not allowed outside that file.

### Colour

| Token | Value | Use |
|---|---|---|
| `--brand` | `#4A2052` | Wordmark, main button, active state |
| `--brand-strong` | `#37173D` | Main button on hover |
| `--brand-soft` | `#F4EDF6` | Selected chip, quiet highlight |
| `--genie` | `#FFC247` | Genie only, nowhere else |
| `--genie-soft` | `#FFF4DB` | Genie band and messages |
| `--ink` | `#1F1A22` | Main text |
| `--ink-2` | `#5E5664` | Second line text |
| `--ink-3` | `#776E7D` | Hints, disabled text |
| `--line` | `#E9E5EB` | Dividers and card edges |
| `--page` | `#F6F4F7` | Page background on cart, orders, account |
| `--surface` | `#FFFFFF` | Cards, header, home and menu background |
| `--veg` | `#16794A` | Veg mark, rating badge, Add, "checked" |
| `--veg-soft` | `#E9F5EE` | Checked note background |
| `--nonveg` | `#A8322A` | Non-veg mark |
| `--egg` | `#8A5D08` | Egg mark |
| `--danger` | `#B3261E` | Errors, cancel |
| `--danger-soft` | `#FDEEEC` | Error background |

Text on every background keeps at least 4.5:1 contrast.

### Type

Figtree for everything. Bricolage Grotesque only for the wordmark, the home greeting and the order status line.

| Token | Size / line | Weight | Use |
|---|---|---|---|
| `--text-display` | 32/38, 26/32 on phones | 800 | Page title |
| `--text-title` | 22/28, 20/26 on phones | 700 | Section title |
| `--text-heading` | 18/24 | 700 | Card title |
| `--text-body` | 16/24 | 400 | Text |
| `--text-label` | 15/20 | 600 | Buttons, chips, prices in lists |
| `--text-small` | 14/20 | 500 | Second line |
| `--text-micro` | 12/16 | 600 | Badges only |

Prices use `font-variant-numeric: tabular-nums`.

### Space, shape, depth, motion

- Space: `--s1` 4, `--s2` 8, `--s3` 12, `--s4` 16, `--s5` 24, `--s6` 32, `--s7` 48, `--s8` 64.
- Page width: 1200 with 24 side padding, 16 on phones. Sections are `--s7` apart, `--s6` on phones.
- Radius: `--r-sm` 8 (fields, small buttons), `--r-md` 12 (buttons, dish photos), `--r-lg` 16 (cards, restaurant photos), `--r-full`.
- Shadow: `--shadow-1` `0 1px 2px rgb(31 26 34 / .06)`, `--shadow-2` `0 6px 20px rgb(31 26 34 / .10)`, `--shadow-3` `0 16px 48px rgb(31 26 34 / .18)`. Cards rest flat; depth is for things that float.
- Ease: `--ease-out` `cubic-bezier(.23,1,.32,1)`, `--ease-drawer` `cubic-bezier(.32,.72,0,1)`. Press 120ms, hover 160ms, dialog 200ms, Genie panel 260ms.
- Every button presses to `scale(.97)`. Hover effects sit inside `@media (hover:hover) and (pointer:fine)`. With reduced motion, only opacity and colour change. Things the keyboard opens don't animate.
- Touch targets are at least 44 by 44.

## Parts

Shared parts live in `src/components/ui.tsx` and `twiggy.css`.

| Part | Rules |
|---|---|
| Button | `primary` brand fill, `secondary` white with line, `text`, `genie`. Heights 48 and 40. States: rest, hover, press, focus ring, busy (spinner keeps the width), disabled |
| AddButton | White, `--veg` text, line border, `--shadow-2`, "ADD", 104×40 on a dish photo. Turns into a stepper of the same size with a `--veg` fill, so nothing moves |
| RatingBadge | `--veg` fill, white star and number, radius 6. Below 3.5 it is `--egg` |
| VegMark | The square and dot used in India. Always first, before the dish name |
| FoodPhoto | Local WebP with srcset, fixed ratio, `object-fit: cover`, `--line` while loading, lazy below the first screen, `alt=""` when the name is next to it |
| RestaurantCard | Photo 16:10 with radius 16. "from ₹228" in white on a dark fade at the photo's foot. Below: name, badge, time, cuisine. Hover zooms the photo to 1.04. Closed: grey photo and "Opens 10:00" |
| DishCard | Photo square on the right, 144 (120 on phones), AddButton half over its bottom edge. Left: VegMark, name, price, rating and time, spice, allergens |
| Chip | 40 high, full radius. Selected: `--brand-soft`, brand border and a small × |
| Field | 48 high, label above, error below |
| CartBar | Phones: above the bottom bar. Computers: centred, 560 wide. Shows items, total, "View cart". Slides up once when the first item is added |
| Toast | Bottom centre, one at a time |
| Skeleton | Same shape as the real card, so nothing jumps |
| Empty state | A food photo, one line, one button |

## Pages

**Header.** Computers: 72 high, sticky, white. Wordmark, address with a pin and arrow, wide search field with an icon, Ask Genie, Orders, Cart with a count badge, Account. Phones: address and account on the first row, search field on the second, five-item bottom bar with Genie raised in the centre.

**Home.** "What's on your mind?" round photos (search that food) → "Top rated in <city>" side-scrolling cards → Genie band with an example box you can type in → "Restaurants open now" with sticky filter chips and a grid of four, three, two or one → closed places last. Search results show each restaurant with its matching dish photos.

**Restaurant.** Header card with a wide photo, name, cuisine, badge, time, hours. "Checked for vegetarian, no peanuts" note. Sticky row with menu search and Veg only. "Recommended": up to six different foods as DishCards. "Full menu": one block per food with its photo, then its sizes as rows with price and Add. Computers get a list of foods on the left that follows the scroll.

**Cart.** Grey page, white cards. Left: address card, then items with small photos and steppers. Right, sticky: "Bill details" with item total and To pay, the checked note, and one main button that always shows the amount.

**Orders and order page.** Status line, five-step bar with icons, time, photos of the food, bill, Cancel and Order again. Past orders are cards with photo, items, total and Order again.

**Account.** Left menu on computers, tabs on phones: Profile, Food preferences, Address, Connected apps.

**Sign in.** Two halves on computers: food photo left, form right. Phones: short photo, then the form.

**Genie.** Panel 420 wide, full screen on phones. Options are photo cards. The bill and order cards use the same parts as the website.

## Photos

Every food in the menu has one photo in `public/food/`. All are free to use and come from Wikimedia Commons. Authors and licences are on the `/credits` page. They show the kind of food, not the exact plate, and the site says so.
