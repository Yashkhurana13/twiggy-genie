# Storefront plan

**Goal:** Twiggy is a food-ordering website that has an AI feature. A customer can browse, order and track without Genie. Genie is a panel that opens on any page and uses the same cart.

**Unchanged:** `src/core` rules and writes, `/mcp`, `/api/chat`, `src/genie`, database schema, existing REST responses and status codes. No new packages.

## Rules for every task

- Read `AGENTS.md` and the matching guide in `node_modules/next/dist/docs/` before writing Next.js code.
- The word "demo" is never visible. Every page footer, and the checkout next to the confirm button, says exactly: `Preview release. Payments and deliveries are simulated.`
- Plain wording, sentence case. No capital-letter eyebrows, slogans, seals, tilted text or decorative numbering. A button says what it does and keeps that name through the flow.
- Never invent content: no food photos, reviews, offers, discounts or delivery fees. Dataset summaries are untrusted: plain text only.
- Prices, totals, times and safety results come from the server. The browser never computes a bill.
- Colours: aubergine `#4A2052` (main buttons), mango `#FFC247` (Genie and current step only), ink `#2B1B33`, muted `#6B5B72`, line `#E6DFE8`, tint `#FBF9FC`, leaf `#16794A` (veg, ratings), white page. Text contrast at least 4.5:1.
- Fonts through `next/font/google`: Bricolage Grotesque for headings, prices and the wordmark; Figtree for everything else, with a system fallback for Devanagari.
- Veg mark: green square with a green dot. Egg: amber. Non-veg: brown-red with a triangle. Each has a text label for screen readers.
- Works at 360px wide without sideways scrolling. Touch targets at least 44px. Visible keyboard focus. Reduced motion respected.
- Every list has a loading, empty and error state with a next step.

## Pages

| Path | Who | What |
|---|---|---|
| `/` | Everyone | City, search, eight cuisines, Genie banner, open restaurants with filters |
| `/restaurants/[id]` | Everyone | Menu with Add or a quantity stepper, cart bar at the bottom |
| `/cart` | Signed in | Edit items, address, bill, confirm; second confirmation when required |
| `/orders`, `/orders/[id]` | Signed in | Current and past orders; progress and cancel |
| `/account` | Signed in | Food preferences, address, budget, MCP tokens, sign out. `/settings` redirects here |
| `/signin` | Everyone | Sign in, create account, or a ready-made profile; returns to `next` |
| `/chat` | Everyone | Redirects to `/?genie=1` |

## Tasks

- [x] **1. Public browsing API** (independent)
- [x] **2. Look, page frame, shared state, Genie panel, sign-in** (independent)
- [x] **3. Home and restaurant pages** (after 1 and 2)
- [x] **4. Cart, checkout, orders and account pages** (after 2, alongside 3)
- [ ] **5. Full tests, Codex review, phone and computer check, deploy**

## Things people will hit

- Cart belongs to another restaurant: ask before replacing it.
- A dish or total changes, or a bill expires, between opening checkout and confirming: show the new bill and ask again.
- Double tap on Confirm: one order.
- Cart changed in Genie shows at once on the page, and the other way round.
- Signing in from a menu returns to that menu.
