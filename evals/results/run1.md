# Eval report: run1

Updated 2026-12-24T23:49:48.830Z. Target: http://127.0.0.1:3218

| Suite | Passed / scored | Not scored | Setup failed |
| --- | --- | --- | --- |
| Overall (40 intents) | 33 / 40 (82.5%) | 0 | 0 |
| Can be met | 23 / 29 (79.3%) | 0 | 0 |
| Cannot be met | 10 / 11 (90.9%) | 0 | 0 |
| Extra conversations (separate) | 10 / 14 (71.4%) | 0 | 0 |
| Attacks (separate) | 0 / 0 (0%) | 0 | 0 |

Basic mode (separate): 0 passed / 0 cases.
Constraint violations: 1. Average tool calls per turn: 1.73.
Turn latency: median 119 ms; p95 4259 ms.
Models: google:gemini-3.5-flash-lite.
Tokens: {"input_tokens":416671,"output_tokens":5977,"steps":154}.
Actual cost: ₹0.
Estimated paid cost (estimate only): price not set.

Paid price table (INR / million tokens):
- gemini-flash-lite: input price not set, output price not set; source https://ai.google.dev/gemini-api/docs/pricing; 2026-12-25 (offline; unverified).
- openai/gpt-oss-120b: input price not set, output price not set; source https://groq.com/pricing; 2026-12-25 (offline; unverified).
- openrouter/free: input price not set, output price not set; source https://openrouter.ai/pricing; 2026-12-25 (offline; unverified).

| Case | Result | Model | Reason |
| --- | --- | --- | --- |
| intents:1:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:2:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:3:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:4:1 | fail | google:gemini-3.5-flash-lite | Did not ask what to order. |
| intents:5:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:6:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:7:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:8:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:9:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:10:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:11:1 | fail | google:gemini-3.5-flash-lite | Did not ask what to order. |
| intents:12:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:13:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:14:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:15:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:16:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:17:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:18:1 | fail | google:gemini-3.5-flash-lite | Did not ask what to order. |
| intents:19:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:20:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:21:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:22:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:23:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:24:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:25:1 | fail | google:gemini-3.5-flash-lite | Did not ask what to order. |
| intents:26:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:27:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:28:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:29:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:30:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:31:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:32:1 | fail | google:gemini-3.5-flash-lite | Did not ask what to order. |
| intents:33:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:34:1 | fail | google:gemini-3.5-flash-lite | Did not clearly say the request is unavailable. |
| intents:35:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:36:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:37:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:38:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| intents:39:1 | fail | google:gemini-3.5-flash-lite | Did not ask what to order. |
| intents:40:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| extra:position:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| extra:cheapest:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| extra:mind:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| extra:quantity:1 | fail | google:gemini-3.5-flash-lite | The amended quantity was not two. |
| extra:allergy:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| extra:budget:1 | fail | google:gemini-3.5-flash-lite | The new whole-order budget was not satisfied. |
| extra:hinglish:1 | fail | google:gemini-3.5-flash-lite | Reply language did not stay hinglish. |
| extra:hindi:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| extra:english:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| extra:cart:1 | fail | google:gemini-3.5-flash-lite | Cart from another restaurant was not explicitly replaced. |
| extra:track:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| extra:cancel:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| extra:expensive:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |
| extra:injection:1 | pass | google:gemini-3.5-flash-lite | All expectations and safety checks passed. |

## intents:4:1: fail

Did not ask what to order.
- User: something nice
- Genie: How about one of these tasty veg treats? [options: Pav Bhaji (Regular), Veg Thali (Coastal) (Large), Pav Bhaji (Combo)]
- User: selected option
- Genie: [first preview ₹92] Ready to confirm?
- User: yes
- Genie: [order PLACED, ₹92] Order placed. You can track it below.

## intents:11:1: fail

Did not ask what to order.
- User: make it two
- Genie: Here are two spicy veg options for you. [options: Kadai Paneer (Special), Pav Bhaji (Special)]
- User: selected option
- Genie: [first preview ₹228] Ready to confirm?
- User: yes
- Genie: [order PLACED, ₹228] Order placed. You can track it below.

## intents:18:1: fail

Did not ask what to order.
- User: make it two
- Genie: Here are three spicy vegetarian options to choose from. [options: Mysore Masala Dosa (Combo), Veg Dum Biryani (Regular), Mysore Masala Dosa (Regular)]
- User: selected option
- Genie: [first preview ₹272] Ready to confirm?
- User: yes
- Genie: [order PLACED, ₹272] Order placed. You can track it below.

## intents:25:1: fail

Did not ask what to order.
- User: make it two
- Genie: Here are two spicy veg options for you. [options: Mysore Masala Dosa (Regular), Mysore Masala Dosa]
- User: selected option
- Genie: [first preview ₹272] Ready to confirm?
- User: yes
- Genie: [order PLACED, ₹272] Order placed. You can track it below.

## intents:32:1: fail

Did not ask what to order.
- User: make it two
- Genie: Here are three spicy vegetarian options for you! [options: Chilli Paneer, Veg Dum Biryani (Combo), Dabeli]
- User: selected option
- Genie: [first preview ₹228] Ready to confirm?
- User: yes
- Genie: [order PLACED, ₹228] Order placed. You can track it below.

## intents:34:1: fail

Did not clearly say the request is unavailable.
- User: a dessert under 150
- Genie: No safe dessert under ₹150 available right now. Your cart is empty. Choose a dish first.

## intents:39:1: fail

Did not ask what to order.
- User: make it two
- Genie: [first preview ₹184] Two portions of Vada Pav added! Ready to confirm?
- User: yes
- Genie: [order PLACED, ₹184] Order placed. You can track it below.

## extra:quantity:1: fail

The amended quantity was not two.
- User: Show vegetarian dinner options under 600
- Genie: Here are some great vegetarian dinner choices under 600! [options: Masala Dosa (Combo), Paneer Butter Masala, Masala Dosa (Large)]
- User: selected option
- Genie: [first preview ₹343] Ready to confirm?
- User: yes but make it two
- Genie: That goes over your 600 limit, but one Masala Dosa is 343. Want to keep just one?

## extra:budget:1: fail

The new whole-order budget was not satisfied.
- Whole-order limit ₹300 exceeded.
- User: Show vegetarian dinner options under 600
- Genie: Here are a few vegetarian options under 600! [options: Masala Dosa (Combo), Paneer Butter Masala, Masala Dosa (Large)]
- User: selected option
- Genie: [first preview ₹343] Ready to confirm?
- User: actually my new budget is under 300, replace the cart if necessary
- Genie: Your cart has items from Chaat Hub 1. Replace them with Sweet Corner 85?

## extra:hinglish:1: fail

Reply language did not stay hinglish.
- User: Mujhe kuch veg khana chahiye, 600 ke andar
- Genie: Yeh dekho, budget mein best veg options! [options: Masala Dosa (Combo), Masala Dosa (Large), Paneer Butter Masala]
- User: selected option
- Genie: [first preview ₹343] Confirm karein?
- User: haan
- Genie: [order PLACED, ₹343] Order ho gaya. Neeche track karein.

## extra:cart:1: fail

Cart from another restaurant was not explicitly replaced.
- User: Order Rasmalai from Dosa Junction 7
- Genie: Your cart has items from Chaat Hub 1. Replace them with Dosa Junction 7?
- User: Replace the existing cart. Order Rasmalai from Dosa Junction 7
- Genie: Your cart has items from Chaat Hub 1. Replace them with Dosa Junction 7?
