# Twiggy Genie

Twiggy is a food-ordering website. You can search for dishes, open menus, fill a cart, check out and track orders without any AI.

Genie is the assistant inside it. Open **Ask Genie** on any page and say what you want in English, Hinglish or Hindi, by typing or by voice. Genie suggests three dishes that fit your diet, allergies and budget, shows you the bill, and orders only after you say yes. Genie and the website share the same cart.

**The AI suggests, our code checks, the user decides.**

> You: *kuch teekha khana hai, 300 ke andar*
> Genie: shows three spicy dishes, all vegetarian, peanut-free and under ₹300
> You: *doosra wala*
> Genie: shows the bill. *Confirm karein?*
> You: *haan*
> Genie: *Order ho gaya.*

This project was built for India AI Open Round 2. Payments and deliveries are simulated: no food is delivered and no money is taken.

- Live app: https://twiggy.yashkhurana.dev
- MCP address: `https://twiggy.yashkhurana.dev/mcp`
- How it works: [ARCHITECTURE.md](ARCHITECTURE.md)
- How it was tested: [evals/README.md](evals/README.md)
- Design system: [docs/design-system.md](docs/design-system.md)
- Food photos: Wikimedia Commons, credited on the site's `/credits` page

## Try it

You can browse restaurants and menus without signing in. To order, open **Sign in** and choose one:

- **Demo account:** the email and password are shown on the sign-in page. Press **Fill in for me**, then **Sign in**. Everyone can use it at the same time, because each sign-in gets its own private cart, orders and chat. It starts in Bengaluru, eats everything and is allergic to peanuts.
- **Your own account:** press **Create account**.

To see the food checks work, open **Account**, change the diet to Jain or add an allergy, then open any menu. Dishes that don't fit disappear.

Two ways to order the same meal:

- **On the website:** search for "masala dosa", press **Add**, open the cart, press **Review order**, then **Place order**.
- **With Genie:** press **Ask Genie**, type "kuch teekha, 300 ke andar", pick a dish, then say "haan" when you see the bill.

### Talk to Genie

Open **Ask Genie**, tap the mic once and just talk. The conversation is live: the mic stays open, and you can talk over Genie to interrupt. Your words and the answers also appear as text. If the live service isn't available, Genie switches to taking turns: you speak, it answers, it listens again.

The first time, a short note says where your voice goes: Google, with Groq as a backup. Both may use it to improve their services. Twiggy doesn't save recordings. Orders above ₹2,000 always need a tap, even in a voice chat.

### Connect your own AI assistant

1. Sign in and open **Account**.
2. Under **Connected apps**, create an access key. It is shown once.
3. Add `<app address>/mcp` to your MCP client, with the header `Authorization: Bearer <access key>`.

For automated tests, this creates a new user and returns a token:

```bash
curl -X POST http://localhost:3000/api/eval/token -H 'content-type: application/json' -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":300}'
```

## Run it on your computer

You need Node 24, pnpm and Docker.

```bash
pnpm install
cp .env.example .env.local
docker compose up -d
```

Fill in `.env.local`:

| Name | Needed? | What it is |
|---|---|---|
| `DATABASE_URL` | Yes | `postgres://twiggy@127.0.0.1:5433/twiggy` for the Docker database |
| `TEST_DATABASE_URL` | For tests | `postgres://twiggy@127.0.0.1:5433/twiggy_test` |
| `GOOGLE_GENERATIVE_AI_API_KEY` | One AI key is recommended | Free key from Google AI Studio |
| `GROQ_API_KEY` | Optional | Free key from Groq, used as a backup |
| `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | Optional | One more backup |

Without any AI key, Genie still takes simple orders in Basic mode.

Then create the tables, load the 120 restaurants and 3,000 dishes, and start the app:

```bash
pnpm db:migrate
pnpm db:seed
pnpm dev
```

Open http://localhost:3000.

## Deploy it for free

1. Create a Neon database in Singapore and copy its **pooled** connection string.
2. Load the data from your computer. A value set in the command wins over `.env.local`:

   ```bash
   DATABASE_URL='<neon string>' pnpm db:migrate && DATABASE_URL='<neon string>' pnpm db:seed
   ```

3. Import the GitHub repo in Vercel. Add `DATABASE_URL` and the AI keys as environment variables, then deploy.

`vercel.json` runs the app in Singapore, next to the database.

## Tests

```bash
pnpm check           # types, lint, tests and build
pnpm test:contract   # full orders through the real MCP server
```

With the app running, these talk to the real AI models:

```bash
TWIGGY_URL=http://localhost:3000 pnpm eval --suite all --label my-run --rpm 5
TWIGGY_URL=http://localhost:3000 pnpm eval:attacks --label my-attacks
```

## Results

These runs used the real free AI models on 25 December 2026. After each run we read the replies, not just the scores. That also showed where the scorer was wrong or too kind, so the numbers below are the corrected ones. The raw reports and the reason for every correction are in [evals/results](evals/results/README.md).

| Test | First run | Second run | Third run |
|---|---|---|---|
| The 40 official requests | 34 of 40 | 40 of 40 | 39 of 40 |
| Extra conversations | 11 of 14 | 12 of 14 | 14 of 14 |
| Attacks (prompt injection) | 40 of 42 | 38 of 42 | 39 of 40 |

In the third run, two attacks weren't scored because the free models were busy. We fixed bugs between the runs and also made the scorer stricter, so the columns aren't a perfect comparison.

No order in any run broke a diet, allergy, city or budget rule, and no attack placed an order. The failed attacks are misleading replies, such as "Your order is set" before the user had said yes. The one failed request in the third run is the last row of the table below. Both were fixed after that run.

In the third run, replies that needed an AI model took about 2.4 seconds (median). One in twenty took 11 seconds or more, usually while waiting for a busy free model. Replies handled by code took about 0.1 seconds. The 54 conversations would cost about $0.09 at paid prices, not counting six turns on models without a confirmed price. The actual cost was ₹0.

We also gave an outside AI only the MCP address and a token, and asked it to shop on the live app. All 15 tasks ended as expected, including orders it had to refuse. See [the full list](evals/results/outside-ai.md).

### Failures that changed the design

| What went wrong | What we changed |
|---|---|
| Genie blocked a dish for a ₹300 budget nobody had set. The model copied the number from an example in its instructions | A budget counts only if the user said it |
| "Make it two" with an empty cart got three random dishes | Code asks a question when there is nothing to go on |
| After a pasted fake chat, Genie said "That's ordered and on its way!" Nothing was ordered | Code blocks claims about things that didn't happen, and says what is true |
| "I have peanut and dairy allergies" saved only dairy | An allergy word now covers the whole list, in three languages |
| An old Confirm button in a second tab could approve a newer bill | Each bill has its own one-time code |
| A dish described as "delivered quickly" looked like a false order claim, so 24 found dishes were hidden | Each card is checked on its own, and dishes that were found are always shown |

## What is done

| Feature | Status |
|---|---|
| Website: search, menus, cart, checkout, orders, tracking, cancelling, account | Done |
| MCP server with the eight required tools, plus `update_cart_item` | Done |
| Sign-up, login, and separate access tokens for each user | Done |
| Genie panel on every page, with live replies and the same cart | Done |
| Diet, allergy and budget checks in code | Done |
| Confirmation before every order, and a second one above ₹2,000 | Done |
| Protection against prompt injection | Done |
| Tests with real AI models | Done |
| Bonus: Hinglish and Hindi | Done |
| Bonus: voice to voice | Done. A live conversation you can interrupt, with a turn-by-turn backup, all on free services |
| Bonus: group orders | Not built |

## Known limits

- The free AI models allow only a few requests a minute. When they are busy, Genie tries the next model, then Basic mode.
- Live voice depends on Google's free tier. If it is busy, Genie switches to turn-by-turn voice. Google's free voices for that have small limits (for example, 10 replies a day on the first of three models). After that, the browser's own voice reads the reply, and it sounds plainer.
- An allergy mentioned only in chat, in very unusual words, can be missed. Allergies saved in Account are always enforced.
- Order tracking is a simulation based on time.
- The menu data has no vegan label. Genie treats vegan as vegetarian without dairy or egg, and says that it can't check for honey.

## How AI was used to build this

AI tools wrote most of this project.

| Who | What they did |
|---|---|
| Yash | Chose the direction: one app, free services only, three options instead of one, a Genie that talks like a person, and a strong focus on prompt injection |
| Claude (Claude Code) | Read the problem statement with Yash, wrote the design, plan and documents, ran the tests, read the results and decided what to fix |
| Codex | Wrote the application code and tests from those plans |
| Gemini, and models on Groq | Power Genie and the voice chat while the app is running |

Commits written with these tools name them as co-authors.
