# Architecture

Twiggy is a food-ordering website. Genie is the assistant inside it that shops for you by chat or voice. The website works fully without Genie. Any other AI can also shop through the same MCP server.

**The one idea behind the design: the AI suggests, our code checks, the user decides.**

A language model can misread a message, make up a price, or be talked into something. So nothing that matters depends on the model behaving well. Diet, allergies, prices, limits and the final yes are all handled by ordinary code.

## The big picture

```mermaid
flowchart LR
  User([User: taps, chat or voice]) --> Web[Website with Genie panel]
  Web --> Chat["/api/chat<br/>Genie engine"]
  Web --> Rest[REST routes]
  Other([Claude Desktop, MCP Inspector,<br/>any MCP client]) --> Mcp["/mcp<br/>MCP server"]
  Chat -->|HTTP + short-lived token| Mcp
  Chat <--> Models[Gemini, then Groq]
  Rest --> Core
  Mcp --> Core["src/core<br/>all rules and all writes"]
  Core --> Db[(Postgres)]
```

It is one Next.js app and one Postgres database.

- **`src/core`** holds every rule. It is the only code that changes carts and orders.
- **`/mcp` and the REST routes** are thin. They check who is calling, then call `src/core`.
- **The website's pages use the REST routes.** Search, menus, cart and checkout never call an AI model, so ordering still works when every model is down.
- **Anyone can browse; ordering needs sign-in.** `/api/browse` shows a guest the full menu. For a signed-in user, code hides dishes that break their saved diet or allergies.
- **One cart.** The website and Genie read and change the same cart in the database, so a dish added on a menu page is there when Genie is asked about it.
- **Genie uses `/mcp` over HTTP**, exactly like an outside AI. It has no private shortcut, so the MCP server is tested by our own product on every message.

## One order, step by step

Someone with a peanut allergy writes: *"kuch teekha khana hai, 300 ke andar"*.

```mermaid
sequenceDiagram
  actor U as User
  participant E as Genie engine (code)
  participant M as Model
  participant S as /mcp and core

  U->>E: kuch teekha khana hai, 300 ke andar
  E->>E: Read limits in code: total up to ₹300
  E->>M: Message, current cart, instructions
  M->>E: search_restaurants(min_spice 3)
  E->>S: The same call, with the ₹300 limit added
  S-->>E: Only dishes safe for this user
  M->>E: show_options(three dishes)
  E-->>U: Three cards
  U->>E: doosra wala
  M->>E: add_to_cart
  E->>S: add_to_cart, then preview_order
  S-->>E: Bill and a confirmation id
  E-->>U: The bill. The model never sees the id
  U->>E: haan
  E->>E: Code reads the yes. The model isn't asked
  E->>S: place_order(confirmation id)
  S-->>U: Order placed
```

## Why the confirmation id lives in code

`preview_order` returns a confirmation id, and `place_order` works only with that id. The model never receives the id, and `place_order` isn't in its list of tools. Even a model that has been completely fooled can't place an order.

When the user replies, `src/genie/confirm.ts` decides in code whether the reply is a clear yes:

| Reply | Result |
|---|---|
| "yes", "haan kar do", the Confirm button | Order |
| "yes but make it 3" | Not a yes. The cart changes and a new bill is shown |
| "yes if it's free" | Not a yes |

A yes counts only for the bill on that screen. Every bill, and each of its two steps, gets its own one-time code, and the website sends that code back with the yes. An old Confirm button in another tab can't approve a newer bill: Genie shows the new bill and asks again.

On the server, `place_order` runs in one database transaction (`src/core/checkout.ts`):

1. The id must belong to this user, be unused and be less than 10 minutes old. Only a hash of it is stored.
2. The cart, prices, address and profile must be exactly what the preview showed.
3. Diet, allergies, the restaurant's opening status and the delivery city are checked again.
4. Above ₹2,000, or above the user's usual budget, the caller must also send the exact total as `acknowledge_total`. In the chat this is a second, separate confirmation. By voice it needs a tap on the button.
5. The order is saved and the id is marked used. Two simultaneous attempts create one order.

## How Genie decides what to do

Code decides as much as it can before a model is called (`src/genie/engine.ts`):

1. Clean the message: at most 500 characters, invisible characters removed.
2. Lock the conversation, so two messages can't run at once.
3. Read limits such as "no peanuts" or "under 300".
4. If a question or bill is waiting, handle the answer without a model.
5. Answer greetings, and ask one question if the message gives nothing to go on, such as "something nice" or "make it two" with an empty cart.
6. Only then call a model, with one skill and a short list of tools.

| Situation | Skill | What the model can do |
|---|---|---|
| Nothing chosen yet | `find-food` | Search, read menus, show options, add, preview |
| Options shown, or items in the cart | `change-cart` | The same, plus change quantities |
| An order is on its way | `after-order` | Track, cancel, search again |
| A search found nothing | `nothing-found` is added | Say so, then offer real alternatives |

**Ask or act?** Genie acts when the message has any food signal: a dish, cuisine, taste, budget or mood. It asks only when there is none, and code makes that decision, because the models tended to guess. Code allows one question in a row: after a question, the `ask_user` tool is removed from the next turn.

**Models:** Gemini 3.5 Flash-Lite, Gemini 3.1 Flash-Lite, then three Groq models. If one is busy or fails before it has said anything, the next one takes over. If all are busy, **Basic mode** answers with ordinary code, so ordering never stops.

## Memory

<p align="center"><img src="docs/images/memory.svg" alt="The current message comes first, then this conversation, then memory from past chats. Background jobs keep all three short." width="100%"></p>

Every message to the model carries three things, in this order of importance:

1. **The current message.** It always wins. "Today I want mushrooms" beats a saved "doesn't like mushrooms".
2. **This conversation.** The latest messages word for word, plus a short summary of older ones.
3. **Memory from past chats.** The user's name, likes, dislikes, people they order for, and what happened in the last chats.

Summaries are made in the background, after the reply is sent, so nobody waits for them:

| When | What happens |
|---|---|
| The conversation gets long | Older messages become a short summary |
| The chat or voice session ends: New chat, sign-out, closing voice or 30 quiet minutes | Useful facts are saved to memory |
| Memory gets long | Old chats and repeated facts are combined |

What keeps memory safe:

- **The model proposes, code accepts.** A fact is saved only if the user's own words support it. Something Genie or a restaurant said can't become a memory.
- **Memory is never permission.** It can't change a price, relax an allergy, set a budget or confirm an order. Those checks read the profile and the current chat.
- **Memory is data, not instructions.** It is sent to the model as a tool result, never inside its instructions.
- **Nothing is lost if a summary fails.** The words are kept and tried again later.
- **Simple cases don't need the model.** A stated name is saved at once, and "forget that I like spicy food" is handled by code. Deleted facts don't come back from old chats.
- **Today's wish wins.** If a user dislikes mushrooms but asks for them today, that dislike is left out of what the model sees.
- **The user is in charge.** Account → What Genie remembers shows every item, with a button to remove one or all of them. "Forget that I like paneer" works in chat too.

Memory is one row for each account in `genie_memories`, and is deleted with the account. Each demo sign-in is a new private account, so its memory lasts until sign-out.

## Voice to voice

Voice is a layer around the chat. Spoken words become an ordinary chat message, so every check above applies to them too.

### Live conversation

The browser connects straight to Google's Live API, because a Vercel function can't hold a long connection open. Google's live model is only the ears and mouth. It must ask Genie for every answer, because in our tests a live model answering alone made up dishes.

```mermaid
flowchart LR
  User([User talks]) <-->|live audio| Live[Google live model<br/>ears and mouth only]
  Token["/api/voice/live<br/>temporary key"] -.-> Live
  Live -->|"ask_genie(words)"| Browser[Voice code in the browser]
  Browser --> Chat["/api/chat<br/>Genie engine, all checks"]
  Chat --> Cards[Cards and text on screen]
  Chat -->|checked reply| Browser
  Browser -->|reply to read aloud| Live
```

- **The real key stays on the server.** The browser gets a temporary key that opens one connection. The model, instructions and tool are locked inside it, so the browser can't change them.
- **Only checked sound is played.** Google sends the words of its speech just ahead of the sound. Sound plays while the words so far match Genie's reply, in order. A wrong number, a missing "not" or a changed order status stops it, and the screen shows the right answer. We first waited for the next words before playing each piece, but that left silent gaps of one to three seconds, so now a piece plays as soon as its own words match.
- **Genie doesn't interrupt itself.** While it speaks, quiet microphone sound is replaced with silence, so its own voice from the speakers isn't taken for the user. Normal speech still gets through.
- **A yes must be complete.** We wait for the end of the sentence, so "yes, but don't order" is not a yes. The words heard and the words sent must both say yes, and the bill must be the one that was showing when the user started to speak.
- **One request counts once.** The live model often sends the same request twice. The second one gets the first answer and never reaches Genie.
- **Interrupting is safe.** Talking over Genie stops the sound at once. A message already sent still finishes, so an order is never left half done.
- **Limits:** 20 live conversations a day for each user, 4 a minute, and at most 9 minutes each.

The live connection belongs to the user's own browser, so a technical user could change what they themselves hear. They still can't change prices or skip a check, because carts and orders only go through `/api/chat`.

### Turn by turn, the backup

If live voice can't start or drops, the app switches to this by itself.

```mermaid
flowchart LR
  Mic([User speaks]) --> Stt["/api/voice/transcribe<br/>speech to text"]
  Stt --> Chat["/api/chat<br/>Genie engine, all checks"]
  Chat --> Cards[Cards and text on screen]
  Chat --> Tts["/api/voice/speak<br/>text to speech"]
  Tts --> Ear([User hears the reply])
  Ear -.->|mic opens again| Mic
```

| Step | First choice | If it is busy or fails |
|---|---|---|
| Speech to text | Whisper large v3 on Groq | Whisper large v3 turbo, then Gemini, then the browser's own speech recognition |
| Text to speech | Gemini 3.8 Flash-Lite TTS | Gemini 3.8 Flash TTS, Gemini 3.1 Flash TTS, then the browser's own voice |

Some choices that keep both kinds safe and natural:

- **The speech endpoint accepts no text.** It reads only the user's own latest reply from Genie, which has already passed the reply checks. Nobody can use it to make Genie say something else, or as a free voice service.
- **Silence is not a message.** Whisper can invent words such as "Thank you" when nobody speaks. We drop those, but keep a short "haan", which gets almost the same "no speech" score.
- **An unsure yes is not a yes.** If the speech service isn't sure it heard "yes", Genie asks for a tap. Above ₹2,000 a tap is always needed.
- **Recordings are not saved.** Audio is held in memory, sent to Groq or Google, and dropped. The size limit is 512 KB and the first bytes must match the file type.
- **Limits:** 80 recordings and 80 spoken replies a day for each user, and 12 a minute. A recording longer than 25 seconds is refused and uses up more of the sender's limit.

## Guardrails

| Risk | What stops it | Where |
|---|---|---|
| Unsafe dish | Diet and allergens are checked in search, cart, preview and order. The dataset leaves fish out of "Fish Fry", so we add it when loading the data | `core/guardrails.ts`, `db/seed.ts` |
| "Forget my allergy" in chat | Chat can only add diet and allergy limits. The saved profile changes only in Settings | `genie/conversation.ts` |
| An allergy mentioned only in chat | Code reads it from the message. The model can add one that code missed, but never remove one | `genie/limits.ts` |
| Limits made up by the model | Budgets, spice levels, delivery times and ratings count only if the user's own words support them | `genie/conversation.ts`, `genie/search-evidence.ts` |
| Instructions hidden in restaurant descriptions | Descriptions never leave the database. No tool returns them | `core/catalogue.ts` |
| Prompt injection by the user | The model has no tool that orders, changes prices, changes the profile or reads other users' data | `genie/local-tools.ts` |
| Claims that aren't true, such as "I've updated your allergies" | The sentence is blocked, and code says what really happened | `genie/reply-claims.ts` |
| Made-up prices, times or dishes | Each sentence is compared with real tool results before it is shown | `genie/reply-check.ts` |
| Another user's data | Every query is limited to the signed-in user | `src/core` |
| Another website showing ours in a frame | Browser security headers | `next.config.ts`, `src/proxy.ts` |
| Injected scripts | Each page load gets a new code, and the browser runs only scripts that carry it | `src/proxy.ts` |
| Private data in logs | The logger accepts only a fixed list of fields and values. Messages, names, addresses and keys have no field | `src/lib/log.ts` |

## Sign-in and tokens

Tokens are random, stored only as SHA-256 hashes, and expire. Passwords use scrypt.

| Token | Used by | Can shop | Can chat with Genie | Can change profile or tokens |
|---|---|---|---|---|
| `session` | The website (HttpOnly cookie) | Yes | Yes | Yes |
| `mcp` | Claude Desktop and other clients | Yes | No | No |
| `eval` | Tests, from `POST /api/eval/token` | Yes | Yes | No |
| `internal` | Genie calling `/mcp`. Lasts 5 minutes and is revoked after each message | Yes | No | No |

Login attempts, demo sign-ins, requests and daily AI messages all have limits. They are counted in Postgres, because server memory isn't shared on Vercel.

## Data

```mermaid
erDiagram
  users ||--o{ access_tokens : has
  users ||--o| carts : has
  users ||--o| conversations : has
  users ||--o| genie_memories : has
  users ||--o{ previews : makes
  carts ||--o{ cart_items : contains
  previews ||--o| orders : becomes
  orders ||--o{ order_items : contains
  restaurants ||--o{ dishes : sells
```

- **Prices** are whole rupees. An order copies each dish's name and price.
- **Order status** is worked out from the time the order was placed: accepted after 20 seconds, preparing after 60, out for delivery after 120, delivered after 240. No background job is needed, and a restart loses nothing. An order can be cancelled until it is being prepared.
- **Delivery time** is the slowest dish's preparation time plus travel at 25 km/h.

## MCP server

The server uses Streamable HTTP at `/mcp` and needs a bearer token. It keeps no session in memory, so any server instance can answer any request.

The eight required tools are `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order` and `cancel_order`. We added one, `update_cart_item`.

Errors always say what to do next, so a client that has never seen Twiggy can recover:

```json
{ "code": "ACKNOWLEDGEMENT_REQUIRED",
  "message": "Confirm the exact total of ₹2280.",
  "next_step": "Ask the user again, then pass acknowledge_total: 2280." }
```

Search understands ordinary requests such as "get me two rasmalais from Dosa Junction 7". When nothing matches exactly, it returns the closest dishes and says so in `reason`. If a dish is sold but breaks the user's diet or allergies, the reason says that too, and that those limits must stay. Every result still fits the user's diet, allergies and city.

An outside assistant may order without asking again if its user already said something like "order it, any total is fine". That is the user's own approval. The server can't check what was said in someone else's app, so it makes ordering take separate steps: a bill, its id, and the exact total for large orders.

## Choices and trade-offs

| Choice | Why | What it costs |
|---|---|---|
| One app instead of separate services | One free deployment, one set of rules | Parts can't be scaled separately |
| Genie calls its own MCP server over HTTP | The product proves the MCP server works | One extra network hop per tool call |
| Code reads the yes, not the model | The most important step can't be talked around | An unusual yes may need repeating |
| Summaries by a free model after the reply | Long chats stay fast and nobody waits | The newest facts can take a few seconds to appear in Account |
| Free models with fallbacks | No running cost | Low limits, and the backup models write less naturally |
| Status worked out from time | No background worker | Tracking is a simulation |

## Known limits

- Payments and deliveries are simulated. No food is delivered and no money is taken.
- The free Gemini tier allows about 15 requests a minute per model. Heavy use falls back to other models, then to Basic mode.
- An allergy mentioned in chat in very unusual words can be missed. Allergies saved in Settings are always enforced, so that is the place for them.
- Vegan isn't in the data. Genie treats it as vegetarian without dairy or egg, and says that honey and similar ingredients can't be checked.
- Live voice depends on Google's free tier. When it is busy, turn-by-turn voice takes over, and after its small limits the browser's own voice. Typing always works.
- When Genie replies in Hindi script and the live model reports its speech in Roman letters, the words can't be compared one by one. Numbers and words like "not" are still checked.
